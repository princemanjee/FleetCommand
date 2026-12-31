// The one write path to the charter's `[director]` table (task P27.SS2.SH1.T3; spec section 7, E1).
// FleetView and `fleetctl director set` both come here. The file is edited as text, line by line,
// so every comment, blank line and key order outside the changed value stays byte for byte; the
// table is never re-serialized. Two guards stand behind each edit:
//   1. the edited text must parse to exactly the original plus the one intended change, and
//   2. the charter check (`parseCharter`) must accept it; if either fails nothing is written.
// Standard library only.
import { readFileSync, writeFileSync } from "node:fs";
import { CharterError, parseCharter } from "./charter.ts";
import { parseToml, TomlSyntaxError, type TomlTable } from "./toml.ts";

/** Per-machine values `director set machine` can change; `degraded: null` removes the mark. */
export interface MachineSet {
  min_cloud?: number;
  max_cloud?: number;
  min_local?: number;
  max_local?: number;
  min_free_gb?: number;
  local_allowed?: boolean;
  degraded?: string | null;
}

export type DirectorEdit =
  /** `value` null takes a model's cap away; a class always has one. */
  | { kind: "cap"; target: string; value: number | null }
  | { kind: "machine"; name: string; set: MachineSet }
  | { kind: "order"; names: string[] }
  | { kind: "primary"; name: string }
  /** `director_wait_minutes`: how long a Task may wait for a machine before the Orchestrator is asked. */
  | { kind: "wait"; minutes: number };

/** The edit cannot be made, or would not leave the file as intended. Nothing was written. */
export class DirectorEditError extends Error {}

interface Header {
  /** Line of the `[...]` / `[[...]]` header. */
  at: number;
  /** First line of the block: the header plus the comment lines stuck to its top. */
  start: number;
  array: boolean;
  path: string;
}

const HEADER_RE = /^\s*(\[\[?)\s*([^\]#]+?)\s*\]\]?\s*(#.*)?$/;
const isBlank = (l: string) => l.trim() === "";
const isComment = (l: string) => l.trimStart().startsWith("#");
const isContent = (l: string) => !isBlank(l) && !isComment(l);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function headers(lines: string[]): Header[] {
  const out: Header[] = [];
  lines.forEach((l, i) => {
    const m = HEADER_RE.exec(l);
    if (m === null) return;
    const path = (m[2] as string).replace(/\s+/g, "");
    let start = i;
    const floor = (out[out.length - 1]?.at ?? -1) + 1;
    while (start - 1 >= floor && isComment(lines[start - 1] as string)) start--;
    out.push({ at: i, start, array: m[1] === "[[", path });
  });
  return out;
}

/** Lines `[from, to)` hold the table's own keys: from after its header to where the next block starts. */
function tableSpan(
  hs: Header[],
  lines: string[],
  path: string,
): { header: number; from: number; to: number } | undefined {
  const k = hs.findIndex((h) => !h.array && h.path === path);
  if (k < 0) return undefined;
  const h = hs[k] as Header;
  return { header: h.at, from: h.at + 1, to: hs[k + 1]?.start ?? lines.length };
}

function keyLine(
  lines: string[],
  from: number,
  to: number,
  key: string,
): number {
  const re = new RegExp(
    `^\\s*(?:${escapeRe(key)}|"${escapeRe(key)}"|'${escapeRe(key)}')\\s*=`,
  );
  for (let i = from; i < to; i++) if (re.test(lines[i] as string)) return i;
  return -1;
}

/** Line after the last key line of a span (after the header when it has none). */
function insertAfter(
  lines: string[],
  header: number,
  from: number,
  to: number,
): number {
  let last = header;
  for (let i = from; i < to; i++) if (isContent(lines[i] as string)) last = i;
  return last + 1;
}

function tomlString(s: string): string {
  for (const ch of s) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x20 || c === 0x7f)
      throw new DirectorEditError(
        "the text may not contain control characters",
      );
  }
  return JSON.stringify(s);
}

function format(v: number | boolean | string): string {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new DirectorEditError(`not a number: ${v}`);
    return String(v);
  }
  return typeof v === "boolean" ? String(v) : tomlString(v);
}

/** Split what follows `=` into the value, the space before a comment and the comment. */
function splitValue(rest: string): {
  value: string;
  gap: string;
  comment: string;
} {
  let end: number;
  if (rest.startsWith('"""') || rest.startsWith("'''"))
    throw new DirectorEditError("cannot edit a multi-line string in place");
  if (rest.startsWith('"') || rest.startsWith("'")) {
    const q = rest[0] as string;
    end = 1;
    while (end < rest.length && rest[end] !== q)
      end += q === '"' && rest[end] === "\\" ? 2 : 1;
    end++;
  } else {
    const hash = rest.indexOf("#");
    end = (hash < 0 ? rest : rest.slice(0, hash)).trimEnd().length;
    if (rest.startsWith("[") && !rest.slice(0, end).trimEnd().endsWith("]"))
      throw new DirectorEditError("cannot edit a multi-line value in place");
  }
  const tail = /^(\s*)(#.*)?$/.exec(rest.slice(end));
  if (tail === null)
    throw new DirectorEditError(`cannot read the value in "${rest}"`);
  return {
    value: rest.slice(0, end),
    gap: tail[1] as string,
    comment: tail[2] ?? "",
  };
}

/**
 * Put `key = value` in the span: replace the value of an existing line (comment and its column kept)
 * or add one line after the span's last key. `keyText` is how a new key is written.
 */
function putKey(
  lines: string[],
  span: { header: number; from: number; to: number },
  key: string,
  keyText: string,
  value: number | boolean | string,
): void {
  const text = format(value);
  const i = keyLine(lines, span.from, span.to, key);
  if (i < 0) {
    lines.splice(
      insertAfter(lines, span.header, span.from, span.to),
      0,
      `${keyText} = ${text}`,
    );
    return;
  }
  const m = /^(\s*[^=]*=\s*)(.*)$/.exec(lines[i] as string) as RegExpExecArray;
  const old = splitValue(m[2] as string);
  if (old.comment === "") {
    lines[i] = `${m[1]}${text}`;
    return;
  }
  const width = old.value.length + old.gap.length;
  lines[i] =
    `${m[1]}${text}${" ".repeat(Math.max(1, width - text.length))}${old.comment}`;
}

function removeKey(
  lines: string[],
  span: { from: number; to: number },
  key: string,
): void {
  const i = keyLine(lines, span.from, span.to, key);
  if (i >= 0) lines.splice(i, 1);
}

function machineBlocks(lines: string[], hs: Header[]) {
  const blocks: { start: number; end: number; name: string }[] = [];
  hs.forEach((h, k) => {
    if (!h.array || h.path !== "director.machines") return;
    let end = hs[k + 1]?.start ?? lines.length;
    while (end > h.at + 1 && isBlank(lines[end - 1] as string)) end--;
    const i = keyLine(lines, h.at + 1, end, "name");
    const m = i < 0 ? null : /=\s*["']([^"']*)["']/.exec(lines[i] as string);
    blocks.push({ start: h.start, end, name: m?.[1] ?? "" });
  });
  return blocks;
}

/** The edited text, or throws `DirectorEditError`. Does not run the charter check. */
export function applyDirectorEdit(text: string, edit: DirectorEdit): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let before: TomlTable;
  try {
    before = parseToml(text);
  } catch (e) {
    if (e instanceof TomlSyntaxError)
      throw new DirectorEditError(`the file is not valid TOML: ${e.message}`);
    throw e;
  }
  if (typeof before.director !== "object" || before.director === null)
    throw new DirectorEditError("the charter has no [director] table");

  const lines = text.split(eol);
  const hs = headers(lines);
  const need = (path: string) => {
    const s = tableSpan(hs, lines, path);
    if (s === undefined)
      throw new DirectorEditError(`the charter has no [${path}] table`);
    return s;
  };

  if (edit.kind === "cap") {
    const dot = edit.target.indexOf(".");
    if (edit.value === null) {
      if (dot < 0)
        throw new DirectorEditError(
          `a class always has a cap: give ${edit.target} a number; none is for a model (<class>.<model>)`,
        );
      for (;;) {
        const s = tableSpan(headers(lines), lines, "director.model_caps");
        const n = lines.length;
        if (s !== undefined) removeKey(lines, s, edit.target);
        if (lines.length === n) break;
      }
    } else if (dot < 0) {
      putKey(
        lines,
        need("director.caps"),
        edit.target,
        edit.target,
        edit.value,
      );
    } else {
      const quoted = `"${edit.target}"`;
      const s = tableSpan(hs, lines, "director.model_caps");
      if (s !== undefined) putKey(lines, s, edit.target, quoted, edit.value);
      else {
        const caps = need("director.caps");
        lines.splice(
          insertAfter(lines, caps.header, caps.from, caps.to),
          0,
          "",
          "[director.model_caps]",
          `${quoted} = ${format(edit.value)}`,
        );
      }
    }
  } else if (edit.kind === "primary") {
    putKey(lines, need("director"), "primary", "primary", edit.name);
  } else if (edit.kind === "wait") {
    putKey(
      lines,
      need("director"),
      "director_wait_minutes",
      "director_wait_minutes",
      edit.minutes,
    );
  } else if (edit.kind === "machine") {
    const first = machineBlocks(lines, hs).find((b) => b.name === edit.name);
    if (first === undefined)
      throw new DirectorEditError(
        `no machine "${edit.name}" in [[director.machines]]`,
      );
    // An inserted or removed line moves what follows it, so the block is found again each time.
    const span = () => {
      const now = headers(lines);
      const h = now.find((x) => x.start === first.start) as Header;
      const b = machineBlocks(lines, now).find((x) => x.start === first.start);
      return { header: h.at, from: h.at + 1, to: b?.end ?? lines.length };
    };
    for (const [key, v] of Object.entries(edit.set)) {
      if (v === undefined) continue;
      if (v === null) removeKey(lines, span(), key);
      else putKey(lines, span(), key, key, v);
    }
  } else {
    const blocks = machineBlocks(lines, hs);
    const have = blocks.map((b) => b.name);
    const want = edit.names;
    if (
      want.length !== have.length ||
      new Set(want).size !== want.length ||
      !want.every((n) => have.includes(n))
    )
      throw new DirectorEditError(
        `order must list every machine once (${have.join(", ")}), not ${want.join(", ")}`,
      );
    const bodies = blocks.map((b) => lines.slice(b.start, b.end));
    // Each slot keeps its place and the blank lines after it; only what stands in it changes.
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i] as { start: number; end: number };
      lines.splice(
        b.start,
        b.end - b.start,
        ...(bodies[have.indexOf(want[i] as string)] as string[]),
      );
    }
  }

  const after = lines.join(eol);
  let parsed: TomlTable;
  try {
    parsed = parseToml(after);
  } catch (e) {
    throw new DirectorEditError(
      `the edit would leave invalid TOML (${e instanceof Error ? e.message : String(e)}); nothing was written`,
    );
  }
  const expected = expectedAfter(before, edit);
  if (!sameValue(parsed, expected))
    throw new DirectorEditError(
      "the edit would change more than the asked value; nothing was written",
    );
  return after;
}

/** The parsed original with the one intended change made, to compare the edited text against. */
function expectedAfter(before: TomlTable, edit: DirectorEdit): TomlTable {
  const t = structuredClone(before);
  const d = t.director as TomlTable;
  if (edit.kind === "cap") {
    const dot = edit.target.indexOf(".");
    const key = dot < 0 ? "caps" : "model_caps";
    if (edit.value === null)
      delete (d[key] as TomlTable | undefined)?.[edit.target];
    else
      d[key] = {
        ...((d[key] as TomlTable | undefined) ?? {}),
        [edit.target]: edit.value,
      };
  } else if (edit.kind === "primary") {
    d.primary = edit.name;
  } else if (edit.kind === "wait") {
    d.director_wait_minutes = edit.minutes;
  } else if (edit.kind === "machine") {
    const m = (d.machines as TomlTable[]).find((x) => x.name === edit.name);
    if (m !== undefined)
      for (const [k, v] of Object.entries(edit.set)) {
        if (v === undefined) continue;
        if (v === null) delete m[k];
        else m[k] = v;
      }
  } else {
    const ms = d.machines as TomlTable[];
    d.machines = edit.names.map((n) => ms.find((x) => x.name === n));
  }
  return t;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => sameValue(x, b[i]))
    );
  if (typeof a === "object" && typeof b === "object" && a && b) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every((k) => sameValue((a as TomlTable)[k], (b as TomlTable)[k]))
    );
  }
  return a === b;
}

export interface EditResult {
  /** False when the file already had the value; nothing was written. */
  changed: boolean;
  text: string;
}

/**
 * Edit the charter file: make the edit, run the charter check on the result and write it only if
 * both pass. A refusal throws (`DirectorEditError` or `CharterError`) and leaves the file untouched.
 */
export function editCharterFile(file: string, edit: DirectorEdit): EditResult {
  const text = readFileSync(file, "utf8");
  const next = applyDirectorEdit(text, edit);
  if (next === text) return { changed: false, text };
  parseCharter(next);
  writeFileSync(file, next);
  return { changed: true, text: next };
}

export { CharterError };
