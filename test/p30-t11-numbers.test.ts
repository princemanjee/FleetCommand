// Task P30.SS2.SH1.T11: the numbers of FleetView's pages have an expected value from the made-up fleet. Each page here
// is written as the window draws it, with the made-up fleet's numbers: nothing is wrong and nothing is left without an
// expected value. Then one number at a time is made wrong, and the check must say so.
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { uptime } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sample from "../assets/demo/sample-fleet.json" with { type: "json" };
import { runAgentCommand } from "../src/agent-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { LEVEL_WORDS } from "../src/level-words.ts";
import { allText } from "../src/screen-check-host.ts";
import type { PageSpec, Truth } from "../src/window-check.ts";
import { judgePage } from "../src/window-check.ts";
import {
  madeFacts,
  type PlanRow,
  pagesFor,
  planFacts,
} from "../src/window-check-pages.ts";
import {
  resetSharedStore,
  setMachinesList,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

/** The word the pages say for the plan's Tasks, more than one of them. */
const MISSIONS = `${LEVEL_WORDS.task}s`;
const pages = pagesFor({ shop: "sample-shop", here: "sample-mac" });
const spec = (id: string) => pages.find((p) => p.id === id) as PageSpec;

// ---- the three plans of the made-up fleet, as dev/window-check.ts makes them
const added = (station: string, title: string, agent?: string): PlanRow[] => [
  { id: station, level: "feature", status: "backlog", title },
  { id: `${station}.SH1`, level: "sprint", status: "backlog", title: "Intake" },
  {
    id: `${station}.SH1.T1`,
    level: "task",
    status: "todo",
    priority: "normal",
    title,
    ...(agent ? { agent } : {}),
  },
];
const planet = (id: string, title: string): PlanRow => ({
  id,
  level: "epic",
  status: "backlog",
  title,
});
const question = (task: string): PlanRow => ({
  id: `${task}.D1`,
  level: "task",
  status: "blocked",
  title: "A question",
  hold: { state: "open" },
});
const numbered = (rows: PlanRow[]) => {
  let ref = 0;
  return rows.map((r) => (r.level === "task" ? { ...r, ref: ++ref } : r));
};
const SHOP = numbered([
  ...(sample.plan.items as (PlanRow & { hold?: object })[]).map((i) => {
    const { agent: _agent, machine: _machine, ...rest } = i;
    return i.hold ? { ...rest, status: "blocked" } : rest;
  }),
  question("P1.SS2.SH1.T1"),
  planet("P2", "Bugs"),
  ...added("P2.SS1", "Fix bug B1", "builder"),
  ...added("P2.SS2", "Fix bug B2", "builder"),
]);
const DOCS = numbered([
  planet("P1", "Ad hoc"),
  ...added("P1.SS1", "Write the getting-started page", "builder"),
  ...added("P1.SS2", "Check every link in the manual", "builder"),
  planet("P2", "Assimilation"),
  ...added("P2.SS1", "Scan"),
]);
const SITE = numbered([
  planet("P1", "Ad hoc"),
  ...added("P1.SS1", "Move the home page", "builder"),
  ...added("P1.SS2", "Add the contact form", "builder"),
  question("P1.SS1.SH1.T1"),
]);

/** The true values as the driver puts them together: the open project's, each project's, and the fleet's. */
const truth: Truth = {
  // What fleetctl says of the made-up agents, decisions and machines.
  working: 3,
  idle: 1,
  blocked: 1,
  stoodDown: 1,
  notWorking: 2,
  needYou: 4,
  decisions: 3,
  bugs: 2,
  ended: 2,
  agentsShop: 3,
  blockedShop: 1,
  needYouShop: 3,
  agentsShopAll: 4,
  agentsDocs: 1,
  agentsSite: 1,
  machines: 2,
  online: 2,
  logLines: 14,
  percent: "range:0..100",
  ...planFacts(SHOP),
};
for (const [name, rows] of [
  ["sample-shop", SHOP],
  ["sample-docs", DOCS],
  ["sample-site", SITE],
] as const)
  for (const [k, v] of Object.entries(planFacts(rows))) {
    truth[`${k}@${name}`] = v;
    if (/^(plan|status|priority):/.test(k))
      truth[`${k}@all`] = Number(truth[`${k}@all`] ?? 0) + Number(v);
  }

const KNOWN = {
  texts: [
    ...sample.plan.items.flatMap((i) => [i.id, i.title]),
    ...["1", "2", "3"].flatMap((n) => [
      `T${n}`,
      `cmd-p1.ss1.sh1.t${n}`,
      `cmd-P1.SS1.SH1.T${n}`,
      `cmd-p1.ss2.sh1.t${n}`,
      `cmd-P1.SS2.SH1.T${n}`,
    ]),
  ],
};
/** What the check says of a page's numbers: the wrong ones, and those with no expected value. */
function said(id: string, words: string[], part = `view ${spec(id).view}`) {
  const found = judgePage(
    spec(id),
    [
      {
        second: 10,
        picture: "",
        cut: [],
        parts: [{ part, words, drawing: false }],
      },
    ],
    truth,
    KNOWN,
  ).filter((f) => f.part === part);
  return {
    wrong: found
      .filter((f) => f.rule === "count" && /made-up fleet|between/.test(f.text))
      .map((f) => f.text),
    // A row that these words leave out is another test's.
    open: found
      .filter((f) => f.rule === "number" && !f.text.includes("the row "))
      .map((f) => f.detail ?? f.text),
  };
}

const T1 = "Add a cart summary to the payment page";
const T3 = "Show the delivery date on the order page";
const B1 = "Fix bug B1: The cart total ignores the delivery cost";
const B2 = "Fix bug B2: The order page shows no date on a phone";
const intake = (title: string) => `Grill, spec and tickets: ${title}`;
const uptimeNow = `${Math.floor(uptime() / 86400)}d 5h`;

/** Page, its words with the right numbers, and each word made wrong: [the word's place, what stands there instead]. */
const CASES: [string, string[], [number, string][], string?][] = [
  [
    "dashboard",
    // biome-ignore format: a row of the page on each line
    [
      "Blocked", "0", "nothing blocked",
      "Dollars wasted", "$1.50", "1 failure · newest 2026-12-24 $1.50 · log on Mac",
      "Not landed", "0", "all accepted work has landed",
      "Tokens today", "1.1M", "+0% vs yesterday",
      "Needs you", "4", "Finished, not looked at", "x", "Working", "3",
      "Show all 7", "+4 more", "2/2 online",
      "Tokens per day", "7.5M · 30 days", "Claude", "Gemini", "1.5M", "750K", "0",
      "Tasks throughput", "0 done · 0.0/day", "Done", "Created", "8", "4", "0",
      "Activity", "30 events · 30 days", "30", "15", "0",
    ],
    [
      // Fewer than the driver wrote, and more than all the check's buttons could add; the axis the same.
      [36, "25 events · 30 days"],
      [36, "5000 events · 30 days"],
      [37, "10"],
      [38, "5"],
      [1, "1"],
      [4, "$2.50"],
      [5, "1 failure · newest 2026-12-24 $2.50 · log on Mac"],
      [7, "1"],
      [10, "1.2M"],
      [11, "+5% vs yesterday"],
      [18, "Show all 8"],
      [19, "+5 more"],
      [20, "1/2 online"],
      [22, "7.6M · 30 days"],
      [25, "2M"],
      [26, "1M"],
      [29, "1 done · 0.0/day"],
      [29, "0 done · 0.1/day"],
      [32, "10"],
      [33, "5"],
    ],
  ],
  [
    "project-overview",
    // biome-ignore format: a row of the page on each line
    ["Activity", "8 runs today", "#P1.SS2.SH1.T1 Deploy to staging on every merge", "23m 22s", "1 asks a question", "3 needs you"],
    [
      [4, "2 asks a question"],
      [5, "2 needs you"],
      [1, "9 runs today"],
      [3, "3m 22s"],
    ],
  ],
  [
    "project-machines",
    // biome-ignore format: a row of the page on each line
    [
      "sample-mac", "Mac", "this machine · you are here", "CPU", "23%", "RAM", "40%", "Disk", "50%", "3 agents",
      "sample-pc", "PC", "Windows", "CPU", "23%", "RAM", "40%", "Disk", "50%", "0 agents",
    ],
    [
      [9, "6 agents"],
      [19, "6 agents"],
    ],
  ],
  [
    "project-activity",
    // biome-ignore format: a row of the page on each line
    [
      "Activity", "8 runs · 16 steps", "All agents", "8",
      "cmd-p1.ss1.sh1.t3 · Mac", "1", "cmd-P1.SS2.SH1.T2", "1", "first-mate", "1", "team", "1",
      "cmd-p1.ss1.sh1.t1 · Mac", "0",
      "Today", "8 runs",
      "#P1.SS2.SH1.T1 Deploy to staging on every merge", "24m 2s",
      "#P1.SS1.SH1.T2 Fix: the payment page fails on an empty email", "53m 39s",
    ],
    [
      [1, "7 runs · 16 steps"],
      [1, "8 runs · 17 steps"],
      [3, "9"],
      [5, "2"],
      [7, "0"],
      [9, "2"],
      [11, "3"],
      [13, "1"],
      [15, "9 runs"],
      [17, "44m 2s"],
      [19, "53m 40s"],
    ],
  ],
  [
    "project-tasks",
    // biome-ignore format: a row of the page on each line
    [
      "Blocked", "0", "Waiting", "0", "High+", "1", "All agents", "2", "builder", "2", "cmd-p1.ss1.sh1.t1", "0",
      intake(B1), "↳ #P2 Bugs", "#9", intake(B2), "↳ #P2 Bugs", "#10",
      T3, "↳ #P1 Sample Shop: launch the new checkout", "#4", "0%",
    ],
    [
      [3, "1"],
      [7, "8"],
      [9, "1"],
      [11, "1"],
      [14, "#8"],
      [17, "#11"],
      [21, "50%"],
    ],
  ],
  [
    "project-board",
    // biome-ignore format: a row of the page on each line
    [
      "Board", "0/2 Planets ready", "0/4", "Space Stations ready", "7/11", "Targets done", "0", "Targets locked",
      "0/4", "Ships ready", "P2", "Bugs", "P2.SS1", B1, "P2.SS1.SH1", "Intake", `0/day · 0/1 ${MISSIONS}`, "P2.SS2", B2, "P2.SS2.SH1", "Intake", `0/day · 0/1 ${MISSIONS}`,
      "P1.SS1.SH1", "Checkout sprint 1", `0.29/day · 2/3 ${MISSIONS}`, "P1.SS2.SH1", "Release pipeline", `0/day · 0/3 ${MISSIONS}`,
    ],
    [
      // The decisions counted as Tasks, a done one too many, and a wrong speed.
      [24, `0.29/day · 2/4 ${MISSIONS}`],
      [24, `0.29/day · 3/3 ${MISSIONS}`],
      [24, `0.43/day · 2/3 ${MISSIONS}`],
      [27, `0/day · 0/4 ${MISSIONS}`],
      [16, `0/day · 0/2 ${MISSIONS}`],
      [1, "1/2 Planets ready"],
      [2, "1/4"],
      [4, "8/11"],
      [6, "1"],
      [8, "0/5"],
    ],
  ],
  [
    "map",
    // biome-ignore format: a row of the page on each line
    [
      "Spacedock", "+2 not counted", "All", "6", "sample-shop · Mac", "4",
      "3", "working", "1", "waiting for orders", "1", "asks a question", "4", "waiting on you", "1", "asleep", "100%",
      "Past ships 0",
    ],
    [
      [1, "+3 not counted"],
      [3, "5"],
      [5, "3"],
      [6, "2"],
      [12, "3"],
      [16, "150%"],
      [17, "Past ships 2"],
    ],
  ],
  [
    "map",
    ["Map", "3 working · 1 waiting for orders · 4 waiting on you"],
    [[1, "3 working · 1 waiting for orders · 3 waiting on you"]],
    "header",
  ],
  [
    "project-plan",
    // biome-ignore format: a row of the page on each line
    [
      T1, "#1", "High", "Comments (2)", T3, "#4", "Normal", "Delegate", "Comments (2)",
      intake(B1), "#9", "Normal", "Delegate", "Comments (1)", intake(B2), "#10", "P2.SS1", B1, "Normal", "0/1 done", "P2.SS2", B2, "Normal", "0/1 done",
      "6 columns, scroll sideways for all: Backlog 0 · To Do 3 · In Progress 3 · Review 0 · Blocked 0 · Done 2",
    ],
    [
      [3, "Comments (1)"],
      [8, "Comments (3)"],
      [15, "#11"],
      [19, "1/1 done"],
      [23, "0/2 done"],
      [
        24,
        "6 columns, scroll sideways for all: Backlog 0 · To Do 4 · In Progress 3 · Review 0 · Blocked 0 · Done 2",
      ],
    ],
  ],
  [
    "project-epics",
    ["Space Station", B1, "0/1", "Space Station", B2, "0/1"],
    [
      [2, "1/1"],
      [5, "0/2"],
    ],
  ],
  [
    "artifacts",
    [
      `2 Planets · 3 Space Stations · 3 Ships · 3 ${MISSIONS}`,
      `0 of 3 ${MISSIONS} done.`,
    ],
    [
      [0, `1 Planets · 3 Space Stations · 3 Ships · 3 ${MISSIONS}`],
      [1, `0 of 2 ${MISSIONS} done.`],
    ],
  ],
  [
    "plan-tree",
    // It opens with its Planets only (task P31.SS1.SH1.T37): a Space Station is listed when its Planet is opened.
    // biome-ignore format: a row of the page on each line
    [
      `2 Planets · 3 Space Stations · 3 Ships · 3 ${MISSIONS} · 0 of 3 tasks done`,
      "Planet", "Ad hoc", "0/2",
      "Planet", "Assimilation: How the old shop takes payments", "0/1",
    ],
    [
      [
        0,
        `2 Planets · 2 Space Stations · 3 Ships · 3 ${MISSIONS} · 0 of 3 tasks done`,
      ],
      [3, "0/1"],
      [6, "1/1"],
    ],
  ],
  [
    "plan-map",
    // biome-ignore format: a row of the page on each line
    [
      "Ad hoc", "Not reached · 0/2", "Check every link in the manual", "0/1",
      "Assimilation: How the old shop takes payments", "Not reached · 0/1", "Assimilation", "0/1",
    ],
    [
      [1, "Not reached · 1/2"],
      [3, "1/1"],
      [5, "Not reached · 0/2"],
      [7, "0/2"],
    ],
  ],
  [
    "shipslog",
    // biome-ignore format: a row of the page on each line
    [
      "Fleet Admiral", "14", "This fleet", "14", "sample-shop · This fleet", "14",
      "sample-docs · This fleet", "0", "sample-site · sample-pc", "0",
    ],
    [
      [1, "13"],
      [3, "15"],
      [5, "0"],
      [7, "14"],
      [9, "1"],
    ],
  ],
  [
    "decisions",
    ["Waiting on me", "3", "Held by other levels", "0"],
    [
      [1, "2"],
      [3, "1"],
    ],
  ],
  [
    "bugs",
    // biome-ignore format: a row of the page on each line
    ["sample-shop", "2", "B2", "The order page shows no date on a phone", "B1", "The cart total ignores the delivery cost"],
    [[1, "3"]],
  ],
  ["agent", ["Recent activity", "2 runs"], [[1, "3 runs"]]],
  [
    "templates",
    ["Sent each turn: 3 skills, 32 tools, 0 MCP servers"],
    [
      [0, "Sent each turn: 2 skills, 32 tools, 0 MCP servers"],
      [0, "Sent each turn: 3 skills, 31 tools, 0 MCP servers"],
      [0, "Sent each turn: 3 skills, 32 tools, 1 MCP servers"],
    ],
  ],
  [
    "projects",
    // biome-ignore format: a row of the page on each line
    ["sample-docs", "on sample-mac", "Waiting", "changed just now", "All Tasks", "0 of 3 done · 0%", "Ship", "Intake", "0 of 1"],
    [[8, "1 of 1"]],
  ],
  [
    "machines",
    ["1 working · sample-pc · core: connected", "Online", "23%", "40%", "50%"],
    [
      [0, "2 working · sample-pc · core: connected"],
      [2, "230%"],
    ],
  ],
  [
    "machine",
    // biome-ignore format: a row of the page on each line
    [
      "Memory", "40%", "40 GB / 100 GB", "Disk", "50%", "500 GB free", "Uptime", uptimeNow,
      "Agents with access", "5",
    ],
    [
      [1, "41%"],
      [2, "41 GB / 100 GB"],
      [2, "40 GB / 96 GB"],
      [4, "60%"],
      [5, "400 GB free"],
      [7, "9999d 5h"],
      [9, "4"],
    ],
  ],
  ["machine-access", ["Agents with access", "5"], [[1, "6"]]],
  ["tasks", ["P1", "1.1", "T3", "P1", "2.1", "T1"], [[1, "3.1"]], "chat"],
];

describe("each number of a page has its expected value, and a wrong one is caught", () => {
  // The words below are midday's. In the first hours of a day some of the sample's runs are yesterday's, so the clock
  // is midday here, and the figures that were made from the real one are made again.
  const real = { ...truth };
  beforeAll(() => {
    setSystemTime(new Date(new Date().setHours(12, 0, 0, 0)));
    for (const [k, v] of Object.entries(madeFacts()))
      for (const key of Object.keys(truth))
        if (key === k || key.startsWith(`${k}@`)) truth[key] = v;
  });
  afterAll(() => {
    setSystemTime();
    Object.assign(truth, real);
  });
  for (const [id, words, breaks, part] of CASES)
    test(`${id}${part ? `, ${part}` : ""}`, () => {
      expect(said(id, words, part)).toEqual({ wrong: [], open: [] });
      for (const [at, instead] of breaks) {
        const broken = words.map((w, i) => (i === at ? instead : w));
        const got = said(id, broken, part);
        expect([instead, got.wrong.length > 0]).toEqual([instead, true]);
      }
    });
});

describe("the made-up fleet's own figures", () => {
  test("Ready leaves out a Task with an open question or an unfinished one before it", () => {
    const task = (id: string, more: Partial<PlanRow> = {}): PlanRow => ({
      id,
      level: "task",
      status: "todo",
      ...more,
    });
    const facts = planFacts([
      task("P1.SS1.SH1.T1"),
      task("P1.SS1.SH1.T2"),
      question("P1.SS1.SH1.T2"),
      task("P1.SS1.SH1.T3", { after: ["P1.SS1.SH1.T1"] }),
    ]);
    expect(facts["status:todo"]).toBe(3);
    expect(facts["status:ready"]).toBe(1);
    expect(facts["plan:waiting"]).toBe(1);
  });
  test("a Ship is ready when every Task of it is done, and one with no Task is not", () => {
    const facts = planFacts([
      { id: "P1.SS1.SH1", level: "sprint", status: "doing" },
      { id: "P1.SS1.SH1.T1", level: "task", status: "done" },
      { id: "P1.SS1.SH2", level: "sprint", status: "doing" },
    ]);
    expect(facts["ready:sprint"]).toBe(1);
  });
  test("in the first hours of a day the runs of today are not said to be all of them", () => {
    const at = (h: number) =>
      madeFacts(new Date(2026, 11, 29, h, 30))["made:runsToday"];
    expect(at(12)).toBe(8);
    expect(at(1)).toBe(7);
  });
  test("only the sample's own plan brings them", () => {
    expect(planFacts(DOCS)["made:runs"]).toBeUndefined();
    expect(planFacts(SHOP)["made:runs"]).toBe(8);
  });
  test("on Windows the log and the agents are on the PC", () => {
    const rows = (id: string) =>
      JSON.stringify(
        pagesFor({ shop: "sample-shop", here: "sample-mac", kind: "PC" }).find(
          (p) => p.id === id,
        )?.lines,
      );
    expect(rows("dashboard")).toContain("log on PC");
    expect(rows("project-activity")).toContain("cmd-p1.ss1.sh1.t3 · PC");
  });
});

describe("a project's page says one number for one thing, and it is fleetctl's", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  type Any = any;
  const load = (file: string): Promise<Any> =>
    import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file))
        .href
    );
  const agent = (address: string, name: string, status: string) => ({
    address,
    name,
    status,
    state: "live",
    cwd: "/w",
    argv: ["claude"],
    labels: {
      "fleet.class": "claude-code",
      "fleet.role": "commander",
      "fleet.task": name.replace(/^cmd-/, "").toUpperCase(),
      "fleet.spacedock": "Alpha",
    },
  });
  const TERMS = [
    agent("t1", "cmd-p1.ss1.sh1.t1", "working"),
    agent("t2", "cmd-p1.ss1.sh1.t2", "blocked"),
    agent("rog/t1", "cmd-p1.ss1.sh1.t3", "working"),
  ];
  const project = {
    name: "Alpha",
    slug: "local:Alpha",
    fleet: "local",
    local: true,
    machines: ["mac", "rog"],
    tasks: [],
    planItems: [],
    // Four agents may use both machines; three run, and the last one sleeps.
    agents: [
      ...TERMS.map((t) => ({
        name: t.name,
        address: t.address,
        task: t.labels["fleet.task"],
        commander: true,
        class: "claude-code",
      })),
      {
        name: "cmd-p1.ss1.sh1.t4",
        address: "t9",
        task: "P1.SS1.SH1.T4",
        asleep: true,
      },
    ],
  };
  const theme = new Proxy({}, { get: () => "#888888" });
  /** The addresses `fleetctl agent ls --json` lists as running, by the real command, over the same terminals. */
  const agentLs = async (): Promise<string[]> => {
    const out: string[] = [];
    const session = {
      request: async (method: string) =>
        method === "hello"
          ? { generation: 1, core: {}, features: [], methods: [] }
          : method === "terminal.list"
            ? {
                terminals: TERMS.map(({ status, ...t }) => ({
                  ...t,
                  status: { state: status },
                })),
              }
            : {},
      close: () => {},
    } as unknown as HcSession;
    const code = await runAgentCommand(["ls", "--json"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      connect: async () => session,
    });
    expect(code).toBe(0);
    const read = JSON.parse(out.join("\n"));
    return (Array.isArray(read) ? read : read.agents).map((a: Any) =>
      String(a.address),
    );
  };
  const G = globalThis as Any;
  afterEach(() => {
    G.__fvLastAll.list = [];
    setRecordElements(false);
    setTerminalsList([]);
    setMachinesList([]);
    resetSharedStore();
  });
  const page = async () => {
    const { Workspace } = await load("workspace.js");
    setRecordElements(true);
    setTerminalsList(TERMS as unknown as Record<string, unknown>[]);
    setMachinesList([{ name: "rog", layout: "ready" }]);
    await Bun.sleep(1); // the window's lists are read once per turn
    G.__fvLastAll.list = [project];
    const w = new Workspace();
    w.events = [];
    w.machines = [
      { name: "mac", here: true, local: true, state: "local" },
      { name: "rog", herdr: true, state: "connected" },
    ];
    w.layoutW = () => 1400;
    w.contentW = () => 1200;
    return w;
  };
  const after = (words: string[], label: string) =>
    words[words.indexOf(label) + 1];

  test("a machine's row counts the agents that run on it, and the rows add up to the tile", async () => {
    const w = await page();
    const count = (n: string) =>
      allText(w.machineRow(theme, project, n, true)).find((x: string) =>
        / agents?$/.test(x),
      );
    const listed = await agentLs();
    const there = listed.filter((a) => a.startsWith("rog/")).length;
    expect([listed.length, there]).toEqual([3, 1]);
    expect(count("mac")).toBe(`${listed.length - there} agents`);
    expect(count("rog")).toBe(`${there} agent`);
    expect(after(allText(w.kpis(theme, project)), "Agents")).toBe(
      String(listed.length),
    );
  });
  test("Today says as many need you as the tile, and the agent that asks apart from them", async () => {
    const w = await page();
    sharedStore.set("mp.mailboxBySlug", { "local:Alpha": 1 });
    sharedStore.set("mp.decisions", { n: 2, by: { "local:Alpha": 2 } });
    expect(after(allText(w.kpis(theme, project)), "Needs you")).toBe("3");
    expect(allText(w.todayCard(theme, project))).toContain("3 needs you");
    sharedStore.set("mp.decisions", { n: 0 });
    sharedStore.set("mp.mailboxBySlug", {});
    expect(allText(w.todayCard(theme, project)).join(" ")).not.toContain(
      "needs you",
    );
  });
});
