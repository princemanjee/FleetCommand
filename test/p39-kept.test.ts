// Task P39.SS2.SH2.T1, the First Mate's note of 2 Jan 2027 (from the measured window memory, P32.SS1.SH2.T56): what a
// command answered is not held after the call.
import { afterEach, beforeEach, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(
  new URL("../mods/fleet-view/lib.js", import.meta.url).href
);

let restore: () => void;
beforeEach(() => {
  restore = mock.keepModState();
  lib.resetReads();
});
afterEach(() => {
  restore();
  lib.resetReads();
});

test("a large answer is not kept as text past its few seconds, and a changed one is still seen", async () => {
  let out = `{"items":"${"x".repeat(1_000_000)}"}`;
  mock.setExecHandler(async () => ({ code: 0, stdout: out, stderr: "" }));
  const read = (root: string) =>
    lib.fleetctlFor("local", ["plan", "export"], { root });
  await read("/a");
  const now = Date.now;
  try {
    // Past the time its answer is used for, the next read lets it go.
    Date.now = () => now() + lib.READ_TTL + 1;
    out = "{}";
    await read("/b");
  } finally {
    Date.now = now;
  }
  // Counted where the mod keeps its answers, so that this fails on the code without the mend.
  const kept = (globalThis as Any).__fvReads;
  const chars = [
    ...[...kept.last.values()],
    ...[...kept.cache.values()].map((x: Any) => x.r.out),
  ].join("").length;
  expect(chars).toBeLessThan(1000);
  // The same large answer again is no change; another one is.
  const before = kept.changed;
  out = "y".repeat(10_000);
  await read("/c");
  expect(kept.changed).toBe(before + 1);
  kept.cache.clear();
  await read("/c");
  expect(kept.changed).toBe(before + 1);
});
