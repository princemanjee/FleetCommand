// The watcher wakes the level that holds a question (task P28.SS5.SH1.T1; the rules are in src/hold-levels.ts).
//
//   - One wake for each question and level. The hold itself says that its holder was woken (`woken`), so no pass, no
//     restart and no other machine asks again; a question passed up has a new holder, who is woken once.
//   - A question never waits for a level that does not run: it moves to the next one up that does, at the end the First
//     Mate, and its path says which levels were not there. While no First Mate runs anywhere for `MATE_GONE_MS`, it goes
//     on to the owner.
//   - A wake that waits when its question was answered or moved leaves the queue.
//
// The machine that held the decision does this, since the report is in its ledger and it needs no other machine for it.
// The plan home takes over what that machine left alone for `TAKE_OVER_MS`. The Decisions page shows the owner a
// question whose holder was not woken in time (mods/fleet-view/decisionspec.js `waitsOnMe`), should no watcher run.
import { statSync } from "node:fs";
import { loadCharter } from "./charter.ts";
import {
  readDecisionFiles,
  recordDecision,
  thisMachine,
} from "./decision-files.ts";
import { normalizeOptions } from "./decision-options.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import { passUp } from "./hold.ts";
import {
  CATEGORY_WORDS,
  type Category,
  type Holder,
  heldSince,
  holderName,
  holderOf,
  holdersAbove,
  ownersOnly,
  waitsForOwner,
} from "./hold-levels.ts";
import type { LedgerRecord } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import { sharedPlanPath } from "./plan-share.ts";
import {
  type Hold,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import {
  holdOfReport,
  holdReportedDecisions,
  reportedDecisions,
} from "./reported-decisions.ts";
import {
  type CoreView,
  coreView,
  holderTerminal,
  type QueuedQuestion,
  standingQueuePaths,
} from "./standing-orchestrators.ts";
import {
  enqueueWake,
  FIRST_MATE_ROLE,
  ROLE_LABEL,
  type WakeEntry,
  wakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

export const QUESTION_EVERY_MS = 5_000;
export const QUESTION_REASON = "question";
/** How long the machine that held a question may leave it before the plan home acts. */
export const TAKE_OVER_MS = 10 * 60_000;
/** How long a question waits for a First Mate that runs nowhere before it goes to the owner. */
export const MATE_GONE_MS = 10 * 60_000;

/** The wake's id without its step: one question of one project. */
const wakeName = (spacedock: string, id: string): string =>
  `question-${spacedock}-${id}-`;

export const isQuestionWake = (
  e: Pick<WakeEntry, "id" | "reason">,
  spacedock: string,
  id: string,
): boolean =>
  e.reason === QUESTION_REASON && e.id.startsWith(wakeName(spacedock, id));

/** What the holder reads. */
export function questionLine(
  spacedock: string,
  item: PlanItem,
  at: Holder,
): string {
  const h = item.hold as Hold;
  const from =
    h.asker === undefined
      ? `the Commander of ${h.origin}`
      : `the Fighter of ${h.asker}`;
  const options = normalizeOptions(h.options)
    .map(
      (o, i) => `${i + 1}. ${o.text}${o.recommended ? " (recommended)" : ""}`,
    )
    .join("; ");
  const step = h.path?.at(-1);
  const climbed =
    step === undefined
      ? ""
      : ` It came up from the ${step.from}: ${step.why.replace(/[.\s]+$/, "")}.`;
  const by = at.level === "orchestrator" ? "first-mate" : at.level;
  const up = `fleetctl hold up ${item.id} '<why>'`;
  const how = ownersOnly(h)
    ? `It is ${CATEGORY_WORDS[h.category as Category]}, which only the owner answers: pass it up with ${up}`
    : `Answer it with fleetctl answer ${item.id} --by ${by} --option <number>, or pass it up with ${up}`;
  return `a question waits for you: ${item.id} in ${spacedock}, from ${from}: "${h.prompt.replace(/\s+/g, " ").trim()}" Options: ${options}.${climbed} ${how}.`;
}

export interface QuestionPassOptions extends CoreView {
  fleetHome: string;
  spacedocks: readonly { name: string; path: string; exists?: boolean }[];
  now?: () => number;
  /** This machine's name in the decision files (tests). */
  machine?: string;
}

export interface QuestionPass {
  /** `<id>: <who was woken>`. */
  woken: string[];
  /** `<id>: <who has it now>`. */
  moved: string[];
  problems: string[];
}

const isOpen = (i: PlanItem): boolean =>
  i.hold?.state === "open" && !waitsForOwner(i.hold);

/** The questions of a plan that a level below the owner holds. */
export const levelQuestions = (plan: Plan): PlanItem[] =>
  plan.items.filter(isOpen);

/** One pass over the projects: moves each question on to a level that runs, and wakes that level once. */
export async function questionPass(
  o: QuestionPassOptions,
): Promise<QuestionPass> {
  const out: QuestionPass = { woken: [], moved: [], problems: [] };
  for (const s of o.spacedocks) {
    if (s.exists === false) continue;
    try {
      await passOver(s, o, out);
    } catch (e) {
      out.problems.push(
        `${s.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return out;
}

async function passOver(
  s: { name: string; path: string },
  o: QuestionPassOptions,
  out: QuestionPass,
): Promise<void> {
  const plan = readPlan(s.path);
  if (plan === undefined) return;
  const now = (o.now ?? Date.now)();
  const mates = wakeQueuePaths(o.fleetHome);
  const others = standingQueuePaths(o.fleetHome);
  const files = readDecisionFiles(s.path);
  const me = thisMachine({ machine: o.machine });
  const home = isPlanHome(
    planHome({ fleetHome: o.fleetHome }),
    {},
    { fleetHome: o.fleetHome },
  );
  const dock = spacedockNameOf(
    loadCharter(s.path).charter,
    s.path,
    process.platform as Platform,
  );
  const mateUp =
    o.machines.some((m) => m.state !== "connected") || o.terminals.some(isMate);

  for (const q of levelQuestions(plan)) {
    const hold = q.hold as Hold;
    const since = Date.parse(hold.woken ?? heldSince(hold) ?? "") || 0;
    const mine = files.get(q.id)?.held_on ?? me;
    if (mine !== me && !(home && now - since > TAKE_OVER_MS)) continue;
    const next = nextHolder(plan, hold, dock, o.terminals, {
      mateGone: !mateUp && now - since > MATE_GONE_MS,
    });
    let item = q;
    if (next !== undefined) {
      const moved = await passUp(s.path, q.id, {
        why: next.why,
        by: "watcher",
        to: next.to,
        from: hold,
        now: new Date(now),
      });
      if (moved === undefined) continue; // answered or passed up since: the next pass sees it
      out.moved.push(`${q.id}: ${holderName(next.to)}`);
      item = moved.item;
    }
    const held = item.hold as Hold;
    if (held.woken !== undefined || waitsForOwner(held)) continue;
    const at = holderOf(plan, held);
    const step = held.path?.length ?? 0;
    const entry: QueuedQuestion = {
      id: `${wakeName(s.name, item.id)}${step}`,
      ts: new Date(now).toISOString(),
      spacedock: s.name,
      actor: `cmd-${held.origin}`,
      state: "needs-decision",
      line: questionLine(s.name, item, at),
      reason: QUESTION_REASON,
      question: { id: item.id, step, holder: at, dock },
    };
    enqueueWake(at.level === "orchestrator" ? mates : others, entry);
    await markWoken(s.path, item.id, step, entry.ts);
    out.woken.push(`${item.id}: ${holderName(at)}`);
  }

  // What waits for a question that was answered, or that another level holds now, is told no more. A wake another
  // machine handed over is that machine's to take back.
  const after = new Map(
    levelQuestions(readPlan(s.path) ?? plan).map((i) => [
      i.id,
      i.hold?.path?.length ?? 0,
    ]),
  );
  for (const paths of [mates, others])
    withdrawWakes(paths, (e) => {
      const q = (e as Partial<QueuedQuestion>).question;
      return (
        e.reason === QUESTION_REASON &&
        e.spacedock === s.name &&
        e.from === undefined &&
        q !== undefined &&
        after.get(q.id) !== q.step
      );
    });
}

const isMate = (t: Terminal): boolean =>
  t.state !== "finished" &&
  [FIRST_MATE_ROLE, "orchestrator"].includes(t.labels?.[ROLE_LABEL] ?? "");

/** Who gets the question instead, when its holder does not run; undefined while it does. */
function nextHolder(
  plan: Plan,
  hold: Hold,
  dock: string,
  terminals: readonly Terminal[],
  o: { mateGone: boolean },
): { to: Holder; why: string } | undefined {
  const chain = holdersAbove(plan, hold.origin, "fighter");
  const absent: string[] = [];
  for (const h of chain.slice(chain.findIndex((x) => x.level === hold.with))) {
    const up =
      h.level === "owner" ||
      (h.level === "orchestrator"
        ? !(o.mateGone && hold.with === "orchestrator")
        : holderTerminal(terminals, dock, h) !== undefined);
    if (!up) {
      absent.push(holderName(h));
      continue;
    }
    if (absent.length === 0) return undefined;
    return {
      to: h,
      why: `${absent.join(", ")} ${absent.length === 1 ? "does" : "do"} not run`,
    };
  }
  return undefined;
}

async function markWoken(
  root: string,
  id: string,
  step: number,
  at: string,
): Promise<void> {
  await updatePlan(root, {}, (plan) => {
    const item = plan?.items.find((i) => i.id === id);
    if (
      plan === undefined ||
      item?.hold === undefined ||
      !isOpen(item) ||
      (item.hold.path?.length ?? 0) !== step
    )
      return { plan: undefined, result: undefined };
    const hold = { ...item.hold, woken: at };
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) => (i.id === id ? { ...i, hold } : i)),
      },
      result: undefined,
    };
  });
  await recordDecision(root, id);
}

// ---------------------------------------------------------------------------
// The watcher's side

export interface QuestionRuntime {
  /** Per project, its plan's file times when it had no such question. */
  seen: Map<string, string>;
  /** The projects that had one at the last look. */
  open: Set<string>;
  /** Reports whose own wake was left out because a level holds the question; kept until that is certain. */
  asked: { spacedock: string; record: LedgerRecord; wake: WakeEntry }[];
}

const rootOf = (fleetHome: string, name: string): string | undefined =>
  listSpacedocks({ fleetHome }).find((s) => s.exists && s.name === name)?.path;

/** Whether the question in a needs-decision report is, or is about to be, held by a level of the chain. */
export function heldByLevels(
  fleetHome: string | undefined,
  spacedock: string,
  record: LedgerRecord,
): boolean {
  const [d] = reportedDecisions([record]);
  if (d === undefined) return false;
  try {
    const root = rootOf(fleetHome ?? getFleetHome(), spacedock);
    const plan = root === undefined ? undefined : readPlan(root);
    const task = plan?.items.find((i) => i.id === d.task);
    if (plan === undefined || task?.level !== "task") return false;
    const had = holdOfReport(plan, d);
    return had === undefined
      ? task.status !== "done" && task.hold === undefined
      : had.hold?.with !== undefined;
  } catch {
    return false; // a plan that cannot be read: the First Mate is woken as before
  }
}

/** Each report left out above has its decision now, or its own wake goes to the First Mate after all. */
async function settleAsked(
  r: QuestionRuntime,
  fleetHome: string,
): Promise<void> {
  for (const a of r.asked.splice(0)) {
    let held = false;
    try {
      const root = rootOf(fleetHome, a.spacedock);
      const [d] = reportedDecisions([a.record]);
      if (root !== undefined && d !== undefined) {
        await holdReportedDecisions(root);
        const plan = readPlan(root);
        const hold = plan && holdOfReport(plan, d)?.hold;
        held = hold?.with !== undefined || hold?.state === "answered";
      }
    } catch {
      // not held: told below
    }
    if (!held) enqueueWake(wakeQueuePaths(fleetHome), a.wake);
  }
}

const markOf = (root: string): string =>
  [planPath(root), sharedPlanPath(root)]
    .map((f) => {
      try {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "-";
      }
    })
    .join("|");

export interface QuestionTickOptions {
  fleetHome: string;
  /** `null`: this watcher has no core, so no level runs that it could wake but the First Mate. */
  connect?: ConnectOptions | null;
  view?: () => Promise<CoreView>;
  log?: (line: string) => void;
}

/** The watcher's pass. The core is asked only while some level below the owner holds a question. */
export async function questionTick(
  r: QuestionRuntime,
  o: QuestionTickOptions,
): Promise<void> {
  if (r.asked.length > 0) await settleAsked(r, o.fleetHome);
  const docks = listSpacedocks({ fleetHome: o.fleetHome }).filter((s) => {
    if (!s.exists) return false;
    const mark = markOf(s.path);
    if (r.seen.get(s.path) === mark) return false;
    try {
      const plan = readPlan(s.path);
      if (plan !== undefined && levelQuestions(plan).length > 0) {
        r.open.add(s.path);
        return true;
      }
    } catch (e) {
      o.log?.(`questions: not read: ${s.name}: ${(e as Error).message}`);
    }
    // It goes through the pass once more, so a wake for a question answered since leaves the queue.
    r.seen.set(s.path, mark);
    return r.open.delete(s.path);
  });
  if (docks.length === 0) return;
  const view =
    o.view !== undefined
      ? await o.view()
      : o.connect === null
        ? { terminals: [], machines: [] }
        : await coreView(o.connect ?? undefined);
  const p = await questionPass({
    fleetHome: o.fleetHome,
    spacedocks: docks,
    ...view,
  });
  for (const l of p.moved) o.log?.(`questions: passed up ${l}`);
  for (const l of p.woken) o.log?.(`questions: woke for ${l}`);
  for (const l of p.problems) o.log?.(`questions: ${l}`);
}
