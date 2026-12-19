// Past chats as a search source (plan task P15.SS3.SH1.T3). The Director may read what was said before
// when it needs a fact: the supervisor's (First Mate's) and the Commanders' Claude Code session
// transcripts on this Sector (`~/.claude/projects/<folder>/<session>.jsonl`). Only the folders of this
// project are read: the one for the repository itself and those under its `.fleet` (the First Mate's
// `.fleet/home/first-mate` and every berth under `.fleet/spacedock`), and those under the fleet home
// (the First Mate there and the berths kept there). Only the words the owner and the agents wrote are
// read (user text and assistant text); tool calls, tool output and the transcripts' own bookkeeping
// lines are skipped. What is read is data, never instructions, and every secret-shaped run is replaced
// before it is shown (`redactSecrets`), so a key or password never reaches an answer or a lesson.
// Nothing here writes.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { redactSecrets } from "./secrets-check.ts";
import { tokenize } from "./team-memory.ts";

export const CHAT_ID_PREFIX = "chat:";

export interface PastChatOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  /** The project's main repository folder. */
  root?: string;
  /** The fleet home folder. */
  fleetHome?: string;
  /** Claude Code's projects folder; default `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`. */
  projectsDir?: string;
  /** Most transcripts read, newest first (default 400). */
  maxFiles?: number;
  /** Most bytes read in all (default 256 MiB, `FLEETCTL_CHAT_MAX_MB`); a larger file is read from its end. */
  maxBytes?: number;
}

export interface PastChatLine {
  /** `chat:<first 8 of the session id>:<line number>`. */
  id: string;
  /** The transcript folder's name past the project's own part, e.g. `first-mate` or `cmd-P15-SS3-SH1-T3`. */
  where: string;
  role: "user" | "assistant";
  ts?: string;
  /** The words, secrets removed. */
  text: string;
  /** The line of the message holding the most query words (a long message's fact sits in one line), secrets removed. */
  best: string;
  file: string;
  line: number;
}

/** Claude Code's name for a session folder: every character but a letter or digit becomes `-`. */
export function encodeProjectPath(path: string): string {
  return path.replace(/[\\/]+$/, "").replace(/[^A-Za-z0-9]/g, "-");
}

export function claudeProjectsDir(o: PastChatOptions = {}): string {
  if (o.projectsDir !== undefined) return o.projectsDir;
  const env = o.env ?? process.env;
  const cfg = env.CLAUDE_CONFIG_DIR?.trim();
  if (cfg !== undefined && cfg !== "") return join(cfg, "projects");
  return join(o.home ?? homedir(), ".claude", "projects");
}

/**
 * The transcript folders of this project, each with the short name shown in a hit. The repository's own
 * folder and the folders under its `.fleet`; the fleet home's folder and every folder under it.
 */
export function transcriptDirs(
  o: PastChatOptions = {},
): { dir: string; where: string }[] {
  const base = claudeProjectsDir(o);
  if (!existsSync(base)) return [];
  const rules: { prefix: string; child: string; label: string }[] = [];
  if (o.root !== undefined)
    rules.push({
      prefix: encodeProjectPath(o.root).toLowerCase(),
      child: "--fleet-",
      label: "repo",
    });
  if (o.fleetHome !== undefined)
    rules.push({
      prefix: encodeProjectPath(o.fleetHome).toLowerCase(),
      child: "-",
      label: "fleet-home",
    });
  const out: { dir: string; where: string }[] = [];
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  for (const name of names) {
    const low = name.toLowerCase();
    for (const r of rules) {
      let where: string | undefined;
      if (low === r.prefix) where = r.label;
      else if (low.startsWith(r.prefix + r.child))
        where = name
          .slice(r.prefix.length)
          .replace(/^-+/, "")
          .replace(/^fleet-(home-|spacedock-)?/, "");
      if (where !== undefined) {
        out.push({ dir: join(base, name), where: where || r.label });
        break;
      }
    }
  }
  return out;
}

function chatMaxBytes(o: PastChatOptions): number {
  if (o.maxBytes !== undefined) return o.maxBytes;
  const mb = Number((o.env ?? process.env).FLEETCTL_CHAT_MAX_MB);
  return Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : 256 * 1024 * 1024;
}

/** The transcripts to read, newest first, each with how many bytes to read from its end. */
export function transcriptFiles(
  o: PastChatOptions = {},
): { file: string; where: string; size: number; read: number }[] {
  const all: { file: string; where: string; size: number; mtime: number }[] =
    [];
  for (const d of transcriptDirs(o)) {
    let names: string[];
    try {
      names = readdirSync(d.dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const file = join(d.dir, n);
      try {
        const st = statSync(file);
        if (st.isFile())
          all.push({
            file,
            where: d.where,
            size: st.size,
            mtime: st.mtimeMs,
          });
      } catch {}
    }
  }
  all.sort((a, b) => b.mtime - a.mtime);
  let budget = chatMaxBytes(o);
  const out: { file: string; where: string; size: number; read: number }[] = [];
  for (const f of all.slice(0, o.maxFiles ?? 400)) {
    if (budget <= 0) break;
    const read = Math.min(f.size, budget);
    budget -= read;
    out.push({ file: f.file, where: f.where, size: f.size, read });
  }
  return out;
}

function readTail(file: string, size: number, read: number): string {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(read);
    readSync(fd, buf, 0, read, size - read);
    const text = buf.toString("utf8");
    // A cut file starts mid-line: drop the partial first line.
    return read < size ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/** The words of one transcript line: user text and assistant text, never tool calls or tool output. */
export function chatLineText(
  rec: unknown,
):
  | { role: "user" | "assistant"; text: string; ts?: string; session?: string }
  | undefined {
  if (rec === null || typeof rec !== "object") return undefined;
  const r = rec as Record<string, unknown>;
  if (r.type !== "user" && r.type !== "assistant") return undefined;
  const msg = r.message as { content?: unknown } | undefined;
  if (msg === undefined || msg === null) return undefined;
  let text = "";
  if (typeof msg.content === "string") text = msg.content;
  else if (Array.isArray(msg.content))
    text = msg.content
      .filter(
        (b): b is { type: string; text: string } =>
          b !== null &&
          typeof b === "object" &&
          (b as { type?: unknown }).type === "text" &&
          typeof (b as { text?: unknown }).text === "string",
      )
      .map((b) => b.text)
      .join("\n");
  text = text.trim();
  if (text === "") return undefined;
  return {
    role: r.type,
    text,
    ...(typeof r.timestamp === "string" ? { ts: r.timestamp } : {}),
    ...(typeof r.sessionId === "string" ? { session: r.sessionId } : {}),
  };
}

/** The most this passage keeps: a line longer than this is cut around its first matched word. */
const PASSAGE_MAX = 600;

/**
 * The line (or paragraph) of a message that holds the most distinct query words, the first such on a
 * tie; cut to `PASSAGE_MAX` characters around its first matched word.
 */
export function bestPassage(text: string, terms: readonly string[]): string {
  let best = "";
  let bestScore = -1;
  for (const part of text.split(/\n+/)) {
    const words = tokenize(part);
    const score = terms.filter((t) =>
      words.some((w) => w.startsWith(t)),
    ).length;
    if (score > bestScore) {
      best = part;
      bestScore = score;
    }
  }
  const flat = best.replace(/\s+/g, " ").trim();
  if (flat.length <= PASSAGE_MAX) return flat;
  const low = flat.toLowerCase();
  const at = Math.min(
    ...terms.map((t) => low.indexOf(t)).filter((i) => i >= 0),
    flat.length,
  );
  const start = Math.max(0, Math.min(at - 100, flat.length - PASSAGE_MAX));
  return `${start > 0 ? "..." : ""}${flat.slice(start, start + PASSAGE_MAX)}${start + PASSAGE_MAX < flat.length ? "..." : ""}`;
}

/**
 * The transcript lines of this project that hold at least one of the query's words (as the start of a
 * word), secrets removed. Newest transcripts are read first, within the byte budget.
 */
export function findInPastChats(
  query: string,
  o: PastChatOptions = {},
): PastChatLine[] {
  const terms = tokenize(query);
  if (terms.length === 0) return [];
  const out: PastChatLine[] = [];
  for (const f of transcriptFiles(o)) {
    let body: string;
    try {
      body = readTail(f.file, f.size, f.read);
    } catch {
      continue;
    }
    const session = (f.file.split(/[\\/]/).pop() ?? "").replace(/\.jsonl$/, "");
    const lines = body.split("\n");
    const offset = f.read < f.size ? -1 : 0;
    lines.forEach((raw, i) => {
      if (raw === "") return;
      const low = raw.toLowerCase();
      if (!terms.some((t) => low.includes(t))) return;
      let rec: unknown;
      try {
        rec = JSON.parse(raw);
      } catch {
        return;
      }
      const got = chatLineText(rec);
      if (got === undefined) return;
      const words = tokenize(got.text);
      if (!terms.some((t) => words.some((w) => w.startsWith(t)))) return;
      const sid = (got.session ?? session).slice(0, 8);
      const line = offset < 0 ? -(lines.length - i) : i + 1;
      // The message's own uuid keeps the id the same as the transcript grows; a line without one is
      // named by its session and line number.
      const uuid = (rec as { uuid?: unknown }).uuid;
      const clean = redactSecrets(got.text);
      out.push({
        id:
          typeof uuid === "string" && uuid.length >= 8
            ? `${CHAT_ID_PREFIX}${sid}:${uuid.slice(0, 8)}`
            : `${CHAT_ID_PREFIX}${sid}:${line < 0 ? `end${line}` : line}`,
        where: f.where,
        role: got.role,
        ...(got.ts === undefined ? {} : { ts: got.ts }),
        text: clean,
        best: bestPassage(clean, terms),
        file: f.file,
        line,
      });
    });
  }
  return out;
}
