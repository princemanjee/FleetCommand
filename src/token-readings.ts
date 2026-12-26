// One source of per-turn token readings (task P20.SS2.SH1.T1). Each reader turns one program's
// transcript text into cumulative readings, one per turn, for `nextDelta` in token-count.ts:
//   claude-code   a running sum of each reply's own usage (a reply logged once per content block
//                 counts once, as session-logs.ts counts it)
//   codex         the program's own running total (`total_token_usage`), input minus cached
//   pi            a running sum of each assistant message's `usage`
//   gemini        a running sum of each model message's `tokens`
//   antigravity   a running sum of each model step's tokens
// The byte-offset cache of session-logs.ts (usage-cache.json) is not touched: it still serves
// `fleetctl usage`. These readers are for the ledger's per-turn records.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { codexReading, type Reading, sum, ZERO_TOKENS } from "./token-count.ts";

export interface TurnReading {
  /** 1-based position of the turn in this session's feed. */
  turn: number;
  ts: string;
  model: string;
  total: Reading;
}

export type TokenSource =
  | "claude-code"
  | "codex"
  | "pi"
  | "gemini"
  | "antigravity";

export const TOKEN_SOURCES: readonly TokenSource[] = [
  "claude-code",
  "codex",
  "pi",
  "gemini",
  "antigravity",
];

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const n = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
const s = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/** A transcript: its whole text, or its lines one at a time (`transcriptLines`), which never holds all of it. */
export type Transcript = string | Iterable<string>;

const CHUNK = 1024 * 1024;
let bytesRead = 0;

/** How many bytes of transcripts this process has read through `transcriptLines`; a test holds the watcher to it. */
export function transcriptBytesRead(): number {
  return bytesRead;
}

/**
 * The lines of a transcript, read a megabyte at a time (task P30.SS1.SH1.T44: 150 transcripts, 1 GB together, each read
 * whole every minute, took the Mac's watcher to 3 GB). Throws when the file cannot be opened, once the first is asked for.
 * `having`: only the lines that hold one of these words; the others, a tool's long answers mostly, are never decoded.
 */
export function transcriptLines(
  file: string,
  having?: readonly string[],
): Generator<string> {
  return linesInParts(
    file,
    (line) => having === undefined || having.some((w) => line.includes(w)),
  );
}

/** A place in a log that is still written to: read from `offset`, and only the bytes before `end`. */
export interface LogCursor {
  /** Moved past each complete line as it is read. */
  offset: number;
  end: number;
}

/**
 * The lines of a file that `wanted` takes, read a megabyte at a time (task P30.SS1.SH1.T105). With a `cursor` only the
 * complete lines of its part are read, and the cursor ends after the last of them: a half-written line waits.
 */
export function* linesInParts(
  file: string,
  wanted: (line: Buffer) => boolean,
  cursor?: LogCursor,
): Generator<string> {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let held: Buffer[] = []; // the start of a line that goes on in the next chunk
    let pos = cursor?.offset ?? 0;
    for (;;) {
      const want = Math.min(CHUNK, (cursor?.end ?? Infinity) - pos);
      const n = want <= 0 ? 0 : readSync(fd, buf, 0, want, pos);
      if (n === 0) break;
      bytesRead += n;
      let at = 0;
      for (;;) {
        const nl = buf.subarray(0, n).indexOf(0x0a, at);
        if (nl < 0) break;
        const end = buf.subarray(at, nl);
        const line = held.length === 0 ? end : Buffer.concat([...held, end]);
        held = [];
        at = nl + 1;
        if (cursor !== undefined) cursor.offset = pos + at;
        if (wanted(line)) yield line.toString("utf8");
      }
      if (at < n) held.push(Buffer.from(buf.subarray(at, n)));
      pos += n;
    }
    if (cursor !== undefined) return;
    const last = Buffer.concat(held);
    if (last.length > 0 && wanted(last)) yield last.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The words one of which stands in every line a source's reader counts; undefined for one that needs every line. */
const COUNTED: Record<TokenSource, readonly string[] | undefined> = {
  "claude-code": ['"usage"'],
  codex: ['"token_count"', '"turn_context"'],
  pi: ['"usage"'],
  gemini: undefined,
  antigravity: ['"model"'],
};

/** The lines of a source's transcript that its reader counts. */
export function countedLines(
  source: TokenSource,
  file: string,
): Generator<string> {
  return transcriptLines(file, COUNTED[source]);
}

function* jsonLines(text: Transcript): Generator<Record<string, unknown>> {
  for (const line of typeof text === "string" ? text.split("\n") : text) {
    if (line.trim() === "") continue;
    try {
      const o: unknown = JSON.parse(line);
      if (isObj(o)) yield o;
    } catch {
      // A damaged or half-written line is skipped.
    }
  }
}

/** Claude Code. `skipIds`: reply ids an earlier session of the Task already counted (a resume copies them in). */
export function readClaude(
  text: Transcript,
  skipIds: ReadonlySet<string> = new Set(),
): TurnReading[] {
  const out: TurnReading[] = [];
  const seen = new Set<string>();
  let total: Reading = ZERO_TOKENS;
  for (const rec of jsonLines(text)) {
    if (rec.type !== "assistant" || !isObj(rec.message)) continue;
    const m = rec.message;
    if (!isObj(m.usage)) continue;
    if (typeof m.id === "string") {
      if (seen.has(m.id) || skipIds.has(m.id)) continue;
      seen.add(m.id);
    }
    const u = m.usage;
    total = sum(total, {
      input: n(u.input_tokens),
      cached: n(u.cache_read_input_tokens),
      cacheWrite: n(u.cache_creation_input_tokens),
      output: n(u.output_tokens),
    });
    out.push({
      turn: out.length + 1,
      ts: s(rec.timestamp) ?? "",
      model: s(m.model) ?? "unknown",
      total,
    });
  }
  return out;
}

/** The reply ids of a Claude Code transcript, for `readClaude`'s `skipIds`. */
export function claudeIds(text: Transcript): Set<string> {
  const ids = new Set<string>();
  for (const rec of jsonLines(text))
    if (
      rec.type === "assistant" &&
      isObj(rec.message) &&
      isObj(rec.message.usage)
    )
      if (typeof rec.message.id === "string") ids.add(rec.message.id);
  return ids;
}

export function readCodex(text: Transcript): TurnReading[] {
  const out: TurnReading[] = [];
  let model = "unknown";
  for (const rec of jsonLines(text)) {
    const p = rec.payload;
    if (!isObj(p)) continue;
    if (rec.type === "turn_context" && typeof p.model === "string") {
      model = p.model;
      continue;
    }
    if (rec.type !== "event_msg" || p.type !== "token_count" || !isObj(p.info))
      continue;
    if (!isObj(p.info.total_token_usage)) continue;
    out.push({
      turn: out.length + 1,
      ts: s(rec.timestamp) ?? "",
      model,
      total: codexReading(p.info.total_token_usage),
    });
  }
  return out;
}

export function readPi(text: Transcript): TurnReading[] {
  const out: TurnReading[] = [];
  let total: Reading = ZERO_TOKENS;
  for (const rec of jsonLines(text)) {
    const m = isObj(rec.message) ? rec.message : undefined;
    if (m === undefined || m.role !== "assistant" || !isObj(m.usage)) continue;
    const u = m.usage;
    total = sum(total, {
      input: n(u.input),
      cached: n(u.cacheRead),
      cacheWrite: n(u.cacheWrite),
      output: n(u.output),
    });
    out.push({
      turn: out.length + 1,
      ts: s(rec.timestamp) ?? s(m.timestamp) ?? "",
      model: s(m.model) ?? "unknown",
      total,
    });
  }
  return out;
}

// Every object with a timestamp and tokens, however a Gemini session file nests it.
function geminiMessages(
  x: unknown,
  out: Map<string, Record<string, unknown>>,
): void {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) {
    for (const y of x) geminiMessages(y, out);
    return;
  }
  const o = x as Record<string, unknown>;
  if (isObj(o.tokens) && o.timestamp !== undefined)
    out.set(String(o.id ?? o.timestamp), o);
  for (const [k, v] of Object.entries(o))
    if (k !== "tokens" && v && typeof v === "object") geminiMessages(v, out);
}

export function readGemini(text: string): TurnReading[] {
  const msgs = new Map<string, Record<string, unknown>>();
  const trimmed = text.trimStart();
  let whole = false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      geminiMessages(JSON.parse(text), msgs);
      whole = true;
    } catch {
      // Not one document: JSON lines.
    }
  }
  if (!whole) for (const rec of jsonLines(text)) geminiMessages(rec, msgs);
  const out: TurnReading[] = [];
  let total: Reading = ZERO_TOKENS;
  for (const m of msgs.values()) {
    const t = m.tokens as Record<string, unknown>;
    const cached = n(t.cached);
    total = sum(total, {
      // Gemini's input counts the cached part too.
      input: Math.max(0, n(t.input) - cached),
      cached,
      cacheWrite: 0,
      output: n(t.output),
    });
    out.push({
      turn: out.length + 1,
      ts: typeof m.timestamp === "string" ? m.timestamp : "",
      model: s(m.model) ?? "unknown",
      total,
    });
  }
  return out;
}

export function readAntigravity(text: Transcript): TurnReading[] {
  const out: TurnReading[] = [];
  let total: Reading = ZERO_TOKENS;
  for (const rec of jsonLines(text)) {
    const model = s(rec.model);
    if (model === undefined) continue;
    total = sum(total, {
      input: n(rec.input_tokens),
      cached: n(rec.cache_read_tokens),
      cacheWrite: 0,
      output: n(rec.output_tokens),
    });
    out.push({
      turn: out.length + 1,
      ts: s(rec.created_at) ?? "",
      model,
      total,
    });
  }
  return out;
}

export function readerFor(
  source: TokenSource,
): (text: Transcript) => TurnReading[] {
  switch (source) {
    case "claude-code":
      return (t) => readClaude(t);
    case "codex":
      return readCodex;
    case "pi":
      return readPi;
    case "gemini":
      // One document, not lines: it is read whole.
      return (t) => readGemini(typeof t === "string" ? t : [...t].join("\n"));
    case "antigravity":
      return readAntigravity;
  }
}

/** The source of a ship class's tokens, or undefined for a program with no per-turn readings. */
export function sourceOfClass(cls: string): TokenSource | undefined {
  return (TOKEN_SOURCES as readonly string[]).includes(cls)
    ? (cls as TokenSource)
    : undefined;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function* filesUnder(dir: string, depth = 6): Generator<string> {
  if (depth < 0) return;
  for (const name of listDir(dir)) {
    const full = join(dir, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* filesUnder(full, depth - 1);
    else yield full;
  }
}

/** Where a session's transcript is, or undefined when this machine does not hold it. */
export function findTranscript(
  source: TokenSource,
  session: string,
  o: { home: string; berth?: string },
): string | undefined {
  if (session === "" || /[\\/]/.test(session)) return undefined;
  const hit = (file: string): string | undefined =>
    existsSync(file) ? file : undefined;
  if (source === "claude-code") {
    const root = join(o.home, ".claude", "projects");
    // The Task's own Berth folder first: a fork leaves a copy of its source's session in the
    // fork's folder (task P21.SS3.SH1.T1), which must not stand in for the source's own file.
    if (o.berth !== undefined && o.berth !== "") {
      const own = hit(
        join(root, o.berth.replace(/[^A-Za-z0-9]/g, "-"), `${session}.jsonl`),
      );
      if (own !== undefined) return own;
    }
    for (const d of listDir(root)) {
      const f = hit(join(root, d, `${session}.jsonl`));
      if (f !== undefined) return f;
    }
    return undefined;
  }
  if (source === "codex") {
    for (const f of filesUnder(join(o.home, ".codex", "sessions")))
      if (f.endsWith(`-${session}.jsonl`)) return f;
    return undefined;
  }
  if (source === "antigravity")
    return hit(
      join(
        o.home,
        ".gemini",
        "antigravity-cli",
        "brain",
        session,
        ".system_generated",
        "logs",
        "transcript_full.jsonl",
      ),
    );
  if (source === "gemini") {
    const tmp = join(o.home, ".gemini", "tmp");
    for (const d of listDir(tmp)) {
      const chats = join(tmp, d, "chats");
      for (const f of listDir(chats))
        if (f.startsWith("session-") && f.includes(session.slice(0, 8)))
          return join(chats, f);
    }
    return undefined;
  }
  // Pi keeps its sessions in the Berth's own folder.
  if (o.berth === undefined) return undefined;
  for (const f of filesUnder(join(o.berth, ".fleet", "pi-agent", "sessions")))
    if (f.endsWith(".jsonl") && f.includes(session)) return f;
  return undefined;
}
