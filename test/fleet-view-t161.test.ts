// Task 161: a live upgrade reloads only the layout on screen. A view of the layout that was hidden keeps the
// old build; when it is rendered again it asks for its layout to be rebuilt, and the old build's timers end.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { runCalls, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const withNewerBuild = <T>(fn: () => T): T => {
  const g = globalThis as { __fvBuildNow?: unknown };
  const current = g.__fvBuildNow;
  g.__fvBuildNow = {}; // a newer build of lib.js loaded: this one is the old build
  try {
    return fn();
  } finally {
    g.__fvBuildNow = current; // other test files in this process still hold the build they imported
  }
};

describe("a hidden layout takes the new build when shown (task 161)", () => {
  it("the current build asks for nothing", async () => {
    const lib: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    );
    runCalls.length = 0;
    expect(lib.staleRenew(null, 1000)).toBe(false);
    expect(runCalls.filter((c) => c.name === "layout.switch")).toHaveLength(0);
  });

  it("an old build asks once for its layout to be rebuilt, again only after 10 s", async () => {
    const lib: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    );
    sharedStore.set("layout", "fleet-view-lcars");
    runCalls.length = 0;
    withNewerBuild(() => {
      expect(lib.staleRenew(null, 100000)).toBe(true);
      expect(lib.staleRenew(null, 100500)).toBe(true);
      expect(lib.staleRenew(null, 105000)).toBe(true);
      expect(lib.staleRenew(null, 111000)).toBe(true);
    });
    const sw = runCalls.filter((c) => c.name === "layout.switch");
    expect(sw).toHaveLength(2);
    expect(sw[0]?.args).toEqual({ name: "fleet-view-lcars" });
    sharedStore.delete("layout");
  });

  it("a view's render of an old build shows an updating line, not frozen data", async () => {
    const src = await Bun.file(joinPath(p, modDir, "views.js")).text();
    expect(src).toContain("staleRenew(cx)");
    expect(src).toContain('div().child("Updating…")');
  });

  it("the LCARS timers end with their build", async () => {
    const lib: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    );
    const src = await Bun.file(joinPath(p, modDir, "lcars.js")).text();
    expect(src).not.toContain("cx.timer.every(");
    expect(src).toContain("isCurrentBuild");
    // repeat() cancels once its guard turns false, which is what isCurrentBuild does for an old build.
    let cancelled = false;
    const ticks: Array<(cx: unknown) => void> = [];
    const cx = {
      timer: {
        every: (_ms: number, fn: (cx: unknown) => void) => {
          ticks.push(fn);
          return {
            cancel() {
              cancelled = true;
            },
          };
        },
      },
    };
    lib.repeat(cx, 1000, () => {}, lib.isCurrentBuild);
    ticks[0]?.(cx);
    expect(cancelled).toBe(false);
    withNewerBuild(() => ticks[0]?.(cx));
    expect(cancelled).toBe(true);
  });
});
