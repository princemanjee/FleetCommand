// P8.SS1.SH1.T42: money spent in dollars, today and this week, large and plain, on every page the owner could call
// the dashboard (home Dashboard, each spacedock's Overview, the All machines page) and in the LCARS status line, seen
// from every space including the First Mate's HQ. All from the Spend page's one read.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const DOWN =
  "fleetctl spend panel: StarFleet Command is not reachable at http://127.0.0.1:20128 (connection refused or failed)";
const tot = (requests: number, cost_usd: number) => ({
  requests,
  cost_usd,
  input: 0,
  output: 0,
  cost_cents: 0,
  local_requests: 0,
  local_tokens: 0,
});

describe("dollars on the dashboards (P8.SS1.SH1.T42)", () => {
  let spend: Mod;
  let fleetsel: Mod;
  beforeAll(async () => {
    resetSharedStore();
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
    fleetsel = await import(
      pathToFileURL(joinPath(p, dir, "fleetsel.js")).href
    );
  });

  it("this week is the panel's week total; today stays the day's", () => {
    const panel = {
      total: tot(3, 1.5),
      week: { since: "2026-11-21", until: "2026-11-27", total: tot(40, 123.4) },
    };
    const st = { panel, err: null, logs: null, logsWeek: null };
    expect(spend.spendTile(st).value).toBe("$1.50");
    expect(spend.spendWeek(st)).toEqual({
      value: "$123",
      sub: "2026-11-21 to 2026-11-27 · 40 requests",
      tone: "ok",
    });
    expect(spend.moneyLine(st)).toBe("$1.50 TODAY · $123 THIS WEEK");
  });

  it("StarFleet Command down: the week is the session-log estimate over the last 7 local days", () => {
    const usage = [
      {
        days: [
          {
            day: "2026-11-20",
            agents: { claude: { input: 1, output: 1, costUsd: 100 } },
          }, // 8 days ago: left out
          {
            day: "2026-11-21",
            agents: { claude: { input: 1, output: 1, costUsd: 2 } },
          },
          {
            day: "2026-11-27",
            agents: { codex: { input: 1, output: 1, costUsd: 3.5 } },
          },
        ],
      },
    ];
    const logs = spend.logSpend(usage, "2026-11-27");
    const logsWeek = spend.logSpend(usage, "2026-11-27", "2026-11-21");
    const st = { panel: null, err: DOWN, logs, logsWeek };
    expect(spend.spendTile(st).value).toBe("~$3.50");
    expect(spend.spendWeek(st).value).toBe("~$5.50");
    expect(spend.localWeekStart(new Date(2026, 10, 27, 20))).toBe("2026-11-21");
    expect(spend.localWeekStart(new Date(2026, 11, 3, 1))).toBe("2026-11-27");
  });

  it("the mod's week start matches fleetctl spend panel's", async () => {
    const { weekStart } = await import("../src/spend-panel.ts");
    for (const d of ["2026-11-27", "2026-12-03", "2026-03-01", "2027-01-02"])
      expect(spend.utcWeekStart(d)).toBe(weekStart(d));
    expect(readFileSync(joinPath(p, dir, "spendview.js"), "utf8")).toContain(
      'hp(["spend"]',
    );
  });

  it("a panel without a week (an older fleetctl) says so rather than showing a wrong number", () => {
    const w = spend.spendWeek({
      panel: { total: tot(1, 1) },
      err: null,
      logs: null,
      logsWeek: null,
    });
    expect(w.value).toBe("—");
    expect(
      spend.spendWeek({ panel: null, err: null, logs: null, logsWeek: null })
        .tone,
    ).toBe("wait");
  });

  it("several fleets add their weeks; one without a week gives none", () => {
    const a = {
      day: "d",
      total: tot(1, 1),
      by: {},
      ships: [],
      agents: [],
      week: { since: "s", until: "d", total: tot(2, 2) },
    };
    const b = { ...a, week: { since: "s", until: "d", total: tot(3, 5.25) } };
    expect(fleetsel.mergeSpendPanels([a, b]).week.total.cost_usd).toBe(7.25);
    expect(
      fleetsel.mergeSpendPanels([a, { ...b, week: null }]).week,
    ).toBeNull();
  });

  it("the strip is on the Dashboard, every Overview, All machines and the LCARS status line", () => {
    const src = (f: string) => readFileSync(joinPath(p, dir, f), "utf8");
    expect(src("dashboard.js")).toContain('moneyStrip(t, "mp-dk-money", cx)');
    expect(src("workspace.js")).toContain(
      'moneyStrip(t, "mp-ov-money", this.rcx)',
    );
    expect(src("vmview.js")).toContain('moneyStrip(t, "mp-mo-money", cx)');
    expect(src("lcars.js")).toContain("moneyLine()");
    const sv = src("spendview.js");
    expect(sv).toContain('"Spent today"');
    expect(sv).toContain('"Spent this week"');
    expect(sv).toContain("T.text.display");
  });
});

describe("dashboard tiles show their numbers in full (P8.SS1.SH1.T42)", () => {
  it("tiles per row follow the room, never under TILE_MIN wide, rows evened out", async () => {
    resetSharedStore();
    const dash: Mod = await import(
      pathToFileURL(joinPath(p, dir, "dashboard.js")).href
    );
    const width = (cw: number, per: number) => (cw - 12 * (per - 1)) / per;
    // PC: 4096 px window at zoom 1.5, Mac: 1280 px window; and the old 1000 px case that gave 8 cut tiles.
    for (const cw of [600, 800, 1000, 1280, 1600, 2000, 2400]) {
      const per = dash.tilesPerRow(cw, 8, 12);
      if (per > 1) expect(width(cw, per)).toBeGreaterThanOrEqual(dash.TILE_MIN);
      expect(8 % per === 0 || Math.ceil(8 / per) * per - 8 < per).toBe(true);
    }
    expect(dash.tilesPerRow(1000, 8, 12)).toBe(3);
    expect(dash.tilesPerRow(1300, 8, 12)).toBe(4);
    expect(dash.tilesPerRow(2200, 8, 12)).toBe(8);
    expect(dash.tilesPerRow(300, 8, 12)).toBe(1);
  });
});
