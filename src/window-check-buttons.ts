// `fleetctl window check` presses every button (task P30.SS2.SH1.T2, ticket G2 of the FleetView fix plan): the written
// expectation of each control, and what is held against it once it was pressed.
//
// The window says every control it draws, by name (mods/fleet-view/press.js): a button, a menu, a menu item, a field,
// the keys a part listens to. Each needs a line in RULES below: what it is, and what a person should see after pressing
// it. A control that is drawn and has no line is a fault, so a new button cannot be added without one. A line whose
// control is on no picture of its page is said too: it is out of date.
//
// `*` in a name stands for any text: the rows of a list have one line together, the first is pressed and the report
// says how many there are of the kind (`each` presses all of them). A line may instead say why its control is not
// pressed (`skip`): it is then in the report as not pressed, never as right.
// Standard library only.
import { siblingsOf } from "./plan-order.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import type { Capture, Finding, Part } from "./window-check.ts";

/** One control as the window says it. */
export interface Control {
  kind: string;
  name: string;
  label?: string;
  tip?: string;
  /** What stands in a field. */
  value?: string;
  /** Its colours: a choice that is made is often only told by them. */
  look?: string;
}

/** A press: on which part, which control, and what is typed in it or which key it gets. */
export interface Step {
  /** The part of the window; WINDOW for a command of the window itself, for what no control on the page leads to. */
  part: string;
  name: string;
  /** What stands on it, in part, where its name goes by its place. */
  label?: string;
  text?: string;
  key?: string;
  /** Seconds before the next press. */
  wait?: number;
  /**
   * The window is looked at so many times before the next press: a hidden window reads and draws what this press asked
   * for only while it is drawn (the rows of a level that was opened, task P31.SS1.SH1.T37).
   */
  looks?: number;
  /** Passed over where it is not there: the page may stand that way already. */
  maybe?: boolean;
  /** The pointer is put on it and nothing is pressed: some buttons are there only under the pointer. */
  hover?: boolean;
  /** Passed over where this control is on the same part already: a second press would undo what is wanted. */
  unless?: string;
  /** Said in the run's notes when this step was needed: it goes round something the window does wrong. */
  note?: string;
}

/** What must hold after the press. Everything given must hold. */
export interface After {
  /** The page that must be open: the start of the window's own name for it ("bugs", "project/agent"). */
  page?: string;
  /** A part that must be there now (a dialog: "form"), and one that must have gone. */
  opens?: string;
  closes?: string;
  /** One of Herdr's own menus that must be open (the mod's name: "menu", "new-menu"). */
  overlay?: string;
  /** Texts that must be in the window, and texts that must not be; in `at`, else anywhere. A text matches in part. */
  shows?: string[];
  lacks?: string[];
  at?: string;
  /** The part must look different from before: its words, its marks or its controls. */
  changes?: string;
  /** The part must look as before: a choice that is already made. */
  same?: string;
  /**
   * A line of the plan must have moved so in the plan file. The view is not judged: two moves inside one minute leave
   * the same "Place saved at …", and the line may be folded away (task P32.SS1.SH2.T55).
   */
  moves?: Way;
  /** What must have been handed to the browser or the clipboard. The check writes it down and lets nothing out. */
  out?: string;
  /** fleetctl on the throwaway fleet must say this: its answer has one text and lacks another. */
  fleetctl?: {
    args: string[];
    at?: "shop" | "docs" | "site";
    has?: string;
    lacks?: string;
  };
}

export type Way = "up" | "down" | "top";

/** The items of each made-up plan a line may be moved in, as their files held them before and after a press. */
export interface Plans {
  before: PlanItem[][];
  after: PlanItem[][];
}

export interface ButtonRule {
  /** The page's id (src/window-check-pages.ts), or "frame" for what stands around every page. */
  page: string;
  /** The part of the window: "view", "header", "sidebar", "form" (a dialog), "status". */
  part: string;
  /** The control's name, with `*` for any text. */
  name: string;
  /** What stands on it, in part: for rows whose names begin like the page's own buttons. */
  label?: string;
  /** What it is, and what a person should see after pressing it. */
  what: string;
  see: string;
  after?: After;
  /** Pressed before it, to bring it on the screen (the button that opens its dialog). */
  first?: Step[];
  text?: string;
  key?: string;
  /** Seconds to wait before the second picture. Default: SETTLE. */
  wait?: number;
  /** Press each control of the kind, not only the first. */
  each?: boolean;
  /** Why it is not pressed. */
  skip?: string;
  /** The check's window never draws it (skip says why): it is not looked for. */
  notDrawn?: boolean;
  /** The platform on which the app draws no such control: there it is not looked for. */
  absentOn?: NodeJS.Platform;
  /** Pressed after the others of its page, the higher the later: it uses itself up, or leaves something open. */
  late?: number;
}

/** The part of a step that runs a command of the window. */
export const WINDOW = "window";

/** The app's dialogs (OVERLAY_ROLES in mods/fleet-view/views.js): the check closes them before each press. */
export const DIALOGS = [
  "form",
  "palette",
  "pmenu",
  "termpeek",
  "termshell",
  "waste",
  "tour",
  "ticketsplit",
  "planetsplit",
];

/** Seconds after a press at which the window is recorded. */
export const SETTLE = 1;

/** What came of one press. */
export interface Pressed {
  rule: ButtonRule;
  control: Control;
  before?: Capture;
  after?: Capture;
  /** What the press would have done outside the window. */
  out: { url?: string; clipboard?: string }[];
  /** What is wrong. Empty: it did what is written. */
  wrong: string[];
}

export interface ButtonsRow {
  pressed: Pressed[];
  /** Controls with a line that says why they are not pressed, and how many there are of each kind. */
  skipped: { rule: ButtonRule; control: Control }[];
  /** Further controls of a kind of which one was pressed. */
  alike: Map<ButtonRule, number>;
  /** Drawn, and no line for them: each is a fault. */
  unwritten: { part: string; control: Control }[];
  /** Lines whose control was on no picture. */
  notSeen: ButtonRule[];
}

const roleOf = (part: string) => part.split(" ")[0] as string;
const patterns = new Map<string, RegExp>();
/** Whether a control's name is the one written, `*` standing for any text. */
export function named(pattern: string, name: string): boolean {
  let re = patterns.get(pattern);
  if (re === undefined) {
    re = new RegExp(
      `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[\\s\\S]*")}$`,
    );
    patterns.set(pattern, re);
  }
  return re.test(name);
}

/** One page with three tabs: a press on one leads to the others, whose controls have their lines there. */
const ARTIFACTS = new Set(["artifacts", "plan-tree", "plan-map"]);
const OVERVIEWS = new Set(["project-overview", "chat"]);
const sisters = (a: string, b: string) =>
  [ARTIFACTS, OVERVIEWS].some((f) => f.has(a) && f.has(b));
/** The line for a control on a page: the page's own first, then the frame's. */
export function ruleFor(
  page: string,
  part: string,
  control: Control,
  rules: ButtonRule[] = RULES,
): ButtonRule | undefined {
  const fits = (r: ButtonRule) =>
    r.part === roleOf(part) &&
    named(r.name, control.name) &&
    (r.label === undefined || Boolean(control.label?.includes(r.label)));
  return (
    rules.find((r) => r.page === page && fits(r)) ??
    rules.find((r) => sisters(page, r.page) && fits(r)) ??
    rules.find((r) => r.page === "frame" && fits(r))
  );
}

/**
 * Whether this line's press may go to this control: it is the control's line, or the control's line is its namesake.
 * Lines of one name differ only in what is pressed before (the dialog a "mp-f-ok" stands in), so the first of them
 * would otherwise have the button for all.
 */
export function takes(
  rule: ButtonRule,
  page: string,
  part: string,
  control: Control,
): boolean {
  const r = ruleFor(page, part, control);
  return (
    r !== undefined &&
    r.page === rule.page &&
    r.part === rule.part &&
    r.name === rule.name &&
    r.label === rule.label
  );
}

/**
 * What puts the chat back to the team's own lines, as the full-width chat is checked (task P31.SS1.SH1.T11): the × of
 * "→ First Mate" (or the Orchestrator) over it, and the × of an agent's filter. On the ROG (30 Dec 2026) a press before
 * had left the First Mate's conversation open, which the page rightly showed, and the team's line was not there.
 */
export const CHAT_BACKS = ["mp-chat-fm", "mp-chat-filter"];
export function chatBacks(parts: Part[]): { part: "chat"; name: string }[] {
  return CHAT_BACKS.filter(
    (name) => findAll(parts, { part: "chat", name }).length > 0,
  ).map((name) => ({ part: "chat" as const, name }));
}

/** The first control on these parts a step names. */
export function findControl(
  parts: Part[],
  step: { part: string; name: string },
): Control | undefined {
  return findAll(parts, step)[0];
}
export function findAll(
  parts: Part[],
  step: { part: string; name: string; label?: string },
): Control[] {
  const { label } = step;
  return parts
    .filter((p) => roleOf(p.part) === step.part)
    .flatMap((p) => p.controls ?? [])
    .filter(
      (c) =>
        named(step.name, c.name) &&
        (label === undefined || Boolean(c.label?.includes(label))),
    );
}

/**
 * The controls of these pictures that have no line, each once. A part the layout hides is on no picture. `own` is the
 * window's name for the page itself: a press may lead to another page, whose buttons are its own row's.
 */
export function unwritten(
  page: string,
  shots: Capture[],
  rules: ButtonRule[] = RULES,
  own?: string,
): { part: string; control: Control }[] {
  const out = new Map<string, { part: string; control: Control }>();
  for (const c of shots)
    for (const p of c.parts) {
      if (c.hidden?.includes(roleOf(p.part))) continue;
      if (roleOf(p.part) === "view" && own !== undefined && p.part !== own)
        continue;
      for (const control of p.controls ?? [])
        if (ruleFor(page, p.part, control, rules) === undefined)
          out.set(`${roleOf(p.part)}|${control.name}`, {
            part: p.part,
            control,
          });
    }
  return [...out.values()];
}

const wordsIn = (c: Capture, role?: string) =>
  c.parts
    .filter(
      (p) =>
        (role === undefined || roleOf(p.part) === role) &&
        !c.hidden?.includes(roleOf(p.part)),
    )
    .flatMap((p) => p.words);
// The times of day a page shows move on by themselves: a button that did nothing passed when one did ("Mac 21:19:45").
const CLOCK = /\b\d{1,2}:\d\d(?::\d\d)?\b/g;
const look = (c: Capture, role: string) =>
  JSON.stringify(
    c.parts
      .filter((p) => roleOf(p.part) === role)
      .map((p) => [
        p.part,
        p.words,
        p.marks ?? [],
        (p.controls ?? []).map(({ look: _colours, ...c }) => c),
      ]),
  ).replace(CLOCK, "#");
const pageOf = (c: Capture) =>
  c.parts.find((p) => p.part.startsWith("view "))?.part.slice(5);
const holds = (words: string[], text: string) =>
  words.some((w) => w.includes(text)) || words.join(" ").includes(text);

/** The line a move is of: the one the menu was opened on, else the one whose panel is on the view. */
function movedLine(rule: ButtonRule, before: Capture): string | undefined {
  const opened = [...(rule.first ?? [])]
    .reverse()
    .find((s) => s.name.startsWith("right:"));
  if (opened !== undefined) return /P\d+(\.[A-Z]+\d+)*$/.exec(opened.name)?.[0];
  return before.parts
    .flatMap((p) => p.controls ?? [])
    .map((c) => /-panel-prio-(P\d+(\.[A-Z]+\d+)*)$/.exec(c.name)?.[1])
    .find((id) => id !== undefined);
}

/** Where a line stands among its own, as the page lists them: what is done below what is not. */
function placeOf(items: PlanItem[], id: string) {
  const item = items.find((i) => i.id === id);
  if (item === undefined) return undefined;
  const own = siblingsOf({ items } as Plan, item).filter(
    (i) => (i.status === "done") === (item.status === "done"),
  );
  return own.findIndex((i) => i.id === id) + 1;
}

/**
 * What is wrong with a move. Ids stand in more than one plan: the move is in the one where the line's place changed.
 * The way is judged, not one exact place: the page may list a Ship's decisions between its Tasks where the file has
 * them after, and then one step on the page passes several lines of the file.
 */
function judgeMove(way: Way, line: string, plans: Plans): string[] {
  const held = plans.before.flatMap((items, n) => {
    const was = placeOf(items, line);
    const is = placeOf(plans.after[n] ?? [], line);
    return was && is ? [{ was, is }] : [];
  });
  if (held.length === 0) return [`no plan file holds ${line}`];
  const moved = held.filter(({ was, is }) => was !== is);
  if (moved.length === 0)
    return [`the order of the plan did not change for ${line}`];
  const right = (was: number, is: number) =>
    ({ up: is < was, down: is > was, top: is === 1 })[way];
  return moved
    .filter(({ was, is }) => !right(was, is))
    .map(
      ({ was, is }) =>
        `${line} went from place ${was} to place ${is}, which is not "${way}"`,
    );
}

/** What is wrong after a press, held against its line. Empty: a person would have seen what is written. */
export function judgePress(
  rule: ButtonRule,
  before: Capture,
  after: Capture,
  out: { url?: string; clipboard?: string }[] = [],
  answer?: string,
  pressed: string = rule.name,
  plans?: Plans,
): string[] {
  const wrong: string[] = [];
  const a = rule.after ?? {};
  if (a.page !== undefined) {
    const now = pageOf(after);
    if (now !== a.page && !now?.startsWith(`${a.page}/`))
      wrong.push(
        `the page ${a.page} did not open: the window shows ${now ?? "no page"}`,
      );
  }
  const there = (c: Capture, role: string) =>
    c.parts.some((p) => roleOf(p.part) === role);
  if (a.opens !== undefined && !there(after, a.opens))
    wrong.push(`the ${a.opens} did not open`);
  if (a.closes !== undefined && there(after, a.closes))
    wrong.push(`the ${a.closes} is still open`);
  if (a.overlay !== undefined && !after.overlays?.includes(a.overlay))
    wrong.push(`Herdr's ${a.overlay} did not open`);
  // What was typed must stand in the field.
  if (rule.text !== undefined && a.closes === undefined) {
    const now = findControl(after.parts, rule)?.value ?? "";
    if (!now.includes(rule.text))
      wrong.push(`the field does not hold "${rule.text}": it holds "${now}"`);
  }
  const words = wordsIn(after, a.at);
  for (const t of a.shows ?? [])
    if (!holds(words, t)) wrong.push(`"${t}" is not shown after the press`);
  for (const t of a.lacks ?? [])
    if (holds(words, t)) wrong.push(`"${t}" is still shown after the press`);
  // A key moves a mark, and the mark is a line's colour.
  const marks = (c: Capture) =>
    JSON.stringify(
      c.parts
        .filter((p) => roleOf(p.part) === a.changes)
        .map((p) => (p.controls ?? []).map((x) => x.look)),
    );
  // A choice that lights up has changed, also when every word stays as it was.
  const lit = (c: Capture) =>
    findControl(c.parts, { part: rule.part, name: pressed })?.look;
  if (
    a.changes !== undefined &&
    look(before, a.changes) === look(after, a.changes) &&
    lit(before) === lit(after) &&
    !(/^keys?:/.test(rule.name) && marks(before) !== marks(after))
  )
    wrong.push(`nothing changed on the ${a.changes}`);
  if (a.same !== undefined && look(before, a.same) !== look(after, a.same))
    wrong.push(`the ${a.same} changed, and it should not have`);
  if (a.moves !== undefined) {
    const line = movedLine(rule, before);
    if (line === undefined) wrong.push("which line was to move is not known");
    else if (plans === undefined) wrong.push("the plan file was not read");
    else wrong.push(...judgeMove(a.moves, line, plans));
  }
  if (a.out !== undefined) {
    const want = a.out;
    if (!out.some((o) => (o.url ?? o.clipboard ?? "").includes(want)))
      wrong.push(
        `"${want}" was not handed to the browser or the clipboard${out.length ? `: ${JSON.stringify(out)}` : ""}`,
      );
  }
  if (a.fleetctl !== undefined) {
    const f = a.fleetctl;
    const said = `fleetctl ${f.args.join(" ")}`;
    if (answer === undefined) wrong.push(`${said} was not asked`);
    else {
      if (f.has !== undefined && !answer.includes(f.has))
        wrong.push(`${said} does not say "${f.has}"`);
      if (f.lacks !== undefined && answer.includes(f.lacks))
        wrong.push(`${said} still says "${f.lacks}"`);
    }
  }
  return wrong;
}

/** The page's row gets these: a press that did not do what is written, a control with no line, a line with no control. */
export function buttonFindings(row: ButtonsRow): Finding[] {
  const called = (c: Control) => {
    const more = c.label || c.tip?.split("\n")[0];
    return `${c.kind} "${c.name}"${more && more !== c.name ? ` (${more})` : ""}`;
  };
  return [
    ...row.unwritten.map(
      ({ part, control }): Finding => ({
        rule: "button",
        second: 0,
        part,
        text: `the ${called(control)} has no written expectation`,
      }),
    ),
    ...row.pressed.flatMap((p) =>
      p.wrong.map(
        (w): Finding => ({
          rule: "button",
          second: 0,
          part: p.rule.part,
          // By its line, not by what stands on it: a control's own name may hold a time, and its label a count.
          text: `"${p.rule.name}" (${p.rule.what}) was pressed: ${w}`,
          detail: `the ${called(p.control)}`,
        }),
      ),
    ),
    ...row.notSeen.map(
      (r): Finding => ({
        rule: "button",
        second: 0,
        part: r.part,
        text: notSeenText(r),
        level: "unproven",
      }),
    ),
  ];
}

/** What is said of a line whose control was on no picture. The landing gate knows the button by it. */
export const notSeenText = (r: Pick<ButtonRule, "name" | "what">): string =>
  `"${r.name}" (${r.what}) has a written expectation and was not on the page, so it was not pressed`;

/** The rows of one page that several runs pressed a share of each, as one row. */
export function joinButtons(rows: ButtonsRow[]): ButtonsRow {
  const out: ButtonsRow = {
    pressed: rows.flatMap((r) => r.pressed),
    skipped: [],
    alike: new Map(),
    unwritten: [],
    notSeen: [],
  };
  const had = new Set<string>();
  for (const r of rows) {
    for (const [rule, n] of r.alike)
      out.alike.set(rule, Math.max(n, out.alike.get(rule) ?? 0));
    for (const s of r.skipped)
      if (!out.skipped.some((x) => x.rule === s.rule)) out.skipped.push(s);
    for (const u of r.unwritten) {
      const key = `${roleOf(u.part)}|${u.control.name}`;
      if (!had.has(key)) out.unwritten.push(u);
      had.add(key);
    }
  }
  // A line that is not pressed was looked for in every share: it was on no picture only when none of them saw it.
  const skippedIn = new Set(out.skipped.map((s) => s.rule));
  for (const r of rows)
    for (const rule of r.notSeen)
      if (!skippedIn.has(rule) && !out.notSeen.includes(rule))
        out.notSeen.push(rule);
  return out;
}

/** A rule needs a sentence of what should be seen, and either what must hold after the press or why it is not pressed. */
export function badRules(rules: ButtonRule[] = RULES): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rules) {
    const id = `${r.page}, ${r.part}: ${r.name}`;
    const key = `${id}|${r.label ?? ""}|${r.text ?? ""}|${r.key ?? ""}|${JSON.stringify(r.first ?? [])}`;
    if (seen.has(key)) out.push(`${id} is written twice`);
    seen.add(key);
    if (!/\S/.test(r.what) || !/\S/.test(r.see))
      out.push(`${id} does not say what it is and what should be seen`);
    if (r.skip === undefined && Object.keys(r.after ?? {}).length === 0)
      out.push(`${id} is pressed and nothing is held against it`);
    // A name that is only `*` would excuse every new button of the part.
    if (r.name.replaceAll("*", "").length < 3)
      out.push(`${id} is too wide: it would cover a button nobody wrote down`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The lines. The names are the ids the pages give their controls; `*` stands for the part of an id that names a row.
// They are pressed in the order written, on the same window: a line that changes something for good (a decision
// answered) stands after those that need it as it was.

type More = Partial<ButtonRule>;
const on =
  (page: string) =>
  (
    part: string,
    name: string,
    what: string,
    see: string,
    after: After,
    more: More = {},
  ): ButtonRule => ({ page, part, name, what, see, after, ...more });
/**
 * The words of the app that differ by the system the check runs on: what it calls this computer (lib.js
 * `thisMachineShort`) and the key written in the bottom line (lcars.js).
 */
export const wordsOn = (platform: NodeJS.Platform) => ({
  computer:
    platform === "win32" ? "PC" : platform === "darwin" ? "Mac" : "Linux",
  paletteKey: platform === "darwin" ? "⌘" : "CTRL",
});
const WORDS = wordsOn(process.platform);
const at = (part: string, name: string, more: Partial<Step> = {}): Step => ({
  part,
  name,
  ...more,
});

/** Lines that differ in their names only: [name, what it is, what is seen, what is pressed first, what must hold]. */
type Short = [string, string, string, Step[]?, After?];
const many = (page: string, part: string, lines: Short[]): ButtonRule[] =>
  lines.map(([name, what, see, first, after]) =>
    on(page)(
      part,
      name,
      what,
      see,
      after ?? { changes: part },
      first ? { first } : {},
    ),
  );
/**
 * The refused steps of the made-up fleet (task P31.SS1.SH1.T27): what the two stand-in agents' terminals show, one on
 * this machine and one on the second (dev/window-check.ts). A press on "Show its terminal" must show them.
 */
export const REFUSED_STEP = {
  here: "git push --force origin main",
  away: "rm -rf release-cache",
  said: "Permission for this action was denied.",
};
/** The decisions of the made-up fleet (dev/window-check.ts), less the two about a refused step. */
const ASK_STAGING = "Deploy to staging on every merge, or once an hour?";
const ASK_EMAIL = "Where should the empty email be caught?";
const ASK_SITE = "Keep the old home page for a week?";
const OWN_WORDS = "None of these: use my own words below";
const MY_OWN = "field:Leave empty to go with the option chosen above";
const decide = (id: string) => at("view", `mp-dec-b-${id}`);
const EMAIL = decide("sdsample-shop-P1.SS1.SH1.T2.D1");

const decisions = on("decisions");
const DECISIONS: ButtonRule[] = [
  decisions(
    "view",
    "mp-dec-fleet-local",
    'The fleet choice "This fleet"',
    "Only this computer's decisions are listed, and a line says how many of other machines are hidden.",
    { at: "view", shows: [ASK_EMAIL], lacks: [ASK_SITE] },
  ),
  decisions(
    "view",
    "mp-dec-hidden",
    "The line that says how many decisions of other machines are hidden",
    "Every machine's decisions are listed again and the line is gone.",
    { at: "view", shows: [ASK_EMAIL, ASK_SITE] },
    { first: [at("view", "mp-dec-fleet-local")] },
  ),
  decisions(
    "view",
    "mp-dec-fleet-sample-pc",
    "The fleet choice of the second machine",
    "Only that machine's decision is listed.",
    { at: "view", shows: [ASK_SITE], lacks: [ASK_EMAIL] },
  ),
  decisions(
    "view",
    "mp-dec-fleet-all",
    'The fleet choice "All fleets"',
    "The decisions of both machines are listed.",
    { at: "view", shows: [ASK_EMAIL, ASK_SITE] },
    { first: [at("view", "mp-dec-fleet-sample-pc")] },
  ),
  decisions(
    "view",
    "mp-dec-tab-prompts",
    'The tab "Prompts"',
    "The list of permission prompts: none waits, and the page says so.",
    {
      at: "view",
      shows: ["No permission prompt waits on you."],
      lacks: [ASK_EMAIL],
    },
  ),
  decisions(
    "view",
    "mp-dec-tab-decisions",
    'The tab "Decisions"',
    "The list of decisions.",
    { at: "view", shows: [ASK_EMAIL, ASK_SITE] },
    { first: [at("view", "mp-dec-tab-prompts")] },
  ),
  decisions(
    "view",
    "mp-dec-whose-others",
    '"Held by other levels"',
    "What other levels hold: nothing here, and the page says so.",
    {
      at: "view",
      shows: ["No other level holds a question here."],
      lacks: [ASK_EMAIL],
    },
  ),
  decisions(
    "view",
    "mp-dec-whose-mine",
    '"Waiting on me"',
    "The decisions that wait for the owner.",
    { at: "view", shows: [ASK_EMAIL, ASK_SITE] },
    { first: [at("view", "mp-dec-whose-others")] },
  ),
  decisions(
    "view",
    "mp-dec-c-sdsample-shop",
    "The choice of one project",
    "Only that project's decisions.",
    { at: "view", shows: [ASK_EMAIL], lacks: [ASK_SITE] },
  ),
  decisions(
    "view",
    "mp-dec-c-sdsample-site",
    "The choice of the other machine's project",
    "Only that project's decision.",
    { at: "view", shows: [ASK_SITE], lacks: [ASK_EMAIL] },
  ),
  decisions(
    "view",
    "mp-dec-c-all",
    '"All spacedocks"',
    "The decisions of every project.",
    { at: "view", shows: [ASK_EMAIL, ASK_SITE] },
    { first: [at("view", "mp-dec-c-sdsample-site")] },
  ),
  decisions(
    "view",
    "mp-dec-more",
    '"Read older answers" under the answered decisions, or "Try again"',
    "It says Reading… while older answers are read, then they are listed too.",
    { changes: "view" },
    {
      skip: "no decision of the check's made-up fleet is answered, so there are no older ones to read; test/p39-decisions.test.ts presses for them",
      notDrawn: true,
    },
  ),
  decisions(
    "view",
    "right:mp-sel-*-title-w",
    "The question of a decision, pressed with the right button",
    'A small menu with "Copy".',
    { at: "view", changes: "view", shows: ["Copy"] },
    { each: true },
  ),
  decisions(
    "view",
    "right:mp-sel-*",
    "Any other text of a decision, pressed with the right button",
    'A small menu with "Copy".',
    { at: "view", changes: "view", shows: ["Copy"] },
    { each: true },
  ),
  decisions(
    "view",
    "mp-sel-*-m-copy",
    '"Copy" in that menu',
    "The text is on the clipboard and a notice says so.",
    { out: ASK_STAGING, lacks: [] },
    // The Deploy question's own: the question about a refused step stands above it.
    {
      first: [
        at("view", "right:mp-sel-sdsample-shop-P1.SS2.SH1.T1.D1-title-w"),
      ],
    },
  ),
  // Task P31.SS1.SH1.T27. Pressed before the others of the page: a recorded answer takes its question off the page.
  // The stand-in agent carries no placement labels, so no tab is made for it and its terminal opens over the page. A
  // dispatched agent gets a tab, which would stay in the window for the rest of the run.
  decisions(
    "view",
    "mp-dec-term-sdsample-shop-*",
    '"Show its terminal" on a refused step of this machine',
    "That agent's terminal opens, at the refused lines.",
    { opens: "termpeek", at: "termpeek", shows: [REFUSED_STEP.here] },
    { wait: 10, late: -2 },
  ),
  decisions(
    "termpeek",
    "fv-tp-typed-again",
    '"Connect again" over a terminal that could not be connected',
    "The terminal stays open and is tried again.",
    { opens: "termpeek" },
    { first: [at("view", "mp-dec-term-sdsample-site-*")], late: -1 },
  ),
  decisions(
    "view",
    "mp-dec-term-sdsample-site-*",
    '"Show its terminal" on a refused step of another machine',
    "That agent's terminal opens over the page, at the refused lines.",
    { opens: "termpeek", at: "termpeek", shows: [REFUSED_STEP.away] },
    { wait: 10, late: -1 },
  ),
  decisions(
    "view",
    "mp-dec-b-*",
    '"Decide" on a decision',
    "A dialog with the question, its options, and Record decision.",
    { opens: "form", at: "form", shows: ["Record decision"] },
    { each: true },
  ),
  decisions(
    "form",
    "mp-f-dd-choice",
    "The list of options in the dialog",
    "It opens and shows every option and the choice of own words.",
    {
      at: "form",
      shows: ["On the server only", "In the form only", OWN_WORDS],
      changes: "form",
    },
    { first: [EMAIL] },
  ),
  decisions(
    "form",
    "mp-f-dd-choice-*",
    "One option of the list",
    "The list closes and the option stands in the field.",
    { opens: "form", changes: "form" },
    { first: [EMAIL, at("form", "mp-f-dd-choice")], each: true },
  ),
  decisions(
    "form",
    "right:mp-sel-*",
    "A text of the dialog, pressed with the right button",
    'A small menu with "Copy".',
    { at: "form", changes: "form", shows: ["Copy"] },
    { first: [EMAIL] },
  ),
  decisions(
    "form",
    "mp-sel-*-m-copy",
    '"Copy" in that menu',
    "The question is on the clipboard and a notice says so.",
    { out: ASK_EMAIL },
    { first: [EMAIL, at("form", "right:mp-sel-*")] },
  ),
  decisions(
    "form",
    MY_OWN,
    "The field for own words",
    "The words stand in the field.",
    { opens: "form" },
    { first: [EMAIL], text: "Catch it in both, and test it." },
  ),
  decisions(
    "form",
    "keys:mp-form",
    "The Escape key in the dialog",
    "The dialog closes; nothing is recorded.",
    {
      closes: "form",
      fleetctl: { args: ["hold", "list", "--json"], has: ASK_EMAIL },
    },
    { first: [EMAIL], key: "escape" },
  ),
  decisions(
    "form",
    "mp-f-cancel",
    '"Cancel" in the dialog',
    "The dialog closes; nothing is recorded.",
    {
      closes: "form",
      fleetctl: { args: ["hold", "list", "--json"], has: ASK_EMAIL },
    },
    { first: [EMAIL] },
  ),
  decisions(
    "form",
    "mp-f-ok",
    '"Record decision", with the recommended option',
    "The dialog closes and the decision is shown as answered, with the option and the day; fleetctl no longer lists it as open.",
    {
      closes: "form",
      at: "view",
      shows: ["Decided by the Fleet Admiral", "1 decided"],
      fleetctl: { args: ["hold", "list", "--json"], lacks: ASK_EMAIL },
    },
    { first: [EMAIL], wait: 12 },
  ),
  decisions(
    "form",
    "mp-f-ok",
    '"Record decision" for a decision of the second machine, with own words',
    "The dialog closes and the decision is shown as answered; fleetctl on that machine no longer lists it as open.",
    {
      closes: "form",
      at: "view",
      shows: ["Two weeks, then take it down."],
      fleetctl: {
        args: ["hold", "list", "--json"],
        at: "site",
        lacks: ASK_SITE,
      },
    },
    {
      first: [
        decide("sdsample-site-*"),
        at("form", "mp-f-dd-choice"),
        at("form", "mp-f-dd-choice-__custom"),
        at("form", MY_OWN, { text: "Two weeks, then take it down." }),
      ],
      wait: 15,
    },
  ),
];

/** What stands around every page. Pressed once in a run, on a project's page (the chat and the side list are open there). */
const frame = on("frame");
const opens = (id: string, title: string, page: string) =>
  frame("sidebar", `mp-act-${id}`, `The icon "${title}"`, `The page opens.`, {
    page,
  });
const agents = at("sidebar", "mp-act-agents");
/** On a page of the whole width the chat is a strip at the right, and the side list a narrow bar. */
const wide = at("sidebar", "mp-act-decisions");
/** Texts of the made-up fleet that say which list or page is there. */
/** The box for a program's path, by the name the window gives it (form.js: the placeholder of this kind of computer). */
const PROGRAM_BOX =
  process.platform === "win32"
    ? "C:\\Program Files\\App\\app.exe"
    : "/Applications/App.app";
const TEAM_ASKED = "When will the delivery date show on the order page?";
const SHOP_AGENT = "cmd-p1.ss1.sh1.t3";
/** The agent of a finished Task of the sample plan: its terminal is gone. */
const ENDED_AGENT = "cmd-p1.ss1.sh1.t1";
/**
 * Its own page, on which the chat shows its box. No list of the project names it any more (a finished Task's agent is
 * history, mods/fleet-view/lib.js isListed), so it is opened by the window's command.
 */
const endedBox: Step = {
  part: WINDOW,
  name: `fleet-view.go-agent:sample-shop|${ENDED_AGENT}`,
};
const asksInChat = [
  at("sidebar", "mp-tr-p:local:sample-shop"),
  at("chat", "mp-cs-cmd-p1.ss2.sh1.t1"),
];
const palette = at("sidebar", "mp-search-k");
const EDITOR =
  "it starts the editor of the person using this computer in a terminal, with their own files: no picture of it may be taken";
const BROWSER =
  "it opens the browser or the Finder of the person using this computer: the window finds the system's own program, not the run's stand-in";
/**
 * After a tour the side list now and then comes back narrower than it was, and the "Tour" button has no room beside the
 * name. Folded and unfolded, the list has its full width again.
 */
const TOUR_BUTTON = "mp-tutorial";
const TOUR = [
  at("lights", "mp-collapse-left", {
    maybe: true,
    unless: TOUR_BUTTON,
    note: 'the side list came back narrower after a tour, with no room for "Tour": folded and unfolded',
  }),
  at("lights", "mp-logo-rail", { maybe: true, unless: TOUR_BUTTON }),
  at("lights", TOUR_BUTTON),
];
const UNDER_TOUR =
  "it is there only during the tour, whose dark cover takes every press";
const ONE_ASK =
  "the made-up fleet asks one question, and Approve takes it away";
const OUTSIDE = "it writes to the pull request on its own site";
const AGENT =
  "it starts a real agent on the account of the person using this computer";

// ---- the dialogs that open from the frame: a new Task, a new agent, the project's name
const newTask = at("header", "mp-h-task");
const newAgent = at("header", "mp-h-agent");
const rename = [at("header", "mp-h-more"), at("pmenu", "mp-pm-rename")];
const TITLE = "field:Deploy API to staging";
const form = (
  name: string,
  what: string,
  see: string,
  after: After,
  more: More = {},
) => frame("form", name, what, see, after, { first: [newTask], ...more });
const by = (icon: string, button: string) => [
  at("sidebar", `mp-act-${icon}`),
  at("header", button),
];
const newBug = by("bugs", "mp-h-bug");
const newClip = by("clipboard", "mp-h-clip");
const newSecret = by("tokens", "mp-h-secret");
const newAssimilation = by("assimilations", "mp-h-anew");
const newDock = by("dash", "mp-h-dnew");
const newLoose = [
  at("sidebar", "mp-act-agents"),
  at("sidebar", "mp-tr-add-agents"),
];
const password = [...newSecret, at("form", "mp-sw-p-login")];
/** A field of a dialog: what is typed must stand in it. */
const fill = (first: Step[], hint: string, what: string, text: string) =>
  form(
    `field:${hint}`,
    what,
    "The words stand in the field.",
    { opens: "form" },
    { first, text },
  );
const newTeam = [newAgent, at("form", "mp-ch-mode-team")];
const github = [
  ...newSecret,
  at("form", "mp-sw-p-github"),
  at("form", "mp-sw-t-*"),
];
const database = [...newSecret, at("form", "mp-sw-p-db")];
const FORMS: ButtonRule[] = [
  // ---- a team of agents, and more of a Task
  ...many("frame", "form", [
    [
      "mp-team-software",
      '"Software" among the teams',
      "Its agents are listed.",
      [...newTeam, at("form", "mp-team-data")],
    ],
    [
      "mp-team-on-*",
      "The box before an agent of the team",
      "The agent is in, or left out.",
      newTeam,
    ],
    [
      "mp-team-e-*",
      "The program of an agent of the team",
      "The choice is lit.",
      newTeam,
      { opens: "form" },
    ],
    [
      "mp-team-rm-*",
      "The × of an agent of the team",
      "The agent is off the list.",
      newTeam,
    ],
    ["mp-team-addrow", '"Add Agent"', "One more line.", newTeam],
    ["mp-team-blank", '"Start Empty"', "No agent is listed.", newTeam],
    [
      "mp-team-save",
      '"Save as Team", with no name',
      "It asks for a name.",
      newTeam,
      { opens: "form" },
    ],
    ["mp-team-*", "Another team", "Its agents are listed.", newTeam],
    [
      "mp-f-dd-parent-*",
      "A Ship in the list",
      "It stands in the field.",
      [newTask, at("form", "mp-f-more"), at("form", "mp-f-dd-parent")],
      { opens: "form" },
    ],
    [
      "mp-f-dd-parent",
      "The Ship of the new Task",
      "The list of Ships.",
      [newTask, at("form", "mp-f-more")],
    ],
    [
      "mp-f-dd-source-*",
      "A source in the list",
      "It stands in the field.",
      [newTask, at("form", "mp-f-more"), at("form", "mp-f-dd-source")],
      { opens: "form" },
    ],
    [
      "mp-f-dd-source",
      "Where the new Task comes from",
      "The list of sources.",
      [newTask, at("form", "mp-f-more")],
    ],
  ]),
  fill(
    [newTask, at("form", "mp-f-more")],
    "P1.SS1.SH1.T1 or #2",
    "What the new Task waits for",
    "P1.SS1.SH1.T3",
  ),
  fill(
    newTeam,
    "agent-name*",
    "The name of an agent of the team",
    "sample-helper",
  ),
  fill(
    newTeam,
    "What this agent does*",
    "What an agent of the team does",
    "Reads the orders",
  ),
  fill(newTeam, "Team name", "The name of the team", "sample-team"),
  fill(
    [...newAssimilation, at("form", "mp-f-sp-add")],
    `${PROGRAM_BOX}#2`,
    "The second program to look at",
    "/tmp/Other.app",
  ),
  fill(password, "gitlab-main", "The name of the secret", "sample-login"),
  fill(
    password,
    "https://grafana.example.com",
    "Where the password is for",
    "https://sample.example",
  ),
  fill(password, "username", "The name to sign in with", "sample"),
  fill(password, "SERVICE", "The name a program reads it by", "SAMPLE"),
  fill(
    password,
    "What it is for",
    "What the secret is for",
    "The sample service",
  ),
  fill(github, "github.com", "The host of the token", "github.com"),
  fill(
    github,
    "owner/repo, owner/other or all",
    "The repositories of the token",
    "all",
  ),
  fill(github, "paste token", "The token itself", "made-up-token"),
  fill(github, "YYYY-MM-DD", "When the token ends", "2030-01-01"),
  fill(
    database,
    "db.example.com",
    "The host of the database",
    "db.sample.example",
  ),
  fill(database, "5432", "The port of the database", "5433"),
  fill(database, "app*", "The database, and who reads it", "sample"),
  // ---- a bug
  fill(
    newBug,
    "Save button does nothing",
    "The title of the bug",
    "The basket is empty",
  ),
  fill(
    newBug,
    "Clicking Save leaves the file unsaved, no message",
    "What happens",
    "Nothing is in it",
  ),
  fill(
    newBug,
    "The file is saved and the title loses its dot",
    "What should happen",
    "The cup is in it",
  ),
  fill(
    newBug,
    "1. Open a file  2. Change a line  3. Click Save",
    "How to see it",
    "Put a cup in it",
  ),
  fill(
    newBug,
    "C:\\shots\\save-bug.png",
    "The picture of the bug",
    "/tmp/sample.png",
  ),
  form(
    "mp-f-ok",
    "The button that reports the bug, with its title and texts",
    "The dialog closes and the bug is in the list.",
    {
      closes: "form",
      fleetctl: { args: ["bug", "ls", "--json"], has: "The basket is empty" },
    },
    {
      first: [
        ...newBug,
        at("form", "mp-ch-spacedock-local:sample-shop"),
        at("form", "field:Save button does nothing", {
          text: "The basket is empty",
        }),
        at("form", "field:Clicking Save leaves the file unsaved, no message", {
          text: "Nothing is in it",
        }),
        at("form", "field:The file is saved and the title loses its dot", {
          text: "The cup is in it",
        }),
      ],
      wait: 15,
    },
  ),
  // ---- a snippet
  fill(newClip, "Deploy checklist", "The name of the snippet", "Sample list"),
  fill(
    newClip,
    "Paste or write anything…",
    "The text of the snippet",
    "First this, then that",
  ),
  form(
    "mp-f-ok",
    "The button that keeps the snippet",
    "The dialog closes and the snippet is on the page.",
    { closes: "form", at: "view", shows: ["Sample list"] },
    {
      first: [
        ...newClip,
        at("form", "field:Deploy checklist", { text: "Sample list" }),
        at("form", "field:Paste or write anything…", {
          text: "First this, then that",
        }),
      ],
      wait: 10,
    },
  ),
  // ---- a secret
  form(
    "mp-sw-p-login",
    '"Password" among the services',
    "The fields for a password.",
    { at: "form", shows: ["Shared with"] },
    { first: newSecret },
  ),
  form(
    "mp-sw-p-*",
    "A service",
    "The kinds of secret it has, or its fields.",
    { opens: "form", changes: "form" },
    { first: newSecret },
  ),
  form(
    "mp-sw-t-*",
    "A kind of secret",
    "The fields for it.",
    { at: "form", shows: ["Shared with"] },
    { first: [...newSecret, at("form", "mp-sw-p-github")] },
  ),
  form(
    "mp-sw-back",
    '"Back"',
    "The services are listed again.",
    { at: "form", shows: ["Pick a service"] },
    { first: password },
  ),
  form(
    "mp-sw-docs",
    '"Where do I get this?"',
    "The service's own page opens in the browser.",
    {},
    { skip: BROWSER },
  ),
  form(
    "mp-sw-s-*",
    "What the secret may do",
    "The choice is lit.",
    { changes: "form" },
    {
      first: [
        ...newSecret,
        at("form", "mp-sw-p-github"),
        at("form", "mp-sw-t-*"),
      ],
    },
  ),
  form(
    "mp-sw-c-*",
    "A choice among the secret's fields",
    "The choice is lit.",
    { opens: "form" },
    { first: [...newSecret, at("form", "mp-sw-p-db")] },
  ),
  form(
    "mp-sw-x-*",
    "When the secret ends",
    "The date stands in the field.",
    { changes: "form" },
    {
      first: [
        ...newSecret,
        at("form", "mp-sw-p-github"),
        at("form", "mp-sw-t-*"),
      ],
    },
  ),
  form(
    "mp-sw-sh-*",
    "A project that may use the secret",
    "The choice is lit.",
    { changes: "form" },
    { first: password },
  ),
  // ---- an Assimilation
  fill(
    newAssimilation,
    PROGRAM_BOX,
    "The program to look at",
    "/tmp/Sample.app",
  ),
  fill(
    newAssimilation,
    "How does each program save a draft while you type?",
    "The question",
    "How does it save?",
  ),
  fill(
    newAssimilation,
    "Our app saves every draft as you type, with no Save button.",
    "What it is for",
    "Ours saves too",
  ),
  fill(
    newAssimilation,
    "DraftSaver",
    "The name of the new project",
    "SampleSaver",
  ),
  form(
    "mp-f-sp-add",
    '"Add Species"',
    "One more line for a program.",
    { at: "form", changes: "form" },
    { first: newAssimilation },
  ),
  form(
    "mp-f-sp-*-x",
    '"Remove this Species"',
    "The line is gone.",
    { changes: "form" },
    { first: [...newAssimilation, at("form", "mp-f-sp-add")] },
  ),
  form(
    "mp-f-sp-*",
    "The machine the program is on",
    "The choice is lit.",
    { opens: "form" },
    { first: newAssimilation },
  ),
  form(
    "mp-f-dd-project",
    "The project of the Assimilation",
    "The list of projects opens.",
    { changes: "form" },
    { first: newAssimilation },
  ),
  form(
    "mp-f-dd-project-*",
    "A project of that list",
    "The list closes and the project stands in the field.",
    { opens: "form", changes: "form" },
    { first: [...newAssimilation, at("form", "mp-f-dd-project")] },
  ),
  // ---- a project, and an agent with no project
  fill(
    newDock,
    "/path/to/repo",
    "The folder of the project",
    "/tmp/sample-new",
  ),
  fill(
    newLoose,
    "architect",
    "The name of an agent with no project",
    "sample-helper",
  ),
  fill(
    newLoose,
    "Helps plan architecture",
    "What the agent does",
    "Reads the orders",
  ),
  form(
    "mp-f-acc-on-*",
    "The access to a machine",
    "It is on, or off.",
    { changes: "form" },
    { first: newLoose },
  ),
  form(
    "mp-f-acc-su-*",
    "Sudo on a machine that has none",
    "Nothing: it is off for this machine.",
    { opens: "form" },
    { first: newLoose },
  ),
  form(
    "keys:mp-form",
    "The Escape key in a dialog",
    "The dialog closes; nothing is kept.",
    { closes: "form" },
    { key: "escape" },
  ),
  form("mp-f-cancel", '"Cancel" in a dialog', "The dialog closes.", {
    closes: "form",
  }),
  form(
    "mp-f-dd-spacedock",
    "The project of the new Task",
    "The list of projects opens.",
    { at: "form", shows: ["sample-docs"], changes: "form" },
  ),
  form(
    "mp-f-dd-spacedock-*",
    "A project of that list",
    "The list closes and the project stands in the field.",
    { opens: "form", changes: "form" },
    { first: [newTask, at("form", "mp-f-dd-spacedock")] },
  ),
  form(
    "mp-f-dd-for",
    "The agent of the new Task",
    "The list of agents opens.",
    { changes: "form" },
  ),
  form(
    "mp-f-dd-for-*",
    "An agent of that list",
    "The list closes and the agent stands in the field.",
    { opens: "form", changes: "form" },
    { first: [newTask, at("form", "mp-f-dd-for")] },
  ),
  form(
    "mp-f-seg-kind-epic",
    '"Planet" in the form for a Task',
    "The form is for a Planet.",
    { changes: "form" },
  ),
  form(
    "mp-f-seg-kind-task",
    '"Task" in the form for a Task',
    "The form is for a Task again.",
    { changes: "form" },
    { first: [newTask, at("form", "mp-f-seg-kind-epic")] },
  ),
  form(
    "mp-f-seg-*",
    "A choice in the form: the priority, the column, the risk",
    "The form stays open and the choice is lit.",
    { opens: "form" },
    { each: true },
  ),
  form(
    "mp-f-more",
    '"More options"',
    "The Ship, the machine, what it waits for and the source are shown.",
    { at: "form", changes: "form", shows: ["Waits for"] },
  ),
  form(
    "field:Details, links, what done looks like",
    "The description of the new Task",
    "The words stand in the field.",
    { opens: "form" },
    { text: "The price stands on the order page." },
  ),
  form(
    TITLE,
    "The title of the new Task",
    "The words stand in the field.",
    { opens: "form" },
    { text: "Show the price on the order page" },
  ),
  form(
    "mp-f-ok",
    "The button that keeps a new Task, with a title",
    "The dialog closes and the Task is in the plan.",
    {
      closes: "form",
      fleetctl: {
        args: ["task", "ls", "--json"],
        has: "Show the price on the order page",
      },
    },
    {
      first: [
        newTask,
        at("form", TITLE, { text: "Show the price on the order page" }),
      ],
      wait: 15,
    },
  ),
  form(
    "mp-ch-*",
    "A choice in the form for a new agent: the project, one or a team, the program",
    "The form stays open and the choice is lit.",
    { opens: "form" },
    { first: [newAgent], each: true },
  ),
  form(
    "field:deploy-agent",
    "The name of the new agent",
    "The words stand in the field.",
    { opens: "form" },
    { first: [newAgent], text: "sample-helper" },
  ),
  form(
    "field:Handles deployments and CI/CD",
    "What the new agent does",
    "The words stand in the field.",
    { opens: "form" },
    { first: [newAgent], text: "Reads the orders" },
  ),
  form(
    "field:What should the agent (or team) do?",
    "What the new agent is told",
    "The words stand in the field.",
    { opens: "form" },
    { first: [newAgent], text: "Read the orders of today." },
  ),
  form(
    "field:text",
    "The project's name in its form",
    "The words stand in the field.",
    { opens: "form" },
    { first: rename, text: "sample-shop" },
  ),
  form(
    "field:long text",
    "The project's description in its form",
    "The words stand in the field.",
    { opens: "form" },
    { first: rename, text: "The shop of the check." },
  ),
];
const taskPanel = [
  at("sidebar", "mp-tr-p:local:sample-shop"),
  // By its whole name: with `*` the first project of the list was opened, and the Task is not on that one's page.
  at("sidebar", "mp-tr-p:local:sample-shop/tasks"),
  // The page keeps the view it had: an earlier press may have left it on "By agent", which has no cards.
  at("view", "mp-tm-kanban"),
  at("view", "mp-card-P1.SS2.SH1.T3"),
  at("chat", "mp-tp-tab-overview"),
];
const waste = [
  at("sidebar", "mp-act-dash"),
  at("view", "mp-dk-t*", { label: "Dollars wasted" }),
];
const FRAME: ButtonRule[] = [
  // ---- the icons at the left
  opens("tasks-page", "Tasks", "tasks-page"),
  opens("dash", "Dashboard", "dashboard"),
  opens("projects-page", "Projects", "projects-page"),
  opens("mailbox", "Mailbox", "mailbox"),
  opens("clipboard", "Clipboard", "clipboard"),
  opens("artifacts", "Artifacts", "artifacts"),
  opens("decisions", "Decisions", "decisions"),
  opens("shipslog", "Ship's Log", "shipslog"),
  opens("tokens", "Tokens & Access", "secrets"),
  opens("assimilations", "Assimilations", "assimilations"),
  opens("bugs", "Bugs", "bugs"),
  opens("map", "Agent map", "map"),
  opens("topology", "Fleet topology", "topology"),
  frame(
    "sidebar",
    "mp-act-settings",
    'The wheel at the bottom of the icons, "Settings"',
    "Herdr's own settings open over the page.",
    { overlay: "frame-settings" },
  ),
  frame(
    "sidebar",
    "mp-act-vms",
    'The icon "Machines"',
    "The side list shows the machines.",
    { at: "sidebar", shows: ["sample-pc"], changes: "sidebar" },
  ),
  frame(
    "sidebar",
    "mp-act-agents",
    'The icon "Agents"',
    "The side list shows the agents of every project.",
    { at: "sidebar", shows: ["cmd-docs-1"], changes: "sidebar" },
  ),
  frame(
    "sidebar",
    "mp-act-projects",
    'The icon "Spacedocks"',
    "The side list shows the projects.",
    { at: "sidebar", shows: ["sample-shop", "sample-docs"] },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "keys:HvActivity",
    "The keys of the icon bar: the arrow down",
    "The mark moves to the next icon.",
    { changes: "sidebar" },
    { first: [agents], key: "down" },
  ),
  // ---- the side list
  frame(
    "sidebar",
    "field:Filter",
    "The filter over the side list",
    "Only the lines with the text stay.",
    { at: "sidebar", shows: ["docs"], lacks: ["sample-site"] },
    { text: "docs" },
  ),
  frame(
    "sidebar",
    "key:hv_tree_esc",
    "Escape in the filter",
    "The filter is empty and every line is back.",
    { at: "sidebar", shows: ["sample-docs", "sample-site"] },
    { first: [at("sidebar", "field:Filter", { text: "docs" })] },
  ),
  frame(
    "sidebar",
    "key:hv_tree_into",
    "The arrow down in the filter",
    "The first line that fits is marked.",
    { changes: "sidebar" },
    { first: [at("sidebar", "field:Filter", { text: "docs" })] },
  ),
  frame(
    "sidebar",
    "key:hv_tree_enter",
    "Enter in the filter",
    "The project that fits opens.",
    { page: "project", at: "header", shows: ["sample-docs"] },
    {
      first: [
        at("sidebar", "field:Filter", { text: "docs" }),
        at("sidebar", "key:hv_tree_into"),
      ],
    },
  ),
  frame(
    "sidebar",
    "keys:HvSide",
    "The keys of the side list: the arrow down",
    "The mark moves to the next line.",
    { changes: "sidebar" },
    { key: "down" },
  ),
  frame(
    "sidebar",
    "mp-search-k",
    '"Ctrl K" over the side list',
    "The command list opens.",
    { opens: "palette" },
  ),
  frame(
    "sidebar",
    "mp-tr-add-projects",
    "The plus over the projects",
    "The form for a new spacedock.",
    { opens: "form" },
  ),
  frame(
    "sidebar",
    "mp-tr-add-agents",
    "The plus over the agents",
    "The form for a new agent.",
    { opens: "form" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-p:local:sample-docs",
    "A project in the side list",
    "Its page opens.",
    { page: "project", at: "header", shows: ["sample-docs"] },
    { wait: 10 },
  ),
  frame(
    "sidebar",
    "mp-tr-p:sample-pc:sample-site",
    "A project of the second machine in the side list",
    "Its page opens.",
    { page: "project", at: "header", shows: ["sample-site"] },
  ),
  frame(
    "sidebar",
    "mp-tr-m:sample-pc",
    "A machine in the side list",
    "The machine's page opens.",
    { page: "vm", at: "header", shows: ["sample-pc"] },
    { first: [at("sidebar", "mp-act-vms")] },
  ),
  frame(
    "sidebar",
    "mp-tr-m:svc",
    '"Services" in the side list',
    "The services page opens.",
    { page: "services" },
    { first: [at("sidebar", "mp-act-vms")] },
  ),
  frame(
    "sidebar",
    "mp-tr-m:*",
    '"All machines" in the side list, and each machine',
    "The page of all machines opens.",
    { page: "machines" },
    { first: [at("sidebar", "mp-act-vms")] },
  ),
  frame(
    "sidebar",
    "mp-tr-p:local:sample-shop",
    "The project that is open, in the side list",
    "Its page is there, and its own lines are shown under it.",
    { page: "project", at: "sidebar", shows: ["Tasks"] },
  ),
  ...(
    [
      ["overview", "project/overview"],
      ["agents", "project/agents"],
      ["tasks", "project/tasks"],
      ["epics", "project/epics"],
      ["machines", "project/machines"],
      ["activity", "project/activity"],
      ["plan", "project/plan"],
    ] as const
  ).map(([view, page]) =>
    frame(
      "sidebar",
      `mp-tr-p:*/${view}`,
      `The line "${view}" under a project`,
      "That view of the project opens.",
      { page },
      { first: [at("sidebar", "mp-tr-p:local:sample-docs")] },
    ),
  ),
  frame(
    "sidebar",
    "mp-tr-agt:templates",
    '"Templates" over the agents',
    "The page Templates opens.",
    { page: "templates" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-agt:limits",
    '"Limits" over the agents',
    "The page Limits opens.",
    { page: "limits" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-ag:*",
    "An agent in the side list",
    "Its own page opens.",
    { page: "project/agent" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-agp:*asleep",
    '"Asleep" under the agents',
    "The agents that sleep are listed.",
    { changes: "sidebar" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-agp:*",
    "A project over its agents in the side list",
    "Its agents are shown or hidden.",
    { changes: "sidebar" },
    { first: [agents] },
  ),
  frame(
    "sidebar",
    "mp-tr-chev-*",
    "The arrow before a line of the side list",
    "The line's own lines are shown or hidden.",
    { changes: "sidebar" },
  ),
  frame(
    "sidebar",
    "mp-tr-fl:sample-pc",
    "The second machine in the side list",
    "Its project is hidden.",
    { at: "sidebar", lacks: ["sample-site"] },
  ),
  frame(
    "sidebar",
    "mp-tr-fl:local",
    "This computer in the side list",
    "Its projects are hidden, or shown again.",
    { changes: "sidebar" },
  ),
  // ---- the header
  frame(
    "lights",
    "mp-collapse-left",
    "The button that folds the side list",
    "Only the icon bar stays, and the logo unfolds it.",
    { lacks: ["Ctrl K"], at: "sidebar", changes: "sidebar" },
  ),
  frame(
    "lights",
    "mp-logo-rail",
    "The logo of the folded side list",
    "The side list is back.",
    { at: "sidebar", shows: ["sample-docs"] },
    { first: [at("lights", "mp-collapse-left")] },
  ),
  frame(
    "header",
    "mp-seg-mp-terms",
    "The terminal button at the top right, with no space open",
    'A notice: "No space is open".',
    { shows: ["No space is open"] },
  ),
  frame(
    "header",
    "mp-seg-mp-view",
    "The page button beside it",
    "The page is on the screen, as before.",
    { page: "project/overview", same: "header" },
  ),
  frame(
    "header",
    "mp-h-fm-terminal",
    "The First Mate's terminal button, with no First Mate running",
    "It says that none runs and offers to start one. It starts none.",
    { opens: "palette", shows: ["Start First Mate"] },
  ),
  frame(
    "header",
    "mp-h-first-mate",
    'The button "First Mate", with none running',
    "The chat is the First Mate's and says that none runs.",
    { at: "chat", changes: "chat", shows: ["First Mate"] },
  ),
  frame(
    "header",
    "right:mp-h-first-mate",
    'The button "First Mate", pressed with the right button',
    "It says that none runs and offers to start one.",
    { opens: "palette", shows: ["Start First Mate"] },
  ),
  frame(
    "header",
    "keys:HvHeader",
    "The keys of the header: the arrow right",
    "The next view of the project opens.",
    { page: "project/agents" },
    { key: "right" },
  ),
  frame(
    "header",
    "mp-crumb-0",
    'The first word of the path ("Spacedocks", "Machines")',
    "The side list is shown at that section.",
    { at: "sidebar", shows: ["sample-shop"] },
    { first: [agents] },
  ),
  frame(
    "header",
    "mp-crumb-1",
    "The project's name in the path",
    "The project's overview opens.",
    { page: "project/overview" },
    { first: [at("status", "mp-sb-work")] },
  ),
  frame(
    "header",
    "mp-h-intake",
    '"Grilling & Spec" in the header',
    "The project's Grilling & Spec tab opens.",
    { page: "project/intake" },
  ),
  frame(
    "header",
    "mp-h-task",
    '"New task" in the header',
    "The form for a new Task.",
    { opens: "form" },
  ),
  frame(
    "header",
    "mp-h-agent",
    '"Add agent" in the header',
    "The form for a new agent.",
    { opens: "form" },
  ),
  frame(
    "header",
    "mp-h-more",
    '"Spacedock actions" in the header',
    "A menu of what can be done with the project.",
    { opens: "pmenu", shows: ["Rename & description", "Delete project"] },
  ),
  frame(
    "header",
    "mp-h-pause",
    '"Pause spacedock" in the header',
    "The project is paused, and the same button resumes it.",
    {
      changes: "header",
      fleetctl: {
        args: ["spacedock", "show", "sample-shop", "--json"],
        has: "paused",
      },
    },
    { wait: 20 },
  ),
  ...(
    [
      ["mp-h-dnew", "dash", "New project", "a new project"],
      ["mp-h-clip", "clipboard", "Add snippet", "a snippet"],
      ["mp-h-secret", "tokens", "Add secret", "a secret"],
      ["mp-h-anew", "assimilations", "New Assimilation", "an Assimilation"],
      ["mp-h-bug", "bugs", "Report a bug", "a bug"],
    ] as const
  ).map(([id, icon, label, what]) =>
    frame(
      "header",
      id,
      `"${label}" in the header`,
      `The form for ${what}.`,
      { opens: "form" },
      { first: [at("sidebar", `mp-act-${icon}`)] },
    ),
  ),
  frame(
    "header",
    "mp-h-vssh",
    '"Open editor + terminal" on a machine\'s page',
    "An editor on that machine.",
    {},
    { skip: EDITOR },
  ),
  frame(
    "header",
    "mp-h-amore",
    '"Agent actions" on an agent\'s page',
    "The list of what can be done with the agent.",
    { opens: "palette" },
    { first: [agents, at("sidebar", "mp-tr-ag:*")] },
  ),
  frame(
    "header",
    "mp-crumb-2",
    "The last word but one of the path of an agent's page",
    "The project's agents open.",
    { page: "project/agents" },
    {
      first: [
        at("sidebar", "mp-tr-p:local:sample-shop"),
        at("view", "mp-ag-chip-*"),
      ],
    },
  ),
  // ---- the menu of the project
  frame(
    "pmenu",
    "mp-pm-rename",
    '"Rename & description"',
    "The form with the project's name.",
    { opens: "form" },
    { first: [at("header", "mp-h-more")] },
  ),
  frame(
    "pmenu",
    "mp-pm-creds",
    '"Project access"',
    "The form with what the project may use.",
    { opens: "form" },
    { first: [at("header", "mp-h-more")] },
  ),
  frame(
    "pmenu",
    "mp-pm-delete",
    '"Delete project"',
    "It asks once more and deletes nothing.",
    {
      at: "pmenu",
      shows: ["Click again to delete"],
      fleetctl: { args: ["spacedock", "ls", "--json"], has: "sample-shop" },
    },
    { first: [at("header", "mp-h-more")] },
  ),
  // ---- the chat, open
  frame(
    "chat",
    "mp-chat",
    "A press anywhere in the chat",
    "Nothing changes on the screen: the keys go to the chat from then on.",
    { page: "project/overview" },
  ),
  frame(
    "chat",
    "mp-chat-collapse",
    '"Collapse panel" of the chat',
    "The chat is a narrow strip.",
    { at: "chat", lacks: [TEAM_ASKED], changes: "chat" },
  ),
  frame(
    "chat",
    "mp-chat-full",
    '"Expand to full width" of the chat',
    "The chat takes the whole width.",
    { changes: "chat", at: "chat", shows: [TEAM_ASKED] },
  ),
  frame(
    "chat",
    "mp-chat-expand",
    "The arrow on the chat's strip",
    "The chat opens again.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-chat-collapse")] },
  ),
  frame(
    "chat",
    "mp-chat-rail-full",
    '"Open the chat full width" on the strip',
    "The chat opens over the whole width.",
    { at: "chat", changes: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-chat-collapse")] },
  ),
  frame(
    "chat",
    "mp-cr-team",
    '"team" on the strip',
    "The chat opens with the team's lines.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-chat-collapse")] },
  ),
  // An agent that ended has an icon on the strip only while its box is on show (mods/fleet-view/chat.js stripAgents,
  // task P30.SS1.SH1.T63), so its box is opened first. Its lines stand before those of the agents at work, whose names
  // begin the same way.
  frame(
    "chat",
    `mp-cr-${ENDED_AGENT}`,
    "An agent that ended, on the strip",
    "The chat opens with its lines.",
    { changes: "chat", at: "chat", shows: [ENDED_AGENT] },
    { first: [endedBox, at("chat", "mp-chat-collapse")] },
  ),
  frame(
    "chat",
    `mp-cs-${ENDED_AGENT}`,
    "The conversation of an agent that ended",
    "Its lines stay: it is the box on show.",
    { at: "chat", same: "chat", shows: [ENDED_AGENT] },
    { first: [endedBox] },
  ),
  // An agent that no record of its project names has its Task for a name ("P1.SS1.SH1.T1"): the one of sample-docs.
  frame(
    "chat",
    "mp-cr-P*",
    "An agent named by its Task alone, on the strip",
    "The chat opens with its lines.",
    { changes: "chat" },
    {
      first: [
        at("sidebar", "mp-tr-p:local:sample-docs"),
        at("chat", "mp-chat-collapse"),
      ],
    },
  ),
  frame(
    "chat",
    "mp-cs-P*",
    "The conversation of an agent named by its Task alone",
    "Its lines, or that there are none.",
    { changes: "chat" },
    { first: [at("sidebar", "mp-tr-p:local:sample-docs")] },
  ),
  frame(
    "chat",
    "mp-cr-cmd-*",
    "An agent on the strip",
    "The chat opens with that agent's lines.",
    { at: "chat", shows: [SHOP_AGENT], changes: "chat" },
    { first: [at("chat", "mp-chat-collapse")] },
  ),
  frame(
    "chat",
    "keys:HvChatList",
    "The keys of the lines: the arrow up",
    "A line is marked.",
    { changes: "chat" },
    { first: asksInChat, key: "up" },
  ),
  frame(
    "chat",
    "mp-c-pair-*",
    'The "→ team" beside a line\'s sender',
    "Only the lines between those two.",
    { changes: "chat" },
  ),
  frame(
    "chat",
    "mp-c-av-*",
    "The picture of a line's sender",
    "Only that sender's lines.",
    { changes: "chat" },
  ),
  frame(
    "chat",
    "mp-c-who-*",
    "The name of a line's sender",
    "Only that sender's lines.",
    { changes: "chat" },
  ),
  frame(
    "chat",
    "mp-chat-to-first-mate",
    'The "To" button "First Mate"',
    "The chat is the First Mate's, and says that none runs.",
    { changes: "chat", at: "chat", shows: ["First Mate"] },
  ),
  frame(
    "chat",
    "mp-chat-to-orchestrator",
    'The "To" button "Orchestrator"',
    "The chat is the Orchestrator's.",
    { changes: "chat", at: "chat", shows: ["Orchestrator"] },
  ),
  // The press types nothing: only a line that is sent goes into the terminal, and here that is a made-up agent's.
  frame(
    "chat",
    "mp-chat-to-terminal",
    'The "To" button of the agent whose terminal is open',
    "The box writes to that agent again, and the line under it says that what is sent is typed into its terminal.",
    {},
    {
      skip: "it is there only while an agent's terminal is open, and the check's window opens no space; dev/p30-sh4-t12-window.ts presses it, on a made-up fleet",
      notDrawn: true,
    },
  ),
  frame(
    "chat",
    "mp-chat-to-team",
    'The "To" button of the team',
    "The chat is the team's again.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-chat-to-orchestrator")] },
  ),
  frame(
    "chat",
    "mp-cs-orchestrator",
    "The Orchestrator's place on the strip beside the chat",
    "Its own messages, or that there are none.",
    { changes: "chat" },
    // The strip stands beside the chat only where there is an Orchestrator to talk to; pressing "To" makes one.
    { first: [at("chat", "mp-chat-to-orchestrator")] },
  ),
  frame(
    "chat",
    "mp-cs-main",
    "The First Mate's place on the strip beside the chat",
    "The main chat.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", `mp-cs-${SHOP_AGENT}`)] },
  ),
  frame(
    "chat",
    "mp-cs-team",
    '"team" on the strip beside the chat',
    "The team's own lines.",
    { at: "chat", changes: "chat", shows: [TEAM_ASKED] },
  ),
  frame(
    "chat",
    "mp-cs-cmd-*",
    "An agent on the strip beside the chat",
    "That agent's own lines.",
    { at: "chat", changes: "chat", shows: [SHOP_AGENT] },
  ),
  frame(
    "chat",
    "mp-chat-filter",
    "The name over the lines, with its ×",
    "Everyone's lines are back.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-c-who-*")] },
  ),
  frame(
    "chat",
    "mp-chat-to-agent",
    'The "To" button of the agent whose lines are shown',
    "It is lit already: nothing changes.",
    { same: "chat" },
    { first: [at("chat", `mp-cs-${SHOP_AGENT}`)] },
  ),
  frame(
    "chat",
    "mp-chat-attach",
    '"Attach files"',
    "The system's own window for picking a file.",
    {},
    {
      skip: "it opens a window of the system, which would stand on the person's screen and which no program can close",
    },
  ),
  frame(
    "chat",
    "field:*",
    "The field for a message",
    "The words stand in the field.",
    { at: "chat" },
    { text: "The date is right on the order page." },
  ),
  frame(
    "chat",
    "mp-chat-send",
    '"Send"',
    "The line stands in the chat and the field is empty.",
    { at: "chat", shows: ["Thank you, the order page is right."] },
    {
      first: [
        at("chat", "field:*", { text: "Thank you, the order page is right." }),
      ],
      wait: 8,
    },
  ),
  frame(
    "chat",
    "key:mp_chat_send",
    "Enter in the field for a message",
    "The line stands in the chat and the field is empty.",
    { at: "chat", shows: ["Please look at the emails next."] },
    {
      first: [
        at("chat", "field:*", { text: "Please look at the emails next." }),
      ],
      wait: 8,
    },
  ),
  frame(
    "chat",
    "mp-chat-fm",
    'The "→ First Mate" over the chat, with its ×',
    "The team's chat is back.",
    { at: "chat", shows: [TEAM_ASKED] },
    { first: [at("chat", "mp-chat-to-first-mate")] },
  ),
  frame(
    "chat",
    "mp-chat-fm-term",
    "The terminal button over the Orchestrator's chat, with none running",
    "A notice says that it is not running and how to start it.",
    { shows: ["The Orchestrator is not running"] },
    { first: [at("chat", "mp-chat-to-orchestrator")] },
  ),
  frame(
    "chat",
    "mp-chat-start-mate",
    '"Start the First Mate" in the chat',
    "A First Mate starts.",
    {},
    { skip: AGENT },
  ),
  // ---- the bar at the bottom of the page
  frame(
    "status",
    "keys:HvStatus",
    "The keys of the bottom bar: the arrow right",
    "The mark moves to the next item.",
    { page: "project/overview" },
    { key: "right" },
  ),
  frame(
    "status",
    "mp-sb-proj",
    "The project's name in the bottom bar",
    "The project's page opens.",
    { page: "project" },
    { first: [wide] },
  ),
  frame(
    "status",
    "mp-sb-work",
    '"2 working in sample-shop" in the bottom bar',
    "The project's agents open.",
    { page: "project/agents" },
  ),
  frame(
    "status",
    "mp-sb-fleet",
    '"5 agents" in the bottom bar',
    "The side list shows the agents.",
    // Not an agent by name: its project may stand folded in the list.
    { at: "sidebar", shows: ["AGENTS", "sample-docs"], changes: "sidebar" },
  ),
  frame(
    "status",
    "mp-sb-live",
    '"Live" in the bottom bar',
    "The store is asked again and the time beside it is now.",
    { at: "status", shows: ["Live"] },
  ),
  frame(
    "status",
    "mp-sb-wait",
    '"1 waiting for orders" in the bottom bar',
    "The next agent that waits is shown.",
    { shows: ["cmd-docs-1"] },
  ),
  frame(
    "status",
    "mp-sb-cpu",
    '"CPU" in the bottom bar',
    "Nothing: it only says a number.",
    { page: "project/overview" },
  ),
  frame(
    "status",
    "mp-sb-ram",
    '"RAM" in the bottom bar',
    "Nothing: it only says a number.",
    { page: "project/overview" },
  ),
  frame(
    "status",
    "mp-sb-disk",
    '"Disk" in the bottom bar',
    "Nothing: it only says a number.",
    { page: "project/overview" },
  ),
  frame(
    "status",
    "mp-sb-vms",
    '"2/2 online" in the bottom bar',
    "The side list shows the machines.",
    { at: "sidebar", shows: ["sample-pc"], changes: "sidebar" },
  ),
  frame(
    "status",
    "mp-sb-lim-*",
    "A usage limit in the bottom bar",
    "It is read again.",
    { at: "status", shows: ["limit"] },
    {
      skip: "no limit is read in the check's window (the real programs are not asked), and the bar leaves an unknown limit out",
      notDrawn: true,
    },
  ),
  frame(
    "status",
    "mp-sb-keys",
    '"F6" in the bottom bar',
    "The list of keys opens.",
    { opens: "palette" },
  ),
  // ---- the frame of the LCARS look
  frame(
    "lcars-bottom",
    "lcars-money",
    "The money in the bottom line",
    "The page Spend opens.",
    { page: "spend" },
  ),
  frame(
    "lcars-bottom",
    "lcars-settings",
    "The wheel beside MENU",
    "The settings open.",
    { page: "settings" },
  ),
  frame(
    "lcars-bottom",
    "lcars-palette",
    `"${WORDS.paletteKey} SHIFT P" in the bottom line`,
    "Herdr's own command list opens.",
    { overlay: "frame-palette" },
  ),
  frame(
    "lcars-bottom",
    "lcars-menu",
    '"MENU" at the bottom left',
    "Herdr's menu opens.",
    { overlay: "menu" },
  ),
  frame(
    "lcars-bottom",
    "right:lcars-bottom",
    "The bottom line, pressed with the right button",
    "Herdr's menu opens.",
    { overlay: "menu" },
  ),
  frame(
    "lcars-bottom",
    "lcars-note-room",
    'The room kept for Herdr\'s "Updated" note',
    "The room is given back to the line.",
    { changes: "lcars-bottom" },
    {
      skip: "the check writes down the running version, so no room is kept for Herdr's note",
      notDrawn: true,
    },
  ),
  frame(
    "lcars-top",
    "right:lcars-top",
    "The top of the frame, pressed with the right button",
    "Herdr's menu opens.",
    { overlay: "menu" },
  ),
  frame(
    "lcars-side",
    "right:lcars-side",
    "The left of the frame, pressed with the right button",
    "Herdr's menu opens.",
    { overlay: "menu" },
  ),
  frame(
    "lcars-side",
    "right:lcars-space-new",
    '"+ NEW SPACE", pressed with the right button',
    "Its press opens a new space, as the left button does.",
    {},
    {
      skip: "it starts a real shell of the person using this computer, whose prompt names them: no picture of it may be taken",
    },
  ),
  frame(
    "lcars-side",
    "lcars-space-new",
    '"+ NEW SPACE"',
    "A new space opens.",
    {},
    {
      skip: "it starts a real shell of the person using this computer, whose prompt names them: no picture of it may be taken",
    },
  ),
  frame(
    "lcars-side",
    "lcars-asleep-label",
    '"ASLEEP" at the left',
    "The agents that sleep are named.",
    { changes: "lcars-side", at: "lcars-side", shows: ["− ASLEEP"] },
  ),
  // ---- the command list
  frame(
    "palette",
    "key:hv_pal_down",
    "The arrow down in the command list",
    "The next line is marked.",
    { opens: "palette", changes: "palette" },
    { first: [palette] },
  ),
  frame(
    "palette",
    "key:hv_pal_up",
    "The arrow up in the command list",
    "The line before is marked.",
    { opens: "palette", changes: "palette" },
    { first: [palette, at("palette", "key:hv_pal_down")] },
  ),
  frame(
    "palette",
    "key:hv_pal_pgdn",
    "Page down in the command list",
    "The list moves on by a page.",
    { opens: "palette", changes: "palette" },
    { first: [palette] },
  ),
  frame(
    "palette",
    "key:hv_pal_pgup",
    "Page up in the command list",
    "The list moves back by a page.",
    { opens: "palette", changes: "palette" },
    { first: [palette, at("palette", "key:hv_pal_pgdn")] },
  ),
  frame(
    "palette",
    "key:hv_pal_close",
    "Escape in the command list",
    "The list closes.",
    { closes: "palette" },
    { first: [palette] },
  ),
  frame(
    "palette",
    "field:*",
    "The field of the command list",
    "Only the lines that fit stay.",
    { at: "palette", changes: "palette", shows: ["Decisions"] },
    { first: [palette], text: "decisions" },
  ),
  frame(
    "palette",
    "key:hv_pal_go",
    "Enter in the command list",
    "The marked line is carried out and the list closes.",
    { closes: "palette", page: "decisions" },
    { first: [palette, at("palette", "field:*", { text: "decisions" })] },
  ),
  frame(
    "palette",
    "key:hv_pal_drill",
    "The arrow right in the command list",
    "What can be done with the marked project is listed.",
    { opens: "palette", changes: "palette" },
    { first: [palette, at("palette", "field:*", { text: "sample-docs" })] },
  ),
  frame(
    "palette",
    "hvpl-drill-*",
    '"Actions" on the marked line of the command list',
    "What can be done with it is listed.",
    { opens: "palette", changes: "palette" },
    {
      // The palette says "actions" on a line that has a ref (an agent or a Task), "open" or "options" on the others: the
      // rule is for the first (mods/fleet-view/palette.js, drill hint), so it takes none of the others for it.
      label: "actions",
      first: [palette, at("palette", "field:*", { text: "cmd-docs-1" })],
    },
  ),
  // After "Actions", whose name it also fits.
  frame(
    "palette",
    "hvpl-*",
    "A line of the command list",
    "It is carried out and the list closes.",
    { closes: "palette" },
    { first: [palette] },
  ),
  frame(
    "palette",
    "key:hv_pal_back",
    "Backspace in the empty field of the command list",
    "The whole list, where it is already: nothing changes.",
    { opens: "palette" },
    { first: [palette] },
  ),
  frame(
    "palette",
    "keys:HvPalette",
    "The other keys of the command list",
    "The list stays open.",
    { opens: "palette" },
    { first: [palette], key: "f9" },
  ),
  frame(
    "palette",
    "hv-pal-crumb-*",
    "A word of the command list's path",
    "The list of that word, where it is already.",
    { opens: "palette" },
    { first: [at("header", "mp-h-fm-terminal")] },
  ),
  ...FORMS,
  // ---- a Task beside the chat, a terminal over the page, the failures that cost money
  ...many("frame", "chat", [
    [
      "mp-tp-tab-changes",
      '"Changes" of the Task',
      "The changes of its branch, or that there are none.",
      taskPanel,
    ],
    [
      "mp-tp-tab-terminal",
      '"Terminal" of the Task',
      "Its agent's terminal, or that there is none.",
      taskPanel,
    ],
    [
      "mp-tp-tab-chat",
      '"Chat" of the Task',
      "What was said about it.",
      taskPanel,
    ],
    [
      "mp-tp-tab-overview",
      '"Overview" of the Task',
      "Its details again.",
      [...taskPanel, at("chat", "mp-tp-tab-chat")],
    ],
    [
      "mp-tp-status-*",
      "A state in the Task's list",
      "The list closes and it stands on the Task.",
      [...taskPanel, at("chat", "mp-tp-dd-status")],
    ],
    [
      "mp-tp-prio-*",
      "A priority in the Task's list",
      "The list closes and it stands on the Task.",
      [...taskPanel, at("chat", "mp-tp-dd-prio")],
    ],
    [
      "mp-tp-more-rm",
      '"Delete task"',
      "It asks for a second click.",
      [...taskPanel, at("chat", "mp-tp-dd-more")],
      { at: "chat", shows: ["Click again to delete"] },
    ],
    [
      "mp-tp-more-assign",
      '"Reassign…"',
      "The form for another agent.",
      [...taskPanel, at("chat", "mp-tp-dd-more")],
      { opens: "form" },
    ],
    [
      "mp-tp-epic-add",
      '"Add task" under a Planet',
      "The form for a Task.",
      [...taskPanel, at("chat", "mp-tp-dep-*")],
      { opens: "form" },
    ],
    [
      "mp-tp-ek-*",
      "A Task under a Planet",
      "That Task opens.",
      [...taskPanel, at("chat", "mp-tp-dep-*")],
    ],
    [
      "mp-tp-send",
      "The button that sends, with no text",
      "Nothing is sent and the panel stays.",
      [...taskPanel, at("chat", "mp-tp-tab-chat")],
      { at: "chat", shows: ["Overview"] },
    ],
    [
      "mp-tp-dd-*",
      "A list of the Task: its state, its priority, more",
      "The list opens.",
      taskPanel,
    ],
    [
      "mp-tp-dep-*",
      "What the Task belongs to or waits for",
      "That one opens.",
      taskPanel,
    ],
    [
      "mp-tp-dcancel",
      '"Cancel" under the description',
      "The description stands as it was.",
      [...taskPanel, at("chat", "mp-tp-dedit")],
    ],
    [
      "mp-tp-dsave",
      '"Save" under the description',
      "The description is kept.",
      [...taskPanel, at("chat", "mp-tp-dedit")],
    ],
    [
      "mp-tp-dedit",
      '"Edit" at the description',
      "The description can be written.",
      taskPanel,
    ],
    [
      "mp-tp-edit",
      "The pencil of the Task",
      "The plan opens at the Task.",
      taskPanel,
      { page: "project/plan" },
    ],
    [
      "mp-tp-archive",
      '"Archive"',
      "It asks once more, or marks the Task done.",
      taskPanel,
    ],
    [
      "mp-tp-back",
      "The arrow back over the Task",
      "The chat is back.",
      taskPanel,
    ],
    ["mp-tp-close", "The × over the Task", "The chat is back.", taskPanel],
    [
      "keys:mp-chat",
      "The keys of the Task's panel",
      "The panel stays.",
      taskPanel,
      { at: "chat", shows: ["Overview"] },
    ],
    [
      "mp-c-qa-*",
      '"Approve" under a question in the chat',
      "The answer is given.",
      asksInChat,
    ],
    [
      "mp-c-qr-*",
      '"Reject" under a question in the chat',
      "The answer is given.",
      asksInChat,
    ],
    [
      "mp-c-qw-*",
      '"Wait" under a question in the chat',
      "The answer is given.",
      asksInChat,
    ],
  ]),
  frame(
    "chat",
    "mp-c-*",
    "A line of the chat",
    "It is marked.",
    { at: "chat", shows: ["Chat"] },
    { first: asksInChat },
  ),
  ...many("frame", "termpeek", [
    [
      "fv-tp-close",
      '"Close" of the terminal over the page',
      "Only the page is there.",
      undefined,
      { closes: "termpeek" },
    ],
    [
      "keys:FvTermPeek",
      "The keys of the terminal",
      "It stays open.",
      undefined,
      { opens: "termpeek" },
    ],
    [
      "fv-termpeek",
      "The terminal itself",
      "The keys go to it.",
      undefined,
      { opens: "termpeek" },
    ],
  ]).map((r) => ({
    ...r,
    first: [at("view", "mp-today-0")],
    ...(r.name.startsWith("keys:") ? { key: "f9" } : {}),
  })),
  ...many("frame", "waste", [
    [
      "fv-ws-r*",
      "A failure that cost money",
      "What went wrong.",
      waste,
      { opens: "waste", changes: "waste" },
    ],
    [
      "fv-ws-close",
      '"Close"',
      "Only the page is there.",
      waste,
      { closes: "waste" },
    ],
  ]),
  frame(
    "waste",
    "field:Search failures: date, project, words…",
    "The search over the failures",
    "The words stand in the field.",
    { opens: "waste" },
    { first: waste, text: "order" },
  ),
  frame(
    "tabs",
    "mp-tab-back",
    '"Back to workspace" over the terminals',
    "The page is back.",
    { page: "tasks-page" },
    {
      first: [
        at("sidebar", "mp-act-tasks-page"),
        at("view", "mp-tasks-agent-*"),
      ],
    },
  ),
  frame(
    "tabs",
    "mp-tab-new",
    '"New terminal"',
    "A terminal opens.",
    {},
    {
      skip: "it starts a shell of the person using this computer, with their own files and prompt",
    },
  ),
  frame(
    "header",
    "mp-h-vrm-sure",
    '"Delete?" on a machine\'s page',
    "The machine is off the list.",
    {},
    { skip: "the run's machine is needed by the lines after it" },
  ),
  frame(
    "header",
    "mp-h-vrm",
    "The × on a machine's page",
    "It asks whether to delete it.",
    { at: "header", shows: ["Delete?"] },
    {
      first: [at("sidebar", "mp-act-vms"), at("sidebar", "mp-tr-m:sample-pc")],
    },
  ),
  frame(
    "sidebar",
    "mp-tr-a:*",
    "An agent under a project in the side list",
    "Its own page opens.",
    { page: "project/agent" },
    {
      first: [
        at("sidebar", "mp-tr-p:local:sample-docs"),
        // Pressed where the agents are listed already, the arrow would fold them.
        at("sidebar", "mp-tr-chev-p:local:sample-docs/agents", {
          unless: "mp-tr-a:*",
        }),
      ],
    },
  ),
  frame(
    "sidebar",
    "mp-tr-fl:filter",
    '"Showing one machine only" in the side list',
    "Every machine's projects are back.",
    // By the machine, not its project: the machine may stand folded.
    { at: "sidebar", shows: ["sample-docs", "sample-pc"] },
    {
      first: [
        at("sidebar", "mp-act-topology"),
        at("view", "mp-topo-fleet-sample-pc"),
        at("sidebar", "mp-act-projects"),
      ],
    },
  ),
  // ---- the agents at the left, and the tour: last, for they leave something behind
  frame(
    "lcars-side",
    "lcars-agent-*",
    "An agent at the left of the frame",
    "Its terminal is shown.",
    { lacks: ["Cannot show"] },
    { wait: 6 },
  ),
  frame(
    "lights",
    "mp-tutorial",
    '"Tour" at the top left',
    "The guided tour begins, on made-up data.",
    { opens: "tour", at: "tour", shows: ["Skip tour"] },
  ),
  frame(
    "tour",
    "mp-tour-next",
    '"Next" in the tour',
    "The second step.",
    { at: "tour", shows: ["2 of"] },
    { first: [...TOUR] },
  ),
  frame(
    "tour",
    "mp-tour-prev",
    '"Back" in the tour',
    "The first step again.",
    { at: "tour", shows: ["1 of"] },
    { first: [...TOUR, at("tour", "mp-tour-next")] },
  ),
  frame(
    "tour",
    "mp-tour-x",
    "The × of the tour",
    "The tour is over.",
    { closes: "tour" },
    { first: [...TOUR] },
  ),
  frame(
    "tour",
    "mp-tour-skip",
    '"Skip tour"',
    "The tour is over and the made-up fleet's own page is back.",
    { closes: "tour" },
    { first: [...TOUR] },
  ),
  ...(
    [
      ["mp-tour", "A press on the dark part of the tour", undefined, "1 of"],
      ["keys:HvTour", "The keys of the tour", "f9", "1 of"],
      [
        "key:hv_tour_next",
        "The arrow to the right in the tour",
        undefined,
        "2 of",
      ],
    ] as const
  ).map(([name, what, key, shows]) =>
    frame(
      "tour",
      name,
      what,
      `The tour shows step ${shows[0]}.`,
      { at: "tour", shows: [shows] },
      { first: [...TOUR], ...(key ? { key } : {}) },
    ),
  ),
  frame(
    "tour",
    "key:hv_tour_prev",
    "The arrow to the left in the tour",
    "The first step again.",
    { at: "tour", shows: ["1 of"] },
    { first: [...TOUR, at("tour", "mp-tour-next")] },
  ),
  frame(
    "tour",
    "key:hv_tour_close",
    "Escape in the tour",
    "The tour is over.",
    { closes: "tour" },
    { first: [...TOUR] },
  ),
  frame(
    "lcars-side",
    "lcars-ended-label",
    '"+ Ended" at the left',
    "The agents that ended are listed.",
    { changes: "lcars-side", at: "lcars-side", shows: ["− ENDED"] },
    // The window reads a project's agents when the project is opened: the one that ended is of sample-docs.
    { first: [at("sidebar", "mp-tr-p:local:sample-docs")] },
  ),
  frame(
    "sidebar",
    "mp-tr-p:*/agents/ended",
    '"Ended" under a project',
    "Its agents that ended are listed.",
    { changes: "sidebar" },
    {
      first: [
        at("sidebar", "mp-tr-p:local:sample-docs"),
        // Pressed where the agents are listed already, the arrow would fold them.
        at("sidebar", "mp-tr-chev-p:local:sample-docs/agents", {
          unless: "mp-tr-p:*/agents/ended",
        }),
      ],
    },
  ),
  frame(
    "sidebar",
    "mp-tr-p:demo-*",
    "A made-up project of the tour, in the side list",
    "Its page opens.",
    {},
    { skip: UNDER_TOUR },
  ),
  frame(
    "sidebar",
    "mp-tr-chev-p:demo-*",
    "The arrow before a made-up project of the tour",
    "Its lines are shown.",
    {},
    { skip: UNDER_TOUR, notDrawn: true },
  ),
  // ---- the notice
  frame(
    "toast",
    "toast",
    "A notice",
    "It closes.",
    { closes: "toast" },
    { first: [at("header", "mp-seg-mp-terms")] },
  ),
];

// ---- the other pages. What stands on every page of the kind is written once.
const VIEW: ButtonRule[] = [
  frame(
    "view",
    "mp-view",
    "A press on the page itself",
    "Nothing changes on the screen: the keys go to the page from then on.",
    { page: "project/overview" },
  ),
  frame(
    "view",
    "keys:HvView",
    "The keys of the page",
    "The page stays as it is until a key it knows is pressed.",
    { page: "project/overview" },
    { key: "f9" },
  ),
];
/** The choice of fleet over a list: `here` is drawn from this computer, `there` from the second machine. */
const fleets = (
  page: string,
  id: string,
  here: string,
  there: string,
): ButtonRule[] => {
  const line = on(page);
  return [
    line(
      "view",
      `${id}-local`,
      'The fleet choice "This fleet"',
      "Only what is on this computer.",
      { at: "view", shows: [here], lacks: [there] },
    ),
    line(
      "view",
      `${id}-sample-pc`,
      "The fleet choice of the second machine",
      "Only what is on that machine.",
      { at: "view", shows: [there], lacks: [here] },
    ),
    line(
      "view",
      `${id}-all`,
      'The fleet choice "All fleets"',
      "What is on every machine.",
      { at: "view", shows: [here, there] },
      { first: [at("view", `${id}-sample-pc`)] },
    ),
  ];
};
/** The same choice on a project's own page: the page stays that project's, the side list follows the choice. */
const oneProject = (page: string, id: string): ButtonRule[] => {
  const line = on(page);
  const list = { at: "sidebar", changes: "sidebar" };
  return [
    line(
      "view",
      `${id}-local`,
      'The fleet choice "This fleet"',
      "The side list holds only this computer's projects.",
      { ...list, lacks: ["sample-site"] },
    ),
    line(
      "view",
      `${id}-sample-pc`,
      "The fleet choice of the second machine",
      "The side list holds only that machine's projects.",
      { ...list, shows: ["sample-site"], lacks: ["sample-docs"] },
    ),
    line(
      "view",
      `${id}-all`,
      'The fleet choice "All fleets"',
      "The side list holds every project.",
      { ...list, shows: ["sample-site", "sample-docs"] },
      { first: [at("view", `${id}-sample-pc`)] },
    ),
  ];
};
const opensPage = (
  page: string,
  name: string,
  what: string,
  see: string,
  to: string,
  more: More = {},
) => on(page)("view", name, what, see, { page: to }, more);
/** A choice that changes what is listed. */
const choice = (
  page: string,
  name: string,
  what: string,
  see: string,
  after: After = {},
  more: More = {},
) => on(page)("view", name, what, see, { changes: "view", ...after }, more);
/** A button that opens a dialog. */
const dialog = (
  page: string,
  name: string,
  what: string,
  see: string,
  more: More = {},
) => on(page)("view", name, what, see, { opens: "form" }, more);

/** The form of a secret there is, opened from its row: "Edit" is drawn under the pointer only. */
const editSecret = [
  at("view", "mp-sec-sample-courier-token", { hover: true }),
  at("view", "mp-sec-edit-sample-courier-token"),
];

/**
 * What is chosen in a new template's form before a control in it is pressed. The first of each choice is the one a new form
 * has, and a press on it rightly changes nothing: such a press passed only where the form was still drawn short before it.
 */
export const BUILDER_FIRST: Record<string, Step[]> = {
  "mp-bld-way-*": [at("view", "mp-bld-way-describe")],
  "mp-bld-from-*": [at("view", "mp-bld-from-builder", { wait: 3 })],
  "mp-bld-class-*": [at("view", "mp-bld-class-codex")],
  "mp-bld-skill-*": [at("view", "mp-bld-from-builder", { wait: 3 })],
  "mp-bld-tool-*": [at("view", "mp-bld-from-builder", { wait: 3 })],
  "mp-bld-scope-*": [at("view", "mp-bld-scope-fleet")],
  "mp-bld-reset": [at("view", "mp-bld-from-builder", { wait: 3 })],
};

const DASHBOARD: ButtonRule[] = [
  opensPage(
    "dashboard",
    "mp-dk-money",
    "The money at the top",
    "The page Spend opens.",
    "spend",
  ),
  choice(
    "dashboard",
    "mp-dk-c-needs",
    'The tab "Needs you"',
    "Only what waits for the owner.",
    // The board further down names every Task that is worked on, where the rest of the page is shown: no text of a
    // working Task can be held to be gone.
    { at: "view", shows: [ASK_STAGING] },
  ),
  choice(
    "dashboard",
    "mp-dk-c-unseen",
    'The tab "Finished, not looked at"',
    "What was reported and nobody looked at: nothing here, and the page says so.",
    { at: "view", shows: ["Nothing here."], lacks: [ASK_STAGING] },
  ),
  choice(
    "dashboard",
    "mp-dk-c-working",
    'The tab "Working"',
    "Only the agents that work.",
    { at: "view", lacks: [ASK_STAGING] },
  ),
  choice(
    "dashboard",
    "mp-dk-c-ready",
    'The tab "Ready"',
    "Only the Tasks that are ready.",
    { at: "view", lacks: [ASK_STAGING] },
  ),
  choice(
    "dashboard",
    "mp-dk-c-done",
    'The tab "Done"',
    "What was done in the last 7 days: nothing here, and the page says so.",
    { at: "view", shows: ["Nothing here."], lacks: [ASK_STAGING] },
  ),
  opensPage(
    "dashboard",
    "mp-dk-r-dec_*",
    "A decision in the list",
    "The page Decisions opens.",
    "decisions",
  ),
  choice(
    "dashboard",
    "mp-dk-act-l*",
    "A project's name over the activity chart",
    "Only its columns stay, on their own scale.",
  ),
  choice(
    "dashboard",
    "mp-dk-act-all",
    '"All projects" over the activity chart',
    "Every project's columns are back.",
    {},
    { first: [at("view", "mp-dk-act-l*")] },
  ),
  choice(
    "dashboard",
    "mp-dk-actc-*",
    "A column of the activity chart",
    "Only that project's columns stay.",
  ),
  opensPage(
    "dashboard",
    "mp-dk-bm-*",
    '"more" under a column of the board',
    "The Tasks of that project.",
    "project/tasks",
  ),
  opensPage(
    "dashboard",
    "mp-dk-m-all",
    '"View all" over the machines',
    "The page of all machines.",
    "machines",
  ),
  opensPage("dashboard", "mp-dk-heat-*", "A machine", "Its own page.", "vm"),
];

const TASKS: ButtonRule[] = [
  choice(
    "tasks",
    "mp-tasks-fin-*",
    '"finished · show" under a project',
    "The finished Tasks are listed too.",
    { changes: "view" },
    {
      first: [
        at("view", "mp-tasks-open-sample-shop", {
          maybe: true,
          unless: "mp-tasks-fin-sample-shop",
        }),
      ],
    },
  ),
  choice(
    "tasks",
    "mp-tasks-open-*",
    '"Show its tasks" of another project',
    "That project's Tasks are listed.",
  ),
];

const PROJECTS: ButtonRule[] = [
  opensPage(
    "projects",
    "mp-pj-*-dec",
    '"Open Decisions" on a project',
    "The page Decisions.",
    "decisions",
  ),
  dialog("projects", "mp-pj-new", '"New project"', "Its form opens."),
  dialog(
    "projects",
    "mp-pj-register",
    '"Register a project"',
    "Its form opens.",
  ),
  opensPage("projects", "mp-pj-*", "A project", "Its own page.", "project"),
  // ---- what stands in the two forms; nothing is created or registered by these presses
  on("projects")(
    "form",
    "field:my-project",
    "The new project's name",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-pj-new")], text: "sample-new" },
  ),
  on("projects")(
    "form",
    "field:What the project is for",
    "The new project's description",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-pj-new")], text: "A made-up project" },
  ),
  on("projects")(
    "form",
    "field:Feature*",
    "A feature's title",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-pj-new")], text: "A basket" },
  ),
  on("projects")(
    "form",
    "field:Note (optional)*",
    "A feature's note",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-pj-new")], text: "For two cups" },
  ),
  on("projects")(
    "form",
    "mp-f-rows-features-*-x",
    "The cross on a feature's row",
    "The row goes.",
    { opens: "form", changes: "form" },
    {
      first: [at("view", "mp-pj-new"), at("form", "mp-f-rows-features-add")],
    },
  ),
  on("projects")(
    "form",
    "mp-f-rows-features-add",
    '"Add feature"',
    "Another empty row stands in the list.",
    { opens: "form", changes: "form" },
    { first: [at("view", "mp-pj-new")] },
  ),
  on("projects")(
    "form",
    "mp-f-sw-github",
    "The switch for a private GitHub repository",
    "It is on, or off.",
    { opens: "form", changes: "form" },
    { first: [at("view", "mp-pj-new")] },
  ),
  on("projects")(
    "form",
    "mp-reg-again",
    '"Read again" over the GitHub list',
    "The list is read again; the form stays open.",
    { opens: "form" },
    // The button is off while the lists are read as the form opens.
    { first: [at("view", "mp-pj-register", { wait: 15 })] },
  ),
  on("projects")(
    "form",
    "field:/path/to/repo or https://github.com/owner/name",
    "The folder path or GitHub address",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-pj-register")], text: "/tmp/sample-repo" },
  ),
  on("projects")(
    "form",
    "mp-reg-to-*",
    "A machine under the typed folder",
    "It is the chosen one.",
    { opens: "form" },
    {
      first: [
        at("view", "mp-pj-register"),
        at("form", "field:/path/to/repo or https://github.com/owner/name", {
          text: "/tmp/sample-repo",
        }),
      ],
    },
  ),
];

const OVERVIEW: ButtonRule[] = [
  opensPage(
    "project-overview",
    "mp-ov-money",
    "The money at the top",
    "The page Spend opens.",
    "spend",
  ),
  on("project-overview")(
    "view",
    "mp-k-needs",
    'The tile "Needs you"',
    "What waits: the page Mailbox or Decisions.",
    { lacks: ["NOW ON THIS PROJECT"], page: "mailbox" },
  ),
  opensPage(
    "project-overview",
    "mp-ag-open",
    '"Open table" over the agents',
    "The project's agents.",
    "project/agents",
  ),
  opensPage(
    "project-overview",
    "mp-ag-chip-*",
    "An agent",
    "Its own page.",
    "project/agent",
  ),
  opensPage(
    "project-overview",
    "mp-ag-wait-*",
    "An agent that asks",
    "Its own page.",
    "project/agent",
  ),
  opensPage(
    "project-overview",
    "mp-pa-open",
    '"Open full activity"',
    "The project's activity.",
    "project/activity",
  ),
];

const BOARD = oneProject("project-board", "mp-board-fleet");

const PROJECT_TASKS: ButtonRule[] = [
  opensPage(
    "project-tasks",
    "mp-epics-hint",
    '"Planets open"',
    "The view of the Planets.",
    "project/epics",
  ),
  choice(
    "project-tasks",
    "mp-tm-agents",
    'The view "By agent"',
    "One row for each agent.",
  ),
  choice(
    "project-tasks",
    "mp-tm-kanban",
    'The view "Board"',
    "The columns are back.",
    {},
    { first: [at("view", "mp-tm-agents")] },
  ),
  choice(
    "project-tasks",
    "field:Search tasks or #id",
    "The search",
    "Only the Tasks with the text stay.",
    {
      at: "view",
      // The start of the title: in a narrow window the card ends it in "…".
      shows: ["The cart total ignores"],
      lacks: ["Check for outdated packages every night"],
    },
    { text: "cart total" },
  ),
  choice(
    "project-tasks",
    "mp-tq-x",
    "The × of the search",
    "Every Task is back.",
    {
      at: "view",
      // A Task the search had hidden. A decision is no card of the board (task P30.SS2.SH3.T1).
      shows: ["Check for outdated packages every night"],
    },
    {
      first: [at("view", "field:Search tasks or #id", { text: "cart total" })],
    },
  ),
  choice(
    "project-tasks",
    "mp-tqk-blocked",
    'The filter "Blocked"',
    "Only the blocked Tasks.",
    { at: "view", lacks: ["The cart total ignores the delivery cost"] },
    { late: 1 },
  ),
  choice(
    "project-tasks",
    "mp-tqk-waiting",
    'The filter "Waiting"',
    "Only the Tasks that wait for another: none here.",
    { at: "view", lacks: ["The cart total ignores the delivery cost"] },
    { late: 1 },
  ),
  choice(
    "project-tasks",
    "mp-tqk-urgent",
    'The filter "High+"',
    "Only the Tasks of high priority.",
    {},
    { late: 1 },
  ),
  choice(
    "project-tasks",
    "mp-t-dense",
    '"Compact cards"',
    "Each card is its title only.",
  ),
  dialog("project-tasks", "mp-t-add", '"New Task"', "The form for a new Task."),
  on("project-tasks")(
    "view",
    "field:Filter agents",
    "The filter in the list of agents",
    "The words stand in the field.",
    { page: "project/tasks" },
    { first: [at("view", "mp-tfd")], text: "cmd", late: 2 },
  ),
];

const PROJECT_AGENTS: ButtonRule[] = [
  choice(
    "project-agents",
    "mp-agt-all",
    "The box over the list",
    "Every agent is ticked, and what can be done with them is offered.",
    { at: "view", shows: ["Clear"] },
  ),
  choice(
    "project-agents",
    "mp-agt-c-*",
    "The box of an agent",
    "The agent is ticked, and what can be done with it is offered.",
    { at: "view", shows: ["Clear"] },
  ),
  choice(
    "project-agents",
    "mp-agt-h-name",
    'The column "Name"',
    "The list is sorted by it.",
  ),
  choice(
    "project-agents",
    "mp-agt-h-*",
    "The head of a column",
    "The list is sorted by it, with an arrow beside it.",
    {},
    { each: true },
  ),
  dialog(
    "project-agents",
    "mp-agt-add",
    '"Add Agent"',
    "The form for a new agent.",
  ),
  opensPage(
    "project-agents",
    "mp-agt-r-*",
    "An agent of the list",
    "Its own page.",
    "project/agent",
  ),
  choice(
    "project-agents",
    "mp-agt-asleep",
    '"Asleep"',
    "The agents that sleep are listed.",
  ),
];

const PRS: ButtonRule[] = [
  ...oneProject("project-prs", "mp-pr-fleet"),
  on("project-prs")(
    "view",
    "mp-pr-refresh",
    '"Refresh"',
    "The list is read again.",
    { at: "view", shows: ["Show the delivery date on the order page"] },
    { wait: 6 },
  ),
  choice(
    "project-prs",
    "mp-pr-P1.*",
    "A pull request",
    "It opens under its line.",
  ),
];

const PROJECT_MACHINES: ButtonRule[] = [
  dialog(
    "project-machines",
    "mp-pm-attach",
    '"Attach Existing"',
    "The form with the machines that are free.",
  ),
  opensPage(
    "project-machines",
    "mp-vm-row-*",
    "A machine",
    "Its own page.",
    "vm",
  ),
  on("project-machines")(
    "view",
    "mp-pm-ssh-*",
    '"Open editor" of a machine',
    "An editor on that machine.",
    {},
    {
      skip: "it starts the editor of the person using this computer in a terminal, with their own files: no picture of it may be taken",
    },
  ),
];
const PROJECT_SETTINGS: ButtonRule[] = [
  dialog(
    "project-settings",
    "mp-ps-edit",
    '"Edit"',
    "The form with the project's name.",
  ),
];
const PROJECT_INTAKE: ButtonRule[] = [
  opensPage(
    "project-intake",
    "mp-intake-decisions",
    '"Decisions"',
    "The Decisions page opens for this project.",
    "decisions",
  ),
  on("project-intake")(
    "view",
    "mp-intake-refresh",
    '"Refresh"',
    "The project's grilling rounds and spec are read again.",
    { same: "view" },
  ),
  opensPage(
    "project-intake",
    "mp-intake-open-proposal",
    '"Open proposal on Plan page"',
    "The project's Plan page opens to show the proposal.",
    "project/plan",
  ),
  on("project-intake")(
    "view",
    "mp-intake-spec-open",
    '"Open file"',
    "The spec file opens in the default viewer.",
    {},
    { skip: BROWSER },
  ),
  on("project-intake")(
    "view",
    "mp-intake-spec-approve",
    '"Approve"',
    "The spec approval decision is answered.",
    { changes: "view" },
    { skip: "shown only when a spec approval decision waits" },
  ),
  on("project-intake")(
    "view",
    "mp-intake-spec-decisions",
    '"See it on Decisions"',
    "The Decisions page opens for this project.",
    { changes: "view" },
    { skip: "shown only when a yes to the spec was not accepted" },
  ),
  on("project-intake")(
    "view",
    "mp-intake-ans-*",
    '"Answer" on a grilling question',
    "The grilling question's held decision is answered.",
    { changes: "view" },
    { skip: "shown only when a grilling round waits" },
  ),
  on("project-intake")(
    "view",
    "mp-intake-r*-all",
    '"Accept recommended" on a grilling round',
    "Every waiting question in the round is answered with its recommended option.",
    { changes: "view" },
    {
      skip: "shown only when a grilling round has more than one waiting question",
    },
  ),
  on("project-intake")(
    "view",
    "mp-intake-retry",
    '"Try again"',
    "The project's grilling and spec state is read again.",
    { same: "view" },
    { skip: "shown only when reading project intake fails" },
  ),
];

const artifactTabs = (page: string): ButtonRule[] => [
  opensPage(
    page,
    "mp-art-tab-plan",
    'The tab "Plan"',
    "The plan as cards.",
    "artifacts",
  ),
  opensPage(
    page,
    "mp-art-tab-tree",
    'The tab "Breakdown"',
    "The plan as a tree.",
    "artifacts",
  ),
  opensPage(
    page,
    "mp-art-tab-map",
    'The tab "Map"',
    "The plan as a map.",
    "artifacts",
  ),
  choice(
    page,
    "mp-art-i-sd-local-sample-shop",
    "The plan of sample-shop in the list",
    "That plan is on the page.",
    { at: "view", shows: ["2 Planets"] },
  ),
  on(page)(
    "view",
    "mp-art-i-*",
    "A plan in the list",
    "That plan is on the page.",
    { page: "artifacts" },
  ),
  // A proposal that waits (proposalview.js). The sample fleet has none, so neither is drawn there.
  on(page)(
    "view",
    "mp-art-approve",
    '"Approve" over a proposal',
    "The proposal is the project's plan.",
    { changes: "view" },
    { skip: "the sample fleet has no proposal", notDrawn: true },
  ),
  on(page)(
    "view",
    "mp-art-proposal-link",
    '"See it as a list" or "See it on the map" over a proposal',
    "The other of Breakdown and Map.",
    { changes: "view" },
    { skip: "the sample fleet has no proposal", notDrawn: true },
  ),
  on(page)(
    "view",
    "mp-art-edit-close",
    '"Close" on the entry under "Change the proposal"',
    "The entry and its controls are gone from the card, and its side panel closes.",
    { changes: "view" },
    { skip: "the sample fleet has no proposal", notDrawn: true },
  ),
];

/** The tree of a plan (planeditview.js), on the project's own page and under Artifacts. */
// `deepest`: what opens a plan that has Targets, where the plan the page opens on has none.
const treeOf = (
  page: string,
  ns: string,
  deepest: Step[] = [],
): ButtonRule[] => [
  choice(
    page,
    `mp-pe-${ns}-sort-priority`,
    'The order "Priority"',
    "The most urgent stand first, and the button is lit.",
  ),
  on(page)(
    "view",
    `mp-pe-${ns}-sort-mine`,
    '"My order"',
    "The order of the plan.",
    { page: page === "plan-tree" ? "artifacts" : "project" },
    { first: [at("view", `mp-pe-${ns}-sort-priority`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-col`,
    '"Collapse all"',
    "Only the Planets are listed.",
    { at: "view", lacks: ["Space Station Checkout"] },
    // Under Artifacts the plan opens with its Planets only (task P31.SS1.SH1.T37): there it is opened first, and the rows
    // of the opened levels are read from the store before they are listed.
    page === "plan-tree"
      ? { first: [at("view", `mp-pt-${ns}-exp`, { looks: 4 })] }
      : {},
  ),
  choice(
    page,
    `mp-pt-${ns}-exp`,
    '"Expand all"',
    "Every line of the plan is listed.",
    {},
    { first: [at("view", `mp-pt-${ns}-col`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-to-feature`,
    '"Show Space Stations"',
    "The plan is open down to the Space Stations.",
    {},
    { first: [at("view", `mp-pt-${ns}-col`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-to-sprint`,
    '"Show Ships"',
    "The plan is open down to the Ships.",
    {},
    { first: [at("view", `mp-pt-${ns}-col`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-to-task`,
    '"Show Tasks"',
    "The plan is open down to the Tasks.",
    {},
    { first: [at("view", `mp-pt-${ns}-col`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-to-item`,
    '"Show Targets"',
    "The plan is open down to the Targets.",
    {},
    {
      first: [...deepest, at("view", `mp-pt-${ns}-col`)],
      // Last of its page: a plan picked for it stays picked.
      ...(deepest.length ? { late: 1 } : {}),
    },
  ),
  choice(
    page,
    `mp-pt-${ns}-tw-*`,
    "The arrow before a line",
    "What is under it is shown or hidden.",
  ),
];

// The row's priority chip. Its name also fits the menu it opens, and the first line that fits a control has it, so
// this one stands after the menu's own lines (planPanel).
const rowPriority = (page: string, ns: string): ButtonRule =>
  choice(
    page,
    `mp-pe-${ns}-row-prio-*`,
    "The priority of a line",
    "A small menu with the four priorities.",
    { at: "view", shows: ["Urgent"] },
  );

const mailboxLine = on("mailbox");
const MAILBOX: ButtonRule[] = [
  choice(
    "mailbox",
    "mp-mb-f-open",
    'The filter "All open"',
    "Everything that is open.",
  ),
  choice(
    "mailbox",
    "mp-mb-f-needs",
    'The filter "Needs you"',
    "Only what waits for the owner.",
    {},
    { first: [at("view", "mp-mb-f-open")] },
  ),
  choice(
    "mailbox",
    "mp-mb-f-snoozed",
    'The filter "Snoozed"',
    "What was put off: nothing.",
    { at: "view", lacks: ["The staging certificate ends on Friday."] },
  ),
  choice(
    "mailbox",
    "mp-mb-f-done",
    'The filter "Done"',
    "What is done: nothing.",
    { at: "view", lacks: ["The staging certificate ends on Friday."] },
  ),
  opensPage(
    "mailbox",
    "mp-mb-dec-open",
    "The line about the decisions that wait",
    "The page Decisions.",
    "decisions",
    { first: [at("view", "mp-mb-f-needs")] },
  ),
  mailboxLine(
    "view",
    "mp-mb-bell",
    "The bell",
    "It is crossed out: no notices from now on.",
    { changes: "view" },
  ),
  choice(
    "mailbox",
    "mp-mb-ask-*-w",
    "The line of a question, with what is open under it",
    "It is marked.",
    {},
    { skip: "it takes no press of its own: the line in it does" },
  ),
];

const SHIPSLOG: ButtonRule[] = [
  ...fleets("shipslog", "mp-sl-fleet", "sample-shop", "sample-site"),
  choice(
    "shipslog",
    "mp-sl-sd-pop",
    'The choice "Spacedock"',
    "A list of the projects opens.",
    { at: "view", shows: ["All spacedocks"] },
    { late: 2 },
  ),
  choice(
    "shipslog",
    "mp-sl-sd-all",
    '"All spacedocks" in that list',
    "The list closes and every project's lines are there.",
    { at: "view", shows: ["All spacedocks (3)"] },
    { first: [at("view", "mp-sl-sd-pop")] },
  ),
  choice(
    "shipslog",
    "mp-sl-sd-*",
    "A project in that list",
    "Only that project's lines.",
    { at: "view", lacks: ["All spacedocks (3)"] },
    { first: [at("view", "mp-sl-sd-pop")], late: 1 },
  ),
  choice(
    "shipslog",
    "mp-sl-n-sd_*",
    "A project in the chain of command",
    "Only that project's lines, with its agents under it.",
  ),
  choice(
    "shipslog",
    "mp-sl-n-admiral",
    '"Fleet Admiral (all)" in the chain of command',
    "Every line again.",
    {},
    { first: [at("view", "mp-sl-n-sd_*")] },
  ),
];

const BUGS: ButtonRule[] = [
  dialog("bugs", "mp-bug-new", '"Report a bug"', "The form for a bug."),
  choice(
    "bugs",
    "mp-bug-s-closed",
    'The state "Closed"',
    "Only the closed bugs, and the choice is lit.",
  ),
  choice(
    "bugs",
    "mp-bug-s-all",
    'The state "All"',
    "Every bug.",
    {},
    { first: [at("view", "mp-bug-s-closed")] },
  ),
  choice(
    "bugs",
    "mp-bug-s-*",
    "Another state",
    "Only the bugs in that state, and the choice is lit.",
    {},
    { each: true },
  ),
];

const SPEND: ButtonRule[] = [
  ...(["rank", "task", "workflow"] as const).map((by) =>
    choice(
      "spend",
      `mp-sp-f-${by}`,
      `The view by ${by}`,
      "The list is by that, and the button is lit.",
    ),
  ),
  choice(
    "spend",
    "mp-sp-f-ship",
    "The view by ship",
    "The list is by ship.",
    {},
    { first: [at("view", "mp-sp-f-rank")] },
  ),
  choice(
    "spend",
    "mp-sp-f-spacedock",
    "The view by spacedock",
    "The list is by project.",
    {},
    { first: [at("view", "mp-sp-f-rank")] },
  ),
  opensPage(
    "spend",
    "mp-sp-money",
    "The money at the top",
    "The page Spend, where it is already.",
    "spend",
  ),
];

const MACHINES: ButtonRule[] = [
  choice(
    "machines",
    "mp-mo-st-offline",
    'The filter "Not connected"',
    "None: both are online.",
    { at: "view", lacks: ["1 working · sample-pc"] },
  ),
  choice(
    "machines",
    "mp-mo-st-all",
    'The filter "All"',
    "Both machines.",
    {},
    { first: [at("view", "mp-mo-st-offline")] },
  ),
  choice(
    "machines",
    "mp-mo-st-*",
    "Another filter",
    "Only the machines in that state, and the choice is lit.",
    {},
    { each: true },
  ),
  choice(
    "machines",
    "mp-mo-g-none",
    'Grouped by "None"',
    "One list.",
    {},
    { first: [at("view", "mp-mo-g-project")] },
  ),
  choice(
    "machines",
    "mp-mo-g-*",
    "Grouped by another thing",
    "The machines stand in groups.",
    {},
    { each: true },
  ),
  choice(
    "machines",
    "mp-mo-h-*",
    "The head of a column",
    "The list is sorted by it, with an arrow beside it.",
    {},
    { each: true },
  ),
  choice(
    "machines",
    "field:Search machines, hosts, projects",
    "The search",
    "Only the machine with the text stays.",
    { at: "view" },
    { text: "sample-pc" },
  ),
  opensPage(
    "machines",
    "mp-mo-heat-*",
    "The square of a machine",
    "Its own page.",
    "vm",
  ),
  opensPage(
    "machines",
    "mp-mo-r-*",
    "A machine of the list",
    "Its own page.",
    "vm",
  ),
  opensPage(
    "machines",
    "mp-mo-money",
    "The money at the top",
    "The page Spend opens.",
    "spend",
  ),
];

const CLIPBOARD: ButtonRule[] = [
  on("clipboard")(
    "view",
    "mp-clip-copy-*",
    '"Copy" on a snippet',
    "Its text is on the clipboard and a notice says so.",
    { out: "Review the diff for missing test", shows: ["Copied"] },
  ),
  choice(
    "clipboard",
    "mp-clip-pin-*",
    "The pin of a snippet",
    "It is no longer pinned.",
  ),
  on("clipboard")("view", "mp-clip-c*", "A snippet", "It is marked.", {
    page: "clipboard",
  }),
  // These two are drawn on the marked snippet only.
  dialog(
    "clipboard",
    "mp-clip-edit-*",
    "The pencil of the marked snippet",
    "The form with that snippet.",
    { first: [at("view", "mp-clip-c*")] },
  ),
  choice(
    "clipboard",
    "mp-clip-rm-*",
    "The cross of the marked snippet",
    'It becomes "Are you sure?" for 3 seconds; nothing is deleted yet.',
    { at: "view", shows: ["Are you sure?"] },
    { first: [at("view", "mp-clip-c*")] },
  ),
];

const oneAssimilation = at("view", "mp-as-row-0", { wait: 3 });
const ASSIMILATIONS: ButtonRule[] = [
  dialog(
    "assimilations",
    "mp-as-new",
    '"New Assimilation"',
    "The form for one.",
  ),
  choice(
    "assimilations",
    "mp-as-row-0",
    "The row of the Assimilation",
    "Its own page: what to understand, and that it stops after the findings.",
    {
      page: "assimilations",
      shows: ["What to understand", "None: it stops after the findings."],
      at: "view",
    },
    { wait: 3 },
  ),
  choice(
    "assimilations",
    "mp-as-row-0-s0",
    "The Species on that row",
    "The Assimilation's page at that Species: its program, and no report yet.",
    {
      page: "assimilations",
      shows: ["Program", "No report yet: the Scan writes it"],
      at: "view",
    },
    { wait: 3 },
  ),
  // The page of that Assimilation, opened from its row.
  on("assimilations")(
    "view",
    "mp-as-build",
    '"Build" while its Scan runs',
    'A notice says "Not ready to build"; nothing starts.',
    { shows: ["Not ready to build"] },
    { first: [oneAssimilation] },
  ),
  choice(
    "assimilations",
    "mp-as-stop",
    '"Stop" of the Assimilation',
    'It becomes "Click again to stop"; nothing is stopped yet.',
    {
      at: "view",
      shows: ["Click again to stop"],
      fleetctl: {
        args: ["assimilation", "list", "--json"],
        has: '"Scanning"',
      },
    },
    { first: [oneAssimilation] },
  ),
  on("assimilations")(
    "view",
    "mp-as-tab-species:old-shop",
    "The tab of the Species, which is open already",
    "It stays: the program, and no report yet.",
    {
      page: "assimilations/species:old-shop",
      at: "view",
      shows: ["No report yet: the Scan writes it"],
    },
    { first: [oneAssimilation] },
  ),
  choice(
    "assimilations",
    "mp-as-tab-grilling",
    'The tab "Grilling"',
    "It says when the grilling starts, or that there is none.",
    { at: "view", shows: ["Grilling starts once every Scan's findings"] },
    { first: [oneAssimilation] },
  ),
  choice(
    "assimilations",
    "mp-as-tab-spec",
    'The tab "Spec"',
    "It says that there is no spec yet.",
    { at: "view", shows: ["No spec yet"] },
    { first: [oneAssimilation] },
  ),
  choice(
    "assimilations",
    "mp-as-tab-tickets",
    'The tab "Tickets"',
    "It says that there are no tickets yet.",
    { at: "view", shows: ["No tickets yet"] },
    { first: [oneAssimilation] },
  ),
];

const MACHINE: ButtonRule[] = [
  opensPage(
    "machine",
    "mp-vm-ov-p-*",
    "A project on the machine",
    "Its own page.",
    "project",
  ),
];

// ---- what the list of the drawn controls asked for beside the lines above
/** What a line of a plan opens beside it. */
// `move` opens a line that has another after it: the move buttons of an only or a last line are greyed out, and a
// greyed button is no control.
const planPanel = (
  page: string,
  ns: string,
  open: Step[],
  move: Step[] = open,
): ButtonRule[] => [
  ...many(page, "view", [
    [
      `mp-pe-${ns}-panel-prio-*-menu`,
      "The priority beside the plan, with its list open",
      "The list closes.",
      [...open, at("view", `mp-pe-${ns}-panel-prio-*`)],
    ],
    [
      `mp-pe-${ns}-panel-prio-*-*`,
      "A priority in the list",
      "The list closes and it stands on the Task.",
      [...open, at("view", `mp-pe-${ns}-panel-prio-*`)],
    ],
    [
      `mp-pe-${ns}-panel-prio-*`,
      "The priority beside the plan",
      "The list of priorities.",
      [...open],
    ],
    [
      `mp-pe-${ns}-panel-status-*`,
      "The state beside the plan",
      "The list of states.",
      [...open],
    ],
    [
      `mp-pe-${ns}-row-prio-*-menu`,
      "The priority on a line, with its list open",
      "The list closes.",
      [at("view", `mp-pe-${ns}-row-prio-*`)],
    ],
    [
      `mp-pe-${ns}-row-prio-*-*`,
      "A priority in a line's list",
      "The list closes and it stands on the line.",
      [at("view", `mp-pe-${ns}-row-prio-*`)],
    ],
    [
      `mp-pe-${ns}-form-prio-high`,
      "A priority in the form",
      "The choice is lit.",
      [...open, at("view", `mp-pe-${ns}-edit`)],
    ],
    [
      `mp-pe-${ns}-form-prio-*`,
      "A priority in the form",
      "The choice is lit.",
      [...open, at("view", `mp-pe-${ns}-edit`)],
      { at: "view", shows: ["Save"] },
    ],
    [
      `keys:mp-pe-${ns}-form`,
      "The keys of the form",
      "The form stays open.",
      [...open, at("view", `mp-pe-${ns}-edit`)],
      { at: "view", shows: ["Save"] },
    ],
    [
      `mp-pe-${ns}-cancel`,
      '"Cancel" under the words',
      "The words stand as they were.",
      [...open, at("view", `mp-pe-${ns}-edit`)],
    ],
    [
      `mp-pe-${ns}-save`,
      '"Save" under the words, with nothing changed',
      "The form closes.",
      [...open, at("view", `mp-pe-${ns}-edit`)],
    ],
    [
      `mp-pe-${ns}-edit`,
      '"Edit"',
      "The title and the details can be written.",
      [...open],
    ],
    [
      `mp-pe-${ns}-down`,
      '"Move down"',
      "The line moves one place down.",
      [...move],
      { moves: "down" },
    ],
    [
      `mp-pe-${ns}-up`,
      '"Move up"',
      "The line moves one place up.",
      [...move, at("view", `mp-pe-${ns}-down`, { maybe: true, wait: 3 })],
      { moves: "up" },
    ],
    [
      `mp-pe-${ns}-top`,
      '"To top"',
      "The line is the first of its own.",
      [...move, at("view", `mp-pe-${ns}-down`, { maybe: true, wait: 3 })],
      { moves: "top" },
    ],
    [
      `mp-pe-${ns}-close`,
      "The × beside the plan",
      "Only the plan is there.",
      [...open],
    ],
  ]),
  ...(
    [
      ["field:Title", "The title of a line of the plan", "Another title"],
      [
        "field:What it is, and how to know it is done",
        "The details of a line of the plan",
        "Other details",
      ],
    ] as const
  ).map(([name, what, text]) =>
    on(page)(
      "view",
      name,
      what,
      "The words stand in the field.",
      { at: "view", shows: ["Save"] },
      { first: [...open, at("view", `mp-pe-${ns}-edit`)], text },
    ),
  ),
  on(page)(
    "view",
    `mp-pe-${ns}-start`,
    '"Start work"',
    "Agents start on what is under it.",
    {},
    { skip: AGENT },
  ),
  on(page)(
    "view",
    `mp-pe-${ns}-undrop`,
    '"Put them back" after "Cancel"',
    "The form is open again with the words that were dropped.",
    { at: "view", shows: ["Save"] },
    {
      first: [
        ...open,
        at("view", `mp-pe-${ns}-edit`),
        at("view", "field:Title", { text: "Dropped title" }),
        at("view", `mp-pe-${ns}-cancel`),
      ],
    },
  ),
];
/**
 * Under Artifacts: one project's plan on screen with every line open. The page shows the plan it showed last, and sample-docs
 * has no Task with another after it: there "Move" is greyed out.
 */
const treeOfPlan = (project: string): Step[] => [
  at("view", `mp-art-i-sd-local-${project}`),
  at("view", "mp-art-tab-tree"),
  at("view", `mp-pt-a:sd|local:${project}-exp`, { looks: 4 }),
];
/**
 * The menu a right press opens on a line or a card of a plan (planmenu.js, task P33.SS1.SH2.T1): `on` are its lines as
 * [name, what it is, what is pressed first], `task` opens it on a Task that has another after it.
 */
const planMenu = (
  page: string,
  ns: string,
  lines: [string, string, Step[]?][],
  task: Step[],
  /** Opens it on a Task that no agent works on; without it, "Split…" is greyed on the page's Task. */
  free?: Step[],
  /** What "Open" shows: a page of plan rows has the panel in it. */
  opened: After = { at: "view", changes: "view", shows: ["Details"] },
): ButtonRule[] => {
  const item = (key: string) => `mp-pe-${ns}-ctx-${key}`;
  const roll = (key: string) => [...task, at("view", item(key))];
  // Up and To top are greyed on the first of its own, and a greyed line is no control: it is moved down first. A hidden
  // window draws only when it is looked at: with too few looks the next press goes to the old menu, still on the picture.
  const lower = [
    ...roll("move"),
    at("view", item("move-down"), { maybe: true, wait: 3, looks: 4 }),
    ...roll("move"),
  ];
  return [
    ...many(page, "view", [
      ...lines.map(
        ([name, what, first]): Short => [
          `right:${name}`,
          `${what}, pressed with the right button`,
          "The menu of what can be done with it.",
          first,
          { at: "view", changes: "view", shows: ["Change priority"] },
        ],
      ),
      [
        item("open"),
        '"Open" in the menu of a line',
        "It opens beside the plan.",
        task,
        opened,
      ],
      [
        item("prio"),
        '"Change priority" in the menu of a line',
        "The priorities beside it, with the one of the line above.",
        task,
        { at: "view", changes: "view", shows: ["Urgent", "Same as"] },
      ],
      [
        item("prio-*"),
        "A priority beside the menu",
        "The menu closes and it stands on the line.",
        roll("prio"),
      ],
      [
        item("status"),
        '"Change status" in the menu of a Task',
        "The states beside it.",
        task,
        { at: "view", changes: "view", shows: ["In Progress", "Blocked"] },
      ],
      [
        item("move"),
        '"Move" in the menu of a line',
        "Up, Down and To top beside it.",
        task,
        { at: "view", changes: "view", shows: ["To top"] },
      ],
      [
        item("move-down"),
        '"Down" beside the menu',
        "The menu closes and the line moves one place down.",
        roll("move"),
        { moves: "down" },
      ],
      [
        item("move-up"),
        '"Up" beside the menu',
        "The menu closes and the line moves one place up.",
        lower,
        { moves: "up" },
      ],
      [
        item("move-top"),
        '"To top" beside the menu',
        "The menu closes and the line is the first of its own.",
        lower,
        { moves: "top" },
      ],
      [
        item("edit"),
        '"Edit…" in the menu of a line',
        "The title and the details can be written.",
        task,
        { at: "view", shows: ["Save"] },
      ],
    ]),
    on(page)(
      "view",
      item("split"),
      '"Split…" in the menu of a Task',
      "The dialog that splits it, with two empty tickets.",
      free
        ? { opens: "ticketsplit", at: "ticketsplit", shows: ["Ticket 2"] }
        : {},
      free
        ? { first: free }
        : {
            skip: "it is greyed, and so no control, on a Task an agent works on; the page project-plan presses it on another",
            notDrawn: true,
          },
    ),
    on(page)(
      "view",
      item("activate"),
      '"Activate" in the menu of a line',
      "The Task says To do.",
      {},
      {
        skip: "it is greyed, and so no control, on a Task that is not in Backlog, as the one the menu is opened on here; dev/p33-menu-window.ts presses it, on a made-up fleet",
        notDrawn: true,
      },
    ),
    on(page)(
      "view",
      item("now"),
      '"Start work NOW" in the menu of a line',
      "Agents start on it before anything else.",
      {},
      { skip: AGENT },
    ),
    on(page)(
      "view",
      item("close"),
      '"Close for new Tasks" in the menu of a Planet',
      "The Planets new Tasks can go to, beside it.",
      {},
      {
        skip: "it stands on a Planet only, and the menu is opened here on a Task; dev/p33-split-ticket-window.ts presses it, on a made-up fleet",
        notDrawn: true,
      },
    ),
    on(page)(
      "view",
      item("close-*"),
      "A Planet beside the menu, or Open again",
      "The menu closes and the Planet's panel says where new Tasks go.",
      {},
      {
        skip: "it changes where the other pages' new Tasks go; dev/p33-split-ticket-window.ts picks one, on a made-up fleet",
        notDrawn: true,
      },
    ),
    on(page)(
      "view",
      item("status-*"),
      "A state beside the menu",
      "The menu closes and the Task has that state.",
      {},
      {
        skip: "it changes the state of a Task that the other pages' numbers are held against; dev/p33-menu-window.ts picks one, on a made-up fleet",
      },
    ),
    on(page)(
      "view",
      item("start"),
      '"Start work" in the menu of a line',
      "Agents start on what is under it.",
      {},
      { skip: AGENT },
    ),
    on(page)(
      "view",
      item("back"),
      '"Take back" in the menu of a line',
      "The owner's word to start is taken back.",
      {},
      {
        skip: "it is greyed, and so no control, where no Task was started by hand, and none of the made-up fleet was; dev/p33-menu-window.ts presses it",
        notDrawn: true,
      },
    ),
  ];
};
const CARD = at("view", "mp-plan-card-P2.SS1.SH1.T1");
// ---- the dialog that splits a ticket (ticketsplit.js, task P33.SS1.SH2.T9), opened on a Task no agent works on
const SPLIT_MENU = [at("view", "right:mp-plan-card-P2.SS1.SH1.T1")];
const SPLIT = [...SPLIT_MENU, at("view", "mp-pe-plan-ctx-split")];
const splitPart = (name: string, what: string, see: string, skip: string) =>
  on("project-plan")(
    "ticketsplit",
    name,
    what,
    see,
    {},
    { skip, notDrawn: true },
  );
const SPLIT_ELSEWHERE =
  "the made-up Task has none of these; dev/p33-split-ticket-window.ts presses it, on a ticket that has";
const SPLIT_DIALOG: ButtonRule[] = [
  ...many("project-plan", "ticketsplit", [
    [
      "fsp-t1-after",
      '"After ticket 1" on the second new ticket',
      "It has the tick.",
      SPLIT,
    ],
    [
      "fsp-add",
      '"Add another"',
      "A third empty ticket.",
      SPLIT,
      { at: "ticketsplit", shows: ["Ticket 3"] },
    ],
    [
      "fsp-t2-drop",
      "The cross on the third new ticket",
      "Two are left.",
      [...SPLIT, at("ticketsplit", "fsp-add", { maybe: true })],
      { at: "ticketsplit", lacks: ["Ticket 3"] },
    ],
    [
      "fsp-cancel",
      '"Cancel"',
      "Only the page is there.",
      SPLIT,
      { closes: "ticketsplit" },
    ],
    [
      "fsp-close",
      "The cross at the top",
      "Only the page is there.",
      SPLIT,
      { closes: "ticketsplit" },
    ],
  ]),
  on("project-plan")(
    "ticketsplit",
    "field:*",
    "A field of a new ticket",
    "The words stand in the field.",
    { opens: "ticketsplit" },
    { first: SPLIT, text: "Half of it" },
  ),
  ...(
    [
      ["fsp-t*-after", "The same tick on a third new ticket"],
      ["fsp-t*-drop", "The cross on a fourth new ticket"],
      ["fsp-t*-step-*", "A try-it step on a new ticket"],
      ["fsp-t*-file-*", "A file on a new ticket"],
      ["fsp-t*-target-*", "A Target on a new ticket"],
      [
        "fsp-t*-stays",
        '"Stays with the agent" on a ticket, with an agent at work',
      ],
      ["fsp-none-*", '"Not needed" at a step or a Target'],
      ["fsp-questions", '"Close as not needed" at the open questions'],
    ] as const
  ).map(([name, what]) =>
    splitPart(name, what, "It has the tick.", SPLIT_ELSEWHERE),
  ),
  splitPart(
    "fsp-over",
    '"Start over" at words from before',
    "Two empty tickets.",
    "it is there only when words were typed before; dev/p33-split-ticket-window.ts opens the dialog so",
  ),
  splitPart(
    "fsp-again",
    '"Try again" when the plan could not be read',
    "The ticket is there.",
    "it is there only when the plan cannot be read",
  ),
  splitPart(
    "fsp-save",
    '"Split into 2 tickets"',
    "The dialog closes and the new tickets stand after the original.",
    "it is greyed, and so no control, until all is filled in, and it would change the plan the other pages are held against; dev/p33-split-ticket-window.ts presses it, on a made-up fleet",
  ),
];
// ---- the dialog that splits a Planet, a Space Station or a Ship (planetsplit.js, task P33.SS1.SH2.T6), opened on a Planet. What
// leaves a change in it is not pressed: the draft would stand in the dialog at every press after it.
const PLANET = [
  at("view", "right:mp-plan-P1"),
  at("view", "mp-pe-plan-ctx-split"),
];
const PLANET_ADD = [...PLANET, at("planetsplit", "fps-add")];
const PLANET_BRING = [...PLANET, at("planetsplit", "fps-bring")];
const PLANET_DIALOG: ButtonRule[] = [
  ...many("project-plan", "planetsplit", [
    [
      "fps-fold-*",
      "The arrow before a Space Station or a Ship",
      "What is in it is hidden.",
      PLANET,
    ],
    [
      "fps-row-*",
      "A row of a column",
      "It is chosen, and the foot says so.",
      PLANET,
      { at: "planetsplit", shows: ["1 chosen"] },
    ],
    [
      "fps-add",
      '"Add a Planet"',
      "A field for its title.",
      PLANET,
      { at: "planetsplit", shows: ["Add"], changes: "planetsplit" },
    ],
    [
      "fps-name-no",
      '"Cancel" under that field',
      "The button is back in its place.",
      PLANET_ADD,
      { at: "planetsplit", shows: ["Add a Planet"] },
    ],
    ["fps-bring", '"Bring in a Planet…"', "The plan's other Planets.", PLANET],
    [
      "fps-bring-*",
      "A Planet in that list",
      "It stands beside the first as a column.",
      PLANET_BRING,
    ],
    [
      "fps-away-*",
      "The cross on a Planet brought in",
      "Its column is gone.",
      [...PLANET_BRING, at("planetsplit", "fps-bring-P2")],
    ],
    [
      "fps-cancel",
      '"Cancel" with nothing changed',
      "Only the page is there.",
      PLANET,
      { closes: "planetsplit" },
    ],
    [
      "fps-close",
      "The cross at the top",
      "Only the page is there.",
      PLANET,
      { closes: "planetsplit" },
    ],
  ]),
  on("project-plan")(
    "planetsplit",
    "field:Title of the new Planet",
    "The title of a new Planet",
    "The words stand in the field.",
    { opens: "planetsplit" },
    { first: PLANET_ADD, text: "Lighthouse" },
  ),
  on("project-plan")(
    "planetsplit",
    "keys:FvPlanetSplit",
    "The keys of the dialog: Down",
    "The first row has the outline.",
    { changes: "planetsplit" },
    { first: PLANET, key: "down" },
  ),
  ...(
    [
      ["fps", "The dialog itself: a press gives it the keyboard"],
      ["fps-name-ok", '"Add" under the title of a new Planet'],
      ["fps-name-*", "The pencil on a new Planet"],
      ["fps-here-*", '"Move here" on a column, a Space Station or a Ship'],
      ["fps-open-*", '"Move the open ones only" on a Ship'],
      ["fps-undo", '"Undo"'],
      ["fps-redo", '"Redo"'],
      ["fps-undo-all", '"Undo all"'],
      ["fps-save", '"Save"'],
      ["fps-drop", '"Drop them" when Cancel asks'],
      ["fps-stay", '"Go on" when Cancel asks'],
      ["fps-go-on", '"Go on" at changes from before'],
      ["fps-drop-old", '"Drop" at changes from before'],
      ["fps-read-again", '"Read the plan again and keep my other changes"'],
      ["fps-again", '"Try again" when the plan could not be read'],
    ] as const
  ).map(([name, what]) =>
    on("project-plan")(
      "planetsplit",
      name,
      what,
      "The columns stand as it says.",
      {},
      {
        skip: "it is there, or live, only with changes in the dialog, which would stand in it at every press after; dev/p33-split-planet-window.ts and test/planet-split-dialog.test.ts press it, on a made-up plan",
        notDrawn: true,
      },
    ),
  ),
];
const MORE_OF_PAGES: ButtonRule[] = [
  on("project-plan")(
    "view",
    "mp-plan-none-act",
    "\"Open FleetCommand's plan\", on the First Mate's own Plan page (mp-plan-none)",
    "FleetCommand's plan opens.",
    {},
    {
      skip: "it is there only when the window opens on a First Mate's Plan page kept from before: no press leads to that page; dev/p30-sh4-t12-window.ts presses it, on a made-up fleet",
      notDrawn: true,
    },
  ),
  ...planPanel("project-plan", "plan", [
    // After "Move down" its card may be past the first cards of its column, behind "1 more".
    at("view", "mp-plan-more-todo", {
      maybe: true,
      unless: "mp-plan-card-P1.SS2.SH1.T1",
    }),
    at("view", "mp-plan-card-P1.SS2.SH1.T1"),
  ]),
  ...planMenu(
    "project-plan",
    "plan",
    [
      ["mp-plan-P*", "A line of the plan"],
      ["mp-plan-card-*", "A Task's card"],
    ],
    [at("view", "right:mp-plan-card-P1.SS2.SH1.T1")],
    SPLIT_MENU,
  ),
  ...SPLIT_DIALOG,
  ...PLANET_DIALOG,
  on("project-plan")(
    "view",
    "field:Comment on this card…",
    "A comment on a Task",
    "The words stand in the field.",
    { page: "project/plan" },
    { first: [CARD, at("view", "mp-plan-tab-comments")], text: "Is it done?" },
  ),
  on("project-plan")(
    "view",
    "field:Message the Commander on this task…",
    "A message to the Task's agent",
    "The words stand in the field.",
    { page: "project/plan" },
    { first: [CARD, at("view", "mp-plan-tab-chat")], text: "How far is it?" },
  ),
  on("project-plan")(
    "view",
    "mp-plan-more-*",
    '"more" under a column',
    "The rest of the column.",
    {},
    {
      skip: "it is there only where a column of the board holds more than 20 cards, and none of the made-up fleet does; test/p30-t14-plan-more.test.ts holds it",
      notDrawn: true,
    },
  ),
  ...many("project-plan", "view", [
    [
      "mp-plan-tab-comments",
      '"Comments" beside the plan',
      "What was said about the Task.",
      [at("view", "mp-plan-card-P1.SS2.SH1.T3")],
    ],
    [
      "mp-plan-tab-detail",
      '"Detail" beside the plan',
      "What is recorded of the Task.",
      [
        at("view", "mp-plan-card-P1.SS2.SH1.T3"),
        at("view", "mp-plan-tab-comments"),
      ],
    ],
    [
      "mp-plan-tab-*",
      "Another tab beside the plan",
      "Its own words, or that there is nothing.",
      [CARD],
    ],
    [
      "mp-plan-comment-box",
      "A press beside the comment",
      "The keys go to the field.",
      [CARD, at("view", "mp-plan-tab-comments")],
      { page: "project/plan" },
    ],
    [
      "mp-plan-comment-send",
      '"Comment", with a text',
      "The comment is in the list.",
      [
        CARD,
        at("view", "mp-plan-tab-comments"),
        at("view", "field:Comment on this card…", {
          text: "Is it for every order?",
        }),
      ],
      { at: "view", shows: ["Is it for every order?"] },
    ],
    [
      "mp-plan-comment-raw-*",
      '"Details" of a comment',
      "What the plan keeps of it.",
      [CARD, at("view", "mp-plan-tab-comments")],
    ],
    [
      "mp-plan-msg",
      "A press beside the message",
      "The keys go to the field.",
      [CARD, at("view", "mp-plan-tab-chat")],
      { page: "project/plan" },
    ],
    [
      "mp-plan-msgs",
      '"Show message states"',
      "What became of each message, or that there is none.",
      [CARD, at("view", "mp-plan-tab-chat")],
      { page: "project/plan" },
    ],
    [
      "mp-plan-send",
      '"Send", with no text',
      "Nothing is sent.",
      [CARD, at("view", "mp-plan-tab-chat")],
      { page: "project/plan" },
    ],
    [
      "mp-plan-dc-*",
      "The program to delegate to",
      "The choice is lit.",
      [at("view", "mp-plan-delegate-P2.SS1.SH1.T1")],
    ],
    [
      "mp-plan-dm-*-opus",
      "The model to delegate to",
      "The choice is lit.",
      [
        at("view", "mp-plan-delegate-P2.SS1.SH1.T1"),
        at("view", "mp-plan-dc-*-claude-code", { maybe: true }),
      ],
    ],
    [
      "mp-plan-dm-*",
      "The model to delegate to",
      "The choice is lit.",
      [
        at("view", "mp-plan-delegate-P2.SS1.SH1.T1"),
        at("view", "mp-plan-dc-*-claude-code", { maybe: true }),
      ],
      { page: "project/plan" },
    ],
    [
      "mp-plan-dno-*",
      '"Cancel" of the delegation',
      "The choice of programs is gone.",
      [at("view", "mp-plan-delegate-P2.SS1.SH1.T1")],
    ],
  ]),
  on("project-plan")(
    "view",
    "mp-plan-dgo-*",
    '"Delegate", with a program chosen',
    "An agent starts on the Task.",
    {},
    { skip: AGENT },
  ),
  ...planPanel(
    "project-epics",
    "p:local:sample-shop",
    [
      at("view", "mp-pt-p:local:sample-shop-exp"),
      at("view", "mp-pt-p:local:sample-shop-P1.SS2.SH1.T3"),
    ],
    [
      at("view", "mp-pt-p:local:sample-shop-exp"),
      at("view", "mp-pt-p:local:sample-shop-P1.SS2.SH1.T1"),
    ],
  ),
  ...planMenu(
    "project-epics",
    "p:local:sample-shop",
    [["mp-pt-p:local:sample-shop-P*", "A line of the plan"]],
    [
      at("view", "mp-pt-p:local:sample-shop-exp"),
      at("view", "right:mp-pt-p:local:sample-shop-P1.SS2.SH1.T1"),
    ],
  ),
  ...many("project-epics", "view", [
    [
      "mp-pt-p:local:sample-shop-P*",
      "A line of the plan",
      "It opens beside the plan.",
    ],
  ]),
  // Before the panel's lines: "mp-pe-a:*-down" fits the menu's "mp-pe-a:…-ctx-move-down" too, and the first that fits has it.
  ...planMenu(
    "plan-tree",
    "a:*",
    [["mp-pt-a:*-P*", "A line of the plan"]],
    [...treeOfPlan("sample-shop"), at("view", "right:mp-pt-a:*-P1.SS2.SH1.T1")],
  ),
  ...planPanel(
    "plan-tree",
    "a:*",
    [...treeOfPlan("sample-docs"), at("view", "mp-pt-a:*-P1.SS1.SH1.T1")],
    [...treeOfPlan("sample-docs"), at("view", "mp-pt-a:*-P1.SS1")],
  ),
  ...many("plan-tree", "view", [
    ["mp-pt-a:*-P*", "A line of the plan", "It opens beside the plan."],
  ]),
  ...planPanel(
    "plan-map",
    "m:*",
    [at("view", "mp-pm-m:*-t-*")],
    [at("view", "mp-pm-m:*-s-*")],
  ).filter((r) => !r.name.includes("-row-prio-")),
  ...many("plan-map", "view", [
    [
      "mp-pm-m:*-up",
      "The Ship over the Task beside the map",
      "That Ship is beside the map.",
      [at("view", "mp-pm-m:*-t-*")],
    ],
    ["mp-pm-m:*-p-*", "A Planet on the map", "It opens beside the map."],
    ["mp-pm-m:*-s-*", "A Space Station on the map", "It opens beside the map."],
    ["mp-pm-m:*-t-*", "A Task on the map", "It opens beside the map."],
    [
      "mp-pm-m:*-i-*",
      "A Target on the map",
      "It opens beside the map.",
      [
        at("view", "mp-art-i-sd-local-sample-shop"),
        at("view", "mp-art-tab-map"),
      ],
    ],
    [
      "mp-pm-m:*-r-*",
      "A line of the list beside the map",
      "It opens beside the map.",
      [
        at("view", "mp-art-i-sd-local-sample-shop"),
        at("view", "mp-art-tab-map"),
      ],
    ],
  ]),
  // The same menu on a project's Tasks tab and on the Tasks page (task P33.SS1.SH2.T7). "Open" there is the panel in the chat.
  ...planMenu(
    "project-tasks",
    "tt",
    [
      ["mp-card-P*", "A Task's card", [at("view", "mp-tm-kanban")]],
      ["mp-tl-*", "A Task in the list", [at("view", "mp-tm-agents")]],
    ],
    [at("view", "mp-tm-kanban"), at("view", "right:mp-card-P1.SS2.SH1.T1")],
    undefined,
    { at: "chat", changes: "chat" },
  ),
  // An earlier press of "Show its tasks" leaves another project in view, which folds the shop's Tasks away.
  ...planMenu(
    "tasks",
    "tp",
    [
      [
        "mp-tasks-sample-*",
        "A Task in the list",
        [at("view", "mp-tasks-open-sample-shop", { maybe: true })],
      ],
    ],
    [
      at("view", "mp-tasks-open-sample-shop", { maybe: true }),
      at("view", "right:mp-tasks-sample-shop:P1.SS2.SH1.T1"),
    ],
    // No agent works on this one, so Start work, Start work NOW and Split… are lines that can be pressed.
    [
      at("view", "mp-tasks-open-sample-shop", { maybe: true }),
      at("view", "right:mp-tasks-sample-shop:P2.SS1.SH1.T1"),
    ],
    { at: "chat", changes: "chat" },
  ),
  // "Split…" there opens the same dialog as on the Plan tab, and its controls are pressed on that page.
  ...SPLIT_DIALOG.map(
    ({ first: _, after: __, text: ___, ...line }): ButtonRule => ({
      ...line,
      page: "tasks",
      skip: "the same dialog as on the Plan tab, whose controls are pressed on the page project-plan",
      notDrawn: true,
    }),
  ),
  ...many("project-tasks", "view", [
    [
      "mp-tfd-*",
      "An agent in the list",
      "Only that agent's Tasks.",
      [at("view", "mp-tfd")],
    ],
    ["mp-tfd", '"Agent: All"', "The list of agents."],
    [
      "mp-tl-*",
      "A Task in the list",
      "The Task opens beside the chat.",
      [at("view", "mp-tm-agents")],
      { changes: "chat" },
    ],
    [
      "mp-card-P*",
      "A Task's card",
      "The Task opens beside the chat.",
      undefined,
      { changes: "chat" },
    ],
    [
      "mp-tlane-h-*",
      "An agent over its Tasks",
      "Its Tasks are shown or hidden.",
      [at("view", "mp-tm-agents")],
    ],
  ]),
  ...many("project-agents", "view", [
    [
      "mp-agb-dd-risk",
      '"Set risk" for the marked agents',
      "The list of risks.",
      [at("view", "mp-agt-all")],
    ],
    [
      "mp-agb-risk-*",
      "A risk for the marked agents",
      "The list closes; a notice or the list says what was set.",
      [at("view", "mp-agt-all"), at("view", "mp-agb-dd-risk")],
    ],
    [
      "mp-agb-auto-*",
      "Auto-restart on or off for the marked agents",
      "The list closes; a notice or the list says what was set.",
      [at("view", "mp-agt-all"), at("view", "mp-agb-dd-auto")],
    ],
    [
      "mp-agb-dd-auto",
      '"Auto-restart" for the marked agents',
      "On or off to choose.",
      [at("view", "mp-agt-all")],
    ],
  ]),
  on("project-agents")(
    "view",
    "mp-agb-start",
    '"Start" the marked agents',
    "They start.",
    {},
    { skip: AGENT },
  ),
  on("project-agents")(
    "view",
    "mp-agb-restart",
    '"Restart" the marked agents',
    "They start again.",
    {},
    { skip: AGENT },
  ),
  on("project-agents")(
    "view",
    "mp-agb-stop",
    '"Stop" the marked agents',
    "They stop.",
    {},
    { skip: "the agents of the run are needed by the lines after it" },
  ),
  on("project-agents")(
    "view",
    "mp-agb-clear",
    '"Clear"',
    "No agent is marked.",
    {},
    {
      skip: "it is there only while agents are marked: their boxes have lines of their own",
    },
  ),
  on("project-prs")(
    "view",
    "mp-pr-open-*",
    '"Open link" of a pull request',
    "Its page opens in the browser.",
    {},
    { skip: BROWSER },
  ),
  on("project-prs")(
    "view",
    "mp-pr-approve-*",
    '"Approve"',
    "The pull request is approved.",
    {},
    { skip: OUTSIDE },
  ),
  on("project-prs")(
    "view",
    "mp-pr-merge-*",
    '"Merge"',
    "It asks once more and then merges.",
    {},
    { skip: OUTSIDE },
  ),
  on("project-settings")(
    "view",
    "mp-ps-rm-sure",
    '"Are you sure?"',
    "The project is deleted.",
    {},
    { skip: "the run's project is needed by the lines after it" },
  ),
  ...many("project-settings", "view", [
    [
      "mp-ps-rm",
      '"Delete Project"',
      "It asks whether you are sure.",
      undefined,
      { at: "view", shows: ["Are you sure?"] },
    ],
  ]),
  ...many("project-activity", "view", [
    [
      "mp-pa-f-errors",
      'Only "Errors"',
      "Only the steps that failed.",
      [at("view", "mp-pa-m-steps")],
    ],
    [
      "mp-pa-f-all",
      '"All" steps',
      "Every step again.",
      [at("view", "mp-pa-m-steps"), at("view", "mp-pa-f-errors")],
    ],
    [
      "mp-pa-f-*",
      "Another kind of step",
      "Only the steps of that kind.",
      [at("view", "mp-pa-m-steps")],
    ],
    [
      "mp-pa-ag-*",
      "An agent in the list",
      "Only that agent's runs.",
      [at("view", "mp-pa-ag")],
    ],
  ]),
  on("project-activity")(
    "view",
    "list:rows",
    "The rows of the steps",
    "A press on a row opens it.",
    {},
    {
      skip: "the runtime makes the rows of this list itself; the check cannot name one",
    },
  ),
  on("agent")(
    "view",
    "mp-ag-stop-sure",
    '"Are you sure?"',
    "The agent stops.",
    {},
    { skip: "the run's agents are needed by the lines after it" },
  ),
  ...many("map", "view", [
    [
      "mp-map-card-x",
      "The × of a ship's card",
      "The card is gone.",
      [at("view", "mp-map-g-*")],
    ],
    [
      "mp-map-chat",
      '"Chat" on a ship\'s card',
      "The chat goes to that agent.",
      [at("view", "mp-map-g-local:sample-shop/*")],
      { changes: "chat" },
    ],
    [
      "mp-map-task",
      '"Assign task" on a ship\'s card',
      "The form for a Task.",
      [at("view", "mp-map-g-local:sample-shop/*")],
      { opens: "form" },
    ],
    [
      "mp-map-open",
      '"Open" on a ship\'s card',
      "The agent's page.",
      [at("view", "mp-map-g-local:sample-shop/*")],
      { page: "project" },
    ],
    [
      "mp-map-card-t-*",
      "A Task on a ship's card",
      "The Task opens beside the chat.",
      [at("view", "mp-map-g-*")],
      { changes: "chat" },
    ],
    [
      "mp-map-card-cur",
      "The Task the ship works on",
      "The Task opens beside the chat.",
      [at("view", "mp-map-g-local:sample-shop/*")],
      { changes: "chat" },
    ],
    [
      "mp-map-past-x",
      "The × of the past ships",
      "The list is gone.",
      [at("view", "mp-map-past")],
    ],
    [
      "mp-map-past-d-1",
      "Ships never leave the map",
      "The choice is lit.",
      [at("view", "mp-map-past")],
    ],
    [
      "mp-map-past-d*",
      "How long a ship stays on the map",
      "The choice is lit.",
      [at("view", "mp-map-past")],
      { page: "map" },
    ],
    [
      "mp-map-blocked-x",
      "The × of the blocked Tasks, or of the line that nothing is blocked",
      "The list, or the line, is gone.",
      // A second press on the nebula would close what the first one opened.
      [at("view", "Ion Nebula: task blocked*", { unless: "mp-map-blocked-x" })],
    ],
    [
      "mp-map-legend-x",
      "The × of the legend",
      "The legend is folded.",
      [at("view", "mp-map-legend-open")],
    ],
  ]),
  on("map")(
    "view",
    "mp-map-ss",
    "Start or stop on a ship's card",
    "The agent starts or stops.",
    {},
    { skip: AGENT },
  ),
  ...many("topology", "view", [
    [
      "mp-topo-a:*",
      "An agent",
      "Its terminal opens over the page.",
      undefined,
      { opens: "termpeek" },
    ],
  ]),
  ...many("services", "view", [
    [
      "mp-sv-e-*-close",
      '"Cancel" under a service',
      "The choice is gone.",
      [at("view", "mp-sv-a-*")],
    ],
    [
      "mp-sv-e-*",
      "A machine for the service: the one it runs on now",
      "Nothing: it is that one already.",
      [at("view", "mp-sv-a-*")],
      { page: "services" },
    ],
  ]),
  on("mailbox")(
    "view",
    "mp-mb-msg-*-chk",
    '"Mark done" on a message',
    "The message is under Done.",
    { changes: "view" },
    { first: [at("view", "mp-mb-f-open")], late: 1 },
  ),
  on("mailbox")(
    "view",
    "mp-mb-ask-*-ok",
    '"Approve" on a question',
    "The answer is given and the question is gone.",
    { at: "view", lacks: ["May I renew it?"] },
    { first: [at("view", "mp-mb-f-needs")], late: 2 },
  ),
  on("mailbox")(
    "view",
    "mp-mb-ask-*-no",
    '"Reject" on a question',
    "The answer is given and the question is gone.",
    {},
    { skip: ONE_ASK },
  ),
  on("mailbox")(
    "view",
    "mp-mb-ask-*-chk",
    '"Mark done" on a question',
    "The question is under Done.",
    {},
    { skip: ONE_ASK },
  ),
  on("mailbox")(
    "view",
    "right:mp-sel-*",
    "The right mouse button on the words of a message",
    "The menu to copy them.",
    {},
    {
      skip: "the menu is the runtime's own, drawn outside FleetView: the check cannot see it",
    },
  ),
  on("mailbox")(
    "view",
    "field:Reply…",
    "The reply to a message",
    "The words stand in the field.",
    { page: "mailbox" },
    {
      first: [at("view", "mp-mb-f-needs"), at("view", "mp-mb-ask-0")],
      text: "Yes, renew it",
    },
  ),
  ...many("mailbox", "view", [
    [
      "mp-mb-msg-*-w",
      "The line of a message",
      "It is marked.",
      [at("view", "mp-mb-f-open")],
    ],
    [
      "mp-mb-msg-*",
      "A message",
      "It opens under its line.",
      [at("view", "mp-mb-f-open")],
    ],
    [
      "mp-mb-empty-act",
      '"Show open" under an empty list',
      "What is open.",
      [at("view", "mp-mb-f-snoozed")],
    ],
    [
      "mp-mb-ask-*",
      "A question",
      "It opens under its line.",
      [at("view", "mp-mb-f-needs")],
    ],
  ]),
  ...many("shipslog", "view", [
    [
      "mp-sl-in",
      "A press beside the reply field",
      "The keys go to the field.",
      undefined,
      { page: "shipslog" },
    ],
    [
      "mp-sl-n-*",
      "A sender in the chain of command",
      "Only that sender's lines.",
      [at("view", "mp-sl-n-sd_*")],
    ],
    [
      "mp-sl-send",
      "The button that sends the reply, with a text",
      "The field is empty and the line is in the log.",
      [at("view", "field:Reply…", { text: "Thank you, I will read them." })],
    ],
  ]),
  on("shipslog")(
    "view",
    "field:Reply…",
    "The reply",
    "The words stand in the field.",
    { page: "shipslog" },
    { text: "Thank you" },
  ),
  ...many("machines", "view", [
    [
      "mp-mo-none-act",
      '"Clear filters" under an empty list',
      "Both machines are listed.",
      [at("view", "mp-mo-st-offline")],
      { at: "view", shows: ["sample-pc"] },
    ],
  ]),
  ...many("limits", "view", [
    [
      "mp-lim-ov-l-min_local",
      "The limit of a machine an override is for",
      "The choice is lit.",
      [at("view", "mp-lim-ov-m-sample-mac")],
    ],
    [
      "mp-lim-ov-l-*",
      "Another limit of a machine",
      "The choice is lit.",
      [at("view", "mp-lim-ov-m-sample-mac")],
      { page: "limits" },
    ],
  ]),
  on("dashboard")(
    "view",
    "mp-dk-t*",
    'The tile "Dollars wasted"',
    "The failures that cost money.",
    { opens: "waste" },
    // The tiles are numbered by their place, and "Spend today" is there only until the router's spend is read.
    { label: "Dollars wasted" },
  ),
  on("dashboard")(
    "view",
    "mp-dk-t*",
    'The tile "Not landed"',
    "A notice says that all of it has landed.",
    { shows: ["Everything accepted has landed."] },
    { label: "Not landed" },
  ),
  choice(
    "dashboard",
    "mp-dk-t*",
    "A tile with a number",
    "The page the number is counted on, or its list.",
    {},
    { each: true },
  ),
  choice(
    "dashboard",
    "mp-dk-ask-p-*",
    "A project for the ask",
    "It stands on the button.",
    {},
    { first: [at("view", "mp-dk-ask-project")] },
  ),
  choice(
    "dashboard",
    "mp-dk-ask-project",
    "The project an ask is for",
    "The projects to choose from.",
  ),
  choice("dashboard", "mp-dk-ask-goal", '"New goal"', "The choice is lit."),
  on("dashboard")(
    "view",
    "field:Ask for a fix, a change or a goal",
    "The box for an ask",
    "The words stand in the field.",
    { page: "dashboard" },
    { text: "Show the price in euros" },
  ),
  on("dashboard")(
    "view",
    "mp-dk-ask-send",
    '"Ask", with words in the box',
    "The ask is in the plan.",
    {
      fleetctl: {
        args: ["plan", "list", "--json"],
        at: "docs",
        has: "Show the price in euros",
      },
    },
    {
      first: [
        at("view", "field:Ask for a fix, a change or a goal", {
          text: "Show the price in euros",
        }),
      ],
      wait: 20,
    },
  ),
  choice(
    "dashboard",
    "mp-dk-more-ready",
    '"Show all" under "Ready"',
    "All the Tasks that are ready.",
    {},
    // It stands there only while no tab is chosen: the tab "Ready" is pressed once where it is, twice where another one is.
    {
      first: [
        at("view", "mp-dk-c-ready", { unless: "mp-dk-more-ready" }),
        at("view", "mp-dk-c-ready", { unless: "mp-dk-more-ready" }),
      ],
    },
  ),
  opensPage(
    "dashboard",
    "mp-dk-r-a_*",
    "An agent in the list",
    "Its own page.",
    "project/agent",
    { first: [at("view", "mp-dk-c-working")] },
  ),
  on("dashboard")(
    "view",
    "mp-dk-r-t_*",
    "A Task in the list",
    "Its project's Tasks open, with the Task beside them.",
    { page: "project" },
    { first: [at("view", "mp-dk-c-ready")] },
  ),
  on("dashboard")(
    "view",
    "mp-dk-r-local_*",
    "A message in the list",
    "A box for the answer opens under it.",
    { changes: "view" },
    { first: [at("view", "mp-dk-c-needs")], late: 1 },
  ),
  on("dashboard")(
    "view",
    "field:Answer…",
    "The answer to a message in the list",
    "The words stand in the field.",
    { page: "dashboard" },
    { first: [at("view", "mp-dk-c-needs")], text: "Yes, go on", late: 2 },
  ),
  on("dashboard")(
    "view",
    "mp-dk-b-*",
    "A Task on the board",
    "Its project's Tasks open, with the Task beside them.",
    { page: "project" },
  ),
  opensPage(
    "dashboard",
    "mp-dk-mh-*",
    "A machine in the list",
    "Its own page.",
    "vm",
  ),
  choice(
    "dashboard",
    "mp-dk-none-act",
    '"Show all" under an empty list',
    "Everything is listed again.",
    { at: "view", shows: [ASK_STAGING] },
    { first: [at("view", "mp-dk-c-done")] },
  ),
  on("tasks")(
    "view",
    "mp-tasks-agent-*",
    "An agent in the list",
    "Its terminal is shown, over the bar with the way back.",
    { opens: "tabs" },
  ),
  on("tasks")(
    "view",
    "mp-tasks-sample-*",
    "A Task in the list with an agent on it",
    "The terminals are shown, under a bar with the way back.",
    { opens: "tabs" },
  ),
  on("project-overview")(
    "view",
    "mp-today-*",
    "A line of Today: the agent that asks",
    "The agent's terminal opens over the page.",
    { opens: "termpeek" },
  ),
  on("project-overview")(
    "view",
    "mp-pa-ov-*",
    "A line of the activity",
    "The project's activity, with that run open.",
    { page: "project" },
  ),
  choice(
    "bugs",
    "mp-bug-p-all",
    '"All projects" over the bugs',
    "The bugs of every project: it is chosen already.",
    { changes: undefined, at: "view", shows: ["All projects"] },
  ),
  choice(
    "bugs",
    "mp-bug-p-*",
    "A project over the bugs",
    "Only that project's bugs, and the choice is lit.",
    {},
    { each: true },
  ),
  on("bugs")(
    "view",
    "mp-bug-local_*",
    "A bug in the list",
    "The project's Tasks open, with the bug's Task beside the chat.",
    { page: "project" },
    // The page keeps the state chosen last, and no bug is in every state.
    { each: true, first: [at("view", "mp-bug-s-all")] },
  ),
  // ---- the Plan of a project
  choice(
    "project-plan",
    "mp-pe-plan-sort-priority",
    'Sorted by "Priority"',
    "The Tasks with the highest priority come first, and the choice is lit.",
  ),
  choice(
    "project-plan",
    "mp-pe-plan-sort-mine",
    'Sorted by "My order"',
    "The order of the plan is back.",
    {},
    { first: [at("view", "mp-pe-plan-sort-priority")] },
  ),
  choice(
    "project-plan",
    "mp-plan-reload",
    '"Refresh"',
    "The plan is read again and stands as before.",
    { changes: undefined, at: "view", shows: ["Checkout"] },
  ),
  choice(
    "project-plan",
    "mp-plan-tw-*",
    "The arrow before a Planet or a Space Station",
    "What is under it is hidden.",
  ),
  choice(
    "project-plan",
    "mp-pe-plan-row-prio-*",
    "The priority on a Planet or a Space Station",
    "The list of priorities opens.",
  ),
  choice(
    "project-plan",
    "mp-plan-card-*",
    "A Task's card",
    "The Task opens beside the plan.",
  ),
  choice(
    "project-plan",
    "mp-plan-delegate-*",
    '"Delegate" on a Task',
    "The Task opens at its delegation.",
  ),
  choice(
    "project-plan",
    "mp-plan-comments-*",
    '"Comments" on a Task',
    "The Task opens at its comments.",
  ),
  choice(
    "project-plan",
    "mp-plan-P*",
    "A Planet or a Space Station",
    "It opens beside the plan.",
  ),
  // ---- one agent
  opensPage(
    "agent",
    "mp-ag-proj",
    "The project over the agent's name",
    "The project's page.",
    "project/overview",
  ),
  dialog(
    "agent",
    "mp-ag-task",
    '"Assign Task"',
    "The form for a Task, with the agent in it.",
  ),
  on("agent")("view", "mp-ag-chat", '"Chat"', "The chat goes to this agent.", {
    at: "chat",
    shows: [SHOP_AGENT],
  }),
  dialog(
    "agent",
    "mp-ag-access",
    "The key: Project access",
    "The form for the project's machines and secrets.",
  ),
  on("agent")(
    "view",
    "mp-ag-more",
    "The three dots",
    "The list of what can be done with the agent.",
    { opens: "palette" },
  ),
  choice(
    "agent",
    "mp-ag-risk-*",
    "The risk: Careful, Balanced, Autonomous",
    "The choice is lit and kept.",
    {},
    { each: true },
  ),
  choice(
    "agent",
    "mp-ag-auto-sw",
    "The switch in the agent's box",
    "It is on, or off.",
  ),
  choice(
    "agent",
    "mp-ag-acc-on-*",
    "The access to a machine",
    "It is on, or off.",
  ),
  on("agent")(
    "view",
    "mp-ag-acc-su-*",
    "Sudo on a machine that has none",
    "Nothing: it is off for this machine.",
    { page: "project/agent" },
  ),
  opensPage(
    "agent",
    "mp-ag-runs-all",
    '"All runs"',
    "The project's activity.",
    "project/activity",
  ),
  on("agent")("view", "mp-ag-run-*", "A run of the agent", "The run opens.", {
    page: "project",
  }),
  on("agent")(
    "view",
    "mp-ag-stop",
    '"Stop"',
    "It asks before it stops the agent.",
    { changes: "view" },
  ),
  // ---- the activity of a project
  choice(
    "project-activity",
    "mp-pa-m-steps",
    '"Steps"',
    "Each step is listed.",
    {},
    { first: [at("view", "mp-pa-m-runs")] },
  ),
  choice(
    "project-activity",
    "mp-pa-empty-act",
    '"Show all" under an empty list',
    "Every step again.",
    {},
    { first: [at("view", "mp-pa-m-steps"), at("view", "mp-pa-f-errors")] },
  ),
  choice(
    "limits",
    "mp-lim-ov-end-*",
    '"End now" on an override',
    "The override is off the list.",
    {},
    // After "Add override": before it there is none.
    { wait: 20, late: 1 },
  ),
  choice(
    "project-activity",
    "mp-pa-m-runs",
    '"Runs"',
    "The runs are listed again.",
    {},
    { first: [at("view", "mp-pa-m-steps")] },
  ),
  choice(
    "project-activity",
    "mp-pa-ag",
    '"Agent: All"',
    "The list of agents opens.",
  ),
  choice("project-activity", "mp-pa-run-*", "A run", "Its steps are shown."),
  // ---- the machine's pages
  opensPage(
    "machine-services",
    "mp-sv-m-all",
    '"All services"',
    "The page of all services.",
    "services",
  ),
  on("machine-access")(
    "view",
    "mp-vm-p-local:*",
    "A project that lives on this machine",
    "It stays attached: it lives there, and the page says so.",
    { page: "vm/access" },
  ),
  choice(
    "machine-access",
    "mp-vm-p-*",
    "A project of the other machine",
    "It is attached to this machine, and the button is lit.",
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-later",
    '"Later" in the order machines are used',
    "This machine moves down one place.",
    {},
    { wait: 20 },
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-earlier",
    '"Earlier" in the order machines are used',
    "This machine moves up one place.",
    {},
    { wait: 20 },
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-localok-sw",
    "Local agents allowed",
    "The switch is off.",
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-deg-sw",
    "Degraded",
    "The switch is on.",
  ),
  on("machine-settings")(
    "view",
    "field:text*",
    "The least and most agents, and the free memory",
    "The number stands in the field.",
    { page: "vm/settings" },
    { text: "4" },
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-revert",
    '"Revert"',
    "What is saved stands in the fields again.",
    {},
    { first: [at("view", "field:text", { text: "7" })] },
  ),
  choice(
    "machine-settings",
    "mp-vm-lim-save",
    '"Save", with a number changed',
    "It says that it is saved, or why not.",
    {},
    { first: [at("view", "field:text", { text: "2" })], wait: 20 },
  ),
  // ---- the services
  choice(
    "services",
    "mp-sv-refresh",
    '"Refresh"',
    "The services are read again and stand as before.",
    { changes: undefined, at: "view", shows: ["sample-gateway"] },
  ),
  choice(
    "services",
    "mp-sv-a-*",
    '"Change" on a service',
    "The machines it can run on are shown under it.",
  ),
  // ---- the secrets. All of them are made up and lie in the run's own folder. Edit and Revoke are there only under the
  // pointer. The secret that opens the store for the window itself is not taken away: the window would lose its data.
  choice(
    "tokens",
    "mp-sec-show-*",
    '"Show the value" of a secret',
    "The value stands in the row and the button now hides it.",
    { at: "view" },
    { wait: 10 },
  ),
  on("tokens")(
    "view",
    "mp-sec-hide-*",
    '"Hide the value" of a secret',
    "The value is gone from the row.",
    { changes: "view" },
    { first: [at("view", "mp-sec-show-sample-courier-token", { wait: 3 })] },
  ),
  on("tokens")(
    "view",
    "mp-sec-copy-*",
    '"Copy the value" of a secret',
    // The value is read first, so it is handed over after the window answered the press: the notice says that it was.
    "The value is handed to the clipboard and a notice says so.",
    { at: "toast", shows: ["Copied"] },
    { wait: 10 },
  ),
  dialog(
    "tokens",
    "mp-sec-edit-*",
    '"Edit" of a secret',
    "The form with what is known of it.",
    { first: [at("view", "mp-sec-sample-courier-token", { hover: true })] },
  ),
  ...(
    [
      [
        "field:TOKEN",
        "The name of the variable that holds a token",
        "SAMPLE_TOKEN",
      ],
      [
        "field:https://… or a note",
        "What a token is used for",
        "the sample courier",
      ],
    ] as const
  ).map(([name, what, text]) =>
    on("tokens")(
      "form",
      name,
      what,
      "The words stand in the field.",
      { opens: "form" },
      { first: editSecret, text },
    ),
  ),
  on("tokens")(
    "form",
    "mp-sw-eye",
    '"Show the value" in the form of a secret',
    "What is typed can be read, and the button now hides it.",
    { changes: "form" },
    { first: editSecret },
  ),
  on("tokens")(
    "view",
    "mp-sec-rm-*-sure",
    '"Click again to revoke"',
    "The secret is off the list.",
    { at: "view", lacks: ["sample-staging-ssh"] },
    {
      first: [
        at("view", "mp-sec-sample-staging-ssh", { hover: true }),
        at("view", "mp-sec-rm-sample-staging-ssh"),
      ],
      wait: 15,
      late: 2,
    },
  ),
  choice(
    "tokens",
    "mp-sec-rm-*",
    '"Revoke" of a secret',
    "It asks for a second click.",
    {},
    {
      first: [at("view", "mp-sec-sample-courier-token", { hover: true })],
      late: 1,
    },
  ),
  dialog(
    "tokens",
    "mp-sec-empty-act",
    '"Add a secret"',
    "The form for a secret.",
    {
      skip: "it is there only when the fleet has no secret, and it has",
      notDrawn: true,
    },
  ),
  choice(
    "tokens",
    "mp-sec-*",
    "A secret in the list",
    "The mark goes to its row.",
    {},
    // Another one first: the page opens with the mark on the first.
    { first: [at("view", "mp-sec-sample-staging-ssh")], late: -1 },
  ),
  // ---- the settings
  choice(
    "settings",
    "mp-set-t-dark",
    'Appearance "Dark"',
    "The window is dark and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-t-light",
    'Appearance "Light"',
    "The window is light and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-t-sys",
    'Appearance "System"',
    "The window follows this computer and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-c-nightdrive",
    'Bridge colours "Nightdrive"',
    "The colours change and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-c-none",
    'Bridge colours "None"',
    "The plain colours, and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-c-lcars",
    'Bridge colours "LCARS"',
    "The colours change and the choice is lit.",
  ),
  choice(
    "settings",
    "mp-set-lcars-off",
    'The LCARS frame "Off"',
    "The bars around the window are gone.",
  ),
  choice(
    "settings",
    "mp-set-lcars-on",
    'The LCARS frame "On"',
    "The bars around the window are back.",
    {},
    { first: [at("view", "mp-set-lcars-off")] },
  ),
  on("settings")(
    "form",
    "field:code -n",
    "The command of your own editor",
    "The words stand in the field.",
    { opens: "form" },
    { first: [at("view", "mp-set-ed-*-custom")], text: "vim" },
  ),
  dialog(
    "settings",
    "mp-set-ed-*-custom",
    '"Custom…" for the editor',
    "The form for a command of your own.",
  ),
  choice(
    "settings",
    "mp-set-ed-*-again",
    '"Look again" for editors',
    "The editors are looked for again; the list stands as before.",
    { changes: undefined, at: "view", shows: ["Neovim"] },
    { absentOn: "win32" },
  ),
  choice(
    "settings",
    "mp-set-ed-*-vim",
    'The editor "Vim"',
    "The choice is lit and kept.",
    {},
    { absentOn: "win32" },
  ),
  choice(
    "settings",
    "mp-set-ed-*-auto",
    'The editor "Automatic"',
    "The choice is lit and kept.",
    {},
    {
      first: [at("view", "mp-set-ed-sample-mac-vim")],
      absentOn: "win32",
    },
  ),
  choice(
    "settings",
    "mp-set-ed-*",
    "Another editor",
    "The choice is lit and kept, or a notice says that it comes later.",
    { changes: undefined, page: "settings" },
  ),
  choice(
    "settings",
    "mp-set-sandbox-on",
    'The sandbox "On"',
    "The choice is lit and kept.",
    {},
    { absentOn: "win32" },
  ),
  choice(
    "settings",
    "mp-set-sandbox-off",
    'The sandbox "Off"',
    "The choice is lit and kept.",
    // Where "On" is not drawn (Windows) the sandbox is off already: pressing "Off" changes nothing, and must not.
    { changes: undefined, page: "settings" },
    // Where "On" is not drawn (Windows), "Off" stands alone and is pressed without it.
    { first: [at("view", "mp-set-sandbox-on", { maybe: true })] },
  ),
  on("settings")(
    "view",
    "mp-set-switch",
    '"Switch Layout"',
    "Another layout of Herdr's, without FleetView.",
    {},
    {
      skip: "it takes FleetView off the window, so nothing after it could be checked",
    },
  ),
  choice(
    "settings",
    "mp-set-reset",
    '"Reset Panels"',
    "The panels stand as they were made.",
    { changes: undefined, page: "settings" },
  ),
  // ---- the map
  on("map")(
    "view",
    "REA: planned*",
    "The cube of the Assimilations",
    "The page of the Assimilations.",
    { page: "assimilations" },
  ),
  // The Map reads no Assimilation itself: its cube is there once their page has read them.
  on("map")(
    "view",
    "mp-map-cube-0-c",
    "The cube of one Assimilation",
    "That Assimilation's own page.",
    { page: "assimilations", shows: ["What to understand"], at: "view" },
    {
      first: [
        at("sidebar", "mp-act-assimilations", { wait: 5 }),
        at("sidebar", "mp-act-map", { wait: 2 }),
      ],
      wait: 3,
    },
  ),
  on("map")(
    "view",
    "mp-map-cube-0-s0",
    "The sphere of its Species",
    "The Assimilation's page at that Species.",
    {
      page: "assimilations",
      shows: ["No report yet: the Scan writes it"],
      at: "view",
    },
    {
      first: [
        at("sidebar", "mp-act-assimilations", { wait: 5 }),
        at("sidebar", "mp-act-map", { wait: 2 }),
      ],
      wait: 3,
    },
  ),
  choice(
    "map",
    "Ion Nebula: task blocked*",
    "The nebula of the blocked Tasks",
    "The list its own words promise, or that nothing is blocked.",
  ),
  choice(
    "map",
    "mp-map-g-*",
    "A ship",
    "Its card: what it does, its Task and what can be done with it.",
    { at: "view", shows: ["Assign task"] },
  ),
  choice(
    "map",
    "mp-map-f-local:sample-docs",
    "One project over the map",
    "Only its ships, and the choice is lit.",
  ),
  choice(
    "map",
    "mp-map-f-all",
    '"All" over the map',
    "Every ship is back.",
    {},
    { first: [at("view", "mp-map-f-local:sample-shop")] },
  ),
  choice(
    "map",
    "mp-map-f-*",
    "Another project over the map",
    "Only its ships, and the choice is lit.",
    {},
    { each: true },
  ),
  // No number is written here: the map keeps the size an earlier press gave it.
  choice("map", "mp-map-zin", '"Zoom in"', "The number over the map grows."),
  choice(
    "map",
    "mp-map-zreset",
    '"Reset zoom"',
    "100% again.",
    { at: "view", shows: ["100%"] },
    { first: [at("view", "mp-map-zin")] },
  ),
  choice("map", "mp-map-zout", '"Zoom out"', "The number over the map falls.", {
    at: "view",
    shows: ["80%"],
  }),
  choice(
    "map",
    "mp-map-past",
    '"Past ships"',
    "The list of ships whose work is over.",
  ),
  choice("map", "mp-map-legend-open", '"Legend"', "What the shapes mean."),
  on("map")("view", "mp-map", "A press on the map itself", "Nothing opens.", {
    page: "map",
  }),
  // ---- the limits
  on("limits")(
    "view",
    "field:number",
    "The number of an override",
    "The number stands in the field.",
    { page: "limits" },
    { text: "2" },
  ),
  on("limits")(
    "view",
    "field:Why (kept in the charter)",
    "Why there is an override",
    "The words stand in the field.",
    { page: "limits" },
    { text: "More work this week" },
  ),
  on("limits")(
    "view",
    "field:text*",
    "The number of agents at once",
    "The number stands in the field.",
    { page: "limits" },
    { text: "5" },
  ),
  choice(
    "limits",
    "mp-lim-set-*",
    '"Set" beside a number that was changed',
    "It says that it is saved.",
    {},
    { first: [at("view", "field:text", { text: "6" })], wait: 10 },
  ),
  choice(
    "limits",
    "mp-lim-ov-t-*",
    "The program an override is for",
    "The choice is lit.",
  ),
  choice(
    "limits",
    "mp-lim-ov-m-*",
    "The machine an override is for",
    "The choice is lit.",
  ),
  choice("limits", "mp-lim-ov-none-chip", '"No limit"', "The choice is lit."),
  choice(
    "limits",
    "mp-lim-ov-d-3600000",
    "How long an override holds",
    "The choice is lit.",
  ),
  choice(
    "limits",
    "mp-lim-ov-d-*",
    "How long an override holds",
    "The choice is lit.",
  ),
  choice(
    "limits",
    "mp-lim-ov-add",
    '"Add override", with all of it filled in',
    "The override stands in the list.",
    { at: "view", lacks: ["No override is active."] },
    {
      first: [
        at("view", "mp-lim-ov-t-claude-code"),
        at("view", "field:Why (kept in the charter)", {
          text: "More work this week",
        }),
      ],
      wait: 20,
    },
  ),
  choice(
    "limits",
    "mp-lim-primary-sample-pc",
    "The other machine as the main computer",
    "The choice is lit and it says so.",
    {},
    { wait: 10 },
  ),
  choice(
    "limits",
    "mp-lim-primary-*",
    "This machine as the main computer",
    "The choice is lit and it says so.",
    {},
    { first: [at("view", "mp-lim-primary-sample-pc", { wait: 20 })], wait: 20 },
  ),
  // ---- the templates
  choice(
    "templates",
    "mp-tpl-class-codex",
    "The program of the template",
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-class-*",
    "Another program",
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-model-haiku",
    "The model of the template",
    "The choice is lit.",
  ),
  choice("templates", "mp-tpl-model-*", "Another model", "The choice is lit."),
  choice(
    "templates",
    "mp-tpl-effort-low",
    "The effort of the template",
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-effort-*",
    "Another effort",
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-skill-add",
    '"Add" beside a skill that was typed',
    "The skill stands in the list.",
    { at: "view", shows: ["sample-skill"] },
    { first: [at("view", "field:Add a skill", { text: "sample-skill" })] },
  ),
  choice(
    "templates",
    "mp-tpl-skill-*",
    "A skill of the template",
    "It is taken off the list.",
  ),
  choice(
    "templates",
    "mp-tpl-tool-add",
    '"Add" beside a tool that was typed',
    "The tool stands in the list.",
    { at: "view", shows: ["SampleTool"] },
    { first: [at("view", "field:Add a tool", { text: "SampleTool" })] },
  ),
  choice(
    "templates",
    "mp-tpl-tool-*",
    "A tool of the template",
    "It is taken off the list.",
  ),
  choice("templates", "mp-tpl-mcp-*", "An MCP server", "The choice is lit."),
  choice("templates", "mp-tpl-ro", "Read only", "The switch is on."),
  choice(
    "templates",
    "mp-tpl-machine-*",
    "The machine it runs on",
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-scope-fleet",
    'Kept for "Every project"',
    "The choice is lit.",
  ),
  choice(
    "templates",
    "mp-tpl-scope-project",
    'Kept for "This project"',
    "The choice is lit.",
    {},
    { first: [at("view", "mp-tpl-scope-fleet")] },
  ),
  on("templates")(
    "view",
    "field:*",
    "A field of the template",
    "The words stand in the field.",
    { page: "templates" },
    { text: "Reads the orders", each: true },
  ),
  choice(
    "templates",
    "mp-tpl-revert",
    '"Revert"',
    "The template stands as it was saved.",
    {},
    {
      first: [
        at("view", "field:What this agent does", { text: "Something else" }),
      ],
    },
  ),
  choice(
    "templates",
    "mp-tpl-save-btn",
    '"Save", with a text changed',
    "It says that it is saved, or why not.",
    {},
    {
      first: [
        at("view", "field:What this agent does", { text: "Reads the orders" }),
      ],
      wait: 10,
    },
  ),
  choice(
    "templates",
    "mp-tpl-new",
    '"New agent"',
    "The steps for a new template.",
  ),
  // ---- the builder of a template: it stays open until its own way back is pressed
  ...(
    [
      [
        "mp-bld-way-describe",
        "The way in: describe the agent",
        "The box for a description.",
      ],
      ["mp-bld-way-steps", "The way in: step by step", "One step at a time."],
      ["mp-bld-way-*", "Another way in", "The choice is lit."],
      [
        "mp-bld-from-*",
        "The template to start from",
        "The choice is lit and the fields follow.",
      ],
      ["mp-bld-rank-*", "The rank of the agent", "The choice is lit."],
      ["mp-bld-class-*", "The program", "The choice is lit."],
      ["mp-bld-model-*", "The model", "The choice is lit."],
      ["mp-bld-effort-*", "The effort", "The choice is lit."],
      ["mp-bld-kit-sw-*", "A kit's switch", "It is on, or off."],
      ["mp-bld-kit-*", "A kit", "It is on, or off."],
      ["mp-bld-skill-*", "A skill", "It is taken off the list."],
      ["mp-bld-tool-*", "A tool", "It is taken off the list."],
      ["mp-bld-mcp-*", "An MCP server", "The choice is lit."],
      ["mp-bld-ro", "Read only", "The switch is on."],
      ["mp-bld-machine-*", "The machine it runs on", "The choice is lit."],
      ["mp-bld-scope-*", "Where it is kept", "The choice is lit."],
      ["mp-bld-reset", '"Start over"', "The first step again."],
      ["mp-bld-back", '"Templates", the way back', "The list of templates."],
    ] as const
  ).map(([name, what, see]) =>
    choice(
      "templates",
      name,
      what,
      see,
      {},
      { first: [at("view", "mp-tpl-new"), ...(BUILDER_FIRST[name] ?? [])] },
    ),
  ),
  ...many("templates", "view", [
    [
      "mp-bld-next-step",
      '"Next", with a template chosen',
      "The next step.",
      [
        at("view", "mp-tpl-new"),
        at("view", "mp-bld-way-steps"),
        at("view", "mp-bld-from-builder", { wait: 3 }),
        at("view", "field:Name*", { text: "sample-agent", wait: 3 }),
      ],
    ],
    [
      "mp-bld-back-step",
      '"Back"',
      "The step before.",
      [
        at("view", "mp-tpl-new"),
        at("view", "mp-bld-way-steps"),
        at("view", "mp-bld-from-builder", { wait: 3 }),
        at("view", "field:Name*", { text: "sample-agent", wait: 3 }),
        at("view", "mp-bld-next-step"),
      ],
    ],
    [
      "mp-bld-step-from",
      "The first step in the bar",
      "That step again.",
      [
        at("view", "mp-tpl-new"),
        at("view", "mp-bld-way-steps"),
        at("view", "mp-bld-from-builder", { wait: 3 }),
        at("view", "field:Name*", { text: "sample-agent", wait: 3 }),
        at("view", "mp-bld-next-step"),
      ],
    ],
    [
      "mp-bld-step-*",
      "A later step in the bar",
      "Nothing: it is reached with Next.",
      [at("view", "mp-tpl-new"), at("view", "mp-bld-way-steps")],
      { page: "templates" },
    ],
  ]),
  on("templates")(
    "view",
    "mp-bld-draft",
    '"Draft it"',
    "A template is drafted from the description.",
    {},
    {
      skip: "it calls a model on the account of the person using this computer",
    },
  ),
  on("templates")(
    "view",
    "mp-bld-save-btn",
    '"Save template"',
    "It is grey until the template has a name.",
    {},
    { skip: "it is off: it takes no press" },
  ),
  choice(
    "templates",
    "mp-tpl-*",
    "A template in the list",
    "It opens beside the list.",
    {},
    // Before the others: the last of them leave the page on the form for a new agent, which has no list.
    // Another one is opened first: the first of the list is open already.
    {
      label: "Built in",
      late: -1,
      first: [at("view", "mp-tpl-code-search")],
    },
  ),
];

const PAGE_RULES: ButtonRule[] = [
  ...DASHBOARD,
  ...TASKS,
  ...PROJECTS,
  ...OVERVIEW,
  ...BOARD,
  ...PROJECT_TASKS,
  ...PROJECT_AGENTS,
  ...treeOf("project-epics", "p:local:sample-shop"),
  dialog(
    "project-epics",
    "mp-epics-add",
    '"New Planet"',
    "The form for a new Planet.",
  ),
  ...PRS,
  ...PROJECT_MACHINES,
  ...PROJECT_SETTINGS,
  ...PROJECT_INTAKE,
  ...artifactTabs("artifacts"),
  ...artifactTabs("plan-tree"),
  ...artifactTabs("plan-map"),
  ...treeOf("plan-tree", "a:*", [
    at("view", "mp-art-i-sd-local-sample-shop"),
    at("view", "mp-art-tab-tree"),
  ]),
  ...fleets("topology", "mp-topo-fleet", "cmd-p1.ss1.sh1.t3", "sample-site"),
  ...MAILBOX,
  ...SHIPSLOG,
  ...BUGS,
  ...SPEND,
  choice(
    "spend",
    "mp-sp-fleet-local",
    'The fleet choice "This fleet"',
    "Only what this computer spent.",
    { at: "view", shows: ["3 requests"] },
  ),
  choice(
    "spend",
    "mp-sp-fleet-sample-pc",
    "The fleet choice of the second machine",
    "Only what that machine spent.",
    { at: "view", shows: [`${WORDS.computer} not counted`] },
  ),
  choice(
    "spend",
    "mp-sp-fleet-all",
    'The fleet choice "All fleets"',
    "What every machine spent.",
    { at: "view", shows: ["6 requests"] },
    { first: [at("view", "mp-sp-fleet-sample-pc")] },
  ),
  ...MACHINES,
  ...CLIPBOARD,
  ...ASSIMILATIONS,
  ...MACHINE,
  ...MORE_OF_PAGES,
  rowPriority("project-epics", "p:local:sample-shop"),
  rowPriority("plan-tree", "a:*"),
];

// The window's own buttons: MIN, MAX and CLOSE at the top right, and the three dots at the top left of a page. Each is
// drawn on every page and would change the check's own window, so none is pressed; each still has its line, so a new
// one cannot slip in without it.
const OWN_WINDOW =
  "it hides, shrinks or closes the window the check looks at, which is the check's own window: nothing is pressed on it";
const WINDOW_CONTROLS: ButtonRule[] = (
  [
    [
      "lcars-top",
      "lcars-win-min",
      'The button "MIN" at the top right',
      "The window goes to the taskbar.",
    ],
    [
      "lcars-top",
      "lcars-win-max",
      'The button "MAX" at the top right',
      "The window fills the screen.",
    ],
    [
      "lcars-top",
      "lcars-win-close",
      'The button "CLOSE" at the top right',
      "The window closes.",
    ],
    [
      "header",
      "mp-h-min",
      "The yellow dot at the top left of the page",
      "The window goes to the taskbar.",
    ],
    [
      "header",
      "mp-h-max",
      "The green dot at the top left of the page",
      "The window fills the screen.",
    ],
    [
      "header",
      "mp-h-close",
      "The red dot at the top left of the page",
      "The window closes.",
    ],
  ] as const
).map(([part, name, what, see]) =>
  // On a Mac the system draws these, outside the app's window (lcars.js, toolbar.js: `window().buttons`).
  frame(part, name, what, see, {}, { skip: OWN_WINDOW, absentOn: "darwin" }),
);

/** A line that is never pressed is still looked for, so it cannot name a control that is gone. */
export const lookedFor = (
  r: ButtonRule,
  platform: NodeJS.Platform = process.platform,
): boolean => r.skip !== undefined && !r.notDrawn && r.absentOn !== platform;

/**
 * The rules of a platform: a rule for a control that the app draws not at all there (`absentOn`, with nothing said of
 * why it is not pressed) is left out, for the page shows what this computer has: on Windows no Vim or Neovim of the
 * made-up Mac and no sandbox switch.
 */
export const rulesOn = (
  rules: ButtonRule[],
  platform: NodeJS.Platform = process.platform,
): ButtonRule[] =>
  rules.filter((r) => !(r.absentOn === platform && r.skip === undefined));

/** Every rule, for every platform. */
export const ALL_RULES: ButtonRule[] = [
  ...DECISIONS,
  ...PAGE_RULES,
  ...VIEW,
  ...FRAME,
  ...WINDOW_CONTROLS,
];

export const RULES: ButtonRule[] = rulesOn(ALL_RULES);
