// Verb map (plan task 65): every engine command the fleet-view screens call, with its
// fleetctl equivalent, its output shape and a status.
//
// The screens (mods/fleet-view/*.js) reach the engine (the HyperView engine, hp.ps1, which is no longer in the tree) through the
// hp() helper in lib.js, through the small wrappers around it (change, hpDo, act, run2) and
// through two direct `powershell.exe ... -File hp.ps1 ...` invocations. This module scans
// that source for every such call: the command words and the number of positional
// arguments. The fleetctl side (equivalent, output shape, status) is the hand-maintained
// docs/verb-map.json; a command with no entry there is an error, and so is an entry no
// screen calls, so nothing is silently missed.
//
// Nothing here depends on the platform: rows hold command words, never paths. Real paths
// go through ./paths.ts. Standard library only.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { joinPath, type Platform } from "./paths.ts";

export type VerbStatus = "implemented" | "planned" | "dropped";

/** One row of the hand-maintained data (docs/verb-map.json). */
export interface VerbEntry {
  /** The engine command, e.g. "task note". */
  hp: string;
  /** Its positional arguments as placeholders, e.g. "<id> <text>". */
  args: string;
  /** What hp.ps1 prints. */
  hpOutput: string;
  /** The fleetctl equivalent, or "-" when dropped. */
  fleetctl: string;
  /** What the equivalent prints (or will, when planned). */
  output: string;
  status: VerbStatus;
  note: string;
}

export class VerbMapError extends Error {}

const STATUSES: readonly VerbStatus[] = ["implemented", "planned", "dropped"];

/** Engine verbs whose second word is a subcommand (the others take data there). */
const GROUPS = [
  "agent",
  "epic",
  "fs",
  "git",
  "mr",
  "nudges",
  "project",
  "report",
  "secret",
  "services",
  "source",
  "task",
  "term",
  "vm",
  "worktree",
];

/** The checkout root this module lives in (the parent of src/). */
export function repoRoot(): string {
  return fileURLToPath(new URL("../", import.meta.url));
}

/** The screens' directory, the engine, the data file and the table for a checkout root. */
export function verbMapPaths(root: string): {
  screens: string;
  data: string;
  table: string;
} {
  const p = { platform: process.platform as Platform };
  const screens = joinPath(p, root, "mods", "fleet-view");
  return {
    screens,
    data: joinPath(p, root, "docs", "verb-map.json"),
    table: joinPath(p, root, "docs", "verb-map.md"),
  };
}

// ---------------------------------------------------------------------------
// Text walking.

/** The index just past the string or template literal that opens at i, or -1. */
function endOfString(text: string, i: number): number {
  const q = text.charAt(i);
  let depth = 0; // ${ } nesting inside a template
  for (let j = i + 1; j < text.length; j++) {
    const c = text.charAt(j);
    if (c === "\\") {
      j++;
    } else if (depth > 0) {
      if (c === '"' || c === "'" || c === "`") {
        const e = endOfString(text, j);
        if (e < 0) return -1;
        j = e - 1;
      } else if (c === "{") depth++;
      else if (c === "}") depth--;
    } else if (c === q) return j + 1;
    else if (q === "`" && c === "$" && text.charAt(j + 1) === "{") {
      depth = 1;
      j++;
    } else if (q !== "`" && c === "\n") return -1;
  }
  return -1;
}

/** The index of the bracket that closes the opener at i, or -1. */
function closeOf(text: string, i: number): number {
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const c = text.charAt(j);
    if (c === '"' || c === "'" || c === "`") {
      const e = endOfString(text, j);
      if (e < 0) return -1;
      j = e - 1;
    } else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/** The top-level comma-separated pieces of [start, end), brackets and strings aware. */
function splitTop(text: string, start: number, end: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < end; i++) {
    const c = text.charAt(i);
    if (c === '"' || c === "'" || c === "`") {
      const e = endOfString(text, i);
      if (e < 0) throw new VerbMapError("unterminated string");
      i = e - 1;
    } else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from, end).trim();
  if (last) out.push(last);
  return out;
}

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charAt(i) === "\n") n++;
  return n;
}

/** The value of a plain string literal (no ${ }), or null. */
function literal(expr: string): string | null {
  const m = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1$/s.exec(expr.trim());
  if (m === null) return null;
  const body = m[2] ?? "";
  if (m[1] === "`" && body.includes("${")) return null;
  return body.replace(/\\(.)/gs, "$1");
}

// ---------------------------------------------------------------------------
// Resolving a command word that is not a literal.

/** `cond ? "a" : "b"` -> [a, b]. */
function ternary(expr: string): string[] | null {
  const m = /^[^?]+\?\s*(["'][^"']*["'])\s*:\s*(["'][^"']*["'])$/s.exec(
    expr.trim(),
  );
  if (m === null) return null;
  const a = literal(m[1] ?? "");
  const b = literal(m[2] ?? "");
  return a !== null && b !== null ? [a, b] : null;
}

/** `TABLE[key]` where TABLE is a const object of string literals in the same file. */
function tableValues(file: string, expr: string): string[] | null {
  const m = /^([A-Za-z_$][\w$]*)\[[^\]]+\]$/.exec(expr.trim());
  if (m === null) return null;
  const d = new RegExp(`(?:const|let|var)\\s+${m[1]}\\s*=\\s*\\{`).exec(file);
  if (d === null) return null;
  const open = d.index + d[0].length - 1;
  const close = closeOf(file, open);
  if (close < 0) return null;
  const values: string[] = [];
  for (const prop of splitTop(file, open + 1, close)) {
    const v = literal(prop.slice(prop.indexOf(":") + 1));
    if (v === null) return null;
    values.push(v);
  }
  return values.length > 0 ? values : null;
}

/**
 * A parameter in command position (the mailbox's `verb`): the literals every call of the
 * enclosing function passes for it.
 */
function parameterValues(
  file: string,
  name: string,
  at: number,
): string[] | null {
  let fn: RegExpExecArray | null = null;
  const re = /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  for (let m = re.exec(file); m !== null && m.index < at; m = re.exec(file))
    fn = m;
  if (fn === null) return null;
  const index = (fn[2] ?? "").split(",").findIndex((p) => p.trim() === name);
  if (index < 0) return null;
  const values: string[] = [];
  const callRe = new RegExp(`(?<![\\w$.])${fn[1]}\\(`, "g");
  for (let m = callRe.exec(file); m !== null; m = callRe.exec(file)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(file, open);
    if (close < 0 || m.index === fn.index + "function ".length) continue;
    const v = literal(splitTop(file, open + 1, close)[index] ?? "");
    if (v !== null && !values.includes(v)) values.push(v);
  }
  return values.length > 0 ? values : null;
}

/**
 * A local constant in command position (the chat's `verb`): the literal or the two literals
 * of a ternary in the nearest `const name = ...;` above the call.
 */
function localValues(file: string, name: string, at: number): string[] | null {
  const re = new RegExp(`(?:const|let)\\s+${name}\\s*=\\s*([^;\\n]+);`, "g");
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(file); m !== null && m.index < at; m = re.exec(file))
    last = m;
  if (last === null) return null;
  const expr = last[1] ?? "";
  const lit = literal(expr);
  return lit !== null ? [lit] : ternary(expr);
}

function words(
  file: string,
  expr: string,
  at: number,
  where: string,
): string[] {
  const lit = literal(expr);
  if (lit !== null) return [lit];
  const found =
    ternary(expr) ??
    tableValues(file, expr) ??
    (/^[A-Za-z_$][\w$]*$/.test(expr)
      ? (parameterValues(file, expr, at) ?? localValues(file, expr, at))
      : null);
  if (found === null)
    throw new VerbMapError(
      `${where}: cannot tell which command "${expr}" names`,
    );
  return found;
}

// ---------------------------------------------------------------------------
// The call sites.

/** One call: the possible command spellings and how many positional arguments follow. */
interface Site {
  commands: string[];
  minArgs: number;
  maxArgs: number;
}

/** Turn the elements of a positional array into a site. */
function siteOf(
  file: string,
  elems: string[],
  at: number,
  where: string,
): Site | null {
  if (elems.length === 0) return null;
  const heads = words(file, elems[0] ?? "", at, where);
  let rest = elems.slice(1);
  let commands = heads;
  if (heads.some((h) => GROUPS.includes(h)) && rest.length > 0) {
    const subs = words(file, rest[0] ?? "", at, where);
    commands = heads.flatMap((h) => subs.map((s) => `${h} ${s}`));
    rest = rest.slice(1);
  }
  const spreads = rest.filter((e) => e.startsWith("...")).length;
  return {
    commands,
    minArgs: rest.length - spreads,
    maxArgs: rest.length,
  };
}

/**
 * The literal arrays passed to hp() and its wrappers: hp([..]), change([..]), act(cx, [..]),
 * and onMachine({ positional: [..] }), which names the machine and hands the call on to hp().
 */
const CALL_RE =
  /(?<![\w$])(?:hp|change|hpDo)\(\s*\[|(?<![\w$])onMachine\(\s*\{\s*positional:\s*\[|(?<![\w$])act\(\s*cx\s*,\s*\[|(?<![\w$.])steps\.push\(\s*\[\s*\[|(?<![\w$.])run2\(\s*cx\s*,\s*\[\s*\[\s*\[/g;

/** Every engine call in one screens file. */
function sitesIn(name: string, file: string): Site[] {
  const sites: Site[] = [];
  // The regex is shared and global: a scan that threw part way must not leave it mid-file.
  CALL_RE.lastIndex = 0;
  for (let m = CALL_RE.exec(file); m !== null; m = CALL_RE.exec(file)) {
    const lineStart = file.lastIndexOf("\n", m.index) + 1;
    if (file.slice(lineStart, m.index).trimStart().startsWith("//")) continue;
    const open = m.index + m[0].length - 1; // the [ of the positional array
    const close = closeOf(file, open);
    const where = `${name}:${lineOf(file, m.index)}`;
    if (close < 0) throw new VerbMapError(`${where}: unbalanced call`);
    const site = siteOf(file, splitTop(file, open + 1, close), m.index, where);
    if (site !== null) sites.push(site);
  }
  // run2(cx, steps) elsewhere: the steps are pushed with steps.push([[..], {..}]) above.
  // The direct invocations: [... "-File", hpScript(), <command words>] or [..., "--", fleetctlBin(), <command words>]
  // (with the recorded program's leading arguments, ...fleetctlArgv(), between them).
  const direct =
    /(?:"-File",\s*(?:winPath\()?hpScript\(\)\)?|"--",\s*fleetctlBin\(\)(?:\s*,\s*\.\.\.fleetctlArgv\(\))?)\s*,?/g;
  for (let m = direct.exec(file); m !== null; m = direct.exec(file)) {
    let end = m.index + m[0].length;
    let depth = 0;
    for (; end < file.length; end++) {
      const c = file.charAt(end);
      if (c === '"' || c === "'" || c === "`") {
        const e = endOfString(file, end);
        if (e < 0) break;
        end = e - 1;
      } else if (c === "[" || c === "(") depth++;
      else if (c === "]" || c === ")") {
        if (depth === 0) break;
        depth--;
      }
    }
    const where = `${name}:${lineOf(file, m.index)}`;
    const site = siteOf(
      file,
      splitTop(file, m.index + m[0].length, end),
      m.index,
      where,
    );
    if (site !== null) sites.push(site);
  }
  return sites;
}

// ---------------------------------------------------------------------------
// The scan and the table.

export interface CommandUsage {
  minArgs: number;
  maxArgs: number;
}

/** Every distinct engine command the screens call, with the argument counts they use. */
export function scanScreens(screensDir: string): Map<string, CommandUsage> {
  const p = { platform: process.platform as Platform };
  const commands = new Map<string, CommandUsage>();
  const files = readdirSync(screensDir)
    .filter((f) => f.endsWith(".js"))
    .sort();
  for (const f of files) {
    const text = readFileSync(joinPath(p, screensDir, f), "utf8");
    for (const s of sitesIn(f, text)) {
      for (const cmd of s.commands) {
        const c = commands.get(cmd);
        commands.set(cmd, {
          minArgs: Math.min(c?.minArgs ?? s.minArgs, s.minArgs),
          maxArgs: Math.max(c?.maxArgs ?? s.maxArgs, s.maxArgs),
        });
      }
    }
  }
  return commands;
}

/** The hand-maintained mapping; its shape is validated entry by entry. */
export function loadEntries(dataFile: string): VerbEntry[] {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(dataFile, "utf8"));
  } catch (e) {
    throw new VerbMapError(`cannot read ${dataFile}: ${(e as Error).message}`);
  }
  const list = (doc as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(list))
    throw new VerbMapError(`${dataFile} must hold { "commands": [ ... ] }`);
  const seen = new Set<string>();
  return list.map((raw, i): VerbEntry => {
    const e = raw as VerbEntry;
    if (typeof e?.hp !== "string" || e.hp.trim() === "")
      throw new VerbMapError(`entry ${i}: missing "hp"`);
    if (seen.has(e.hp))
      throw new VerbMapError(`entry ${i}: duplicate command "${e.hp}"`);
    seen.add(e.hp);
    for (const k of ["args", "hpOutput", "fleetctl", "output", "note"] as const)
      if (typeof e[k] !== "string")
        throw new VerbMapError(`entry ${i} (${e.hp}): missing "${k}"`);
    if (!STATUSES.includes(e.status))
      throw new VerbMapError(
        `entry ${i} (${e.hp}): status must be one of ${STATUSES.join(", ")}`,
      );
    return e;
  });
}

function placeholders(args: string): number {
  const t = args.trim();
  return t === "" ? 0 : t.split(/\s+/).length;
}

/**
 * The verified rows in a deterministic order. Every scanned command has an entry and every
 * entry is called, each entry's argument count agrees with the calls, and every command is
 * checked against the fleetctl side only (the HyperView engine script is gone).
 */
export function buildRows(root: string): VerbEntry[] {
  const paths = verbMapPaths(root);
  const scan = scanScreens(paths.screens);
  const entries = loadEntries(paths.data);
  const byHp = new Map(entries.map((e) => [e.hp, e]));
  const problems: string[] = [];
  for (const cmd of [...scan.keys()].sort()) {
    if (!byHp.has(cmd))
      problems.push(`"${cmd}" is called by the screens and has no entry`);
  }
  for (const e of entries) {
    const use = scan.get(e.hp);
    if (use === undefined) {
      problems.push(`entry "${e.hp}" is not called by the screens`);
      continue;
    }
    const n = placeholders(e.args);
    if (n < use.minArgs || n > use.maxArgs)
      problems.push(
        `entry "${e.hp}" lists ${n} argument(s), the screens pass ${use.minArgs}-${use.maxArgs}`,
      );
  }
  if (problems.length > 0) throw new VerbMapError(problems.join("\n"));
  return [...scan.keys()].sort().map((cmd) => byHp.get(cmd) as VerbEntry);
}

function cell(s: string): string {
  // A bare <name> would be read as an HTML tag on the site and vanish, and a bare --flag
  // would be typeset there as a dash, so a copied command would be wrong.
  return s
    .replace(/\s*\n\s*/g, " ")
    .replace(/</g, "&lt;")
    .replace(/--/g, "\\-\\-")
    .replace(/\|/g, "\\|");
}

/** The whole document the generator writes. */
export function renderTable(rows: VerbEntry[]): string {
  const lines = [
    "# Verb map: hp to fleetctl",
    "",
    "Generated by `scripts/generate-verb-map.ts` from the screens' source in `mods/fleet-view/` and the hand-maintained data in `docs/verb-map.json`; do not edit it by hand. `bun run generate:verbs` rebuilds it and `bun run generate:verbs -- --check` fails when it is stale.",
    "",
    `Every engine command the screens call (${rows.length} commands), with its fleetctl equivalent, its output shape and a status: implemented (the equivalent exists in fleetctl today), planned (a fleetctl command is still to be built) or dropped (no equivalent; the reason is in the note).`,
    "",
    "| hp | arguments | hp output | fleetctl | output | status | note |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of rows)
    lines.push(
      `| ${[r.hp, r.args || "-", r.hpOutput, r.fleetctl, r.output, r.status, r.note].map(cell).join(" | ")} |`,
    );
  return `${lines.join("\n")}\n`;
}
