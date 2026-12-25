// Task P10.SS1.SH1.T237, the count: FleetView's own lib.js, run as 1, then 3 windows on one machine for 60 simulated
// seconds, each window with its own kept answers (as each real window has) and the reads its status bar makes: this
// machine's figures every 10 s, another machine's every 15 s, the spacedock list every 4 s and the machine's name every
// 30 s. Every fleetctl start is counted at the app's exec. With the shared answers, three windows start what one does.
// bun test test/t237-start-count.test.ts

import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

afterAll(() => setSystemTime());

async function count(windows: number): Promise<Record<string, number>> {
  const lib: Mod = await import(
    pathToFileURL(joinPath(p, modDir, "lib.js")).href
  );
  const starts: Record<string, number> = {};
  setExecHandler(async (_c, args = []) => {
    const a = args.map(String);
    const i = a[0] === "--fleet" ? 2 : 0;
    const k = a.slice(i, i + 2).join(" ");
    starts[k] = (starts[k] ?? 0) + 1;
    if (a.includes("stats"))
      return { code: 0, stdout: '{"cpu":{"usagePercent":5}}', stderr: "" };
    if (a.includes("here"))
      return { code: 0, stdout: '{"name":"pc","host":"pc"}', stderr: "" };
    return { code: 0, stdout: "[]", stderr: "" };
  });
  const t0 = Date.parse("2030-01-01T12:00:00Z") + windows * 3_600_000;
  setSystemTime(new Date(t0 - 1000));
  resetSharedStore();
  lib.resetReads();
  const RC = (globalThis as Mod).__fvReads;
  const own = Array.from({ length: windows }, () => new Map());
  for (let s = 0; s < 60; s++) {
    setSystemTime(new Date(t0 + s * 1000));
    for (let w = 0; w < windows; w++) {
      // This window's own kept answers.
      RC.cache.clear();
      for (const [k, v] of own[w] as Map<string, unknown>) RC.cache.set(k, v);
      const tick = s + w; // the windows were opened at different moments
      if (tick % 10 === 0)
        await lib.hp(["stats"], { json: true, path: "/fleet" }, 15000);
      if (tick % 15 === 0)
        await lib.hp(["stats"], { fleet: "mac", json: true }, 14000);
      if (tick % 4 === 0) await lib.hp(["spacedock", "ls"], { json: true });
      if (tick % 30 === 0) await lib.hp(["sector", "here"], { json: true });
      own[w] = new Map(RC.cache);
    }
  }
  return starts;
}

describe("fleetctl starts in 60 s", () => {
  test("three windows start no more than one", async () => {
    const one = await count(1);
    const three = await count(3);
    console.log(`T237 starts in 60 s, 1 window: ${JSON.stringify(one)}`);
    console.log(`T237 starts in 60 s, 3 windows: ${JSON.stringify(three)}`);
    // stats: at most once per 10 s interval for this machine and once per 15 s round for the other one.
    expect(three.stats ?? 0).toBeLessThanOrEqual(6 + 4 + 1);
    expect(three["sector here"] ?? 0).toBeLessThanOrEqual(1);
    expect(three["spacedock ls"] ?? 0).toBeLessThanOrEqual(
      one["spacedock ls"] ?? 0,
    );
    expect(three.stats ?? 0).toBeLessThanOrEqual((one.stats ?? 0) + 1);
  });
});
