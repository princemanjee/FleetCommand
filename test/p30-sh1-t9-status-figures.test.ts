// Task P30.SS2.SH1.T9: the status bar's CPU, RAM and Disk stood as dashes for 30 s and more. The first read, made before the
// window knew whether it has a store, is refused at once, and a window without the focus asked again only after 30 s.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forgetLive } from "./fake-live-store.ts";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href;
const lib: Any = await import(mod("lib.js"));
const status: Any = await import(mod("status.js"));

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(20);
  return ok();
};
const timers = new Set<ReturnType<typeof setTimeout>>();
const cx: Any = {
  spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
  timer: {
    after: (ms: number, f: Any) => timers.add(setTimeout(() => f(cx), ms)),
    every: () => ({ cancel() {} }),
  },
  notify: () => {},
};
const STATS = {
  cpu: { usagePercent: 7, cores: 4 },
  memory: { usedBytes: 1, totalBytes: 2 },
  disk: { usedBytes: 1, totalBytes: 4 },
};
const answer = (j: unknown) =>
  Promise.resolve({ code: 0, stdout: JSON.stringify(j), stderr: "" });
const THEME = { accent: "#000000", dim: "#000000", muted: "#000000" };
const figures = (bar: Any) =>
  bar
    .items(THEME)
    .filter((x: Any) => ["cpu", "ram", "disk"].includes(x.id))
    .map((x: Any) => x.text);
const tips = (bar: Any) =>
  bar
    .items(THEME)
    .filter((x: Any) => ["cpu", "ram", "disk"].includes(x.id))
    .map((x: Any) => x.tip);

// The fake answers `screen fleet` itself, so a refusal of it reaches the mod.
const RAW = { raw: true };
let restore = () => {};
// Nothing an earlier test file left may reach these tests, nor theirs a later file: where the files of one run share
// the mod's modules (seen on Windows), the kept lists, the fleet home, the screen's reload loops and the fake programs
// are all the same ones.
const clean = () => {
  const G = globalThis as Any;
  forgetLive(lib, mock.sharedStore);
  lib.resetStore();
  lib.resetFleetHome();
  lib.dropOldRuns();
  G.__fvCopyWatch?.clear();
  for (const k of ["projects", "machines", "local"]) G.__fvLists[k] = undefined;
  for (const k of ["mp.vmstats", "mp.live", "layout"])
    mock.sharedStore.delete(k);
  mock.resetReadTextFileHandler();
  mock.resetWindowState();
  mock.setExecHandler(() => new Promise<Any>(() => {}), RAW);
};
beforeEach(() => {
  restore = mock.keepModState();
  clean();
  // Read while the owner types elsewhere.
  mock.setWindowState({
    buttons: false,
    active: false,
    platform: process.platform,
  });
});
afterEach(async () => {
  lib.claimJob("status");
  await wait(30);
  // A timer still to come would ask the next file's fake programs.
  for (const id of timers) clearTimeout(id);
  timers.clear();
  clean();
  restore();
});

describe("this computer's figures", () => {
  test("stand within 3 s although the first read is refused", async () => {
    let fleetReads = 0;
    mock.setExecHandler((_c: string, args: string[] = []) => {
      const line = args.join(" ");
      if (line.includes("fleet home")) return answer({ home: "/t9/fleet" });
      if (!line.includes("screen fleet")) return new Promise<Any>(() => {});
      // Refused once, as before the window knows whether a store is joined.
      if (fleetReads++ === 0)
        return Promise.resolve({
          code: 1,
          stdout: JSON.stringify({ error: { kind: "live_store_down" } }),
          stderr: "live store down",
        });
      return answer({ groups: [], terminals: [], stats: STATS });
    }, RAW);
    const bar = new status.Status();
    bar.init(cx);
    expect(figures(bar)).toEqual([
      "CPU reading…",
      "RAM reading…",
      "Disk reading…",
    ]);
    expect(await until(() => bar.s?.cpu === 7, 3000)).toBe(true);
    expect(figures(bar)).toEqual(["CPU 7%", "RAM 50%", "Disk 25%"]);
    expect(fleetReads).toBe(2); // the quick asks read the store: no program of their own
  });

  // Task P30.SS2.SH3.T1: after a change of look the bar on screen is not the one made last, and its figures grew 98 s old.
  test("go on being read by a bar another one was made after", () => {
    const loops: { ms: number; run: (c: Any) => void; ended: boolean }[] = [];
    const looped: Any = {
      ...cx,
      spawn: () => {},
      timer: {
        ...cx.timer,
        every: (ms: number, run: (c: Any) => void) => {
          const loop = { ms, run, ended: false };
          loops.push(loop);
          return {
            cancel() {
              loop.ended = true;
            },
          };
        },
      },
    };
    const first = new status.Status();
    first.init(looped);
    const mine = [...loops];
    new status.Status().init(looped);
    let asked = 0;
    first.probeLocal = () => asked++;
    for (const loop of mine.filter((l) => l.ms === 10000)) loop.run(looped);
    expect(asked).toBe(1);
  });

  // Task P30.SS1.SH1.T93: after a change of look a bar's own read may never return, so no bar depends on another's.
  test("a bar draws the newest figures any bar kept", () => {
    const bar = new status.Status();
    bar.init({ ...cx, spawn: () => {} });
    const s = { cpu: 50, ramUsed: 1, ramTotal: 2, diskUsed: 1, diskTotal: 4 };
    bar.s = { ...s, cpu: 7, at: Date.now() - 60_000 };
    lib.keepLists({
      local: {
        s: { ...s, at: Date.now() },
        local: { cpu: [], ram: [], disk: [] },
      },
    });
    expect(figures(bar)[0]).toBe("CPU 50%");
  });

  test("the bar on screen asks itself when the kept figures are over 15 s old", () => {
    const bar = new status.Status();
    bar.init({ ...cx, spawn: () => {} });
    let asked = 0;
    bar.probeLocal = () => asked++;
    const s = { cpu: 7, ramUsed: 1, ramTotal: 2, diskUsed: 1, diskTotal: 4 };
    bar.localAt = Date.now() - 60_000;
    bar.s = { ...s, at: Date.now() - 5_000 };
    bar.freshen(cx);
    expect(asked).toBe(0);
    bar.s = { ...s, at: Date.now() - 16_000 };
    bar.freshen(cx);
    expect(asked).toBe(1);
    bar.localAt = Date.now(); // just asked: a drawing does not ask again at once
    bar.freshen(cx);
    expect(asked).toBe(1);
  });

  test("an old figure keeps its place with its age", () => {
    const bar = new status.Status();
    bar.init({ ...cx, spawn: () => {} });
    const at = Date.now() - 10 * 60_000;
    bar.s = {
      cpu: 7,
      ramUsed: 1,
      ramTotal: 2,
      diskUsed: 1,
      diskTotal: 4,
      at,
    };
    for (const text of figures(bar)) expect(text).toMatch(/\d% · as of /);
  });

  test("this machine's watcher figures stand in until the bar's own come", () => {
    const bar = new status.Status();
    bar.init({ ...cx, spawn: () => {} });
    bar.machines = [
      {
        name: "pc",
        local: true,
        stats: { cpu: 11, memory: 22, disk: 33, at: Date.now() },
      },
    ];
    expect(figures(bar)).toEqual(["CPU 11%", "RAM 22%", "Disk 33%"]);
  });

  test("a figure that could not be read is left out, never a dash", async () => {
    mock.setExecHandler((_c: string, args: string[] = []) => {
      const line = args.join(" ");
      if (line.includes("fleet home")) return answer({ home: "/t9/fleet" });
      if (line.includes("screen fleet"))
        return answer({ groups: [], terminals: [], stats: null });
      return new Promise<Any>(() => {});
    }, RAW);
    const bar = new status.Status();
    bar.init(cx);
    bar.quick = 1_000; // the quick asks are used up
    bar.busy = 0;
    bar.localAt = 0;
    bar.probeLocal(cx);
    expect(await until(() => figures(bar).length === 0, 3000)).toBe(true);
  });
});
