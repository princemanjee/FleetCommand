// Reader for Claude Code and Codex session logs (plan task 70). It reads the JSON lines each
// tool keeps under the user's home folder and totals tokens by agent, day and model. The read
// is incremental: a cache file remembers, for each log, how many bytes were read and what they
// added up to, so the next run reads only what was appended. Standard library only, and no
// shell or PowerShell: paths come from the path module.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import {
  codexReading,
  isZero,
  nextDelta,
  type Reading,
  type Tokens,
} from "./token-count.ts";
import { refuseRealWrite } from "./test-guard.ts";

export type AgentKind = "claude" | "codex";

/** Token totals for one agent, one local day and one model. */
export interface UsageRow {
  agent: AgentKind;
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  model: string;
  /** The folder the session ran in ("" when the log does not say). */
  cwd: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The part of `cacheWrite` written to the 1-hour cache (priced at 2x input, the 5-minute one at 1.25x). */
  cacheWrite1h: number;
  /** Replies (Claude) or token reports (Codex) that were counted. */
  messages: number;
}

export interface LogOptions {
  platform?: Platform;
  /** The user's home folder; the log folders are found under it. */
  home: string;
  /** Cache file. Default: `usage-cache.json` in the fleet home. */
  cacheFile?: string;
  /** Override the two log folders (tests). */
  claudeDir?: string;
  codexDir?: string;
}

interface FileState {
  /** Bytes of complete lines already read. */
  offset: number;
  agent: AgentKind;
  /** The folder the session ran in, from the first line that names one. */
  cwd?: string;
  /** Codex: the model last named and the last running total (the counter-reset guard's base). */
  model?: string;
  last?: Reading;
  /** Claude: the message ids this log counted. A reply is logged once per content block, and a resumed
   * session copies the replies it carries into its own new log (P10.SS1.SH1.T9, bug B7), so an id counts once
   * across every log: the log that counted it first owns it. */
  ids?: string[];
  /** Claude: this log holds a reply another log owns (counted there, not here). */
  dups?: boolean;
  rows: Record<string, UsageRow>;
}

interface Cache {
  v: typeof CACHE_VERSION;
  files: Record<string, FileState>;
}

const CACHE_VERSION = 4;

function plat(o: LogOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

export function claudeLogDir(o: LogOptions): string {
  const p = { platform: plat(o), home: o.home };
  return (
    o.claudeDir ?? joinPath(p, normalizePath(o.home, p), ".claude", "projects")
  );
}

export function codexLogDir(o: LogOptions): string {
  const p = { platform: plat(o), home: o.home };
  return (
    o.codexDir ?? joinPath(p, normalizePath(o.home, p), ".codex", "sessions")
  );
}

export function usageCacheFile(o: LogOptions): string {
  if (o.cacheFile !== undefined) return o.cacheFile;
  const p = { platform: plat(o), home: o.home };
  return joinPath(
    p,
    getFleetHome({ platform: plat(o), home: o.home }),
    "usage-cache.json",
  );
}

/** Every `.jsonl` file under `dir`, found without a shell. */
function walk(dir: string, out: string[] = []): string[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = joinPath(
      { platform: process.platform as Platform },
      dir,
      e.name,
    );
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

/** Local calendar day of an ISO timestamp, or undefined when it is not one. */
export function localDay(ts: unknown): string | undefined {
  if (typeof ts !== "string") return undefined;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function addRow(
  st: FileState,
  day: string,
  model: string,
  t: Pick<
    UsageRow,
    "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite1h"
  >,
): void {
  const key = `${day}\u0000${model}`;
  let r = st.rows[key];
  if (r === undefined) {
    r = {
      agent: st.agent,
      day,
      model,
      cwd: st.cwd ?? "",
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      messages: 0,
    };
    st.rows[key] = r;
  }
  r.input += t.input;
  r.output += t.output;
  r.cacheRead += t.cacheRead;
  r.cacheWrite += t.cacheWrite;
  r.cacheWrite1h += t.cacheWrite1h;
  r.messages += 1;
}

/** Which log counted each Claude message id (see FileState.ids). */
type Owners = Map<string, string>;

function applyClaudeLine(
  st: FileState,
  rec: Record<string, unknown>,
  owners: Owners,
  file: string,
): void {
  if (st.cwd === undefined && typeof rec.cwd === "string" && rec.cwd !== "")
    st.cwd = rec.cwd;
  if (rec.type !== "assistant" || !isObj(rec.message)) return;
  const m = rec.message;
  if (!isObj(m.usage)) return;
  const day = localDay(rec.timestamp);
  if (day === undefined) return;
  if (typeof m.id === "string") {
    const owner = owners.get(m.id);
    if (owner !== undefined) {
      if (owner !== file) st.dups = true;
      return;
    }
    owners.set(m.id, file);
    st.ids ??= [];
    st.ids.push(m.id);
  }
  const u = m.usage;
  const cc = isObj(u.cache_creation) ? u.cache_creation : {};
  addRow(st, day, typeof m.model === "string" ? m.model : "unknown", {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
    cacheWrite1h: num(cc.ephemeral_1h_input_tokens),
  });
}

function applyCodexLine(st: FileState, rec: Record<string, unknown>): void {
  const p = rec.payload;
  if (!isObj(p)) return;
  if (st.cwd === undefined && typeof p.cwd === "string" && p.cwd !== "")
    st.cwd = p.cwd;
  if (rec.type === "turn_context" && typeof p.model === "string") {
    st.model = p.model;
    return;
  }
  if (rec.type !== "event_msg" || p.type !== "token_count" || !isObj(p.info))
    return;
  const day = localDay(rec.timestamp);
  if (day === undefined) return;
  const tu = p.info.total_token_usage;
  const u = p.info.last_token_usage;
  // The program's running total, when it gives one (P20.SS2.SH1.T1): the counter-reset guard in token-count.ts
  // takes the difference from the last reading, so a total reported again adds nothing (the old skip-when-
  // unchanged rule) and a total that went back to zero never counts twice. The first reading of a log is its
  // own last report, so a resumed rollout that carries history in its total does not count it again.
  if (isObj(tu) && (num(tu.input_tokens) > 0 || num(tu.output_tokens) > 0)) {
    const now = codexReading(tu);
    let d: Tokens;
    if (st.last === undefined) {
      d = isObj(u) ? codexReading(u) : now;
      st.last = now;
    } else {
      const n = nextDelta({ last: st.last }, now);
      d = n.delta;
      st.last = n.state.last ?? now;
    }
    if (isZero(d)) return;
    addRow(st, day, st.model ?? "unknown", {
      input: d.input,
      output: d.output,
      cacheRead: d.cached,
      cacheWrite: 0,
      cacheWrite1h: 0,
    });
    return;
  }
  if (!isObj(u)) return;
  const cached = num(u.cached_input_tokens);
  addRow(st, day, st.model ?? "unknown", {
    input: Math.max(0, num(u.input_tokens) - cached),
    output: num(u.output_tokens),
    cacheRead: cached,
    cacheWrite: 0,
    cacheWrite1h: 0,
  });
}

function readCache(file: string): Cache {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Cache;
    if (v?.v === CACHE_VERSION && isObj(v.files)) return v;
  } catch {
    // A missing or damaged cache is rebuilt from the logs.
  }
  return { v: CACHE_VERSION, files: {} };
}

function writeCache(file: string, cache: Cache): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    refuseRealWrite(tmp, "the real fleet home");
    writeFileSync(tmp, JSON.stringify(cache));
    renameSync(tmp, file);
  } catch {
    // The cache only saves time; the totals are still right without it.
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Leave cleanup failure quiet; the cache write already failed.
    }
  }
}

/** Read the bytes of `file` from `offset`, up to the last complete line. */
function readNewLines(
  file: string,
  offset: number,
  size: number,
): { lines: string[]; next: number } {
  const len = size - offset;
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try {
    let got = 0;
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    const end = buf.subarray(0, got).lastIndexOf(0x0a);
    if (end < 0) return { lines: [], next: offset };
    return {
      lines: buf.subarray(0, end).toString("utf8").split("\n"),
      next: offset + end + 1,
    };
  } finally {
    closeSync(fd);
  }
}

export interface ReadResult {
  rows: UsageRow[];
  /** One entry per log that holds usage: who wrote it and where it ran. */
  sessions: { agent: AgentKind; cwd: string }[];
  /** Logs found, and how many had to be read again from the start or from an offset. */
  files: number;
  filesRead: number;
}

/** Read both agents' logs (incrementally) and return the usage rows. */
export function readSessionUsage(o: LogOptions): ReadResult {
  const cacheFile = usageCacheFile(o);
  const cache = readCache(cacheFile);
  const found: { file: string; agent: AgentKind }[] = [
    ...walk(claudeLogDir(o)).map((file) => ({
      file,
      agent: "claude" as const,
    })),
    ...walk(codexLogDir(o)).map((file) => ({ file, agent: "codex" as const })),
  ];
  const live = new Set(found.map((f) => f.file));
  let changed = false;
  let filesRead = 0;
  let lostOwner = false;
  for (const k of Object.keys(cache.files))
    if (!live.has(k) && !existsSync(k)) {
      if ((cache.files[k]?.ids?.length ?? 0) > 0) lostOwner = true;
      delete cache.files[k];
      changed = true;
    }
  // A deleted log took the replies it owned with it: the logs that skipped a copy are read again, so the
  // copies they hold count now.
  if (lostOwner)
    for (const [k, st] of Object.entries(cache.files))
      if (st.dups) cache.files[k] = { offset: 0, agent: st.agent, rows: {} };
  const owners: Owners = new Map();
  for (const [k, st] of Object.entries(cache.files))
    for (const id of st.ids ?? []) if (!owners.has(id)) owners.set(id, k);
  for (const { file, agent } of found) {
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      continue;
    }
    let st = cache.files[file];
    // A log that shrank was replaced: read it again from the start.
    if (st === undefined || st.agent !== agent || size < st.offset) {
      for (const id of st?.ids ?? [])
        if (owners.get(id) === file) owners.delete(id);
      st = { offset: 0, agent, rows: {} };
      cache.files[file] = st;
    }
    if (size === st.offset) continue;
    const { lines, next } = readNewLines(file, st.offset, size);
    for (const line of lines) {
      if (line.trim() === "") continue;
      let rec: unknown;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isObj(rec)) continue;
      if (agent === "claude") applyClaudeLine(st, rec, owners, file);
      else applyCodexLine(st, rec);
    }
    st.offset = next;
    filesRead++;
    changed = true;
  }
  if (changed) writeCache(cacheFile, cache);
  // Different logs can hold the same day and model; merge them.
  const merged = new Map<string, UsageRow>();
  const sessions: ReadResult["sessions"] = [];
  for (const st of Object.values(cache.files)) {
    if (Object.keys(st.rows).length > 0)
      sessions.push({ agent: st.agent, cwd: st.cwd ?? "" });
    for (const r of Object.values(st.rows)) {
      const key = `${r.agent}\u0000${r.day}\u0000${r.model}\u0000${r.cwd}`;
      const m = merged.get(key);
      if (m === undefined) merged.set(key, { ...r });
      else {
        m.input += r.input;
        m.output += r.output;
        m.cacheRead += r.cacheRead;
        m.cacheWrite += r.cacheWrite;
        m.cacheWrite1h += r.cacheWrite1h;
        m.messages += r.messages;
      }
    }
  }
  const rows = [...merged.values()].sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.agent.localeCompare(b.agent) ||
      a.model.localeCompare(b.model),
  );
  return { rows, sessions, files: found.length, filesRead };
}

/** The session ids (log file names without `.jsonl`) of this machine's Claude Code logs. */
export function claudeSessionIds(o: LogOptions): Set<string> {
  return new Set(
    walk(claudeLogDir(o)).map((f) =>
      (f.split(/[\\/]/).pop() ?? "").replace(/\.jsonl$/, ""),
    ),
  );
}

/** Usage rows of one Claude Code log read whole, outside the cache (an archived copy, P8.SS1.SH1.T47). */
export function readClaudeLogFile(file: string): UsageRow[] {
  const st: FileState = { offset: 0, agent: "claude", rows: {} };
  const owners: Owners = new Map();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const rec: unknown = JSON.parse(line);
      if (isObj(rec)) applyClaudeLine(st, rec, owners, file);
    } catch {
      // A damaged line is skipped, as in the cached read.
    }
  }
  return Object.values(st.rows);
}

/** Usage rows of one Codex rollout read whole, outside the cache (the backfill's before-and-after check, P20.SS2.SH1.T1). */
export function readCodexLogFile(file: string): UsageRow[] {
  const st: FileState = { offset: 0, agent: "codex", rows: {} };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const rec: unknown = JSON.parse(line);
      if (isObj(rec)) applyCodexLine(st, rec);
    } catch {
      // A damaged line is skipped, as in the cached read.
    }
  }
  return Object.values(st.rows);
}
