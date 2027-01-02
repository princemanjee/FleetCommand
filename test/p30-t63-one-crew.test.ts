// Task P30.SS1.SH1.T63: every screen shows the same, true list of working agents. The owner's window (25 Dec 2026) named
// one agent in the LCARS panel while eight worked, said 9 in one bar and 8 in the other, and listed agents asleep for four
// days like the others. Each place is drawn here from one list of terminals, and its number and names are held against
// what the real `fleetctl agent ls` prints of that same list.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runAgentCommand } from "../src/agent-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  resetSharedStore,
  setAgentsList,
  setMachinesList,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const lib = await load("lib.js");
const crewMod = await load("crew.js");
const lcars = await load("lcars.js");
const side = await load("sidebar.js");
const status = await load("status.js");
const dash = await load("dashboard.js");
const map = await load("mapview.js");
const topo = await load("topologyview.js");
const vm = await load("vmview.js");
const agentsview = await load("agentsview.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
const cx = {
  spawn: (f: Any) => void f(cx),
  notify: () => {},
  timer: {
    after: () => ({ cancel: () => {} }),
    every: () => ({ cancel: () => {} }),
  },
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Term {
  address: string;
  name?: string;
  state: string;
  status?: string;
  argv?: string[];
  cwd?: string;
  labels?: Record<string, string>;
}
const agent = (
  address: string,
  name: string,
  status: string | undefined,
  labels: Record<string, string> = {},
  over: Partial<Term> = {},
): Term => ({
  address,
  name,
  state: "live",
  cwd: "/w",
  argv: ["claude"],
  ...(status ? { status } : {}),
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "commander",
    ...labels,
  },
  ...over,
});
const of = (task: string) => ({
  "fleet.task": task,
  "fleet.spacedock": "FleetCommand",
});

/** Two machines: 4 work (the First Mate and one on the ROG among them), one is idle, one starts, two ended. */
const base = (): Term[] => [
  agent("t1", "first-mate", "working", { "fleet.role": "first-mate" }),
  agent("t2", "cmd-p1.ss1.sh1.t1", "working", of("P1.SS1.SH1.T1")),
  agent("t3", "cmd-p1.ss1.sh1.t2", "idle", of("P1.SS1.SH1.T2")),
  agent("t4", "cmd-p1.ss1.sh1.t3", undefined, of("P1.SS1.SH1.T3")),
  agent("t5", "cmd-p1.ss1.sh1.t4", "working", of("P1.SS1.SH1.T4"), {
    state: "finished",
  }),
  // Started a moment ago: no project lists it yet.
  agent("t6", "cmd-p1.ss1.sh1.t5", "working", of("P1.SS1.SH1.T5")),
  // Its program was lost and left a shell.
  agent("rog/t1", "cmd-p2.ss1.sh1.t1", undefined, of("P2.SS1.SH1.T1"), {
    argv: ["/bin/zsh", "-l"],
  }),
  agent("rog/t2", "cmd-p2.ss1.sh1.t2", "working", of("P2.SS1.SH1.T2")),
];
const row = (address: string, name: string, task: string, more = {}) => ({
  name,
  address,
  task,
  commander: true,
  role: "commander",
  class: "claude-code",
  ...more,
});
const project = (fleet: string, agents: unknown[]) => ({
  name: "FleetCommand",
  slug: `${fleet}:FleetCommand`,
  fleet,
  local: fleet === "local",
  agents,
  tasks: [],
  machines: [],
  // What the store last held: five minutes old, and wrong for one that ended since (it said "working").
  liveAgents: Object.fromEntries(
    (agents as { name: string }[]).map((a) => [a.name, { status: "working" }]),
  ),
});
const loose = {
  name: "First Mate",
  slug: "loose-t1",
  fleet: "local",
  loose: true,
  machines: [],
  tasks: [],
  agents: [
    {
      name: "first-mate",
      address: "t1",
      firstMate: true,
      term: { address: "t1", machine: null, launched: "fleetcommand" },
    },
  ],
};
const projects = (): Any[] => [
  project("local", [
    { name: "first-mate", address: "t1", firstMate: true, role: "first-mate" },
    row("t2", "cmd-p1.ss1.sh1.t1", "P1.SS1.SH1.T1"),
    row("t3", "cmd-p1.ss1.sh1.t2", "P1.SS1.SH1.T2"),
    row("t4", "cmd-p1.ss1.sh1.t3", "P1.SS1.SH1.T3"),
    row("t5", "cmd-p1.ss1.sh1.t4", "P1.SS1.SH1.T4", { ended: true }),
    row("t90", "cmd-p1.ss1.sh1.t9", "P1.SS1.SH1.T9", {
      asleep: true,
      asleepSince: new Date(Date.now() - 4 * DAY).toISOString(),
    }),
  ]),
  project("rog", [
    row("rog/t1", "cmd-p2.ss1.sh1.t1", "P2.SS1.SH1.T1", { ended: true }),
    row("rog/t2", "cmd-p2.ss1.sh1.t2", "P2.SS1.SH1.T2"),
  ]),
  loose,
];

/** `fleetctl agent ls --json`, by the real command, over the same terminals. */
async function agentLs(terms: Term[]) {
  const out: string[] = [];
  const session = {
    request: async (method: string) =>
      method === "hello"
        ? { generation: 1, core: {}, features: [], methods: [] }
        : method === "terminal.list"
          ? {
              terminals: terms.map(({ status: word, ...t }) => ({
                labels: {},
                ...t,
                ...(word ? { status: { state: word } } : {}),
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
  return (Array.isArray(read) ? read : read.agents) as {
    name: string;
    address: string;
    state: string;
  }[];
}

/** Each place of the window, drawn: the number of working agents it says. */
async function places(P: Any[], machineList: Any[]) {
  await Bun.sleep(1); // the window's lists are read once per turn
  G.__fvLastAll.list = P;
  const num = (text: string, re: RegExp) => {
    const m = re.exec(text);
    if (!m) throw new Error(`${re} is not in: ${text}`);
    return Number(m[1]);
  };
  const said = (e: unknown) => allText(e as Any).join("|");
  const bar = new status.Status();
  Object.assign(bar, {
    machines: machineList,
    machinesRead: true,
    projects: P,
    stats: {},
    history: {},
    local: { cpu: [], ram: [], disk: [] },
  });
  const statusText = bar
    .items({ dim: "", accent: "" })
    .find((i: Any) => i.id === "fleet").text;
  const explorer = Object.assign(new side.Sidebar(), {
    projects: P,
    q: "",
    openNodes: {},
    isOpen: () => false,
  });
  const tree = explorer.build(theme, {}, "agents");
  Object.assign(G.__fvMap, { projects: P, taskProjects: P, at: Date.now() });
  sharedStore.delete("mp.mapSub");
  map.mapView({}, theme, cx);
  Object.assign(G.__fvTopology, {
    at: Date.now(),
    loading: 0,
    error: null,
    fleets: ["local", "rog"].map((name) => ({
      name,
      local: name === "local",
      reachable: true,
      counts: { spacedocks: 1, ships: 0 },
      // Read eight seconds ago: the one that ended is still in it, as working.
      spacedocks: [
        {
          name: "FleetCommand",
          exists: true,
          admirals: [],
          ships: [],
          loose: P.filter((p) => !p.loose && p.fleet === name).flatMap((p) =>
            p.agents
              .filter((a: Any) => a.task)
              .map((a: Any) => ({ ...a, rank: "commander", state: "working" })),
          ),
        },
      ],
    })),
  });
  Object.assign(G.__fvMachinesOv, { at: Date.now(), list: machineList });
  const topoFleets = lib.topologyWithCrew(G.__fvTopology.fleets);
  const topoAgents = topoFleets.flatMap((f: Any) => [
    ...(f.first_mate ? [f.first_mate] : []),
    ...(f.spacedocks ?? []).flatMap((d: Any) => d.loose),
  ]);
  const sidePanel = new lcars.LcarsSide().render();
  const sideText = said(sidePanel);
  const crewText = allText(sidePanel as Any);
  const project0 = P.find((p) => p.name === "FleetCommand" && p.local);
  const machinesText = said(
    vm.machinesOverview(
      {
        contentW: () => 1300,
        machines: machineList,
        projects: P,
        msSearch: null,
        msSearchAsked: true,
      },
      theme,
      cx,
    ),
  );
  const tab = agentsview.projectAgents({}, project0);
  return {
    numbers: {
      "LCARS panel": num(sideText, /CREW (\d+) WORKING/),
      "LCARS bottom line": num(
        said(
          Object.assign(new lcars.LcarsBottom(), {
            fleet: lib.shipCounts(P),
          }).render(),
        ),
        /(\d+) WORKING/,
      ),
      "Agents explorer": num(tree.note, /^(\d+) working/),
      "status bar": num(statusText, /^(\d+) working/),
      "Dashboard rows": dash.dashboardRows(P, [], new Set()).working.length,
      "Dashboard tile": lib.runningAgents(P).working,
      "Agent map": num(String(sharedStore.get("mp.mapSub")), /^(\d+) working/),
      Topology: num(
        said(topo.topologyView({}, theme, cx)),
        /(\d+) agents? working/,
      ),
      "Topology tree": topoAgents.filter((a: Any) => a.state === "working")
        .length,
      Machines: num(machinesText, /(\d+) agents? working/),
      "ship counts": lib.shipCounts(P).working,
    } as Record<string, number>,
    names: lib.crewNow(P).working.map((r: Any) => r.name),
    panel: crewText,
    tree,
    tab,
    statusText,
    machinesText,
  };
}
const same = (numbers: Record<string, number>, n: number) =>
  expect(numbers).toEqual(
    Object.fromEntries(Object.keys(numbers).map((k) => [k, n])),
  );
const working = (l: { state: string; name: string }[]) =>
  l
    .filter((a) => a.state === "working")
    .map((a) => a.name)
    .sort();

const HERE = { name: "local", here: true, local: true, state: "local" };
const ROG = { name: "rog", herdr: true, state: "connected" };

function start(terms: Term[], rog = "ready") {
  setRecordElements(true);
  setAgentsList([
    { address: "t1", status: "working", tab_name: "First Mate", space: "s1" },
  ]);
  setTerminalsList(terms as unknown as Record<string, unknown>[]);
  setMachinesList([{ name: "rog", layout: rog }]);
}
afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setAgentsList([]);
  setMachinesList([]);
  G.__fvLastAll.list = [];
});
// A live-store test file before this one in the process leaves its store joined, with its machines and values: here none is
// joined, as when the file runs alone (task P30.SS1.SH1.T97). The mod holds this object, so it is emptied in place.
beforeAll(() => {
  const store = G.__fvLive;
  const values = new store.values.constructor();
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, {
    values,
    state: { phase: null, error: null },
    pending: false,
  });
});
afterAll(() => {
  Object.assign(G.__fvMap, { projects: [], taskProjects: null, at: 0 });
  Object.assign(G.__fvTopology, { at: 0, fleets: [] });
  Object.assign(G.__fvMachinesOv, { at: 0, list: [] });
  resetSharedStore();
});

describe("P30.SS1.SH1.T63: one crew for every place", () => {
  it("every place says `fleetctl agent ls`'s number, and the LCARS panel names the same agents", async () => {
    const terms = base();
    start(terms);
    const ls = await agentLs(terms);
    expect(working(ls)).toHaveLength(4);
    const seen = await places(projects(), [HERE, ROG]);
    same(seen.numbers, 4);
    expect([...seen.names].sort()).toEqual(working(ls));
    for (const n of working(ls))
      expect(seen.panel).toContain(lib.shortAgentName(n).toUpperCase());
    // Each with its machine and its Task.
    expect(seen.panel).toContain("WORKING · ROG · P2.SS1.SH1.T2");
    expect(seen.statusText).toBe(
      "4 working · 1 waiting for orders · 1 starting · 0 finished · 1 asleep",
    );
  });

  it("the First Mate is one agent, though two projects list it", async () => {
    start(base());
    const seen = await places(projects(), [HERE, ROG]);
    const mates = seen.tree.rows.filter((r: Any) => r.label === "first-mate");
    expect(mates).toHaveLength(1);
    expect(
      lib
        .fleetAgents(projects())
        .filter(({ a }: Any) => a.name === "first-mate"),
    ).toHaveLength(1);
  });

  it("a sleeping agent is in a closed group with since when, and in no count; an ended one is nowhere", async () => {
    start(base());
    const seen = await places(projects(), [HERE, ROG]);
    const labels = seen.tree.rows.map((r: Any) => r.label);
    expect(seen.tree.count).toBe(6);
    const group = seen.tree.rows.find((r: Any) => r.label === "Asleep");
    expect(group).toMatchObject({ exp: false, right: { count: 1 } });
    expect(labels).not.toContain("cmd-p1.ss1.sh1.t9"); // closed
    expect(labels).not.toContain("cmd-p1.ss1.sh1.t4"); // ended
    expect(labels).not.toContain("cmd-p2.ss1.sh1.t1");
    expect(seen.panel).toContain("+ ASLEEP 01");
    // Opened, it says since when.
    const open = Object.assign(new side.Sidebar(), {
      projects: projects(),
      q: "",
      isOpen: (k: string) => k === "agp:*asleep",
    }).build(theme, {}, "agents");
    const slept = open.rows.find((r: Any) => r.label === "cmd-p1.ss1.sh1.t9");
    expect(slept.right.sub).toMatch(/^since \d+ [A-Z][a-z]{2}$/);
    expect(slept.right.tip).toMatch(/Asleep since \d+ \w+ \d\d:\d\d/);
    // The project's own Agents tab, over both machines' copies.
    expect(seen.tab.working).toBe(4 - 1 + 1);
    expect(seen.tab.asleep.map((f: Any) => f.a.name)).toEqual([
      "cmd-p1.ss1.sh1.t9",
    ]);
    expect(seen.tab.asleep[0].status).toMatch(/^Asleep since /);
  });

  // P39.SS2.SH2.T8: the side list counted and listed only the agents of that machine's copy, so a project on two
  // machines said one number beside "Agents" and another on the page's heading.
  it("each copy's Agents in the side list is the whole project: the heading's number, its rows, each with its machine", async () => {
    start(base());
    const P = projects();
    const copies = P.filter((p) => !p.loose);
    await places(P, [HERE, ROG]);
    const list = Object.assign(new side.Sidebar(), {
      projects: P,
      machines: [HERE, ROG],
      detail: {},
      expanded: new Set(copies.map((p) => p.slug)),
      q: "",
      isOpen: (k: string) => !k.endsWith(":shut"),
    }).build(theme, {}, "projects");
    for (const p of copies) {
      const crew = lib.crewOfProject(p, P);
      const head = list.rows.find((r: Any) => r.key === `p:${p.slug}/agents`);
      expect([p.slug, head.right.count]).toEqual([p.slug, crew.working.length]);
      const rows = list.rows.filter(
        (r: Any) =>
          r.key.startsWith(`a:${p.slug}:`) &&
          r.parent.startsWith(`p:${p.slug}/agents`),
      );
      expect(rows.map((r: Any) => r.label).sort()).toEqual(
        [...crew.running, ...crew.asleep, ...crew.ended]
          .map((r: Any) => r.a.name)
          .sort(),
      );
      const far = rows.find((r: Any) => r.label === "cmd-p2.ss1.sh1.t2");
      expect(far.right.mach).toBe("rog");
      expect(far.ref.slug).toBe("rog:FleetCommand");
    }
    const keys = list.rows.map((r: Any) => r.key);
    expect(keys).toHaveLength(new Set(keys).size);
  });

  it("one that ends and one that starts move every place at the next draw", async () => {
    const terms = base();
    start(terms);
    same((await places(projects(), [HERE, ROG])).numbers, 4);
    const later = [
      ...terms.filter((t) => t.address !== "t2" && t.address !== "t6"),
      agent("rog/t9", "cmd-p2.ss1.sh1.t9", "working", of("P2.SS1.SH1.T9")),
    ];
    start(later);
    const seen = await places(projects(), [HERE, ROG]);
    same(seen.numbers, 3);
    expect([...seen.names].sort()).toEqual(working(await agentLs(later)));
    expect(seen.names).toContain("cmd-p2.ss1.sh1.t9");
  });

  it("a machine cut off: no place counts its agents, and it says so with since when", async () => {
    start(base());
    await places(projects(), [HERE, ROG]); // reached once: that is since when it is away
    start(base(), "unavailable"); // the window may still hold its terminals
    const seen = await places(projects(), [HERE, ROG]);
    same(seen.numbers, 3);
    expect(seen.names).not.toContain("cmd-p2.ss1.sh1.t2");
    expect(seen.panel.join("|")).toMatch(/NOT HEARD FROM SINCE/);
    // Nothing says whether its agents run: they are named with the machine, never as asleep or stopped.
    expect(seen.panel).toContain("ROG · 1 NOT COUNTED");
    const crew = lib.crewNow(projects());
    expect(crew.away[0].rows.map((r: Any) => r.a.name)).toEqual([
      "cmd-p2.ss1.sh1.t2",
    ]);
    expect(crew.asleep.map((r: Any) => r.a.name)).toEqual([
      "cmd-p1.ss1.sh1.t9",
    ]);
    expect(seen.tab.away[0].rows).toHaveLength(1);
    expect(
      seen.tree.rows.some(
        (r: Any) =>
          /^Not heard from$/.test(r.label) && /^since /.test(r.right.sub),
      ),
    ).toBe(true);
  });

  it("an agent started by hand is in no count, as `agent ls` leaves it out", async () => {
    const terms: Term[] = [
      ...base(),
      { address: "t70", name: "mine", state: "live", status: "working" },
    ];
    start(terms);
    expect(working(await agentLs(terms))).not.toContain("mine");
    same((await places(projects(), [HERE, ROG])).numbers, 4);
  });

  it("agrees with agent ls's own state word for every kind of terminal", async () => {
    const terms = [
      ...base(),
      agent("t20", "a", "blocked"),
      agent("t21", "b", "error"),
      agent("t22", "c", "done"),
      agent("t23", "d", undefined, {}, { argv: ["pwsh.exe", "-NoExit"] }),
    ];
    const ls = await agentLs(terms);
    for (const t of terms) {
      const want = ls.find((a) => a.address === t.address)?.state ?? "exited";
      // "lost" (only a shell is left) is agent ls's "exited" with agent_missing.
      const is = crewMod.terminalState(t).replace("lost", "exited");
      expect(`${t.address} ${is}`).toBe(`${t.address} ${want}`);
    }
  });

  it("a Commander and its Fighter on one Task are two agents, each under its own name", async () => {
    const terms = [
      ...base(),
      agent("t30", "ftr-search", "working", {
        ...of("P1.SS1.SH1.T1"),
        "fleet.role": "fighter",
      }),
    ];
    start(terms);
    const seen = await places(projects(), [HERE, ROG]);
    same(seen.numbers, 5);
    expect([...seen.names].sort()).toEqual(working(await agentLs(terms)));
  });

  it("the First Mate's row without an address is still drawn and counted once on the map", async () => {
    start(base());
    const P = projects();
    delete P[0].agents[0].address;
    same((await places(P, [HERE, ROG])).numbers, 4);
    const drawn = map
      .mapShipFacts(P)
      .all.filter((f: Any) => f.a.name === "first-mate");
    expect(drawn).toHaveLength(1);
  });

  it("since when an agent is stopped is said only when this window saw it end, else its last word", async () => {
    start(base());
    await Bun.sleep(1);
    G.__fvLastAll.list = projects();
    lib.crewBrief(); // the look it takes every second
    const gone = base().filter((t) => t.address !== "t2");
    start(gone);
    await Bun.sleep(1);
    const P = projects();
    P[0].agents[1].at = "2026-12-20T10:00:00Z";
    const of1 = (name: string) =>
      lib.crewNow(P).ended.find((r: Any) => r.a.name === name);
    expect(lib.offText(of1("cmd-p1.ss1.sh1.t1"))).toMatch(/^Ended since /);
    G.__fvCrewSeen.clear();
    await Bun.sleep(1);
    expect(lib.offText(of1("cmd-p1.ss1.sh1.t1"))).toMatch(
      /^Ended · last word /,
    );
  });

  it("agents of a machine this core does not reach come from the store, once", () => {
    const p = project("box", [row("box/t1", "cmd-x", "P9.SS1.SH1.T1")]);
    const crew = crewMod.crewOf({
      rows: [
        { p, a: p.agents[0] },
        { p, a: p.agents[0] },
      ],
      terminals: base(),
      covers: (m: string | null) => m !== "box",
      live: () => ({ status: "working", address: "box/t1" }),
    });
    expect(crew.working.filter((r: Any) => r.machine === "box")).toHaveLength(
      1,
    );
  });
});
