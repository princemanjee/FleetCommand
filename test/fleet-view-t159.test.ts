// Plan task 159: FleetView shows every live agent terminal fleetctl reads, on every machine: in its
// spacedock when it works inside one, as a loose agent otherwise, marked when it was launched outside
// FleetCommand, and counted on the map, dashboard, Machines page and status bar. It comes with the
// fleet-wide refresh (no program of its own), and an unfocused window keeps refreshing, slower.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  resetWindowState,
  setAgentsList,
  setExecHandler,
  setTerminalsList,
  setWindowState,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const ALPHA = "/work/alpha";
const fleetAnswer = {
  fleets: {
    fleets: [
      {
        name: "local",
        local: true,
        version: "0.1.0",
        reachable: true,
        compatible: true,
      },
      {
        name: "mac",
        local: false,
        version: "0.1.0",
        reachable: true,
        compatible: true,
      },
    ],
    unreachable: [],
  },
  groups: [
    {
      fleet: "local",
      ok: true,
      err: "",
      spacedocks: [{ name: "alpha", path: ALPHA }],
      agents: [],
      bearings: null,
    },
    {
      fleet: "mac",
      ok: true,
      err: "",
      spacedocks: [{ name: "beta", path: "/Users/me/beta" }],
      agents: [],
      bearings: null,
    },
  ],
  sectors: [{ name: "mac", state: "connected", target: "me@mac" }],
  here: { name: "pc", host: "pc" },
  home: null,
  supervisor: null,
  secrets: [],
  stats: null,
  terminals: [
    // working inside alpha, launched by hand
    {
      address: "t1",
      machine: null,
      name: "pc-helper",
      app: "claude-code",
      state: "working",
      msg: "running tests",
      folder: `${ALPHA}/src`,
      fleet: "local",
      spacedock: "alpha",
      launched: "outside",
      role: null,
      task: null,
    },
    // dispatched into alpha
    {
      address: "t2",
      machine: null,
      name: "cmd-P1.T1",
      app: "claude-code",
      state: "idle",
      msg: null,
      folder: `${ALPHA}/.fleet/spacedock/x`,
      fleet: "local",
      spacedock: "alpha",
      launched: "fleetcommand",
      role: "commander",
      task: "P1.T1",
    },
    // the Mac, loose
    {
      address: "mac/t7",
      machine: "mac",
      name: "mac-worker",
      app: "antigravity",
      state: "done",
      msg: "finished",
      folder: "/Users/me/scratch",
      fleet: "mac",
      spacedock: null,
      launched: "outside",
      role: null,
      task: null,
    },
    // this PC, loose and working
    {
      address: "t3",
      machine: null,
      name: null,
      app: "claude-code",
      state: "working",
      msg: null,
      folder: "/home/me/notes",
      fleet: "local",
      spacedock: null,
      launched: "outside",
      role: null,
      task: null,
    },
  ],
};
const snapshot = {
  plan: [],
  show: null,
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: null,
  reservations: [],
  terminals: null,
};

const TERMS: { labels?: Record<string, string>; [k: string]: unknown }[] = [
  { address: "t1", state: "live", status: "working", agent: "claude-code" },
  {
    address: "t2",
    name: "cmd-P1.T1",
    state: "live",
    status: "idle",
    agent: "claude-code",
    labels: {
      "fleet.role": "commander",
      "fleet.spacedock": "alpha",
      "fleet.task": "P1.T1",
    },
  },
  {
    address: "mac/t7",
    state: "live",
    status: "done",
    agent: "antigravity",
  },
  { address: "t3", state: "live", status: "working", agent: "claude-code" },
];

describe("every running agent in FleetView (plan task 159)", () => {
  let lib: Mod;
  const calls: string[][] = [];
  beforeAll(async () => {
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    resetSharedStore();
    resetWindowState();
    setAgentsList([]);
    setTerminalsList(TERMS);
    setExecHandler(
      async (_command, args = []): Promise<ExecResult> => {
        calls.push([...args].map(String));
        const a = args.map(String);
        if (a.includes("screen") && a.includes("fleet"))
          return { code: 0, stdout: JSON.stringify(fleetAnswer), stderr: "" };
        if (a.includes("screen") && a.includes("snapshot"))
          return { code: 0, stdout: JSON.stringify(snapshot), stderr: "" };
        return { code: 1, stdout: "", stderr: "not in this test" };
      },
      { raw: true },
    );
  });

  it("attaches agents inside a spacedock to it, once each, marking the ones launched outside FleetCommand", async () => {
    const groups = await lib.listSpacedockGroups();
    const alpha = groups
      .find((g: Mod) => g.local)
      .spacedocks.find((s: Mod) => s.name === "alpha");
    const rows = alpha.agents.map((a: Mod) => [
      a.name,
      a.address,
      Boolean(a.outside),
      Boolean(a.commander),
    ]);
    expect(rows).toContainEqual(["pc-helper", "t1", true, false]);
    expect(rows).toContainEqual(["cmd-P1.T1", "t2", false, true]);
    expect(alpha.agents.filter((a: Mod) => a.address === "t2")).toHaveLength(1);
    const beta = groups
      .find((g: Mod) => !g.local)
      .spacedocks.find((s: Mod) => s.name === "beta");
    expect(beta.agents).toHaveLength(0);
    // The opened spacedock (its own snapshot) shows the same agents.
    const full = await lib.loadProject(alpha.slug);
    expect(full.agents.map((a: Mod) => a.address).sort()).toEqual(["t1", "t2"]);
  });

  it("puts every other agent, on any machine, under the loose agents", async () => {
    const all = await lib.listAllProjects();
    const loose = all.filter((x: Mod) => x.loose);
    expect(loose.map((x: Mod) => x.agents[0].address).sort()).toEqual([
      "mac/t7",
      "t3",
    ]);
    const mac = loose.find((x: Mod) => x.agents[0].address === "mac/t7");
    expect(mac.machines).toEqual(["mac"]);
    expect(mac.agents[0]).toMatchObject({ name: "mac-worker", outside: true });
    const pc = loose.find((x: Mod) => x.agents[0].address === "t3");
    expect(pc.agents[0].name).toBe("notes t3"); // no terminal name: its folder and address
    expect(pc.machines).toEqual(["pc"]);
    // A loose agent's page loads by its slug.
    expect((await lib.loadProject(mac.slug)).agents[0].address).toBe("mac/t7");
  });

  it("lists all 4 live agents and counts the ones `fleetctl agent ls` lists, the same on every screen", async () => {
    const all = await lib.listAllProjects();
    const everyone = lib.fleetAgents(all);
    expect(everyone).toHaveLength(4);
    const live = everyone.map(({ p: q, a }: Mod) => lib.liveAgent(q, a.name));
    expect(live.filter(Boolean)).toHaveLength(4);
    expect(live.filter((l: Mod) => l?.status === "working")).toHaveLength(2);
    // P30.SS1.SH1.T63: the two that work were started by hand (no fleet.class label): `agent ls` lists neither.
    expect(lib.workingAgents(all)).toBe(0);
    const labels = { "fleet.class": "claude-code" };
    setTerminalsList(
      TERMS.map((x) => ({ ...x, labels: { ...labels, ...x.labels } })),
    );
    await Bun.sleep(1); // the window's lists are read once per turn
    expect(lib.workingAgents(all)).toBe(2);
    // P30.SS1.SH1.T10: spacedocks that list the same agents again never count them again.
    expect(lib.workingAgents([...all, ...all])).toBe(2);
    expect(lib.shipCounts([...all, ...all]).working).toBe(2);
    setTerminalsList(TERMS);
    expect(live.find((l: Mod) => l?.address === "mac/t7")).toMatchObject({
      remote: true,
      machine: "mac",
      status: "done",
    });
    // The status bar shows the fleet-wide count, not only the open project's.
    // agentsKnown is the same count, keeping the last one while the store is away (task P30.SS2.SH1.T11).
    expect(src("status.js")).toContain("agentsKnown(listNow)");
  });

  it("an agent at its prompt waits for orders, a Commander too (P30.SS1.SH1.T63)", async () => {
    const all = await lib.listAllProjects();
    const zone = (addr: string) => {
      const x = lib.fleetAgents(all).find(({ a }: Mod) => a.address === addr);
      return lib.shipState(x.p, x.a, lib.liveAgent(x.p, x.a.name)).state;
    };
    expect(zone("mac/t7")).toBe("waiting"); // its turn ended; no Task of its own is reported done
    expect(zone("t2")).toBe("waiting"); // idle, its Task not finished
    expect(zone("t1")).toBe("working");
    expect(lib.shipCounts(all).waiting).toBe(2);
    await null; // the app's lists change between two turns, never inside one
    setTerminalsList([
      { address: "t1", state: "live", status: "working", agent: "claude-code" },
      {
        address: "t2",
        name: "cmd-P1.T1",
        state: "live",
        status: "idle",
        agent: "claude-code",
        labels: {
          "fleet.role": "commander",
          "fleet.spacedock": "alpha",
          "fleet.task": "P1.T1",
        },
      },
      {
        address: "mac/t7",
        state: "live",
        status: "idle",
        agent: "antigravity",
      },
      { address: "t3", state: "live", status: "blocked", agent: "claude-code" },
    ]);
    expect(zone("mac/t7")).toBe("waiting"); // left idle: waits for its next message
    expect(zone("t3")).toBe("waiting"); // stopped at a question or approval
    expect(zone("t2")).toBe("waiting");
    expect(lib.shipCounts(all)).toMatchObject({ waiting: 2, asks: 1 });
  });

  it("a project cloned on two machines counts each task once, naming both machines; one spacedock shows its own", () => {
    const task = (id: string, status: string) => ({
      id,
      title: id,
      status,
      kind: "task",
    });
    const pc = {
      name: "wipEout",
      slug: "local:wipEout",
      fleet: "local",
      tasks: [task("T1", "blocked"), task("T2", "blocked")],
    };
    const mac = {
      name: "wipEout",
      slug: "mac:wipEout",
      fleet: "mac",
      tasks: [
        task("T1", "blocked"),
        task("T2", "blocked"),
        task("T3", "blocked"),
      ],
    };
    const other = {
      name: "Other",
      slug: "mac:Other",
      fleet: "mac",
      tasks: [task("T1", "blocked")],
    };
    const all = lib.taskSets([pc, mac, other]);
    expect(
      all.blocked.map(
        (b: Mod) => `${b.p.name}:${b.x.id}:${b.holders.join("+")}`,
      ),
    ).toEqual([
      "wipEout:T1:local+mac",
      "wipEout:T2:local+mac",
      "wipEout:T3:mac",
      "Other:T1:mac",
    ]);
    expect(lib.taskSets([mac]).blocked).toHaveLength(3);
    expect(src("mapview.js")).toContain("taskSets([fpB]).blocked");
    // Bug B19: the Mailbox counts the same copy of a task as every other screen.
    expect(src("mailbox.js")).toContain("of taskCopies(projs).values()");
  });

  it("a terminal that ended or was removed leaves every list before fleetctl's next answer", async () => {
    // t1 ended, t3 was removed (not in the app's list at all); the Mac's are not in this list either, so
    // nothing can be said about them and fleetctl's answer stands.
    setTerminalsList([
      { address: "t1", state: "finished", status: "", agent: "claude-code" },
      {
        address: "t2",
        name: "cmd-P1.T1",
        state: "live",
        status: "idle",
        agent: "claude-code",
        labels: {
          "fleet.role": "commander",
          "fleet.spacedock": "alpha",
          "fleet.task": "P1.T1",
        },
      },
    ]);
    const all = await lib.listAllProjects();
    const addrs = lib
      .fleetAgents(all)
      .map(({ a }: Mod) => a.address)
      .sort();
    expect(addrs).toEqual(["mac/t7", "t2"]);
    expect(
      lib.terminalLive({ address: "t3", machine: null, state: "working" }),
    ).toBeNull();
    expect(
      lib.terminalLive({
        address: "mac/t7",
        machine: "mac",
        state: "done",
        launched: "outside",
      }),
    ).toMatchObject({ status: "done" });
  });

  it("an outside agent never becomes a spacedock's team lead", async () => {
    const groups = await lib.listSpacedockGroups();
    const alpha = groups
      .find((g: Mod) => g.local)
      .spacedocks.find((s: Mod) => s.name === "alpha");
    expect(lib.leadOf(alpha)).toBeNull();
  });

  it("starts no program of its own: the agents come with the fleet-wide `screen fleet`", () => {
    const kinds = new Set(
      calls.map((a) =>
        a
          .filter((w) => !w.startsWith("-"))
          .slice(0, 2)
          .join(" "),
      ),
    );
    for (const k of kinds)
      expect(["screen fleet", "screen snapshot"]).toContain(k);
  });

  it("an unfocused window keeps refreshing, BACKGROUND_FACTOR times slower; another layout stops it", () => {
    const e = { startAt: 1000, dur: 100 };
    setWindowState({
      buttons: false,
      active: true,
      platform: process.platform,
    });
    expect(lib.nextRefreshAt(e, 30000)).toBe(31000);
    setWindowState({
      buttons: false,
      active: false,
      platform: process.platform,
    });
    expect(lib.nextRefreshAt(e, 30000)).toBe(
      1000 + 30000 * lib.BACKGROUND_FACTOR,
    );
    expect(lib.storePaused()).toBe(false);
    resetWindowState();
  });
});

describe("screens count what fleetctl holds (plan task 156)", () => {
  it("the Overview and the Tasks chips count Tasks only, never a blocked or finished Planet", async () => {
    const ws = src("workspace.js");
    expect(ws).toContain("blocked, review } = taskTally(p.tasks);");
    const counts: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "counts.js")).href
    );
    expect(
      counts.taskTally([
        { id: "P1", kind: "epic", status: "blocked" },
        { id: "P2", level: "epic", status: "done" },
        { id: "T1", status: "blocked" },
        { id: "T2", status: "doing" },
        { id: "T3", status: "review" },
        { id: "T4", status: "done" },
        {
          id: "T5",
          status: "done",
          accepted: { words: "Closed as a word-for-word duplicate of T4" },
        },
        { id: "D1", status: "todo", hold: {} },
      ]),
    ).toMatchObject({ open: 3, doing: 1, blocked: 1, review: 1, done: 1 });
    // The chips' counts and the board's columns: each Planet below would match a chip or a column if it were counted.
    const plan = [
      { id: "P1", kind: "epic", status: "blocked", priority: "urgent" },
      { id: "P2", kind: "epic", status: "done", completed: "2026-12-01" },
      { id: "P3", kind: "epic", status: "todo", after: ["T2"] },
      { id: "T1", status: "blocked", priority: "high" },
      { id: "T2", status: "doing" },
      { id: "T3", status: "todo", after: ["T2"] },
      { id: "T4", status: "done", completed: "2026-12-02" },
    ];
    const facts = counts.boardFacts(plan);
    expect(facts.quick).toEqual({ blocked: 1, waiting: 1, urgent: 1 });
    expect(facts.tasks.map((x: Mod) => x.id)).toEqual(["T1", "T2", "T3", "T4"]);
    const { cols } = counts.boardColumnsOf(plan, counts.TASK_COLS);
    expect(cols.blocked.map((x: Mod) => x.id)).toEqual(["T1"]);
    expect(cols.done.map((x: Mod) => x.id)).toEqual(["T4"]);
  });

  it("the Plan tab keeps one state per spacedock, builds from its snapshot and asks its own fleet", async () => {
    const plan: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "planview.js")).href
    );
    const asked: string[][] = [];
    setExecHandler(
      async (_c, args = []) => {
        asked.push(args.map(String));
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
    const mac = {
      slug: "mac:ToolManager",
      fleet: "mac",
      path: "/Users/me/ToolManager",
      planItems: [{ id: "P1", level: "epic", title: "E", status: "todo" }],
    };
    const r = await plan.loadPlan(mac, {});
    expect(r.error).toBeNull();
    expect(r.model).toBeTruthy();
    // The rows came from the snapshot; only the level names were asked, of the Mac's fleet.
    expect(asked).toHaveLength(1);
    expect(
      asked[0]?.slice(
        asked[0].indexOf("--fleet"),
        asked[0].indexOf("--fleet") + 2,
      ),
    ).toEqual(["--fleet", "mac"]);
    expect(asked[0]).toContain("export");
    expect(src("planview.js")).toContain("host.planStates ??= {}");
  });
});

describe("Dashboard tokens are fleetctl's usage (plan task 156)", () => {
  it("sums every kind of token per day and provider, as `fleetctl usage --json` reports them", async () => {
    const dash: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "dashboard.js")).href
    );
    const days = dash.usageDays({
      days: [
        {
          day: "2026-11-20",
          agents: {
            claude: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
          },
        },
        {
          day: "2026-11-21",
          agents: { claude: { input: 10 }, codex: { output: 5 } },
        },
      ],
    });
    expect(days).toEqual({
      "2026-11-20": { claude: 10, codex: 0 },
      "2026-11-21": { claude: 10, codex: 5 },
    });
  });
});
