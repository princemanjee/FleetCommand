// What the owner types in an agent's own terminal is kept like every other input of theirs, and stands in the chat (task
// P30.SS2.SH4.T7). On 27 Dec 2026 a line typed in the Orchestrator's terminal was in neither: only the chat's own box
// wrote to the backup, and nothing read what was typed in a terminal.
//
// The agent's hooks give it: UserPromptSubmit the words at once, Stop the transcript, which also holds a line that came in
// the middle of a turn. A line is known by its place in the transcript; the prompt hook's copy, or the window's when the
// chat typed it there, is the same line when the words are the same and the times are close.
//
// Claude Code calls everything typed into a terminal a person's, and FleetCommand types there too (wakes, nudges, launch
// prompts). `ownersWords` leaves those out.
//
// So does a timer the agent set for itself (task P30.SS2.SH1.T19; on 29 Dec 2026 one was kept as the owner's words). The
// hook input of its prompt has the same fields as a typed one, and the fired prompt is not in the transcript yet; the
// call that set the timer is, and a job kept on disk is in `.claude/scheduled_tasks.json`. Words a timer has are not
// kept at the prompt: if a person did type them, the transcript says so at the stop (`origin.kind` "human", which a
// scheduled prompt has not) and they are kept then. When the timers cannot be read, the line is kept with
// `certain: false`: not said in the chat and never an approval, until the stop shows that a person typed it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chatChunks } from "./chat-text.ts";
import { type Message, say, sentForInput, withAnswerLock } from "./mailbox.ts";
import {
  backupDir,
  COPY_DIR,
  COPY_DIR_ENV,
  keepOwnerInputs,
  keptOutAsProof,
  type OwnerInput,
  readBackup,
  readFirst,
  receiveOwnerInputs,
  TYPED_STEP,
  writeFirst,
} from "./owner-inputs.ts";

/** The owner's own name in the ledger (FleetView's HUMAN_NAME). */
const OWNER = "ty";
/** How far apart the times of two copies of one typed line may be. */
const SAME_LINE_MS = 2 * 60 * 1000;

/** How each thing FleetCommand or Claude Code itself puts in a terminal begins. */
const PROGRAM_WORDS = [
  /^Fleet wake:/, // src/wake-queue.ts
  /^Stop hook feedback:/,
  /^You have new messages from the team\. Check: fleetctl /, // src/supervisor.ts chatNudgeText
  /^You were @mentioned in the .+ team chat by the Fleet Admiral:/,
  /^The Fleet Admiral wrote to the .+ team chat:/,
  /^You are the (?:First Mate|Orchestrator)\. Read AGENTS\.md in this folder now:/, // the launch prompts
  /^FleetCommand started you again in this same conversation:/, // src/first-mate-back.ts
  /^\[Request interrupted by user/,
  /^\[Screen: /, // the chat's own line: the window keeps it
  /^<[a-z][\w-]*[ >]/, // a task notification, a slash command and its output
  /^<<autonomous-loop(?:-dynamic)?>>$/, // Claude Code's own loop timer
];

/**
 * Those of them that can stand in one prompt with the owner's words: typed into a box where the owner had begun a line, or
 * the owner's line typed behind them. Each from its first words to its last.
 */
const GLUED = [
  // src/wake-queue.ts formatWakeMessage, and the lessons after it (src/lesson-wake.ts lessonsBlockText)
  /Fleet wake: \d+ items? needs? you\b[^\n]*?to see where things stand\.(?: Lessons (?:changed )?\(precedents, never permission[^\n\uE000]*)?/g,
  /You were @mentioned in the [^\n]+? team chat by the Fleet Admiral: "[^\n]*?Answer with: fleetctl say admiral "<your answer>" --from \S+ --root "[^"\n]*"/g,
  /The Fleet Admiral wrote to the [^\n]+? team chat: "[^\n]*?Answer with: fleetctl say admiral "<your answer>" --from \S+ --root "[^"\n]*"/g,
  /You have new messages from the team\. Check: fleetctl mailbox inbox \S+ --unread/g,
  /You are the (?:First Mate|Orchestrator)\. Read AGENTS\.md in this folder now:[^\n]*?report to the Fleet Admiral in plain words\./g,
  /FleetCommand started you again in this same conversation:[^\n]*?before you do it again\./g,
];

const PASTE_MARK = "\uE000";

/** A prompt without the terminal's paste marks and without the whole messages FleetCommand typed into it. */
export function withoutProgramWords(prompt: string): string {
  // The mark's place is kept while the messages are cut out: a wake ends there, also when words follow on its line.
  let text = prompt.replace(/<\/?pasted_content\b[^>]*>/g, PASTE_MARK);
  for (const r of GLUED) text = text.replace(r, "\n");
  text = text.replaceAll(PASTE_MARK, "");
  // One cut short has no last words: its own line goes, the lines after it stay.
  return text
    .trim()
    .replace(/^Fleet wake:[^\n]*/, "")
    .trim();
}

/** The owner's words in one prompt; null when a program wrote all of it. */
export function ownersWords(prompt: string | null | undefined): string | null {
  const text = withoutProgramWords(String(prompt ?? ""));
  if (text === "" || PROGRAM_WORDS.some((r) => r.test(text))) return null;
  return text;
}

export interface TypedLine {
  /** The transcript entry's uuid; none for the prompt hook's copy, which comes before the entry is written. */
  key?: string;
  ts: string;
  text: string;
  /** False when it cannot be told that a person typed it. */
  certain?: boolean;
}

export interface TypedOptions {
  home: string;
  /** Whose terminal it was typed in: `first-mate` or `orchestrator`. */
  who: string;
  /** The spacedock whose chat holds the conversation. */
  root: string;
  env?: Record<string, string | undefined>;
}

/** Which input each line of a transcript is: `<fleet home>/typed-lines.json`. */
const heldFile = (home: string) => join(home, "typed-lines.json");
function readHeld(home: string): Record<string, string> {
  try {
    const j = JSON.parse(readFileSync(heldFile(home), "utf8")) as unknown;
    return j !== null && typeof j === "object"
      ? (j as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}
function writeHeld(home: string, held: Record<string, string>): void {
  const file = heldFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify(Object.fromEntries(Object.entries(held).slice(-1000)))}\n`,
  );
}

function newId(at: string, seed: string): string {
  const time = at.replace(/[-:.Z]/g, "");
  return `oi-${time}-${createHash("sha256").update(seed).digest("hex").slice(0, 6)}`;
}

/**
 * Keeps one typed line as an owner input (the first write, the ledger, then the second machine's copy) and writes it to
 * the chat. The same line again gives the message there is. Null in a proof window on the owner's own files.
 */
export function keepTypedLine(
  l: TypedLine,
  o: TypedOptions,
): Promise<Message | null> {
  const env = o.env ?? process.env;
  // One at a time: the prompt hook and the stop hook can run beside each other.
  return withAnswerLock(o.root, {}, async () => {
    const dir = backupDir({ env });
    const firstDir = join(o.home, COPY_DIR);
    const held = readHeld(o.home);
    let id = l.key === undefined ? undefined : held[l.key];
    if (id === undefined) {
      const taken = new Set(Object.values(held));
      const at = Date.parse(l.ts);
      const gap = (x: OwnerInput) => Math.abs(Date.parse(x.at) - at);
      const same = [...readBackup(dir).inputs, ...readFirst(firstDir).inputs]
        .filter(
          (x) =>
            !taken.has(x.id) &&
            String(x.to ?? "").toLowerCase() === o.who &&
            x.text.trim() === l.text &&
            gap(x) < SAME_LINE_MS,
        )
        .sort((a, b) => gap(a) - gap(b))[0];
      id = same?.id;
      // The transcript shows that a person typed the one that was not certain.
      if (same?.certain === false && l.key !== undefined)
        writeFirst(firstDir, {
          v: 1,
          receipt: same.id,
          step: TYPED_STEP,
          at: new Date().toISOString(),
        });
      if (id === undefined) {
        const input: OwnerInput = {
          v: 1,
          id: newId(l.ts, `${o.who}|${l.key ?? l.ts}|${l.text}`),
          at: l.ts,
          kind: "terminal",
          to: o.who,
          text: l.text,
          ...(l.certain === false ? { certain: false } : {}),
        };
        const copyDir = env[COPY_DIR_ENV];
        if (
          keptOutAsProof(input, {
            dir,
            env,
            fleetHome: o.home,
            root: o.root,
            copyDir,
          })
        )
          return null;
        id = input.id;
        writeFirst(firstDir, input);
        // It was typed where it is read, so it has arrived: the window must not send it again.
        writeFirst(firstDir, {
          v: 1,
          receipt: id,
          step: "delivered",
          at: new Date().toISOString(),
        });
        await keepOwnerInputs({
          dir,
          firstDir,
          root: o.root,
          ids: [id],
          copy: async (inputs) => {
            if (copyDir !== undefined)
              return receiveOwnerInputs(copyDir, inputs);
            copyLater(id as string, env);
            return [];
          },
        });
      }
      if (l.key !== undefined) writeHeld(o.home, { ...held, [l.key]: id });
    }
    // Not said as the owner's line until it is certain.
    if (l.certain === false) return null;
    const had = sentForInput(o.root, id);
    if (had !== undefined) return had;
    let first: Message | undefined;
    for (const part of chatChunks(l.text)) {
      const m = await say(o.root, OWNER, o.who, part, {
        thread: first?.thread,
        delivered: "terminal",
        at: l.ts, // when it was typed: a hook can read it hours later
        ...(first === undefined ? { input: id } : {}),
      });
      first ??= m;
    }
    return first ?? null;
  });
}

/** The second machine can take seconds to answer: a hook does not wait for it. A later `keep` sends what this one missed. */
function copyLater(id: string, env: Record<string, string | undefined>): void {
  const script = process.argv[1];
  const self =
    script !== undefined && /\.[cm]?[jt]s$/.test(script) && existsSync(script)
      ? [script]
      : [];
  try {
    spawn(process.execPath, [...self, "owner-inputs", "keep", "--id", id], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: env as NodeJS.ProcessEnv,
    })
      .on("error", () => {})
      .unref();
  } catch {
    // the first write and the ledger hold it
  }
}

/** A file's text; "" when there is none. It throws when the file is there and cannot be read. */
function textIfAny(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/** Every `prompt` anywhere in a value: the jobs file's shape is Claude Code's own. */
function promptsIn(v: unknown): string[] {
  if (v === null || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) =>
    k === "prompt" && typeof x === "string" ? [x] : promptsIn(x),
  );
}

/** The prompts of the timers set in this session and of the jobs kept in its folder. It throws when it cannot tell. */
function timerPrompts(transcript: unknown, cwd: unknown): string[] {
  const out: string[] = [];
  if (typeof transcript === "string" && transcript !== "")
    for (const line of textIfAny(transcript).split("\n")) {
      if (!/"(?:CronCreate|ScheduleWakeup)"/.test(line)) continue;
      let content: unknown;
      try {
        content = (JSON.parse(line) as { message?: { content?: unknown } })
          .message?.content;
      } catch {
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const b of content as { type?: string; name?: string }[])
        if (
          b?.type === "tool_use" &&
          (b.name === "CronCreate" || b.name === "ScheduleWakeup")
        )
          out.push(...promptsIn(b));
    }
  if (typeof cwd === "string" && cwd !== "") {
    const jobs = textIfAny(join(cwd, ".claude", "scheduled_tasks.json"));
    if (jobs !== "") out.push(...promptsIn(JSON.parse(jobs)));
  }
  return out;
}

/** Claude Code's UserPromptSubmit hook input: the words are kept before the agent starts on them. */
export async function keepPrompt(
  input: {
    prompt?: unknown;
    session_id?: unknown;
    transcript_path?: unknown;
    cwd?: unknown;
  },
  o: TypedOptions & { now?: () => number },
): Promise<Message | null> {
  const text = ownersWords(
    typeof input.prompt === "string" ? input.prompt : null,
  );
  if (text === null) return null;
  let certain = true;
  try {
    const timers = timerPrompts(input.transcript_path, input.cwd);
    if (timers.some((p) => withoutProgramWords(p) === text)) return null;
  } catch {
    certain = false;
  }
  const ts = new Date((o.now ?? Date.now)()).toISOString();
  return keepTypedLine({ ts, text, certain }, o);
}
