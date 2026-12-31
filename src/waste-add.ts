// `fleetctl waste add` (task P32.SS1.SH2.T9): appends one failure to the log and works out its sums.
// The minutes are a clock span, so the same minutes are never counted twice. The cost is the span at
// the owner's rate, written on the entry, in the header's total and in a "Running total" line under it.
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { logTotalOf, parseWaste, type WasteEntry } from "./waste.ts";

/** The rate the failure log counts time at. */
export const OWNER_RATE_PER_HOUR = 150;

const MARK = /^<!--\s*APPEND NEW ENTRIES ABOVE THIS LINE/;
const RUNNING = /^\*\*Running total:\*\*.*=\s*\$\s*([\d,]+(?:\.\d+)?)/;
// "13:10 to 13:20", "19:20-20:00", "01:40 to about 02:20".
const SPAN = /(\d{1,2}):(\d{2})\s*(?:to|-|–)\s*(?:about\s+)?(\d{1,2}):(\d{2})/g;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAY = 24 * 60;

export interface NewFailure {
  date: string;
  project: string;
  /** "HH:MM-HH:MM"; an end before the start is on the next day. */
  minutes: string;
  what: string;
  cause: string;
  change?: string;
}

/** Start and end, in minutes since 1970, of each clock span in the text, on the given day. */
function spans(date: string, text: string): [number, number][] {
  const day = Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 60_000;
  return [...text.matchAll(SPAN)].flatMap((m) => {
    const [h1, m1, h2, m2] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return [];
    const from = h1 * 60 + m1;
    let to = h2 * 60 + m2;
    if (to < from) to += DAY;
    return [[day + from, day + to] as [number, number]];
  });
}

/** The minutes an entry counts: the spans in its heading and on its "Minutes counted" and "Est. cost" lines. */
function counted(e: WasteEntry, heading: string): [number, number][] {
  if (e.date === null) return [];
  const body = e.body.split("\n").flatMap((line) => {
    const own = /^\s*-\s*Minutes counted:\s*(\d{4}-\d{2}-\d{2}),(.*)$/.exec(
      line,
    );
    if (own) return spans(own[1] as string, own[2] as string);
    return /Est\.\s*cost/i.test(line) ? spans(e.date as string, line) : [];
  });
  return [...spans(e.date, heading), ...body];
}

const money = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const toCents = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
const two = (n: number) => String(n).padStart(2, "0");

/** The log's new text with the failure added, or why it is refused. */
export function addFailure(
  text: string,
  f: NewFailure,
  now: Date,
): { text: string; cost: string; total: string } | { error: string } {
  const what = f.what.replace(/\s+/g, " ").trim();
  const project = f.project.trim();
  const cause = f.cause.replace(/\s+/g, " ").trim();
  const change = f.change?.replace(/\s+/g, " ").trim();
  if (what === "" || project === "" || cause === "")
    return {
      error: "the project, what happened and the cause must not be empty",
    };
  if (/[,:\n]/.test(project))
    return { error: `the project name takes no comma or colon: ${project}` };
  const at = Date.parse(`${f.date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(f.date) ||
    Number.isNaN(at) ||
    !new Date(at).toISOString().startsWith(f.date)
  )
    return { error: `the date must be a real day as YYYY-MM-DD: ${f.date}` };
  const given = f.minutes.trim();
  const span = spans(f.date, given)[0];
  if (
    !new RegExp(`^(?:${SPAN.source})$`).test(given) ||
    span === undefined ||
    span[0] === span[1]
  )
    return {
      error: `the minutes must be the clock times they ran, as HH:MM-HH:MM: ${f.minutes}`,
    };

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  for (const e of parseWaste(text).entries)
    if (
      counted(e, lines[e.line - 1] ?? "").some(
        ([a, b]) => span[0] < b && a < span[1],
      )
    )
      return {
        error: `those minutes are already counted by "${e.project}: ${e.title}" (${e.date}, line ${e.line})`,
      };

  const mark = lines.findIndex((l) => MARK.test(l));
  if (mark === -1)
    return { error: "the log has no APPEND NEW ENTRIES ABOVE THIS LINE mark" };
  const total = logTotalOf(lines);
  const head = lines.findIndex((l) => logTotalOf([l]) !== null);
  if (total === null)
    return { error: 'the log has no "Estimated dollars wasted" line' };

  const minutes = span[1] - span[0];
  const cost = Math.round((minutes * OWNER_RATE_PER_HOUR * 100) / 60);
  const newTotal = Math.round(total * 100) + cost;
  let running = Math.round(total * 100);
  for (const l of lines.slice(0, mark)) {
    const m = RUNNING.exec(l);
    if (m) running = toCents(m[1] as string);
  }

  const title = (what.split(/(?<=[.!?])\s/)[0] ?? what)
    .replace(/[.!?]+$/, "")
    .slice(0, 100);
  const today = `${now.getDate()} ${MONTHS[now.getMonth()]}`;
  const clock = (n: number) =>
    `${two(Math.floor((n % DAY) / 60))}:${two(n % 60)}`;
  // Function replacements: a "$" in the failure's words is not a pattern.
  lines[head] = (lines[head] as string)
    .replace(/\$\s*[\d,]+(?:\.\d+)?/, () => money(newTotal))
    .replace(
      /(\$[\d,.]+\**\s*\()/,
      (open) => `${open}${today}: +${money(cost)} ${title}; `,
    );
  const entry = [
    `### ${f.date}, ${project}: ${title}`,
    "",
    `- What happened: ${what}`,
    `- Real cause: ${cause}`,
    ...(change ? [`- What changes: ${change}`] : []),
    `- Minutes counted: ${f.date}, ${clock(span[0])} to ${clock(span[1])}.`,
    `- Est. cost: ${money(cost)}, ${minutes} minute${minutes === 1 ? "" : "s"} at $${OWNER_RATE_PER_HOUR} an hour.`,
    "",
    `**Running total:** ${money(running)} + ${money(cost)} = ${money(running + cost)} (${today}, ${two(now.getHours())}:${two(now.getMinutes())}).`,
    "",
  ];
  if (lines[mark - 1]?.trim() !== "") entry.unshift("");
  lines.splice(mark, 0, ...entry);
  return {
    text: lines.join(eol),
    cost: money(cost),
    total: money(newTotal),
  };
}

/** Adds the failure to the file, replacing it in one step so a stopped run leaves it whole. */
export function addToLog(
  file: string,
  f: NewFailure,
  now: Date,
): { cost: string; total: string } | { error: string } {
  const real = realpathSync(file);
  const r = addFailure(readFileSync(real, "utf8"), f, now);
  if ("error" in r) return r;
  const temp = `${real}.${process.pid}.tmp`;
  writeFileSync(temp, r.text);
  renameSync(temp, real);
  return { cost: r.cost, total: r.total };
}
