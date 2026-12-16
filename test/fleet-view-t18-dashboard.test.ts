// P1.SS2.SH1.T18 batch 3: Dashboard & status bar fixes (waiting-for-orders count, Needs you subtitle, multi-fleet tokens).
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setTerminalsList } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, dir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Dashboard and status bar fixes (P1.SS2.SH1.T18 batch 3)", () => {
  let lib: Mod;
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  it("status bar counts blocked Commanders as waiting for orders even when tasksKnown is false", () => {
    setTerminalsList([
      {
        address: "t15",
        name: "cmd-p1.ss2.sh1.t15",
        state: "live",
        status: "blocked",
        agent: "codex",
      },
      {
        address: "t10",
        name: "cmd-p1.ss2.sh1.t10",
        state: "live",
        status: "idle",
        agent: "claude-code",
      },
    ]);
    const proj = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      agents: [
        {
          name: "cmd-p1.ss2.sh1.t15",
          commander: true,
          term: { address: "t15", state: "blocked" },
        },
        {
          name: "cmd-p1.ss2.sh1.t10",
          commander: true,
          term: { address: "t10", state: "idle" },
        },
      ],
      tasks: [],
    };
    const withTasks = lib.shipCounts([proj], { tasksKnown: true });
    const withoutTasks = lib.shipCounts([proj], { tasksKnown: false });
    expect(withTasks.waiting).toBe(1);
    expect(withoutTasks.waiting).toBe(1);
    expect(withoutTasks.review).toBe(1);
  });

  it("merges daily token usage across both machines for Dashboard Tokens today and chart", () => {
    const mac = {
      days: [
        {
          day: "2026-11-27",
          agents: {
            claude: {
              input: 100,
              output: 200,
              cacheRead: 1000,
              cacheWrite: 50,
            },
            codex: { input: 10, output: 20, cacheRead: 30, cacheWrite: 0 },
          },
        },
      ],
    };
    const pc = {
      days: [
        {
          day: "2026-11-26",
          agents: { claude: { input: 500, output: 500 } },
        },
        {
          day: "2026-11-27",
          agents: { claude: { input: 300, output: 400, cacheRead: 2000 } },
        },
      ],
    };
    expect(dash.mergeUsageDays([mac, pc])).toEqual({
      "2026-11-26": { claude: 1000, codex: 0, gemini: 0, agy: 0 },
      "2026-11-27": { claude: 4050, codex: 60, gemini: 0, agy: 0 },
    });
  });

  it("Needs you tile subtitle breaks down the same mailbox items the tile counts", () => {
    const d = src("dashboard.js");
    expect(d).toContain("const needsMail = G.needs.filter((r) => !r.waiting);");
    expect(d).toContain("needsSub(needsMail)");
    expect(d).not.toContain("needsSub(G.needs)");
    // Bug B19: every reachable fleet, whatever the saved fleet selector says (it read `targetFleets(sel, ...)`).
    expect(d).toContain("usageFleets(await loadFleetChoices())");
  });
});
