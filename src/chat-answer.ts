// The First Mate's answer to a chat line reaches the chat (task P10.SS1.SH1.T164). The Fleet Admiral, 19 Dec 11:43:
// "why diud my status update goto the terminal and not thjhe chat window i thoughgt we ficxed it?". A line typed to
// the First Mate through the chat's First Mate pill was answered in its terminal, and the window's read-back of the
// answer from the screen (task P10.SS1.SH1.T132) missed it: the turn went on through Stop-hook wakes, so the window
// never saw it finished, and the last words on the screen were the answer to the wake, not to the line.
//
// This does not read the screen. The First Mate's own Stop hook (`fleetctl wake hook`, already in every First Mate
// folder) reads Claude Code's transcript: every chat line (a prompt whose first line is the chat's screen line,
// "[Screen: ... · chat kept in <folder>]") gets as its answer the next final words the First Mate wrote: the last run of
// text (after its last tool call) of a turn that ended, as in the terminal. A wake, a nudge or an interrupt that came before
// them takes nothing away: the line waits on (task P30.SS2.SH4.T7). It is written to the ledger of
// <folder> as `say admiral --from first-mate --delivered terminal`, in the thread of the owner's line, as one
// message with the lines it was written with (answerText, task P30.SS2.SH4.T10), once: an answer already in that thread (the window's copy) is never
// written again, and a line answered here is remembered in the fleet home. Chat lines that came in one after the other
// with no words between them have one answer: it is written once and names them all (task P30.SS1.SH1.T102).
//
// Task P30.SS2.SH4.T7: the Orchestrator's answers too (`fleetctl orchestrator hook`), and a line the owner typed in the
// agent's own terminal, which has no screen line: it is kept (src/typed-lines.ts) and answered in the chat of `root`.
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { answerText, chatChunks } from "./chat-text.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import {
  alreadyAnswered,
  inbox,
  type Message,
  sameWords,
  say,
  withAnswerLock,
} from "./mailbox.ts";
import {
  keepTypedLine,
  ownersWords,
  withoutProgramWords,
} from "./typed-lines.ts";

export { CHAT_LINE_MAX, chatChunks } from "./chat-text.ts";

/** The chat's screen line, as FleetView types it in front of the owner's words (mods/fleet-view/lib.js screenContext). */
const SCREEN = /^\[Screen: ([^\n]*)\]\s*(?:\n|$)/;
const KEPT = / · chat kept in (.+)$/;
/** How far back a chat line is looked at: older ones were answered, or lost, before this hook. */
export const ANSWER_LOOKBACK_MS = 6 * 60 * 60 * 1000;
/** How much of the transcript's end is read: a First Mate's transcript grows to many megabytes. */
export const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;
/** The owner's own name in the ledger (FleetView's HUMAN_NAME) and the First Mate's. */
const OWNER = "ty";
const FIRST_MATE = "first-mate";

/** One chat line found in a transcript, with the answer the First Mate gave it (null while its turn is open). */
export interface ChatTurn {
  /** The transcript entry's uuid: what is remembered once answered. */
  key: string;
  ts: string;
  /** The folder whose ledger keeps the conversation. */
  root: string;
  /** What the owner typed, without the screen line. */
  text: string;
  /** Typed in the agent's own terminal, not sent from the chat. */
  typed?: boolean;
  answer: string | null;
  /** When the answer was written. */
  answerTs?: string;
  /** The chat lines just before this one that got no words of their own: this answer is theirs too. */
  also: ChatTurn[];
}

type Entry = Record<string, unknown>;
type Block = { type?: string; text?: string };

function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const blocks = content as Block[];
  if (blocks.some((b) => b?.type === "tool_result")) return null;
  const t = blocks
    .filter((b) => b?.type === "text")
    .map((b) => String(b.text ?? ""));
  return t.length ? t.join("\n") : null;
}

/** One folder, however its path is written: the chat names it, and the hook finds it, each in its own way. */
const folderKey = (path: string): string => {
  const p = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(p) ? p.toLowerCase() : p;
};

/** Whether Claude Code says a person typed it. What a program types into the terminal it calls a person's too. */
const byHand = (e: Entry): boolean =>
  (e.origin as { kind?: string } | undefined)?.kind === "human";

/**
 * The chat lines of a transcript (Claude Code's JSON lines) and their answers. `closed`: the transcript is read at a
 * stop, so the last turn is over too. `root`: where the lines typed in the terminal itself are kept; without it they are
 * left out.
 */
export function chatTurns(
  lines: string[],
  closed = true,
  root?: string,
): ChatTurn[] {
  const turns: ChatTurn[] = [];
  // The owner's lines that have no answer yet, oldest first. Only final words take them off.
  let waiting: ChatTurn[] = [];
  // The text written since the last tool call. `more`: its own message goes on with a tool call, so it is not final.
  let run: string[] = [];
  let runTs = "";
  let runId: unknown;
  let ended = false;
  let more = false;
  /** Something else begins, or the transcript ends: the words before it answer every line that waits, once in each chat. */
  const finish = (interrupted = false) => {
    const answer = run.join("\n\n").trim();
    if (answer !== "" && !more && (ended || !interrupted)) {
      const last = new Map(waiting.map((w) => [folderKey(w.root), w]));
      for (const [key, turn] of last) {
        turn.answer = answer;
        turn.answerTs = runTs;
        turn.also = waiting.filter(
          (w) => w !== turn && folderKey(w.root) === key,
        );
      }
      waiting = [];
    }
    run = [];
    ended = false;
    more = false;
  };
  // The typed line an interrupt cut off: the same words sent again are that line.
  let cutOff: ChatTurn | undefined;
  const begin = (prompt: string | null, e: Entry, human = false) => {
    const interrupted = /^\[Request interrupted by user/.test(prompt ?? "");
    finish(interrupted);
    if (interrupted) {
      const was = waiting.at(-1);
      if (was?.typed) cutOff = was;
      return;
    }
    if (prompt === null || typeof e.uuid !== "string") return;
    const of = { key: e.uuid, ts: String(e.timestamp ?? "") };
    const own = withoutProgramWords(prompt);
    const m = SCREEN.exec(own);
    const kept = m ? KEPT.exec(m[1] ?? "") : null;
    let turn: ChatTurn | undefined;
    if (m && kept) {
      const text = own.slice(m[0].length).trim();
      if (text === "") return;
      turn = {
        ...of,
        root: String(kept[1]).trim(),
        text,
        answer: null,
        also: [],
      };
    } else if (root !== undefined && human) {
      const text = ownersWords(prompt);
      if (text === null) return;
      if (cutOff?.text === text && waiting.includes(cutOff)) {
        const again = cutOff;
        waiting = [...waiting.filter((w) => w !== again), again];
        return;
      }
      turn = { ...of, root, text, typed: true, answer: null, also: [] };
    }
    if (turn === undefined) return;
    turns.push(turn);
    waiting.push(turn);
  };
  for (const raw of lines) {
    if (!raw.trim()) continue;
    let e: Entry;
    try {
      e = JSON.parse(raw) as Entry;
    } catch {
      continue; // a line cut by the tail read, or one being written
    }
    if (e.isSidechain === true) continue;
    const msg = (e.message ?? {}) as { content?: unknown };
    if (e.type === "user") {
      const t = textOf(msg.content);
      if (t === null) continue; // a tool's result: the turn goes on
      if (e.isMeta === true) {
        // A Stop hook carrying on: the turn the chat line began is over; what follows answers the hook.
        if (t.startsWith("Stop hook feedback:")) begin(null, e);
        continue;
      }
      if (e.isCompactSummary === true) {
        begin(null, e);
        continue;
      }
      begin(t, e, byHand(e));
      continue;
    }
    if (e.type === "attachment") {
      const a = (e.attachment ?? {}) as {
        type?: string;
        prompt?: unknown;
        commandMode?: string;
        origin?: { kind?: string };
      };
      if (a.type !== "queued_command") continue;
      // A line typed while the First Mate was working, taken in mid-turn: a new prompt.
      const t = textOf(a.prompt);
      begin(
        t,
        { ...e, uuid: e.uuid ?? (a as Entry).source_uuid },
        a.commandMode === "prompt" && byHand(a as Entry),
      );
      continue;
    }
    if (e.type === "assistant") {
      const a = msg as { id?: unknown; model?: string; stop_reason?: string };
      if (a.model === "<synthetic>") continue; // Claude Code's own note ("No response requested."), not the agent's words
      if (ended && a.id !== runId) finish();
      const blocks = Array.isArray(msg.content) ? (msg.content as Block[]) : [];
      for (const b of blocks) {
        if (b?.type === "tool_use") run = [];
        else if (b?.type === "text" && String(b.text ?? "").trim()) {
          run.push(String(b.text));
          runTs = String(e.timestamp ?? "");
          runId = a.id;
        }
      }
      more = a.stop_reason === "tool_use";
      if (a.stop_reason === "end_turn") ended = true;
    }
  }
  if (closed) finish();
  return turns;
}

/** The last `bytes` of a file as whole lines (the first, cut, line dropped). */
export function tailLines(
  file: string,
  bytes = TRANSCRIPT_TAIL_BYTES,
): string[] {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    return lines;
  } finally {
    closeSync(fd);
  }
}

/** Where the answered chat lines are remembered: `<fleet home>/chat-answers.json`. */
export function answeredFile(home: string): string {
  return join(home, "chat-answers.json");
}
function readAnswered(file: string): string[] {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(j)
      ? j.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}
function writeAnswered(file: string, keys: string[]): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(keys.slice(-500))}\n`);
}

export interface RecordOptions {
  home: string;
  /** Whose transcript it is (default: the First Mate's). */
  who?: string;
  /** The spacedock whose chat takes what the owner types in that agent's own terminal; without it those are left out. */
  root?: string;
  now?: () => number;
  /** How long to wait for the owner's line to reach the ledger (FleetView writes it just after typing it). */
  waitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The owner's line in the ledger at `root` that the chat line `t` is: the same words (its first ledger
 * line, as FleetView cuts it) within 15 minutes, the nearest in time when the owner sent them more than once.
 */
function ownerLine(
  root: string,
  t: ChatTurn,
  who: string,
): Message | undefined {
  const first = chatChunks(t.text)[0];
  if (first === undefined) return undefined;
  const at = Date.parse(t.ts);
  const gap = (ts: string) =>
    Number.isNaN(at) ? 0 : Math.abs(Date.parse(ts) - at);
  return inbox(root, who)
    .filter(
      (m) => m.from === OWNER && m.text === first && gap(m.ts) < 15 * 60 * 1000,
    )
    .sort((a, b) => gap(a.ts) - gap(b.ts))[0];
}

/**
 * Whether `had` is only what the window read from the terminal's screen, in other words than `answer`: a tool's heading
 * ("Read") was taken for the answer to a line that came in the middle of a turn, and the real one was then left out.
 */
function onlyMisread(root: string, had: Message[], answer: string): boolean {
  if (sameWords(had.map((m) => m.text).join(" "), answer)) return false;
  if (had.some((m) => m.answersFrom === "transcript")) return false;
  const ids = new Set(had.map((m) => m.id));
  const kept = readLedger(ledgerPath(root)).records.filter((r) =>
    ids.has(r.id),
  );
  return kept.length > 0 && kept.every((r) => r.data?.delivered === "terminal");
}

/** What one stop of the First Mate wrote: one line per chat line answered or skipped, in plain words. */
export async function recordChatAnswers(
  transcript: string,
  o: RecordOptions,
): Promise<string[]> {
  const notes: string[] = [];
  if (!transcript || !existsSync(transcript)) return notes;
  const now = (o.now ?? Date.now)();
  const who = o.who ?? FIRST_MATE;
  const file = answeredFile(o.home);
  const done = readAnswered(file);
  const lines = tailLines(transcript);
  // The hook runs at every stop: a transcript with no chat line in it costs no parsing.
  if (
    !lines.some(
      (l) =>
        l.includes(" chat kept in ") ||
        (o.root !== undefined && l.includes('"kind":"human"')),
    )
  )
    return notes;
  const turns = chatTurns(lines, true, o.root).filter((t) => {
    const at = Date.parse(t.ts);
    return (
      !done.includes(t.key) &&
      (t.answer !== null || t.typed === true) &&
      (Number.isNaN(at) || now - at < ANSWER_LOOKBACK_MS)
    );
  });
  const typed = new Map<string, Message | undefined>();
  /** The owner's line in the ledger; a typed one is kept there now, unless it is already. */
  const lineOf = async (t: ChatTurn): Promise<Message | undefined> => {
    if (!t.typed) return ownerLine(t.root, t, who);
    if (!typed.has(t.key))
      typed.set(
        t.key,
        (await keepTypedLine(t, { home: o.home, who, root: t.root })) ??
          undefined,
      );
    return typed.get(t.key);
  };
  const sleep =
    o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const t of turns) {
    if (!existsSync(join(t.root, ".fleet"))) {
      notes.push(
        `chat answer not kept: ${t.root} is not a spacedock on this machine`,
      );
      done.push(t.key);
      continue;
    }
    try {
      let own = await lineOf(t);
      if (t.answer === null) continue; // kept; a later stop has its answer
      for (
        let waited = 0;
        !t.typed && own === undefined && waited < (o.waitMs ?? 8000);
        waited += 500
      ) {
        await sleep(500);
        own = await lineOf(t);
      }
      const lines: Message[] = [];
      for (const a of [...t.also, t]) {
        const m = a === t ? own : await lineOf(a);
        if (m !== undefined) lines.push(m);
      }
      const answers = [...new Set(lines.map((m) => m.id))];
      const answer = t.answer ?? "";
      const note = await withAnswerLock(t.root, {}, async () => {
        let thread = lines.at(-1)?.thread;
        const had =
          thread === undefined
            ? []
            : alreadyAnswered(t.root, thread, who, "admiral", answer);
        if (
          thread !== undefined &&
          had.length > 0 &&
          !onlyMisread(t.root, had, answer)
        )
          return `chat answer already kept in thread ${thread.slice(0, 8)}`;
        // At the time it was written, and after the lines it answers.
        const after = Math.max(
          Date.parse(t.answerTs ?? "") || Date.now(),
          ...lines.map((m) => Date.parse(m.ts) + 1),
        );
        const at = new Date(after).toISOString();
        const m = await say(t.root, who, "admiral", answerText(answer), {
          thread,
          delivered: "terminal",
          whole: true,
          at,
          answers,
          answersFrom: "transcript",
        });
        thread ??= m.thread;
        return `chat answer kept in thread ${String(thread).slice(0, 8)}`;
      });
      notes.push(note);
      done.push(t.key);
    } catch (e) {
      notes.push(
        `chat answer not kept: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (turns.length) writeAnswered(file, done);
  return notes;
}

/** Claude Code's Stop hook input on stdin ({ transcript_path, ... }); "" when there is none or it does not come. */
export async function readHookInput(timeoutMs = 2000): Promise<string> {
  const stdin = process.stdin;
  if (stdin.isTTY) return "";
  return await new Promise<string>((resolve) => {
    let text = "";
    const finish = () => {
      clearTimeout(timer);
      stdin.removeAllListeners("data");
      stdin.removeAllListeners("end");
      stdin.pause();
      resolve(text);
    };
    const timer = setTimeout(finish, timeoutMs);
    stdin.setEncoding("utf8");
    stdin.on("data", (d) => {
      text += String(d);
    });
    stdin.on("end", finish);
    stdin.on("error", finish);
    stdin.resume();
  });
}

/** The transcript path from the hook input, or "". */
export function transcriptOf(input: string): string {
  try {
    const j = JSON.parse(input) as { transcript_path?: unknown };
    return typeof j.transcript_path === "string" ? j.transcript_path : "";
  } catch {
    return "";
  }
}
