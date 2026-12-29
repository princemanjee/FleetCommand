// Task P30.SS2.SH2.T4 (ticket E2): the Dashboard shows its figures at once. The last ones are drawn first, each with its time; every
// tile fills by itself, so a read that never ends holds back nothing else; Topology shows its last tree the same way.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  type RecordedElement,
  type RecordedOp,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const lib = await load("lib.js");
const dash = await load("dashboard.js");
const topo = await load("topologyview.js");
const pace = await load("drawpace.js");

function texts(e: unknown, seen = new Set<unknown>()): string[] {
  if (typeof e === "string" || typeof e === "number") return [String(e)];
  if (!e || seen.has(e)) return [];
  seen.add(e);
  if (Array.isArray(e)) return e.flatMap((x) => texts(x, seen));
  const ops: RecordedOp[] = (e as RecordedElement).__ops ?? [];
  return ops
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([, a]) => texts(a[0], seen));
}
const theme = { accent: "#3366cc", accent_foreground: "#ffffff" };
const ws = { contentW: () => 1400 };
/** A context that starts nothing: what one draw shows by itself. */
const still = {
  notify: () => {},
  spawn: () => {},
  timer: { after: () => {}, every: () => ({ cancel: () => {} }) },
};
/** A context whose work runs, as the window's does. */
const timers = new Set<ReturnType<typeof setTimeout>>();
const running: Mod = {
  notify: () => {},
  spawn: (fn: Mod) => {
    void Promise.resolve(fn(running)).catch(() => {});
  },
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  timer: {
    after: (ms: number, fn: Mod) => {
      timers.add(setTimeout(() => fn(running), ms));
    },
    every: () => ({ cancel: () => {} }),
  },
};
const draw = (cx: Mod = still): string[] =>
  texts(dash.dashboardView(ws, theme, cx));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const TILES = [
  "Agents working",
  "Needs you",
  "Blocked",
  "Tasks done · 7d",
  "Open tasks",
  "Machines online",
  "Dollars wasted",
  "Not landed",
  "Tokens today",
];
const at = new Date();
at.setHours(4, 13, 0, 0);
const AT = at.getTime();
/** What the page kept the last time it was whole. */
const LAST = {
  at: AT,
  tiles: TILES.map((label, i) => ({
    label,
    value: ["3", 2, "7", 41, "52", "4/4", "$1,234.50", 0, "52.1M"][i],
    sub: `line ${i}`,
    values: [1, 2],
    at: AT,
  })),
  rows: [
    { group: "Needs you", name: "Decision", who: "Orchard", text: "Pick one" },
  ],
};

let restore = () => {};
beforeEach(() => {
  restore = keepModState();
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.resetReads();
  dash.forgetDash();
  // Another file's failure log would stand in the tile.
  Object.assign((globalThis as Mod).__fvWaste, { rep: null, err: null });
  setRecordElements(true);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
});
afterEach(() => {
  for (const x of timers) clearTimeout(x);
  timers.clear();
  dash.forgetDash();
  pace.flushNotes();
  resetReadTextFileHandler();
  setRecordElements(false);
  lib.setLivePending(false);
  forgetLive(lib, sharedStore);
  lib.resetReads();
  resetSharedStore();
  restore();
});

/** A store with one project of three Tasks, on this machine. */
function joined() {
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live", error: null });
  const v = lib.liveValues();
  v.set("spacedocks", "mac.Orchard.listing", {
    name: "Orchard",
    path: "/work/orchard",
  });
  for (const [id, status] of [
    ["T1", "doing"],
    ["T2", "blocked"],
    ["T3", "todo"],
  ])
    v.set("tasks", `mac.Orchard.${id}`, {
      id,
      level: "task",
      title: `Job ${id}`,
      status,
    });
}

describe("the first draw", () => {
  beforeEach(() => lib.setLivePending(true)); // nothing is read yet

  it("shows every tile's last figure with its time, and no grey bars", () => {
    sharedStore.set(dash.DASH_KEY, LAST);
    const said = draw();
    for (const label of TILES) expect(said).toContain(label);
    for (const v of ["3", "7", "41", "52", "4/4", "$1,234.50", "52.1M"])
      expect(said).toContain(v);
    expect(said).toContain("as of 04:13 · line 0");
    expect(said.join("\n")).toContain("Pick one");
    expect(said.join("\n")).toMatch(/last figures, as of 04:13/i);
  });

  it("does not claim an old 0: a dash, and that there were none then", () => {
    sharedStore.set(dash.DASH_KEY, LAST);
    const said = draw();
    const i = said.indexOf("Not landed");
    expect(said[i + 1]).toBe("–");
    expect(said[i + 2]).toBe("none as of 04:13");
  });

  it("with nothing kept shows the money and that the rest is read, no tile with a dash", () => {
    const said = draw();
    expect(said).toContain("Spent today");
    expect(said).toContain("Reading the projects…");
    expect(said).not.toContain("Open tasks");
  });

  it("is not held back by the window's own 'Reading this page…', and starts no read", () => {
    const KEYS = {
      dashboard: dash.DASH_KEY,
      topology: topo.TOPO_KEY,
      "projects-page": "mp.projectsLast",
    };
    for (const [kind, key] of Object.entries(KEYS)) {
      sharedStore.set("mp.view", { kind });
      sharedStore.delete(key);
      expect([kind, lib.livePageWait()]).toEqual([kind, "reading"]);
      sharedStore.set(key, LAST);
      expect([kind, lib.livePageWait()]).toEqual([kind, null]);
      expect([kind, lib.livePageUnread()]).toEqual([kind, "reading"]);
    }
    sharedStore.set("mp.view", { kind: "dashboard" });
    let started = 0;
    draw({ ...still, spawn: () => started++ });
    expect(started).toBe(0);
  });

  it("does not fail on a kept value of another shape", () => {
    for (const bad of [null, 3, "x", {}, { at: "x", tiles: [] }, { at: AT }]) {
      sharedStore.set(dash.DASH_KEY, bad);
      expect(draw()).toContain("Reading the projects…");
    }
  });
});

describe("a slow read", () => {
  it("of the mailbox holds back no other tile", async () => {
    joined();
    setReadTextFileHandler(() => new Promise(() => {})); // the marks never come
    let said: string[] = [];
    for (const end = Date.now() + 4000; Date.now() < end; await pause(25)) {
      said = draw(running);
      if (said.some((x) => / backlog$/.test(x))) break;
    }
    const value = (label: string) => said[said.indexOf(label) + 1];
    expect(value("Open tasks")).toBe("3");
    expect(value("Blocked")).toBe("1");
  });

  it("is not started twice, and is asked again once it ended", async () => {
    let runs = 0;
    let end = () => {};
    const slow = () => {
      runs++;
      return new Promise<void>((r) => {
        end = r;
      });
    };
    let fast = 0;
    dash.sideRead("test-slow", running, slow);
    dash.sideRead("test-fast", running, async () => {
      fast++;
    });
    await pause(30);
    dash.sideRead("test-slow", running, slow);
    await pause(30);
    expect([runs, fast]).toEqual([1, 1]);
    end();
    await pause(30);
    expect(runs).toBe(2);
    end();
  });
});

describe("what is kept", () => {
  const tile = (label: string, value: unknown, more = {}) => ({
    label,
    value,
    sub: "now",
    values: [1],
    onClick: () => {},
    ...more,
  });
  const kept = () => {
    pace.flushNotes();
    return sharedStore.get(dash.DASH_KEY) as Mod;
  };

  it("is each tile's figure with its time; one not read yet keeps its last", () => {
    sharedStore.set(dash.DASH_KEY, LAST);
    dash.keepDash(
      [tile("Open tasks", "60"), tile("Dollars wasted", "…", { wait: true })],
      [],
      AT + 60_000,
    );
    const { tiles } = kept();
    expect(tiles[0]).toMatchObject({ value: "60", at: AT + 60_000 });
    expect(tiles[1]).toMatchObject({ value: "$1,234.50", at: AT });
    expect(JSON.stringify(tiles)).not.toContain("wait");
  });

  it("is written at most twice a minute, for a write draws the whole window", () => {
    dash.keepDash([tile("Open tasks", "1")], [], AT);
    dash.keepDash([tile("Open tasks", "2")], [], AT + 5000);
    expect(kept().tiles[0].value).toBe("1");
    dash.keepDash([tile("Open tasks", "3")], [], AT + 31_000);
    expect(kept().tiles[0].value).toBe("3");
  });

  it("is never the demo's, and the demo shows none of it", () => {
    sharedStore.set("mp.demo", true);
    if (!lib.demo()) throw new Error("the demo's switch has another name");
    dash.keepDash([tile("Open tasks", "9")], [], AT);
    expect(kept()).toBeUndefined();
    sharedStore.set(dash.DASH_KEY, LAST);
    expect(dash.dashLast()).toBeNull();
  });

  it("stands in a tile that is still being read", () => {
    sharedStore.set(dash.DASH_KEY, LAST);
    const x = dash.lastTile(tile("Dollars wasted", "…", { wait: true }));
    expect([x.value, x.sub]).toEqual(["$1,234.50", "as of 04:13 · line 6"]);
    expect(typeof x.onClick).toBe("function");
    const now = tile("Dollars wasted", "$9.00");
    expect(dash.lastTile(now)).toBe(now);
  });
});

describe("Topology", () => {
  const S = (globalThis as Mod).__fvTopology;
  const fleet = {
    name: "local",
    reachable: true,
    counts: {
      spacedocks: 1,
      ships: 0,
      captains: 0,
      commanders: 1,
      fighters: 0,
    },
    first_mate: null,
    spacedocks: [{ name: "Orchard", exists: true }],
  };
  let was: object;
  beforeEach(() => {
    was = { ...S };
    lib.setLivePending(true);
  });
  afterEach(() => {
    Object.assign(S, was);
  });
  const said = () => texts(topo.topologyView(ws, theme, still)).join("\n");

  it("shows its last tree with its time until the new one is read", () => {
    Object.assign(S, { at: 0, loading: 0, fleets: [], error: null });
    expect(said()).toContain("Reading the fleets…");
    topo.keepTopology([fleet], AT);
    pace.flushNotes();
    expect(said()).toContain("Orchard");
    expect(said()).toContain("as of 04:13");
    Object.assign(S, { at: Date.now(), fleets: [fleet] });
    expect(said()).toContain("Orchard");
    expect(said()).not.toContain("as of 04:13");
  });
});
