// Task P30.SS1.SH1.T13: work that must finish whatever view started it (the owner-inputs backup, its copies) runs as work
// of the long-lived view that lends its timer (lendTimer): queued, and started by that view's own timer (lib.freeTask).
// In the Mac's proof window work started from a closing dialog never ran, whatever owner it was given, and the next
// answer waited on it for ever.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
const lib: any = await import(
  pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
  ).href
);

describe("freeTask", () => {
  it("is queued and started by the lending view's own timer, and gives the work's answer", async () => {
    let pump: ((cx: unknown) => void) | null = null;
    const spawned: unknown[] = [];
    const cx = {
      timer: {
        after: () => {},
        every: (_ms: number, f: (cx: unknown) => void) => {
          pump = f;
        },
      },
      spawn: (f: () => Promise<unknown>, opts?: unknown) => {
        spawned.push(opts);
        void f();
      },
    };
    (globalThis as Record<string, unknown>).__fvTimer = undefined; // a lender of an earlier test file is not this one
    lib.lendTimer(cx, () => true);
    let ran = false;
    const got = lib.freeTask(async () => {
      ran = true;
      return 7;
    });
    // Nothing runs from the caller, also before the first tick (task P30.SS1.SH1.T133: at a layout switch such work was
    // still the dropped views' and got no answer): only the lender's timer starts it.
    await Promise.resolve();
    expect(ran).toBe(false);
    expect(pump).not.toBeNull();
    (pump as unknown as (cx: unknown) => void)(cx);
    expect(await got).toBe(7);
    expect(spawned).toEqual([{ owner: null }]);
    const bad = lib.freeTask(async () => {
      throw new Error("no");
    });
    (pump as unknown as (cx: unknown) => void)(cx);
    await expect(bad).rejects.toThrow("no");
  });

  // The full test run: a test lent a timer whose ticks never came, and a later test's backup writes waited for ever.
  it("a pump that has not ticked for a second is not waited on: the work runs as it is", async () => {
    let pump: ((cx: unknown) => void) | null = null;
    const cx = {
      timer: {
        after: () => {},
        every: (_ms: number, f: (cx: unknown) => void) => {
          pump = f;
        },
      },
      spawn: () => {
        throw new Error("must not spawn");
      },
    };
    (globalThis as Record<string, unknown>).__fvTimer = undefined; // a lender of an earlier test file is not this one
    lib.lendTimer(cx, () => true);
    const real = Date.now;
    try {
      (pump as unknown as (cx: unknown) => void)(cx);
      const t0 = real();
      Date.now = () => t0 + 1500;
      expect(await lib.freeTask(async () => "late")).toBe("late");
    } finally {
      Date.now = real;
    }
  });

  /** A view that lends its timer: `tick()` runs its pump, `drop()` takes the view away. */
  function lender() {
    let pump: (cx: unknown) => void = () => {};
    let here = true;
    const cx = {
      timer: {
        after: () => {},
        every: (_ms: number, f: (cx: unknown) => void) => {
          pump = f;
        },
      },
      spawn: (f: () => Promise<unknown>) => void f(),
    };
    lib.lendTimer(cx, () => here);
    return {
      tick: () => pump(cx),
      drop: () => {
        here = false;
      },
    };
  }

  // Task P30.SS1.SH1.T133.
  it("a job queued before the first tick runs once, in the next view, when its view is dropped before that tick", async () => {
    (globalThis as Record<string, unknown>).__fvTimer = undefined;
    const first = lender();
    let runs = 0;
    const got = lib.freeTask(async () => ++runs);
    first.drop();
    const next = lender();
    first.tick();
    expect(runs).toBe(0);
    next.tick();
    next.tick();
    expect(await got).toBe(1);
    await new Promise((r) => setTimeout(r, 1100)); // past the time limit of a job nobody started
    next.tick();
    expect(runs).toBe(1);
  });

  it("nor does the next view run it again when the time limit ran it first", async () => {
    (globalThis as Record<string, unknown>).__fvTimer = undefined;
    const first = lender();
    let runs = 0;
    const got = lib.freeTask(async () => ++runs);
    first.drop();
    const next = lender();
    expect(await got).toBe(1); // no tick for a second
    next.tick();
    await Promise.resolve();
    expect(runs).toBe(1);
  });

  it("with no timer lent (or its view gone) the work runs as it is", async () => {
    lib.lendTimer({ timer: { after: () => {} } }, () => false);
    expect(await lib.freeTask(async () => "here")).toBe("here");
  });
});
