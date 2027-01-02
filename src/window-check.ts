// `fleetctl window check` (task P30.SS2.SH1.T1, ticket G1 of the FleetView fix plan): what the check holds against each
// page of the real window, and its report. No window is opened here; dev/window-check.ts opens it, on a throwaway
// fleet, and hands this file what it recorded: at 1, 3 and 10 seconds after a page was opened, a picture and the words
// of every part of the window (mods/fleet-view/words.js).
//
// A page fails on:
//   interrupted  a part's draw was cut off by the runtime (the red "could not be re-rendered ... interrupted" bar)
//   updating     "Updating…" anywhere in the window
//   live store   "The live store is not answering" or "cannot be reached" anywhere in the window
//   loading      a page with nothing but a loading line after 3 seconds, or any loading line after 10
//   none         a page that says there is nothing when the throwaway fleet has some
//   count        a count that differs from fleetctl's, here or in the header, status bar and bottom line
//   missing      a part of the window that is not there (header, side list, page, chat, status bar, bottom line)
//   no value     a value shown as a dash at the limit
//   failed       a part that says at the limit that something could not be read, or shows a command that failed
//   private      words that held this computer's name or a person's name or folder: the picture is withheld
// After the review the rule is turned round: a row is green only when everything on it was proven. What is wrong is red;
// what could not be proven is NOT PROVEN (src/window-check-proof.ts holds those proofs).
// Standard library only.
import { join } from "node:path";
import type { ButtonsRow, Control } from "./window-check-buttons.ts";
import { pageLine, sentenceOf } from "./window-check-list.ts";
import {
  FEW_UNSEEN,
  isCutOff,
  isLoading,
  type Known,
  proveNumbers,
  provePicture,
  type Read,
  type Reading,
  rawError,
  sayCovered,
  sayCut,
  sayDotted,
  sayUnseen,
  secondLook,
  staleBesideLive,
  type Truth,
  textsInPicture,
  withoutFigures,
} from "./window-check-proof.ts";
import { type PagePart, proveWhole } from "./window-check-whole.ts";

/** The words one part of the window drew: `part` is the mod's own name for it ("header", "view bugs", "status"). */
export interface Part {
  part: string;
  words: string[];
  /** A draw of this part began and never ended. */
  drawing: boolean;
  /** What the part drew that is not words: "skeleton" for the grey bars shown while it reads. */
  marks?: string[];
  /** Every button, menu, field and key it drew, by name (mods/fleet-view/press.js). */
  controls?: Control[];
}

/** What was recorded `second` seconds after the page was opened. */
export interface Capture {
  second: number;
  /** When the picture was really taken, in seconds after the page was opened: later than `second` on a busy machine. */
  at?: number;
  /** The picture's file name, beside the report. */
  picture: string;
  parts: Part[];
  /** Parts whose count of cut-off draws rose since the page was opened. */
  cut: string[];
  /**
   * Why this capture has no picture: its words held something of this computer (its name, the person's name or home
   * folder). The picture is deleted and the words are blanked, for the report may be shown to anyone.
   */
  withheld?: string;
  /** Parts the page's layout hides (the chat column, on the Dashboard and other full-width pages). */
  hidden?: string[];
  /** When the words were taken, in milliseconds: times on the page are held against it. */
  clock?: number;
  /** True values read at the moment of this picture, where they change during a run (the store's count of values). */
  truth?: Truth;
  /** What the text reader found in the picture. Left out where there is no reader: the picture then proves nothing. */
  read?: Read;
  /**
   * The same picture read at other sizes, where `read` shows a cut or covered text (needsSecondLook) or missed one or
   * two texts (missedFew).
   */
  again?: Read[];
  /** The further pictures of a page longer than the window, scrolled down (src/window-check-whole.ts). */
  rest?: PagePart[];
  /** What Herdr has open over the window: a dialog of the mod's, its own menus, notices. */
  overlays?: string[];
  /** The page was still all grey bars at this second, and was waited for: `at` says when this picture was taken. */
  late?: boolean;
  /** A value that was still "…" at the limit and came while it was waited for: its label and the dots. */
  lateValue?: string;
  /** The side list had stopped at this width, short of its own; it was folded and unfolded before this picture. */
  narrow?: number;
  /** Set by asShown: the parts are those the screen showed (at full width the chat is the page). */
  shown?: boolean;
}

export type { Known, Read, Reading, Truth } from "./window-check-proof.ts";

export interface Expect {
  what: string;
  /** The part to look in, by the start of its name. Default: the page ("view"). */
  in?: string;
  /** A tile's label: the number is then looked for in the word drawn right after it. */
  under?: string;
  /** Group 1 is the number shown. */
  find: RegExp;
  /** Which true value it must equal. */
  truth: string;
}

export interface NoneRule {
  /** Words that say "nothing here". */
  text: RegExp;
  /** The part to look in, by the start of its name. Default: the page ("view"). */
  in?: string;
  /** The true value that must be 0 for those words to be right. */
  truth: string;
}

export interface PageSpec {
  id: string;
  title: string;
  /** The window command that opens it (`herdr-app do <go>`). */
  go: string;
  /** Commands run before `go`, with two seconds for the window to settle: the page the window must be on first. */
  first?: string[];
  /** A word the page draws for "not read yet": it is waited out, up to LIMITS.read seconds, before the page's clock starts. */
  waits?: string;
  /**
   * A command run after the window has drawn the page, for what only a drawn page takes (a tab of it): the page is then
   * waited for until a text of its view begins with `shows`, up to READ_LIMIT seconds, and its clock starts there.
   */
  drawn?: { run: string; shows: string };
  /** Commands that put the window back as it was, run after the page was recorded. */
  after?: string[];
  /** The page is one whose layout shows the chat column (a project's pages, an agent's). */
  chat?: boolean;
  /** The chat covers the page and its header (the team chat at full width): the chat is what this row judges. */
  full?: boolean;
  expect?: Expect[];
  none?: NoneRule[];
  /** Its place in the app's own list of pages: "view:<command>", "project:<tab>", "vm:<tab>". */
  app?: string;
  /** The window's own name for the page that must have opened: the page part is "view <view>". */
  view?: string;
  /** The words the header must show for this page, in the words and in the picture. Default: none is checked. */
  head?: string;
  /** Texts of the made-up fleet that must be on the page. */
  must?: string[];
  /** Pairs of texts of the view: the first is drawn before the second (what is open stands above what is done). */
  above?: [string, string][];
  /** Another look of the window than the LCARS one: the plain look, or the plain look in the dark mode. */
  look?: { id: string; name: string };
  /** Texts this page hands over and does not draw (the choices of a list that is closed): not looked for in the picture. */
  hidden?: string[];
  /** Numbers in a line of text, with the true value's name. */
  readings?: Reading[];
  /**
   * Rows of the page: words that follow each other, with `{name}` where a true value of the made-up fleet stands.
   * Each value is compared; a row that is not on the page as written is not proven.
   */
  lines?: string[][];
  /** The true value's name for the figure drawn after a label. */
  under?: Record<string, string>;
  /** Texts of the product on this page that hold a digit. */
  fixed?: RegExp[];
}

export type Rule =
  | "wrong page"
  | "raw error"
  | "cut off"
  | "old value"
  | "picture"
  | "number"
  | "content"
  | "interrupted"
  | "updating"
  | "live store"
  | "loading"
  | "none"
  | "count"
  | "missing"
  | "no value"
  | "failed"
  | "unstable"
  | "button"
  | "private";

/** A line in which the window says that the live store gives it no answer (mods/fleet-view/livestore-read.js). */
export function saysNoStore(word: string): boolean {
  return /\blive store (is not answering|not answering|cannot be reached|stopped answering)/i.test(
    word,
  );
}

/** A line in which the window itself says that a read or a command failed. */
export function saysFailed(word: string): boolean {
  return /\b(could not be (read|loaded|reached)|cannot be (read|loaded|reached)|exited [1-9]\d*)\b/i.test(
    word,
  );
}

export interface Finding {
  rule: Rule;
  second: number;
  part: string;
  /** What is wrong, in words that are the same in every run: a known-faults line names them exactly. */
  text: string;
  /** What belongs to it and differs from one run to the next: a list of names, a count, what the reader read. */
  detail?: string;
  /** "unproven": nothing wrong was seen, but it could not be proven right. Left out: wrong (red). */
  level?: "unproven";
  /** The Task that will fix it, when the known-faults file lists this fault: it stays red and does not fail the run. */
  known?: string;
  /** For a fault of the frame: the pages it was seen on. Not part of the text, which a known-faults line names exactly. */
  on?: string;
}

export type Verdict = "red" | "not proven" | "green";
/** A row is green only when nothing is wrong and nothing is left unproven. */
export const verdictOf = (findings: Finding[]): Verdict =>
  findings.some((f) => f.level !== "unproven")
    ? "red"
    : findings.length > 0
      ? "not proven"
      : "green";

/** Seconds: content must show by the first, the whole window must be complete by the second. */
export const LIMITS = { content: 3, complete: 10 };
/** Whether a text of the page's view begins with `start` (PageSpec.drawn). */
export const showing = (
  parts: { part: string; words: string[] }[],
  start: string,
): boolean =>
  parts.some(
    (p) =>
      p.part.startsWith("view") && p.words.some((w) => w.startsWith(start)),
  );
/**
 * The app's home for a made-up home folder: where a real install has it. Anywhere else the app refused the mod its own
 * folder's files, so the session logs counted as not read (task P30.SS2.SH1.T14).
 */
export const appHomeIn = (home: string): string =>
  join(home, ".config", "herdr-app");
/** A finding for each read the app refused, out of the texts of the window's error files. */
export const refusedReads = (texts: string[]): string[] => [
  ...new Set(
    texts.flatMap((t) =>
      t
        .split("\n")
        .filter((l) => /outside every granted read root/.test(l))
        .map((l) => `a read was refused in the window: ${l.trim()}`),
    ),
  ),
];
/** How long a page's own read is waited for (PageSpec.waits) before the page is judged as it is, in seconds. */
export const READ_LIMIT = 30;
/** Whether a page still draws its word for "not read yet" (task P30.SS2.SH1.T14). */
export const stillReading = (
  parts: { part: string; words: string[] }[],
  mark: string,
): boolean =>
  parts.some((p) => p.part.startsWith("view") && p.words.includes(mark));

/**
 * When each of the sample session logs' seven days was, the oldest first: an hour ago and the same time on the days before.
 * In the first hour of a day that was yesterday, so the pages rightly said 0 tokens today: then it is the day's first moment.
 */
export function sampleLogTimes(now: Date): Date[] {
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const last = new Date(Math.max(now.getTime() - 3_600_000, first.getTime()));
  return [6, 5, 4, 3, 2, 1, 0].map((day) => {
    const at = new Date(last);
    at.setDate(at.getDate() - day);
    return at;
  });
}
/** The side list's widths, folded and open (mods/fleet-view/toolbar.js LEFT). */
export const SIDE_LIST = { folded: 48, open: 268 };
/** Whether the side list stands between its two widths: a slide that did not reach its end. */
export const stoppedShort = (width: number | undefined): boolean =>
  width !== undefined &&
  // Two pixels short is enough: every text beside it stands elsewhere, and the reader reads some of them otherwise.
  width > SIDE_LIST.folded + 1 &&
  width < SIDE_LIST.open - 1;
/** The values of the page that still are "…": each label with the dots drawn after it, as a finding says them. */
export const waitingValues = (parts: Part[]): string | undefined => {
  const words = parts.find((p) => p.part.startsWith("view"))?.words ?? [];
  const out = words.flatMap((w, i) =>
    w.trim() === "…" ? [`"${(words[i - 1] ?? "").trim()} …"`] : [],
  );
  return out.length > 0 ? [...new Set(out)].join(", ") : undefined;
};
/** The seconds after opening a page at which the window is recorded. */
export const SECONDS = [1, 3, 10];

/** Every part of the window that must be there on every page, and what the report calls it. */
export const PART_NAMES: [string, string][] = [
  ["lcars-top", "top frame"],
  ["lights", "window buttons"],
  ["header", "header"],
  ["lcars-side", "frame side"],
  ["sidebar", "side list"],
  ["view", "page"],
  ["chat", "chat"],
  ["status", "status bar"],
  ["lcars-bottom", "bottom line"],
  ["lcars-tabs", "frame tabs"],
  ["toast", "notice"],
  ["form", "dialog"],
  ["palette", "command list"],
];
const REQUIRED = [
  "header",
  "sidebar",
  "view",
  "chat",
  "status",
  "lcars-bottom",
];

/**
 * A filter's count against the rows under it, on one page: a state word followed by a bare count ("Degraded", "0") is
 * a filter; the same word followed by anything else is a row in that state. The two must agree (the reviewer read
 * "Degraded" twice beside "Degraded 0"). Only the states named are held: tried on every word, the rule called a
 * heading or a legend a row ("Working 3" beside the heading "Working").
 */
export function tabsAgainstRows(
  words: string[],
  states: string[] = ["Degraded"],
): string[] {
  const out: string[] = [];
  const tabs = new Map<string, number>();
  const rows = new Map<string, number>();
  words.forEach((w, i) => {
    const t = w.trim();
    if (!states.includes(t)) return;
    const next = (words[i + 1] ?? "").trim();
    if (/^\d+$/.test(next)) {
      if (!tabs.has(t)) tabs.set(t, Number(next));
    } else rows.set(t, (rows.get(t) ?? 0) + 1);
  });
  for (const [t, n] of tabs) {
    const r = rows.get(t) ?? 0;
    if (r > 0 && r !== n)
      out.push(
        `"${t} ${n}" beside ${r} row${r === 1 ? "" : "s"} that say${r === 1 ? "s" : ""} "${t}"`,
      );
  }
  return out;
}

/**
 * A line of totals held against the rows listed under it, up to the next line of totals: "4 commanders" above three
 * rows that begin with "Commander" contradict each other (the reviewer read 7 commanders above 4 listed, on green).
 */
export function totalsAgainstRows(words: string[]): string[] {
  const KINDS: [RegExp, RegExp, string][] = [
    [/(\d+) commanders?\b/, /^Commander\b/, "Commander"],
    [/(\d+) captains?\b/, /^Captain\b/, "Captain"],
    [/(\d+) fighters?\b/, /^Fighter\b/, "Fighter"],
  ];
  const isTotals = (w: string) =>
    w.includes(" · ") && /\d+ commanders?\b/.test(w);
  const out: string[] = [];
  words.forEach((w, i) => {
    if (!isTotals(w)) return;
    const end = words.findIndex((x, j) => j > i && isTotals(x));
    const under = words.slice(i + 1, end < 0 ? undefined : end);
    for (const [total, row, name] of KINDS) {
      const said = Number(total.exec(w)?.[1] ?? Number.NaN);
      const rows = under.filter((x) => row.test(x.trim())).length;
      if (!Number.isNaN(said) && said !== rows)
        out.push(
          `"${total.exec(w)?.[0]}" above ${rows} row${rows === 1 ? "" : "s"} that begin${rows === 1 ? "s" : ""} with "${name}"`,
        );
    }
  });
  return out;
}

/** One name for two agents: a row of an agent ("Commander P1.SS1.SH1.T1") that a page lists more than once. */
export function namesTwice(words: string[]): string[] {
  const seen = new Map<string, number>();
  for (const w of words) {
    const t = w.trim();
    if (/^(Commander|Captain|Fighter) \S+$/.test(t))
      seen.set(t, (seen.get(t) ?? 0) + 1);
  }
  // A row whose name is its Task's id ("P1.SS1.SH1.T1", "P1.SS1.SH1.T1"): an agent shown with no name of its own.
  words.forEach((w, i) => {
    const t = w.trim();
    if (TASK_ID.test(t) && (words[i + 1] ?? "").trim() === t)
      seen.set(t, (seen.get(t) ?? 0) + 1);
  });
  return [...seen]
    .filter(([, n]) => n > 1)
    .map(([t, n]) => `"${t}" ${n} times: one name for ${n} agents`);
}

const TASK_ID = /^P\d+\.SS\d+\.SH\d+\.T\d+$/;
/**
 * One Task in two states on one page: the row of its agent says "waiting on you" and its own row says "working"
 * (the reviewer read this on a green page). The state is the first of these words within six after the Task's id.
 */
export function twoStates(words: string[]): string[] {
  const STATES = ["working", "waiting on you"];
  const of = new Map<string, Set<string>>();
  words.forEach((w, i) => {
    const id = w.trim();
    if (!TASK_ID.test(id)) return;
    for (const next of words.slice(i + 1, i + 7)) {
      // A blocked Task about outside work says why behind it: "waiting on you: the printer waits for your go".
      const s = next.trim().replace(/^waiting on you: .*$/s, "waiting on you");
      if (TASK_ID.test(s) && s !== id) break;
      if (!STATES.includes(s)) continue;
      of.set(id, (of.get(id) ?? new Set()).add(s));
      break;
    }
  });
  return [...of]
    .filter(([, s]) => s.size > 1)
    .map(([id]) => `${id} as "working" and as "waiting on you"`);
}

/** The report's name for a part: "view bugs" is "page (bugs)". */
export function partName(part: string): string {
  const [role = "", ...rest] = part.split(" ");
  const name = PART_NAMES.find(([r]) => r === role)?.[1] ?? role;
  return rest.length ? `${name} (${rest.join(" ")})` : name;
}

/** One fact the window's frame shows in one or more places: the places must agree, and equal fleetctl's value. */
export interface Fact {
  what: string;
  /** The true value's name; when it is not known the places are only compared with each other. */
  truth: string;
  places: { in: string; find: RegExp }[];
}

/** The counts on every page's frame. */
export const FACTS: Fact[] = [
  {
    what: "working agents",
    truth: "working",
    places: [
      { in: "lcars-bottom", find: /^(\d+) WORKING$/ },
      { in: "status", find: /^(\d+) working(?= · \d+ waiting for orders)/ },
    ],
  },
  // The rest of the one line of the status bar (task P32.SS1.SH2.T51).
  {
    what: "agents waiting for orders",
    truth: "idle",
    places: [{ in: "status", find: /· (\d+) waiting for orders\b/ }],
  },
  {
    what: "finished agents",
    truth: "agentsDone",
    places: [{ in: "status", find: /· (\d+) finished\b/ }],
  },
  {
    what: "agents asleep",
    truth: "stoodDown",
    places: [{ in: "status", find: /· (\d+) asleep\b/ }],
  },
  {
    what: "machines",
    truth: "machines",
    places: [
      { in: "lcars-bottom", find: /^(\d+) MACHINES$/ },
      { in: "status", find: /^\d+\/(\d+) online$/ },
    ],
  },
  {
    what: "items that need you",
    truth: "needYou",
    places: [{ in: "lcars-bottom", find: /^(\d+) NEED YOU$/ }],
  },
];

export { isLoading };

/** Numbers every page's frame shows, each with the true value's name (rule 7: the same fact in every place). */
export const READINGS: Reading[] = [
  {
    what: "agents that ask a question, in the status bar",
    in: "status",
    find: /· (\d+) asks a question\b/,
    truth: ["blocked"],
  },
  {
    what: "the Herdr window's spaces, in the frame's side",
    in: "lcars-side",
    find: /^SPACES (\d+)$/,
    truth: ["herdrSpaces"],
  },
  {
    what: "the Herdr window's terminals, in the frame's side",
    in: "lcars-side",
    find: /^CREW (\d+)$/,
    truth: ["herdrCrew"],
  },
  {
    what: "working agents, in the frame's side",
    in: "lcars-side",
    find: /^CREW (\d+) WORKING$/,
    truth: ["working"],
  },
  {
    what: "agents that do not work, in the frame's side",
    in: "lcars-side",
    find: /^NOT WORKING (\d+)$/,
    truth: ["notWorking"],
  },
  {
    what: "agents asleep, in the frame's side",
    in: "lcars-side",
    find: /^[+−] ASLEEP (\d+)$/,
    truth: ["stoodDown"],
  },
  {
    what: "working agents, over the list of agents",
    in: "sidebar",
    find: /^(\d+) working$/,
    truth: ["working"],
  },
  {
    what: "working agents of the open project",
    in: "status",
    find: /^(\d+) working in \S+$/,
    truth: ["workingShop"],
  },
  {
    what: "agents that say they are done",
    in: "lcars-bottom",
    find: /^(\d+) FINISHED$/,
    truth: ["agentsDone"],
  },
  {
    what: "values in the live store",
    in: "status",
    find: /\b(\d+) values\b/,
    truth: ["storeValues"],
  },
  {
    what: "agents waiting for orders",
    in: "status",
    find: /^(\d+) waiting for orders$/,
    truth: ["idle"],
  },
  {
    what: "working agents of the open project",
    in: "status",
    find: /^(\d+) working$/,
    truth: ["workingShop"],
  },
  {
    what: "finished agents",
    in: "lcars-bottom",
    find: /^(\d+) DONE$/,
    truth: ["ended"],
  },
  {
    what: "machines online",
    in: "status",
    find: /^(\d+)\/\d+ online$/,
    truth: ["online"],
  },
  {
    what: "spend, in the bottom line",
    in: "lcars-bottom",
    find: /^~?\$([\d.,]+) TODAY · ~?\$([\d.,]+) THIS WEEK · ~?\$([\d.,]+) THIS MONTH · ~\$([\d.,]+) SINCE (?:\d{1,2} )?[A-Z]{3} \d{4}$/,
    truth: ["spendTileToday", "spendTileWeek", "spendTileMonth", "spendAll"],
  },
  // The narrow strip beside the chat breaks a Task's number into lines: "P1", "1.1", "T3". The middle one is no count.
  {
    what: "a Task's number in lines, on the chat's strip",
    in: "chat",
    find: /^[1-9]\.[1-9]$/,
    truth: [],
  },
  // ---- the same facts on the pages: wherever one is shown it is held against the made-up fleet
  {
    what: "spend today, under its tile",
    find: /^~\$([\d.,]+) from session logs, outside StarFleet Command\b/,
    truth: ["spendToday"],
  },
  // The same line goes on with what was routed: "· $2.00 in 6 requests through StarFleet Command". These two stand
  // before the readings of its beginning, which would otherwise take the words they look back at.
  {
    what: "spend this week, routed, under its tile",
    find: /(?<=last 7 days, outside StarFleet Command · )\$([\d.,]+) in (\d+) requests? through StarFleet Command\b/,
    truth: ["routerWeek", "routerWeekRequests"],
  },
  {
    what: "spend this month, routed, under its tile",
    find: /(?<=this month, outside StarFleet Command · )\$([\d.,]+) in (\d+) requests? through StarFleet Command\b/,
    truth: ["routerMonth", "routerMonthRequests"],
  },
  {
    what: "spend this week, under its tile",
    find: /^~\$([\d.,]+) from session logs, last 7 days\b/,
    truth: ["spendWeek"],
  },
  {
    what: "spend this month, under its tile",
    find: /^~\$([\d.,]+) from session logs, this month\b/,
    truth: ["spendMonth"],
  },
  {
    what: "spend since the first day, under its heading",
    find: /^~\$([\d.,]+) · estimate at API list price/,
    truth: ["spendAll"],
  },
  {
    what: "working agents of the open project, in the header",
    in: "header",
    find: /^(\d+) working$/,
    truth: ["workingShop"],
  },
  {
    what: "projects, those waiting on you and those with a Commander working, in the header",
    in: "header",
    find: /^(\d+) projects?: (\d+) waiting on you · (\d+) with a Commander working$/,
    truth: ["projects", "projectsWaiting", "projectsWorking"],
  },
  {
    what: "agents working and waiting for orders, in the Map's header",
    in: "header",
    find: /^(\d+) working · (\d+) waiting$/,
    truth: ["working", "idle"],
  },
  {
    what: "finished Tasks, on the Tasks page",
    in: "view tasks-page",
    find: /^(\d+) finished · show$/,
    truth: ["tasksDone"],
  },
  {
    what: "services",
    in: "view services",
    find: /^(\d+) services? ·/,
    truth: ["services"],
  },
  {
    what: "lines of the Ship's Log",
    in: "view shipslog",
    find: /^(\d+) lines?, newest first$/,
    truth: ["logLines"],
  },
  {
    what: "projects, in the Ship's Log's filter",
    in: "view shipslog",
    find: /^All spacedocks \((\d+)\)$/,
    truth: ["projects"],
  },
  {
    what: "decisions waiting and decided on this fleet",
    in: "view decisions",
    find: /^fleet This fleet · (\d+) waiting · (\d+) decided$/,
    truth: ["decisionsHere", "decided"],
  },
  {
    what: "decisions waiting and decided on the second machine",
    in: "view decisions",
    find: /^fleet sample-pc · (\d+) waiting · (\d+) decided$/,
    truth: ["decisionsAway", "decided"],
  },
  {
    what: "decisions of the open project, on its Overview",
    in: "view project/overview",
    find: /^(\d+) decisions?$/,
    truth: ["decisionsShop"],
  },
  {
    what: "live agents of the open project",
    in: "view project/overview",
    find: /^(\d+) live$/,
    truth: ["agentsShop"],
  },
  {
    what: "machines in the spawn order",
    in: "view vm/settings",
    find: /spawn order of (\d+)$/,
    truth: ["spawnOrder"],
  },
  {
    what: "this computer's cores",
    in: "view vm/overview",
    find: /^(\d+) cores$/,
    truth: ["cores"],
  },
  {
    what: "decisions of a project, on the Projects page",
    in: "view projects-page",
    find: /^waiting on you \((\d+) items?\)$/,
    truth: ["decisions"],
  },
  {
    what: "working agents, in the Map's header",
    in: "header",
    find: /^(\d+) working · (\d+) waiting for orders$/,
    truth: ["working", "idle"],
  },
  {
    what: "machines and those online",
    find: /^(\d+) machines? · (\d+) online\b/,
    truth: ["machines", "online"],
  },
  {
    what: "decisions waiting, on the Mailbox",
    find: /^(\d+) decisions? waits? for your answer\b/,
    truth: ["decisions"],
  },
  {
    what: "open and reported bugs, in the header",
    in: "header",
    find: /^(\d+) open · (\d+) reported$/,
    truth: ["bugsOpen", "bugs"],
  },
  {
    what: "working agents under Agents working",
    in: "view dashboard",
    find: /^(\d+) working · \d+ waiting for orders\b/,
    truth: ["working"],
  },
  {
    what: "decisions under Needs you",
    in: "view dashboard",
    find: /^(\d+) decisions? · /,
    truth: ["decisions"],
  },
  {
    what: "requests through the router today",
    find: /\b(\d+) requests through StarFleet Command\b/,
    truth: ["routerRequests"],
  },
  {
    what: "requests through the router today, under the tile",
    find: /^(\d+) requests? · through StarFleet Command$/,
    truth: ["routerRequests"],
  },
  {
    what: "requests through the router today, with their tokens",
    find: /^(\d+) requests? · (?=[\d.,]+[KMB]? in · )/,
    truth: ["routerRequests"],
  },
  {
    what: "requests through the router in the last 7 days",
    find: /^(?:\d{1,2}(?: [A-Z][a-z]{2})?–)?\d{1,2} [A-Z][a-z]{2} UTC · (\d+) requests?$/,
    truth: ["routerWeekRequests"],
  },
];

/**
 * In the side list of projects the figure after a project is how many of its agents wait on the owner; in the list of
 * agents it is how many of them are working (mods/fleet-view/sidebar.js; task P32.SS1.SH2.T51).
 */
const UNDER_SPACEDOCKS: Record<string, string> = {
  "sidebar:sample-shop": "blockedShop",
  "sidebar:sample-docs": "blockedDocs",
  "sidebar:sample-site": "blockedSite",
};

/** The true value's name for a figure drawn after a label, on every page. */
export const UNDER: Record<string, string> = {
  // The two badges on the icons of the side strip: the mailbox, then the decisions.
  "sidebar:#1": "needYou",
  "sidebar:#2": "decisions",
  "sidebar:SPACEDOCKS": "projects",
  "sidebar:MACHINES": "machines",
  "sidebar:AGENTS": "agents",
  "Spent today": "spendTileToday",
  "Spend today": "spendTileToday",
  "Spent this week": "spendTileWeek",
  "Spent this month": "spendTileMonth",
  "Agents working": "working",
  "Needs you": "needYou",
  "Machines online": "online/machines",
  "view dashboard:Working": "working",
  "view decisions:All spacedocks": "decisions",
  "view decisions:Decisions": "decisions",
  "view bugs:All projects": "bugs",
  "view bugs:All": "bugs",
  "view bugs:Open": "bugsOpen",
  "view map:All": "agents",
  "view machines:All": "machines",
  "view machines:Online": "online",
  "view project/machines:Machines": "machines",
  "view mailbox:All open": "mailOpen",
  "view mailbox:Questions": "blocked",
  "view bugs:Fixing": "bugsFixing",
  "view bugs:Closed": "bugsClosed",
  "view decisions:sample-shop": "decisionsShop",
  "view decisions:sample-site": "decisionsSite",
  "view shipslog:All spacedocks": "logLines",
  "view vm/services:Hosted on sample-mac": "servicesHere",
  "view vm/overview:Projects": "projectsHere",
  // The side lists: projects of each fleet, agents of each project, the load of each machine.
  "sidebar:This fleet": "projectsHere",
  "sidebar:sample-pc": "projectsAway",
  "sidebar:sample-shop": "workingShop",
  "sidebar:sample-docs": "workingDocs",
  "sidebar:sample-site": "workingSite",
  "sidebar:Mac": "range:0..100",
  "sidebar:PC": "range:0..100",
  "sidebar:Asleep": "stoodDown",
  // How many are degraded has no true value here; a filter that says 0 over a row that says so is red (count).
  "view machines:Degraded": "degraded",
  "sidebar:sample": "range:0..100",
  "view project/overview:Agents": "agentsShop",
  "view project/overview:In progress": "tasksShopDoing",
  "view project/overview:Blocked": "tasksShopBlocked",
  "view project/overview:Completed": "tasksShopDone",
  "view project/tasks:Blocked": "tasksShopBlocked",
  "view project/plan:To Do": "tasksShopTodo",
  // A project's own count: its open decisions and its agents stopped at a question.
  "view project/overview:Needs you": "needYouShop",
  // Figures of this computer itself: held to a range.
  CPU: "range:0..100",
  RAM: "range:0..100",
  Disk: "range:0..100",
  Memory: "range:0..100",
  "Avg CPU": "range:0..100",
  "Avg RAM": "range:0..100",
};

/** Texts of the product itself that hold a digit, on every page; and what is a figure of this computer, held to a range. */
export const FIXED: RegExp[] = [
  /\bCtrl K\b/,
  /\bF6\b/,
  /^STARDATE \d{7}\.\d$/,
  /^(CPU|RAM|Disk) (100|\d{1,2})%$/,
  // Periods the product names in its labels.
  /\b(7d|7 days|30 days|24h)\b/,
  /\bflag above 10%/,
  // Choices and legends the product lists.
  /^(5|30) minutes$/,
  /^(1|4) hours?$/,
  /^1 day$/,
  /^< 20%$/,
  /^85%\+$/,
  /^Disks ≥ 85%$/,
  /^1\. sample-mac {3}2\. sample-pc$/,
  // Names of models and tools the product lists.
  /\bgpt-5\.5\b/,
  /\bgemini-3-pro\b/,
  /\bcontext7\b/,
];

/**
 * What the throwaway fleet cannot have, so the window is right to show no value for it. Each is said in the report.
 */
export const NOT_JUDGED: { find: RegExp; why: string }[] = [
  {
    find: /^(Claude|Codex) [–—-]$/,
    why: 'The status bar\'s "Claude –" and "Codex –": the throwaway fleet has no Claude or Codex login, so there is no limit to read. In the real window a dash here is a fault.',
  },
];

/** A value shown as a dash: "CPU –", "– WORKING". */
export function isDash(word: string): boolean {
  const w = word.trim();
  return /^[A-Za-z][\w &'.]* [–—-]$/.test(w) || /^[–—] \S/.test(w);
}

const partOf = (c: Capture, role: string): Part | undefined =>
  c.parts.find((p) => p.part === role || p.part.startsWith(`${role} `));

/** Everything wrong with one page, and everything not proven, in the order it was seen. */
export function judgePage(
  spec: PageSpec,
  captures: Capture[],
  truth: Truth,
  known?: Known,
): Finding[] {
  return provePage(spec, captures, truth, known).findings;
}

const num = (v: number | string | undefined): number | undefined =>
  v === undefined ? undefined : Number(v);

/**
 * The record as the screen showed it. At full width the chat covers the page and its header: what was last drawn of
 * them is not on the screen. The chat is then the page of the row ("view chat"), and stays a part of the frame too.
 */
export function asShown(spec: PageSpec, shots: Capture[]): Capture[] {
  if (!spec.full) return shots;
  return shots.map((c) =>
    c.shown
      ? c
      : {
          ...c,
          parts: c.parts
            .filter((p) => !p.part.startsWith("view") && p.part !== "header")
            .flatMap((p) =>
              p.part === "chat" ? [p, { ...p, part: "view chat" }] : [p],
            ),
          hidden: [...new Set([...(c.hidden ?? []), "header"])],
          shown: true,
        },
  );
}

/** The chat stands open beside the page: folded to its strip it has no title. */
const chatOpen = (c: Capture): boolean =>
  c.parts.some((p) => p.part === "chat" && p.words.includes("Chat"));

/**
 * The lines of the picture a part can stand in: the status bar and the bottom line are at the foot of the window, the
 * header and the logo at its head, the side list at its left and the chat at its right. A cut "sample-sh…" in the middle
 * of the page is not the status bar's. A line the reader drew over two parts counts for both.
 */
function bandOf(read: Read, part: string, c: Capture, full = false): Read {
  const chat = !full && chatOpen(c);
  // The status bar's row: the frame of the LCARS look has a line of its own under it.
  const foot = c.parts.some((p) => p.part === "lcars-bottom") ? 0.93 : 0.97;
  const { width, height } = read;
  const role = part.split(" ")[0] as string;
  type Line = { x: number; y: number; w: number };
  // The open chat has the last fifth of the window: neither the page nor the header reaches into it.
  const beside = (l: Line) => !chat || l.x < 0.79 * width;
  const IN: Record<string, (l: Line) => boolean> = {
    status: (l) => l.y > 0.9 * height,
    "lcars-bottom": (l) => l.y > 0.9 * height,
    header: (l) => l.y < 0.13 * height && beside(l),
    view: (l) => beside(l) && l.y < foot * height,
    lights: (l) => l.y < 0.13 * height,
    "lcars-top": (l) => l.y < 0.13 * height,
    sidebar: (l) => l.x < 0.27 * width && l.y < foot * height,
    chat: (l) => l.x + l.w > 0.78 * width && l.y < foot * height,
  };
  const inBand = IN[role];
  if (inBand === undefined) return read;
  return {
    ...read,
    lines: read.lines.filter(inBand),
    ...(read.whole === undefined ? {} : { whole: read.whole.filter(inBand) }),
    // What every reading found, wherever it stands: a text is not gone because one reading missed it.
    texts: read.texts ?? read.lines.map((l) => l.text),
    ...(role === "view" ? { foot: foot * height } : {}),
  };
}

/**
 * Whether a part whose draw was stopped is whole in the last picture: it has words, no draw of it is open, no red bar was
 * read, and for a page the one that stands there is not another (then the page asked for never came).
 */
function drawnAgain(captures: Capture[], part: string, bar: string[]): boolean {
  const last = captures.at(-1);
  if (last === undefined || last.read === undefined || bar.length > 0)
    return false;
  const now = part.startsWith("view")
    ? partOf(last, "view")
    : last.parts.find((p) => p.part === part);
  return now !== undefined && now.words.length > 0 && !now.drawing;
}

/**
 * One page held against the made-up fleet: what is wrong (red), what could not be proven, and what was proven. A rule is
 * reported once for each part.
 */
export function provePage(
  spec: PageSpec,
  shots: Capture[],
  truth: Truth,
  known?: Known,
): { findings: Finding[]; proven: string[]; once: string[] } {
  const captures = asShown(spec, shots);
  const once: string[] = [];
  const out: Finding[] = [];
  const proven: string[] = [];
  const seen = new Set<string>();
  const open = (
    rule: Rule,
    c: Capture,
    part: string,
    text: string,
    detail?: string,
  ) => {
    const key = `open|${rule}|${part}|${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      rule,
      second: c.second,
      part,
      text,
      ...(detail === undefined ? {} : { detail }),
      level: "unproven",
    });
  };
  // A rule is said once for each part; `more` keeps two findings of one rule apart (slow at 3 s, not whole at 10 s).
  const add = (
    rule: Rule,
    c: Capture,
    part: string,
    text: string,
    more = "",
    detail?: string,
  ) => {
    const key = `${rule}|${part}|${rule === "count" ? text : more}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      rule,
      second: c.second,
      part,
      text,
      ...(detail === undefined ? {} : { detail }),
    });
  };
  // A draw that Herdr stopped at its 50 ms and that was then drawn again whole: which page meets it is chance (it goes by
  // the clock, so a busy machine has more). It is one fault of the frame; a page that stays broken keeps its own.
  const stopped = (c: Capture, part: string) =>
    add(
      "interrupted",
      c,
      "draws",
      "Herdr stopped a draw at its limit of about 50 ms, and it was drawn again",
      "",
      `the ${partName(part)}`,
    );
  for (const c of captures) {
    const atLimit = c.second >= LIMITS.complete;
    // One fault of the frame, whichever page it met: where a slide stops goes by the clock.
    if (c.narrow !== undefined)
      add(
        "picture",
        c,
        "slides",
        "the side list's slide stopped before its end, between folded and open",
        "narrow",
        `it stopped at ${c.narrow}: folded is ${SIDE_LIST.folded}, open ${SIDE_LIST.open}`,
      );
    if (c.withheld !== undefined)
      out.push({
        rule: "private",
        second: c.second,
        part: "view",
        text: `the picture after ${c.second} seconds is withheld: ${c.withheld}`,
      });
    // The red bar is Herdr's own, not a text of FleetView: what it says is read from the picture and quoted, because
    // it names the cause. A cut of a part that is not on this page was the page before's, and is said there.
    const bar = [
      ...new Set(
        // Of every picture of the page that was read: the bar stays, and not every second's picture is read.
        captures
          .flatMap((k) => k.read?.texts ?? [])
          .map((t) => t.trim())
          .filter((t) =>
            /could not be re-?rendered|can no longer be rendered|interrupted/i.test(
              t,
            ),
          ),
      ),
    ];
    for (const part of c.cut) {
      if (
        part.startsWith("view ") &&
        spec.view !== undefined &&
        part !== `view ${spec.view}`
      )
        continue;
      if (drawnAgain(captures, part, bar)) {
        stopped(c, part);
        continue;
      }
      add(
        "interrupted",
        c,
        part,
        // A field that is used after the runtime let it go is a fault of its own kind; the rest of the bar's words are
        // read from the picture, letter by letter, and differ from run to run.
        bar.some((t) => /can no longer be rendered/i.test(t))
          ? `a draw of the ${partName(part)} was cut off: it uses a field that was released, and a red bar says so`
          : `a draw of the ${partName(part)} was cut off`,
        "",
        bar.length
          ? `the bar in the picture says: ${bar
              .slice(0, 2)
              .map((t) => `"${t}"`)
              .join(" ")}`
          : "no bar's text was read in the page's pictures",
      );
    }
    for (const p of c.parts) {
      if (p.drawing && !atLimit && drawnAgain(captures, p.part, bar))
        stopped(c, p.part);
      else if (p.drawing)
        add(
          "interrupted",
          c,
          p.part,
          `a draw of the ${partName(p.part)} began and never ended: Herdr stopped it (a draw has about 50 ms of script time; the run notes say the longest draws)`,
        );
      // The made-up store runs for the whole check, so the window must always get its answers.
      const noStore = [
        ...new Set(p.words.filter(saysNoStore).map((w) => `"${w.trim()}"`)),
      ];
      if (noStore.length > 0)
        add(
          "live store",
          c,
          p.part,
          `the ${partName(p.part)} says that the live store does not answer: ${noStore.join(", ")}`,
        );
      if (p.words.some((w) => w.trim() === "Updating…"))
        add("updating", c, p.part, `the ${partName(p.part)} says "Updating…"`);
      if (atLimit) {
        const failed = [
          ...new Set(p.words.filter(saysFailed).map((w) => `"${w.trim()}"`)),
        ];
        if (failed.length > 0)
          add(
            "failed",
            c,
            p.part,
            `the ${partName(p.part)} says ${failed.join(", ")}`,
          );
        // Every loading line of the part; a "…" standing alone is the value of the label drawn before it.
        const lines = p.words.flatMap((w, i) =>
          !isLoading(w)
            ? []
            : w.trim() === "…"
              ? [`"${(p.words[i - 1] ?? "").trim()} …"`]
              : [`"${w.trim()}"`],
        );
        if (lines.length > 0)
          add(
            "loading",
            c,
            `${p.part}`,
            `the ${partName(p.part)} still says ${[...new Set(lines)].join(", ")} after ${c.second} seconds`,
            "limit",
          );
      }
    }
    const page = partOf(c, "view");
    if (c.second >= LIMITS.content && !atLimit && page !== undefined) {
      const l = page.words.find(isLoading);
      const rest = page.words.filter((w) => !isLoading(w)).length;
      if (page.words.length === 0)
        add(
          "loading",
          c,
          page.part,
          `the page shows no words after ${c.second} seconds (grey bars)`,
        );
      // A title beside the loading line is not the page's content yet.
      else if (l !== undefined && rest < 5)
        add(
          "loading",
          c,
          page.part,
          // Grey bars with a reading line over them or without one: it is the same page that is not there yet.
          rest === 0
            ? `the page shows no words after ${c.second} seconds (grey bars)`
            : `the page shows little but "${l}" after ${c.second} seconds`,
          "",
          `it says "${l}"`,
        );
    }
    if (!atLimit) continue;
    // How long a slow page takes is chance; that it has nothing to show after 3 seconds is one fault, said once.
    if (c.late) {
      const slow = `the page shows no words after ${LIMITS.content} seconds (grey bars)`;
      const said = out.find((f) => f.text === slow);
      const when = `it was still grey after ${c.second} seconds; the last picture is of second ${c.at ?? "?"}`;
      if (said) said.detail = when;
      else add("loading", c, page?.part ?? "view", slow, "", when);
    }
    // A value that came after the ten seconds: part of the page's being slow, where that is said; else a fault itself.
    if (c.lateValue !== undefined) {
      const slow = out.find(
        (f) =>
          f.rule === "loading" &&
          f.text.startsWith("the page shows no words after"),
      );
      const when = `${c.lateValue} came only at second ${c.at ?? "?"}`;
      if (slow) slow.detail = [slow.detail, when].filter(Boolean).join("; ");
      else
        add(
          "loading",
          c,
          page?.part ?? "view",
          `the ${partName(page?.part ?? "view")} still says ${c.lateValue} after ${c.second} seconds`,
          "limit",
          when,
        );
    }
    for (const role of REQUIRED) {
      // The plain look has no LCARS frame: its bottom line is not there to be missing.
      if (spec.look !== undefined && role.startsWith("lcars-")) continue;
      const p = partOf(c, role);
      if (c.hidden?.includes(role)) {
        if (role === "chat" && spec.chat)
          add("missing", c, role, "the chat is hidden on a page that shows it");
        continue;
      }
      if (p === undefined || p.words.length === 0)
        add("missing", c, role, `the ${partName(role)} is not drawn`);
    }
    for (const p of c.parts) {
      const dashes: string[] = [];
      p.words.forEach((w, i) => {
        if (NOT_JUDGED.some((n) => n.find.test(w.trim()))) return;
        // A dash standing alone is the value of the label drawn before it: the nearest word before it that is not
        // itself a figure, an age ("2m", "now") or another dash.
        if (/^[–—-]$/.test(w.trim())) {
          let label = "";
          for (let j = i - 1; j >= 0 && j >= i - 4 && label === ""; j--) {
            const b = (p.words[j] ?? "").trim();
            if (!/^([\d.,%~$]+|now|\d+[smhd]|[–—-])$/.test(b)) label = b;
          }
          dashes.push(
            `"${label.length > 60 ? `${label.slice(0, 60)}…` : label}"`,
          );
        } else if (isDash(w)) dashes.push(`"${w.trim()}"`);
      });
      // The bar's own readings (CPU, RAM, Disk) come when they come: the check waited for them, and which are still
      // missing on which page is chance. So it is one finding of the frame, in the same words wherever it was seen.
      if (p.part === "status" && dashes.length > 0)
        add(
          "no value",
          c,
          p.part,
          "the status bar shows a dash for a value",
          "",
          [...new Set(dashes)].join(", "),
        );
      else if (
        dashes.length === 1 &&
        !/^"[^"]* [–—-]"$/.test(dashes[0] as string)
      )
        add(
          "no value",
          c,
          p.part,
          `the ${partName(p.part)} shows a dash for a value after ${c.second} seconds: ${dashes[0]}`,
        );
      else if (dashes.length === 1)
        add(
          "no value",
          c,
          p.part,
          `the ${partName(p.part)} shows ${dashes[0]} after ${c.second} seconds`,
        );
      else if (dashes.length > 1)
        add(
          "no value",
          c,
          p.part,
          `the ${partName(p.part)} shows a dash for a value after ${c.second} seconds: ${[...new Set(dashes)].join(", ")}`,
        );
    }
    for (const n of spec.none ?? []) {
      const where = n.in === undefined ? page : partOf(c, n.in);
      const said = where?.words.find((w) => n.text.test(w));
      const have = num(truth[n.truth]);
      if (said !== undefined && have !== undefined && have > 0)
        add(
          "none",
          c,
          where?.part ?? "view",
          `the ${partName(where?.part ?? "view")} says "${said}", and the throwaway fleet has ${have}`,
        );
    }
    const shownIn = (p: Part, find: RegExp): number | undefined => {
      for (const w of p.words) {
        const m = find.exec(w.trim());
        if (m?.[1] !== undefined) return Number(m[1].replace(/,/g, ""));
      }
      return undefined;
    };
    for (const f of FACTS) {
      const want = num(truth[f.truth]);
      const seen: { part: string; n: number }[] = [];
      let gone: string | undefined;
      for (const place of f.places) {
        const p = partOf(c, place.in);
        if (p === undefined) continue; // a missing part is reported above
        const n = shownIn(p, place.find);
        // A part still being read is reported as loading, once; its missing counts are not reported on top.
        if (n === undefined && p.words.some(isLoading)) gone ??= "";
        else if (n === undefined) gone ??= p.part;
        else seen.push({ part: p.part, n });
      }
      if (gone !== undefined) {
        if (gone !== "")
          add(
            "count",
            c,
            gone,
            `${f.what}: not shown in the ${partName(gone)}`,
          );
        continue;
      }
      const off = seen.find(
        (s) => s.n !== (want ?? (seen[0] as { n: number }).n),
      );
      if (off !== undefined)
        add(
          "count",
          c,
          off.part,
          `${f.what}: ${seen.map((s) => `the ${partName(s.part)} says ${s.n}`).join(", ")}${want === undefined ? "" : `, and fleetctl says ${want}`}`,
        );
    }
    for (const e of spec.expect ?? []) {
      // With no value from fleetctl, the page must say what the frame says for the same thing.
      let want = num(truth[e.truth]);
      let from = "fleetctl";
      if (want === undefined) {
        const place = FACTS.find((f) => f.truth === e.truth)?.places[0];
        const fp = place && partOf(c, place.in);
        if (place && fp) {
          want = shownIn(fp, place.find);
          from = `the ${partName(fp.part)}`;
        }
      }
      if (want === undefined) continue;
      const role = e.in ?? "view";
      const p = partOf(c, role);
      if (p === undefined) continue; // a missing part is reported above
      // A tile draws its label, then its number: the number is looked for in the word after the label.
      const at = e.under === undefined ? 0 : p.words.indexOf(e.under) + 1;
      const shown =
        e.under === undefined
          ? shownIn(p, e.find)
          : at > 0
            ? shownIn({ ...p, words: p.words.slice(at, at + 1) }, e.find)
            : undefined;
      if (shown !== undefined && shown !== want && from !== "fleetctl") {
        add(
          "count",
          c,
          p.part,
          `${e.what}: the ${partName(role)} says ${shown}, and ${from} says ${want}`,
        );
        continue;
      }
      if (shown === undefined)
        add(
          "count",
          c,
          p.part,
          `${e.what}: not shown, and fleetctl says ${want}`,
        );
      else if (shown !== want)
        add(
          "count",
          c,
          p.part,
          `${e.what}: the window says ${shown}, and fleetctl says ${want}`,
        );
    }

    // ---- what must be proven before the page may be green (src/window-check-proof.ts)
    // The page that opened is the page asked for.
    const header = partOf(c, "header");
    if (spec.view === undefined)
      open(
        "wrong page",
        c,
        "view",
        "the check has no name for the page that must open here: which page this is was not proven",
      );
    else if (page !== undefined && page.part !== `view ${spec.view}`)
      add(
        "wrong page",
        c,
        "view",
        // Which one it is depends on the page visited before it.
        `the page asked for is ${spec.view}, and the window shows another`,
        "",
        `it shows ${page.part.replace(/^view ?/, "") || "a page without a name"}`,
      );
    else if (page !== undefined) proven.push(`the page is ${spec.view}`);
    if (spec.head !== undefined && header !== undefined) {
      if (header.words.some((w) => w.trim() === spec.head))
        proven.push(`the header says "${spec.head}"`);
      else
        add(
          "wrong page",
          c,
          "header",
          `the header does not say "${spec.head}": it says ${
            header.words
              .slice(0, 4)
              .map((w) => `"${w.trim()}"`)
              .join(", ") || "nothing"
          }`,
        );
    }
    const all = c.parts.flatMap((p) => p.words);
    let right = 0;
    for (const p of c.parts) {
      if (p.marks?.includes("skeleton"))
        add(
          "loading",
          c,
          p.part,
          `the ${partName(p.part)} still shows grey bars after ${c.second} seconds`,
          "bars",
        );
      const raw = [
        ...new Set(
          p.words
            .filter((w) => rawError(w, known) !== undefined)
            .map((w) => `"${w.trim().slice(0, 90)}" (${rawError(w, known)})`),
        ),
      ];
      if (raw.length)
        add(
          "raw error",
          c,
          p.part,
          `the ${partName(p.part)} shows ${raw.join(", ")}`,
        );
      const cutOff = [
        ...new Set(
          p.words
            .filter(
              (w) => isCutOff(w) && !NOT_JUDGED.some((n) => n.find.test(w)),
            )
            .map((w) => `"${w.trim().slice(0, 70)}"`),
        ),
      ];
      if (cutOff.length)
        add(
          "cut off",
          c,
          p.part,
          `the ${partName(p.part)} cuts text short: ${cutOff.slice(0, 6).join(", ")}${cutOff.length > 6 ? ` and ${cutOff.length - 6} more` : ""}`,
        );
      const stale = staleBesideLive(p, c.clock);
      if (stale.length)
        add(
          "old value",
          c,
          p.part,
          `the ${partName(p.part)} shows an old value as live: ${stale.join(", ")}`,
        );
      const n = proveNumbers(p, {
        truth: c.truth ? { ...truth, ...c.truth } : truth,
        ...(known ? { known } : {}),
        ...(c.clock === undefined ? {} : { clock: c.clock }),
        readings: [...READINGS, ...(spec.readings ?? [])],
        under: {
          ...UNDER,
          ...(p.words.includes("SPACEDOCKS") ? UNDER_SPACEDOCKS : {}),
          ...(spec.under ?? {}),
          ...Object.fromEntries(
            (spec.expect ?? [])
              .filter((e) => e.under !== undefined)
              .map((e) => [
                `${p.part.startsWith(e.in ?? "view") ? p.part : "-"}:${e.under}`,
                "seen",
              ]),
          ),
        },
        // What the older rules above already compare is accounted for here.
        fixed: [
          ...FIXED,
          ...(spec.fixed ?? []),
          ...FACTS.flatMap((f) =>
            f.places.filter((x) => p.part.startsWith(x.in)).map((x) => x.find),
          ),
          ...(spec.expect ?? [])
            .filter(
              (e) => e.under === undefined && p.part.startsWith(e.in ?? "view"),
            )
            .map((e) => e.find),
        ],
        skip: NOT_JUDGED.map((x) => x.find),
        ...(spec.lines && p === page ? { lines: spec.lines } : {}),
      });
      right += n.right;
      for (const w of n.wrong) add("count", c, p.part, w);
      if (atLimit && p.part.startsWith("view"))
        for (const w of [
          ...tabsAgainstRows(p.words),
          ...totalsAgainstRows(p.words),
          ...namesTwice(p.words),
          ...twoStates(p.words),
        ])
          add("count", c, p.part, `the ${partName(p.part)} shows ${w}`);
      // One finding for each: a line for one number excuses no other, and a new number is seen beside the listed ones.
      const by = new Map<string, Set<string>>();
      for (const o of n.open) {
        const named = withoutFigures(o);
        by.set(named, (by.get(named) ?? new Set()).add(o));
      }
      for (const [named, all] of [...by].sort(([a], [b]) => (a < b ? -1 : 1)))
        open(
          "number",
          c,
          p.part,
          `a number in the ${partName(p.part)} with no expected value: ${named}`,
          [...all].join(", "),
        );
    }
    if (right > 0)
      proven.push(
        `${right} number${right === 1 ? "" : "s"} equal the made-up fleet's`,
      );
    // What the made-up fleet has must be on the page.
    const text = (page?.words ?? []).join("\n");
    const gone = (spec.must ?? []).filter((m) => !text.includes(m));
    if (gone.length)
      add(
        "content",
        c,
        "view",
        `the page does not show what the made-up fleet has: ${gone.map((m) => `"${m}"`).join(", ")}`,
      );
    else if (spec.must?.length)
      proven.push(
        `the page shows ${spec.must.length} text${spec.must.length === 1 ? "" : "s"} of the made-up fleet`,
      );
    else if (!(spec.expect?.length || spec.readings?.length || spec.under))
      open(
        "content",
        c,
        "view",
        "the check holds nothing of the made-up fleet against this page: its content was not proven",
      );
    // The order of the rows, by the first place each text is drawn.
    for (const [upper, lower] of spec.above ?? []) {
      const words = page?.words ?? [];
      const place = (t: string) => words.findIndex((w) => w.includes(t));
      const absent = [upper, lower].find((t) => place(t) < 0);
      if (absent !== undefined)
        add(
          "content",
          c,
          "view",
          `"${absent}" is not on the page, so the order of the rows was not seen`,
          `above ${upper} ${lower}`,
        );
      else if (place(upper) > place(lower))
        add(
          "content",
          c,
          "view",
          `"${upper}" does not stand above "${lower}"`,
          `above ${upper} ${lower}`,
        );
      else proven.push(`"${upper}" stands above "${lower}"`);
    }
    // The picture itself.
    if (c.withheld === undefined && spec.head !== undefined) {
      const held = {
        head: spec.head,
        all,
        ...(spec.hidden ? { hidden: spec.hidden } : {}),
      };
      // A page longer than the window: each part of it that was read, the first from its top.
      const views = [
        {
          read: c.read,
          again: c.again,
          words: page?.words ?? [],
          wide: undefined,
        },
        ...(c.rest ?? []),
      ].flatMap(({ read, again, words, wide }) =>
        read === undefined
          ? []
          : [
              {
                read,
                words,
                ...(wide ? { wide } : {}),
                // With the chat folded the page reaches to where the chat was.
                place: bandOf(read, "view", c, wide ?? spec.full),
                again: (again ?? []).map((r) =>
                  bandOf(r, "view", c, wide ?? spec.full),
                ),
              },
            ],
      );
      const pic =
        c.read === undefined
          ? provePicture(undefined, { ...held, words: page?.words ?? [] })
          : proveWhole(views, held);
      once.push(...pic.once);
      for (const w of pic.wrong)
        add("picture", c, "view", w, w, pic.details[w]);
      for (const w of pic.open) open("picture", c, "view", w, pic.details[w]);
      proven.push(...pic.proven);
      // One or two texts of a part that the reader did not find: one thing not proven, said in the frame's row.
      const missed = (part: string, texts: string[]) =>
        open(
          "picture",
          c,
          "reader",
          "the text reader did not find one or two texts of a part in the picture, so cut text is not checked for those",
          `the ${partName(part)}: ${texts.map((w) => `"${w}"`).join(", ")}`,
        );
      if (pic.missed) missed("view", pic.missed);
      // The texts of every other part are looked for in the picture too: the header and the side list count against
      // the page, the chat, the status bar and the bottom line against the frame. At full width the chat is the page.
      if (c.read !== undefined)
        for (const p of c.parts) {
          if (p === page || p.part.split(" ")[0] === "dialog") continue;
          const hide = [...FRAME_HIDDEN, ...(spec.hidden ?? [])];
          const every = c.parts.flatMap((x) => x.words);
          const t = textsInPicture(
            bandOf(c.read, p.part, c, spec.full),
            p.words,
            hide,
            every,
          );
          const both = secondLook(
            t,
            p.words,
            (c.again ?? []).map((r) => bandOf(r, p.part, c, spec.full)),
            hide,
            every,
            bandOf(c.read, p.part, c, spec.full),
          );
          once.push(
            ...both.once.map((x) => `${x}, in the ${partName(p.part)}`),
          );
          for (const s of [
            ...sayCut(both.cut),
            ...sayDotted(both.dotted),
            ...sayCovered(both.covered),
          ])
            add("picture", c, p.part, s.text, s.text, s.detail);
          // The header's line leaves a part after its first out whole where it does not fit (toolbar.js subLine,
          // which begins each of those with "· "): such a part is not drawn, so it is not looked for.
          const unseen =
            p.part === "header"
              ? both.unseen.filter((w) => !w.startsWith("· "))
              : both.unseen;
          for (const s of sayUnseen(unseen))
            open("picture", c, p.part, s.text, s.detail);
          if (unseen.length > 0 && unseen.length <= FEW_UNSEEN)
            missed(p.part, unseen);
        }
    } else if (c.withheld === undefined)
      open(
        "picture",
        c,
        "view",
        "the check has no header text for this page: the picture was not held against it",
      );
  }
  if (!captures.some((c) => c.second >= LIMITS.complete))
    out.push({
      rule: "missing",
      second: 0,
      part: "view",
      text: `the page was not recorded at ${LIMITS.complete} seconds`,
    });
  // Where the page asked for never came, the window goes on showing the one before it, or none. What is right or wrong
  // on that one is said in its own row; here it would name whatever happened to be open.
  const last = captures.at(-1);
  const stood = last && partOf(last, "view");
  if (
    spec.view !== undefined &&
    stood !== undefined &&
    stood.part !== `view ${spec.view}`
  )
    return {
      findings: out.filter(
        (f) =>
          !f.part.startsWith("view") ||
          f.part === `view ${spec.view}` ||
          f.rule === "wrong page" ||
          f.rule === "private" ||
          f.rule === "missing",
      ),
      proven: [],
      once,
    };
  return { findings: out, proven, once };
}

/** Whether a picture shows a cut or covered text, which is then looked at again at other sizes before it is a finding. */
export function needsSecondLook(spec: PageSpec, shot: Capture): boolean {
  const c = asShown(spec, [shot])[0] as Capture;
  const { read } = c;
  if (read === undefined) return false;
  const every = c.parts.flatMap((x) => x.words);
  return c.parts.some((p) => {
    const t = textsInPicture(
      bandOf(read, p.part, c, spec.full),
      p.words,
      [...FRAME_HIDDEN, ...(spec.hidden ?? [])],
      every,
    );
    return t.cut.length + t.dotted.length + t.covered.length > 0;
  });
}

/** Whether the reader missed one or two texts of a part of this picture: it is then read at the other sizes too. */
export const missedFew = (spec: PageSpec, shot: Capture): boolean =>
  provePage(spec, [shot], {}).findings.some((f) => f.part === "reader");

export interface PageResult {
  spec: PageSpec;
  captures: Capture[];
  findings: Finding[];
  /** How many faults of the frame were seen while this page was open; they are listed in the frame's own row. */
  frame?: number;
  /** How many things of the frame were not proven while this page was open. */
  frameOpen?: number;
  /** What was proven on this page, in plain words. */
  proven?: string[];
  /** Cut or covered texts that one reading of the picture showed and the readings at other sizes did not: no finding. */
  once?: string[];
  /** What came of pressing its buttons. Left out: none was pressed. */
  buttons?: ButtonsRow;
}

/**
 * A page's row: red when the page or the frame around it showed a fault, NOT PROVEN when something on either was not
 * proven, green only when everything on the screen was proven.
 */
export function rowVerdict(p: PageResult): Verdict {
  // A page is judged by what is on the page, its header and its side list. A fault of the frame is in the frame's own
  // row: a page that is right must be able to turn green while the frame is still wrong.
  return verdictOf(p.findings);
}

/** The parts around the page that are the same on every page; the header and the side list change with the page. */
const FRAME = [
  "lcars-top",
  "lcars-side",
  "lcars-tabs",
  "lights",
  "chat",
  "status",
  "lcars-bottom",
  // No parts of the window: the draws of all of them, the reading of their pictures, the columns that slide.
  "draws",
  "reader",
  "slides",
];
/** What goes by the clock or by the reader, not by the page or the look it met: one finding for all looks. */
const ANY_LOOK = ["draws", "reader", "slides"];
/** Puts those findings of the other looks' frame rows into the first look's, each once with every place it was met. */
export function gatherLooks(rows: PageResult[]): void {
  const first = rows.find((r) => r.spec.id === "frame");
  for (const row of rows) {
    if (first === undefined) break;
    if (row === first || row.spec.id.split("@")[0] !== "frame") continue;
    for (const f of row.findings.filter((x) => ANY_LOOK.includes(x.part))) {
      const have = first.findings.find(
        (x) => x.part === f.part && x.text === f.text,
      );
      if (have === undefined) first.findings.push(f);
      else if (f.on) have.on = have.on ? `${have.on}; ${f.on}` : f.on;
    }
    row.findings = row.findings.filter((x) => !ANY_LOOK.includes(x.part));
  }
  // A page late at 3 seconds is late by its own reading, not by the look: said once, in the page's first row.
  for (const row of rows) {
    const [page, look] = row.spec.id.split("@");
    if (look === undefined) continue;
    const own = rows.find((r) => r.spec.id === page);
    if (own === undefined) continue;
    for (const f of row.findings.filter(isLate)) {
      const where = `${row.spec.look?.name ?? look}: ${f.detail ?? "late as well"}`;
      const have = own.findings.find(isLate);
      if (have) have.detail = [have.detail, where].filter(Boolean).join("; ");
      else own.findings.push({ ...f, detail: where });
    }
    row.findings = row.findings.filter((f) => !isLate(f));
  }
}
/** The finding of a page that has no words yet at 3 seconds. */
const LATE = `the page shows no words after ${LIMITS.content} seconds (grey bars)`;
const isLate = (f: Finding) => f.rule === "loading" && f.text === LATE;
/** The parts that change with the page but are drawn by the frame's code. */
const SHARED = ["header", "sidebar"];
const roleOf = (f: Finding) => f.part.split(" ")[0] as string;
/** Texts the frame hands over and does not draw. Filled from what a run shows, each with its reason. */
const FRAME_HIDDEN: string[] = [];
export const FRAME_ROW: PageSpec = {
  id: "frame",
  title: "The frame around every page: chat, status bar, bottom line",
  go: "",
};

/**
 * Judge a whole run. A fault of the frame would turn every page red, so the frame gets a row of its own: each of its
 * faults once, with the pages it was seen on. A page's row holds what is wrong with the page, its header and its side
 * list.
 */
export function judgeRun(
  results: {
    spec: PageSpec;
    captures: Capture[];
    /** The made-up fleet this page was read on, where the pages of one check were split over several. */
    truth?: Truth;
    known?: Known;
  }[],
  truth: Truth,
  known?: Known,
): { rows: PageResult[] } {
  const frame = new Map<string, { f: Finding; pages: string[] }>();
  const pages: PageResult[] = [];
  for (const r of results) {
    const own: Finding[] = [];
    let n = 0;
    let open = 0;
    const judged = provePage(
      r.spec,
      r.captures,
      r.truth ?? truth,
      r.known ?? known,
    );
    for (const f of judged.findings) {
      if (!FRAME.includes(f.part.split(" ")[0] as string)) {
        own.push(f);
        continue;
      }
      if (f.level === "unproven") open++;
      else n++;
      const key = `${f.level ?? ""}|${f.rule}|${f.text}`;
      const have = frame.get(key);
      if (have) have.pages.push(r.spec.title);
      else frame.set(key, { f, pages: [r.spec.title] });
    }
    pages.push({
      spec: r.spec,
      captures: r.captures,
      findings: own,
      frame: n,
      frameOpen: open,
      proven: [...new Set(judged.proven)],
      ...(judged.once.length ? { once: [...new Set(judged.once)] } : {}),
    });
  }
  // The header and the side list change with the page, so their faults are the page's. But one fault of theirs, in
  // the same words on three pages or more, is a fault of the frame: it is said once, in the frame's row, and the
  // page rows are left to the pages (the third review: a cut title above the side list turned 17 rows red).
  const shared = new Map<string, PageResult[]>();
  const keyOf = (f: Finding) => `${f.level ?? ""}|${f.rule}|${f.text}`;
  for (const p of pages)
    for (const k of new Set(
      p.findings.filter((f) => SHARED.includes(roleOf(f))).map(keyOf),
    ))
      shared.set(k, [...(shared.get(k) ?? []), p]);
  for (const [k, on] of shared) {
    if (on.length < 3) continue;
    for (const p of on) {
      const f = p.findings.find(
        (x) => SHARED.includes(roleOf(x)) && keyOf(x) === k,
      ) as Finding;
      p.findings = p.findings.filter((x) => x !== f);
      if (f.level === "unproven") p.frameOpen = (p.frameOpen ?? 0) + 1;
      else p.frame = (p.frame ?? 0) + 1;
      const have = frame.get(k);
      if (have) have.pages.push(p.spec.title);
      else frame.set(k, { f, pages: [p.spec.title] });
    }
  }
  const findings = [...frame.values()].map(({ f, pages: on }) => ({
    ...f,
    on:
      on.length === results.length
        ? `on all ${on.length} pages`
        : `on ${on.length} of ${results.length} pages: ${on.join(", ")}`,
  }));
  // Another look of the window has a frame row of its own.
  const look = results[0]?.spec.look;
  const frameRow: PageSpec =
    look === undefined
      ? FRAME_ROW
      : {
          ...FRAME_ROW,
          id: `${FRAME_ROW.id}@${look.id}`,
          title: `${FRAME_ROW.title} (${look.name})`,
          look,
        };
  return {
    rows: [{ spec: frameRow, captures: [], findings }, ...pages],
  };
}

/** The other looks of the window: the pages are visited in each, after the LCARS look. */
export const LOOKS = [
  {
    id: "plain",
    name: "plain look",
    layout: "fleet-view",
    theme: "hyper-view-light",
  },
  {
    id: "dark",
    name: "plain look, dark mode",
    layout: "fleet-view",
    theme: "hyper-view-dark",
  },
];

/**
 * The same page must give the same answer twice. A page is visited once in each look, and what the rules say of its
 * words (not of its picture, which differs by look) must be the same each time. Where it is not, the first visit's
 * row gets a red finding that says what only one of the visits showed.
 */
export function sameTwice(first: PageResult[], again: PageResult[]): void {
  const said = (r: PageResult) =>
    new Set(
      r.findings
        // Only what is wrong, not what could not be proven: which numbers have no expected value differs with this
        // computer's own readings (memory, free disk) and is no change of the page's answer.
        .filter(
          (f) =>
            f.rule !== "picture" &&
            f.rule !== "unstable" &&
            // Late in one visit and not in the next: one finding for all looks says it (gatherLooks).
            !isLate(f) &&
            f.level !== "unproven",
        )
        .map(
          (f) =>
            `${f.level === "unproven" ? "not proven" : "red"}: ${f.text
              // A clock time, an age and a load of this computer differ from one visit to the next by themselves.
              .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, "<time>")
              .replace(/\b\d+\s?(s|sec|m|min|h|d)\b( ago)?/g, "<age>")
              .replace(/\b\d+(\.\d+)?%/g, "<share>")}`,
        ),
    );
  for (const b of again) {
    const look = b.spec.look;
    if (look === undefined) continue;
    const a = first.find((r) => `${r.spec.id}@${look.id}` === b.spec.id);
    if (a === undefined || a.captures.length === 0) continue;
    const [one, two] = [said(a), said(b)];
    const onlyOne = [...one].filter((x) => !two.has(x));
    const onlyTwo = [...two].filter((x) => !one.has(x));
    if (onlyOne.length + onlyTwo.length === 0) {
      a.proven = [
        ...(a.proven ?? []),
        `the page gave the same answer when visited again (${look.name})`,
      ];
      continue;
    }
    const list = (xs: string[]) =>
      `${xs.slice(0, 3).join("; ")}${xs.length > 3 ? ` and ${xs.length - 3} more` : ""}`;
    a.findings.push({
      rule: "unstable",
      second: 10,
      part: "view",
      text: `the page did not give the same answer when visited again (${look.name})`,
      // What only one visit showed is a finding of that visit's own row, with words of its own.
      detail: [
        ...(onlyOne.length ? [`only the first time: ${list(onlyOne)}`] : []),
        ...(onlyTwo.length ? [`only the second time: ${list(onlyTwo)}`] : []),
      ].join(". "),
    });
  }
}

/** A page's row in another look: its own id, title and pictures; the same rules. */
export function inLook(
  spec: PageSpec,
  look: { id: string; name: string },
): PageSpec {
  return {
    ...spec,
    id: `${spec.id}@${look.id}`,
    title: `${spec.title} (${look.name})`,
    look: { id: look.id, name: look.name },
  };
}

export interface Report {
  at: string;
  machine: string;
  commit: string;
  truth: Truth;
  pages: PageResult[];
  /** Lines about the run itself: what was started and closed. */
  notes?: string[];
  /** What the known-faults file did in this run. */
  held?: Held;
  /** The check tested on itself: for each page, the breaks put into its record and whether the check saw each. */
  self?: {
    page: string;
    breaks: { id: string; what: string; red: boolean; said: string }[];
  }[];
  /** The check tested on itself in the window: each fault put into FleetView's own code, and whether it was seen. */
  inWindow?: {
    what: string;
    page: string;
    red: boolean;
    says?: string;
    picture?: string;
    no?: string;
    /** Why the check does not see this fault yet: it is expected, and does not fail the run. */
    notChecked?: string;
  }[];
}

/** The report's table of the faults that were put into the window's own code. */
function inWindowSection(r: Report): string {
  const all = r.inWindow ?? [];
  if (all.length === 0) return "";
  const missed = all.filter((b) => !b.red && !b.notChecked).length;
  const skipped = all.filter((b) => b.notChecked).length;
  const due = all.length - skipped;
  return `<section class="held"><h2>The check, tested on itself in the window</h2><p class="sum">${all.length} fault${all.length === 1 ? " was" : "s were"} put into the throwaway copy of FleetView's own code, one at a time; the window was opened again and the page visited. The check must turn the page red for the fault, with a finding the page did not have before. ${
    missed === 0
      ? `<b>It did, ${due} of ${due}.</b>`
      : `<b>It did not for ${missed} of ${due}: the run fails.</b>`
  }${skipped ? ` <b>${skipped} more ${skipped === 1 ? "is" : "are"} NOT CHECKED, as expected:</b> the check cannot see ${skipped === 1 ? "it" : "them"} yet, and says so here at every run.` : ""}</p><table class="self"><tr><th>Fault put in</th><th>Page</th><th>Seen</th><th>What the check said</th><th>Picture</th></tr>${all
    .map(
      (b) =>
        `<tr><td>${esc(b.what)}</td><td>${esc(b.page)}</td><td class="${b.red ? "ok" : "wrong"}">${b.red ? "red" : b.notChecked ? "NOT CHECKED" : "NOT SEEN"}</td><td>${esc(b.says ?? b.no ?? b.notChecked ?? "no red finding of the fault's kind that the page did not have before")}</td><td>${b.picture ? `<a href="${esc(b.picture)}">${esc(b.picture)}</a>` : "none"}</td></tr>`,
    )
    .join("")}</table></section>`;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (s: string) => esc(s).replace(/"/g, "&quot;");

/** One line of the known-faults file: a fault that is known, on which page, and the Task that will fix it. */
export interface KnownFault {
  /** A page's id ("dashboard"), or "frame" for the frame around every page. */
  page: string;
  /** The place the fault is in, as the finding names it: "view bugs", "sidebar templates", "status". */
  part: string;
  /** The finding's text, word for word ({@link faultKey}). No pattern: a line excuses one finding, and nothing like it. */
  text: string;
  /** The Task that fixes it: it must be in the plan, and open. */
  task: string;
}

/** A Task in one of these states is closed: it excuses nothing. */
export const CLOSED = ["done", "cancelled", "canceled", "closed", "dropped"];

/**
 * A finding's words with what differs from one run to the next by itself taken out: a day, a clock time, an age, a load
 * of the computer. What else differs is in the finding's `detail` and never in its words.
 */
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const DAY = new RegExp(
  `\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2} ${MONTH}(?: \\d{4})?|${MONTH} \\d{1,4})\\b`,
  "gi",
);
const steady = (text: string): string =>
  text
    // A day too: the sample logs end today, so a line of yesterday would name yesterday's.
    .replace(DAY, "<day>")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, "<time>")
    .replace(/\b\d+\s?(s|sec|m|min|h|d)\b( ago)?/g, "<age>")
    .replace(/\b\d+(\.\d+)?%/g, "<share>");

/** What makes a line and a finding the same: the check here and the landing gate (src/window-check-result.ts) both use it. */
export const faultKey = (l: {
  page: string;
  part: string;
  text: string;
}): string => JSON.stringify([l.page, l.part, steady(l.text)]);

export interface Held {
  /** Faults no usable line of the file names: each fails the run. */
  fresh: { page: string; part: string; text: string }[];
  /** What could not be proven and no usable line names: each fails the run. */
  unproven: { page: string; part: string; text: string }[];
  /** Lines whose fault was not seen in this run: each can be taken out of the file. They do not fail the run. */
  gone: KnownFault[];
  /** Lines of the file that excuse nothing (no Task, a closed one, no page). They do not fail the run themselves. */
  bad: string[];
  /** Lines that excused something in this run, with how many findings each. */
  used: { line: KnownFault; findings: number }[];
}

/**
 * Hold a run against the known-faults file, by the rules of the landing gate (`judgeRuns`, src/window-check-result.ts).
 * A listed finding, a fault or something not proven, keeps its colour and is marked with its Task; it does not fail the
 * run. A finding no usable line lists fails it. A line whose fault is gone, and one that excuses nothing, are named. A
 * line for a page that was not visited (a run with --page) is neither used nor gone.
 */
export function holdKnown(
  rows: PageResult[],
  list: KnownFault[],
  /** The plan's Tasks and the status of each. Left out: the plan could not be read, and no line can be used. */
  plan: Record<string, string> | undefined,
): Held {
  const out: Held = { fresh: [], unproven: [], gone: [], bad: [], used: [] };
  const lines: { line: KnownFault; n: number }[] = [];
  const text = (x: unknown) => (typeof x === "string" && /\S/.test(x) ? x : "");
  for (const line of list) {
    const said = JSON.stringify(line);
    const task = text(line?.task).trim();
    if (!text(line?.page) || !text(line?.part) || !text(line?.text) || !task) {
      out.bad.push(`${said}: a line needs a page, a place, a text and a Task`);
      continue;
    }
    if (plan === undefined) {
      out.bad.push(
        `${said}: the plan could not be read, so the Task could not be looked up`,
      );
      continue;
    }
    const status = plan[task];
    if (status === undefined) {
      out.bad.push(`${said}: the plan has no Task ${task}`);
      continue;
    }
    if (CLOSED.includes(status)) {
      out.bad.push(
        `${said}: the Task ${task} is ${status}: a closed Task excuses nothing`,
      );
      continue;
    }
    lines.push({ line, n: 0 });
  }
  const seen = new Set(rows.map((r) => r.spec.id));
  for (const r of rows)
    for (const f of r.findings) {
      const at = { page: r.spec.id, part: f.part, text: f.text };
      // A fault of the run itself (a picture not taken, a true value not read) is never excused.
      const hit =
        f.part === "run"
          ? undefined
          : lines.find((l) => faultKey(l.line) === faultKey(at));
      if (hit) {
        hit.n++;
        f.known = hit.line.task;
      } else (f.level === "unproven" ? out.unproven : out.fresh).push(at);
    }
  for (const l of lines) {
    if (l.n > 0) out.used.push({ line: l.line, findings: l.n });
    else if (seen.has(l.line.page)) out.gone.push(l.line);
  }
  return out;
}

/** Whether the run passes: no new fault, and nothing unproven that is not listed. */
export const heldPasses = (h: Held): boolean =>
  h.fresh.length === 0 && h.unproven.length === 0;

/**
 * The lines of `mine` that `main` does not have: the file may shrink, and may not grow or widen. A line of main's with the same
 * page, part and text word for word may name another Task (it is handed on); each line of main's counts once, so a line
 * doubled under a second Task, a new line and a changed text are growth.
 */
export function knownFaultsGrew(
  mine: KnownFault[],
  main: KnownFault[],
): KnownFault[] {
  const exact = (l: KnownFault) =>
    JSON.stringify([l.page, l.part, l.text, l.task]);
  const same = (l: KnownFault) => JSON.stringify([l.page, l.part, l.text]);
  const left = new Map<string, number>();
  for (const l of main) left.set(exact(l), (left.get(exact(l)) ?? 0) + 1);
  // A line with its own Task is matched first, so a handed-on line never takes the place of one that kept its Task.
  const rest = mine.filter((l) => {
    const n = left.get(exact(l)) ?? 0;
    if (n > 0) left.set(exact(l), n - 1);
    return n === 0;
  });
  const free = new Map<string, number>();
  const taken = new Map<string, number>();
  for (const l of main) taken.set(exact(l), (taken.get(exact(l)) ?? 0) + 1);
  for (const l of mine) taken.set(exact(l), (taken.get(exact(l)) ?? 0) - 1);
  // What of main's no line of `mine` kept as it was: these may be handed on.
  for (const l of main) {
    const n = taken.get(exact(l)) ?? 0;
    if (n > 0) {
      taken.set(exact(l), n - 1);
      free.set(same(l), (free.get(same(l)) ?? 0) + 1);
    }
  }
  return rest.filter((l) => {
    const n = free.get(same(l)) ?? 0;
    if (n > 0) free.set(same(l), n - 1);
    return n === 0;
  });
}

/** How many rows are red, not proven and green, and the one line that says so. */
export function countRows(rows: PageResult[]): {
  red: number;
  open: number;
  green: number;
  line: string;
} {
  const red = rows.filter((p) => rowVerdict(p) === "red").length;
  const open = rows.filter((p) => rowVerdict(p) === "not proven").length;
  const green = rows.length - red - open;
  return {
    red,
    open,
    green,
    line: `${rows.length} rows: ${red} red, ${open} not proven, ${green} green; ${sayPressed(rows)}`,
  };
}

/** How many controls were pressed on these rows, and how many of them did what is written. */
export function sayPressed(rows: PageResult[]): string {
  const with_ = rows.flatMap((r) => (r.buttons ? [r.buttons] : []));
  if (with_.length === 0) return "buttons not pressed on any row";
  const all = with_.flatMap((b) => b.pressed);
  const bad = all.filter((p) => p.wrong.length > 0).length;
  return `${all.length} controls pressed on ${with_.length} row${with_.length === 1 ? "" : "s"}, ${bad} did not do what is written`;
}

/** Said on a row whose buttons were not pressed: green then says the page reads right, not that its controls work. */
export const NOT_PRESSED =
  "Buttons not pressed: the check opened this page and read it, and pressed no button, tab, link or field on it here. Whether its controls work is not said by this row.";

/** The buttons of a page: each one pressed with the picture before and after, and each one not pressed with the reason. */
function buttonsSection(b: ButtonsRow): string {
  const pic = (c: Capture | undefined, what: string) =>
    c === undefined
      ? ""
      : c.withheld !== undefined
        ? `<figure><p class="withheld">Picture withheld: ${esc(c.withheld)}.</p><figcaption>${what}</figcaption></figure>`
        : c.picture
          ? `<figure><a href="${attr(c.picture)}"><img loading="lazy" src="${attr(c.picture)}" alt="${what}"></a><figcaption>${what}</figcaption></figure>`
          : `<figure><figcaption>${what}: no picture</figcaption></figure>`;
  const called = (c: Control) => {
    const more = c.label || c.tip?.split("\n")[0];
    return `<b>${esc(more || c.name)}</b> <span class="kind">${esc(c.kind)}</span> <code>${esc(c.name)}</code>`;
  };
  const like = (r: ButtonsRow["pressed"][number]["rule"]) => {
    const n = b.alike.get(r) ?? 0;
    return n > 0
      ? ` <i>and ${n} more of the kind, not pressed one by one</i>`
      : "";
  };
  const pressed = b.pressed
    .map((p) => {
      const ok = p.wrong.length === 0;
      const how = [
        ...(p.rule.first ?? []).map((s) => `first "${s.name}"`),
        ...(p.rule.text === undefined ? [] : [`typed "${p.rule.text}"`]),
        ...(p.rule.key === undefined ? [] : [`key ${p.rule.key}`]),
      ].join(", ");
      const out = p.out
        .map((o) =>
          o.url !== undefined
            ? `it would have opened ${o.url}`
            : `it would have copied "${o.clipboard ?? ""}"`,
        )
        .join("; ");
      return `<details class="press ${ok ? "ok-press" : "bad-press"}"${ok ? "" : " open"}><summary><span class="mark">${ok ? "WORKS" : "WRONG"}</span> ${called(p.control)}${like(p.rule)}</summary><p>${esc(p.rule.what)}${how ? ` (${esc(how)})` : ""}. <b>You should see:</b> ${esc(p.rule.see)}</p>${out ? `<p class="also">Held back: ${esc(out)}.</p>` : ""}${ok ? "" : `<ul class="findings wrong">${p.wrong.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`}<div class="pictures">${pic(p.before, "before")}${pic(p.after, "after")}</div></details>`;
    })
    .join("");
  const bad = b.pressed.filter((p) => p.wrong.length > 0).length;
  return `<div class="buttons"><h3>Buttons: ${b.pressed.length} pressed, ${bad} wrong, ${b.skipped.length} kind${b.skipped.length === 1 ? "" : "s"} not pressed, ${b.unwritten.length} with no written expectation</h3>${pressed}${
    b.skipped.length
      ? `<p class="head">Not pressed, and why:</p><ul class="findings">${b.skipped.map((x) => `<li>${called(x.control)}${like(x.rule)}: ${esc(x.rule.skip ?? "")} ${esc(x.rule.what)}. You should see: ${esc(x.rule.see)}</li>`).join("")}</ul>`
      : ""
  }</div>`;
}

/** The report's lines about the check's test of itself: how many breaks it saw, and each one it did not see. */
function selfSection(r: Report): string {
  if (!r.self) return "";
  const all = r.self.flatMap((s) => s.breaks.map((b) => ({ page: s.page, b })));
  const missed = all.filter((x) => !x.b.red);
  const kinds = [...new Map(all.map((x) => [x.b.id, x.b.what])).values()];
  return `<section class="held"><h2>The check, tested on itself</h2><p class="sum">${kinds.length} breaks were put, one at a time, into the record of each of ${r.self.length} pages: ${kinds.map(esc).join("; ")}. The check must turn red for each. ${
    missed.length === 0
      ? `<b>It did, ${all.length} times of ${all.length}.</b>`
      : `<b>It did not for ${missed.length} of ${all.length}: the run fails.</b>`
  } A break is put into what was recorded of the page, not into the window's own code.</p>${
    missed.length
      ? `<ul class="findings wrong">${missed.map((x) => `<li>${esc(x.page)}, ${esc(x.b.what)}: ${esc(x.b.said)}</li>`).join("")}</ul>`
      : ""
  }</section>`;
}

/**
 * A step with a time limit: its answer, or `late` when it has not answered in `ms` milliseconds (and then `timedOut`),
 * so that a step that never answers (a text reader that hangs) ends and the run goes on, with the step named in a fault.
 */
export async function within<T>(
  ms: number,
  work: Promise<T>,
  late: T,
): Promise<{ value: T; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<{ value: T; timedOut: boolean }>((done) => {
    timer = setTimeout(() => done({ value: late, timedOut: true }), ms);
  });
  try {
    return await Promise.race([
      work.then((value) => ({ value, timedOut: false })),
      limit,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** One day of `fleetctl usage`: what the session logs say, by agent. */
export interface UsageDay {
  day?: string;
  costUsd?: number;
  agents?: Record<string, { costUsd?: number }>;
}

/**
 * The week's or month's figure on the Spend tile, worked out from the made-up logs and the gateway's own numbers, not
 * from the page (task P30.SS2.SH1.T14): where the gateway carried requests it is the routed cost PLUS the session logs of
 * the days from `from` on, with the agents routed today taken out of today's only (what the gateway priced is not
 * counted twice, and one request today does not hide the earlier days). With no routed request it is the logs alone.
 */
export function spendTile(o: {
  routedRequests: number;
  routedCost: number;
  days: UsageDay[];
  routedAgents: string[];
  today: string;
  from: string;
}): string {
  const routed = new Set(o.routedAgents);
  let logs = 0;
  for (const d of o.days) {
    const day = d.day ?? "";
    if (day < o.from || day > o.today) continue;
    if (o.routedRequests > 0 && day === o.today && d.agents)
      logs += Object.entries(d.agents)
        .filter(([a]) => !routed.has(a))
        .reduce((n, [, t]) => n + (t.costUsd ?? 0), 0);
    else logs += d.costUsd ?? 0;
  }
  return (o.routedRequests > 0 ? o.routedCost + logs : logs).toFixed(2);
}

/**
 * A terminal standing over the page (the header's, or a Task's): what a press that finds its card or button missing
 * says instead of "not on the view", for the page is hidden under it. Undefined when none stands there.
 */
export function terminalOver(parts: { part: string }[]): string | undefined {
  const t = parts.find((p) => p.part === "termpeek" || p.part === "termshell");
  return t === undefined
    ? undefined
    : `a terminal (${t.part}) stands over the page and hides it`;
}

/**
 * The computer a run was made on, for the report (ticket G6): its system and parts, which tell one of the fleet's
 * computers from another. Never its name: the report's pictures go into a public repository.
 */
export function machineRunOn(m: {
  system: string;
  arch: string;
  cpu: string;
  cores: number;
  bytes: number;
  /** The fleet's own name for this computer ("rog"), not its network name: said first when given. */
  fleetName?: string;
}): string {
  const parts = `${m.system}, ${m.arch}, ${m.cpu.trim()}, ${m.cores} cores, ${Math.round(m.bytes / 1024 ** 3)} GB`;
  return m.fleetName ? `${m.fleetName}: ${parts}` : parts;
}

/** The report page: one row for each FleetView page, green or red, its pictures, and the words of the whole window. */
export function renderReport(r: Report): string {
  const count = countRows(r.pages);
  const MARK = { red: "RED", "not proven": "NOT PROVEN", green: "GREEN" };
  const cls = (v: Verdict) => v.replace(" ", "-");
  const rows = r.pages
    .map((p) => {
      const v = rowVerdict(p);
      const list = (fs: Finding[], kind: string) =>
        fs.length
          ? `<ul class="findings ${kind}">${fs
              .map(
                (f) =>
                  `<li><b>${esc(f.rule)}</b> ${f.second > 0 ? `at ${f.second} s` : "in the run"}: ${esc(f.text)}${f.detail ? ` <i>[${esc(f.detail)}]</i>` : ""}${f.on ? ` (${esc(f.on)})` : ""}${f.known ? ` <i class="known">known fault, ${esc(f.known)}: it does not fail the run</i>` : ""}</li>`,
              )
              .join("")}</ul>`
          : "";
      const wrong = p.findings.filter((f) => f.level !== "unproven");
      const open = p.findings.filter((f) => f.level === "unproven");
      const findings = `${wrong.length ? `<p class="head">Wrong:</p>${list(wrong, "wrong")}` : ""}${open.length ? `<p class="head">Not proven:</p>${list(open, "open")}` : ""}${
        p.proven?.length
          ? `<p class="head">Proven:</p><ul class="findings proven">${p.proven.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
          : ""
      }${
        p.once?.length
          ? `<p class="head">Seen once, and whole when the picture was read again at two other sizes (no fault):</p><ul class="findings once">${p.once.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
          : ""
      }${v === "green" ? `<p class="ok">Everything the check holds against this ${p.spec.id === FRAME_ROW.id ? "frame" : "page"} was proven.</p>` : ""}${p.buttons ? "" : `<p class="also">${NOT_PRESSED}</p>`}`;
      const frame =
        p.frame || p.frameOpen
          ? `<p class="also">The frame around this page: ${p.frame ?? 0} fault${p.frame === 1 ? "" : "s"}, ${p.frameOpen ?? 0} not proven. They are listed once, in <a href="#page-${FRAME_ROW.id}">the frame's row</a>, and are judged there, not here.</p>`
          : "";
      const pictures = p.captures
        .map((c) =>
          c.withheld !== undefined
            ? `<figure><p class="withheld">Picture withheld: ${esc(c.withheld)}.</p><figcaption>${c.second} s</figcaption></figure>`
            : `<figure><a href="${attr(c.picture)}"><img loading="lazy" src="${attr(c.picture)}" alt="${attr(p.spec.title)} after ${c.second} seconds"></a><figcaption>${c.second} s${c.at !== undefined && c.at - c.second >= 0.5 ? ` (taken at ${c.at} s)` : ""}</figcaption></figure>`,
        )
        .join("");
      const words = p.captures
        .map(
          (c) =>
            `<details><summary>Words of the whole window at ${c.second} s</summary><table class="words">${c.parts
              .map(
                (x) =>
                  `<tr><th>${esc(partName(x.part))}${x.drawing ? " (draw cut off)" : ""}</th><td>${x.words.map((w) => `<span>${esc(w)}</span>`).join(" ")}</td></tr>`,
              )
              .join(
                "",
              )}${(c.hidden ?? []).map((h) => `<tr><th>${esc(partName(h))}</th><td><i>hidden on this page by its layout</i></td></tr>`).join("")}</table></details>`,
        )
        .join("");
      const line = pageLine(p.spec.id);
      const should = line
        ? `<p class="should"><b>You should see</b> (content within ${line.within.content} s, complete within ${line.within.complete} s): ${esc(sentenceOf(line))} <span class="kind">True values: ${esc(line.truth)}</span></p>`
        : "";
      return `<section id="page-${attr(p.spec.id)}" class="row ${cls(v)}"><h2><span class="mark">${MARK[v]}</span> ${esc(p.spec.title)} <code>${esc(p.spec.go)}</code></h2>${findings}${frame}${should}<div class="pictures">${pictures}</div>${p.buttons ? buttonsSection(p.buttons) : ""}${words}</section>`;
    })
    .join("\n");
  const index = r.pages
    .map(
      (p) =>
        `<a class="${cls(rowVerdict(p))}" href="#page-${attr(p.spec.id)}">${esc(p.spec.title)}</a>`,
    )
    .join(" ");
  const truth = Object.entries(r.truth)
    .map(([k, v]) => `${esc(k)} ${v}`)
    .join(" · ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>FleetView window check</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px;background:#f6f6f4;color:#1c1c1c}
h1{margin:0 0 4px}h2{margin:0 0 8px;font-size:17px}code{font-size:12px;color:#666}
.sum{margin:0 0 6px}.index{margin:12px 0 20px;display:flex;flex-wrap:wrap;gap:6px}
.index a{padding:3px 9px;border-radius:4px;text-decoration:none;color:#fff}
.index a.red,.row.red .mark{background:#b3261e}.index a.green,.row.green .mark{background:#1e7d32}
.index a.not-proven,.row.not-proven .mark{background:#8a6100}.row.not-proven{border-color:#8a6100}
.head{margin:6px 0 2px;font-weight:600}.findings.proven{color:#1e7d32}.findings.open{color:#6b4c00}
.row{background:#fff;border-left:8px solid;padding:14px 16px;margin:0 0 16px;border-radius:4px}
.row.red{border-color:#b3261e}.row.green{border-color:#1e7d32}
.mark{color:#fff;padding:2px 8px;border-radius:3px;font-size:12px;vertical-align:middle}
.findings{margin:0 0 10px;padding-left:20px}.also{margin:0 0 10px;color:#555}.ok{margin:0 0 10px;color:#1e7d32}
.pictures{display:flex;gap:10px;flex-wrap:wrap}figure{margin:0}
.withheld{width:560px;max-width:100%;padding:40px 12px;border:1px dashed #b00;color:#b00;box-sizing:border-box}figure img{width:560px;max-width:100%;border:1px solid #ccc;display:block}figcaption{font-size:12px;color:#555}
details{margin-top:8px}.buttons h3{font-size:15px;margin:14px 0 4px}.press{border-left:4px solid #1e7d32;padding:2px 0 2px 10px}.press.bad-press{border-color:#b3261e}.press .mark{background:#1e7d32!important}.press.bad-press .mark{background:#b3261e!important}.press summary{cursor:pointer}.press p{margin:6px 0}.kind{color:#666}table.words{border-collapse:collapse;margin-top:6px}
table.words th{text-align:left;vertical-align:top;padding:3px 12px 3px 0;white-space:nowrap}
table.words td{padding:3px 0}table.words span{background:#eee;border-radius:3px;padding:0 4px;margin:1px;display:inline-block}
</style></head><body>
<h1>FleetView window check</h1>
<p class="sum"><b>${count.line}.</b> A row is green only when everything on it was proven: what it says by reading it, and its buttons by pressing them where the row lists them. A row without a list of buttons says that the page reads right, not that its controls work. Run ${esc(r.at)} on ${esc(r.machine)}, commit ${esc(r.commit)}. The real window, hidden, on a throwaway fleet: nothing here is from the real fleet.</p>
<p class="sum">Each page was recorded ${SECONDS.join(", ")} seconds after it was opened. fleetctl on the throwaway fleet says: ${truth || "nothing was read"}.</p>
<p class="sum">Not judged: ${NOT_JUDGED.map((n) => esc(n.why)).join(" ")}</p>
${selfSection(r)}
${inWindowSection(r)}
${
  r.held
    ? `<section class="held"><h2>Known faults</h2><p class="sum">${
        heldPasses(r.held)
          ? "Every fault in this run, and everything not proven, is named in the known-faults file, word for word, with an open Task: the run passes. The rows of those faults stay red."
          : `<b>The run fails:</b> ${r.held.fresh.length} fault${r.held.fresh.length === 1 ? "" : "s"} and ${r.held.unproven.length} thing${r.held.unproven.length === 1 ? "" : "s"} not proven are not in the known-faults file.`
      }${r.held.gone.length + r.held.bad.length ? ` ${r.held.gone.length} line${r.held.gone.length === 1 ? "" : "s"} of the file whose fault was not seen, ${r.held.bad.length} that excuse${r.held.bad.length === 1 ? "s" : ""} nothing.` : ""}</p><p class="sum">A line of the file names one page, one place, one exact text and an open Task.</p>${
        r.held.used.length
          ? `<p class="head">Excused in this run (still red in its row):</p><table class="words">${r.held.used.map((u) => `<tr><th>${esc(u.line.page)}</th><td>${esc(u.line.task)}, ${esc(partName(u.line.part))}: ${esc(u.line.text)}</td></tr>`).join("")}</table>`
          : `<p class="sum">No page is excused.</p>`
      }${
        r.held.gone.length
          ? `<p class="head">Listed, and not seen in this run: take the line out of the file.</p><ul class="findings wrong">${r.held.gone.map((g) => `<li>${esc(g.page)}, ${esc(g.task)}, ${esc(partName(g.part))}: ${esc(g.text)}</li>`).join("")}</ul>`
          : ""
      }${
        r.held.unproven.length
          ? `<p class="head">Not proven, and not in the file (${r.held.unproven.length}): each needs an expected value, a proof, or a line with an open Task.</p><ul class="findings open">${r.held.unproven.map((f) => `<li><a href="#page-${attr(f.page)}">${esc(f.page)}</a>: ${esc(f.text)}</li>`).join("")}</ul>`
          : ""
      }${
        r.held.bad.length
          ? `<p class="head">Lines that excuse nothing:</p><ul class="findings wrong">${r.held.bad.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`
          : ""
      }${
        r.held.fresh.length
          ? `<p class="head">New: not in the file.</p><ul class="findings wrong">${r.held.fresh.map((f) => `<li><a href="#page-${attr(f.page)}">${esc(f.page)}</a>: ${esc(f.text)}</li>`).join("")}</ul>`
          : ""
      }</section>`
    : ""
}
${r.notes?.length ? `<ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
<nav class="index">${index}</nav>
${rows}
</body></html>
`;
}
