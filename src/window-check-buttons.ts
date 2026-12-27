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
import type { Capture, Finding, Part } from "./window-check.ts";

/** One control as the window says it. */
export interface Control {
  kind: string;
  name: string;
  label?: string;
  tip?: string;
  /** What stands in a field. */
  value?: string;
}

/** A press: on which part, which control, and what is typed in it or which key it gets. */
export interface Step {
  part: string;
  name: string;
  text?: string;
  key?: string;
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

export interface ButtonRule {
  /** The page's id (src/window-check-pages.ts), or "frame" for what stands around every page. */
  page: string;
  /** The part of the window: "view", "header", "sidebar", "form" (a dialog), "status". */
  part: string;
  /** The control's name, with `*` for any text. */
  name: string;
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
}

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

/** The line for a control on a page: the page's own first, then the frame's. */
export function ruleFor(
  page: string,
  part: string,
  control: Control,
  rules: ButtonRule[] = RULES,
): ButtonRule | undefined {
  const fits = (r: ButtonRule) =>
    r.part === roleOf(part) && named(r.name, control.name);
  return (
    rules.find((r) => r.page === page && fits(r)) ??
    rules.find((r) => r.page === "frame" && fits(r))
  );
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
  step: { part: string; name: string },
): Control[] {
  return parts
    .filter((p) => roleOf(p.part) === step.part)
    .flatMap((p) => p.controls ?? [])
    .filter((c) => named(step.name, c.name));
}

/** The controls of these pictures that have no line, each once. A part the layout hides is on no picture. */
export function unwritten(
  page: string,
  shots: Capture[],
  rules: ButtonRule[] = RULES,
): { part: string; control: Control }[] {
  const out = new Map<string, { part: string; control: Control }>();
  for (const c of shots)
    for (const p of c.parts) {
      if (c.hidden?.includes(roleOf(p.part))) continue;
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
const look = (c: Capture, role: string) =>
  JSON.stringify(
    c.parts
      .filter((p) => roleOf(p.part) === role)
      .map((p) => [p.part, p.words, p.marks ?? [], p.controls ?? []]),
  );
const pageOf = (c: Capture) =>
  c.parts.find((p) => p.part.startsWith("view "))?.part.slice(5);
const holds = (words: string[], text: string) =>
  words.some((w) => w.includes(text)) || words.join(" ").includes(text);

/** What is wrong after a press, held against its line. Empty: a person would have seen what is written. */
export function judgePress(
  rule: ButtonRule,
  before: Capture,
  after: Capture,
  out: { url?: string; clipboard?: string }[] = [],
  answer?: string,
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
  if (
    a.changes !== undefined &&
    look(before, a.changes) === look(after, a.changes)
  )
    wrong.push(`nothing changed on the ${a.changes}`);
  if (a.same !== undefined && look(before, a.same) !== look(after, a.same))
    wrong.push(`the ${a.same} changed, and it should not have`);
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
          text: `the ${called(p.control)} was pressed: ${w}`,
        }),
      ),
    ),
    ...row.notSeen.map(
      (r): Finding => ({
        rule: "button",
        second: 0,
        part: r.part,
        text: `"${r.name}" (${r.what}) has a written expectation and was not on the page, so it was not pressed`,
        level: "unproven",
      }),
    ),
  ];
}

/** A rule needs a sentence of what should be seen, and either what must hold after the press or why it is not pressed. */
export function badRules(rules: ButtonRule[] = RULES): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rules) {
    const id = `${r.page}, ${r.part}: ${r.name}`;
    const key = `${id}|${r.text ?? ""}|${r.key ?? ""}|${JSON.stringify(r.first ?? [])}`;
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
const at = (part: string, name: string, more: Partial<Step> = {}): Step => ({
  part,
  name,
  ...more,
});

/** The three decisions of the made-up fleet (dev/window-check.ts). */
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
    { first: [at("view", "right:mp-sel-*-title-w")] },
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
const FRAME: ButtonRule[] = [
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
  opens("settings", "Settings", "settings"),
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
];

export const RULES: ButtonRule[] = [...DECISIONS, ...FRAME];
