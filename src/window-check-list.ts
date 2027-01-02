// The written list of what should happen (task P30.SS2.SH1.T3, ticket G3 of the FleetView fix plan): one row for every
// page and every button of FleetView, with what you do, what you should see, within how many seconds, and which
// `fleetctl` command gives the true value (or why there is none).
//
// The pages' rows are written here. A button's sentence is written once, beside what the check holds against it
// (src/window-check-buttons.ts RULES); its row here is made from that line, so the two cannot differ. The known faults
// stay in dev/window-check-known-faults.json. The report shows a page's sentence beside its pictures.
//
// `bun src/window-check-list.ts` prints the whole list.
// Standard library only.
import {
  ALL_RULES,
  type ButtonRule,
  RULES,
  SETTLE,
  WINDOW,
} from "./window-check-buttons.ts";
import { pagesFor } from "./window-check-pages.ts";

/** Within how many seconds: something is on the page, and the page is complete (src/window-check.ts LIMITS). */
export const PAGE_SECONDS = { content: 3, complete: 10 };

/** The parts of the window around a page. A page's row covers each of them. */
export const WINDOW_PARTS = [
  "header",
  "side",
  "page",
  "chat",
  "banner",
  "status",
  "bottom",
] as const;
export type WindowPart = (typeof WINDOW_PARTS)[number];

export interface PageLine {
  /** The page's id (src/window-check-pages.ts), or "frame". */
  page: string;
  title: string;
  do: string;
  /** One sentence for each part of the window. */
  see: Record<WindowPart, string>;
  within: typeof PAGE_SECONDS;
  /** The command that gives the true values, or "none: " and why. */
  truth: string;
}

const BANNER =
  'No banner: no "interrupted", no "Updating…", nothing about the live store not answering, no raw error.';
const STATUS =
  "The status bar says the live store is live, and counts agents, working agents and machines as `fleetctl agent ls` and `fleetctl fleet ls` do, with a figure and no dash for CPU, memory and disk.";
const BOTTOM =
  "The bottom line counts working agents, machines and what needs you, the same as the status bar and the page; its spend for today, this week, this month and since the first record agrees with `fleetctl usage --json`, and no part is more than the whole.";
const SIDE =
  "The side list shows its icons and each project or agent once, with no name cut short, and its counts match `fleetctl`.";
const NARROW =
  "The side list is a narrow bar of icons; the count beside an icon matches `fleetctl`.";
const CHAT_COLUMN =
  "The chat column beside the page shows its last lines and a box to write in, naming whom you write to.";
const CHAT_STRIP = "The chat is a strip at the right that opens it.";

/** What the page itself shows, and the command that gives its true values. */
const BODY: Record<string, [see: string, truth: string]> = {
  dashboard: [
    "Tiles for agents working, what needs you, machines online, Tasks done and open; charts with data; spend tiles filled; no tile with a dash or a false 0.",
    "fleetctl agent ls --json; fleetctl hold list --json; fleetctl fleet ls --json; fleetctl plan list --json; fleetctl usage --json",
  ],
  tasks: [
    "The Tasks of every project with each running agent and no other, under its Task.",
    "fleetctl agent ls --json; fleetctl task list --json",
  ],
  projects: [
    "Each project once, with what it waits on and its working Commanders, and its line of Tasks done.",
    "fleetctl spacedock ls --json; fleetctl plan list --json",
  ],
  "project-overview": [
    "The project's agents, open, in-progress, blocked and completed Tasks, what needs you, and the spend tiles.",
    "fleetctl plan list --json; fleetctl agent ls --json; fleetctl hold list --json",
  ],
  "project-plan": [
    "The project's Planets, Space Stations, Ships and Tasks with the Tasks done under each, and the columns by state.",
    "fleetctl plan list --json",
  ],
  "project-board": [
    "The project's Tasks as cards in columns by state.",
    "fleetctl plan list --json",
  ],
  "project-tasks": [
    "The project's Tasks listed with their state, number and Planet, and the counts of each state.",
    "fleetctl plan list --json",
  ],
  "project-agents": [
    "The project's agents, the same as `fleetctl` lists, with model, Task and state, and how many sleep.",
    "fleetctl agent ls --json",
  ],
  "project-epics": [
    "The plan as a tree of Planets, Space Stations and Ships with the Tasks done under each.",
    "fleetctl plan list --json",
  ],
  agent: [
    "The agent's name, state, model, Task, last activity, today's tokens and the machines it may use.",
    "fleetctl agent ls --json",
  ],
  "project-activity": [
    "The steps the project's agents took, newest first, with a filter by kind and agent.",
    "none: fleetctl has no command that lists an agent's steps",
  ],
  "project-prs": [
    "The open pull requests with their number and title, or that there are none when there are none.",
    "fleetctl pr list --json",
  ],
  "project-intake": [
    "The project's grilling rounds, spec and Approve, or that there is no grilling yet.",
    "fleetctl project intake <name> --json",
  ],
  "project-machines": [
    "The machines the project is attached to, and how many there are.",
    "fleetctl fleet ls --json",
  ],
  "project-settings": [
    "The project's name, with Edit and Delete.",
    "fleetctl spacedock ls --json",
  ],
  artifacts: [
    "The list of plans, and the chosen plan as cards with its counts; never a plan said to have no breakdown while it loads.",
    "fleetctl plan list --json",
  ],
  "plan-tree": [
    "The chosen plan as a tree with the Tasks done under each branch.",
    "fleetctl plan list --json",
  ],
  "plan-map": [
    "The chosen plan as a map with its icons and the Tasks done under each branch.",
    "fleetctl plan list --json",
  ],
  templates: [
    "Every agent template, how many there are, and the builder when New agent is pressed.",
    "fleetctl agent template list --json",
  ],
  limits: [
    "The limits of agents at once and of each machine as set, and the overrides.",
    "fleetctl director show --json",
  ],
  map: [
    'A ship for each project with its agents, and how many work, wait, ask and sleep; never "No agents" while it loads.',
    "fleetctl agent ls --json",
  ],
  topology: [
    "Each machine with its spacedocks, Ships, Captains, Commanders and Fighters, and the sum equals the rows under it.",
    "fleetctl topology --json",
  ],
  mailbox: [
    "What waits on you, open, snoozed and done, with counts that match the lists.",
    "fleetctl hold list --json; fleetctl mailbox marks",
  ],
  shipslog: [
    "The lines of every project, newest last, and the chain of command; what waits on you is the same number as in the Mailbox.",
    "fleetctl shipslog --json --all",
  ],
  decisions: [
    "Every decision that waits, with its options, what was decided, and the count in the header.",
    "fleetctl hold list --json",
  ],
  clipboard: [
    'Each saved snippet with its title, text and kind, or "Nothing saved yet" only when there is none.',
    "none: the snippets are kept in the window's store, which no fleetctl command reads",
  ],
  bugs: [
    "Every reported bug with its state, and the number reported in the header.",
    "fleetctl bug list --json",
  ],
  assimilations: [
    'Each Assimilation, or "No Assimilation yet" only when there is none.',
    "fleetctl assimilation list --json",
  ],
  machines: [
    "Every machine in a row with its load, and the counts over the rows equal the rows.",
    "fleetctl fleet ls --json",
  ],
  machine: [
    "The machine's name, its load figures and the projects on it.",
    "fleetctl fleet ls --json; fleetctl spacedock ls --json",
  ],
  "machine-services": [
    "The services this machine hosts, each with its state.",
    "fleetctl services list --json",
  ],
  "machine-access": [
    "The projects and the living agents with access to this machine; no agent that has ended.",
    "fleetctl agent ls --json; fleetctl spacedock ls --json",
  ],
  "machine-settings": [
    "The machine's place in the order machines are used, its switches and numbers, and Save and Revert.",
    "fleetctl director show --json",
  ],
  services: [
    "Each service with its state, host and where it can run, and how many are up.",
    "fleetctl services list --json",
  ],
  spend: [
    "One figure for today, the week, the month and since the first record, the same as the Dashboard.",
    "fleetctl usage --json; fleetctl spend panel --json",
  ],
  tokens: [
    "Each secret by name and expiry, as many as `fleetctl secret list` says; never a value.",
    "fleetctl secret list --json",
  ],
  settings: [
    "Each card with the saved choice marked, and each machine named rightly.",
    "none: the look and layout choices are the window's own; the sandbox choice is `fleetctl sandbox --json`",
  ],
  chat: [
    "The team chat full width: the last lines at once, your own lines among them, and a box to write in.",
    "none: fleetctl has no command that prints the team chat",
  ],
};

/** The ids of the pages whose layout shows the chat column (PageSpec.chat). */
const SPECS = pagesFor({ shop: "sample-shop", here: "sample-mac" });

const headerSays = (head: string | undefined) =>
  head === undefined
    ? "No header: the chat covers it."
    : `The header says "${head}", with its buttons, and any count in it matches the page.`;

export const PAGE_LINES: PageLine[] = [
  ...SPECS.map((spec): PageLine => {
    const [body, truth] = BODY[spec.id] ?? ["", ""];
    return {
      page: spec.id,
      title: spec.title,
      do:
        spec.id === "chat"
          ? "Open a project's Overview and press the button that makes the chat full width."
          : `Open the page "${spec.title}".`,
      see: {
        header: headerSays(spec.full ? undefined : spec.head),
        side: spec.full
          ? "No side list: the chat covers it."
          : spec.chat
            ? SIDE
            : NARROW,
        page: body,
        chat: spec.full
          ? "The chat is the page."
          : spec.chat
            ? CHAT_COLUMN
            : CHAT_STRIP,
        banner: BANNER,
        status: STATUS,
        bottom: BOTTOM,
      },
      within: PAGE_SECONDS,
      truth,
    };
  }),
  {
    page: "frame",
    title: "The frame around every page",
    do: "Look around any page.",
    see: {
      header: "Every page has its header with its name.",
      side: SIDE,
      page: "The page under the frame still works when a sheet or menu of the frame was opened and closed.",
      chat: CHAT_COLUMN,
      banner: BANNER,
      status: STATUS,
      bottom: BOTTOM,
    },
    within: PAGE_SECONDS,
    truth:
      "fleetctl agent ls --json; fleetctl fleet ls --json; fleetctl hold list --json",
  },
];

/** The sentence of a page's row, the whole window in one line, as the report shows it beside the pictures. */
export const sentenceOf = (line: PageLine): string =>
  WINDOW_PARTS.map((p) => line.see[p]).join(" ");

/** A page's row; a row in another look ("bugs@dark") is the same page. */
export const pageLine = (id: string): PageLine | undefined =>
  PAGE_LINES.find((l) => l.page === id.split("@")[0]);

// ---- the buttons

export interface ButtonLine {
  page: string;
  part: string;
  name: string;
  do: string;
  see: string;
  within: number;
  truth: string;
}

/**
 * Buttons that change something fleetctl can show, where the check's own line holds the window only: the command that
 * gives the true value, by page and control. A name here that no line has any more fails the test.
 */
const WRITTEN: Record<string, string> = {
  "mailbox|mp-mb-ask-*-ok": "fleetctl hold list --json",
  "agent|mp-ag-risk-*": "fleetctl agent ls --json",
  "machine-settings|mp-vm-lim-save": "fleetctl director show --json",
  "limits|mp-lim-set-*": "fleetctl director show --json",
  "templates|mp-tpl-save-btn": "fleetctl agent template list --json",
  "settings|mp-set-sandbox-on": "fleetctl sandbox --json",
  "settings|mp-set-sandbox-off": "fleetctl sandbox --json",
  "frame|mp-tp-dsave": "fleetctl task show <id>",
};

// As RULES does (rulesOn): what this platform's app does not draw is left out, as the sandbox's "On" on Windows. A name
// no line has on any platform stays, and fails the test.
const keysOf = (rules: ButtonRule[]) =>
  new Set(rules.map((r) => `${r.page}|${r.name}`));
const here = keysOf(RULES);
const anywhere = keysOf(ALL_RULES);
export const WRITES: Record<string, string> = Object.fromEntries(
  Object.entries(WRITTEN).filter(([k]) => here.has(k) || !anywhere.has(k)),
);

function truthOf(r: ButtonRule): string {
  const f = r.after?.fleetctl;
  if (f) return `fleetctl ${f.args.join(" ")}`;
  const written = WRITES[`${r.page}|${r.name}`];
  if (written) return written;
  if (r.skip !== undefined) return `none: not pressed, because ${r.skip}`;
  if (r.after?.out !== undefined)
    return "none: it goes to the clipboard or the browser, which the check writes down";
  return "none: the check holds this press against what the window shows";
}

export const BUTTON_LINES: ButtonLine[] = RULES.map((r) => ({
  page: r.page,
  part: r.part,
  name: r.name,
  do: [
    ...(r.first ?? []).map(
      (s) => `${s.part === WINDOW ? "run" : "press"} "${s.name}"`,
    ),
    `${r.key ? `press the key ${r.key} on` : r.text ? `type "${r.text}" in` : "press"} ${r.what}`,
  ].join(", then "),
  see: r.see,
  within: r.wait ?? SETTLE,
  truth: truthOf(r),
}));

// ---- the buttons the throwaway fleet never draws

/**
 * Buttons of the code that no line of the check presses (a change to review, an agent's terminal, an Assimilation
 * at work). Each sentence was read from the button's own code
 * and has not been seen in a window. [file of mods/fleet-view, name with `*`, what it is, what you should see, true
 * value]. A button that a run draws belongs in the check's lines, not here: the run names it as one with no written line.
 */
export const UNDRAWN: [
  file: string,
  name: string,
  what: string,
  see: string,
  truth?: string,
][] = [
  [
    "sidebar",
    "mp-tr-fl:*:listerr",
    "The line that says a list could not be read, there only when a read failed",
    "Nothing: it is a message.",
  ],
  [
    "decisions",
    "mp-dec-pb-*",
    '"Open task" on a planned decision',
    "The project's Tasks open with that Task's panel.",
  ],
  [
    "decisions",
    "mp-dec-pd-*",
    '"Decide" on a planned decision',
    "The decision's dialog opens with its options.",
    "fleetctl hold list --json",
  ],
  [
    "decisions",
    "mp-dec-pa1-*",
    '"Allow once" on a permission prompt',
    "The prompt is answered and leaves the list.",
  ],
  [
    "decisions",
    "mp-dec-pa2-*",
    '"Allow for the session" on a permission prompt',
    "The prompt is answered and leaves the list.",
  ],
  [
    "decisions",
    "mp-dec-pa3-*",
    '"Deny" on a permission prompt',
    "The prompt is answered and leaves the list.",
  ],
  [
    "review",
    "mp-tp-rv-*",
    '"Review" or "Hide" of a pull request',
    "The change opens under the line, or closes.",
  ],
  [
    "review",
    "mp-rv-retry-*",
    '"Try again" on a change that could not be read',
    "The change is read again.",
  ],
  [
    "review",
    "mp-rv-ch-*",
    '"Request changes"',
    "A box for your words opens with Send and Cancel.",
  ],
  [
    "review",
    "mp-rv-send-*",
    "Send in that box",
    "With words: the request for changes is sent. With none: nothing is sent.",
  ],
  [
    "review",
    "mp-rv-x-*",
    "Cancel in that box",
    "The box closes; nothing is sent.",
  ],
  [
    "review",
    "mp-rv-ok-*",
    '"Approve" of a pull request',
    'The card says "Approved", or why it could not.',
  ],
  [
    "review",
    "mp-wt-tr-retry",
    '"Try again" on the file tree',
    "The tree is read again.",
  ],
  [
    "review",
    "mp-wt-fv-diff",
    '"Show its diff" of a file',
    "The file's changes are shown.",
  ],
  [
    "review",
    "mp-wt-fv-edit",
    '"Edit" of a file',
    "The file can be edited, with a message and Commit.",
  ],
  [
    "review",
    "mp-wt-fv-cancel",
    '"Cancel" of the edit',
    "The edit closes; the file is as it was.",
  ],
  [
    "review",
    "mp-wt-fv-commit",
    '"Commit" of the edit',
    'The change is committed; with no change it says "Nothing changed".',
  ],
  [
    "review",
    "mp-wt-refresh",
    "The refresh button of a worktree's changes",
    "The changes are read again.",
  ],
  [
    "review",
    "mp-wt-retry",
    '"Try again" on changes that could not be read',
    "The changes are read again.",
  ],
  [
    "lib",
    "mp-ag-stopping",
    '"Stopping…"',
    "Nothing happens: the agent is being stopped.",
  ],
  [
    "vmview",
    "mp-vm-ssh-pw",
    '"Change SSH Password"',
    "The form for the machine's password.",
  ],
  [
    "vmview",
    "mp-vm-trust",
    '"Install SSH Key"',
    "A terminal opens that installs the key, or a notice says why not.",
  ],
  ["vmview", "mp-mo-add", '"Add Machine"', "The form for a new machine."],
  [
    "workspace",
    "mp-pm-new",
    '"New Machine" of a project',
    "The form for a new machine, with the project in it.",
  ],
  [
    "workspace",
    "mp-ag-start",
    '"Start" or "Ask firstmate to start" of an agent',
    "The agent starts, or the request is noted with its time, or a notice says why not.",
    "fleetctl agent ls --json",
  ],
  [
    "workspace",
    "mp-ag-term",
    '"Terminal" of an agent',
    "The agent's terminal is shown.",
  ],
  [
    "workspace",
    "mp-epics-done",
    '"Show done" or "Hide done"',
    "The finished Planets are listed, or hidden.",
    "fleetctl plan list --json",
  ],
  [
    "workspace",
    "mp-ps-docs",
    '"Regenerate AGENTS.md"',
    'A notice says "AGENTS.md regenerated", or why not.',
  ],
  [
    "assimilationsview",
    "mp-as-fixture-off",
    '"Show the real ones"',
    "The real Assimilations are listed.",
    "fleetctl assimilation list --json",
  ],
  [
    "assimilationsview",
    "mp-as-fixture-on",
    '"Show the sample set"',
    "The sample Assimilations are listed.",
  ],
  [
    "assimilationsview",
    "mp-as-pc-*",
    "A choice for a Scan that paused",
    "The Scan goes on, is tried again or is dropped, as the button says.",
    "fleetctl assimilation list --json",
  ],
  [
    "assimilationsview",
    "mp-as-tk-*-save",
    '"Save" of a ticket',
    "The ticket shows the new words.",
  ],
  [
    "assimilationsview",
    "mp-as-tk-*-cancel",
    '"Cancel" of the edit of a ticket',
    "The edit closes; the ticket is as it was.",
  ],
  [
    "assimilationsview",
    "mp-as-tk-*-edit",
    '"Edit" of a ticket',
    "The ticket can be written.",
  ],
  [
    "assimilationsview",
    "mp-as-tk-*-drop",
    '"Drop" of a ticket',
    'It says "Click again to drop"; the second press drops the ticket.',
  ],
  [
    "artifacts",
    "mp-art-convert",
    '"Convert to epics and tasks"',
    "The plan's items are made into Planets and Tasks.",
    "fleetctl plan list --json",
  ],
  [
    "secretwizard",
    "mp-sw-fl-*",
    "A fleet the secret is saved on",
    "The fleet is chosen, or left out.",
  ],
  [
    "taskpanel",
    "mp-tp-wt-load",
    '"Show diff" of a Task',
    "The Task's changes are shown.",
  ],
  [
    "taskpanel",
    "mp-tp-term-open",
    '"Open agent terminal"',
    "The terminal of the Task's agent is shown.",
  ],
  [
    "taskpanel",
    "mp-tp-term-shell",
    '"Open live shell"',
    "A shell for the Task opens.",
  ],
  [
    "taskpanel",
    "mp-tp-term-start",
    '"Start agent"',
    "An agent starts on the Task, or the panel says why not.",
    "fleetctl agent ls --json",
  ],
  [
    "taskpanel",
    "mp-tp-term-build",
    '"Start as build"',
    "A build agent starts on the Task, or the panel says why not.",
    "fleetctl agent ls --json",
  ],
  [
    "taskpanel",
    "mp-tp-term-req",
    '"Ask firstmate to start it"',
    "The request is sent to the First Mate.",
  ],
  [
    "taskpanel",
    "mp-tp-term-use",
    '"Use" the template that fits',
    "The Task starts with that template.",
  ],
  [
    "taskpanel",
    "mp-tp-term-folder",
    '"Open folder" of the agent',
    "The computer's file window opens on the folder, or a notice says it could not.",
  ],
  [
    "taskpanel",
    "mp-tp-wt-open",
    "The open button of a worktree",
    "The computer's file window opens on the folder, or a notice says it could not.",
  ],
  [
    "builderview",
    "mp-bld-adjust-page",
    '"Adjust on one page"',
    "The template is shown on one page.",
  ],
  [
    "builderview",
    "mp-bld-adjust-steps",
    '"Adjust step by step"',
    "The template is shown from its first step.",
  ],
  [
    "builderview",
    "mp-bld-use-btn",
    '"Set agent"',
    "The Task named gets the saved template, or it says why not.",
    "fleetctl task show <id>",
  ],
  [
    "toolbar",
    "mp-ed-again",
    '"Open Again" of the editor',
    "The editor opens again.",
  ],
  ["toolbar", "mp-ed-change", '"Change Editor"', "The Settings page opens."],
  [
    "toolbar",
    "mp-ed-install",
    '"Install Neovim"',
    "Neovim is installed in the machine's terminal.",
  ],
  [
    "toolbar",
    "mp-vmterm-retry",
    '"Try Again" of a machine\'s terminal',
    "The connection is tried again.",
  ],
  [
    "toolbar",
    "mp-vmterm-key",
    '"Install SSH Key" from a machine\'s terminal',
    "The key is installed in the terminal.",
  ],
  [
    "chat",
    "mp-reply-x",
    '"Cancel reply"',
    "The line you answered is no longer quoted.",
  ],
  [
    "form",
    "mp-imp-load",
    '"Load File…" of the machines import',
    "A file is chosen and read, or the form says why not.",
  ],
  [
    "form",
    "mp-imp-ex",
    '"Copy Example"',
    "An example file is on the clipboard and a notice says so.",
  ],
  [
    "panehead",
    "mp-ph-r-*",
    "Split a terminal to the right",
    "A second terminal stands beside it.",
  ],
  [
    "panehead",
    "mp-ph-d-*",
    "Split a terminal downwards",
    "A second terminal stands under it.",
  ],
  [
    "panehead",
    "mp-ph-z-*",
    "Zoom or unzoom a terminal",
    "The terminal fills the space, or goes back.",
  ],
  ["panehead", "mp-ph-x-*", "Close a terminal", "The terminal is gone."],
  [
    "planview",
    "mp-plan-diff",
    '"Show changes" of a Task',
    "The branch's commits and changes.",
    "fleetctl berth diff <id>",
  ],
  [
    "planview",
    "mp-plan-term",
    '"Find terminal"',
    'The agent on the Task with its state, or "No Commander is running on this task."',
    "fleetctl agent ls --json",
  ],
  [
    "planview",
    "mp-plan-merge",
    '"Merge into the Ship"',
    'It asks "Click again to merge"; the second press merges and shows what came of it.',
  ],
  [
    "secretrequests",
    "mp-sreq-*-use-*",
    '"Use" a stored secret for a request',
    "A notice says it was sent to the Task.",
  ],
  [
    "secretrequests",
    "mp-sreq-*-enter",
    '"Enter a value…" for a request',
    "The form for the value.",
  ],
  [
    "mapview",
    "mp-map-assim-x",
    "Close the card of an Assimilation on the map",
    "The card is gone.",
  ],
  [
    "mapview",
    "mp-map-more-x",
    "Close the list of more on the map",
    "The list is gone.",
  ],
  [
    "mapview",
    "mp-map-result-x",
    "Close a result on the map",
    "The result is gone.",
  ],
  [
    "mapview",
    "mp-map-cf-no",
    '"Cancel" of a question on the map',
    "The question closes; nothing is done.",
  ],
  [
    "mapview",
    "mp-map-cf-yes",
    "The confirming button of a question on the map",
    "The question closes and what it names is done.",
  ],
  [
    "mapview",
    "mp-map-add",
    '"Add an agent" on the map',
    "The form for a new agent.",
  ],
  [
    "chat",
    "mp-chat-picnote-x",
    "The × of the line that says a picture's file is gone or lies on another machine",
    "The line goes away.",
  ],
  [
    "project-intake",
    "mp-intake-open-proposal",
    '"Open proposal on Plan page", or "Open Plan page", on the Proposal card',
    "The project's Plan page.",
  ],
  [
    "project-intake",
    "mp-intake-spec-open",
    '"Open file" on the Spec card',
    "The spec file opens in the system's own program.",
  ],
  [
    "project-intake",
    "mp-intake-spec-approve",
    '"Approve" on the Spec card, there while an approval is asked',
    "It says Approving… while the answer is sent; the card then says approved, or why not.",
  ],
  [
    "project-intake",
    "mp-intake-spec-decisions",
    '"See it on Decisions", there after a yes the plan gate did not accept',
    "The Decisions page for this project.",
  ],
  [
    "project-intake",
    "mp-intake-ans-*",
    '"Answer" on a grilling question that waits',
    "It says Sending…; the question then shows its answer.",
  ],
  [
    "project-intake",
    "mp-intake-r*-all",
    '"Accept recommended" on a grilling round with several waiting questions',
    "Every waiting question of the round gets its recommended answer.",
  ],
  [
    "project-intake",
    "mp-intake-retry",
    '"Try again", there after the project\'s grilling and spec could not be read',
    "Both are read again.",
  ],
];

/** Calls of a button helper that draw a label, not a control. */
export const NOT_CONTROLS = ["conflicts"];

for (const [file, name, what, see, truth] of UNDRAWN)
  BUTTON_LINES.push({
    page: file,
    part: "view",
    name,
    do: `press ${what}`,
    see,
    within: SETTLE,
    truth:
      truth ??
      "none: no line of the check presses it, and it was not seen in a window",
  });

// ---- what the audit could not check (Part 1 of the fix plan)

export interface OpenItem {
  /** The item's name in the fix plan. */
  item: string;
  do: string;
  see: string;
  within: number;
  truth: string;
  /** The pages of this list whose rows and buttons check it, or why the check cannot. */
  checkedBy: string[] | { notYet: string };
  ticket: string;
}

const open = (
  item: string,
  what: string,
  see: string,
  ticket: string,
  checkedBy: OpenItem["checkedBy"],
  truth = "none: see what the window shows",
  within = PAGE_SECONDS.complete,
): OpenItem => ({
  item,
  do: what,
  see,
  within,
  truth,
  checkedBy,
  ticket,
});

/** Every item the plan marks "Not checked", "not driven" or "Not settled". */
export const OPEN_ITEMS: OpenItem[] = [
  open(
    "buttons of an agent's page (agents 2)",
    "Open an agent's page and press Start, Stop, Restart, Assign Task, Chat, Risk, Auto-restart and Machine access.",
    "Each does what its row in this list says.",
    "G2",
    ["agent"],
  ),
  open(
    'Templates, Save for "Every project" and a refused model (agents 8)',
    "Change a template, choose Every project and save; then name a model that is refused.",
    "It says saved, or says why not.",
    "F1",
    ["templates"],
    "fleetctl agent template list --json",
  ),
  open(
    "Agent map chips, ship cards, drag, zoom, legend (agents 14)",
    "Open the Agent map and use each.",
    "Each does what its row says; a ship dragged stays where it was put.",
    "G2",
    ["map"],
    "fleetctl agent ls --json",
  ),
  open(
    "Topology, click an agent (agents 16)",
    "Open Topology and click an agent.",
    "Its terminal opens over the page.",
    "G2",
    ["topology"],
  ),
  open(
    "Services: Refresh, host picker, Move, a locked row (V-2)",
    "Open Services and use each.",
    "The list is read again; a host is chosen; a locked row says why it cannot move.",
    "G2",
    ["services"],
    "fleetctl services list --json",
  ),
  open(
    "Tokens & Access: Add, Show, Copy, Hide, Edit, Remove (TA-2)",
    "Use each on a made-up secret.",
    "The list follows each; a value is never in a picture.",
    "G2",
    {
      notYet:
        "the system's secret store is one for the whole computer, so the throwaway fleet holds no secret value to show",
    },
    "fleetctl secret list --json",
  ),
  open(
    "Settings: appearance, colours, frame, editor, sandbox, layout, reset (ST-6)",
    "Press each on the Settings page.",
    "The window changes as chosen and the choice is lit and kept.",
    "G2",
    ["settings"],
    "fleetctl sandbox --json",
  ),
  open(
    "Machines: search, chips, group, sort, Edit, Lock, Delete, Terminal",
    "Use each on the Machines page.",
    "The rows follow the choice; a locked machine says it is locked.",
    "G2",
    ["machines"],
    "fleetctl fleet ls --json",
  ),
  open(
    "Spend: the fleet picker and a plan's detail",
    "Choose a fleet and open a plan's detail.",
    "The figures are those of the chosen fleet.",
    "G2",
    ["spend"],
    "fleetctl usage --json",
  ),
  open(
    "Decisions: Prompts, fleet chooser, Approve, Accept all, Grilling",
    "Use each on the Decisions page.",
    "The list follows each; what is answered leaves the open list.",
    "G2",
    ["decisions"],
    "fleetctl hold list --json",
  ),
  open(
    "Artifacts: convert and the map",
    "Convert an item and open the Map tab.",
    "The Task is made and the map is drawn.",
    "G2",
    ["artifacts", "plan-map"],
    "fleetctl plan list --json",
  ),
  open(
    "Clipboard: New, Copy, Pin, Edit, Delete and the keys Enter, E, P",
    "Use each on a snippet.",
    "The list follows each.",
    "G2",
    ["clipboard"],
  ),
  open(
    "Bugs: report, filters, the fix Task link",
    "Report a bug, filter by project and state, open the fix Task.",
    "The bug is listed, the filters narrow the list, the Task opens.",
    "G2",
    ["bugs"],
    "fleetctl bug list --json",
  ),
  open(
    "Assimilations: Start and an Assimilation's page",
    "Start one and open it.",
    "It is listed and its page shows its state.",
    "G2",
    ["assimilations"],
    "fleetctl assimilation list --json",
  ),
  open(
    "Review and Changes, Create pull request, search, Ctrl+J, notices",
    "Open each.",
    "Each opens, shows what it names and closes; the page under it still works.",
    "G2",
    ["frame", "project-prs"],
    "fleetctl pr list --json",
  ),
  open(
    "the saved chat list (chat 2)",
    "Close and open the window with the store away and read the chat.",
    "The saved lines with the time they are from.",
    "G4",
    {
      notYet:
        "the check does not yet play a store that is away (ticket G4, the bad days)",
    },
  ),
  open(
    "an empty Mailbox list saved over a good one (chat 9)",
    "Open the Mailbox with the store away, then with it back.",
    "The list it had is still there.",
    "G4",
    { notYet: "needs a store that is away (ticket G4)" },
  ),
  open(
    "project chat slow in a new window (chat 18)",
    "Open a new window and a project.",
    "The chat shows its last lines.",
    "G4",
    ["project-overview"],
    "none: fleetctl has no command that prints the team chat",
    PAGE_SECONDS.content,
  ),
  open(
    "Updating… after a change of layout at start (decisions 2)",
    "Start FleetView and switch the layout at once.",
    'No part of the window says "Updating…".',
    "G4",
    { notYet: "the check does not switch the layout during start" },
  ),
  open(
    '"Limits left" on the Dashboard (plans 5)',
    "Open the Dashboard and read the whole page.",
    'A figure under "Limits left", not "Checking…".',
    "E2",
    ["dashboard"],
  ),
  open(
    '"Nothing waits on you" beside a read error (decisions 3)',
    "Open Decisions with the list unreadable.",
    'It says it could not read, never "Nothing waits on you".',
    "C1",
    { notYet: "the check does not make a read fail (ticket C1 and G4)" },
  ),
  open(
    "the fleet choice changes nothing (plans 23)",
    "Choose each fleet on a page that has the choice.",
    "What is listed is that fleet's.",
    "G2",
    ["decisions", "spend", "topology", "shipslog"],
    "fleetctl fleet ls --json",
  ),
  open(
    "agents with no window not counted (agents 3)",
    "Compare the agents on every page with the list of agents.",
    "The same number everywhere.",
    "P30.SS1.SH1.T63",
    ["dashboard", "frame"],
    "fleetctl agent ls --json",
  ),
  open(
    "Assimilations and Clipboard not compared again",
    "Open each and compare with what was put into the throwaway fleet.",
    "The same entries, or none only when there are none.",
    "G1",
    ["assimilations", "clipboard"],
    "fleetctl assimilation list --json",
  ),
  open(
    "the same pages on the PC (chat 1, 5, S-1, M-5)",
    "Run the check on the PC.",
    "The same report as on the Mac.",
    "G6",
    { notYet: "the check of this list runs on the machine it is run on only" },
  ),
  open(
    "a click on a picture in a chat line (P31.SS1.SH1.T33)",
    "In the chat column and in the full-width chat, click anywhere on the box of a picture in a chat line with a real mouse click; then close the viewer; then click a picture whose file was removed.",
    "The original opens in the computer's own picture viewer, and closing the viewer leaves the chat as before; the picture whose file is gone gets a line saying it is gone or lies on another machine. The hand pointer shows on it.",
    "P31.SS1.SH1.T33",
    {
      notYet:
        "the throwaway fleet has no chat line with a picture attached, so no line of the check clicks one",
    },
  ),
  open(
    "a click on the ticket number in a chat line's head (P31.SS1.SH1.T34)",
    "In the chat column and in the full-width chat, click the #number in the head of a chat line with a real mouse click; then the number of a ticket of another project; then a number no plan has.",
    "A Task opens its own project's Tasks page with its panel open (a Ship or Station opens in that project's Plan); the full-width chat goes back to the column; the unknown number gets one line saying it was not found. Nothing else happens to the line. The hand pointer shows on the number.",
    "P31.SS1.SH1.T34",
    {
      notYet:
        "the throwaway fleet has no chat line about a Task, so no line of the check clicks one",
    },
  ),
  open(
    "the 1 MiB limit (repeat cause 5)",
    "Fill the fleet with more than 1 MiB of records and open every page.",
    "Every page still draws.",
    "G4",
    { notYet: "the throwaway fleet is small" },
  ),
  open(
    "First Mate wakes and idle agents' cost (loops 2, 8)",
    "Read the usage of a week.",
    "Idle agents cost nearly nothing.",
    "P30.SS1.SH1.T66",
    { notYet: "a measure over a week, not a press in a window" },
    "fleetctl usage --json",
  ),
  open(
    "the same alert many times and raw tool output in chat (loops note)",
    "Read the team chat over a day.",
    "Each alert once, in plain words.",
    "W7",
    { notYet: "needs a day of events" },
  ),
  open(
    "a message to an idle Commander (brief, 21 Dec 09:40)",
    "Send a message to an agent idle at its prompt.",
    "It arrives within a minute.",
    "G4",
    { notYet: "the check does not send to an idle agent yet (ticket G4)" },
    "fleetctl inbox list <task>",
    60,
  ),
  open(
    "closing an agent leaves its test run going (brief, 21 Dec 12:45)",
    "Stop an agent that runs a test.",
    "Nothing it started is left running.",
    "W5",
    { notYet: "the check starts no real agent" },
  ),
  open(
    'Antigravity "signed out" (repeat 7, repeat cause 6)',
    "Start an Antigravity agent on each machine.",
    "It is signed in.",
    "not ticketed in the fix plan",
    {
      notYet:
        "the check starts no real agent on the account of the person using this computer",
    },
  ),
  open(
    "the manual names the wrong tabs (M-18)",
    "Read the Machines part of the manual beside the page.",
    "The same tabs.",
    "H2",
    { notYet: "the manual is not part of the window" },
  ),
  open(
    '"all" listed as an agent in the Ship\'s Log (chat 13)',
    "Open the chain of command.",
    'No agent called "all".',
    "H2",
    ["shipslog"],
    "fleetctl shipslog --json --all",
  ),
  open(
    "the agent builder does not open (agents 12)",
    "Open Templates and press New agent.",
    'The builder opens, with no "driver:" line.',
    "F3",
    ["templates"],
    "fleetctl agent template list --json",
    PAGE_SECONDS.content,
  ),
  open(
    "a decision answered while the store is away (cause F)",
    "Answer a decision with the store away.",
    'It says "Decided" within a second.',
    "F4",
    { notYet: "the check does not play a store that is away (ticket G4)" },
    "fleetctl hold list --json",
    1,
  ),
  open(
    "the Updated notice that never goes (decisions 5)",
    "Open a new window and wait.",
    "The notice goes, or closes with its ×.",
    "none: only in a new Herdr home",
    { notYet: "every window of the check is new, so it shows each time" },
  ),
];

/** The whole list as text: what `bun src/window-check-list.ts` prints. */
export function printList(): string {
  const out = ["# What should happen in FleetView", "", "## Pages", ""];
  for (const l of PAGE_LINES)
    out.push(
      `- ${l.title} (${l.page}). Do: ${l.do} See: ${sentenceOf(l)} Within: content ${l.within.content} s, complete ${l.within.complete} s. True value: ${l.truth}.`,
    );
  out.push("", "## Buttons", "");
  for (const l of BUTTON_LINES)
    out.push(
      `- [${l.page}, ${l.part}] ${l.name}. Do: ${l.do}. See: ${l.see} Within: ${l.within} s. True value: ${l.truth}.`,
    );
  out.push("", "## Not checked by the audit", "");
  for (const o of OPEN_ITEMS)
    out.push(
      `- ${o.item}, ticket ${o.ticket}. Do: ${o.do} See: ${o.see} Within: ${o.within} s. True value: ${o.truth}. Checked: ${Array.isArray(o.checkedBy) ? `by the rows of ${o.checkedBy.join(", ")}` : `not yet: ${o.checkedBy.notYet}`}.`,
    );
  out.push(
    "",
    "Known faults, each with its Task: dev/window-check-known-faults.json.",
  );
  return out.join("\n");
}

if (import.meta.main) console.log(printList());
