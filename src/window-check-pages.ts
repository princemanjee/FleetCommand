// Every FleetView page `fleetctl window check` visits (task P30.SS2.SH1.T1), with the command that opens it and what
// it must show on the throwaway fleet. The rows follow Part 3 of the fix plan (.scratch/fleetview-audit/fix-plan.md).
//
// A count is held against fleetctl's (`truth` names it: agents, working, decisions, bugs, secrets, projects, machines,
// services, clips, chatLines). `needYou` has no fleetctl command: a page's figure is held against the bottom line's.
import type { Expect, PageSpec } from "./window-check.ts";

const n = /^(\d+)$/;
/** The number a tile draws under its label. */
const tile = (label: string, truth: string, where?: string): Expect => ({
  what: `"${label}"`,
  under: label,
  find: n,
  truth,
  ...(where === undefined ? {} : { in: where }),
});

/** The heading of the list of agents says how many work ("AGENTS 2 working"; task P30.SS1.SH1.T63). */
const WORKING_AGENTS: Expect = {
  what: '"AGENTS"',
  under: "AGENTS",
  find: /^(\d+) working$/,
  truth: "working",
  in: "sidebar",
};

/** `shop` is the throwaway fleet's main project, `here` its machine. */
export function pagesFor(o: {
  shop: string;
  here: string;
  /** What FleetView calls this kind of computer: "Mac" when left out, "PC" on Windows. */
  kind?: string;
}): PageSpec[] {
  const named = (text: string) =>
    o.kind === undefined ? text : text.replace(/ · Mac$/, ` · ${o.kind}`);
  const project = (tab: string) => `fleet-view.go:project:${o.shop}@${tab}`;
  // A project's pages and an agent's show the chat column beside them (toolbar.js MODES), and the side list of
  // projects with its count.
  const inProject = (p: PageSpec): PageSpec =>
    p.id.startsWith("project-") || p.id === "agent"
      ? {
          ...p,
          chat: true,
          expect: [
            ...(p.expect ?? []),
            tile("SPACEDOCKS", "projects", "sidebar"),
          ],
        }
      : p;
  const pages: PageSpec[] = [
    {
      id: "dashboard",
      title: "Dashboard",
      go: "fleet-view.dashboard",
      expect: [
        tile("Agents working", "working"),
        {
          what: "running agents under Agents working",
          find: /^of (\d+) running\b/,
          truth: "agents",
        },
        tile("Needs you", "needYou"),
        {
          what: "machines under Machines online",
          under: "Machines online",
          find: /^\d+\/(\d+)$/,
          truth: "machines",
        },
      ],
    },
    { id: "tasks", title: "Tasks", go: "fleet-view.tasks-page" },
    {
      id: "projects",
      title: "Projects",
      go: "fleet-view.projects-page",
      expect: [
        {
          what: "projects in the header",
          in: "header",
          find: /^(\d+) projects?\b/,
          truth: "projects",
        },
      ],
      readings: [
        {
          what: "projects by what they wait on, in the header",
          in: "header",
          find: /^(\d+) projects?: (\d+) waiting on you · (\d+) with a Commander working · (\d+) waiting$/,
          truth: [
            "projects",
            "projectsWaiting",
            "projectsWorking",
            "projectsBlocked",
          ],
        },
      ],
    },
    {
      id: "project-overview",
      title: "Spacedock: Overview",
      go: project("overview"),
    },
    { id: "project-plan", title: "Spacedock: Plan", go: project("plan") },
    { id: "project-board", title: "Spacedock: Board", go: project("board") },
    { id: "project-tasks", title: "Spacedock: Tasks", go: project("tasks") },
    { id: "project-agents", title: "Spacedock: Agents", go: project("agents") },
    { id: "project-epics", title: "Spacedock: Epics", go: project("epics") },
    {
      id: "agent",
      title: "An agent's page",
      go: `fleet-view.go-agent:${o.shop}|cmd-p1.ss1.sh1.t3`,
      // The agent opened is one that works on a Task.
      none: [{ text: /^No task in progress\.?$/, truth: "working" }],
    },
    {
      id: "project-activity",
      title: "Spacedock: Activity",
      go: project("activity"),
    },
    {
      id: "project-prs",
      title: "Spacedock: PRs",
      go: project("prs"),
      none: [{ text: /^No open pull requests/, truth: "prs" }],
    },
    {
      id: "project-machines",
      title: "Spacedock: Machines",
      go: project("machines"),
      expect: [tile("Machines", "machines")],
    },
    {
      id: "project-settings",
      title: "Spacedock: Settings",
      go: project("settings"),
    },
    { id: "artifacts", title: "Artifacts", go: "fleet-view.artifacts" },
    {
      id: "plan-tree",
      title: "Artifacts: Plan breakdown",
      go: "fleet-view.plan-tree",
    },
    { id: "plan-map", title: "Artifacts: Map", go: "fleet-view.plan-map" },
    {
      id: "templates",
      title: "Agents: Templates",
      go: "fleet-view.templates",
      expect: [WORKING_AGENTS],
      readings: [
        {
          what: "templates",
          find: /^(\d+) templates for \S+$/,
          truth: ["templates"],
        },
      ],
    },
    {
      id: "limits",
      title: "Agents: Limits",
      go: "fleet-view.limits",
      expect: [WORKING_AGENTS],
    },
    {
      id: "map",
      title: "Agent map",
      go: "fleet-view.map",
      none: [{ text: /^No agents$/, truth: "agents" }],
    },
    { id: "topology", title: "Topology", go: "fleet-view.topology" },
    {
      id: "mailbox",
      title: "Mailbox",
      go: "fleet-view.mailbox",
      expect: [
        {
          what: "items that need you, in the header",
          in: "header",
          find: /^(\d+) need you\b/,
          truth: "needYou",
        },
        {
          what: "decisions waiting, in the header",
          in: "header",
          find: /\b(\d+) decisions? waiting$/,
          truth: "decisions",
        },
      ],
    },
    {
      id: "shipslog",
      title: "Ship's Log",
      go: "fleet-view.shipslog",
      // Choices of the closed list "All spacedocks".
      hidden: ["sample-docs · This fleet", "sample-site · sample-pc"],
      // Ticket E3 of the fix plan: "waiting on you" is one number in the Ship's Log, the Mailbox and the Dashboard.
      expect: [
        {
          what: "waiting on you, in the header",
          in: "header",
          find: /^(\d+) waiting on you$/,
          truth: "needYou",
        },
      ],
    },
    {
      id: "decisions",
      title: "Decisions",
      go: "fleet-view.decisions",
      expect: [
        {
          what: "decisions waiting, in the header",
          in: "header",
          find: /^(\d+) waiting on you$/,
          truth: "decisions",
        },
        tile("Decisions", "decisions"),
      ],
    },
    {
      id: "clipboard",
      title: "Clipboard",
      go: "fleet-view.clipboard",
      none: [{ text: /^Nothing saved yet/, truth: "clips" }],
    },
    {
      id: "bugs",
      title: "Bugs",
      go: "fleet-view.bugs",
      expect: [
        {
          what: "bugs reported, in the header",
          in: "header",
          find: /\b(\d+) reported$/,
          truth: "bugs",
        },
      ],
      none: [{ text: /^No bugs reported yet/, truth: "bugs" }],
    },
    {
      id: "assimilations",
      title: "Assimilations",
      go: "fleet-view.assimilations",
      readings: [
        {
          what: "Assimilations, in the page",
          find: /^(\d+) Assimilations? on (?:every machine|the machines read)$/,
          truth: ["assimilations"],
        },
        {
          what: "Assimilations, in the header",
          in: "header",
          find: /^(\d+) on (?:every machine|the machines read)$/,
          truth: ["assimilations"],
        },
        {
          what: "Assimilations that are scanning",
          find: /^Scanning (\d+)$/,
          truth: ["assimilationsScanning"],
        },
        {
          what: "Species of the Assimilation",
          find: /^sample-docs · This fleet · (\d+) Species$/,
          truth: ["assimilationSpecies"],
        },
      ],
      none: [
        {
          text: /^No Assimilation (?:yet|on the machines read)/,
          truth: "assimilations",
        },
      ],
    },
    {
      id: "machines",
      title: "Machines",
      go: "fleet-view.go:machines",
      expect: [
        {
          what: "machines in the header",
          in: "header",
          find: /^(\d+) machines?$/,
          truth: "machines",
        },
        {
          what: "machines on the page",
          find: /^(\d+) machines? ·/,
          truth: "machines",
        },
      ],
    },
    {
      id: "machine",
      title: "A machine's page",
      go: `fleet-view.go:vm:${o.here}`,
    },
    {
      id: "machine-services",
      title: "A machine's page: Services",
      go: `fleet-view.go:vm:${o.here}@services`,
    },
    {
      id: "machine-access",
      title: "A machine's page: Access",
      go: `fleet-view.go:vm:${o.here}@access`,
    },
    {
      id: "machine-settings",
      title: "A machine's page: Settings",
      go: `fleet-view.go:vm:${o.here}@settings`,
    },
    {
      id: "services",
      title: "Services",
      go: "fleet-view.services:all",
      expect: [
        {
          what: "services on the page",
          find: /^(\d+) services? ·/,
          truth: "services",
        },
      ],
    },
    { id: "spend", title: "Spend", go: "fleet-view.spend" },
    {
      id: "tokens",
      title: "Tokens & Access",
      go: "fleet-view.tokens",
      expect: [
        {
          what: "secrets in the header",
          in: "header",
          find: /^(\d+) secrets?$/,
          truth: "secrets",
        },
      ],
      none: [{ text: /^No secrets yet/, truth: "secrets" }],
    },
    { id: "settings", title: "Settings", go: "fleet-view.bridge-settings" },
    {
      id: "chat",
      title: "Team chat, full width",
      // The chat column is shown beside a project's pages; from there it is made full width, and put back after.
      first: [project("overview")],
      go: "fleet-view.chat-full",
      after: ["fleet-view.chat-full"],
      chat: true,
      full: true,
      none: [{ text: /^No messages yet/, truth: "chatLines", in: "chat" }],
    },
  ];
  return pages.map(inProject).map((p) => {
    const [view, head, app] = IDENT[p.id] ?? [];
    const must = MUST[p.id];
    const lines = LINES[p.id]?.map((row) => row.map(named));
    const fixed = FIXED_ON[p.id];
    const under = UNDER_ON[p.id];
    return {
      ...p,
      ...(under === undefined ? {} : { under: { ...p.under, ...under } }),
      ...(fixed === undefined ? {} : { fixed: [...(p.fixed ?? []), ...fixed] }),
      ...(lines === undefined ? {} : { lines: [...(p.lines ?? []), ...lines] }),
      ...(must === undefined || p.must !== undefined ? {} : { must }),
      ...(view === undefined ? {} : { view }),
      ...(head === undefined ? {} : { head }),
      ...(app === undefined ? {} : { app }),
    };
  });
}

/**
 * Texts of the made-up fleet that must be on a page (dev/window-check.ts writes them: the sample plan's titles, the
 * projects, the machines, the clipboard entries, the services). A page without one of them is red.
 */
const MUST: Record<string, string[]> = {
  tasks: [
    "Show the delivery date on the order page",
    "Deploy to staging on every merge",
    "Write the install notes for Linux",
    "Tasks in sample-shop",
    "Tasks in sample-docs",
  ],
  artifacts: ["sample-docs plan", "sample-shop plan", "sample-site plan"],
  "plan-tree": ["sample-docs plan", "sample-shop plan", "sample-site plan"],
  "plan-map": ["sample-docs plan", "sample-shop plan", "sample-site plan"],
  map: ["sample-docs", "sample-shop", "sample-site"],
  topology: ["sample-docs", "sample-shop", "sample-site", "sample-pc"],
  clipboard: [
    "Review checklist",
    "Review the diff for missing tests, error handling and naming.",
    "Staging rule",
    "Never deploy to staging without a passing check.",
  ],
  machine: ["sample-mac", "sample-docs", "sample-shop"],
  "machine-services": [
    "Hosted on sample-mac",
    "sample-gateway",
    "sample-pc-link",
  ],
  "machine-access": ["sample-docs", "sample-shop", "cmd-p1.ss1.sh1.t3"],
  "machine-settings": ["sample-mac", "sample-pc"],
  spend: ["Spent today", "Spent this week", "Spent this month"],
  settings: ["sample-mac", "sample-pc"],
  chat: ["When will the delivery date show on the order page?"],
  services: ["sample-gateway", "sample-pc-link"],
  decisions: ["sample-shop", "sample-site"],
  projects: ["sample-shop", "sample-docs", "sample-site"],
  machines: ["sample-mac", "sample-pc"],
  // The rows, not the heading: a list of pull requests without its rows is not the page.
  "project-prs": [
    "Pull requests",
    "#12",
    "Show the delivery date on the order page",
  ],
};

/** One item of a plan, as `fleetctl plan list --json` gives it. */
export interface PlanRow {
  id?: string;
  level?: string;
  status?: string;
  priority?: string;
  ref?: number;
  hold?: unknown;
  machine?: string;
}

/**
 * The true values of one project's plan, from fleetctl's own list of it: how many items of each level
 * (`plan:epic`), the Tasks under each item and how many of them are done (`tasks:P1`, `done:P1`), the Tasks in each
 * state (`status:doing`) and each Task's number (`ref:P1.SS1.SH1.T1`). A decision is kept as a Task of its own
 * ("P1.SS1.SH1.T2.D1"); the plan's pages count the Tasks of the work, so those are counted here, and the decisions
 * apart (`plan:decision`).
 */
export function planFacts(rows: PlanRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, n = 1) => {
    out[k] = (out[k] ?? 0) + n;
  };
  const isDecision = (r: PlanRow) =>
    r.hold !== undefined || /\.D\d+$/.test(r.id ?? "");
  const tasks = rows.filter((r) => r.level === "task" && !isDecision(r));
  for (const level of ["epic", "feature", "sprint"])
    out[`plan:${level}`] = rows.filter((r) => r.level === level).length;
  out["plan:epic:doing"] = rows.filter(
    (r) => r.level === "epic" && r.status === "doing",
  ).length;
  out["plan:epic:open"] = rows.filter(
    (r) => r.level === "epic" && r.status !== "done",
  ).length;
  out["plan:item"] = rows.filter((r) => r.level === "item").length;
  out["plan:task"] = tasks.length;
  // Every Planet, Space Station, Ship and Task: the figure on the "Breakdown" tab of the Artifacts pages.
  out["plan:all"] =
    (out["plan:epic"] ?? 0) +
    (out["plan:feature"] ?? 0) +
    (out["plan:sprint"] ?? 0) +
    tasks.length;
  const done = tasks.filter((t) => t.status === "done").length;
  out["plan:open"] = tasks.length - done;
  out["plan:done%"] = tasks.length
    ? Math.round((100 * done) / tasks.length)
    : 0;
  out["plan:decision"] = rows.filter(
    (r) => r.level === "task" && isDecision(r),
  ).length;
  for (const s of ["backlog", "todo", "doing", "review", "blocked", "done"])
    out[`status:${s}`] = tasks.filter((t) => t.status === s).length;
  out["priority:high+"] = tasks.filter(
    (t) =>
      t.status !== "done" && (t.priority === "high" || t.priority === "urgent"),
  ).length;
  // The Tasks and work items given to each machine, held ones left out (planmodel.js machineCounts): "on:sample-pc".
  for (const r of rows)
    if (
      (r.level === "task" || r.level === "item") &&
      r.hold === undefined &&
      r.machine
    )
      add(`on:${r.machine}`);
  for (const r of rows) {
    if (r.id === undefined) continue;
    if (r.level === "task") {
      if (r.ref !== undefined) out[`ref:${r.id}`] = r.ref;
      continue;
    }
    if (r.level === "item") continue;
    out[`tasks:${r.id}`] = 0;
    out[`done:${r.id}`] = 0;
    for (const t of tasks)
      if (t.id?.startsWith(`${r.id}.`)) {
        add(`tasks:${r.id}`);
        if (t.status === "done") add(`done:${r.id}`);
      }
  }
  return out;
}

/** The sample plan's Tasks by title (assets/demo/sample-fleet.json): the rows of the plan's pages name them so. */
const SAMPLE_TASKS: [string, string][] = [
  ["P1.SS1.SH1.T1", "Add a cart summary to the payment page"],
  ["P1.SS1.SH1.T2", "Fix: the payment page fails on an empty email"],
  ["P1.SS1.SH1.T3", "Show the delivery date on the order page"],
  ["P1.SS2.SH1.T1", "Deploy to staging on every merge"],
  ["P1.SS2.SH1.T2", "Write the install notes for Linux"],
  ["P1.SS2.SH1.T3", "Check for outdated packages every night"],
];
/** The Tasks the two sample bugs made, in the plan's Bugs part. */
const BUG_TASKS: [string, string][] = [
  ["P2.SS1.SH1.T1", "Fix bug B1: The cart total ignores the delivery cost"],
  ["P2.SS1.SH1.T2", "Fix bug B2: The order page shows no date on a phone"],
];
const doneOf = (id: string) => `{done:${id}}/{tasks:${id}} done`;
/** A machine's line of totals on the Topology page, each from `fleetctl topology` on the made-up fleet. */
const totalsOf = (machine: string) =>
  ["spacedocks", "ships", "captains", "commanders", "fighters"]
    .map((k) => `{topology:${machine}:${k}} ${k}`)
    .join(" · ");

/** A sum in dollars with the true value's name in it: "$" and then the value. */
const usd = (key: string) => ["$", `{${key}}`].join("");
/** A project's line of done Tasks on the Projects page, from that project's own plan (`…@<project>`). */
const projectDone = (project: string) => [
  project,
  "*",
  "*",
  "*",
  "All Tasks",
  `{status:done@${project}} of {plan:task@${project}} done · {plan:done%@${project}}%`,
];
/** The plan the Artifacts pages open first: that of sample-docs, and its line of totals. */
const DOCS_PLAN = ["Breakdown · {plan:all@sample-docs}"];
const DOCS_TOTALS =
  "{plan:epic@sample-docs} Planet · {plan:feature@sample-docs} Space Station · {plan:sprint@sample-docs} Ship · {plan:task@sample-docs} Tasks";
const DOCS_DONE = "{status:done@sample-docs} of {plan:task@sample-docs}";
/** The one Planet and its one Space Station of that plan, each with its Tasks done. */
const DOCS_ROWS = [
  ["Ad hoc", "{done:P1@sample-docs}/{tasks:P1@sample-docs}"],
  ["Ad hoc", "{done:P1.SS1@sample-docs}/{tasks:P1.SS1@sample-docs}"],
];
/** The three spend tiles and the estimate after them, as the Dashboard, a project, Spend and Machines show them. */
const SINCE = [
  "Spent this month",
  "*",
  "*",
  "*",
  `~${usd("spendAll")}`,
  "estimate · {spendSources} source",
];

/** Where the plan and the rules name the live store's row. */
const LIVE_STORE_WORDS = [
  /\(epic P26\)/,
  /^the live store runs on the Mac in Docker \(.*$/,
];
/** A network rate: a live reading of the computer the check runs on, so it has no true value to hold it against. */
const RATE = String.raw`[\d.]+ [KMG]?B\/s`;

/** Texts of the product that hold a digit, on one page (PageSpec.fixed), by the row's id. */
const FIXED_ON: Record<string, RegExp[]> = {
  machine: [
    new RegExp(`^${RATE}$`),
    new RegExp(`^↓ ${RATE}\\s+·\\s+↑ ${RATE}$`),
  ],
  "machine-services": LIVE_STORE_WORDS,
  // the legend of the load colours
  machines: [/^(< 20%|45%|70%|85%\+)$/],
  // the keys that sort the table
  "project-agents": [/^1-9$/],
  // the note on how text-only chats are counted
  spend: [/characters ÷ 4 for tokens/],
  // the days under a chart of the last 30 days
  dashboard: [/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}$/],
  services: LIVE_STORE_WORDS,
  // how often the figures of a machine are read, and the kind of a key in its file's name
  settings: [/^about every 30 s$/, /^every 15 s over SSH$/, /_ed25519\b/],
};

/**
 * The true value's name for a figure after a word, on one page (PageSpec.under), by the row's id. On the Agents table
 * the Machines count follows "Last active": "now", or an age in minutes.
 */
const UNDER_ON: Record<string, Record<string, string>> = {
  "project-agents": Object.fromEntries(
    ["now", ...Array.from({ length: 59 }, (_, i) => `${i + 1}m`)].map((age) => [
      `view project/agents:${age}`,
      "agentMachines",
    ]),
  ),
};

/** Rows of a page with the true value's name in each place (PageSpec.lines), by the row's id. */
const LINES: Record<string, string[][]> = {
  // The caps the driver wrote into the charter, and how many run by the list of agents.
  limits: [
    ["Claude Code", "{now:claude-code} running of {cap:claude-code}"],
    ["opus", "{now:claude-code.opus} running of {cap:claude-code.opus}"],
    ["sonnet", "{now:claude-code.sonnet} running of {cap:claude-code.sonnet}"],
    ["Codex", "{now:codex} running of {cap:codex}"],
    ["OpenCode", "{now:opencode} running of {cap:opencode}"],
  ],
  "machine-settings": [
    ["{cloudHere} running now of {cloudMostHere}", "Cloud agents"],
    ["{localHere} running now of {localMostHere}", "Local agents"],
    ["{cloudHere} cloud agents", "{localHere} local agents"],
  ],
  dashboard: [
    SINCE,
    [
      "Needs you",
      "{needYou}",
      "Finished, not looked at",
      "{unseen}",
      "Working",
      "{working}",
      "Ready",
      "{status:todo@all}",
      "Done · 7 days",
      "{done7}",
    ],
    [
      "Agents working",
      "{working}",
      "of {agents} running · {idle} waiting for orders · {blocked} asks a question · {agentsDone} finished · {stoodDown} asleep",
    ],
    ["Needs you", "{needYou}", "{decisions} decisions · {blocked} asking"],
    [
      "Tasks done · 7d",
      "{done7}",
      "+{done7} vs previous 7d · {status:done@all} more done, no date recorded",
    ],
    [
      "Open tasks",
      "{plan:open@all}",
      "{status:blocked@all} blocked · {status:review@all} in review · {status:backlog@all} backlog",
    ],
    ["To Do", "{status:todo@all}"],
    ["In Progress", "{status:doing@all}"],
    [
      "Review",
      "{status:review@all}",
      "none",
      "Blocked",
      "{status:blocked@all}",
    ],
    [
      "{plan:open@all} on the board · {plan:open@all} open with backlog · {projects} projects",
    ],
    // The board's cards: the Tasks in progress and the first of those to do. It holds no finished Task.
    ...[...SAMPLE_TASKS.slice(2, 5), ...BUG_TASKS].map(([id, title]) => [
      title,
      `#{ref:${id}}`,
    ]),
  ],
  projects: [
    ["{projectsWaiting}", "waiting on you ({decisions} items)"],
    ["{projectsWorking}", "with a Commander working"],
    ["{projectsBlocked}", "waiting on something else"],
    ["{projectsIdle}", "idle"],
    [
      "sample-docs",
      "*",
      "*",
      "*",
      "All Tasks",
      "*",
      "Ship",
      "Ad hoc",
      "{done:P1.SS1.SH1@sample-docs} of {tasks:P1.SS1.SH1@sample-docs}",
    ],
    [
      "sample-site",
      "*",
      "*",
      "*",
      "All Tasks",
      "*",
      "Ship",
      "Ad hoc",
      "{done:P1.SS1.SH1@sample-site} of {tasks:P1.SS1.SH1@sample-site}",
    ],
    projectDone("sample-shop"),
    projectDone("sample-docs"),
    projectDone("sample-site"),
    ["Checkout sprint 1", "{done:P1.SS1.SH1} of {tasks:P1.SS1.SH1}"],
    ["Waiting on you: {decisionsShop} decisions"],
    ["Waiting on you: {decisionsSite} decision"],
  ],
  "project-overview": [
    SINCE,
    ["Agents", "{agentsShop}", "{workingShop} working"],
    ["Open tasks", "{plan:open}"],
    ["In progress", "{status:doing}"],
    ["Blocked", "{status:blocked}"],
    ["Completed", "{status:done}"],
    ["Needs you", "{needYouShop}", "{decisionsShop} decisions"],
    [
      "Agents",
      "{agentsShop}",
      "{workingShop}",
      "working",
      "{blockedShop}",
      "asks a question",
      "{stoppedShop}",
      "asleep",
    ],
  ],
  "project-agents": [
    ["{agentsShop} running · {workingShop} working · {stoppedShop} asleep"],
    ["Asleep", "{stoppedShop}"],
  ],
  "project-epics": [
    [
      "{plan:epic} Planets · {plan:feature} Space Stations · {plan:sprint} Ships · {plan:task} Tasks · {plan:item} Targets · {status:done} of {plan:task} tasks done",
    ],
    ["Sample Shop: launch the new checkout", "{done:P1}/{tasks:P1}"],
    ["Checkout", "{done:P1.SS1}/{tasks:P1.SS1}"],
    ["Operations", "{done:P1.SS2}/{tasks:P1.SS2}"],
    ["Planet", "Bugs", "{done:P2}/{tasks:P2}"],
    ["Space Station", "Bugs", "{done:P2.SS1}/{tasks:P2.SS1}"],
  ],
  artifacts: [
    DOCS_PLAN,
    [DOCS_TOTALS],
    [`${DOCS_DONE} Tasks done.`],
    ["Tasks and work items by machine: {on:sample-pc@sample-docs} on PC."],
  ],
  "plan-tree": [
    DOCS_PLAN,
    [`${DOCS_TOTALS} · ${DOCS_DONE} tasks done`],
    ...DOCS_ROWS,
  ],
  "plan-map": [
    DOCS_PLAN,
    ["Ad hoc", "Not reached · {done:P1@sample-docs}/{tasks:P1@sample-docs}"],
    ["Ad hoc", "{done:P1.SS1@sample-docs}/{tasks:P1.SS1@sample-docs}"],
    [`${DOCS_DONE} tasks done`],
  ],
  services: [
    ["{services} services · {servicesUp} up · {servicesUnknown} not checked"],
  ],
  agent: [
    ["Machines", "{agentMachines}"],
    ["Machine access", "{agentMachines} of {machines}"],
  ],
  spend: [
    SINCE,
    ["session-log tokens", `~${usd("spendAll")}`],
    [`~${usd("spendAll")} · estimate at API list price, not what was paid`],
    [
      "Spend today",
      "{routerDay} UTC · through StarFleet Command",
      usd("routerToday"),
    ],
    ["{routerRequests} requests · {routerIn} in · {routerOut} out"],
    ["P1.SS2.SH1", usd("router:P1.SS2.SH1")],
    ["P1.SS1.SH1", usd("router:P1.SS1.SH1")],
  ],
  decisions: [["Prompts", "{prompts}"]],
  map: [
    [
      "{working}",
      "working",
      "{idle}",
      "waiting for orders",
      "{blocked}",
      "asks a question",
      "{stoodDown}",
      "asleep",
    ],
    ["Mothball Yard", "{stoodDown}"],
    ["Neutral Zone", "{working}"],
    ["Federation Space", "{notWorking}"],
    ["sample-docs · Mac", "{agentsDocs}"],
    ["sample-site · PC", "{agentsSite}"],
  ],
  mailbox: [
    ["Snoozed", "{mailSnoozed}"],
    ["Done", "{mailDone}"],
    ["Questions", "{mailQuestions}"],
  ],
  machines: [
    SINCE,
    ["{machines} machines · {online} online · {working} agents working"],
    ["All", "{machines}", "Online", "{online}"],
    [
      "Not connected",
      "{offline}",
      "High CPU",
      "{highCpu}",
      "Locked",
      "{locked}",
    ],
    ["Disks ≥ 85%", "{fullDisks}", "Not connected", "{offline}"],
    [
      "sample-mac",
      "*",
      "this machine · you are here",
      "{workingHere} working · sample-mac",
      "Online",
      "{percent}%",
      "{percent}%",
      "{percent}%",
      "*",
      "+{projectsHereMore}",
    ],
    [
      "sample-pc · core: connected",
      "*",
      "{percent}%",
      "{percent}%",
      "{percent}%",
    ],
    ["Showing {machines} of {machines}"],
  ],
  // The made-up fleet's two machines by the names the driver gives them (dev/window-check.ts HERE, AWAY).
  topology: [
    ["Fleet topology", "{working} agents working"],
    // fleetctl topology calls the machine it runs on "local".
    ["This fleet", totalsOf("local")],
    ["sample-pc", totalsOf("sample-pc")],
  ],
  "project-plan": [
    [
      "{plan:epic} Planets · {plan:feature} Space Stations · {plan:sprint} Ships · {plan:task} Tasks",
    ],
    // Between a row's title and its Tasks stands its priority.
    ["P1", "Sample Shop: launch the new checkout", "*", doneOf("P1")],
    ["P1.SS1", "Checkout", "*", doneOf("P1.SS1")],
    ["P1.SS2", "Operations", "*", doneOf("P1.SS2")],
    ["P2", "Bugs", "*", doneOf("P2")],
    ["P2.SS1", "Bugs", "*", doneOf("P2.SS1")],
    ["Backlog", "{status:backlog}"],
    ["To Do", "{status:todo}"],
    ["In Progress", "{status:doing}"],
    ["Review", "{status:review}"],
    ["Blocked", "{status:blocked}"],
    ["Done", "{status:done}"],
    ...SAMPLE_TASKS.map(([id, title]) => [title, `#{ref:${id}}`]),
    ...BUG_TASKS.map(([id, title]) => [title, `#{ref:${id}}`]),
  ],
  "project-tasks": [
    // A decision is not a Task on the board (task P30.SS2.SH3.T1); "High+" counts the open ones.
    ["Blocked", "{status:blocked}", "Waiting"],
    ["High+", "{priority:high+}"],
    ["Backlog", "{status:backlog}"],
    ["To Do", "{status:todo}"],
    ["In Progress", "{status:doing}"],
    ["Review", "{status:review}"],
    ["Blocked", "{status:blocked}"],
    ["Done", "{status:done}"],
    ["{plan:epic:open} Planets open"],
    ...SAMPLE_TASKS.map(([id, title]) => [
      title,
      "↳ #P1 Sample Shop: launch the new checkout",
      `#{ref:${id}}`,
    ]),
    ...BUG_TASKS.map(([id, title]) => [title, "↳ #P2 Bugs", `#{ref:${id}}`]),
  ],
};

/**
 * Which page each row is: the window's own name for it (the page part is "view <name>"), the words its header must
 * show, and its place in the app's own list of pages ("view:<command>", "project:<tab>", "vm:<tab>").
 */
const IDENT: Record<string, [string, string, string?]> = {
  dashboard: ["dashboard", "Dashboard", "view:dashboard"],
  tasks: ["tasks-page", "Tasks", "view:tasks-page"],
  projects: ["projects-page", "Projects", "view:projects-page"],
  "project-overview": ["project/overview", "Overview", "project:overview"],
  "project-plan": ["project/plan", "Plan", "project:plan"],
  "project-board": ["project/board", "Board", "project:board"],
  "project-tasks": ["project/tasks", "Tasks", "project:tasks"],
  "project-epics": ["project/epics", "Epics", "project:epics"],
  "project-agents": ["project/agents", "Agents", "project:agents"],
  agent: ["project/agent", "cmd-p1.ss1.sh1.t3"],
  "project-activity": ["project/activity", "Activity", "project:activity"],
  "project-prs": ["project/prs", "Pull requests", "project:prs"],
  "project-machines": ["project/machines", "Machines", "project:machines"],
  "project-settings": ["project/settings", "Settings"],
  artifacts: ["artifacts", "Artifacts", "view:artifacts"],
  "plan-tree": ["artifacts/tree", "Artifacts", "view:plan-tree"],
  "plan-map": ["artifacts/map", "Artifacts", "view:plan-map"],
  templates: ["templates", "Templates", "view:templates"],
  limits: ["limits", "Limits", "view:limits"],
  map: ["map", "Map", "view:map"],
  topology: ["topology", "Topology", "view:topology"],
  mailbox: ["mailbox", "Mailbox", "view:mailbox"],
  shipslog: ["shipslog", "Ship's Log", "view:shipslog"],
  decisions: ["decisions", "Decisions", "view:decisions"],
  clipboard: ["clipboard", "Clipboard", "view:clipboard"],
  bugs: ["bugs", "Bugs", "view:bugs"],
  assimilations: ["assimilations", "Assimilations", "view:assimilations"],
  machines: ["machines", "All machines"],
  machine: ["vm/overview", "Overview", "vm:overview"],
  "machine-services": ["vm/services", "Services", "vm:services"],
  "machine-access": ["vm/access", "Access", "vm:access"],
  "machine-settings": ["vm/settings", "Settings", "vm:settings"],
  services: ["services", "Services"],
  spend: ["spend", "Spend", "view:spend"],
  tokens: ["secrets", "Tokens & Access", "view:tokens"],
  settings: ["settings", "Settings", "view:bridge-settings"],
  chat: ["chat", "Chat"],
};

/** The app's own list of pages, as the window says it (mods/fleet-view/palette.js, with its words). */
export interface AppPages {
  views?: { cmd: string; title?: string }[];
  project?: [string, string][];
  vm?: [string, string][];
}

/** Entries of the app's list that are no page of FleetView, each with the reason. They are said in the report. */
export const NOT_PAGES: Record<string, string> = {
  "view:failures":
    "opens the list of failures as a dialog over the page that is open, not a page; ticket G2 reads dialogs",
  "view:report-bug":
    "opens the dialog to report a bug, on the page that is open; ticket G2 presses it",
  "view:assim-fixture-on":
    "a switch for sample data on the Assimilations page, not a page",
  "view:assim-fixture-off":
    "a switch for sample data on the Assimilations page, not a page",
  "view:settings":
    "opens the Herdr app's own settings, which are not a page of FleetView",
};

/** The pages the app has and the check has no row for: each is a red row of its own. */
export function uncovered(
  app: AppPages | undefined,
  specs: PageSpec[],
): { key: string; title: string }[] {
  const all = [
    ...(app?.views ?? []).map((v) => ({
      key: `view:${v.cmd}`,
      title: v.title ?? v.cmd,
    })),
    ...(app?.project ?? []).map(([tab, title]) => ({
      key: `project:${tab}`,
      title: `Spacedock: ${title}`,
    })),
    ...(app?.vm ?? []).map(([tab, title]) => ({
      key: `vm:${tab}`,
      title: `A machine's page: ${title}`,
    })),
  ];
  const have = new Set(specs.map((s) => s.app));
  return all.filter((p) => !have.has(p.key) && NOT_PAGES[p.key] === undefined);
}
