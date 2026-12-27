// An answer on the Decisions page wakes the First Mate (task P10.SS1.SH1.T129). On 18 Dec the owner answered two
// decisions (cloudroom P1.SS1.SH1.T2.D1 at 13:21Z, PRMLLMLibrary P1.SS1.SH1.T13.D9 at 13:16Z) and the First Mate did
// not see them for two hours, and told him they were still waiting: an answer released the task in the plan, but
// nothing told the First Mate, so it saw the answer only when it next read bearings.
//
// Now the watcher, every few seconds, reads each registered spacedock's answered decisions (the plan's holds and
// the decision files, src/hold.ts `answeredHolds`, so an answer made on another machine counts once its plan or file
// is here) and queues one wake per answer the owner gave, the same queue a done report uses (src/wake-queue.ts):
// the decision id, the project and his words. An automatic answer (the standing order's, a review's or a merge's,
// src/review-close.ts `isAutomatic`) queues none.
//
// Which answers count: those made at or after the first time this pass ran on this fleet home (kept in
// `<fleet home>/watcher/answer-wakes.json`), so the first start does not tell a backlog of old answers; an answer
// made while the watcher was down is told when it comes back. A wake is named after the project and the decision,
// so it is queued once, however many passes see it. A spacedock is read again only when its plan or decision files
// changed (their times), so a pass costs a few stats.
//
// Told on the plan home only (task P10.SS1.SH1.T144): the state above is per fleet home, so the watcher on each machine read
// the same answer (it reaches every machine through git) and told its own First Mate: on 18 Dec the PC queued the
// D37 answers at 17:47 and 17:51 and the Mac queued the same two nine and twenty-seven seconds later, and the owner saw
// each reach the First Mate twice. Like the automatic approvals (src/auto-approve-home.ts), only the plan home tells; with
// no plan home set every machine is its own home, as before.
//
// Told once, for good (task P10.SS1.SH1.T138): the state file also keeps `told`, each answer queued as `<id>|<at>`. The
// queue's own check is a file named after the project and the decision, which a cleared queue, a renamed project or a
// second fleet home defeats; on 18 Dec four answers already acted on came back in four wakes.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DECISIONS_DIR } from "./decision-files.ts";
import { DOCS_PROMPT } from "./docs-publish.ts";
import { answeredHolds } from "./hold.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import { oldPlanPath } from "./plan-old.ts";
import { sharedPlanPath } from "./plan-share.ts";
import { type AnswerBy, planPath } from "./plan-store.ts";
import { isAutomatic } from "./review-close.ts";
import {
  ANSWER_REASON,
  enqueueWake,
  type WakeEntry,
  wakeQueuePaths,
} from "./wake-queue.ts";
import { refuseRealWrite } from "./test-guard.ts";

export { ANSWER_REASON };
/** The wake state of an owner's answer. */
export const ANSWER_STATE = "answered";
/** How often the watcher looks for new answers. Default 5 s: a wake well inside a minute. */
export const ANSWER_EVERY_MS = 5_000;
/** An answer older than this is never told, whatever the state file says. */
const MAX_AGE_MS = 7 * 24 * 3600_000;

/**
 * True when an answer is the owner's own: words that are not an automatic approval's, and (task P10.SS1.SH1.T134) not
 * recorded as the First Mate's. An answer from before `by` was recorded has none and counts as his.
 */
export function isOwnerAnswer(
  words: string | undefined,
  by?: AnswerBy,
): boolean {
  return (
    typeof words === "string" &&
    words.trim() !== "" &&
    !isAutomatic(words) &&
    (by === undefined || by === "fleet-admiral")
  );
}

/** Where the pass keeps since when answers count. */
export function answerWakesState(fleetHome: string): string {
  return join(fleetHome, "watcher", "answer-wakes.json");
}

interface AnswerState {
  since: string;
  /** Answers already told, as `answerKey`s: an answer is told once, whatever its project's name or the queue holds. */
  told: string[];
}

/** Keeps the told list from growing for ever; an answer older than MAX_AGE_MS is never told anyway. */
const MAX_TOLD = 2000;

/** What names one answer for good: the decision id and the moment it was given, not the project's name. */
export function answerKey(a: { id: string; at: string }): string {
  return `${a.id}|${a.at}`;
}

function readState(fleetHome: string, now: Date): AnswerState {
  const file = answerWakesState(fleetHome);
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as {
      since?: unknown;
      told?: unknown;
    };
    if (typeof v.since === "string" && !Number.isNaN(Date.parse(v.since)))
      return {
        since: v.since,
        told: Array.isArray(v.told)
          ? v.told.filter((x): x is string => typeof x === "string")
          : [],
      };
  } catch {
    // first pass on this fleet home
  }
  const state = { since: now.toISOString(), told: [] };
  writeState(fleetHome, state);
  return state;
}

function writeState(fleetHome: string, state: AnswerState): void {
  mkdirSync(join(fleetHome, "watcher"), { recursive: true });
  const file = answerWakesState(fleetHome);
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(
    tmp,
    `${JSON.stringify({ since: state.since, told: state.told.slice(-MAX_TOLD) })}\n`,
  );
  renameSync(tmp, file);
}

/** One line, the words kept exact apart from line breaks. */
const oneLine = (s: string): string => s.replace(/\s*\r?\n\s*/g, " ").trim();

/** The wake an owner's answer calls for. */
export function answerWake(
  spacedock: string,
  a: {
    id: string;
    origin?: string;
    prompt: string;
    option: string;
    words: string;
    at: string;
  },
): WakeEntry {
  const chose =
    a.option === "custom" || oneLine(a.words) === oneLine(a.option)
      ? ""
      : ` chose "${oneLine(a.option)}";`;
  const about = a.origin === undefined ? "" : ` on ${a.origin}`;
  // The docs question answered in words only publishes nothing until they are settled (task P30.SS2.SH5.T6).
  const settle =
    a.prompt === DOCS_PROMPT && a.option === "custom"
      ? " Nothing is published until you say what these words mean: fleetctl hold docs-answer publish|not-now|ask."
      : "";
  return {
    id: `answer-${spacedock}-${a.id}`,
    ts: a.at,
    spacedock,
    state: ANSWER_STATE,
    line: `the Fleet Admiral answered ${a.id}${about} in ${spacedock} ("${oneLine(a.prompt)}"):${chose} the Fleet Admiral's words: "${oneLine(a.words)}". Act on it now.${settle}`,
    reason: ANSWER_REASON,
  };
}

/** Per spacedock, the file times last read, so an unchanged one is not read again. */
export type AnswerSeen = Map<string, string>;

function stamp(root: string): string {
  const t = (p: string): string => {
    try {
      return String(statSync(p).mtimeMs);
    } catch {
      return "-";
    }
  };
  const dir = join(root, DECISIONS_DIR);
  let files: string[] = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => `${f}:${t(join(dir, f))}`);
  } catch {
    // no decision files
  }
  return [
    t(planPath(root)),
    t(sharedPlanPath(root)),
    t(oldPlanPath(root)), // an answer given on a machine with an older FleetCommand
    ...files,
  ].join("|");
}

export interface AnswerPassOptions {
  now?: () => Date;
  /** Whether this machine is the plan home; by default read from the fleet settings (`fleetctl plan home`). */
  isHome?: boolean;
  /** File times per spacedock from the last pass (the watcher keeps one). */
  seen?: AnswerSeen;
  log?: (line: string) => void;
}

/**
 * One pass: queue a wake for each owner answer, in the given spacedocks, made since answers began to count and
 * not queued before. Returns the wakes queued now.
 */
export function answerWakePass(
  fleetHome: string,
  spacedocks: readonly { name: string; path: string; exists?: boolean }[],
  o: AnswerPassOptions = {},
): WakeEntry[] {
  const home =
    o.isHome ?? isPlanHome(planHome({ fleetHome }), {}, { fleetHome });
  if (!home) return [];
  const now = (o.now ?? (() => new Date()))();
  const state = readState(fleetHome, now);
  const told = new Set(state.told);
  const floor = Math.max(Date.parse(state.since), now.getTime() - MAX_AGE_MS);
  const paths = wakeQueuePaths(fleetHome);
  const out: WakeEntry[] = [];
  let changed = false;
  for (const s of spacedocks) {
    if (s.exists === false) continue;
    const mark = stamp(s.path);
    if (o.seen?.get(s.path) === mark) continue;
    let holds: ReturnType<typeof answeredHolds>;
    try {
      holds = answeredHolds(s.path);
    } catch (e) {
      o.log?.(
        `answers ${s.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
      continue;
    }
    o.seen?.set(s.path, mark);
    for (const a of holds) {
      const at = Date.parse(a.at);
      if (Number.isNaN(at) || at < floor || !isOwnerAnswer(a.words, a.by))
        continue;
      // Task P10.SS1.SH1.T138: told once, for good. The queue's own check (a file named after the project and the
      // decision) is lost when the queue is cleared, the project is named differently or the answer reaches a second
      // fleet home, and each time the First Mate was told the same answers again.
      const key = answerKey(a);
      if (told.has(key)) continue;
      const w = answerWake(s.name, a);
      told.add(key);
      state.told.push(key);
      changed = true;
      if (enqueueWake(paths, w)) out.push(w);
    }
  }
  if (changed) writeState(fleetHome, state);
  return out;
}
