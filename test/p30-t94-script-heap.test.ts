// Task P30.SS1.SH1.T94: the window's script heap stays clear of Herdr's 256 MiB ceiling, where herdr-app 0.1.21 crashes
// (docs/development.md, "The window's script heap"). Three things filled it: inner functions that held themselves and a
// whole plan, results kept that nothing could use again, and a second copy of FleetView at each update.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { selfHolding } from "./helpers/self-holding.ts";
import "./herdr-mod-mock.ts";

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
