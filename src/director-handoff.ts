// The Director as a layer of the chain (task P28.SS1.SH1.T2, decision D34). Two things it does
// beside placing work, both at zero tokens:
//   - Each start is handed to the First Mate of the machine it was placed on: a `director.handed`
//     record (the machine, the Task and the reason) and one line in that First Mate's inbox
//     (`mate-<machine>`, read with `fleetctl inbox list mate-<machine>`).
//   - A Task no machine can take for longer than the charter's `director_wait_minutes` is held as
//     one question `with: orchestrator`, not skipped in silence. `<fleet home>/director/waiting.json`
//     keeps when each Task was first seen waiting, so the clock survives a restart and a pass run
//     by hand. The question is asked once: an open one is never asked again, and after an answer
//     the clock starts over from the answer.
// Standard library only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { machineInbox } from "./chain.ts";
import type { DecisionOption } from "./decision-options.ts";
import type { Skip, Start } from "./director.ts";
import { closeNotNeeded, holdTask } from "./hold.ts";
import { sendInbox } from "./inbox.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type Plan, type PlanItem, readPlan } from "./plan-store.ts";
import { MAX_LINE } from "./report.ts";

const PLAT = { platform: process.platform as Platform };

export const DIRECTOR_HANDED_KIND = "director.handed";
/** The `source` of every question the Director holds for the Orchestrator. */
export const DIRECTOR_QUESTION_SOURCE = "director:placement";
/** Who the inbox line is from. */
export const DIRECTOR_SENDER = "director";

const clip = (s: string, n: number): string =>
  s.length <= n ? s : `${s.slice(0, n - 1)}…`;

/** The one line a machine's First Mate reads for a Task handed to it. */
export function handedLine(s: Start): string {
  const head = `The Director handed you ${s.task.id} (${clip(s.task.title, 80)}), started on ${s.machine} as ${s.class}${s.model === undefined ? "" : ` (${s.model})`}: `;
  return clip(`${head}${s.why}`.replace(/\s+/g, " "), MAX_LINE);
}

/**
 * Hand one started Task to its machine's First Mate: the inbox line first, then the record that
 * names it. Returns the inbox and the message number; an inbox that cannot be written still leaves
 * the record, with the reason.
 */
export async function handToFirstMate(
  s: Start,
  note: (
    root: string,
    kind: string,
    data: Record<string, unknown>,
  ) => Promise<void>,
  log?: (line: string) => void,
): Promise<{ inbox: string; num?: number }> {
  const inbox = machineInbox(s.machine);
  let num: number | undefined;
  let problem: string | undefined;
  try {
    num = (
      await sendInbox(s.task.root, inbox, handedLine(s), {
        from: DIRECTOR_SENDER,
      })
    ).num;
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
    log?.(
      `director: could not tell ${s.machine}'s First Mate about ${s.task.id}: ${problem}`,
    );
  }
  await note(s.task.root, DIRECTOR_HANDED_KIND, {
    machine: s.machine,
    task: s.task.id,
    why: s.why.slice(0, 1000),
    class: s.class,
    slot: s.slot,
    ...(s.model === undefined ? {} : { model: s.model }),
    inbox,
    ...(num === undefined ? {} : { num }),
    ...(problem === undefined ? {} : { inbox_error: problem }),
  });
  return { inbox, ...(num === undefined ? {} : { num }) };
}

// ---------------------------------------------------------------------------
// Tasks that wait for a machine

export interface WaitingBook {
  /** `<spacedock>#<task>` -> when the Director first could not place it (ISO time). */
  tasks: Record<string, { since: string }>;
}

export function waitingBookPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "director", "waiting.json");
}

export function readWaitingBook(fleetHome: string): WaitingBook {
  try {
    const raw = JSON.parse(readFileSync(waitingBookPath(fleetHome), "utf8"));
    if (raw && typeof raw === "object" && typeof raw.tasks === "object") {
      const tasks: WaitingBook["tasks"] = {};
      for (const [k, v] of Object.entries(raw.tasks ?? {})) {
        const since = (v as { since?: unknown })?.since;
        if (typeof since === "string" && !Number.isNaN(Date.parse(since)))
          tasks[k] = { since };
      }
      return { tasks };
    }
  } catch {
    // none yet
  }
  return { tasks: {} };
}

function writeWaitingBook(fleetHome: string, book: WaitingBook): void {
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  writeFileSync(
    waitingBookPath(fleetHome),
    `${JSON.stringify(book, null, 2)}\n`,
  );
}

/** A Task the Director asked, or would ask, the Orchestrator about. */
export interface Asked {
  spacedock: string;
  task: string;
  /** The decision that holds the question; absent in a dry run. */
  id?: string;
  why: string;
  /** Whole minutes it has waited. */
  minutes: number;
}

/** A Task that waits, and how long, before the Orchestrator is asked. */
export interface WaitingFor {
  spacedock: string;
  task: string;
  minutes: number;
  /** The open question about it, when one is held. */
  question?: string;
}

const isQuestionFor = (i: PlanItem, task: string): boolean =>
  i.hold !== undefined &&
  i.hold.origin === task &&
  i.hold.source === DIRECTOR_QUESTION_SOURCE;

/** The open question the Director holds about a Task, if any. */
export function openQuestionFor(
  plan: Plan,
  task: string,
): PlanItem | undefined {
  return plan.items.find(
    (i) => isQuestionFor(i, task) && i.hold?.state !== "answered",
  );
}

/** What the question offers. The recommended one follows what holds the Task back. */
export function questionOptions(why: string): DecisionOption[] {
  const login = /signed out|login check|login has not been checked/.test(why);
  const machine =
    !login &&
    /degraded|not in herdr-core|is disconnected|is not connected/.test(why);
  const orders = !login && !machine;
  return [
    {
      text: "Get the class signed in on a machine",
      recommended: login,
      reason:
        "the Director places it by itself on its next pass once a real login check passes",
    },
    {
      text: "Change the Director's orders so it fits",
      recommended: orders,
      reason:
        "fleetctl director set (a cap, a machine limit, the order) or director override gives it room",
    },
    {
      text: "Bring a machine back",
      recommended: machine,
      reason:
        "a machine that is connected and not marked degraded takes work again",
    },
    {
      text: "Leave it waiting",
      recommended: false,
      reason:
        "nothing changes; the Director asks again after another full wait",
    },
  ];
}

export interface WaitingInput {
  fleetHome: string;
  now: number;
  waitMinutes: number;
  /** The Tasks planning could place on no machine this pass (never a Task dispatch itself refuses). */
  skips: readonly Skip[];
  dryRun: boolean;
  log?: (line: string) => void;
}

/**
 * Keep the waiting book and hold one question for the Orchestrator for each Task that has waited
 * past the limit. A dry run reads the same book and writes nothing.
 */
export async function askAboutWaiting(
  input: WaitingInput,
): Promise<{ asked: Asked[]; waiting: WaitingFor[] }> {
  const { fleetHome, now, dryRun } = input;
  const limit = input.waitMinutes * 60_000;
  const book = readWaitingBook(fleetHome);
  const next: WaitingBook = { tasks: {} };
  const asked: Asked[] = [];
  const waiting: WaitingFor[] = [];
  const plans = new Map<string, Plan | undefined>();
  const planOf = (root: string): Plan | undefined => {
    if (!plans.has(root)) {
      try {
        plans.set(root, readPlan(root));
      } catch {
        plans.set(root, undefined);
      }
    }
    return plans.get(root);
  };
  for (const k of input.skips) {
    const key = `${k.task.spacedock}#${k.task.id}`;
    const entry = book.tasks[key] ?? { since: new Date(now).toISOString() };
    next.tasks[key] = entry;
    const plan = planOf(k.task.root);
    const open =
      plan === undefined ? undefined : openQuestionFor(plan, k.task.id);
    // After an answer the clock starts over, so a Task that still waits is asked about again in time.
    const answered = (plan?.items ?? [])
      .filter((i) => isQuestionFor(i, k.task.id))
      .map((i) => Date.parse(i.hold?.answer?.at ?? ""))
      .filter((t) => !Number.isNaN(t));
    const from = Math.max(Date.parse(entry.since), ...answered);
    const minutes = Math.max(0, Math.floor((now - from) / 60_000));
    if (open !== undefined || now - from < limit) {
      waiting.push({
        spacedock: k.task.spacedock,
        task: k.task.id,
        minutes,
        ...(open === undefined ? {} : { question: open.id }),
      });
      continue;
    }
    const one: Asked = {
      spacedock: k.task.spacedock,
      task: k.task.id,
      why: k.why,
      minutes,
    };
    if (dryRun) {
      asked.push(one);
      continue;
    }
    try {
      const prompt = clip(
        `The Director cannot place ${k.task.id} (${clip(k.task.title, 80)}) on any machine after ${minutes} minute${minutes === 1 ? "" : "s"}: ${k.why}`.replace(
          /\s+/g,
          " ",
        ),
        1000,
      );
      const item = await holdTask(k.task.root, {
        origin: k.task.id,
        prompt,
        options: questionOptions(k.why),
        reasons:
          "A placement the Director cannot make goes up to the Orchestrator as a question, not a silent skip (decision D34).",
        with: "orchestrator",
        source: DIRECTOR_QUESTION_SOURCE,
        // The Orchestrator's own answer is what is wanted: no standing order answers it first.
        noAuto: true,
        reuse: (p) => openQuestionFor(p, k.task.id),
      });
      plans.delete(k.task.root);
      asked.push({ ...one, id: item.id });
      input.log?.(
        `director: asked the Orchestrator about ${k.task.id} (${item.id}): ${k.why}`,
      );
    } catch (e) {
      input.log?.(
        `director: could not hold the question about ${k.task.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (!dryRun && JSON.stringify(book) !== JSON.stringify(next))
    writeWaitingBook(fleetHome, next);
  return { asked, waiting };
}

/** A Task that was placed after all: its open question is closed, in the Director's words. */
export async function closeQuestionOnStart(
  s: Start,
  log?: (line: string) => void,
): Promise<void> {
  try {
    const plan = readPlan(s.task.root);
    const open =
      plan === undefined ? undefined : openQuestionFor(plan, s.task.id);
    if (open === undefined) return;
    await closeNotNeeded(
      s.task.root,
      open.id,
      `the Director started ${s.task.id} on ${s.machine} as ${s.class}`,
    );
  } catch (e) {
    log?.(
      `director: could not close the question about ${s.task.id}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
