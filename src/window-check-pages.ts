// Every FleetView page `fleetctl window check` visits (task P30.SS2.SH1.T1), with the command that opens it and what
// it must show on the throwaway fleet. The rows follow Part 3 of the fix plan (.scratch/fleetview-audit/fix-plan.md).
//
// A count is held against fleetctl's (`truth` names it: agents, working, decisions, bugs, secrets, projects, machines,
// services, clips, chatLines). `needYou` has no fleetctl command: a page's figure is held against the bottom line's.
import { uptime } from "node:os";
import sampleFleet from "../assets/demo/sample-fleet.json" with {
  type: "json",
};
import { EMBEDDED_AGENT_TEMPLATES } from "./agent-templates-embedded.ts";
import { LEVEL_WORDS } from "./level-words.ts";
import { parseToml } from "./toml.ts";
import type { Expect, PageSpec, Truth } from "./window-check.ts";
import { RULES } from "./window-check-buttons.ts";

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
  /** When the check runs: now when left out. */
  now?: Date;
}): PageSpec[] {
  // A day with no run has no heading on the Activity page.
  const ranYesterday = runsOfToday(o.now ?? new Date()).least < RUNS.length;
  const named = (text: string) =>
    o.kind === undefined
      ? text
      : text.replace(/( · | · log on )Mac$/, `$1${o.kind}`);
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
          what: "working agents under Agents working",
          find: /^(\d+) working · \d+ waiting for orders\b/,
          truth: "working",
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
    {
      id: "project-tasks",
      title: "Spacedock: Tasks",
      go: project("tasks"),
      // Choices of the closed list "Agent".
      hidden: [
        "All agents",
        "builder",
        ...new Set(COMMANDERS.map((name) => name.toLowerCase())),
      ],
    },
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
      // An agent's count is a dash until the project's events are read (mods/fleet-view/projectactivity.js).
      waits: "–",
      // The first choice of the closed list "Agent". The others are names the runs show too.
      hidden: ["All agents"],
    },
    {
      id: "project-prs",
      title: "Spacedock: PRs",
      go: project("prs"),
      none: [{ text: /^No open pull requests/, truth: "prs" }],
    },
    {
      id: "project-intake",
      title: "Spacedock: Grilling & Spec",
      go: project("intake"),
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
    {
      id: "artifacts",
      title: "Artifacts",
      go: "fleet-view.artifacts",
      // The page keeps the tab it was left on (Map, after the map's own page), so the Plan tab is asked for once the
      // page is drawn: the command before that is overridden.
      drawn: {
        run: "fleet-view.artifacts-plan",
        shows: "The plan of the spacedock",
      },
    },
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
      readings: [
        {
          what: "agents by state and what waits on you, in the header",
          in: "header",
          find: /^(\d+) working · (\d+) waiting for orders · (\d+) waiting on you$/,
          truth: ["working", "idle", "needYou"],
        },
      ],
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
    const rows =
      p.id === "project-activity" && ranYesterday
        ? [...(LINES[p.id] ?? []), ["Yesterday", "{made:runsYesterday} runs"]]
        : LINES[p.id];
    const lines = rows?.map((row) => row.map(named));
    const fixed = FIXED_ON[p.id];
    // Only beside something held against the page itself: with the chat's alone it would pass for a page that is checked.
    const held =
      p.expect ?? p.readings ?? p.must ?? must ?? p.under ?? UNDER_ON[p.id];
    return {
      ...p,
      ...(held === undefined
        ? {}
        : { under: { ...p.under, ...UNDER_CHAT, ...UNDER_ON[p.id] } }),
      ...(fixed === undefined ? {} : { fixed: [...(p.fixed ?? []), ...fixed] }),
      ...(lines === undefined ? {} : { lines: [...(p.lines ?? []), ...lines] }),
      ...(must === undefined || p.must !== undefined ? {} : { must }),
      ...(ABOVE[p.id] === undefined ? {} : { above: ABOVE[p.id] }),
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
/**
 * Rows that must stand in this order (task P31.SS1.SH1.T27). The driver adds a Space Station to the sample plan, first
 * in the file, whose Tasks are all done while its own status is open: the plan shows it as done, below the open ones.
 */
export const DONE_PARENT = "Earlier groundwork";
const AT_THE_FOOT = new Set(["P1.SS2.SH1.T2", "P1.SS2.SH1.T3"]);
const ABOVE: Record<string, [string, string][]> = {
  "project-plan": [
    ["Checkout", DONE_PARENT],
    ["Operations", DONE_PARENT],
  ],
};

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
  agent?: string;
  after?: string[];
  progress?: number;
  title?: string;
}

// ---- what the made-up fleet holds that no answer of fleetctl says (task P30.SS2.SH1.T11). Each figure is worked out
// from what the driver writes (dev/window-check.ts: the sample plan's records in assets/demo/sample-fleet.json, moved to
// the last hours, and what it adds itself), never from a page.

type Said = { name: string; at: number };
const MIN = 60_000;
const RECORDS = sampleFleet.ledger as {
  ts: string;
  kind: string;
  actor?: string;
  data: { task?: string; name?: string; state?: string };
}[];
const LAST_RECORD = Date.parse(RECORDS.at(-1)?.ts ?? "");
/** The sample's agents that were given a Task, and the one the driver puts to sleep. */
const COMMANDERS = [
  ...RECORDS.filter((r) => r.kind === "ship.dispatch").map(
    (r) => r.data.name ?? "",
  ),
  "cmd-p1.ss2.sh1.t3",
];
const REPORTS = RECORDS.filter((r) => r.kind === "ship.report");
/** The sample's last record is moved to 10 minutes before the driver writes its five lines of chat and mail. */
const SAID_AT = LAST_RECORD + 10 * MIN;
const LINES_SAID: Said[] = [
  ...REPORTS.map((r) => ({ name: r.actor ?? "", at: Date.parse(r.ts) })),
  // "team" is the owner's line to the team.
  ...[
    "team",
    "first-mate",
    "cmd-p1.ss1.sh1.t3",
    // The two more questions and the certificate's, in this order (dev/window-check.ts).
    "cmd-p1.ss2.sh1.t1",
    "cmd-p1.ss2.sh1.t1",
    "cmd-p1.ss2.sh1.t1",
    "cmd-p1.ss2.sh1.t2",
  ].map((name) => ({ name, at: SAID_AT })),
].sort((a, b) => a.at - b.at);
/** A run: what one agent said with no more than half an hour between two lines. Its name is that of its first line. */
const RUNS = (() => {
  const runs: { name: string; first: number; last: number }[] = [];
  const open = new Map<string, (typeof runs)[number]>();
  for (const { name, at } of LINES_SAID) {
    const mine = open.get(name.toLowerCase());
    if (mine && at - mine.last <= 30 * MIN) mine.last = at;
    else {
      const run = { name, first: at, last: at };
      runs.push(run);
      open.set(name.toLowerCase(), run);
    }
  }
  return runs;
})();
const runOf = (name: string) => RUNS.find((r) => r.name === name);
/** The Tasks the driver adds: two to sample-docs and its Assimilation's Scan, two to sample-site, one for each bug. */
const ADDED = 2 + 1 + 2 + 2;
/** The agents it starts, and those of them on the second machine; one more is put to sleep on the first. */
const STARTED = 5;
const AWAY_AGENTS = 1;
/** How many cards a column of the Dashboard's board shows. */
const BOARD_CARDS = 4;

/** A count of tokens as the pages write it: "1.1M", "750K". */
const short = (n: number) =>
  n >= 1e6
    ? `${Number((n / 1e6).toFixed(1))}M`
    : n >= 1e3
      ? `${Math.round(n / 1e3)}K`
      : String(n);
/** The top of a chart's axis: the next round figure at or over the highest column. */
const axisTop = (highest: number) => {
  const e = 10 ** Math.floor(Math.log10(highest));
  return (
    ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8].find((f) => highest <= f * e) ?? 10) * e
  );
};

/** The ledger as the driver writes it: the sample's records, two for the agent it puts to sleep, and its lines of chat and mail. */
const EVENTS_LEAST = RECORDS.length + 2 + (LINES_SAID.length - REPORTS.length);
const EVENTS_MOST = EVENTS_LEAST + RULES.length;

/** The longest the check may take from writing its ledger to working out these figures. */
const WRITTEN_WITHIN = 5 * MIN;

/**
 * How many runs are of the day of `now`; the rest are yesterday's. A run's day is that of its last line, and the driver
 * moves the sample so that its last lines are written as it starts (dev/window-check.ts).
 */
function runsOfToday(now: Date): { least: number; most: number } {
  const since = now.getTime() - new Date(now).setHours(0, 0, 0, 0);
  const today = (slack: number) =>
    RUNS.filter((r) => SAID_AT - r.last + slack <= since).length;
  return { least: today(WRITTEN_WITHIN), most: today(0) };
}
/** One number, or the range it lies in. */
const between = (least: number, most: number) =>
  least === most ? least : `range:${least}..${most}`;

/** Those figures by name ("made:…"). planFacts gives them with a plan's own, so they stand among the true values. */
export function madeFacts(now = new Date(), up = uptime()): Truth {
  // Each Claude agent's tokens are written in seven equal days, the last of them today.
  const tokens = (sampleFleet.agents as { class: string; tokens: number }[])
    .filter((a) => a.class === "claude-code")
    .reduce((n, a) => n + a.tokens, 0);
  const highest = axisTop(tokens / 7);
  const today = runsOfToday(now);
  const template = parseToml(
    EMBEDDED_AGENT_TEMPLATES.find(([slug]) => slug === "admiral")?.[1] ?? "",
  ) as { skills?: string[]; tools?: { allow?: string[]; mcp?: string[] } };
  const ended = runOf("cmd-P1.SS1.SH1.T2");
  const long = ended ? (ended.last - ended.first) / 1000 : 0;
  const asks = runOf("cmd-P1.SS2.SH1.T1");
  const waited = asks ? Math.floor((asks.last - asks.first) / MIN) : 0;
  const out: Truth = {
    "made:runs": RUNS.length,
    // The records go back some hours: in the first hours of a day some of the runs are yesterday's.
    "made:runsToday": between(today.least, today.most),
    "made:runsYesterday": between(
      RUNS.length - today.most,
      RUNS.length - today.least,
    ),
    "made:steps": LINES_SAID.length,
    // The records of the last 30 days grow while the check presses buttons: never fewer than were written, and never more
    // than one for each button of the check's list on top.
    "made:events": `range:${EVENTS_LEAST}..${EVENTS_MOST}`,
    // The highest day has at least half of them, for they may lie on two days.
    "made:eventsTop": `range:${axisTop(EVENTS_LEAST / 2)}..${axisTop(EVENTS_MOST)}`,
    "made:eventsHalf": `range:${Math.floor(axisTop(EVENTS_LEAST / 2) / 2)}..${axisTop(EVENTS_MOST) / 2}`,
    // Every agent of the project runs on the first machine.
    "made:shopAgentsAway": 0,
    // An agent's own page shows its runs under either way of writing its name.
    "made:runsOfT3": RUNS.filter(
      (r) => r.name.toLowerCase() === "cmd-p1.ss1.sh1.t3",
    ).length,
    // The run of a finished Task is the sample's own; that of the one who asks ends when the driver wrote its line, so
    // it is longer by what the driver needed until then.
    "made:endedMin": Math.floor(long / 60),
    "made:endedSec": long % 60,
    "made:asksMin": `range:${waited}..${waited + 5}`,
    "made:second": "range:0..59",
    "made:tokensToday": short(tokens / 7),
    "made:tokensMonth": short(tokens),
    "made:tokensUp": 0,
    "made:tokensTop": short(highest),
    "made:tokensHalf": short(highest / 2),
    // Of the sample plan no Task has a day; the ones the driver adds were made today.
    "made:doneDated": 0,
    "made:donePerDay": "0.0",
    "made:createdTop": axisTop(ADDED),
    "made:createdHalf": axisTop(ADDED) / 2,
    "made:boardMore":
      sampleFleet.plan.items.filter(
        (i) => i.level === "task" && i.status === "todo",
      ).length +
      ADDED -
      BOARD_CARDS,
    // The driver's failure log: one entry of $1.50.
    "made:wasted": "1.50",
    "made:failures": 1,
    "made:notLanded": 0,
    // Its machines (MACHINE in dev/window-check-preload.ts): 40 of 100 GB of memory and 500 of 1,000 GB of disk in use.
    "made:memory": 40,
    "made:memoryUsed": 40,
    "made:memoryAll": 100,
    "made:disk": 50,
    "made:diskFree": 500,
    // How long this computer runs is its own: held to what the system says, give or take two hours.
    "made:upDays": `range:${Math.max(0, Math.floor((up - 7200) / 86400))}..${Math.floor((up + 7200) / 86400)}`,
    "made:upHours": "range:0..23",
    "made:ships": STARTED + 1,
    "made:agentsHere": STARTED - AWAY_AGENTS + 1,
    "made:workingAway": AWAY_AGENTS,
    "made:zoom": 100,
    "made:heldByOthers": 0,
    "made:noLines": 0,
    // No Fighter works on a Target.
    "made:locked": 0,
    "made:skills": template.skills?.length ?? 0,
    "made:tools": template.tools?.allow?.length ?? 0,
    "made:mcp": template.tools?.mcp?.length ?? 0,
  };
  for (const name of new Set([...COMMANDERS, ...LINES_SAID.map((l) => l.name)]))
    out[`made:runs:${name}`] = RUNS.filter((r) => r.name === name).length;
  // A Ship's speed: its Tasks reported done in the last 7 days, a day. The driver moves every record to the last hours.
  for (const ship of ["P1.SS1.SH1", "P1.SS2.SH1", "P2.SS1.SH1", "P2.SS2.SH1"])
    out[`made:perDay:${ship}`] =
      Math.round(
        (new Set(
          REPORTS.filter(
            (r) =>
              r.data.state === "done" &&
              r.actor?.toUpperCase().startsWith(`CMD-${ship}.T`),
          ).map((r) => r.actor?.toUpperCase()),
        ).size /
          7) *
          100,
      ) / 100;
  // A Task's comments are its agent's reports and its dispatches.
  for (const name of COMMANDERS) {
    const id = name.replace(/^cmd-/, "").toUpperCase();
    out[`made:comments:${id}`] =
      REPORTS.filter((r) => r.actor === `cmd-${id}`).length +
      COMMANDERS.filter((c) => c === name).length;
  }
  // The owner's one comment on the first bug's card.
  out["made:comments:P2.SS1.SH1.T1"] = 1;
  return out;
}

/**
 * The true values of one project's plan, from fleetctl's own list of it: how many items of each level
 * (`plan:epic`), the Tasks under each item and how many of them are done (`tasks:P1`, `done:P1`), the Tasks in each
 * state (`status:doing`) and each Task's number (`ref:P1.SS1.SH1.T1`). A decision is kept as a Task of its own
 * ("P1.SS1.SH1.T2.D1"); the plan's pages count the Tasks of the work, so those are counted here, and the decisions
 * apart (`plan:decision`).
 */
export function planFacts(rows: PlanRow[]): Truth {
  const out: Truth = {};
  const add = (k: string, n = 1) => {
    out[k] = Number(out[k] ?? 0) + n;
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
    rows.filter((r) => ["epic", "feature", "sprint"].includes(r.level ?? ""))
      .length + tasks.length;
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
  const status = new Map(rows.map((r) => [r.id, r.status]));
  const waits = (t: PlanRow) =>
    (t.after ?? []).some((id) => status.has(id) && status.get(id) !== "done");
  out["plan:waiting"] = tasks.filter(
    (t) => t.status !== "done" && waits(t),
  ).length;
  // Ready: to do, and neither an open question about it nor an unfinished Task before it holds it.
  out["status:ready"] = tasks.filter(
    (t) =>
      t.status === "todo" &&
      !waits(t) &&
      !rows.some(
        (r) =>
          r.status !== "done" && isDecision(r) && r.id?.startsWith(`${t.id}.D`),
      ),
  ).length;
  out["plan:item:done"] = rows.filter(
    (r) => r.level === "item" && r.status === "done",
  ).length;
  // The open Tasks each agent has by the plan, and those any agent has. The sample's own agents are named by no Task.
  out["by:anyone"] = 0;
  for (const name of COMMANDERS) out[`by:${name}`] = 0;
  for (const t of tasks) {
    out[`progress:${t.id}`] = t.progress ?? 0;
    if (!t.agent || t.status === "done") continue;
    add("by:anyone");
    add(`by:${t.agent}`);
  }
  if (rows.some((r) => r.title === SAMPLE_TASKS[0]?.[1]))
    Object.assign(out, madeFacts());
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
  // Ready on the Board: every Task under it is done.
  for (const level of ["epic", "feature", "sprint"])
    out[`ready:${level}`] = rows.filter(
      (r) =>
        r.level === level &&
        Number(out[`tasks:${r.id}`]) > 0 &&
        out[`tasks:${r.id}`] === out[`done:${r.id}`],
    ).length;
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
/** The two sample bugs, each with a Space Station of its own in the plan's Bugs part, and the Intake Task it starts with. */
const BUGS: [string, string, string][] = [
  ["B1", "P2.SS1", "The cart total ignores the delivery cost"],
  ["B2", "P2.SS2", "The order page shows no date on a phone"],
];
const BUG_STATIONS = BUGS.map(([bug, id, title]): [string, string] => [
  id,
  `Fix bug ${bug}: ${title}`,
]);
const BUG_TASKS = BUG_STATIONS.map(([id, title]): [string, string] => [
  `${id}.SH1.T1`,
  `Grill, spec and tickets: ${title}`,
]);
/** The run of a Task's agent on the Activity pages: how long it went on. */
const ASKS_RUN = [
  "#P1.SS2.SH1.T1 Deploy to staging on every merge",
  "{made:asksMin}m {made:second}s",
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
/** The plan's word for its Tasks, more than one of them: a plan that still stores "Task" reads with today's word. */
const MISSIONS = `${LEVEL_WORDS.task}s`;
const DOCS_TOTALS = `{plan:epic@sample-docs} Planets · {plan:feature@sample-docs} Space Stations · {plan:sprint@sample-docs} Ships · {plan:task@sample-docs} ${MISSIONS}`;
const DOCS_DONE = "{status:done@sample-docs} of {plan:task@sample-docs}";
const docsDone = (id: string) =>
  `{done:${id}@sample-docs}/{tasks:${id}@sample-docs}`;
/** The two Planets of that plan and their Space Stations: a Task added on its own has a Space Station of its own. */
const DOCS_PLANETS: [string, string][] = [
  ["P1", "Ad hoc"],
  ["P2", "Assimilation: How the old shop takes payments"],
];
const DOCS_STATIONS: [string, string][] = [
  ["P1.SS1", "Write the getting-started page"],
  ["P1.SS2", "Check every link in the manual"],
  ["P2.SS1", "Assimilation"],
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
  // a decision's short key: its Task's number and its own
  decisions: [/^T\d+·D\d+$/],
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
  decisions: {
    "view decisions:Waiting on me": "decisions",
    "view decisions:Held by other levels": "made:heldByOthers",
  },
  bugs: { "view bugs:sample-shop": "bugs" },
  "project-activity": Object.fromEntries(
    RUNS.map((r) => [`view project/activity:${r.name}`, `made:runs:${r.name}`]),
  ),
  "machine-access": { "view vm/access:Agents with access": "made:agentsHere" },
  machine: { "view vm/overview:Agents with access": "made:agentsHere" },
  // Every line of the log is of sample-shop, on the first machine.
  shipslog: {
    "view shipslog:Fleet Admiral": "logLines",
    "view shipslog:This fleet": "logLines",
    "view shipslog:sample-shop · This fleet": "logLines",
    "view shipslog:sample-docs · This fleet": "made:noLines",
    "view shipslog:sample-site · sample-pc": "made:noLines",
  },
  "project-agents": Object.fromEntries(
    ["now", ...Array.from({ length: 59 }, (_, i) => `${i + 1}m`)].map((age) => [
      `view project/agents:${age}`,
      "agentMachines",
    ]),
  ),
};

/**
 * The strip beside the chat writes an agent's Task short, in pieces ("P1", "1.1", "T3"): the middle one is the Space
 * Station and the Ship, from P1.SS1.SH1 to P1.SS2.SH1 in the sample plan.
 */
const UNDER_CHAT: Record<string, string> = { "chat:P1": "range:1.1..2.1" };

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
      "{status:ready@all}",
      "Done · 7 days",
      "{done7}",
    ],
    ["Show all {status:ready@all}"],
    ["Blocked", "{status:blocked@all}", "nothing blocked"],
    ["{online}/{machines} online"],
    [
      "Dollars wasted",
      "{made:wasted}",
      "{made:failures} failure · newest 2026-12-24 {made:wasted} · log on Mac",
    ],
    ["Not landed", "{made:notLanded}", "all accepted work has landed"],
    ["Tokens today", "{made:tokensToday}", "+{made:tokensUp}% vs yesterday"],
    // The charts: their totals, and the top and the middle of their axes.
    ["Tokens per day", "{made:tokensMonth} · 30 days"],
    ["Gemini", "{made:tokensTop}", "{made:tokensHalf}", "0"],
    [
      "Tasks throughput",
      "{made:doneDated} done · {made:donePerDay}/day",
      "Done",
      "Created",
      "{made:createdTop}",
      "{made:createdHalf}",
      "0",
    ],
    ["+{made:boardMore} more"],
    [
      "Activity",
      "{made:events} events · 30 days",
      "{made:eventsTop}",
      "{made:eventsHalf}",
      "0",
    ],
    [
      "Agents working",
      "{working}",
      "{working} working · {idle} waiting for orders · {blocked} asks a question · {agentsDone} finished · {stoodDown} asleep",
    ],
    ["Needs you", "{needYou}", "{decisions} decisions · {asking} asking"],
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
    // The board's cards of the Tasks in progress. It holds no finished Task, and the bugs' are under "+4 more".
    ...SAMPLE_TASKS.slice(2, 5).map(([id, title]) => [title, `#{ref:${id}}`]),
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
      "Intake",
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
      "Intake",
      "{done:P1.SS1.SH1@sample-site} of {tasks:P1.SS1.SH1@sample-site}",
    ],
    projectDone("sample-shop"),
    projectDone("sample-docs"),
    projectDone("sample-site"),
    ["Checkout sprint 1", "{done:P1.SS1.SH1} of {tasks:P1.SS1.SH1}"],
    // Each with its card's Ship before it: both say "decisions", and a row is compared wherever it is found.
    [
      "Checkout sprint 1",
      "{done:P1.SS1.SH1} of {tasks:P1.SS1.SH1}",
      "Waiting on you: {decisionsShop} decisions",
    ],
    [
      "Intake",
      "{done:P1.SS1.SH1@sample-site} of {tasks:P1.SS1.SH1@sample-site}",
      "Waiting on you: {decisionsSite} decisions",
    ],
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
    ["Activity", "{made:runsToday} runs today"],
    // "Today" says what the tile says, and the agent that asks apart from it.
    ["{blockedShop} asks a question", "{needYouShop} needs you"],
    // The question about a refused step is one line more than "Today" lists (task P31.SS1.SH1.T27).
    ["+1 more"],
    ASKS_RUN,
  ],
  "project-machines": [
    ["sample-mac", ...Array(8).fill("*"), "{agentsShop} agents"],
    ["sample-pc", ...Array(8).fill("*"), "{made:shopAgentsAway} agents"],
  ],
  "project-activity": [
    ["Activity", "{made:runs} runs · {made:steps} steps"],
    ["All agents", "{made:runs}"],
    ["Today", "{made:runsToday} runs"],
    // The project's own agents in the choices of "Agent"; the other names a run has are in UNDER_ON.
    ...COMMANDERS.map((name) => [`${name} · Mac`, `{made:runs:${name}}`]),
    ASKS_RUN,
    [
      "#P1.SS1.SH1.T2 Fix: the payment page fails on an empty email",
      "{made:endedMin}m {made:endedSec}s",
    ],
  ],
  // The figures stand before their labels here. A Ship's Tasks are the plan's, its decisions left out.
  "project-board": [
    ["Board", "{ready:epic}/{plan:epic} Planets ready"],
    ["{ready:feature}/{plan:feature}", "Space Stations ready"],
    ["{plan:item:done}/{plan:item}", "Targets done"],
    ["{made:locked}", "Targets locked"],
    ["{ready:sprint}/{plan:sprint}", "Ships ready"],
    [
      "P1.SS0.SH1",
      "Groundwork sprint",
      `0/day · {done:P1.SS0.SH1}/{tasks:P1.SS0.SH1} ${MISSIONS}`,
    ],
    ["P2", "Bugs"],
    ...BUG_STATIONS,
    ...[
      ["P1.SS1.SH1", "Checkout sprint 1"],
      ["P1.SS2.SH1", "Release pipeline"],
      ...BUG_STATIONS.map(([id]) => [`${id}.SH1`, "Intake"]),
    ].map(([id, title]) => [
      id as string,
      title as string,
      `{made:perDay:${id}}/day · {done:${id}}/{tasks:${id}} ${MISSIONS}`,
    ]),
  ],
  bugs: BUGS.map(([bug, , title]) => [bug, title]),
  templates: [
    [
      "Sent each turn: {made:skills} skills, {made:tools} tools, {made:mcp} MCP servers",
    ],
  ],
  machine: [
    ["Memory", "{made:memory}%", "{made:memoryUsed} GB / {made:memoryAll} GB"],
    ["Disk", "{made:disk}%", "{made:diskFree} GB free"],
    ["Uptime", "{made:upDays}d {made:upHours}h"],
  ],
  "project-agents": [
    [
      "{workingShop} working · 0 waiting for orders · {blocked} asks a question · 0 finished · {stoppedShop} asleep",
    ],
    ["Asleep", "{stoppedShop}"],
  ],
  "project-epics": [
    [
      `{plan:epic} Planets · {plan:feature} Space Stations · {plan:sprint} Ships · {plan:task} ${MISSIONS} · {plan:item} Targets · {status:done} of {plan:task} tasks done`,
    ],
    ["Sample Shop: launch the new checkout", "{done:P1}/{tasks:P1}"],
    ["Checkout", "{done:P1.SS1}/{tasks:P1.SS1}"],
    ["Operations", "{done:P1.SS2}/{tasks:P1.SS2}"],
    [DONE_PARENT, "{done:P1.SS0}/{tasks:P1.SS0}"],
    ["Planet", "Bugs", "{done:P2}/{tasks:P2}"],
    ...BUG_STATIONS.map(([id, title]) => [
      "Space Station",
      title,
      `{done:${id}}/{tasks:${id}}`,
    ]),
  ],
  artifacts: [
    DOCS_PLAN,
    [DOCS_TOTALS],
    [`${DOCS_DONE} ${MISSIONS} done.`],
    ["Tasks and work items by machine: {on:sample-pc@sample-docs} on PC."],
  ],
  "plan-tree": [
    DOCS_PLAN,
    [`${DOCS_TOTALS} · ${DOCS_DONE} tasks done`],
    // It opens with its top level only: a Space Station is read and listed when its Planet is opened (task P31.SS1.SH1.T37).
    ...DOCS_PLANETS.map(([id, title]) => ["Planet", title, docsDone(id)]),
  ],
  "plan-map": [
    DOCS_PLAN,
    ...DOCS_PLANETS.map(([id, title]) => [
      title,
      `Not reached · ${docsDone(id)}`,
    ]),
    ...DOCS_STATIONS.map(([id, title]) => [title, docsDone(id)]),
    [`${DOCS_DONE} tasks done`],
  ],
  services: [
    ["{services} services · {servicesUp} up · {servicesUnknown} not checked"],
  ],
  agent: [
    ["Machines", "{agentMachines}"],
    ["Machine access", "{agentMachines} of {machines}"],
    ["Recent activity", "{made:runsOfT3} runs"],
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
      "{needYou}",
      "waiting on you",
      "{stoodDown}",
      "asleep",
      "{made:zoom}%",
    ],
    // The one that sleeps is drawn, and counted with those that run.
    ["All", "{made:ships}"],
    ["sample-shop · Mac", "{agentsShopAll}"],
    ["Spacedock", "+{ended} not counted"],
    // No number until the past ships are read, which the button asks for.
    ["Past ships"],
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
      "{made:workingAway} working · sample-pc · core: connected",
      "Online",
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
      `{plan:epic} Planets · {plan:feature} Space Stations · {plan:sprint} Ships · {plan:task} ${MISSIONS}`,
    ],
    // Between a row's title and its Tasks stands its priority.
    ["P1", "Sample Shop: launch the new checkout", "*", doneOf("P1")],
    ["P1.SS1", "Checkout", "*", doneOf("P1.SS1")],
    ["P1.SS2", "Operations", "*", doneOf("P1.SS2")],
    ["P2", "Bugs", "*", doneOf("P2")],
    ...BUG_STATIONS.map(([id, title]) => [id, title, "*", doneOf(id)]),
    [
      "6 columns, scroll sideways for all: Backlog {status:backlog} · To Do {status:todo} · In Progress {status:doing} · Review {status:review} · Blocked {status:blocked} · Done {status:done}",
    ],
    // Between a card's number and its comments stand its priority and, on an open Task's, "Delegate".
    // The third card of a column stands at the foot of the window since the tree has the row of the finished Space
    // Station: it is built in one run and not in another, so its row may be missing ("?").
    ...SAMPLE_TASKS.map(([id, title], i) => [
      ...(AT_THE_FOOT.has(id) ? ["?"] : []),
      title,
      `#{ref:${id}}`,
      "*",
      ...(i < 2 ? [] : ["Delegate"]),
      `Comments ({made:comments:${id}})`,
    ]),
    // The finished Space Station's own Task, third in "Done" (dev/window-check.ts).
    ["?", "Set up the shop's repository", "#{ref:P1.SS0.SH1.T1}"],
    ["P1.SS0", DONE_PARENT, "*", doneOf("P1.SS0")],
    ["Backlog", "{status:backlog}"],
    ["To Do", "{status:todo}"],
    ["In Progress", "{status:doing}"],
    ["Review", "{status:review}"],
    ["Blocked", "{status:blocked}"],
    ["Done", "{status:done}"],
    // The first bug's card holds the owner's one comment (the unsent one, dev/window-check.ts).
    ...BUG_TASKS.map(([id, title], i) => [
      title,
      `#{ref:${id}}`,
      ...(i === 0 ? ["*", "Delegate", `Comments ({made:comments:${id}})`] : []),
    ]),
  ],
  "project-tasks": [
    // A decision is not a Task on the board (task P30.SS2.SH3.T1); "High+" counts the open ones.
    ["Blocked", "{status:blocked}", "Waiting", "{plan:waiting}"],
    ["High+", "{priority:high+}"],
    // The choices of "Agent": how many open Tasks the plan gives each. "builder" has the two bugs'.
    ["All agents", "{by:anyone}"],
    ...["builder", ...COMMANDERS].map((name) => [name, `{by:${name}}`]),
    ["Backlog", "{status:backlog}"],
    ["To Do", "{status:todo}"],
    ["In Progress", "{status:doing}"],
    ["Review", "{status:review}"],
    ["Blocked", "{status:blocked}"],
    ["Done", "{status:done}"],
    ["{plan:epic:open} Planets open"],
    [
      "Set up the shop's repository",
      "↳ #P1 Sample Shop: launch the new checkout",
      "#{ref:P1.SS0.SH1.T1}",
    ],
    // A card of a Task in progress ends with how far it is.
    ...SAMPLE_TASKS.map(([id, title], i) => [
      title,
      "↳ #P1 Sample Shop: launch the new checkout",
      `#{ref:${id}}`,
      ...(i >= 2 && i < 5 ? [`{progress:${id}}%`] : []),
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
  "project-intake": ["project/intake", "Grilling & Spec", "project:intake"],
  "project-machines": ["project/machines", "Machines", "project:machines"],
  "project-settings": ["project/settings", "Settings"],
  // The window names the page with its tab once a tab was asked for (PageSpec.drawn below).
  artifacts: ["artifacts/plan", "Artifacts", "view:artifacts"],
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

/** The pages by the words of their header; an agent's page shows the agent's name there. */
export const pageNames: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(IDENT).map(([id, [, head]]) => [id, head]),
  ),
  agent: "An agent's page",
};

/**
 * What draws each page (task P32.SS1.SH2.T5): its file in mods/fleet-view, or its method of workspace.js, in the order
 * the pages are visited. src/window-check-pick.ts reads from there which files a page loads.
 */
export const DRAWN_BY: Record<string, string> = {
  dashboard: "dashboard.js",
  tasks: "tasksview.js",
  projects: "projectsview.js",
  "project-overview": "workspace.js#overviewTab",
  "project-plan": "planview.js",
  "project-board": "boardview.js",
  "project-tasks": "workspace.js#tasksTab",
  "project-agents": "agentsview.js",
  "project-epics": "workspace.js#epicsPage",
  agent: "workspace.js#agentPage",
  "project-activity": "projectactivity.js",
  "project-prs": "prs.js",
  "project-intake": "projectintake.js",
  "project-machines": "workspace.js#machinesCard",
  "project-settings": "workspace.js#settingsTab",
  artifacts: "artifacts.js",
  "plan-tree": "artifacts.js",
  "plan-map": "artifacts.js",
  templates: "templatesview.js",
  limits: "limitsview.js",
  map: "mapview.js",
  topology: "topologyview.js",
  mailbox: "mailbox.js",
  shipslog: "shipslog.js",
  decisions: "decisions.js",
  clipboard: "clipboard.js",
  bugs: "bugsview.js",
  assimilations: "assimilationsview.js",
  machines: "vmview.js",
  machine: "vmview.js",
  "machine-services": "vmview.js",
  "machine-access": "vmview.js",
  "machine-settings": "vmview.js",
  services: "servicesview.js",
  spend: "spendview.js",
  tokens: "secrets.js",
  settings: "secrets.js",
  chat: "chat.js",
};

/** The files the made-up fleet is written from: its plan, and the driver that adds to it. */
export const MADE_UP_FILES = [
  "assets/demo/sample-fleet.json",
  "dev/window-check.ts",
];
/**
 * The pages that count or list the made-up fleet's plan. No import says it: these are the pages that were red in the
 * whole run of 31 Dec 2026 (commit 3bdbcec3) after a finished Space Station was added to that plan.
 */
export const MADE_UP_PAGES = [
  "projects",
  "project-overview",
  "project-board",
  "project-tasks",
  "project-epics",
  "map",
];

/** The app's own list of pages, as the window says it (mods/fleet-view/palette.js, with its words). */
export interface AppPages {
  views?: { cmd: string; title?: string }[];
  project?: [string, string][];
  vm?: [string, string][];
}

/** Entries of the app's list that are no page of FleetView, each with the reason. They are said in the report. */
export const NOT_PAGES: Record<string, string> = {
  "vm:editor":
    "starts an editor program in a pane, which then stays over the pages opened after it",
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
