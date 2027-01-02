// Task P30.SS1.SH1.T63, after its second review: one table of words for what an agent does, in the window and in
// `fleetctl agent ls`; a Task in progress says "working" only while an agent works on it; an agent known from the store alone
// works only with a live sign under a minute old; two projects with the same Task name; and one test for each count that a
// wrong line could change without any test failing.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runAgentCommand } from "../src/agent-cli.ts";
import { AGENT_WORDS, agentWord } from "../src/agent-words.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  resetSharedStore,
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
const map = await load("mapview.js");
const model = await load("tasksmodel.js");
const chat = await load("chat.js");
const side = await load("sidebar.js");
const status = await load("status.js");
const topo = await load("topologyview.js");
const agentsview = await load("agentsview.js");
const toolbar = await load("toolbar.js");
const dash = await load("dashboard.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
const MIN = 60_000;

const terminal = (
  address: string,
  name: string,
  word: string | undefined,
  task: string,
  dock = "Harbor",
  labels: Record<string, string> = {},
): Any => ({
  address,
  name,
  state: "live",
  cwd: "/w",
  argv: ["claude"],
  ...(word ? { status: word } : {}),
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "commander",
    "fleet.task": task,
    "fleet.spacedock": dock,
    ...labels,
  },
});
const row = (address: string, name: string, task: string, more = {}) => ({
  name,
  address,
  task,
  commander: true,
  role: "commander",
  class: "claude-code",
  ...more,
});
const project = (
  fleet: string,
  agents: Any[],
  tasks: [string, string][],
  more = {},
): Any => {
  const items = tasks.map(([id, st]) => ({
    id,
    level: "task",
    title: `Work ${id}`,
    status: st,
  }));
  return {
    name: "Harbor",
    slug: `${fleet}:Harbor`,
    fleet,
    local: fleet === "local",
    path: "/w",
    agents,
    tasks: items,
    planItems: items,
    planAt: "2026-12-25T09:00:00Z",
    machines: [],
    ...more,
  };
};
const HERE: [string, string][] = [
  ["T1", "doing"],
  ["T2", "doing"],
  ["T3", "review"],
  ["T4", "doing"],
  ["T5", "doing"],
];
/** Here: one works, one is idle, one is idle with its work done, one sleeps, one ended; on box-b: one works. */
const terms = () => [
  terminal("t1", "cmd-t1", "working", "T1"),
  terminal("t2", "cmd-t2", "idle", "T2"),
  terminal("t3", "cmd-t3", "idle", "T3"),
  terminal("box-b/t1", "cmd-b1", "working", "B1"),
];
const projects = (): Any[] => [
  project(
    "local",
    [
      row("t1", "cmd-t1", "T1"),
      row("t2", "cmd-t2", "T2"),
      row("t3", "cmd-t3", "T3"),
      row("t4", "cmd-t4", "T4", {
        asleep: true,
        asleepSince: "2026-12-21T10:00:00Z",
      }),
      row("t5", "cmd-t5", "T5"),
    ],
    HERE,
  ),
  project("box-b", [row("box-b/t1", "cmd-b1", "B1")], [["B1", "doing"]]),
];
async function show(
  P: Any[],
  list: Any[] = terms(),
  machines: Any[] = [{ name: "box-b", layout: "ready" }],
) {
  setRecordElements(true);
  setTerminalsList(list);
  setMachinesList(machines);
  await Bun.sleep(1);
  G.__fvLastAll.list = P;
  return P;
}
const cut = [{ name: "box-b", layout: "unavailable" }];
const names = (l: Any[]) => l.map((r) => r.name ?? r.a.name).sort();
const said = (el: unknown) => allText(el as Any).join("|");

afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setMachinesList([]);
  G.__fvLastAll.list = [];
  G.__fvCrewSeen.clear();
});
afterAll(() => resetSharedStore());

/** `fleetctl agent ls`, by the real command: the STATE column by name. */
async function lsWords(list: Any[]) {
  const out: string[] = [];
  const session = {
    request: async (method: string) =>
      method === "hello"
        ? { generation: 1, core: {}, features: [], methods: [] }
        : method === "terminal.list"
          ? {
              terminals: list.map(({ status: word, ...t }) => ({
                ...t,
                ...(word ? { status: { state: word } } : {}),
              })),
            }
          : {},
    close: () => {},
  } as unknown as HcSession;
  const code = await runAgentCommand(["ls"], {
    out: (l) => out.push(l),
    err: (l) => out.push(l),
    connect: async () => session,
    asleep: () => [],
  });
  expect(code).toBe(0);
  const at = (out[0] as string).indexOf("STATE");
  const end = (out[0] as string).indexOf("REPORT");
  const col = (l: string) => l.slice(at, end).trim();
  return Object.fromEntries(
    out.slice(1).map((l) => [l.split(/\s+/)[1], col(l)]),
  );
}

describe("one table of words", () => {
  it("the window's table and rule are fleetctl's, for every state and Task status", () => {
    expect(crewMod.AGENT_WORDS).toEqual(AGENT_WORDS);
    for (const s of [
      "working",
      "idle",
      "done",
      "blocked",
      "starting",
      "error",
      "unknown",
      "asleep",
      "exited",
      "",
      null,
    ])
      for (const t of [null, "todo", "doing", "review", "done"] as const)
        expect(`${s} ${t} ${crewMod.agentWord(s, t)}`).toBe(
          `${s} ${t} ${agentWord(s, t)}`,
        );
    // Whatever was reported, a terminal that works is working.
    expect(agentWord("working", "review")).toBe("working");
    expect(agentWord("idle", "review")).toBe("finished");
    expect(agentWord("idle", "doing")).toBe("waiting");
    // A turn that ended is no finished Task.
    expect(agentWord("done", "doing")).toBe("waiting");
    expect(agentWord("done")).toBe("waiting");
    expect(agentWord("done", "review")).toBe("finished");
  });

  it("agent ls and every page say the same word of the same agent", async () => {
    const list = [
      ...terms(),
      terminal("t6", "cmd-t6", "blocked", "T6"),
      terminal("t7", "cmd-t7", undefined, "T7"),
      terminal("t8", "cmd-t8", "done", "T8"),
    ];
    const P = await show(projects(), list);
    const ls = await lsWords(list);
    // agent ls reads the plan in the agent's folder; this one has none, so the Task in review is the window's to know.
    expect(ls).toEqual({
      "cmd-t1": "working",
      "cmd-t2": "waiting for orders",
      "cmd-t3": "waiting for orders",
      "cmd-b1": "working",
      "cmd-t6": "asks a question",
      "cmd-t7": "starting",
      "cmd-t8": "waiting for orders",
    });
    const want = { ...ls, "cmd-t3": "finished" };
    const of = (l: Any[], w: (r: Any) => string) =>
      Object.fromEntries(l.map((r) => [r.name ?? r.a.name, w(r)]));
    const crew = lib.crewNow(P);
    expect(of(crew.running, (r) => lib.AGENT_WORDS[r.word])).toEqual(want);
    // The Tasks page.
    const page = model.livePage(P, { crew });
    expect(of(page.agents, (a) => a.state)).toEqual(want);
    // The project's Agents tab.
    const tab = agentsview.projectAgents({}, P[0]);
    expect(of(tab.on, (f) => f.status.toLowerCase())).toEqual(want);
    // The map's ships.
    const ships = lib.fleetShips(P).filter((s: Any) => s.live);
    expect(of(ships, (s) => lib.AGENT_WORDS[s.word])).toEqual(want);
    // The topology tree.
    const fleets = lib.topologyWithCrew(
      ["local", "box-b"].map((name) => ({
        name,
        local: name === "local",
        reachable: true,
        counts: {},
        spacedocks: [],
      })),
    );
    const rows = topo
      .topologyRows(fleets)
      .filter((r: Any) => r.kind === "agent");
    expect(of(rows, (r) => r.note)).toEqual(want);
    // An agent's own page and pill.
    for (const a of P[0].agents.slice(0, 3))
      expect(lib.stateText(P[0], a).toLowerCase()).toBe(
        want[a.name as keyof typeof want] as string,
      );
    expect(lib.stateText(P[0], P[0].agents[3])).toBe("Asleep");
    expect(lib.stateText(P[0], P[0].agents[4])).toBe("Ended");
  });

  it("no page keeps a word of its own for an agent's state", async () => {
    for (const file of [
      "agentsview",
      "dashboard",
      "lcars",
      "lib",
      "mapview",
      "projectsmodel",
      "sidebar",
      "taskpanel",
      "tasksmodel",
      "toolbar",
      "workspace",
    ]) {
      const src = await Bun.file(
        join(import.meta.dir, "..", "mods", "fleet-view", `${file}.js`),
      ).text();
      const code = src.replace(/^\s*(?:\/\/|\*).*$/gm, "");
      const own = code.match(
        /"STANDING BY"|[Ss]tood down|"Not running"|(?<!stop: |stop" \? )"Stopped"|"Waiting for you"|"stopped with an error"|Waiting for your orders/g,
      );
      expect([file, ...(own ?? [])]).toEqual([file]);
    }
  });

  it("the figures under the Dashboard's tile and on the map go by the same words", async () => {
    const P = await show(projects());
    expect(lib.shipCounts(P)).toMatchObject({
      working: 2,
      waiting: 1,
      review: 1,
      stopped: 1, // the one that sleeps; the one that ended is in no count
    });
    const at = (n: string) =>
      map.mapShipFacts(P).all.find((f: Any) => f.a.name === n);
    expect(at("cmd-t2").zone).toBe("waiting");
    expect(at("cmd-t3").zone).toBe("review");
  });
});

describe("a Task in progress", () => {
  it("says working only while its agent works, else what it waits for", async () => {
    let P = await show(projects());
    const states = () => {
      const crew = lib.crewNow(P);
      const { repos } = model.livePage(P, { crew });
      const on = model.crewRows(crew, repos);
      const off = model.crewOffRows(crew, repos);
      return Object.fromEntries(
        model
          .taskRows(repos)
          .map((x: Any) => [x.id, model.taskNow(x, on, off)]),
      );
    };
    expect(states()).toEqual({
      T1: "working",
      T2: "started, its agent is waiting for orders",
      T3: "in review",
      T4: "started, its agent is asleep",
      T5: "started, no agent",
      B1: "working",
    });
    lib.crewBrief(); // the look the window takes every second
    P = await show(
      P,
      terms().filter((t) => !t.address.startsWith("box-b/")),
      cut,
    );
    expect(states().B1).toMatch(/^started, its agent was last seen working /);
  });
});

describe("a live sign that is too old", () => {
  // box-c hangs behind another machine: this window's core does not list its terminals.
  const byHand = {
    address: "t50",
    name: "mine",
    state: "live",
    status: "idle",
  };
  const far = (seenAt: number | null, state = "working") =>
    project("box-c", [row("box-c/t1", "cmd-c1", "C1")], [["C1", "doing"]], {
      liveAgents: { "cmd-c1": { status: state, fleet: "box-c", seenAt } },
    });

  it("an agent only the store knows works with a sign under 60 s old", async () => {
    const P = await show([far(Date.now() - 50_000)], [byHand]);
    expect(names(lib.crewNow(P).working)).toEqual(["cmd-c1"]);
  });

  it("over 60 s it is last seen working, with its age, and in no count", async () => {
    const P = await show([far(Date.now() - 3 * MIN - 1000)], [byHand]);
    const crew = lib.crewNow(P);
    expect(crew.running).toEqual([]);
    expect(crew.asleep).toEqual([]); // nothing says it ended
    expect(crew.away).toHaveLength(1);
    expect(crew.away[0]).toMatchObject({ machine: "box-c", old: true });
    expect(lib.seenText(crew.away[0].rows[0])).toBe(
      "last seen working 3 min ago",
    );
    expect(lib.stateText(P[0], P[0].agents[0])).toBe(
      "Last seen working 3 min ago",
    );
    expect(lib.runningAgents(P)).toEqual({ running: 0, working: 0 });
    expect(lib.shipCounts(P)).toMatchObject({ working: 0, unheard: 1 });
    // The machine itself is heard from: no page calls it cut off.
    expect(lib.awayText("box-c")).toBe("");
  });

  it("one with no sign at all is not counted either", async () => {
    const P = await show([far(null)], [byHand]);
    expect(lib.runningAgents(P).working).toBe(0);
    expect(lib.seenText(lib.crewNow(P).away[0].rows[0])).toBe(
      "last seen working",
    );
  });

  it("the same before the terminal list is read", async () => {
    for (const [age, n] of [
      [30_000, 1],
      [4 * MIN, 0],
    ] as const) {
      const p = far(Date.now() - age);
      const P = await show([p], []);
      expect(lib.runningAgents(P).working).toBe(n);
    }
  });

  it("the sign is the last pass of the machine's watcher, as the store holds it", async () => {
    const key = "box-c._.machine";
    const values = G.__fvLive.values;
    const real = values.get.bind(values);
    for (const [age, n] of [
      [20_000, 1],
      [5 * MIN, 0],
    ] as const) {
      values.get = (bucket: string, k: string) =>
        bucket === "fleet" && k === key
          ? {
              watcher: { lastPassAt: new Date(Date.now() - age).toISOString() },
            }
          : real(bucket, k);
      try {
        const p = far(null);
        delete p.liveAgents["cmd-c1"].seenAt;
        const P = await show([p], [byHand]);
        expect(lib.runningAgents(P).working).toBe(n);
      } finally {
        values.get = real;
      }
    }
  });
});

describe("two projects with a Task of the same name", () => {
  const two = () => [
    project("box-b", [row("box-b/t1", "cmd-b1", "B1")], [["B1", "doing"]]),
    project("box-b", [row("box-b/t2", "cmd-b1", "B1")], [["B1", "doing"]], {
      name: "Quay",
      slug: "box-b:Quay",
    }),
  ];
  const both = () => [
    terminal("t1", "cmd-t1", "working", "T1"),
    terminal("box-b/t1", "cmd-b1", "working", "B1"),
    terminal("box-b/t2", "cmd-b1", "working", "B1", "Quay"),
  ];
  it("are two agents, running and on a machine cut off", async () => {
    let P = await show(two(), both());
    expect(names(lib.crewNow(P).working)).toEqual([
      "cmd-b1",
      "cmd-b1",
      "cmd-t1",
    ]);
    lib.crewBrief();
    P = await show(P, both().slice(0, 1), cut);
    const lost = lib.crewNow(P).away[0].rows;
    expect(lost.map((r: Any) => r.p.name).sort()).toEqual(["Harbor", "Quay"]);
    expect(lib.shipCounts(P).unheard).toBe(2);
  });
  it("the First Mate stays one, whichever project lists it", () => {
    const k = (p: string) =>
      crewMod.agentKey("box-b", { name: p }, "first-mate");
    expect(k("Harbor")).toBe(k("First Mate"));
  });
});

describe("one test for each count", () => {
  const explorer = (P: Any[], sec: string) =>
    Object.assign(new side.Sidebar(), {
      projects: P,
      q: "",
      expanded: new Set([P[0].slug]),
      isOpen: (k: string) => /\/agents$|\/asleep$/.test(k),
    }).build(theme, {}, sec);

  it("sidebar.js: a project's row counts the agents that work in that copy alone", async () => {
    const P = await show(projects());
    const at = (slug: string) =>
      explorer(P, "projects").rows.find((r: Any) => r.key === `p:${slug}`);
    expect(at("local:Harbor").right.tip).toContain("1 working");
    expect(at("box-b:Harbor").right.tip).toContain("1 working");
    const Q = await show(
      P,
      terms().filter((t) => t.address !== "t1"),
    );
    const own = explorer(Q, "projects").rows.find(
      (r: Any) => r.key === "p:local:Harbor",
    );
    expect(own.right.tip).not.toContain("1 working");
  });

  it("sidebar.js: the agents under a project are the crew's, one no project lists yet among them", async () => {
    const list = [...terms(), terminal("t6", "cmd-t6", "working", "T6")];
    const P = projects();
    // One asleep in the other machine's copy is under this one too: the whole project (P39.SS2.SH2.T8).
    P[1].agents.push(
      row("box-b/t9", "cmd-b9", "B9", {
        asleep: true,
        asleepSince: "2026-12-21T10:00:00Z",
      }),
    );
    await show(P, list);
    const rows = explorer(P, "projects").rows;
    const under = (key: string) => rows.find((r: Any) => r.key === key);
    expect(under("p:local:Harbor/agents").right.count).toBe(
      lib.crewOfProject(P[0], P).working.length,
    );
    expect(under("p:local:Harbor/agents").right.count).toBe(3);
    expect(under("p:local:Harbor/agents/asleep").right.count).toBe(2);
    const listed = rows
      .filter((r: Any) => r.parent === "p:local:Harbor/agents" && !r.group)
      .map((r: Any) => r.label);
    // cmd-t3 has finished: it is in the folded group of its own (task P32.SS1.SH2.T51).
    expect(listed.sort()).toEqual(["cmd-b1", "cmd-t1", "cmd-t2", "cmd-t6"]);
    expect(under("p:local:Harbor/agents/finished").right.count).toBe(1);
  });

  it("status.js: working in the open project counts every machine's copy", async () => {
    const P = await show(projects());
    sharedStore.set("mp.project", P[0].slug);
    const bar = Object.assign(new status.Status(), {
      machines: [],
      machinesRead: true,
      projects: P,
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    // A number another page kept is not used: it can be a step behind.
    sharedStore.set("mp.mapCounts", { waiting: 9, at: Date.now() });
    const items = bar.items({ dim: "", accent: "" });
    const wait = items.find((i: Any) => i.id === "wait");
    expect(wait.text).toBe("1 waiting for orders");
    const work = items.find((i: Any) => i.id === "work");
    expect(work.text).toBe("2 working in Harbor");
  });

  it("agentsview.js: the Agents tab's line says how many work, wait, finished and sleep", async () => {
    const P = await show(projects());
    const text = said(
      agentsview.agentsTab(
        { width: 1300, navMark: (el: unknown) => el },
        theme,
        P[0],
      ),
    );
    expect(text).toContain(
      "2 working · 1 waiting for orders · 1 finished · 1 asleep",
    );
  });

  it("lib.js: a project's agents are those that run, not those that sleep or work", async () => {
    const P = await show(projects());
    expect(lib.agentsText(P[0])).toBe("4 agents");
    const Q = await show(P, terms().slice(0, 1));
    expect(lib.agentsText(Q[0])).toBe("1 agent");
  });

  it("crew.js: a watcher's terminal, a shell and an ended one are no agents", () => {
    const is = (t: Any) => crewMod.isAgentTerminal(t);
    expect(is(terminal("t1", "a", "working", "T1"))).toBe(true);
    expect(
      is(
        terminal("t1", "w", "working", "T1", "Harbor", {
          "fleet.role": "watcher",
        }),
      ),
    ).toBe(false);
    expect(is({ ...terminal("t1", "a", "working", "T1"), labels: {} })).toBe(
      false,
    );
    expect(
      is({ ...terminal("t1", "a", "working", "T1"), state: "finished" }),
    ).toBe(false);
  });

  it("lib.js liveAgent: an agent of a machine cut off is not live, though its terminal is still listed", async () => {
    let P = await show(projects());
    expect(lib.liveAgent(P[1], "cmd-b1")?.status).toBe("working");
    P = await show(P, terms(), cut);
    expect(lib.liveAgent(P[1], "cmd-b1")).toBeNull();
  });

  it("lib.js: what only a project's row says reaches every count within about a second", async () => {
    const P = await show(projects());
    expect(names(lib.crewNow(P).ended)).toEqual(["cmd-t5"]);
    P[0].agents[4].ended = true; // the store said so meanwhile; no terminal moved
    await Bun.sleep(1100);
    expect(names(lib.crewNow(P).ended)).toEqual([]);
  });
});

describe("the chat strip", () => {
  it("has no agent of a machine cut off, unless its box is on show", async () => {
    let P = await show(projects());
    expect(chat.stripAgents(P[1], [])).toContain("cmd-b1");
    lib.crewBrief();
    P = await show(P, terms(), cut);
    expect(chat.stripAgents(P[1], [])).not.toContain("cmd-b1");
    expect(chat.stripAgents(P[1], [], "cmd-b1")).toContain("cmd-b1");
    // One that no project listed, known by its messages alone, goes with its machine too.
    const helper = {
      ...terminal("box-b/t2", "helper", "working", ""),
      labels: { "fleet.class": "codex", "fleet.spacedock": "Harbor" },
    };
    const wrote = [{ type: "message", from: "helper", to: "ty", text: "x" }];
    await show(P, [...terms(), helper]);
    lib.crewBrief();
    expect(chat.stripAgents(P[1], wrote)).toContain("helper");
    await show(P, [...terms(), helper], cut);
    expect(chat.stripAgents(P[1], wrote)).not.toContain("helper");
  });

  it("the header never holds two pills: the First Mate's conversation shows its own alone", async () => {
    const src = await Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "chat.js"),
    ).text();
    expect(src).toContain("Boolean(fLabel) && !this.fmTo, (el)");
  });
});

describe("the third review", () => {
  it("no word stands for two things an agent does", () => {
    const words = {
      working: "working",
      idle: "waiting for orders",
      blocked: "asks a question",
      error: "stopped on an error",
      starting: "starting",
      lost: "stopped responding",
      unknown: "stopped responding",
      exited: "ended",
      asleep: "asleep",
    };
    for (const [s, w] of Object.entries(words))
      expect(`${s}: ${AGENT_WORDS[agentWord(s, "doing")]}`).toBe(`${s}: ${w}`);
    const all = Object.values(AGENT_WORDS);
    expect(new Set(all).size).toBe(all.length);
    expect(crewMod.doesText("asks")).toBe("asks a question");
    expect(crewMod.doesText("waiting")).toBe("is waiting for orders");
  });

  it("each state is counted in its own figure, only working ones as working, and an ended one in none", async () => {
    const lost = {
      ...terminal("t5", "cmd-t5", undefined, "T5"),
      argv: ["pwsh.exe", "-NoExit"],
    };
    const list = [
      ...terms(),
      terminal("t6", "cmd-t6", "blocked", "T6"),
      terminal("t7", "cmd-t7", undefined, "T7"),
      terminal("t8", "cmd-t8", "error", "T8"),
      lost,
    ];
    const P = await show(projects(), list);
    expect(lib.shipCounts(P)).toEqual({
      working: 2,
      waiting: 1,
      asks: 1,
      error: 1,
      starting: 1,
      silent: 0,
      review: 1,
      stopped: 1,
      unheard: 0,
    });
    expect(lib.otherCounts(lib.shipCounts(P))).toEqual([
      "1 asks a question",
      "1 stopped on an error",
      "1 starting",
    ]);
    // Its program is gone and a shell is left: it is listed as such, with the ended ones.
    const crew = lib.crewNow(P);
    expect(crew.ended.map((r: Any) => [r.a.name, r.word])).toEqual([
      ["cmd-t5", "silent"],
    ]);
    expect(lib.stateText(P[0], P[0].agents[4])).toBe("Stopped responding");
    expect(lib.crewBrief().said.asleep).toBe(1);
  });

  it("the map says that a Task is blocked and waits on the owner", async () => {
    const P = projects();
    for (const l of [P[0].tasks, P[0].planItems])
      for (const x of l)
        if (x.id === "T2")
          Object.assign(x, { status: "blocked", agent: "cmd-t2" });
    await show(P);
    const f = map.mapShipFacts(P).all.find((x: Any) => x.a.name === "cmd-t2");
    expect(f.state).toBe("blocked");
    expect(map.says(f)).toBe("Waiting for orders · Task blocked");
    const other = map
      .mapShipFacts(P)
      .all.find((x: Any) => x.a.name === "cmd-t1");
    expect(map.says(other)).toBe("Working");
  });

  it("an agent reached through a relay stays in every list with last seen and the age, and in no count", async () => {
    const p = project(
      "box-c",
      [row("box-c/t1", "cmd-c1", "C1")],
      [["C1", "doing"]],
      {
        liveAgents: {
          "cmd-c1": {
            status: "working",
            fleet: "box-c",
            seenAt: Date.now() - 3 * MIN - 1000,
          },
        },
      },
    );
    const P = await show([p], [terminal("t1", "cmd-t1", "working", "T1")]);
    const says = "Last seen working 3 min ago";
    expect(lib.runningAgents(P).working).toBe(1);
    expect(lib.shipCounts(P)).toMatchObject({ working: 1, unheard: 1 });
    const tab = agentsview.projectAgents({}, P[0]);
    expect(tab.seen.map((f: Any) => [f.a.name, f.status])).toEqual([
      ["cmd-c1", says],
    ]);
    expect([tab.away, tab.ended, tab.asleep]).toEqual([[], [], []]);
    const ship = map
      .mapShipFacts(P)
      .all.find((x: Any) => x.a.name === "cmd-c1");
    expect(map.says(ship)).toBe(says);
    expect(ship.works).toBe(false);
    const tree = Object.assign(new side.Sidebar(), {
      projects: P,
      q: "",
      expanded: new Set(),
      isOpen: () => false,
    }).build(theme, {}, "agents");
    const at = tree.rows.find((r: Any) => r.label === "cmd-c1");
    expect(at.right.tip).toContain(says);
    expect(
      tree.rows.find((r: Any) => r.key === at.parent).right.count,
    ).toBeNull();
    expect(chat.stripAgents(P[0], [])).toContain("cmd-c1");
    const fleets = lib.topologyWithCrew([
      {
        name: "box-c",
        local: false,
        reachable: true,
        counts: {},
        spacedocks: [],
      },
    ]);
    const node = topo
      .topologyRows(fleets)
      .find((r: Any) => r.name === "cmd-c1");
    expect(node.note).toBe(says.toLowerCase());
    expect(fleets[0].counts.commanders).toBe(0);
  });

  it("the map's header line has the counts before the map has drawn", async () => {
    await show(projects());
    sharedStore.delete("mp.mapSub");
    expect(toolbar.mapSub()).toBe("2 working · 1 waiting for orders");
    sharedStore.set(
      "mp.mapSub",
      "9 working · 9 waiting for orders · 1 Task blocked",
    );
    expect(toolbar.mapSub()).toBe(
      "2 working · 1 waiting for orders · 1 Task blocked",
    );
    sharedStore.delete("mp.mapSub");
  });

  it("the Dashboard's machines tile and the status bar say the same of a degraded machine", async () => {
    const P = await show(projects());
    const machines = [{ name: "box-b", fleet: "box-b" }];
    const bar = Object.assign(new status.Status(), {
      machines,
      machinesRead: true,
      projects: P,
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    const full = {
      ok: true,
      cpu: 5,
      ram: 99,
      disk: 99,
      memTotal: 1,
      memUsed: 1,
      diskTotal: 1,
      diskUsed: 1,
    };
    for (const stats of [{}, { "box-b": full }]) {
      sharedStore.set("mp.vmstats", stats);
      const n = lib.machineCount(machines, stats).degraded.length;
      const text = bar
        .items({ dim: "", accent: "" })
        .find((i: Any) => i.id === "vms").text;
      const tile = dash.machinesTile(machines, theme);
      expect(/(\d+) degraded/.exec(text)?.[1] ?? "0").toBe(String(n));
      expect(/(\d+) degraded/.exec(tile.sub)?.[1] ?? "0").toBe(String(n));
      expect(text).toStartWith(tile.value);
    }
    // Each machine's answer is shared as it comes, not when the whole round is in.
    const src = await Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "status.js"),
    ).text();
    expect(src).not.toMatch(/left === 0\)[^\n]*setSharedIf/);
    sharedStore.delete("mp.vmstats");
  });

  it("the chat's text keeps a readable width while its column slides open", async () => {
    const src = await Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "chat.js"),
    ).text();
    expect(src).toMatch(/id\("mp-chat-body"\)\.flex_1\(\)\.min_w\(240\)/);
  });
});
