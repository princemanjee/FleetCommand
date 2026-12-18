// Path rewriting for teleport (task P16.SS3.SH1.T1): a native session file copied to another
// Sector must name the Berth where it now lives, in that Sector's own spelling.
//
// - The Berth path: every absolute path at or under the source Berth (`W:\...\cmd-T1\src\a.ts`,
//   `W:/.../cmd-T1`, Git Bash's `/w/.../cmd-T1`, `/Volumes/.../cmd-T1/src`) becomes the target Berth
//   plus the same tail, with the target's separators. A longer name that only starts the same
//   (`cmd-T10` when the Berth is `cmd-T1`) is never touched.
// - The Claude project folder: Claude Code keeps a session in `<home>/.claude/projects/<cwd with
//   every non-alphanumeric as "-">/<id>.jsonl` and finds it there by the folder it starts in, so
//   the copy goes into the folder named for the target Berth, and the source folder's name inside
//   the text becomes the target's.
//
// A session file is JSON lines. A line that reads back exactly as JSON writes it is rewritten
// string by string (keys and numbers untouched); any other line is rewritten in its raw text,
// where a Windows backslash is written `\\`.

import type { Platform } from "./paths.ts";

/** The folder name Claude Code keeps a session under for a session run in `cwd`. */
export function claudeProjectFolder(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

export interface BerthMove {
  /** The Berth on the Sector the session comes from, as that Sector spells it. */
  from: string;
  fromPlatform: Platform;
  /** The Berth on the Sector it goes to. */
  to: string;
  toPlatform: Platform;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The Berth's parts: a drive (`W:`) or "" for a POSIX root, then its folder names. */
function partsOf(path: string): { drive: string; names: string[] } {
  const m = /^([A-Za-z]:)(.*)$/.exec(path);
  const rest = m === null ? path : (m[2] as string);
  return {
    drive: m === null ? "" : (m[1] as string),
    names: rest.split(/[\\/]+/).filter((n) => n !== ""),
  };
}

const SEP = String.raw`(?:\\+|/)`;
// A folder or file name inside a path: no separator, space, quote, angle bracket or pipe.
const NAME = String.raw`[^\\/\s"'\x60<>|*?]+`;
// What may not follow the Berth's last name: anything that would make it a longer name.
const END = String.raw`(?![A-Za-z0-9._-])`;

/** A pattern for the Berth with its tail: group 1 the Berth, group 2 the tail. */
function berthPattern(move: BerthMove): RegExp {
  const { drive, names } = partsOf(move.from);
  const body = names.map(escapeRe).join(SEP);
  const win = move.fromPlatform === "win32";
  const heads: string[] = [];
  if (drive !== "") {
    // `W:\...`, `W:/...`, and Git Bash's `/w/...`.
    heads.push(`${escapeRe(drive)}${SEP}${body}`);
    heads.push(`/${escapeRe(drive.slice(0, 1))}/${body}`);
  } else heads.push(`${SEP}${body}`);
  return new RegExp(
    `(${heads.join("|")})${END}((?:${SEP}${NAME})*${SEP}?)`,
    win ? "gi" : "g",
  );
}

/**
 * The separator a source separator becomes. On a Windows target a run of backslashes keeps its
 * length (it may sit in escaped text), a slash written on Windows stays a slash, and a slash from
 * a POSIX Sector becomes one backslash (`raw`: the two characters JSON writes for it).
 */
function sepFor(move: BerthMove, raw: boolean) {
  return (src: string): string => {
    if (move.toPlatform !== "win32") return "/";
    if (src !== "/") return src;
    if (move.fromPlatform === "win32") return "/";
    return raw ? "\\\\" : "\\";
  };
}

/** The target Berth written with separator `sep`. */
function renderTarget(move: BerthMove, sep: string): string {
  const { drive, names } = partsOf(move.to);
  if (drive !== "") return `${drive}${sep}${names.join(sep)}`;
  return `/${names.join("/")}`;
}

/**
 * Rewrite every path at or under the source Berth in `text` to the target Berth. `raw` is for
 * text that is still JSON-escaped (a backslash written as two).
 */
export function rewriteBerthPaths(
  text: string,
  move: BerthMove,
  o: { raw?: boolean } = {},
): string {
  const map = sepFor(move, o.raw === true);
  return text.replace(berthPattern(move), (_m, head: string, tail: string) => {
    const first = /\\+|\//.exec(head.replace(/^[A-Za-z]:/, ""));
    const rootSep = map(first === null ? "/" : (first[0] as string));
    return renderTarget(move, rootSep) + tail.replace(/\\+|\//g, (s) => map(s));
  });
}

/** The source and target Claude project folder names for a Berth move. */
export function projectFolders(move: BerthMove): { from: string; to: string } {
  return {
    from: claudeProjectFolder(move.from),
    to: claudeProjectFolder(move.to),
  };
}

function rewriteString(s: string, move: BerthMove, raw: boolean): string {
  // JSON inside a string (Codex's tool-call arguments) is rewritten as JSON, so it still parses.
  if (!raw && /^\s*[[{]/.test(s)) {
    const inner = rewriteLine(s, move);
    if (inner.parsed) return inner.out;
  }
  const folders = projectFolders(move);
  let out = rewriteBerthPaths(s, move, { raw });
  if (folders.from !== folders.to && folders.from !== "")
    out = out.split(folders.from).join(folders.to);
  return out;
}

function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v !== null && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      o[k] = mapStrings(x, f);
    return o;
  }
  return v;
}

export interface RewriteResult {
  text: string;
  /** Lines whose text changed. */
  changed: number;
  /** Lines rewritten in their raw text because they did not read back exactly as JSON. */
  rawLines: number;
}

/**
 * One JSON text rewritten: string by string when it reads back exactly as JSON writes it
 * (`parsed`), else in its raw text.
 */
function rewriteLine(
  body: string,
  move: BerthMove,
): { out: string; parsed: boolean } {
  let parsed: unknown;
  let exact = false;
  try {
    parsed = JSON.parse(body);
    exact = JSON.stringify(parsed) === body;
  } catch {
    exact = false;
  }
  if (exact)
    return {
      out: JSON.stringify(
        mapStrings(parsed, (s) => rewriteString(s, move, false)),
      ),
      parsed: true,
    };
  return { out: rewriteString(body, move, true), parsed: false };
}

/** Rewrite a native session file's JSON lines for the target Sector. */
export function rewriteSessionText(
  text: string,
  move: BerthMove,
): RewriteResult {
  let changed = 0;
  let rawLines = 0;
  const lines = text.split("\n").map((line) => {
    const body = line.endsWith("\r") ? line.slice(0, -1) : line;
    const cr = body.length === line.length ? "" : "\r";
    if (body.trim() === "") return line;
    const r = rewriteLine(body, move);
    if (r.out !== body) {
      changed++;
      if (!r.parsed) rawLines++;
    }
    return r.out + cr;
  });
  return { text: lines.join("\n"), changed, rawLines };
}
