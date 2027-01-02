// Task P30.SS1.SH1.T62: a draw has about 50 ms, and the sidebar was cut off ("This view could not be re-rendered") because it
// worked the crew out for two lists of projects and went through every agent of the fleet again for each project, twice. These
// count how often that is done in one draw. They count work, not time, so a busy machine cannot fail them.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bigFleet, machineNames } from "./big-fleet.ts";
import {
  herdrReads,
  setMachinesList,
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
const side = await load("sidebar.js");
const dash = await load("dashboard.js");
const map = await load("mapview.js");
const agentsTab = await load("agentsview.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
let P: Any[] = [];
let T: Any[] = [];
let own: Any[] = []; // a page's own copy of the list, as each page's read gives it

/** The next draw, with one agent's state changed since the last: nothing kept from before may be used. */
let turn = 0;
async function nextTurn(): Promise<void> {
  turn++;
  setTerminalsList(
    T.map((x, i) =>
      i === 0 ? { ...x, status: turn % 2 ? "blocked" : "working" } : x,
    ),
  );
  await Bun.sleep(1);
}
const workOf = (draw: () => unknown) => {
  const was = lib.crewWork();
  draw();
  const now = lib.crewWork();
  return {
    crews: now.crews - was.crews,
    indexes: now.indexes - was.indexes,
  };
};

beforeEach(async () => {
  const fleet = bigFleet();
  P = fleet.projects;
  T = fleet.terminals;
  own = [...P];
  G.__fvLastAll.list = P;
  setMachinesList(
    machineNames.slice(1).map((name) => ({ name, layout: "ready" })),
  );
  await nextTurn();
});
afterEach(() => {
  setTerminalsList([]);
  setMachinesList([]);
  sharedStore.delete("mp.treeOpen");
  G.__fvLastAll.list = [];
  G.__fvCrewSeen.clear();
});

const sidebar = () => {
  const s = new side.Sidebar();
  Object.assign(s, {
    projects: own,
    machines: [],
    detail: {},
    expanded: new Set(P.map((p) => p.slug)),
    q: "",
  });
  sharedStore.set(
    "mp.treeOpen",
    P.map((p) => `p:${p.slug}/agents`),
  );
  return s;
};
const view = () => ({ kind: "project", slug: P[0].slug, tab: "overview" });

describe("P30.SS1.SH1.T62: the crew is worked out once in a draw", () => {
  it("the made-up fleet is a big one: 12 projects, 300 agents of which 40 run, 2,500 Tasks", () => {
    const crew = lib.crewNow(P);
    expect(P).toHaveLength(12);
    expect(P.flatMap((p) => p.agents)).toHaveLength(300);
    expect(P.flatMap((p) => p.tasks)).toHaveLength(2500);
    expect(crew.running).toHaveLength(40);
  });

  it("the sidebar's spacedocks, every one open: the crew once, gone through by project once", async () => {
    const s = sidebar();
    await nextTurn();
    let rows: Any[] = [];
    const work = workOf(() => {
      rows = s.build(theme, view(), "projects").rows;
    });
    // 36 of the 40: the 4 finished ones are folded under "Finished" (task P32.SS1.SH2.T51).
    expect(rows.filter((r) => r.level === 4 && r.right?.tags)).toHaveLength(36);
    expect(rows.filter((r) => r.label === "Finished")).toHaveLength(4);
    expect(work).toEqual({ crews: 1, indexes: 1 });
  });

  it("the sidebar's Agents: the crew once", async () => {
    const s = sidebar();
    await nextTurn();
    const work = workOf(() => s.build(theme, view(), "agents"));
    expect(work.crews).toBe(1);
  });

  it("the activity bar reads the app's key list once, not for each icon", async () => {
    const s = sidebar();
    await nextTurn();
    const was = herdrReads.keys;
    s.activityBar(theme, view());
    expect(side.ACTIVITY.length).toBeGreaterThan(10);
    expect(herdrReads.keys - was).toBe(1);
    await nextTurn(); // a key bound since then shows at the next draw
    s.activityBar(theme, view());
    expect(herdrReads.keys - was).toBe(2);
  });

  it("a second draw with nothing changed works nothing out", async () => {
    const s = sidebar();
    await nextTurn();
    s.build(theme, view(), "projects");
    const work = workOf(() => s.build(theme, view(), "projects"));
    expect(work).toEqual({ crews: 0, indexes: 0 });
  });

  it("the Map, past ships and ended agents among them: once, from its own list", async () => {
    own = P.map((p, i) => ({
      ...p,
      pastAgents: [{ name: `old-${i}`, task: "P1.SS1.SH1.T1" }],
    }));
    await nextTurn();
    const work = workOf(() => map.mapShipFacts(own));
    expect(work.crews).toBe(1);
  });

  it("the Dashboard's rows and its figures: once", async () => {
    await nextTurn();
    const work = workOf(() => {
      dash.dashboardRows(own, [], new Set(), []);
      lib.runningAgents(own);
      lib.shipCounts(own);
    });
    expect(work.crews).toBe(1);
  });

  it("a project's Agents tab: once", async () => {
    await nextTurn();
    const work = workOf(() => agentsTab.projectAgents({ events: [] }, P[3]));
    expect(work).toEqual({ crews: 1, indexes: 1 });
  });

  it("a project's crew is every agent of that project and no other, in the crew's order", () => {
    const loose = {
      name: "Harbor", // a loose agent may be called as a project is: it is not in it
      slug: "loose:t900",
      loose: true,
      fleet: "local",
      agents: [{ name: "Harbor", address: "t900" }],
      tasks: [],
      machines: [],
    };
    const all = [
      ...P,
      loose,
      { ...P[0], slug: "box-9:Harbor", fleet: "box-9" },
    ];
    const crew = lib.crewNow(all);
    for (const p of all) {
      const mine = (r: Any) =>
        p.loose
          ? r.p.slug === p.slug
          : !r.p.loose && r.p.name.toLowerCase() === p.name.toLowerCase();
      const got = lib.crewOfProject(p, all);
      for (const what of ["running", "working", "asleep", "ended"])
        expect(got[what]).toEqual(crew[what].filter(mine));
    }
    expect(lib.crewOfProject({ name: "Nowhere" }, all).running).toEqual([]);
  });

  it("a Task's status is the one it has now, though its plan is kept by id", async () => {
    const r = lib.crewNow(P).running.find((x: Any) => x.word === "finished");
    const task = r.p.tasks.find((x: Any) => x.id === r.task);
    expect(["done", "review"]).toContain(task.status);
    task.status = "doing";
    await nextTurn();
    const again = lib.crewNow(P).running.find((x: Any) => x.key === r.key);
    expect(again.word).toBe("waiting");
  });
});
