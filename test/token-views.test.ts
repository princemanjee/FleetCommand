// Task P20.SS2.SH1.T2: Tokens by Task, the drift flag, the per-day feed and FleetView's use of them.
// Run: bun test test/token-views.test.ts
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import type { LedgerRecord } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { recordsOfDay } from "../src/spend-panel.ts";
import {
  taskTokens,
  tokenDrift,
  tokensByTaskRows,
  tokensPerDay,
} from "../src/token-views.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const rec = (
  task: string,
  cls: string,
  input: number,
  output: number,
  ts = "2026-12-19T10:00:00.000Z",
): LedgerRecord => ({
  v: 1,
  id: `${task}-${cls}-${input}`,
  ts,
  kind: "usage.tokens",
  data: {
    task,
    session: `s-${task}`,
    class: cls,
    model: "m",
    turn: 1,
    input,
    cached: 5,
    cacheWrite: 1,
    output,
    source: cls,
  },
});
const RECORDS = [
  rec("T1", "claude-code", 1000, 500),
  rec("T2", "codex", 2000, 1000),
  rec("T3", "pi", 300, 100),
  rec("T4", "acp", 400, 100, "2026-12-18T09:00:00.000Z"),
];

describe("token views", () => {
  it("totals a Task from its records", () => {
    expect(taskTokens(RECORDS, "T1")).toMatchObject({
      input: 1000,
      output: 500,
      cached: 5,
      cacheWrite: 1,
      total: 1506,
      turns: 1,
    });
    expect(taskTokens(RECORDS, "nope")).toBeUndefined();
  });
  it("flags a Task only when both counts exist and differ by more than the allowed percent", () => {
    expect(tokenDrift({ input: 900, output: 100 }, 1000).flagged).toBe(false);
    expect(tokenDrift({ input: 900, output: 100 }, 1000).percent).toBe(0);
    const d = tokenDrift({ input: 900, output: 100 }, 1200);
    expect(d).toMatchObject({ flagged: true, percent: 16.7 });
    expect(tokenDrift({ input: 900, output: 100 }, 1200, 20).flagged).toBe(
      false,
    );
    expect(tokenDrift({ input: 900, output: 100 }, null).flagged).toBe(false);
  });
  it("Tokens by Task has a row for Claude, Codex, Pi and ACP Tasks and flags the seeded disagreement", () => {
    const omni = new Map([
      ["T1", { tokens: 1500, cost_usd: 0.5 }],
      ["T2", { tokens: 5000, cost_usd: 1.25 }],
    ]);
    const rows = tokensByTaskRows(RECORDS, omni, 10);
    expect(rows.map((r) => r.classes[0]).sort()).toEqual([
      "acp",
      "claude-code",
      "codex",
      "pi",
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.task, r]));
    expect(by.T1?.drift.flagged).toBe(false);
    expect(by.T2?.drift.flagged).toBe(true);
    expect(by.T2?.omni_cost_usd).toBe(1.25);
    expect(by.T3?.omni_cost_usd).toBeNull();
    expect(by.T3?.drift.flagged).toBe(false);
  });
  it("per-day totals and a day's records", () => {
    expect(tokensPerDay(RECORDS)["2026-12-18"]).toEqual({ acp: 506 });
    expect(recordsOfDay(RECORDS, "2026-12-19").length).toBe(3);
  });
});

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("FleetView reads the records", () => {
  let spend: Mod;
  let dash: Mod;
  let sel: Mod;
  beforeAll(async () => {
    resetSharedStore();
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
    sel = await import(pathToFileURL(joinPath(p, dir, "fleetsel.js")).href);
  });
  const rows = tokensByTaskRows(
    RECORDS,
    new Map([["T2", { tokens: 5000, cost_usd: 1.25 }]]),
  );
  it("the Spend page's row names the disagreement", () => {
    const t2 = rows.find((r) => r.task === "T2");
    expect(spend.driftNote(t2)).toContain("differs from OmniRoute by");
    expect(spend.driftNote(rows.find((r) => r.task === "T1"))).toBe("");
    expect(spend.tokenRows({ tokens_by_task: rows }).length).toBe(4);
    expect(spend.programName("pi")).toBe("Pi");
    expect(spend.programName("acp")).toBe("ACP");
  });
  it("two fleets' Tokens by Task are listed together", () => {
    const base = {
      day: "d",
      period: {},
      total: {},
      by: {},
      ships: [],
      agents: [],
    };
    const m = sel.mergeSpendPanels([
      { ...base, tokens_by_task: [rows[0]], token_drift_percent: 10 },
      { ...base, tokens_by_task: [rows[1]], token_drift_percent: 10 },
    ]);
    expect(m.tokens_by_task.length).toBe(2);
  });
  it("the Dashboard's tokens per day take the records over the session logs, with Pi and ACP as other", () => {
    const rep = {
      days: [
        {
          day: "2026-12-19",
          agents: {
            claude: { input: 99999, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        },
      ],
      tokens: {
        "2026-12-19": { "claude-code": 1506, codex: 3006, pi: 406, acp: 100 },
      },
    };
    expect(dash.usageDays(rep)["2026-12-19"]).toEqual({
      claude: 1506,
      codex: 3006,
      other: 506,
    });
    expect(dash.mergeUsageDays([rep])["2026-12-19"].other).toBe(506);
    // No records: the session-log figure stands.
    expect(dash.usageDays({ days: rep.days })["2026-12-19"].claude).toBe(99999);
  });
});
