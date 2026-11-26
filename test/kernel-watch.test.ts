import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fleetStartedSince,
  kernelSamplesPath,
  kernelTick,
  readKernelSnapshot,
} from "../src/kernel-watch.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";

const snap = (handles: number, started: number) => ({
  systemHandles: handles,
  pagedPoolBytes: 5 << 30,
  nonpagedPoolBytes: 3 << 30,
  processes: [
    { pid: 10, name: "git.exe", startedMs: started, handles: 1 },
    { pid: 11, name: "git.exe", startedMs: started, handles: 1 },
    { pid: 12, name: "bun.exe", startedMs: started, handles: 1 },
    { pid: 13, name: "chrome.exe", startedMs: started, handles: 1 },
    { pid: 14, name: "git.exe", startedMs: 0, handles: 1 },
  ],
});

test("growth over 20,000 in an hour wakes once and names fleet processes", () => {
  const home = mkdtempSync(join(tmpdir(), "kw-"));
  const wakes = wakeQueuePaths(home);
  const t0 = Date.UTC(2026, 10, 26, 10, 0, 0);
  expect(
    kernelTick({ fleetHome: home, wakes, now: t0, snapshot: snap(10_000, t0) }),
  ).toBe(false);
  expect(
    kernelTick({
      fleetHome: home,
      wakes,
      now: t0 + 30 * 60_000,
      snapshot: snap(25_000, t0),
    }),
  ).toBe(false);
  const t1 = t0 + 50 * 60_000;
  expect(
    kernelTick({
      fleetHome: home,
      wakes,
      now: t1,
      snapshot: snap(31_000, t0 + 1000),
    }),
  ).toBe(true);
  // the same hour does not wake again
  expect(
    kernelTick({
      fleetHome: home,
      wakes,
      now: t1 + 60_000,
      snapshot: snap(32_000, t0 + 1000),
    }),
  ).toBe(false);
  const files = readdirSync(wakes.pending).filter((f) => f.endsWith(".json"));
  expect(files.length).toBe(1);
  const w = JSON.parse(
    readFileSync(join(wakes.pending, files[0] as string), "utf8"),
  );
  expect(w.line).toContain("git x2");
  expect(w.line).toContain("bun x1");
  expect(w.line).not.toContain("chrome");
  expect(
    readFileSync(kernelSamplesPath(home), "utf8").trim().split("\n").length,
  ).toBe(4);
});

test("small growth and old samples do not wake; log stays rolling", () => {
  const home = mkdtempSync(join(tmpdir(), "kw-"));
  const wakes = wakeQueuePaths(home);
  const t0 = Date.UTC(2026, 10, 26, 10, 0, 0);
  kernelTick({ fleetHome: home, wakes, now: t0, snapshot: snap(10_000, t0) });
  expect(
    kernelTick({
      fleetHome: home,
      wakes,
      now: t0 + 61 * 60_000,
      snapshot: snap(50_000, t0),
    }),
  ).toBe(false);
  expect(
    kernelTick({
      fleetHome: home,
      wakes,
      now: t0 + 3 * 3_600_000,
      snapshot: snap(50_100, t0),
    }),
  ).toBe(false);
  expect(
    readFileSync(kernelSamplesPath(home), "utf8").trim().split("\n").length,
  ).toBe(2);
});

test("fleetStartedSince ignores old and non-fleet processes", () => {
  expect(fleetStartedSince(snap(1, 5000).processes, 1000)).toEqual([
    { name: "git", count: 2 },
    { name: "bun", count: 1 },
  ]);
});

test.skipIf(process.platform !== "win32")(
  "real read returns plausible kernel numbers",
  () => {
    const s = readKernelSnapshot();
    expect(s).toBeDefined();
    expect(s?.systemHandles).toBeGreaterThan(100);
    expect(s?.pagedPoolBytes).toBeGreaterThan(1 << 20);
    expect(s?.processes.some((p) => p.pid === 4)).toBe(true);
  },
);
