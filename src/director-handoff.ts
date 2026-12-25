// The Director as a layer of the chain (task P28.SS1.SH1.T2, decision D34). Two things it does
// beside placing work, both at zero tokens:
//   - Each start is handed to the machine it was placed on: a `director.handed` record (the
//     machine, the Task and the reason). A normal start makes no inbox line: the ledger has it,
//     and a line nobody has to act on would only pile up.
//   - A Task NO machine can take as things are (the class signed out on every machine it could go
//     to, the machine down, the route turned off, the class with no cap) for longer than the
//     charter's `director_wait_minutes` goes up to the Orchestrator as a question. A full queue is
//     no question: a Task that only waits for a cap or a slot is never asked about. There is one
//     question per cause, never one per Task, and one per episode: it stays while the cause stays,
//     answered or not, and closes when no Task waits on that cause any more, whoever started them.
//     The clock is the Task's, from when it first could not start.
// A question is told to a First Mate as one inbox line (`mate-<machine>`), on the machine where a
// First Mate runs: this one, or another through its own fleetctl. With none in reach the question
// is kept and told on a later pass, never queued where nobody looks. The line is cleared by the
// Director itself when the question is answered or its cause is gone.
// The questions are the Director's own (`<fleet home>/director/questions.json`, with
// `director.asked`, `director.answered` and `director.question_closed` records): they are not plan
// decisions, so they never reach the owner's Decisions page, never gate a Task's done and add
// nothing to the shared plan. `<fleet home>/director/waiting.json` keeps when each Task was first
// seen with no machine to go to, so the clock survives a restart and a pass run by hand.
// Standard library only.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import type { Skip, Start } from "./director.ts";
import { ledgerPath, readLedger, withLedgerLock } from "./ledger.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { MAX_LINE } from "./report.ts";

const PLAT = { platform: process.platform as Platform };

export const DIRECTOR_HANDED_KIND = "director.handed";
export const DIRECTOR_ASKED_KIND = "director.asked";
export const DIRECTOR_QUESTION_CLOSED_KIND = "director.question_closed";
export const DIRECTOR_ANSWERED_KIND = "director.answered";
/** Who the inbox line is from. */
export const DIRECTOR_SENDER = "director";
/** Closed questions kept in the file, newest last. */
const CLOSED_KEPT = 50;

type Note = (
  root: string,
  kind: string,
  data: Record<string, unknown>,
) => Promise<void>;

const clip = (s: string, n: number): string =>
  s.length <= n ? s : `${s.slice(0, n - 1)}…`;

/** Record one started Task as handed to its machine. No inbox line: nobody has to act on a start. */
export async function recordHandOff(s: Start, note: Note): Promise<void> {
  await note(s.task.root, DIRECTOR_HANDED_KIND, {
    machine: s.machine,
    task: s.task.id,
    why: s.why.slice(0, 1000),
    class: s.class,
    slot: s.slot,
    ...(s.model === undefined ? {} : { model: s.model }),
  });
}

// ---------------------------------------------------------------------------
// Tasks no machine can take, and the questions about them

export interface WaitingBook {
  /** `<spacedock>#<task>` -> when the Director first found no machine for it (ISO time), and why. */
  tasks: Record<string, { since: string; cause: string }>;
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
        const e = v as { since?: unknown; cause?: unknown };
        if (
          typeof e?.since === "string" &&
          !Number.isNaN(Date.parse(e.since)) &&
          typeof e.cause === "string"
        )
          tasks[k] = { since: e.since, cause: e.cause };
      }
      return { tasks };
    }
  } catch {
    // none yet
  }
  return { tasks: {} };
}

/** Write a file whole: to a temporary file beside it, then a rename, so a reader never sees half of it. */
function writeJson(fleetHome: string, file: string, value: unknown): void {
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface QuestionTask {
  spacedock: string;
  /** The project's folder on the Director's machine. */
  root: string;
  task: string;
}

/** Where a First Mate runs. */
export interface FirstMateTarget {
  /** The charter's name for the machine. */
  machine: string;
  /** herdr-core's name for it; absent when it is the Director's own machine. */
  core?: string;
}

/** The inbox line that told a First Mate of a question. */
export interface Told extends FirstMateTarget {
  /** The project folder, on that machine, whose inbox holds the line. */
  root: string;
  inbox: string;
  num: number;
  at: string;
  /** When the Director cleared the line (the question answered or closed). */
  cleared?: string;
}

/** A question the Director holds for the Orchestrator: one per cause, while the cause lasts. */
export interface DirectorQuestion {
  /** `DQ<n>`; a number is never used twice. */
  id: string;
  /** The level that holds it (ticket 07's `with`). */
  with: "orchestrator";
  /** What keeps every machine from taking the Tasks, as the planner names it (`login:claude-code`). */
  cause: string;
  prompt: string;
  /** The Tasks that wait on the cause, as of the last pass. */
  tasks: QuestionTask[];
  asked: string;
  state: "open" | "answered" | "closed";
  answer?: { words: string; at: string; by: string };
  closed?: { at: string; why: string };
  /** Absent until a First Mate could be told. */
  told?: Told;
}

export function questionsPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "director", "questions.json");
}

export function readQuestions(fleetHome: string): DirectorQuestion[] {
  try {
    const raw = JSON.parse(readFileSync(questionsPath(fleetHome), "utf8"));
    if (Array.isArray(raw?.questions))
      return (raw.questions as DirectorQuestion[]).filter(
        (q) =>
          q &&
          typeof q.id === "string" &&
          typeof q.cause === "string" &&
          typeof q.prompt === "string" &&
          Array.isArray(q.tasks) &&
          ["open", "answered", "closed"].includes(q.state),
      );
  } catch {
    // none yet
  }
  return [];
}

/**
 * Read the questions, change them and write them back, under the file's lock: a pass and an answer
 * at the same moment never lose each other's change. `change` returns false to write nothing.
 */
async function updateQuestions<T>(
  fleetHome: string,
  change: (all: DirectorQuestion[]) => { write: boolean; result: T },
): Promise<T> {
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  return withLedgerLock(questionsPath(fleetHome), {}, () => {
    const all = readQuestions(fleetHome);
    const { write, result } = change(all);
    if (write) {
      const live = all.filter((q) => q.state !== "closed");
      const closed = all
        .filter((q) => q.state === "closed")
        .slice(-CLOSED_KEPT);
      writeJson(fleetHome, questionsPath(fleetHome), {
        questions: [...closed, ...live],
      });
    }
    return result;
  });
}

const numberOf = (id: unknown): number =>
  typeof id === "string" ? Number(/^DQ(\d+)$/.exec(id)?.[1] ?? 0) : 0;

/**
 * The highest question number ever given: in the file, and in the `director.asked` records of the
 * projects' ledgers, so a lost file does not hand DQ1 out a second time.
 */
function highestNumber(
  questions: readonly DirectorQuestion[],
  roots: readonly string[],
): number {
  let n = Math.max(0, ...questions.map((q) => numberOf(q.id)));
  for (const root of new Set(roots)) {
    try {
      const file = ledgerPath(root);
      if (!existsSync(file)) continue;
      for (const r of readLedger(file).records)
        if (r.kind === DIRECTOR_ASKED_KIND)
          n = Math.max(n, numberOf(r.data?.question));
    } catch {
      // a ledger that cannot be read adds no number
    }
  }
  return n;
}

const folderKey = (p: string): string => normalizePath(p, PLAT).toLowerCase();
const sameFolder = (a: string, b: string): boolean =>
  folderKey(a) === folderKey(b);

/** The open questions that name a Task of the project at `root` (what `fleetctl status` shows). */
export function openQuestionsOf(
  fleetHome: string,
  root: string,
): DirectorQuestion[] {
  return readQuestions(fleetHome).filter(
    (q) => q.state === "open" && q.tasks.some((t) => sameFolder(t.root, root)),
  );
}

export class DirectorQuestionError extends Error {}

/** The Orchestrator's answer: kept on the question, which stays until its cause is gone. */
export async function answerQuestion(
  fleetHome: string,
  id: string,
  words: string,
  o: { by?: string; now?: number; note?: Note } = {},
): Promise<DirectorQuestion> {
  if (words.trim() === "")
    throw new DirectorQuestionError("the answer is empty");
  const q = await updateQuestions(fleetHome, (all) => {
    const q = all.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (q === undefined)
      throw new DirectorQuestionError(
        `no Director question ${id} (fleetctl director questions)`,
      );
    if (q.state === "closed")
      throw new DirectorQuestionError(
        `${q.id} is closed: ${q.closed?.why ?? "its cause is gone"}`,
      );
    q.state = "answered";
    q.answer = {
      words: words.trim(),
      at: new Date(o.now ?? Date.now()).toISOString(),
      by: o.by ?? "orchestrator",
    };
    return { write: true, result: q };
  });
  for (const root of new Set(q.tasks.map((t) => t.root)))
    await o.note?.(root, DIRECTOR_ANSWERED_KIND, {
      question: q.id,
      cause: q.cause,
      words: q.answer?.words ?? "",
      by: q.answer?.by ?? "",
    });
  return q;
}

/** The one line a First Mate reads for a question held for the Orchestrator. */
export function questionLine(q: DirectorQuestion): string {
  const tail = ` Answer: fleetctl director answer ${q.id} "<words>". It closes by itself when its cause is gone.`;
  return `${clip(`${q.id}, held for the Orchestrator: ${q.prompt}`, MAX_LINE - tail.length)}${tail}`;
}

/** What the Director asked, or would ask, the Orchestrator. */
export interface Asked {
  /** The question; absent in a dry run. */
  id?: string;
  cause: string;
  tasks: { spacedock: string; task: string }[];
  why: string;
  /** Whole minutes the longest-waiting Task has had no machine. */
  minutes: number;
}

/** A Task no machine can take as things are, and how long so far. */
export interface WaitingFor {
  spacedock: string;
  task: string;
  cause: string;
  minutes: number;
  /** The question that covers it, when one is held (answered or not). */
  question?: string;
}

export interface WaitingInput {
  fleetHome: string;
  now: number;
  waitMinutes: number;
  /** This pass's skips; only one with a `cause` (no machine can take it as things are) counts. */
  skips: readonly Skip[];
  /** Every project folder the pass looks at: their ledgers know the question numbers already given. */
  roots: readonly string[];
  /** Projects whose plan could not be read this pass: what is held about their Tasks is left as it is. */
  unread: readonly { name: string; root: string }[];
  dryRun: boolean;
  note: Note;
  /** Where a First Mate runs now; absent when none is in reach. */
  firstMate?: FirstMateTarget;
  /** Puts the question's line in that First Mate's inbox; rejects when it could not. */
  tell: (
    target: FirstMateTarget,
    q: DirectorQuestion,
  ) => Promise<{ root: string; inbox: string; num: number }>;
  /** Clears a line told earlier (the question answered or closed). */
  clear: (told: Told) => Promise<void>;
  log?: (line: string) => void;
}

function promptOf(tasks: readonly QuestionTask[], why: string): string {
  const ids = tasks.slice(0, 5).map((t) => t.task);
  const more = tasks.length - ids.length;
  const what =
    tasks.length === 1
      ? `${ids[0]}`
      : `${tasks.length} Tasks (${ids.join(", ")}${more > 0 ? ` and ${more} more` : ""})`;
  return clip(
    `The Director can place ${what} on no machine as things are: ${why}`.replace(
      /\s+/g,
      " ",
    ),
    1000,
  );
}

const sameTask = (a: QuestionTask, b: QuestionTask) =>
  a.spacedock === b.spacedock && a.task === b.task;

/**
 * Keep the waiting book and the questions: ask once for each cause that has kept a Task from every
 * machine past the limit, keep each question's Tasks current, close a question whose cause no Task
 * waits on any more, tell a First Mate of each open question not told yet and clear the lines of
 * the ones that are over. A dry run reads the same files and writes nothing.
 */
export async function askAboutWaiting(
  input: WaitingInput,
): Promise<{ asked: Asked[]; waiting: WaitingFor[]; closed: string[] }> {
  const { fleetHome, now, dryRun } = input;
  const limit = input.waitMinutes * 60_000;
  const iso = new Date(now).toISOString();
  const book = readWaitingBook(fleetHome);
  const next: WaitingBook = { tasks: {} };
  const unreadNames = new Set(input.unread.map((u) => u.name));
  const unreadRoots = new Set(input.unread.map((u) => folderKey(u.root)));
  const isUnread = (t: QuestionTask) => unreadRoots.has(folderKey(t.root));
  // A project whose plan could not be read keeps its clocks: its Tasks are not known to have started.
  for (const [key, entry] of Object.entries(book.tasks))
    if (unreadNames.has(key.slice(0, key.lastIndexOf("#"))))
      next.tasks[key] = entry;

  const byCause = new Map<
    string,
    { tasks: QuestionTask[]; why: string; longest: number }
  >();
  const minutesOf = new Map<string, number>();
  for (const k of input.skips) {
    if (k.cause === undefined) continue;
    const key = `${k.task.spacedock}#${k.task.id}`;
    // The clock is the Task's, from when it first could not start: it runs on while the cause
    // changes (a machine dropping off and back) and stops only when the Task starts or can start.
    const entry = { since: book.tasks[key]?.since ?? iso, cause: k.cause };
    next.tasks[key] = entry;
    const waited = Math.max(0, now - Date.parse(entry.since));
    minutesOf.set(key, Math.floor(waited / 60_000));
    const g = byCause.get(k.cause) ?? { tasks: [], why: k.why, longest: 0 };
    g.tasks.push({
      spacedock: k.task.spacedock,
      root: k.task.root,
      task: k.task.id,
    });
    g.longest = Math.max(g.longest, waited);
    byCause.set(k.cause, g);
  }

  const asked: Asked[] = [];
  const closed: string[] = [];
  /** Bring the questions up to date with this pass; in a dry run the result is thrown away. */
  const settle = (questions: DirectorQuestion[]): DirectorQuestion[] => {
    const liveFor = (cause: string) =>
      questions.find((x) => x.cause === cause && x.state !== "closed");
    // A question follows its Tasks when what holds them back changes: it takes the new cause, so
    // the same stuck Tasks are not asked about a second time.
    for (const q of questions) {
      if (q.state === "closed" || byCause.has(q.cause)) continue;
      for (const [cause, g] of byCause) {
        if (liveFor(cause) !== undefined) continue;
        if (!g.tasks.some((t) => q.tasks.some((u) => sameTask(t, u)))) continue;
        q.cause = cause;
        q.prompt = promptOf(g.tasks, g.why);
        break;
      }
    }
    let n: number | undefined;
    for (const [cause, g] of byCause) {
      const q = liveFor(cause);
      if (q !== undefined) {
        q.tasks = [
          ...g.tasks,
          ...q.tasks.filter(
            (t) => isUnread(t) && !g.tasks.some((u) => sameTask(t, u)),
          ),
        ];
        continue;
      }
      // Tasks a question already covers under another cause are not asked about again.
      const covered = questions.some(
        (x) =>
          x.state !== "closed" &&
          byCause.has(x.cause) &&
          g.tasks.every((t) => x.tasks.some((u) => sameTask(t, u))),
      );
      if (covered || g.longest < limit) continue;
      const one: Asked = {
        cause,
        tasks: g.tasks.map((t) => ({ spacedock: t.spacedock, task: t.task })),
        why: g.why,
        minutes: Math.floor(g.longest / 60_000),
      };
      if (dryRun) {
        asked.push(one);
        continue;
      }
      n = (n ?? highestNumber(questions, input.roots)) + 1;
      const made: DirectorQuestion = {
        id: `DQ${n}`,
        with: "orchestrator",
        cause,
        prompt: promptOf(g.tasks, g.why),
        tasks: g.tasks,
        asked: iso,
        state: "open",
      };
      questions.push(made);
      asked.push({ ...one, id: made.id });
    }
    for (const q of questions) {
      if (q.state === "closed" || byCause.has(q.cause)) continue;
      // Its Tasks may still be stuck in a project whose plan could not be read: it stays as it is.
      if (q.tasks.some(isUnread)) continue;
      if (dryRun) continue;
      q.state = "closed";
      q.closed = { at: iso, why: "no Task waits on it any more" };
      closed.push(q.id);
    }
    return questions;
  };

  const questions = dryRun
    ? settle(readQuestions(fleetHome))
    : await updateQuestions(fleetHome, (all) => {
        const before = JSON.stringify(all);
        settle(all);
        return { write: JSON.stringify(all) !== before, result: all };
      });

  const waiting: WaitingFor[] = [];
  for (const [cause, g] of byCause) {
    const q = questions.find((x) => x.cause === cause && x.state !== "closed");
    for (const t of g.tasks)
      waiting.push({
        spacedock: t.spacedock,
        task: t.task,
        cause,
        minutes: minutesOf.get(`${t.spacedock}#${t.task}`) ?? 0,
        ...(q === undefined ? {} : { question: q.id }),
      });
  }
  if (dryRun) return { asked, waiting, closed };

  if (JSON.stringify(book) !== JSON.stringify(next))
    writeJson(fleetHome, waitingBookPath(fleetHome), next);
  for (const a of asked) {
    const q = questions.find((x) => x.id === a.id) as DirectorQuestion;
    for (const root of new Set(q.tasks.map((t) => t.root)))
      await input.note(root, DIRECTOR_ASKED_KIND, {
        question: q.id,
        with: q.with,
        cause: q.cause,
        tasks: q.tasks.filter((t) => t.root === root).map((t) => t.task),
        why: a.why.slice(0, 1000),
      });
    input.log?.(`director: asked the Orchestrator (${q.id}): ${q.prompt}`);
  }
  for (const id of closed) {
    const q = questions.find((x) => x.id === id) as DirectorQuestion;
    for (const root of new Set(q.tasks.map((t) => t.root)))
      await input.note(root, DIRECTOR_QUESTION_CLOSED_KIND, {
        question: q.id,
        cause: q.cause,
        why: q.closed?.why ?? "",
      });
    input.log?.(`director: closed ${q.id}: ${q.closed?.why ?? ""}`);
  }

  // Tell a First Mate of each open question not told yet. With none in reach, or when the line
  // could not be put, the question is kept as it is and told on a later pass.
  for (const q of questions) {
    if (q.state !== "open" || q.told !== undefined) continue;
    const target = input.firstMate;
    if (target === undefined) {
      input.log?.(
        `director: ${q.id} is kept: no First Mate is in reach to be told; it is told on a later pass`,
      );
      continue;
    }
    try {
      const put = await input.tell(target, q);
      const told: Told = { ...target, ...put, at: iso };
      await updateQuestions(fleetHome, (all) => {
        const mine = all.find((x) => x.id === q.id);
        if (mine === undefined) return { write: false, result: undefined };
        mine.told = told;
        return { write: true, result: undefined };
      });
      q.told = told;
      input.log?.(
        `director: told ${target.machine}'s First Mate of ${q.id} (${put.inbox} ${put.num})`,
      );
    } catch (e) {
      input.log?.(
        `director: could not tell ${target.machine}'s First Mate of ${q.id}; it is kept and told on a later pass: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  // A question that is over takes its line with it.
  for (const q of questions) {
    const told = q.told;
    if (q.state === "open" || told === undefined || told.cleared !== undefined)
      continue;
    try {
      await input.clear(told);
      await updateQuestions(fleetHome, (all) => {
        const mine = all.find((x) => x.id === q.id);
        if (mine?.told === undefined)
          return { write: false, result: undefined };
        mine.told.cleared = iso;
        return { write: true, result: undefined };
      });
      told.cleared = iso;
    } catch (e) {
      input.log?.(
        `director: could not clear the line of ${q.id} on ${told.machine}; tried again on a later pass: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return { asked, waiting, closed };
}
