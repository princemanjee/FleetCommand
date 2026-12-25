// Task P30.SS1.SH1.T63, after its first review: the lists that still made their own answer. The Tasks page's running agents, the
// Projects page, the Map's Mothball Yard and the Dashboard's "stood down", the agents of a machine that was cut off, the chat
// strip, and the counts of machines and spacedocks; then the four files whose change no test held.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
const map = await load("mapview.js");
const model = await load("tasksmodel.js");
const cards = await load("projectsmodel.js");
const chat = await load("chat.js");
const side = await load("sidebar.js");
const bar = await load("toolbar.js");
const work = await load("workspace.js");
const pages = await load("livepages.js");
const starts = await load("livestart.js");
const sel = await load("fleetsel.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
const DAY = 86_400_000;

const terminal = (
  address: string,
  name: string,
  status: string,
  task: string,
) => ({
  address,
  name,
  state: "live",
  cwd: "/w",
  argv: ["claude"],
  status,
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "commander",
    "fleet.task": task,
    "fleet.spacedock": "Harbor",
  },
});
const row = (address: string, name: string, task: string, more = {}) => ({
  name,
  address,
  task,
  commander: true,
  role: "commander",
  class: "claude-code",
  liveStatus: "working", // what the store last held, whatever became of it
  ...more,
});
const asleep = (days: number) => ({
  asleep: true,
  liveStatus: null,
  asleepSince: new Date(Date.now() - days * DAY).toISOString(),
});
const plan = (ids: string[]) =>
  ids.map((id) => ({
    id,
    level: "task",
    title: `Work ${id}`,
    status: "doing",
  }));
const project = (fleet: string, agents: Any[], ids: string[]) => ({
  name: "Harbor",
  slug: `${fleet}:Harbor`,
  fleet,
  local: fleet === "local",
  path: "/w",
  agents,
  tasks: [],
  planItems: plan(ids),
  planAt: "2026-12-25T09:00:00Z",
  machines: [],
  liveAgents: Object.fromEntries(
    agents.map((a) => [a.name, { status: "working" }]),
  ),
});

/** Here: one works, one is idle, one sleeps, one stopped. On box-b: two work, one of them in no project yet, one sleeps. */
const terms = () => [
  terminal("t1", "cmd-a1", "working", "P1.SS1.SH1.T1"),
  terminal("t2", "cmd-a2", "idle", "P1.SS1.SH1.T2"),
  terminal("box-b/t1", "cmd-b1", "working", "P2.SS1.SH1.T1"),
  terminal("box-b/t2", "cmd-b3", "working", "P2.SS1.SH1.T3"),
];
const projects = (): Any[] => [
  project(
    "local",
    [
      row("t1", "cmd-a1", "P1.SS1.SH1.T1"),
      row("t2", "cmd-a2", "P1.SS1.SH1.T2"),
      row("t8", "cmd-a8", "P1.SS1.SH1.T8", asleep(3)),
      row("t9", "cmd-a9", "P1.SS1.SH1.T9"),
    ],
    ["P1.SS1.SH1.T1", "P1.SS1.SH1.T2", "P1.SS1.SH1.T8", "P1.SS1.SH1.T9"],
  ),
  project(
    "box-b",
    [
      row("box-b/t1", "cmd-b1", "P2.SS1.SH1.T1"),
      row("box-b/t7", "cmd-b7", "P2.SS1.SH1.T7", asleep(4)),
    ],
    ["P2.SS1.SH1.T1", "P2.SS1.SH1.T3", "P2.SS1.SH1.T7"],
  ),
];

/** The window with both machines heard from, looked at once as it does every second; then, asked, with box-b cut off. */
async function open({ cut = false } = {}) {
  setRecordElements(true);
  setTerminalsList(terms());
  setMachinesList([{ name: "box-b", layout: "ready" }]);
  await Bun.sleep(1);
  const P = projects();
  G.__fvLastAll.list = P;
  lib.crewBrief();
  if (cut) {
    // The core drops what it can no longer list.
    setTerminalsList(terms().filter((t) => !t.address.startsWith("box-b/")));
    setMachinesList([{ name: "box-b", layout: "unavailable" }]);
    await Bun.sleep(1);
    lib.crewBrief();
  }
  return P;
}
afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setMachinesList([]);
  G.__fvLastAll.list = [];
  G.__fvCrewSeen.clear();
});
afterAll(() => resetSharedStore());

const names = (l: Any[]) => l.map((r) => r.name ?? r.a.name).sort();

describe("P30.SS1.SH1.T63: the lists that still made their own answer", () => {
  it("the Tasks page's running agents are the crew's, one no project lists yet among them", async () => {
    const P = await open();
    const page = model.livePage(P, { crew: lib.crewNow(P) });
    expect(names(page.agents)).toEqual([
      "cmd-a1",
      "cmd-a2",
      "cmd-b1",
      "cmd-b3",
    ]);
    const b3 = page.agents.find((a: Any) => a.name === "cmd-b3");
    expect(b3).toMatchObject({ machine: "box-b", task: "P2.SS1.SH1.T3" });
  });

  it("a machine cut off: the Tasks page has none of its agents running", async () => {
    const P = await open({ cut: true });
    const page = model.livePage(P, { crew: lib.crewNow(P) });
    expect(names(page.agents)).toEqual(["cmd-a1", "cmd-a2"]);
  });

  it("a machine cut off: every agent that ran there is named and not counted, the unlisted one too", async () => {
    const P = await open({ cut: true });
    const crew = lib.crewNow(P);
    expect(crew.away).toHaveLength(1);
    expect(names(crew.away[0].rows)).toEqual(["cmd-b1", "cmd-b3"]);
    expect(lib.shipCounts(P).unheard).toBe(2);
    // One that ended while its machine was heard from is not among them later.
    setTerminalsList(terms().filter((t) => t.address !== "box-b/t2"));
    setMachinesList([{ name: "box-b", layout: "ready" }]);
    await Bun.sleep(1);
    lib.crewBrief();
    setTerminalsList(terms().filter((t) => !t.address.startsWith("box-b/")));
    setMachinesList([{ name: "box-b", layout: "unavailable" }]);
    await Bun.sleep(1);
    expect(names(lib.crewNow(P).away[0].rows)).toEqual(["cmd-b1"]);
  });

  it("the Map's Mothball Yard and the stood down figure are the crew's Asleep, cut off or not", async () => {
    for (const cut of [false, true]) {
      const P = await open({ cut });
      const crew = lib.crewNow(P);
      const facts = map.mapShipFacts(P);
      const yard = facts.all.filter((f: Any) => f.state === "stopped");
      expect(names(crew.asleep)).toEqual(["cmd-a8", "cmd-a9", "cmd-b7"]);
      expect(names(yard)).toEqual(names(crew.asleep));
      expect(lib.shipCounts(P).stopped).toBe(crew.asleep.length);
      expect(facts.all.filter((f: Any) => f.works)).toHaveLength(
        crew.working.length,
      );
      expect(names(facts.all)).not.toContain(cut ? "cmd-b1" : "nobody");
    }
  });

  it("an agent started by hand is neither running nor stood down", async () => {
    const P = await open();
    P[0].agents.push({ name: "mine", term: { address: "t50" } });
    setTerminalsList([
      ...terms(),
      { address: "t50", name: "mine", state: "live", status: "idle" },
    ] as Any[]);
    await Bun.sleep(1);
    const crew = lib.crewNow(P);
    expect(names([...crew.running, ...crew.asleep])).not.toContain("mine");
    expect(lib.shipCounts(P).stopped).toBe(crew.asleep.length);
  });

  it("the Projects page does not say a Commander works, or stopped, on a machine not heard from", () => {
    const dock = {
      name: "Harbor",
      machine: "box-b",
      plan: plan(["P2.SS1.SH1.T1"]),
      berths: [{ task: "P2.SS1.SH1.T1", state: "in-use" }],
      live: [],
      unheard: [
        {
          task: "P2.SS1.SH1.T1",
          name: "cmd-b1",
          text: "box-b is not heard from since 09:12",
        },
      ],
    };
    const card = cards.projectSummary(dock);
    expect(card.working).toEqual([]);
    expect(card.state).toBe("waiting");
    expect(card.other[0].text).toBe(
      "box-b is not heard from since 09:12: whether its Commander works is not known.",
    );
  });

  it("the Tasks page's rows made at each draw are the crew's: an ended agent is gone though the page was not read again", async () => {
    const P = await open();
    const { repos } = model.livePage(P, { crew: lib.crewNow(P) });
    expect(names(model.crewRows(lib.crewNow(P), repos))).toEqual([
      "cmd-a1",
      "cmd-a2",
      "cmd-b1",
      "cmd-b3",
    ]);
    setTerminalsList(terms().filter((t) => t.address !== "t1"));
    await Bun.sleep(1);
    expect(names(model.crewRows(lib.crewNow(P), repos))).toEqual([
      "cmd-a2",
      "cmd-b1",
      "cmd-b3",
    ]);
  });

  it("the Projects page has a Task under Working on only while its Commander works, not while it is idle", () => {
    const dock = (state: string) => ({
      name: "Harbor",
      machine: "local",
      plan: plan(["P1.SS1.SH1.T2"]),
      berths: [],
      live: [{ task: "P1.SS1.SH1.T2", name: "cmd-a2", state }],
    });
    const works = cards.projectSummary(dock("working"));
    expect(works.working).toHaveLength(1);
    expect(works.state).toBe("working");
    const idle = cards.projectSummary(dock("idle"));
    expect(idle.working).toEqual([]);
    expect(idle.state).toBe("waiting");
    expect(idle.other[0].text).toBe("Its Commander is waiting for orders.");
  });

  it("a card worked out before a change is right at the next draw: cut off, idle, ended and started again", () => {
    const ids = ["P2.SS1.SH1.T1", "P2.SS1.SH1.T3"];
    const runs = (state: string) =>
      ids.map((task) => ({ task, name: `cmd-${task}`, state }));
    const was = cards.projectSummary({
      name: "Harbor",
      machine: "local",
      copies: [{ machine: "box-b", reach: "in" }],
      plan: plan(ids),
      live: runs("working"),
    });
    expect(was.working).toHaveLength(2);
    expect(cards.cardNow(was, { live: runs("working") })).toBe(was);

    const text = "box-b is not heard from since 09:12";
    const cut = cards.cardNow(
      was,
      { live: [], unheard: ids.map((task) => ({ task, name: "x", text })) },
      (m: string) => (m === "box-b" ? "not heard from since 09:12" : ""),
    );
    expect(cut).toMatchObject({ working: [], state: "waiting" });
    expect(cut.headline).toBe("Waiting: Work P2.SS1.SH1.T1");
    expect(cut.other[0].text).toBe(
      `${text}: whether its Commander works is not known.`,
    );
    expect(cut.machines.map((m: Any) => m.reach)).toEqual([null, "offline"]);
    expect(cards.pageCounts([cut]).working).toBe(0);

    const idle = cards.cardNow(was, { live: runs("idle") });
    expect(idle.other[0].text).toBe("Its Commander is waiting for orders.");
    const ended = cards.cardNow(idle, { live: [] });
    expect(ended.other[0].text).toBe("In progress, but no Commander is on it.");
    const again = cards.cardNow(ended, { live: runs("working") });
    expect(again.state).toBe("working");
    expect(again.other).toEqual([]);
  });

  it("the word a page reads again on moves when an agent ends and when a machine is cut off", async () => {
    await open();
    const was = lib.crewSign();
    expect(lib.awayText("box-b")).toBe("");
    await open({ cut: true });
    expect(lib.crewSign()).not.toBe(was);
    expect(lib.awayText("box-b")).toMatch(/^not heard from since /);
  });

  it("the chat strip has no agent that ended; the box on show and a watcher's stay", async () => {
    const P = await open();
    const events = ["P1.SS1.SH1.T7", "watcher", "P1.SS1.SH1.T1"].map(
      (from, i) => ({
        type: "message",
        id: String(i),
        ts: "2026-12-25T09:00:00Z",
        from,
        to: "ty",
        text: "x",
      }),
    );
    const strip = chat.stripAgents(P[0], events);
    expect(strip).toContain("cmd-a1");
    expect(strip).toContain("watcher");
    expect(strip).not.toContain("P1.SS1.SH1.T7");
    expect(strip).not.toContain("cmd-a9");
    expect(chat.stripAgents(P[0], events, "P1.SS1.SH1.T7")).toContain(
      "P1.SS1.SH1.T7",
    );
  });

  it("the chat strip's dot is the crew's word, for an agent of another machine too", async () => {
    const dot = (P: Any, name: string) => chat.stripLive(P, [], name);
    let P = await open();
    expect(dot(P[0], "cmd-a1")?.status).toBe("working");
    expect(dot(P[0], "cmd-b1")?.status).toBe("working");
    expect(dot(P[0], "cmd-a9")).toBeNull();
    P = await open({ cut: true });
    expect(dot(P[0], "cmd-b1")).toBeNull();
  });

  it("the fleet selector's chip of a machine cut off is not a green one, before its list is read again", async () => {
    const was = G.__fvFleetList.choices,
      at = G.__fvFleetList.at;
    const chip = (value: string) => ({ value, label: value, reachable: true });
    G.__fvFleetList.choices = [
      { ...chip("local"), local: true },
      chip("box-b"),
    ];
    G.__fvFleetList.at = Date.now();
    try {
      const said = () => allText(sel.fleetBar(theme, null) as Any).join("|");
      await open();
      expect(said()).toBe("Fleet|local|box-b");
      await open({ cut: true });
      expect(said()).toBe("Fleet|local|box-b · unreachable");
    } finally {
      Object.assign(G.__fvFleetList, { choices: was, at });
    }
  });

  it("a list of projects says how many agents run, not how many rows are kept", async () => {
    const P = await open();
    expect(P[0].agents.length + P[1].agents.length).toBe(6);
    expect(lib.agentsText(P[0])).toBe("4 agents");
    for (const file of ["chat.js", "palette.js", "search.js"]) {
      const src = await Bun.file(
        join(import.meta.dir, "..", "mods", "fleet-view", file),
      ).text();
      expect(src).toContain("agentsText(");
      expect(src).not.toMatch(/agents[^`\n]{0,12}\.length\} agents`/);
    }
  });

  it("the explorer keeps its own spacedocks, without the loose ones", () => {
    const own = [{ slug: "a" }, { slug: "b", loose: true }];
    expect(side.spacedocksNow(own)).toEqual([{ slug: "a" }]);
  });
});

describe("P30.SS1.SH1.T63: files whose change no test held", () => {
  it("toolbar.js: the project's pill and the map's line say the crew's number at that draw", async () => {
    const P = await open();
    const header = Object.assign(new bar.Header(), {
      project: P[0],
      machines: [],
      secrets: [],
    });
    const text = () => allText(header.render({ ...cxOf() }) as Any).join("|");
    sharedStore.set("mp.view", {
      kind: "project",
      slug: P[0].slug,
      tab: "overview",
    });
    expect(text()).toContain("3 working"); // both machines' copies, as its Agents tab
    sharedStore.set("mp.view", { kind: "map" });
    sharedStore.set("mp.mapSub", "9 working · 7 waiting"); // the map's last draw
    expect(text()).toContain("3 working · 1 waiting");
  });

  it("workspace.js: the project's Agents figure is how many run and how many of them work", async () => {
    const P = await open();
    const ws = new work.Workspace();
    const text = allText(ws.kpis(theme, P[0]) as Any).join("|");
    expect(text).toContain("Agents|4|3 working");
  });

  it("livepages.js: a row says since when it sleeps, and that it is starting", () => {
    const at = "2026-12-21T14:20:00Z";
    expect(
      pages.liveAgentRow({ name: "a", asleep: true, sleptAt: at }, "box-b"),
    ).toMatchObject({ asleep: true, asleepSince: at });
    expect(
      pages.liveAgentRow({ name: "a", asleep: true, at }, "box-b").asleepSince,
    ).toBe(at);
    const now = Date.parse(at);
    const fresh = pages.liveAgentRow(
      { name: "a", task: "T1", dispatchedAt: at },
      "box-b",
      now + 1000,
    );
    expect(fresh).toMatchObject({ starting: true, ended: false });
  });

  it("livestart.js: a start or an end redraws at once and asks the store after 2 s and 6 s", async () => {
    let now = 0;
    const said = { working: 1 };
    const did: string[] = [];
    await starts.watchCrew({
      sleep: async (ms: number) => {
        now += ms;
      },
      alive: () => now <= 12_000,
      now: () => now,
      redraw: () => did.push(`draw ${now}`),
      ask: () => did.push(`ask ${now}`),
      brief: () => ({
        who: now < 3000 ? "a" : "a|b",
        all: now < 3000 ? "a:working" : now < 10_000 ? "ab" : "ab:idle",
        said,
      }),
    });
    expect(did).toEqual(["draw 3000", "ask 5000", "ask 9000", "draw 10000"]);
    expect(sharedStore.get("mp.crew")).toEqual(said);
    // And the window starts it, with the store's own poll.
    const src = await Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "livestart.js"),
    ).text();
    expect(src).toMatch(/spawn\(\(\) => watchCrew\(\{[^\n]*pollNow\(\)/);
  });
});

function cxOf(): Any {
  const cx: Any = {
    spawn: (f: Any) => void f(cx),
    notify: () => {},
    timer: {
      after: () => ({ cancel: () => {} }),
      every: () => ({ cancel: () => {} }),
    },
    theme: () => theme,
  };
  return cx;
}
