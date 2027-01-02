// Task P30.SS1.SH1.T94: the window's script heap stays clear of Herdr's 256 MiB ceiling, where herdr-app 0.1.21 crashes
// (docs/development.md, "The window's script heap"). Three things filled it: inner functions that held themselves and a
// whole plan, results kept that nothing could use again, and a second copy of FleetView at each update.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readdirSync } from "node:fs";
import { heapStats } from "bun:jsc";
import { forgetLive } from "./fake-live-store.ts";
import { selfHolding } from "./helpers/self-holding.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const MOD = new URL("../mods/fleet-view/", import.meta.url);

describe("inner functions that hold themselves", () => {
  test("the check finds one that calls itself, and two that call each other", () => {
    const src = `
      export function a(plan) { const walk = (x) => plan.get(x).map(walk); return walk(1); }
      export function b(plan) { const p = (x) => q(x); const q = (x) => plan.get(x).map(p); return p(1); }
      export function c(plan) { function walk(x) { return plan.get(x).map(walk); } return walk(1); }`;
    expect(selfHolding(src).map((x) => x.names)).toEqual([
      ["walk"],
      ["p", "q"],
      ["walk"],
    ]);
  });
  test("a function that reads its own name, or none, is fine; so is one at the top of a module", () => {
    const src = `
      const top = (x) => top(x);
      export function a(plan) { const walk = function walk(x) { return plan.get(x).map((y) => walk(y)); }; return walk(1); }
      export function b(plan) { const one = (x) => plan.get(x); const two = (x) => one(x).one; return two(1); }`;
    expect(selfHolding(src)).toEqual([]);
  });
  test("FleetView has none", async () => {
    const bad: string[] = [];
    for (const f of readdirSync(MOD).filter((x) => x.endsWith(".js")))
      for (const x of selfHolding(await Bun.file(new URL(f, MOD)).text(), f))
        bad.push(`${f}:${x.line} ${x.names.join(" and ")}`);
    expect(bad).toEqual([]);
  });
});

describe("what is worked out from the copy", () => {
  test("a result that can never be used again is let go when the values change", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const lib: any = await import("../mods/fleet-view/lib.js");
    const v = lib.liveValues();
    const p = { fleet: "local", name: "FleetCommand", slug: "FleetCommand" };
    const minute = 60000;
    for (let i = 0; i < 30; i++) {
      v.rev++;
      lib.liveEventsNow(p, i * minute);
      lib.liveEventsNow({ ...p, slug: "Other", name: "Other" }, i * minute);
    }
    expect(lib.liveMemoSize()).toBe(2);
    // Nothing changed: the same result, not worked out again.
    expect(lib.liveEventsNow(p, 29 * minute)).toBe(
      lib.liveEventsNow(p, 29 * minute),
    );
    // The clock alone moves on: the minutes before go too.
    for (let i = 30; i < 60; i++) lib.liveEventsNow(p, i * minute);
    expect(lib.liveMemoSize()).toBeLessThanOrEqual(3);
  });
});

describe("an update in an open window", () => {
  const g = globalThis as { __fvViews?: unknown };
  const before = g.__fvViews;
  afterEach(() => {
    g.__fvViews = before;
  });
  test("another build asks Herdr for a fresh script runtime and is not loaded beside the old one", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    g.__fvViews = undefined;
    let loads = 0;
    const load = async () => ({ default: ++loads });
    const t0 = 1_000_000;
    expect((await reg.viewsOf("one", load, t0)).default).toBe(1);
    // Herdr starts the mods again for an error that says "out of memory" (herdr-app src/window.rs, out_of_memory).
    await expect(
      reg.viewsOf("two", load, t0 + reg.FRESH_AFTER_MS),
    ).rejects.toThrow("out of memory");
    expect(loads).toBe(1);
    // The old build's views stay until the fresh runtime is there.
    expect(
      (await reg.viewsOf("one", load, t0 + reg.FRESH_AFTER_MS)).default,
    ).toBe(1);
  });
  test("a runtime younger than Herdr's own pause between two restarts loads the build in place", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    g.__fvViews = undefined;
    let loads = 0;
    const load = async () => ({ default: ++loads });
    await reg.viewsOf("one", load, 1_000_000);
    expect((await reg.viewsOf("two", load, 1_030_000)).default).toBe(2);
    expect(reg.FRESH_AFTER_MS).toBeGreaterThan(60_000);
    // Counted from when this runtime began, not from the build loaded in place.
    await expect(
      reg.viewsOf("three", load, 1_000_000 + reg.FRESH_AFTER_MS),
    ).rejects.toThrow("out of memory");
  });
  test("the first update from a build that kept no time gets a fresh runtime too", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    g.__fvViews = { id: "older", views: { default: "older" } };
    await expect(
      reg.viewsOf("two", async () => ({ default: "two" })),
    ).rejects.toThrow("out of memory");
  });
  test("a change of the plan still being written is waited for: the build loads in place", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    g.__fvViews = undefined;
    const load = async () => ({ default: "loaded" });
    await reg.viewsOf("one", load, 1_000_000);
    reg.holdRuntime(+1);
    try {
      expect((await reg.viewsOf("two", load, 9_000_000)).default).toBe(
        "loaded",
      );
    } finally {
      reg.holdRuntime(-1);
    }
    await expect(reg.viewsOf("three", load, 9_000_000)).rejects.toThrow(
      "out of memory",
    );
  });
});

// Task P32.SS1.SH2.T33: the owner's window climbed from 59 to 114 MiB in 53 minutes with only the Dashboard open. Each
// panel keeps what it last drew until its words change, and with that the copy of the projects it was drawn from: every
// event list of that moment. Here a hidden window's page is drawn 200 times over, a few panels at a time.
describe("an open Dashboard", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  type Any = any;
  const START = Date.parse("2026-12-29T12:00:00Z");
  const DOCKS = Array.from({ length: 12 }, (_, i) => `Orchard${i}`);
  const turn = () => new Promise((r) => setImmediate(r));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await turn();
  };

  /** A window as Herdr's: a view is drawn when told to, and keeps what it drew until the next time. */
  function newWindow(dash: Any) {
    const held = new Map<unknown, Any>();
    let timers: { at: number; no: number; f: () => void }[] = [];
    let no = 0;
    let now = START;
    let draws = 0;
    const later = (ms: number, f: () => void) =>
      timers.push({ at: now + ms, no: ++no, f });
    const add = (render: (cx: Any) => unknown) => {
      const o: Any = { dirty: true, tree: null, render };
      o.cx = {
        notify: (e?: unknown) => {
          (e ? held.get(e) : o).dirty = true;
        },
        sleep: (ms: number) => new Promise<void>((r) => later(ms, () => r())),
        spawn: (fn: Any) => void Promise.resolve(fn(o.cx)).catch(() => {}),
        timer: {
          after: (ms: number, fn: Any) => later(ms, () => fn(o.cx)),
          every: () => ({ cancel: () => {} }),
        },
        new: (Class: Any, props: unknown) => {
          const view = new Class();
          const c = add((cx) => view.render(cx));
          view.init?.(props, c.cx);
          const entity = { entity: true };
          held.set(entity, c);
          return entity;
        },
      };
      return o;
    };
    // The window's own view of the page: its panels are kept on it.
    const ws: Any = { contentW: () => 1400 };
    const page = add((cx) => dash.dashboardView(ws, { accent: "#36c" }, cx));
    const frame = () => {
      for (const o of [page, ...held.values()])
        if (o.dirty) {
          o.dirty = false;
          if (o === page) draws++;
          o.tree = o.render(o.cx);
        }
    };
    return {
      ws,
      draws: () => draws,
      views: () => held.size,
      wake: () => {
        page.dirty = true;
      },
      async run(ms: number) {
        const end = now + ms;
        for (;;) {
          frame();
          await settle();
          timers.sort((a, b) => a.at - b.at || a.no - b.no);
          const t = timers[0];
          if (!t || t.at > end) break;
          timers.shift();
          now = Math.max(now, t.at);
          setSystemTime(new Date(now));
          t.f();
          await settle();
        }
        now = end;
        setSystemTime(new Date(now));
      },
    };
  }

  const heap = () => {
    Bun.gc(true);
    Bun.gc(true);
    const h = heapStats();
    return (h.heapSize + h.extraMemorySize) / 1024 / 1024;
  };

  test("after 200 redraws with changing values the heap is within 5 MiB of its start", async () => {
    const restore = keepModState();
    // @ts-expect-error plain JS module of the FleetView mod
    const lib: any = await import("../mods/fleet-view/lib.js");
    // @ts-expect-error plain JS module of the FleetView mod
    const dash: any = await import("../mods/fleet-view/dashboard.js");
    // @ts-expect-error plain JS module of the FleetView mod
    const pace: any = await import("../mods/fleet-view/drawpace.js");
    try {
      setSystemTime(new Date(START));
      setRecordElements(true);
      setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
      resetSharedStore();
      forgetLive(lib, sharedStore);
      lib.resetReads();
      dash.forgetDash();
      sharedStore.set("mp.view", { kind: "dashboard" });
      lib.setLiveWho({ here: "mac", home: "mac" });
      lib.setLiveState({ phase: "live", error: null });
      const v = lib.liveValues();
      const task = (dock: string, n: number, title: string) =>
        v.set("tasks", `mac.${dock}.T${n}`, {
          id: `T${n}`,
          level: "task",
          title,
          status: n % 3 ? "todo" : "doing",
        });
      // 14,800 records a project in 20 days: twice the owner's 88,000 in all, as this runtime keeps an entry of a list in
      // 8 bytes and the window's in 16.
      const activity = (dock: string, more: number) =>
        v.set("spacedocks", `mac.${dock}.activity`, {
          days: Object.fromEntries(
            Array.from({ length: 20 }, (_, d) => [
              new Date(START - d * 86_400_000).toISOString().slice(0, 10),
              { "message.say": 740 + (d ? 0 : more % 40) },
            ]),
          ),
        });
      for (const dock of DOCKS) {
        v.set("spacedocks", `mac.${dock}.listing`, {
          name: dock,
          path: `/work/${dock}`,
        });
        activity(dock, 0);
        for (let n = 1; n <= 12; n++) task(dock, n, `Job ${n} of ${dock}`);
      }
      let i = 0;
      // One value at a time, so that each change draws some panels and leaves the others with what they drew before.
      const change = async (w: ReturnType<typeof newWindow>) => {
        i++;
        const dock = DOCKS[i % DOCKS.length] as string;
        if (i % 2) activity(dock, i);
        else task(dock, 1 + (i % 12), `Job ${i} of ${dock}`);
        w.wake();
        await w.run(1500);
      };
      // A first window, thrown away: what the runtime compiles once is not the page's growth.
      const opened = async () => {
        dash.forgetDash();
        const w = newWindow(dash);
        await w.run(40_000);
        return w;
      };
      const first = await opened();
      for (let n = 0; n < 60; n++) await change(first);
      pace.partsGone(first.ws.parts);
      // As it stands just after it was opened: this is the start.
      const w = await opened();
      const start = heap();
      const drawn = w.draws();
      for (let n = 0; n < 200; n++) await change(w);
      const end = heap();
      console.log(
        `script heap ${start.toFixed(1)} -> ${end.toFixed(1)} MiB after ${w.draws() - drawn} page draws`,
      );
      expect(w.draws() - drawn).toBeGreaterThanOrEqual(200);
      expect(end - start).toBeLessThan(5);
    } finally {
      dash.forgetDash();
      pace.flushNotes();
      setRecordElements(false);
      forgetLive(lib, sharedStore);
      lib.resetReads();
      resetSharedStore();
      setSystemTime();
      restore();
    }
  }, 600_000);
});
