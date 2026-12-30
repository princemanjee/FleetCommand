// Task P30.SS2.SH2.T1: after "Tour" the side list still showed the owner's own projects, until its next timer, and said
// "spacedock list failed" for a list that failed before the tour.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lib: Mod;
let tour: Mod;
let sidebar: Mod;
const g = globalThis as Mod;
let kept: Mod = {};
let watching = new Set<unknown>();
beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  tour = await load("tour.js");
  sidebar = await load("sidebar.js");
  kept = { ...g.__fvLists };
  watching = new Set(g.__fvCopyWatch);
});
beforeEach(() => {
  sharedStore.delete("mp.demo");
});
afterAll(() => {
  for (const k of ["mp.demo", "mp.tourPrevDemo", "mp.view", "mp.tourStep"])
    sharedStore.delete(k);
  // The window's kept lists and the readers that wait for a wake live on the window itself: the files after this one share it.
  for (const k of Object.keys(g.__fvLists)) delete g.__fvLists[k];
  Object.assign(g.__fvLists, kept);
  for (const w of [...g.__fvCopyWatch])
    if (!watching.has(w)) g.__fvCopyWatch.delete(w);
  forgetLive(lib, sharedStore);
  // The mock's file reader and program runner are shared too: put back what it starts with.
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

/** A screen's cx whose sleeps last as long as they say. */
const cx: Mod = {
  spawn: (f: (cx: unknown) => Promise<unknown>) => {
    void f(cx);
    return { is_done: () => false };
  },
  sleep: wait,
  notify: () => {},
  timer: {
    every: () => ({ cancel() {} }),
    after: (ms: number, f: (cx: unknown) => void) => {
      const t = setTimeout(() => f(cx), ms);
      return { cancel: () => clearTimeout(t) };
    },
  },
};

describe("the side list when the tour begins or ends", () => {
  it("is read again at once, also while a read is still running", async () => {
    let side = 0;
    let other = 0;
    // Each read never ends, as one that waits for a slow program.
    const never = { is_done: () => false };
    const count = (add: () => void) => () => {
      add();
      return never;
    };
    lib.watchData(
      cx,
      count(() => side++),
      60000,
      "sidebar",
    );
    lib.watchData(
      cx,
      count(() => other++),
      60000,
      "another",
    );
    await wait(20);
    expect([side, other]).toEqual([1, 1]);
    tour.startTour();
    await wait(60);
    expect(side).toBe(2);
    lib.setDemo(false);
    await wait(60);
    expect(side).toBe(3);
    expect(other).toBe(1); // the other screens keep their own time
  });

  it("does not take what a read found that began before it", async () => {
    const own = [{ slug: "own", name: "own" }];
    const sb = Object.create(sidebar.Sidebar.prototype);
    sb.projects = own;
    let flipped = false;
    setReadTextFileHandler(async () => {
      flipped = true;
      sharedStore.set("mp.demo", true); // the tour begins while the list is read
      return null;
    });
    sb.reload(cx);
    await wait(120);
    setReadTextFileHandler(async () => null);
    expect(flipped).toBe(true);
    expect(sb.projects).toBe(own);
  });

  it("has the owner's own projects back at once, while the new read still waits for a program", async () => {
    const own = [{ slug: "own", name: "own" }];
    lib.keepLists({ projects: own });
    const sb = Object.create(sidebar.Sidebar.prototype);
    sharedStore.set("mp.demo", true);
    sb.reload(cx);
    await wait(60);
    expect(sb.projects.map((x: Mod) => x.name)).toContain("AI Research");
    let answer = (_: null) => {};
    setReadTextFileHandler(
      () =>
        new Promise<null>((r) => {
          answer = r;
        }),
    );
    sharedStore.set("mp.demo", false);
    sb.reload(cx);
    await wait(20);
    expect(sb.projects).toBe(own);
    setReadTextFileHandler(async () => null);
    answer(null);
    await wait(20);
  });

  it("says no old list failure while the made-up data is on", async () => {
    await lib.listSpacedockGroups();
    expect(lib.spacedockListErrors().length).toBeGreaterThan(0);
    sharedStore.set("mp.demo", true);
    expect(lib.spacedockListErrors()).toEqual([]);
    sharedStore.delete("mp.demo");
    expect(lib.spacedockListErrors().length).toBeGreaterThan(0);
  });
});
