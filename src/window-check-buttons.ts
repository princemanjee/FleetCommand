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
/** On a page of the whole width the chat is a strip at the right, and the side list a narrow bar. */
const wide = at("sidebar", "mp-act-decisions");
/** Texts of the made-up fleet that say which list or page is there. */
const TEAM_ASKED = "When will the delivery date show on the order page?";
const SHOP_AGENT = "cmd-p1.ss1.sh1.t3";
const palette = at("sidebar", "mp-search-k");
const EDITOR =
  "it starts the editor of the person using this computer in a terminal, with their own files: no picture of it may be taken";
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
const FORMS: ButtonRule[] = [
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
    { at: "sidebar", shows: ["sample-docs"], lacks: ["sample-site"] },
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
      ["board", "project/board"],
      ["prs", "project/prs"],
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
    "Its projects are hidden, and shown again by the next press.",
    { at: "sidebar", shows: ["sample-docs"] },
    { first: [at("sidebar", "mp-tr-fl:local")] },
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
    { first: [agents, at("sidebar", "mp-tr-ag:local:sample-shop:*")] },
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
    { key: "up" },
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
    { at: "sidebar", shows: ["cmd-docs-1"], changes: "sidebar" },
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
    '"⌘ SHIFT P" in the bottom line',
    "Herdr's own command list opens.",
    { overlay: "palette" },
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
    "hvpl-*",
    "A line of the command list",
    "It is carried out and the list closes.",
    { closes: "palette" },
    { first: [palette] },
  ),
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
    { first: [palette, at("palette", "field:*", { text: "sample-docs" })] },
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
    { first: [at("lights", "mp-tutorial")] },
  ),
  frame(
    "tour",
    "mp-tour-prev",
    '"Back" in the tour',
    "The first step again.",
    { at: "tour", shows: ["1 of"] },
    { first: [at("lights", "mp-tutorial"), at("tour", "mp-tour-next")] },
  ),
  frame(
    "tour",
    "mp-tour-x",
    "The × of the tour",
    "The tour is over.",
    { closes: "tour" },
    { first: [at("lights", "mp-tutorial")] },
  ),
  frame(
    "tour",
    "mp-tour-skip",
    '"Skip tour"',
    "The tour is over and the made-up fleet's own page is back.",
    { closes: "tour" },
    { first: [at("lights", "mp-tutorial")] },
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
    { at: "view", shows: ["Decide", ASK_STAGING] },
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
    "mp-dk-more-ready",
    '"Show all" under "Ready"',
    "All the Tasks that are ready.",
    { at: "view", lacks: [ASK_STAGING] },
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
    { at: "view", shows: ["hide"] },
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
  opensPage("projects", "mp-pj-*", "A project", "Its own page.", "project"),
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

const BOARD = fleets(
  "project-board",
  "mp-board-fleet",
  "Sample Shop: launch the new checkout",
  "Ad hoc",
);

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
      shows: ["The cart total ignores the delivery cost"],
      lacks: ["Decision: where should the empty email be caught?"],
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
      shows: ["Decision: where should the empty email be caught?"],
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
  ),
  choice(
    "project-tasks",
    "mp-tqk-waiting",
    'The filter "Waiting"',
    "Only the Tasks that wait for another: none here.",
    { at: "view", lacks: ["The cart total ignores the delivery cost"] },
  ),
  choice(
    "project-tasks",
    "mp-tqk-urgent",
    'The filter "High+"',
    "Only the Tasks of high priority.",
  ),
  choice(
    "project-tasks",
    "mp-t-dense",
    '"Compact cards"',
    "Each card is its title only.",
  ),
  dialog("project-tasks", "mp-t-add", '"New Task"', "The form for a new Task."),
  choice(
    "project-tasks",
    "mp-tf-cmd-*",
    "An agent over the columns",
    "Only that agent's Tasks.",
  ),
  choice(
    "project-tasks",
    "mp-tf-all",
    '"All" over the columns',
    "Every agent's Tasks.",
    { at: "view", shows: ["The cart total ignores the delivery cost"] },
    { first: [at("view", "mp-tf-cmd-*")] },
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
  ...fleets(
    "project-prs",
    "mp-pr-fleet",
    "Show the delivery date on the order page",
    "No pull request",
  ),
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
    { at: "view", shows: ["Sample Shop: launch the new checkout"] },
  ),
  on(page)(
    "view",
    "mp-art-i-*",
    "A plan in the list",
    "That plan is on the page.",
    { page: "artifacts" },
  ),
];

/** The tree of a plan (planeditview.js), on the project's own page and under Artifacts. */
const treeOf = (page: string, ns: string): ButtonRule[] => [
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
    { first: [at("view", `mp-pt-${ns}-col`)] },
  ),
  choice(
    page,
    `mp-pt-${ns}-tw-*`,
    "The arrow before a line",
    "What is under it is shown or hidden.",
  ),
  choice(
    page,
    `mp-pe-${ns}-row-prio-*`,
    "The priority of a line",
    "A small menu with the four priorities.",
    { at: "view", shows: ["Urgent"] },
  ),
];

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
    { first: [at("view", "mp-sl-sd-pop")] },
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
  ...(["ship", "rank", "task", "workflow"] as const).map((by) =>
    choice(
      "spend",
      `mp-sp-f-${by}`,
      `The view by ${by}`,
      "The list is by that, and the button is lit.",
    ),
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
];

const ASSIMILATIONS: ButtonRule[] = [
  dialog(
    "assimilations",
    "mp-as-new",
    '"New Assimilation"',
    "The form for one.",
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
  ...artifactTabs("artifacts"),
  ...artifactTabs("plan-tree"),
  ...artifactTabs("plan-map"),
  ...treeOf("plan-tree", "a:sd|local:sample-docs"),
  ...fleets("topology", "mp-topo-fleet", "P1.SS1.SH1.T3", "sample-site"),
  ...MAILBOX,
  ...SHIPSLOG,
  ...BUGS,
  ...SPEND,
  ...fleets("spend", "mp-sp-fleet", "sample-shop", "Nothing"),
  ...MACHINES,
  ...CLIPBOARD,
  ...ASSIMILATIONS,
  ...MACHINE,
];

export const RULES: ButtonRule[] = [
  ...DECISIONS,
  ...PAGE_RULES,
  ...VIEW,
  ...FRAME,
];
