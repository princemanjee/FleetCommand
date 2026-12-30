// Task P30.SS2.SH4.T18, seen on the ROG in a window 900 wide: with the store away the Board marked the machines
// unreachable and the Map said "0 working", in place of the last values with their time; the Board's message was cut; and
// the Map's list of fleets lay over its top left sector.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });
const cx: Any = {
  spawn: () => {},
  notify: () => {},
  timer: { after: () => {}, every: () => ({ cancel: () => {} }) },
};
const START = new Date("2026-12-29T09:12:00").getTime();

const lib: Any = await import(String("../mods/fleet-view/lib.js"));
const board: Any = await import(String("../mods/fleet-view/boardview.js"));
const map: Any = await import(String("../mods/fleet-view/mapview.js"));
const g = globalThis as Any;

/** Every element of a drawing, and every text in it. */
function walk(el: Any, out: { els: Any[]; said: string[] }) {
  if (!el?.__ops) return out;
  out.els.push(el);
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string" || typeof c === "number")
        out.said.push(String(c));
      else walk(c, out);
    }
  }
  return out;
}
const op = (el: Any, name: string) =>
  el.__ops.find(([n]: [string]) => n === name);
const byId = (els: Any[], id: string) =>
  els.find((e) => op(e, "id")?.[1][0] === id);
const draw = (make: () => Any) => walk(make(), { els: [], said: [] });

let restore: () => void;
let choices: Any;
beforeEach(() => {
  restore = keepModState();
  setRecordElements(true);
  setSystemTime(new Date(START));
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.resetReads();
  lib.setLiveWho({ here: "rog", home: "rog" });
  lib.setLiveState({ phase: "live", error: null });
  choices = g.__fvFleetList.choices;
});
afterEach(() => {
  g.__fvFleetList.choices = choices;
  delete g.__fvBoard.by.t18;
  Object.assign(g.__fvMap, { projects: [], at: 0, W: 0, H: 0 });
  setRecordElements(false);
  forgetLive(lib, sharedStore);
  lib.resetReads();
  resetSharedStore();
  setSystemTime();
  restore();
});

const away = () => lib.setLiveState({ phase: "down", error: "no answer" });
const gone = {
  value: "mac",
  label: "mac",
  reachable: false,
  reason: "not heard from since 09:12",
};
const ERR =
  "The live store is not answering, so no other machine is asked; the last values stay until it is back.";
const drawBoard = (state: Any) => {
  g.__fvFleetList.choices = [
    { value: "all", label: "All fleets", all: true, reachable: true },
    gone,
  ];
  g.__fvBoard.by.t18 = { at: Date.now(), busy: false, err: "", ...state };
  return draw(() =>
    board.boardTab({ rcx: cx }, t, { slug: "t18", fleet: "mac" }),
  );
};
const lastBoard = {
  counts: {
    planets: 1,
    readyPlanets: 0,
    stations: 1,
    readyStations: 0,
    targets: 1,
    doneTargets: 0,
    lockedTargets: 0,
    ships: 1,
    readyShips: 0,
  },
  planets: [],
};

describe("the Board with the store away", () => {
  it("shows the last board with its time and marks no machine unreachable", () => {
    away();
    const { said } = drawBoard({ board: lastBoard, err: ERR, okAt: START });
    expect(said.filter((s) => s.includes("unreachable"))).toEqual([]);
    expect(said).toContain("mac");
    expect(said.join(" | ")).toContain("as of 09:12");
  });

  it("marks a machine that cannot be reached while the store answers", () => {
    const { said } = drawBoard({ board: lastBoard, okAt: START });
    expect(said).toContain("mac · unreachable");
  });

  it("says why there is no board on as many lines as it takes", () => {
    away();
    const { els } = drawBoard({ board: null, err: ERR });
    const line = byId(els, "mp-board-empty");
    const text = draw(() => line);
    expect(text.said.join(" ")).toContain(ERR);
    expect(text.els.some((e) => op(e, "truncate"))).toBe(false);
    expect(text.els.some((e) => op(e, "whitespace_normal"))).toBe(true);
  });
});

/** An agent that works on each of two machines, as the live store holds them; the project the Map draws. */
function crews() {
  const v = lib.liveValues();
  const when = new Date(Date.now()).toISOString();
  for (const m of ["mac", "rog"])
    v.set("spacedocks", `${m}.Orchard.listing`, {
      name: "Orchard",
      path: "/work/orchard",
    });
  for (const [m, id] of [
    ["mac", "T1"],
    ["rog", "T2"],
  ]) {
    v.set("fleet", `${m}._.machine`, {
      os: "linux",
      reachable: true,
      watcher: { lastPassAt: when },
    });
    v.set("agents", `${m}.Orchard.${id}`, {
      task: id,
      name: `cmd-${id}`,
      kind: "commander",
      state: "working",
      at: when,
      live: { status: "working", at: when },
    });
  }
}
const drawMap = () => {
  Object.assign(g.__fvMap, { at: Date.now(), W: 900, H: 700 });
  return draw(() => map.mapView({ contentW: () => 900 }, t, cx));
};

describe("the Map", () => {
  // Message 0053 of P30.SS2.SH3.T5: "working ·0 waiting for orders" stood in the header.
  it("writes its header's line with a space on both sides of each dot", async () => {
    crews();
    await null;
    g.__fvMap.projects = lib.liveProjectsNow();
    const spawned: Promise<unknown>[] = [];
    Object.assign(g.__fvMap, { at: Date.now(), W: 900, H: 700 });
    draw(() =>
      map.mapView({ contentW: () => 900 }, t, {
        ...cx,
        spawn: (f: Any) => spawned.push(Promise.resolve(f(cx))),
      }),
    );
    await Promise.all(spawned);
    expect(sharedStore.get("mp.mapSub")).toBe(
      "2 working · 0 waiting for orders",
    );
  });

  it("keeps the agents counted last, with their time, while the store is away", async () => {
    crews();
    const words = async () => {
      await null; // a new turn: what a turn looked up of the machines is kept for that turn only
      // The projects as the Map's own read gives them.
      g.__fvMap.projects = lib.liveProjectsNow();
      const { els } = drawMap();
      return draw(() => byId(els, "mp-map-counts")).said.join(" ");
    };
    expect(await words()).toContain("2 working");
    away();
    for (let i = 1; i <= 12; i++) {
      setSystemTime(new Date(START + i * 10_000));
      await words();
    }
    const after = await words();
    expect(after).toContain("2 working as of 09:12");
    expect(after).not.toContain("not counted");
  });

  it("keeps its list of fleets above the top row of sectors", () => {
    g.__fvMap.projects = Array.from({ length: 12 }, (_, i) => ({
      slug: `local:p${i}`,
      name: `A project with a long name ${i}`,
      fleet: "local",
      local: true,
      agents: [{ name: `cmd-${i}`, kind: "commander" }],
      pastAgents: [],
      tasks: [],
    }));
    lib.setLiveState({ phase: "off" });
    lib.setLiveWho({ here: null });
    crews();
    const { els } = drawMap();
    const chips = byId(els, "mp-map-chips");
    expect(chips).toBeDefined();
    const top = op(chips, "top")[1][0];
    const high = op(chips, "max_h")[1][0];
    // The top row of sectors begins 0.095 down the map (ZONES).
    expect(top + high).toBeLessThanOrEqual(Math.ceil(0.095 * 700));
    expect(op(chips, "overflow_y_scroll")).toBeDefined();
  });
});
