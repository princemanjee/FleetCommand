// The Director as a layer of the chain (task P28.SS1.SH1.T2, decision D34). Two things it does
// beside placing work, both at zero tokens:
//   - Each start is handed to the machine it was placed on: a `director.handed` record (the
//     machine, the Task and the reason) and, where a First Mate runs on that machine, one line in
//     its inbox (`mate-<machine>`, read with `fleetctl inbox list mate-<machine>`). A machine with
//     no First Mate gets the record alone, so no line piles up unread.
//   - A Task NO machine can take as things are (the class signed out on every machine it could go
//     to, the machine down, the route turned off, the class with no cap) for longer than the
//     charter's `director_wait_minutes` goes up to the Orchestrator as a question. A full queue is
//     no question: a Task that only waits for a cap or a slot is never asked about. There is one
//     question per cause, never one per Task, and one per episode: it stays while the cause stays,
//     answered or not, and closes when no Task waits on that cause any more, whoever started them.
// The questions are the Director's own (`<fleet home>/director/questions.json`, with
// `director.asked` and `director.question_closed` records): they are not plan decisions, so they
// never reach the owner's Decisions page, never gate a Task's done and add nothing to the shared
// plan. `<fleet home>/director/waiting.json` keeps when each Task was first seen with no machine
// to go to, so the clock survives a restart and a pass run by hand.
// Standard library only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { machineInbox } from "./chain.ts";
import type { Skip, Start } from "./director.ts";
import { sendInbox } from "./inbox.ts";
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

/** The one line a machine's First Mate reads for a Task handed to it. */
export function handedLine(s: Start): string {
  const head = `The Director handed you ${s.task.id} (${clip(s.task.title, 80)}), started on ${s.machine} as ${s.class}${s.model === undefined ? "" : ` (${s.model})`}: `;
  return clip(`${head}${s.why}`.replace(/\s+/g, " "), MAX_LINE);
}

/**
 * Hand one started Task to its machine: the record always, and the inbox line only where a First
 * Mate runs to read it. An inbox that cannot be written still leaves the record, with the reason.
 */
export async function handToFirstMate(
  s: Start,
  hasFirstMate: boolean,
  note: Note,
  log?: (line: string) => void,
): Promise<{ inbox?: string; num?: number }> {
  const inbox = machineInbox(s.machine);
  let num: number | undefined;
  let problem: string | undefined;
  if (hasFirstMate) {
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
  }
  await note(s.task.root, DIRECTOR_HANDED_KIND, {
    machine: s.machine,
    task: s.task.id,
    why: s.why.slice(0, 1000),
    class: s.class,
    slot: s.slot,
    ...(s.model === undefined ? {} : { model: s.model }),
    ...(hasFirstMate ? { inbox } : { first_mate: false }),
    ...(num === undefined ? {} : { num }),
    ...(problem === undefined ? {} : { inbox_error: problem }),
  });
  return {
    ...(hasFirstMate ? { inbox } : {}),
    ...(num === undefined ? {} : { num }),
  };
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

function writeJson(fleetHome: string, file: string, value: unknown): void {
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export interface QuestionTask {
  spacedock: string;
  /** The project's folder on the Director's machine. */
  root: string;
  task: string;
}

/** A question the Director holds for the Orchestrator: one per cause, while the cause lasts. */
export interface DirectorQuestion {
  /** `DQ<n>`. */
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

function writeQuestions(fleetHome: string, all: DirectorQuestion[]): void {
  const live = all.filter((q) => q.state !== "closed");
  const closed = all.filter((q) => q.state === "closed").slice(-CLOSED_KEPT);
  writeJson(fleetHome, questionsPath(fleetHome), {
    questions: [...closed, ...live],
  });
}

const sameFolder = (a: string, b: string): boolean =>
  normalizePath(a, PLAT).toLowerCase() === normalizePath(b, PLAT).toLowerCase();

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
  const all = readQuestions(fleetHome);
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
  writeQuestions(fleetHome, all);
  for (const root of new Set(q.tasks.map((t) => t.root)))
    await o.note?.(root, DIRECTOR_ANSWERED_KIND, {
      question: q.id,
      cause: q.cause,
      words: q.answer.words,
      by: q.answer.by,
    });
  return q;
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
  dryRun: boolean;
  note: Note;
  /** Tells the Orchestrator a question is held; called once per question. */
  wake?: (q: DirectorQuestion) => void;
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

/**
 * Keep the waiting book and the questions: ask once for each cause that has kept a Task from every
 * machine past the limit, keep each question's Tasks current, and close a question whose cause no
 * Task waits on any more. A dry run reads the same files and writes nothing.
 */
export async function askAboutWaiting(
  input: WaitingInput,
): Promise<{ asked: Asked[]; waiting: WaitingFor[]; closed: string[] }> {
  const { fleetHome, now, dryRun } = input;
  const limit = input.waitMinutes * 60_000;
  const iso = new Date(now).toISOString();
  const book = readWaitingBook(fleetHome);
  const next: WaitingBook = { tasks: {} };
  const questions = readQuestions(fleetHome);
  const before = JSON.stringify(questions);
  const asked: Asked[] = [];
  const waiting: WaitingFor[] = [];
  const closed: string[] = [];

  const byCause = new Map<
    string,
    { tasks: QuestionTask[]; why: string; longest: number }
  >();
  const minutesOf = new Map<string, number>();
  for (const k of input.skips) {
    if (k.cause === undefined) continue;
    const key = `${k.task.spacedock}#${k.task.id}`;
    const had = book.tasks[key];
    // The clock is the Task's, from when it first could not start: it runs on while the cause
    // changes (a machine dropping off and back) and stops only when the Task starts or can start.
    const entry = { since: had?.since ?? iso, cause: k.cause };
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

  // A question follows its Tasks when what holds them back changes: it takes the new cause, so the
  // same stuck Tasks are not asked about a second time.
  const liveFor = (cause: string) =>
    questions.find((x) => x.cause === cause && x.state !== "closed");
  const sameTask = (a: QuestionTask, b: QuestionTask) =>
    a.spacedock === b.spacedock && a.task === b.task;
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

  for (const [cause, g] of byCause) {
    const q = liveFor(cause);
    if (q !== undefined) {
      q.tasks = g.tasks;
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
    const n = Math.max(
      0,
      ...questions.map((x) => Number(/^DQ(\d+)$/.exec(x.id)?.[1] ?? 0)),
    );
    const made: DirectorQuestion = {
      id: `DQ${n + 1}`,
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
    if (dryRun) continue;
    q.state = "closed";
    q.closed = { at: iso, why: "no Task waits on it any more" };
    closed.push(q.id);
  }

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
  if (JSON.stringify(questions) !== before)
    writeQuestions(fleetHome, questions);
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
    try {
      input.wake?.(q);
    } catch (e) {
      input.log?.(
        `director: could not wake the Orchestrator for ${q.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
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
  return { asked, waiting, closed };
}
