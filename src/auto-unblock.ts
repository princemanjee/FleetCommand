// The recommended route never waits on the owner (task P10.SS1.SH1.T74; owner, 7 Dec 07:45: "When this is the
// recommended route, just approve on that decision and carry on working"). The watcher runs `autoUnblockPass` on
// every registered spacedock, with no screen open:
//
//   * each blocked task with no decision is held with the fixed options and so answered (`holdBlockedTasks`), and
//     each decision already open whose options are only the fixed fallback ones is answered with its recommended
//     option, in AUTO_WORDS; the answer reopens the task;
//   * the reopened task's worker is told to carry on, or dispatched again when its terminal is gone. Only where
//     the task's berth is, so of two machines that read one answer only the one with the worker acts. This
//     follows the answer's words, so an answer bearings recorded first is followed too;
//   * a Task that is ready for review and that the standing order does not accept goes to the First Mate's wake
//     queue. No decision is held for it.
//
// What is never answered is `autoApproveSkip`'s: real options, outward work, a question a document records; and
// anything on a task `blockedOutside` says is blocked on an outside condition (task P10.SS1.SH1.T86).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoApproveHere } from "./auto-approve-home.ts";
import { BERTH_PREFIX, berthRootOf } from "./berth.ts";
import {
  AUTO_WORDS,
  autoApprovable,
  autoApproveOn,
  recommendedText,
  syncDecisions,
} from "./decision-files.ts";
import { answerHold, holdBlockedTasks } from "./hold.ts";
import { defaultCore, sendInbox, tellAgent } from "./inbox.ts";
import { blockedOutside } from "./outside-block.ts";
import type { Platform } from "./paths.ts";
import { readPlan } from "./plan-store.ts";
import { type LooksDone, lackingProof, settleReviews } from "./review-close.ts";
import { selfCommand } from "./self-command.ts";

/** How the worker was reached: told, none running, or not known (the core did not answer). */
export type SteerResult = "told" | "none" | "unknown";

export interface AutoUnblockDeps {
  hasBerth: (root: string, task: string) => boolean;
  steer: (root: string, task: string, line: string) => Promise<SteerResult>;
  dispatch: (root: string, task: string) => Promise<void>;
  /** A Task ready for review that is left for the First Mate, with why. */
  firstMate: (task: string, title: string, why: string) => void;
  /** All Tasks in review with no proof, when one joined them. */
  unproven?: (tasks: string[]) => void;
  /** An open Task that only looks finished, once for each state it is in (task P30.SS1.SH1.T126). */
  looksDone?: (l: LooksDone, title: string) => void;
  /** The other machine that holds a Task's done report, when one does. */
  reportedOn?: (task: string) => Promise<string | undefined>;
  log?: (line: string) => void;
}

/** How many times one task's worker is dispatched again before it is left to the supervisor. */
export const MAX_REDISPATCHES = 3;

export const STEER_LINE = `Your task is unblocked (${AUTO_WORDS}). Carry on with the recommended next step; do not ask for this decision again.`;

interface State {
  /** Decision ids whose answer was followed up. */
  done: string[];
  /** Dispatches made, by task. */
  dispatched: Record<string, number>;
  /** The Tasks with no proof the First Mate was told of last. */
  unproven: string[];
  /** The Tasks that only look finished the First Mate was told of, each with its state (`looksKey`). */
  looks: string[];
}

/** A Task that only looks finished and why, without the commits: a new commit alone is no new state. */
export const looksKey = (l: LooksDone): string =>
  `${l.task} ${l.kind} ${Bun.hash(l.why.replace(/\b[0-9a-f]{8,}\b/g, "")).toString(36)}`;

/** The one line the First Mate gets for an open Task that only looks finished. */
export function looksDoneLine(l: LooksDone, title: string): string {
  return `${l.task}${title === "" ? "" : ` "${title}"`} is open and looks finished, and was not closed: ${l.why}. Yours to look at, not the owner's`;
}

/** The one line the First Mate gets for the Tasks in review that have no proof. */
export function unprovenLine(tasks: readonly string[]): string {
  const one = tasks.length === 1;
  return `${tasks.length} Task${one ? "" : "s"} in review ${one ? "has" : "have"} no proof on record, on this machine or in the plan, so nothing shows that ${one ? "it works" : "they work"}: ${tasks.join(", ")}. Yours to look at, not the owner's: send each back with fleetctl task reject <task> "<what is missing>", or accept it with fleetctl task accept <task> "<words>" --proof-override "<why>"`;
}

function stateFile(root: string): string {
  return join(root, ".fleet", "ledger", "auto-unblock.json");
}

function readState(root: string): State {
  try {
    const v = JSON.parse(readFileSync(stateFile(root), "utf8")) as State;
    return {
      done: v.done ?? [],
      dispatched: v.dispatched ?? {},
      unproven: v.unproven ?? [],
      looks: v.looks ?? [],
    };
  } catch {
    return { done: [], dispatched: {}, unproven: [], looks: [] };
  }
}

function writeState(root: string, s: State): void {
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(stateFile(root), `${JSON.stringify(s, null, 1)}\n`);
}

/** One pass over the spacedock at `root` (see the top of this file). */
export async function autoUnblockPass(
  root: string,
  d: AutoUnblockDeps,
): Promise<void> {
  if (!autoApproveOn()) return;
  if (readPlan(root) === undefined) return;
  await syncDecisions(root);

  const settled = await settleReviews(root, { reportedOn: d.reportedOn });
  for (const w of settled.waiting) {
    const t = readPlan(root)?.items.find((i) => i.id === w.task);
    d.firstMate(w.task, t?.title ?? "", w.why);
  }
  // One line for all Tasks with no proof, and a new one only when a Task joins the list (task P29.SS2.SH1.T1).
  const told = readState(root);
  const bare = lackingProof(settled.unproven);
  if (bare.some((id) => !told.unproven.includes(id))) d.unproven?.(bare);
  // One line for each open Task that only looks finished, once for each state it is in (task P30.SS1.SH1.T126).
  const open0 = readPlan(root)?.items ?? [];
  const looks = settled.looks.map((l) => ({ ...l, key: looksKey(l) }));
  for (const l of looks)
    if (!told.looks.includes(l.key))
      d.looksDone?.(l, open0.find((i) => i.id === l.task)?.title ?? "");
  // What was told of a Task still open is kept, so a state it comes back to is not told again.
  const kept = told.looks.filter((k) =>
    open0.some((i) => i.status !== "done" && k.startsWith(`${i.id} `)),
  );
  const named = [...new Set([...kept, ...looks.map((l) => l.key)])];
  if (
    bare.join() !== told.unproven.join() ||
    named.join("\n") !== told.looks.join("\n")
  )
    writeState(root, { ...told, unproven: bare, looks: named });

  await holdBlockedTasks(root);
  // Only the plan home writes the answer (task P10.SS1.SH1.T108); every machine follows it up below.
  const here = autoApproveHere();
  const open = readPlan(root);
  for (const i of here ? (open?.items ?? []) : []) {
    const h = i.hold;
    if (h === undefined || h.state !== "open") continue;
    const origin = open?.items.find((x) => x.id === h.origin);
    // A task in review is the First Mate's, whatever is held on it.
    if (origin === undefined || origin.status === "review") continue;
    if (!autoApprovable(h, origin.title)) continue;
    if (blockedOutside(root, origin)) continue;
    await answerHold(root, {
      id: i.id,
      option: recommendedText(h.options),
      words: AUTO_WORDS,
    });
    d.log?.(`${i.id} approved: ${recommendedText(h.options)}`);
  }

  const plan = readPlan(root);
  const state = readState(root);
  let changed = false;
  for (const i of plan?.items ?? []) {
    if (i.hold?.answer?.words !== AUTO_WORDS || state.done.includes(i.id))
      continue;
    const t = plan?.items.find((x) => x.id === i.hold?.origin);
    const working =
      t !== undefined &&
      (t.status === "doing" || t.status === "todo") &&
      t.accepted === undefined;
    if (working && d.hasBerth(root, t.id)) {
      const told = await d.steer(root, t.id, STEER_LINE);
      if (told === "unknown") continue;
      if (told === "none") {
        const n = state.dispatched[t.id] ?? 0;
        if (n < MAX_REDISPATCHES) {
          await d.dispatch(root, t.id);
          state.dispatched[t.id] = n + 1;
          d.log?.(`${t.id} dispatched again`);
        } else
          d.firstMate(
            t.id,
            t.title,
            `it was unblocked and dispatched again ${n} times and has no worker`,
          );
      } else d.log?.(`${t.id}: its worker was told to carry on`);
    }
    state.done.push(i.id);
    changed = true;
  }
  if (changed) writeState(root, state);
}

/** What the pass runs to start a Task. It names no kind (task P30.SS2.SH5.T4). */
export const autoDispatchArgs = (task: string, root: string): string[] => [
  "dispatch",
  task,
  "--root",
  root,
  "--no-window",
];

/** The real hands of the pass: the task's inbox and terminal, `fleetctl dispatch`. */
export function realDeps(
  firstMate: AutoUnblockDeps["firstMate"],
  log?: (line: string) => void,
): AutoUnblockDeps {
  return {
    hasBerth: (root, task) =>
      existsSync(
        join(
          berthRootOf(root, process.platform as Platform),
          `${BERTH_PREFIX}${task}`,
        ),
      ),
    steer: async (root, task, line) => {
      const { num } = await sendInbox(root, task, line);
      const said = await tellAgent(
        root,
        task,
        num,
        line,
        defaultCore,
        process.platform as Platform,
      );
      if (said.startsWith("told the agent")) return "told";
      return said.startsWith("no running agent") ? "none" : "unknown";
    },
    dispatch: async (root, task) => {
      const [cmd, ...pre] = selfCommand() as [string, ...string[]];
      const child = spawn(cmd, [...pre, ...autoDispatchArgs(task, root)], {
        cwd: root,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", (e) => log?.(`dispatch ${task}: ${e.message}`));
      child.unref();
    },
    firstMate,
    ...(log === undefined ? {} : { log }),
  };
}
