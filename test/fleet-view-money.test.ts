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
      month: {
        since: "2026-11-01",
        until: "2026-11-27",
        total: tot(90, 456.7),
      },
    };
    const st = { panel, err: null, logs: null, logsWeek: null };
    expect(spend.spendTile(st).value).toBe("$1.50");
    expect(spend.spendWeek(st)).toEqual({
      value: "$123",
      // The gateway's days are UTC's, and in the evening here that is tomorrow: the line says so.
      sub: "21–27 Nov UTC · 40 requests",
      tone: "ok",
    });
    expect(spend.spendMonth(st).sub).toBe("1–27 Nov UTC · 90 requests");
    expect(spend.utcSpan("2026-11-28", "2026-12-04")).toBe("28 Nov–4 Dec UTC");
    expect(spend.utcSpan("2026-12-01", "2026-12-01")).toBe("1 Dec UTC");
    expect(spend.spendMonth(st).value).toBe("$457");
    expect(spend.moneyLine(st, { hist: null })).toBe(
      "$1.50 TODAY · $123 THIS WEEK · $457 THIS MONTH",
    );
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

  it("this month (P8.SS1.SH1.T47): the panel's month, else the session-log estimate from the 1st", () => {
    const usage = [
      {
        days: [
          {
            day: "2026-10-31",
            agents: { claude: { input: 1, output: 1, costUsd: 50 } },
          },
          {
            day: "2026-11-01",
            agents: { claude: { input: 1, output: 1, costUsd: 4 } },
          },
          {
            day: "2026-11-27",
            agents: { codex: { input: 1, output: 1, costUsd: 3.5 } },
          },
        ],
      },
    ];
    const logsMonth = spend.logSpend(usage, "2026-11-27", "2026-11-01");
    const st = {
      panel: null,
      err: DOWN,
      logs: null,
      logsWeek: null,
      logsMonth,
    };
    expect(spend.spendMonth(st).value).toBe("~$7.50");
    expect(spend.spendMonth(st).sub).toContain("estimate");
    expect(spend.localMonthStart(new Date(2026, 10, 27, 20))).toBe(
      "2026-11-01",
    );
    expect(spend.localMonthStart(new Date(2027, 0, 1, 0, 30))).toBe(
      "2027-01-01",
    );
    expect(
      spend.spendMonth({ panel: { total: tot(1, 1) }, err: null }).value,
    ).toBe("—");
  });

  it("the mod's month start matches fleetctl spend panel's", async () => {
    const { monthStart } = await import("../src/spend-panel.ts");
    for (const d of ["2026-11-27", "2026-12-01", "2027-02-28"])
      expect(spend.utcMonthStart(d)).toBe(monthStart(d));
  });

  it("since the first record: says the date and estimate, never all-time; fleets added up", () => {
    const a = {
      fleet: "local",
      json: {
        since: "2026-07-29",
        until: "2026-11-27",
        total: { tokens: 10, cost_usd: 100 },
        sources: [
          {
            id: "session-logs:claude",
            label: "Claude Code session logs",
            counted: true,
            cost_usd: 100,
            since: "2026-07-29",
            until: "2026-11-27",
            method: "session-logs",
          },
        ],
      },
    };
    const b = {
      fleet: "mac",
      json: {
        since: "2023-09-18",
        until: "2026-11-26",
        total: { tokens: 5, cost_usd: 23.5 },
        sources: [
          {
            id: "chatgpt",
            label: "ChatGPT",
            counted: true,
            cost_usd: 23.5,
            since: "2023-09-18",
            until: "2026-10-07",
            method: "text-estimate",
          },
          {
            id: "claude_code",
            label: "Claude Code (MemPalace copy)",
            counted: false,
            cost_usd: 0,
            since: null,
            until: null,
            method: "duplicate",
          },
        ],
      },
    };
    const hist = spend.mergeHistories([a, b, { fleet: "old", json: null }]);
    expect(hist.since).toBe("2023-09-18");
    expect(hist.total.cost_usd).toBe(123.5);
    expect(hist.sources.map((s: { label: string }) => s.label)).toContain(
      "ChatGPT (mac)",
    );
    const x = spend.spendSince({ hist, err: null });
    expect(x).toEqual({
      label: "Since 18 Sep 2023",
      value: "~$124",
      sub: "estimate · 2 sources",
      tone: "ok",
    });
    expect(spend.sourceDays(b.json.sources[0])).toBe(
      "18 Sep 2023 – 7 Oct 2026",
    );
    expect(spend.sourceDays(b.json.sources[1])).toBe("undated");
    const st = {
      panel: {
        total: tot(0, 0),
        week: { since: "s", until: "d", total: tot(0, 0) },
        month: { since: "s", until: "d", total: tot(0, 0) },
      },
      err: null,
    };
    expect(spend.moneyLine(st, { hist })).toBe(
      "$0 TODAY · $0 THIS WEEK · $0 THIS MONTH · ~$124 SINCE 18 SEP 2023",
    );
    expect(
      spend.spendSince({ hist: null, err: "mac: unknown --period" }).value,
    ).toBe("—");
    expect(spend.spendSince({ hist: null, err: null }).tone).toBe("wait");
    // A fleet without history: no part-total (it read below the all-fleet month in his window); the line says who.
    const part = spend.spendSince({
      hist,
      err: "mac: unknown --period",
      missing: ["mac"],
    });
    expect(part.value).toBe("—");
    expect(part.sub).toBe(
      "mac: no history yet (older fleetctl) · the rest ~$124",
    );
    expect(spend.moneyLine(st, { hist, err: "mac: x", missing: ["mac"] })).toBe(
      "$0 TODAY · $0 THIS WEEK · $0 THIS MONTH",
    );
    // P8.SS1.SH1.T48: history read from this machine only while the month read both (the Mac left out of that
    // read, no error): his window showed Since ~$13391 under This month ~$19592. A fleet the month counted and
    // the history did not read is missing too.
    const onlyHere = { hist, err: null, fleets: ["local"] };
    const both = { ...st, fleets: ["local", "mac"] };
    const gap = spend.spendSince(onlyHere, both);
    expect(gap.value).toBe("—");
    expect(gap.sub).toBe(
      "mac: no history yet (older fleetctl) · the rest ~$124",
    );
    expect(spend.moneyLine(both, onlyHere)).toBe(
      "$0 TODAY · $0 THIS WEEK · $0 THIS MONTH",
    );
    expect(
      spend.spendSince({ ...onlyHere, fleets: ["local", "mac"] }, both).value,
    ).toBe("~$124");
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
    const ma = { ...a, month: { since: "m", until: "d", total: tot(4, 10) } };
    const mb = { ...b, month: { since: "m", until: "d", total: tot(5, 2.5) } };
    expect(fleetsel.mergeSpendPanels([ma, mb]).month.total.cost_usd).toBe(12.5);
    expect(fleetsel.mergeSpendPanels([ma, b]).month).toBeNull();
  });

  it("the strip is on the Dashboard, every Overview, All machines and the LCARS status line", () => {
    const src = (f: string) => readFileSync(joinPath(p, dir, f), "utf8");
    // From the live values the strip's slow reads wait a few seconds (`{ later }`, P26.SS4.SH1.T1); it is still drawn.
    expect(src("dashboard.js")).toMatch(/moneyStrip\(t, "mp-dk-money", cx[,)]/);
    expect(src("workspace.js")).toContain(
      'moneyStrip(t, "mp-ov-money", this.rcx)',
    );
    expect(src("vmview.js")).toContain('moneyStrip(t, "mp-mo-money", cx)');
    expect(src("lcars.js")).toContain("moneyLine()");
    const sv = src("spendview.js");
    expect(sv).toContain('"Spent today"');
    expect(sv).toContain('"Spent this week"');
    expect(sv).toContain('"Spent this month"');
    expect(sv).toContain("since.label");
    // Bug B19: the Spend page's strip alone follows the fleet selector.
    expect(sv).toContain('moneyStrip(t, "mp-sp-money", cx, { whole: false })');
    expect(src("lcars.js")).toContain("ensureHistory(cx, true)");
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
