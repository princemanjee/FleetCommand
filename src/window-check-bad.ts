// `fleetctl window check --bad-days` (task P30.SS2.SH1.T4, ticket G4 of the FleetView fix plan): the same pages while
// things go wrong. What is judged and reported is here; dev/window-check-bad.ts plays the days in the real window.
// A page is held against itself on a good day: it must keep what it showed, say how old it is while the store is away,
// never turn into an empty page or a new "nothing", and be "Live" again after. Standard library only.
import type { Part } from "./window-check.ts";
import { isLoading } from "./window-check-proof.ts";

export type PlayId =
  | "normal"
  | "slow"
  | "silent"
  | "back"
  | "restart"
  | "restart-silent"
  | "load"
  | "busy";

/** Each day, in the order played, and how it is played in one line. */
export const PLAYS: { id: PlayId; name: string; how: string }[] = [
  {
    id: "normal",
    name: "A good day",
    how: "The store answers at once; this is what every other day is held against.",
  },
  {
    id: "slow",
    name: "Slow store",
    how: "The stand-in store holds every answer back for 4 seconds.",
  },
  {
    id: "silent",
    name: "Silent store",
    how: "The stand-in store drops its connections and answers nothing, new ones included.",
  },
  {
    id: "back",
    name: "Store back",
    how: "The stand-in store answers again; the same window must say Live with no reload.",
  },
  {
    id: "restart",
    name: "Restarted window",
    how: "The hidden window is closed and opened again while the store answers.",
  },
  {
    id: "restart-silent",
    name: "Restarted, store silent",
    how: "The hidden window is closed and opened again while the store answers nothing.",
  },
  {
    id: "load",
    name: "Machine under load",
    how: "Three stand-in agents print without a pause and two programs each keep half a core busy, ending by themselves.",
  },
  {
    id: "busy",
    name: "First Mate busy",
    how: "A stand-in First Mate works without a pause; a line is sent to it from the chat box.",
  },
];

export interface BadFinding {
  rule: string;
  /** The part of the window: "view", "chat", "status", or what else was asked about. */
  part: string;
  text: string;
}

/** The days on which the store answers nothing, so every value on screen is old. */
const AWAY_DAYS: PlayId[] = ["silent", "restart-silent"];
/** How much of what a part showed on a good day it must still show. */
const KEPT = 0.6;
/** The banner and the marks of age: about the store, not the page's content. */
const ABOUT_STORE = /live store|\bas of\b/i;
const AGE = /\bas of (?:\d{1,2}:\d{2}|\d{1,2} [A-Z][a-z]{2}|earlier)/;
/** A sentence that says there is nothing. A bare count ("Nothing blocked", a row's "no task") is not one. */
const NONE =
  /^(?:no \S.*\b(?:yet|here)\b|nothing (?:waits|here|yet|saved)|no (?:open )?(?:decisions|agents|plans|machines|services|projects|messages|bugs|secrets|pull requests)\b)|\bhosts no\b/i;

const wordsOf = (parts: Part[], role: string): string[] | undefined => {
  const mine = parts.filter((p) => p.part.split(" ")[0] === role);
  return mine.length ? mine.flatMap((p) => p.words) : undefined;
};
/** A word as it is compared: figures move on (a count, "3 min ago"), and the text is still the same. */
const like = (w: string) => w.trim().toLowerCase().replace(/\d+/g, "#");
const content = (words: string[]) =>
  words.filter((w) => w.trim() && !ABOUT_STORE.test(w) && !isLoading(w));

const greyBars = (parts: Part[]) =>
  parts.some(
    (p) => p.part.split(" ")[0] === "view" && p.marks?.includes("skeleton"),
  );

/** Whether the page has drawn: words on it and no grey bars in place of them. */
export const settled = (parts: Part[]): boolean =>
  !greyBars(parts) && content(wordsOf(parts, "view") ?? []).length > 0;

/** A chat that can be read and written in; folded to its strip of agents it has no box to write in. */
const chatOpen = (parts: Part[]) =>
  parts.some(
    (p) =>
      p.part.split(" ")[0] === "chat" &&
      p.controls?.some((c) => c.name.startsWith("field:")),
  );

/** A page or chat that says there is nothing where the same page, visited before, did not. */
export function newNothing(before: Part[], now: Part[]): BadFinding[] {
  return ["view", "chat"].flatMap((role) => {
    const old = new Set((wordsOf(before, role) ?? []).map(like));
    const none = wordsOf(now, role)?.find(
      (w) => NONE.test(w.trim()) && !old.has(like(w)),
    );
    return none
      ? [{ rule: "none", part: role, text: `the ${role} now says "${none}"` }]
      : [];
  });
}

/**
 * The draws Herdr stopped while a page was open (mods/fleet-view/views.js counts them). The red "could not be
 * re-rendered" bar is Herdr's own, so no word of the window says it. A cut of another page's view is that page's.
 */
export function cutDraws(
  before: Record<string, number>,
  after: Record<string, number>,
  view: string | undefined,
): BadFinding[] {
  return Object.keys(after)
    .filter((part) => (after[part] ?? 0) > (before[part] ?? 0))
    .filter(
      (part) =>
        !part.startsWith("view ") ||
        view === undefined ||
        part === `view ${view}`,
    )
    .map((part) => ({
      rule: "interrupted",
      part,
      text: `a draw of the ${part} was cut off while the page was open`,
    }));
}

/** What is wrong with the window on one day, held against the same page on a good day. */
export function judgeBad(day: PlayId, base: Part[], now: Part[]): BadFinding[] {
  const out: BadFinding[] = [];
  const say = (rule: string, part: string, text: string) =>
    out.push({ rule, part, text });
  const away = AWAY_DAYS.includes(day);
  const heading = wordsOf(now, "header") ?? [];
  if (greyBars(now))
    say("empty", "view", "the view shows grey bars in place of its content");
  for (const role of ["view", "chat"]) {
    const before = wordsOf(base, role);
    const after = wordsOf(now, role);
    // A part the page's layout does not have, or has folded away, is not judged.
    if (before === undefined || (role === "chat" && !chatOpen(base))) continue;
    if (role === "view" && greyBars(now)) continue;
    const words = after ?? [];
    const cut = words.find((w) => /\binterrupted\b/i.test(w));
    if (cut) say("interrupted", role, `the ${role} says "${cut}"`);
    const had = content(before);
    const has = content(words);
    if (had.length && !has.length)
      say("empty", role, `the ${role} shows nothing of what it showed`);
    else if (had.length) {
      const seen = new Set(has.map(like));
      const lost = had.filter((w) => !seen.has(like(w)));
      if (1 - lost.length / had.length < KEPT)
        say(
          "content lost",
          role,
          `the ${role} lost ${lost.length} of ${had.length} texts, such as ${lost
            .slice(0, 3)
            .map((w) => `"${w}"`)
            .join(", ")}`,
        );
    }
    const old = new Set(before.map(like));
    out.push(...newNothing(base, now).filter((f) => f.part === role));
    // Under a slow store a loading line beside the kept content is true.
    const loading = words.find((w) => isLoading(w) && !old.has(like(w)));
    if (loading && day !== "slow" && !ABOUT_STORE.test(loading))
      say("loading", role, `the ${role} still says "${loading}"`);
    if (
      away &&
      has.length &&
      !words.some((w) => AGE.test(w)) &&
      // The header over a page may carry the page's mark.
      !(role === "view" && heading.some((w) => AGE.test(w)))
    )
      say("no time", role, `the ${role} does not say how old its content is`);
  }
  const status = (wordsOf(now, "status") ?? []).join(" ");
  if (away) {
    if (/\bLive ·/.test(status))
      say("still live", "status", "the status bar still says Live");
  } else if (day === "back" || day === "restart") {
    const all = now.flatMap((p) => p.words);
    const banner = all.find((w) => /live store (?:is )?not answering/i.test(w));
    if (banner || !/\bLive ·/.test(status))
      say(
        "not live",
        "status",
        banner
          ? `the window still says "${banner}"`
          : "the status bar does not say Live",
      );
  }
  return out;
}

/**
 * The painted screen of an idle Claude Code agent: its input between two rules, holding nothing, or only the grey (dim)
 * line the harness suggests. As herdr-core paints one (test/inbox-suggested-line.test.ts holds a real one).
 */
export function idleScreen(suggested: string): string {
  const rule = `\x1b[38;2;136;136;136m${"─".repeat(60)}\x1b[0m`;
  return [
    "Done. Ready for the next order.",
    "",
    rule,
    `❯\u00a0${suggested ? `\x1b[2m${suggested}\x1b[0m` : ""}`,
    rule,
    "  ⏵⏵ auto mode on",
  ].join("\r\n");
}

export interface BadCell {
  findings: BadFinding[];
  picture?: string;
}
export interface BadRow {
  title: string;
  cells: Partial<Record<PlayId, BadCell>>;
}

export const badVerdict = (row: BadRow): "red" | "green" =>
  Object.values(row.cells).some((c) => c.findings.length) ? "red" : "green";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderBadReport(r: {
  rows: BadRow[];
  commit: string;
  notes: string[];
}): string {
  const days = PLAYS.filter((p) => r.rows.some((row) => row.cells[p.id]));
  const cell = (c: BadCell | undefined) => {
    if (!c) return "<td></td>";
    const word = c.findings.length ? "RED" : "green";
    const shown = c.picture ? `<a href="${esc(c.picture)}">${word}</a>` : word;
    return `<td class="${c.findings.length ? "red" : "green"}">${shown}${c.findings.map((f) => `<div>${esc(f.text)}</div>`).join("")}</td>`;
  };
  return `<!doctype html><meta charset="utf-8"><title>Window check: the bad days</title>
<style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:4px 8px;vertical-align:top;text-align:left}.red{background:#fde2e2}.green{background:#e3f5e1}td div{font-size:12px;max-width:260px}</style>
<h1>Window check: the bad days</h1>
<p>Commit ${esc(r.commit)}. ${r.rows.filter((x) => badVerdict(x) === "red").length} of ${r.rows.length} rows are red. A cell's word opens its picture.</p>
<ul>${days.map((p) => `<li><b>${esc(p.name)}</b>: ${esc(p.how)}</li>`).join("")}</ul>
<table><tr><th>Row</th>${days.map((p) => `<th>${esc(p.name)}</th>`).join("")}</tr>
${r.rows.map((row) => `<tr><th class="${badVerdict(row)}">${esc(row.title)}</th>${days.map((p) => cell(row.cells[p.id])).join("")}</tr>`).join("\n")}
</table>
<h2>Notes</h2><pre>${esc(r.notes.join("\n"))}</pre>
`;
}
