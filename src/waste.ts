// Dollars wasted, from the failure log (task P8.SS1.SH1.T68). `waste add` (src/waste-add.ts) writes to it.
// The owner's failure log (a markdown file) gives each entry a line `- Est. cost: $<amount> (<basis>)`
// or `**Est. cost:** $<amount>`. `fleetctl waste` sums those lines and also keeps the header's own total (`logTotal`, its
// "Estimated dollars wasted" line), which the Dashboard shows (task P30.SS1.SH1.T13);
// lists every failure in the log (each heading with no heading under it, inside a `# Part` of the log,
// except the log's own notes such as "The pattern" or "Running total"), and names the newest by the date in
// its heading. `fleetctl waste show <id>` prints one failure. The file is the fleet setting `failure_log`;
// unset, the PC uses the owner's default path and any other machine has none.
import { existsSync, readFileSync } from "node:fs";
import { flagString, parseArgs } from "./args.ts";
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import type { Platform } from "./paths.ts";
import { addToLog } from "./waste-add.ts";

/** The failure log on the owner's PC, used when `failure_log` is unset there. */
export const DEFAULT_FAILURE_LOG_PC =
  "W:\\Code\\GitHub\\PRMLLMLibrary\\wiki\\FAILURE-LOG.md";
export const NO_FAILURE_LOG = "no failure log on this machine";

/** One failure of the log. */
export interface WasteEntry {
  /** Stable while the heading's words stay the same: a hash of them (a repeat gets -2, -3...). */
  id: string;
  /** YYYY-MM-DD, with " HH:MM" when the heading gives a time; a heading under a dated one takes its date. */
  date: string | null;
  project: string;
  title: string;
  /** The log part it sits in, e.g. "Part 1. Central log". */
  part: string;
  /** The Est. cost amount in dollars, or null when the entry has no Est. cost line. */
  amount: number | null;
  /** The words after the amount, e.g. "2 h of his time at $50/h". */
  basis: string | null;
  what_happened: string | null;
  cause: string | null;
  /** The entry's own cost words (its "Cost:" line), apart from the Est. cost line. */
  cost: string | null;
  /** The entry's text under its heading. */
  body: string;
  /** 1-based line of the heading in the file. */
  line: number;
}
export interface WasteNewest {
  id: string;
  date: string | null;
  title: string;
  amount: number | null;
}
export interface WasteReport {
  /** The log's own running total (its "Estimated dollars wasted: $X" line), null when it has none. The Dashboard shows
   * this (task P30.SS1.SH1.T13). */
  logTotal: number | null;
  /** Sum of every Est. cost line in the file. */
  total: number;
  /** Failures in the log (the tally). */
  count: number;
  /** Failures that carry an Est. cost line. */
  costed: number;
  newest: WasteNewest | null;
  entries: WasteEntry[];
  file: string | null;
}

// `- Est. cost: $12.50 (basis)`, `**Est. cost:** $1,200`, `- **Est. cost:** ~$3 basis`.
const COST =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Est\.\s*cost\s*:?\s*(?:\*\*)?\s*:?\s*~?\s*\$\s*([\d,]*\d(?:\.\d+)?)(.*)$/i;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
// The time after a heading's date: " 04:05", ", 04:05" or " (04:05)", each also from-to ("03:31 to 03:49"); the start counts.
const CLOCK = "(\\d{1,2}:\\d{2})(?:\\s*(?:to|-|–|—)\\s*\\d{1,2}:\\d{2})?";
const TIME = `(?:\\s*\\(\\s*${CLOCK}\\s*\\)|(?:[ T]+|\\s*,\\s*)${CLOCK})?`;
const ISO = new RegExp(`(\\d{4}-\\d{2}-\\d{2})${TIME}`);
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const LONG = new RegExp(
  `\\b(${MONTHS.join("|")})\\s+(\\d{1,2}),\\s*(\\d{4})`,
  "i",
);
// Day first: "28 Dec 2026", "28 December 2026 (18:20)", "5 Sept. 2026 18:20".
const DAY_FIRST = new RegExp(
  `\\b(\\d{1,2})\\s+(${MONTHS.map((m) => m.slice(0, 3)).join("|")})[a-z]*\\.?\\s+(\\d{4})\\b${TIME}`,
  "i",
);
// The log's own notes, not failures.
const NOT_ENTRY =
  /^(\d+(\.\d+)*\.?\s+)?(the\s+)?(running total|pattern|pattern analysis|standing rules|known tool limitations|structural corrections|summary|itemized summary|where to take this|not counted|resolved limitation|incidents|claude error log|failure log|refusal and incident log)\b/i;

/** Round to cents, so a sum of many entries does not print 0.30000000000000004. */
const cents = (n: number) => Math.round(n * 100) / 100;

/** The log's own running total: the first "Estimated dollars wasted: $X" line outside a code block (bold or plain). */
export function logTotalOf(lines: string[]): number | null {
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = /^\W*Estimated dollars wasted:\W*\$\s*([\d,]+(?:\.\d+)?)/i.exec(
      line,
    );
    if (m) return cents(Number((m[1] ?? "").replace(/,/g, "")));
  }
  return null;
}

function headingDate(text: string): string | null {
  const time = (t?: string) => (t ? ` ${t.padStart(5, "0")}` : "");
  const d = ISO.exec(text);
  if (d) return `${d[1]}${time(d[2] ?? d[3])}`;
  const l = LONG.exec(text);
  if (l) {
    const m = MONTHS.indexOf((l[1] ?? "").toLowerCase()) + 1;
    return `${l[3]}-${String(m).padStart(2, "0")}-${String(l[2]).padStart(2, "0")}`;
  }
  const f = DAY_FIRST.exec(text);
  if (f) {
    const m =
      MONTHS.findIndex((x) => x.startsWith((f[2] ?? "").toLowerCase())) + 1;
    return `${f[3]}-${String(m).padStart(2, "0")}-${String(f[1]).padStart(2, "0")}${time(f[4] ?? f[5])}`;
  }
  return null;
}

/** A heading's words without its date: project and title. "2026-11-28 04:05 — FleetCommand T52: ran x" → FleetCommand T52 / ran x. */
export function splitHeading(text: string): {
  project: string;
  title: string;
} {
  const rest = text
    .replace(ISO, "")
    .replace(LONG, "")
    .replace(DAY_FIRST, "")
    .replace(/^\s*\d+(\.\d+)*\.?\s+/, "")
    .replace(/^\s*(incident\s+\d+\.?)\s*/i, "")
    .replace(/^[\s,·—–:.|-]+/, "")
    .trim();
  // The first separator outside brackets: ", ", ": " or a dash between spaces.
  let depth = 0;
  for (let i = 0; i < rest.length && i <= 60; i++) {
    const ch = rest[i];
    if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    if (depth > 0 || i === 0) continue;
    const two = rest.slice(i, i + 2);
    const dash = /^ [—–-] /.exec(rest.slice(i, i + 3));
    if (two === ", " || two === ": " || dash)
      return {
        project: rest.slice(0, i).trim(),
        title: rest.slice(i + (dash ? 3 : 2)).trim(),
      };
  }
  return { project: "", title: rest || text };
}

// FNV-1a, 32 bits, as 8 hex digits.
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// A labelled field of a body: "- What happened: ...", "**Cost.** ...", "Real cause: ...", up to a blank
// line or the next bullet.
function field(lines: string[], label: RegExp): string | null {
  const re = new RegExp(
    `^\\s*(?:[-*+]\\s+)?(?:\\*\\*)?(?:${label.source})\\s*(?:\\*\\*)?\\s*[.:]\\s*(?:\\*\\*)?\\s*(.*)$`,
    "i",
  );
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i] ?? "");
    if (!m) continue;
    const out = [m[1] ?? ""];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j] ?? "";
      if (l.trim() === "" || /^\s*([-*+]\s|\d+\.\s|\*\*[A-Z])/.test(l)) break;
      out.push(l.trim());
    }
    const s = out.join(" ").trim();
    return s === "" ? null : s;
  }
  return null;
}

interface Head {
  level: number;
  text: string;
  line: number;
  start: number;
  date: string | null;
  part: string;
}

/** Every failure of a failure log's text, the Est. cost total and the newest. */
export function parseWaste(text: string): Omit<WasteReport, "file"> {
  const lines = text.split(/\r?\n/);
  const heads: Head[] = [];
  let total = 0;
  let inFence = false;
  let part = "";
  const costLines: number[] = [];
  const stack: Head[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = HEADING.exec(line);
    if (h) {
      const level = (h[1] ?? "#").length;
      const t = h[2] ?? "";
      if (level === 1) {
        const p = /^(Part\s+\w+\.?[^(]*)/i.exec(t);
        part = p ? (p[1] ?? "").trim().replace(/\s+$/, "") : "";
        stack.length = 0;
        heads.push({ level, text: t, line: i, start: i + 1, date: null, part });
        continue;
      }
      while (stack.length && (stack[stack.length - 1]?.level ?? 0) >= level)
        stack.pop();
      const own = headingDate(t);
      const inherited = [...stack].reverse().find((s) => s.date)?.date ?? null;
      const head = {
        level,
        text: t,
        line: i,
        start: i + 1,
        date: own ?? inherited,
        part,
      };
      heads.push(head);
      stack.push(head);
      continue;
    }
    const c = COST.exec(line);
    if (c) {
      const amount = Number((c[1] ?? "0").replace(/,/g, ""));
      if (Number.isFinite(amount)) {
        total += amount;
        costLines.push(i);
      }
    }
  }
  const entries: WasteEntry[] = [];
  const seen = new Map<string, number>();
  for (let k = 0; k < heads.length; k++) {
    const hd = heads[k] as Head;
    if (hd.level === 1 || hd.part === "") continue;
    const next = heads[k + 1];
    // A heading with headings under it only groups them (Coco's dated session, "2. Assistant errors"),
    // unless its own text records a failure: an Est. cost line or a What happened / Cost label.
    const own = lines.slice(hd.start, next ? next.line : lines.length);
    const recordsOne = own.some(
      (l) =>
        COST.test(l) ||
        /^\s*(?:[-*+]\s+)?(?:\*\*)?(what happened|cost)\s*(?:\*\*)?\s*[.:]/i.test(
          l,
        ),
    );
    if (next && next.level > hd.level && !recordsOne) continue;
    if (NOT_ENTRY.test(hd.text)) continue;
    const end = next ? next.line : lines.length;
    const bodyLines = lines.slice(hd.start, end);
    while (
      bodyLines.length &&
      /^\s*(---)?\s*$/.test(bodyLines[bodyLines.length - 1] ?? "")
    )
      bodyLines.pop();
    while (bodyLines.length && (bodyLines[0] ?? "").trim() === "")
      bodyLines.shift();
    const body = bodyLines.filter((l) => !/^<!--.*-->\s*$/.test(l)).join("\n");
    let amount: number | null = null;
    let basis: string | null = null;
    for (const at of costLines) {
      if (at < hd.start || at >= end) continue;
      const c = COST.exec(lines[at] ?? "");
      if (!c) continue;
      amount = cents((amount ?? 0) + Number((c[1] ?? "0").replace(/,/g, "")));
      const b = (c[2] ?? "")
        .trim()
        .replace(/^\(\s*/, "")
        .replace(/\s*\)\s*\.?$/, "")
        .trim();
      if (b) basis = basis ? `${basis}; ${b}` : b;
    }
    // Part 1 headings name their project; the other parts are one project's log each ("Part 3. Coco").
    const partProject = /^Part\s+1\b/i.test(hd.part)
      ? ""
      : (hd.part
          .replace(/^Part\s+\w+\.?\s*/i, "")
          .split(",")[0]
          ?.trim() ?? "");
    const split = splitHeading(hd.text);
    const { project, title } = partProject
      ? {
          project: partProject,
          title:
            hd.text
              .replace(/^\s*(incident\s+)?\d+(\.\d+)*\.?\s+/i, "")
              .replace(
                new RegExp(
                  `^s*(?:${ISO.source}|${LONG.source}|${DAY_FIRST.source})`,
                  "i",
                ),
                "",
              )
              .replace(/^[\s,·—–:.|-]+/, "")
              .trim() || hd.text,
        }
      : split;
    const base = hash(hd.text);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const noEst = bodyLines.filter((l) => !COST.test(l));
    entries.push({
      id: n === 1 ? base : `${base}-${n}`,
      date: hd.date,
      project,
      title,
      part: hd.part,
      amount,
      basis,
      what_happened: field(noEst, /what happened|what went wrong/),
      cause: field(noEst, /real cause|root cause|cause|why/),
      cost: field(noEst, /cost/),
      body,
      line: hd.line + 1,
    });
  }
  // Newest by date and time; on a tie the later one in the file (the log is appended to).
  let newest: WasteEntry | null = null;
  for (const e of entries)
    if (e.date !== null && (newest === null || e.date >= (newest.date ?? "")))
      newest = e;
  return {
    logTotal: logTotalOf(lines),
    total: cents(total),
    count: entries.length,
    costed: entries.filter((e) => e.amount !== null).length,
    newest:
      newest === null
        ? null
        : {
            id: newest.id,
            date: newest.date,
            title: newest.title,
            amount: newest.amount,
          },
    entries,
  };
}

/** Newest first: dated ones by date (later in the file first on a tie), then the undated in file order. */
export function newestFirst(entries: WasteEntry[]): WasteEntry[] {
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const da = a.e.date ?? "";
      const db = b.e.date ?? "";
      if (da !== db) return da < db ? 1 : -1;
      return da === "" ? a.i - b.i : b.i - a.i;
    })
    .map((x) => x.e);
}

/** The failure log this machine reads: the setting, else the PC default on Windows, else none. */
export function failureLogPath(
  o: FleetHomeOptions & { platform?: Platform } = {},
): string | null {
  const set = readFleetSettings(getFleetHome(o))?.failure_log;
  if (typeof set === "string" && set.trim() !== "") return set.trim();
  const platform = o.platform ?? (process.platform as Platform);
  return platform === "win32" ? DEFAULT_FAILURE_LOG_PC : null;
}

export const WASTE_USAGE = [
  "Usage: fleetctl waste [--json] [--file <path>]",
  "       fleetctl waste show <id> [--json] [--file <path>]",
  "       fleetctl waste add --date <YYYY-MM-DD> --project <name> --minutes <HH:MM-HH:MM> --what <text> --cause <text> [--change <text>] [--file <path>]",
].join("\n");

export interface WasteCommandOptions extends FleetHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  now?: () => Date;
}

const ADD_FLAGS = ["date", "project", "minutes", "what", "cause"] as const;

function runWasteAdd(args: string[], o: WasteCommandOptions): number {
  const a = parseArgs(args, ["file", "change", ...ADD_FLAGS], []);
  const [date, project, minutes, what, cause] = ADD_FLAGS.map((n) =>
    flagString(a.flags, n),
  );
  if (
    a.error !== undefined ||
    a.positional.length > 0 ||
    date === undefined ||
    project === undefined ||
    minutes === undefined ||
    what === undefined ||
    cause === undefined
  ) {
    o.err(a.error ?? WASTE_USAGE);
    return 1;
  }
  const file = flagString(a.flags, "file") ?? failureLogPath(o);
  if (file === null || !existsSync(file)) {
    o.err(
      `fleetctl waste add: ${file === null ? NO_FAILURE_LOG : `failure log not found: ${file}`}`,
    );
    return 1;
  }
  let r: ReturnType<typeof addToLog>;
  try {
    r = addToLog(
      file,
      {
        date,
        project,
        minutes,
        what,
        cause,
        change: flagString(a.flags, "change"),
      },
      o.now?.() ?? new Date(),
    );
  } catch (e) {
    o.err(`fleetctl waste add: cannot write ${file}: ${(e as Error).message}`);
    return 1;
  }
  if ("error" in r) {
    o.err(`fleetctl waste add: ${r.error}`);
    return 1;
  }
  for (const w of r.warnings) o.err(`fleetctl waste add: warning: ${w}`);
  o.out(`added ${r.cost} · the log's total is now ${r.total}`);
  o.out(`file: ${file}`);
  return 0;
}

const usd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function runWasteCommand(
  args: string[],
  o: WasteCommandOptions,
): Promise<number> {
  if (args[0] === "add") return runWasteAdd(args.slice(1), o);
  const a = parseArgs(args, ["file"], ["json"]);
  const show = a.positional[0] === "show";
  if (
    a.error !== undefined ||
    (show ? a.positional.length !== 2 : a.positional.length > 0)
  ) {
    o.err(a.error ?? WASTE_USAGE);
    return 1;
  }
  const json = a.flags.has("json");
  const file = flagString(a.flags, "file") ?? failureLogPath(o);
  if (file === null) {
    if (show) {
      o.err(`fleetctl waste show: ${NO_FAILURE_LOG}`);
      return 1;
    }
    if (json)
      o.out(
        JSON.stringify({
          logTotal: null,
          total: 0,
          count: 0,
          costed: 0,
          newest: null,
          entries: [],
          file: null,
          note: NO_FAILURE_LOG,
        }),
      );
    else o.out(NO_FAILURE_LOG);
    return 0;
  }
  if (!existsSync(file)) {
    o.err(
      `fleetctl waste: failure log not found: ${file} (set another with the fleet setting failure_log)`,
    );
    return 1;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    o.err(`fleetctl waste: cannot read ${file}: ${(e as Error).message}`);
    return 1;
  }
  const r: WasteReport = { ...parseWaste(text), file };
  if (show) {
    const id = a.positional[1] as string;
    const e = r.entries.find((x) => x.id === id);
    if (!e) {
      o.err(`fleetctl waste show: no failure ${id} in ${file}`);
      return 1;
    }
    if (json) {
      o.out(JSON.stringify({ ...e, file }));
      return 0;
    }
    o.out(`${e.date ?? "undated"} · ${e.project || "no project"} · ${e.title}`);
    o.out(`part: ${e.part} (line ${e.line})`);
    o.out(
      `est. cost: ${e.amount === null ? "none" : usd(e.amount)}${e.basis ? ` (${e.basis})` : ""}`,
    );
    if (e.what_happened) o.out(`what happened: ${e.what_happened}`);
    if (e.cause) o.out(`cause: ${e.cause}`);
    if (e.cost) o.out(`cost: ${e.cost}`);
    return 0;
  }
  if (json) {
    o.out(JSON.stringify({ ...r, entries: newestFirst(r.entries) }));
    return 0;
  }
  const tally = `${r.count} failure${r.count === 1 ? "" : "s"} · ${r.costed} with an Est. cost`;
  o.out(
    r.logTotal === null
      ? `${usd(r.total)} wasted · ${tally}`
      : `${usd(r.logTotal)} wasted (the log's own total) · sum of the entries ${usd(r.total)} · ${tally}`,
  );
  if (r.newest)
    o.out(
      `newest: ${r.newest.date ?? "undated"} ${r.newest.amount === null ? "no Est. cost" : usd(r.newest.amount)} ${r.newest.title} (${r.newest.id})`,
    );
  o.out(`file: ${file}`);
  return 0;
}
