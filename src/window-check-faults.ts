// `fleetctl window check` (task P30.SS2.SH1.T1): the check tested on itself, in the window. Each fault below is put into
// the throwaway copy of FleetView's own code (never into this checkout), one at a time; the window is opened again, the
// page is visited, and the check must turn the page red for that fault, with a finding it did not have before. A fault
// it does not see fails the run. These are the eight faults of the review of 427a6ade: the four the check missed
// then (PRs without rows, a text over another, a word cut without dots, two numbers that contradict each other) and
// four it found (another page, a page that never loads, a raw error, a wrong count).
import type { Finding } from "./window-check.ts";

export interface WindowFault {
  id: string;
  /** What the fault is, in the report's words. */
  what: string;
  /** The row (page id) that is visited with the fault in. */
  page: string;
  /** The file of the mod that is changed, and the one place in it: `find` is there exactly once. */
  file: string;
  find: string;
  put: string;
  /** The finding that must appear, red, and was not there without the fault. */
  rule: Finding["rule"];
  says: RegExp;
  /**
   * Why the check is not expected to see this fault yet. Such a fault is put in all the same, so that the report says
   * "not checked" for it at every run and nobody reads the table as covering it; it does not fail the run.
   */
  notChecked?: string;
}

export const WINDOW_FAULTS: WindowFault[] = [
  {
    id: "prs-no-rows",
    what: "the list of pull requests is drawn without its rows",
    page: "project-prs",
    file: "prs.js",
    find: "return v_flex().gap(4).children(s.rows.map((row) => {",
    put: "return v_flex().gap(4).children([].map((row) => {",
    rule: "content",
    says: /#12|Show the delivery date/,
  },
  {
    id: "text-over-text",
    what: "a text is drawn over another",
    page: "clipboard",
    file: "clipboard.js",
    find: ".child(div().h(T.lh.sm * 3).overflow_hidden()",
    put: ".child(div().h(T.lh.sm * 3).mt(-17).overflow_hidden()",
    rule: "picture",
    says: /lie over each other|cut off|does not show/,
  },
  {
    id: "cut-no-dots",
    what: "a text is cut by its box, with no dots",
    page: "clipboard",
    file: "clipboard.js",
    find: '.child(div().flex_1().min_w(0).text_size(T.text.sm).font_medium().truncate().child(c.title || "Untitled"))',
    put: '.child(div().flex_none().w(74).overflow_hidden().whitespace_nowrap().text_size(T.text.sm).font_medium().child(c.title || "Untitled")).child(div().flex_1())',
    rule: "picture",
    says: /cut off/,
  },
  {
    id: "numbers-contradict",
    what: "a total says 3 more Commanders than are listed under it",
    page: "topology",
    file: "topologyview.js",
    find: "c.commanders} commanders",
    put: "c.commanders + 3} commanders",
    rule: "count",
    says: /commanders" above/,
  },
  {
    id: "wrong-page",
    what: "Settings opens the Spend page",
    page: "settings",
    file: "lib.js",
    find: 'export const openSettings = () => setShared("mp.view", { kind: "settings" });',
    put: 'export const openSettings = () => setShared("mp.view", { kind: "spend" });',
    rule: "wrong page",
    says: /./,
  },
  {
    id: "never-loads",
    what: "the Bugs list stays grey bars for ever",
    page: "bugs",
    file: "bugsview.js",
    find: ".child(!B.at && !all.length ? div()",
    put: ".child(true ? div()",
    rule: "loading",
    says: /./,
  },
  {
    id: "raw-error",
    what: "a page shows a program's raw error",
    page: "clipboard",
    file: "clipboard.js",
    find: '.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(c.kind ?? "note"))',
    put: `.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(new TypeError("undefined is not an object (evaluating 'c.kind.name')"))))`,
    rule: "raw error",
    says: /TypeError/,
  },
  {
    id: "wrong-count",
    what: "the Machines page counts one machine more online than there is",
    page: "machines",
    file: "vmview.js",
    find: "machines · $\u007bonline} online",
    put: "machines · $\u007bonline + 1} online",
    rule: "count",
    says: /online/,
  },
  // The two faults the third review put in and the check called clean.
  {
    id: "prs-cut-title",
    what: 'a pull request\'s title is cut by its box to "Show the deli", with no dots',
    page: "project-prs",
    file: "prs.js",
    find: ".child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(row.title))",
    put: ".child(div().flex_none().w(98).overflow_hidden().whitespace_nowrap().text_size(T.text.sm).child(row.title)).child(div().flex_1())",
    rule: "picture",
    says: /cut off/,
  },
  {
    id: "dead-button",
    what: "the Refresh button of the pull requests page does nothing",
    page: "project-prs",
    file: "prs.js",
    find: "(_e, cx) => { loadPrs(cx, p); cx.notify(); }, { small: true })))",
    put: "() => {}, { small: true })))",
    rule: "content",
    says: /button/,
    notChecked:
      "the check presses no button, so a button that does nothing is not seen: a later stage must press every control",
  },
  // The Dashboard's rows, whose own two lines were once taken for this (task P30.SS2.SH1.T23): a true one must be seen.
  {
    id: "dashboard-text-over-text",
    what: "another text is drawn over the last line of every row on the Dashboard",
    page: "dashboard",
    file: "dashboard.js",
    find: ".child(div().w_full().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(t.muted).child(r.text)))\n    .when(r.prio",
    put: '.child(div().w_full().min_w(0).text_size(T.text.sm).text_color(t.muted).child(div().whitespace_normal().child(r.text)).child(div().mt(-12).child("Spent this week and this month"))))\n    .when(r.prio',
    rule: "picture",
    says: /lie over each other/,
  },
];

/** The file's text with the fault in; or why it cannot be put in (the place is gone, or there twice). */
export function putFault(
  text: string,
  f: WindowFault,
): string | { no: string } {
  const n = text.split(f.find).length - 1;
  if (n !== 1)
    return {
      no: `${f.file} holds the place of the fault "${f.id}" ${n} times, not once: the window's code changed, and the fault must be written again`,
    };
  return text.replace(f.find, () => f.put);
}

/** Whether the check saw the fault: a red finding of the fault's rule that the unbroken page did not have. */
export function sawFault(
  f: WindowFault,
  before: Finding[],
  after: Finding[],
): Finding | undefined {
  const had = new Set(
    before
      .filter((x) => x.level !== "unproven")
      .map((x) => `${x.rule}|${x.text}`),
  );
  return after.find(
    (x) =>
      x.level !== "unproven" &&
      x.rule === f.rule &&
      f.says.test(x.text) &&
      !had.has(`${x.rule}|${x.text}`),
  );
}
