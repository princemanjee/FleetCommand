// Task P10.SS1.SH1.T110: the Spend page's totals from session logs rise while agents work, and each machine reads
// them at its own moment (16 Dec 2026: the Mac fleet's row read ~$85.92 on the Mac, ~$85.96 on the PC and ~$85.99
// on the ROG). The screen check takes two Spend lines that differ only in dollar amounts as the same line when the
// gap is no more than the fleet can spend between the machines' reads; a bigger gap, other words, or a machine
// that did not say when it drew stays a difference.
import { describe, expect, test } from "bun:test";
import {
  canonFleet,
  compareRun,
  LIVE_SPEND_USD_PER_MIN,
  liveAllowance,
  type MachineRender,
  type MachineResult,
  pairLiveTotals,
  SKEW_MS,
} from "../src/screen-check.ts";
import type { PageRecord } from "../src/screen-check-render.ts";

const T0 = Date.parse("2026-12-16T19:50:00Z");
const spend = (choice: string, lines: string[]): PageRecord => ({
  page: "spend",
  choice,
  counts: { lines: lines.length },
  rows: lines.map((t) => `text|${t}`).sort(),
  projects: {},
  problems: [],
  text: lines,
  ms: 1,
});
const render = (
  host: string,
  sectors: Record<string, string>,
  pages: PageRecord[],
  window: { start: number; end: number } | null,
): MachineRender => ({
  modDir: "x",
  choices: [],
  pages,
  refused: [],
  here: { name: host, host },
  sectors,
  version: "t",
  ...(window ? { startedAt: window.start, endedAt: window.end } : {}),
});
const machine = (fleet: string, r: MachineRender): MachineResult => ({
  machine: canonFleet(r, "local"),
  fleet,
  ok: true,
  reason: "",
  note: "",
  render: r,
});
const row = (usd: string) =>
  `${usd} from session logs, outside StarFleet Command · 0 requests through StarFleet Command · PC, ROG not counted`;
// The Mac fleet's Spend page drawn on the Mac ("local") and on the PC ("mac"), two minutes each, 30 s apart.
const pair = (
  macUsd: string,
  pcUsd: string,
  o: { macWindow?: boolean; pcWindow?: boolean; pcLine?: string } = {},
) => {
  const mac = render(
    "MacStudio.local",
    { pc: "prince-desktop" },
    [spend("local", ["Spent today", macUsd, row(macUsd), "Since 11 Oct 2026"])],
    o.macWindow === false ? null : { start: T0, end: T0 + 120_000 },
  );
  const pc = render(
    "PRINCE-Desktop",
    { mac: "MacStudio.local" },
    [
      spend("mac", [
        "Spent today",
        pcUsd,
        o.pcLine ?? row(pcUsd),
        "Since 11 Oct 2026",
      ]),
    ],
    o.pcWindow === false ? null : { start: T0 + 30_000, end: T0 + 150_000 },
  );
  return compareRun([machine("local", mac), machine("mac", pc)], null);
};

describe("T110: a live Spend total read a moment apart is the same line", () => {
  test("the owner's 16 Dec numbers: ~$85.92 on the Mac, ~$85.96 on the PC: no difference", () => {
    expect(pair("~$85.92", "~$85.96")).toEqual([]);
    expect(pair("~$85.92", "~$85.99")).toEqual([]);
  });

  test("the allowance: what the fleet can spend from the first start to the last end, plus clock skew", () => {
    const a = { start: T0, end: T0 + 120_000 };
    const b = { start: T0 + 30_000, end: T0 + 150_000 };
    expect(liveAllowance(a, b)).toBeCloseTo(
      (LIVE_SPEND_USD_PER_MIN * (150_000 + SKEW_MS)) / 60_000,
    );
    expect(liveAllowance(a, undefined)).toBeNull();
  });

  test("a real difference stays one: a gap bigger than the allowance", () => {
    const d = pair("~$85.92", "~$92.40").map((x) => x.text);
    expect(d).toHaveLength(2);
    expect(d.join("\n")).toContain("~$85.92");
    expect(d.join("\n")).toContain("~$92.40");
  });

  test("a real difference stays one: the same amount but other words (a fleet not counted on one machine)", () => {
    const d = pair("~$85.92", "~$85.96", {
      pcLine:
        "~$85.96 from session logs, outside StarFleet Command · 0 requests through StarFleet Command · ROG not counted",
    }).map((x) => x.text);
    expect(d.some((t) => t.includes("ROG not counted"))).toBe(true);
  });

  test("a machine that did not say when it drew (an older build): amounts compared exactly", () => {
    expect(pair("~$85.92", "~$85.96", { pcWindow: false })).not.toEqual([]);
    expect(pair("~$85.92", "~$85.92", { pcWindow: false })).toEqual([]);
  });

  test("only the Spend page: a dollar amount elsewhere is compared exactly", () => {
    const r = pairLiveTotals(["text|~$1.00"], ["text|~$1.05"], 5);
    expect(r.paired).toHaveLength(1);
    const mac = render(
      "MacStudio.local",
      { pc: "prince-desktop" },
      [{ ...spend("local", ["~$1.00"]), page: "bugs" }],
      { start: T0, end: T0 + 1000 },
    );
    const pc = render(
      "PRINCE-Desktop",
      { mac: "MacStudio.local" },
      [{ ...spend("mac", ["~$1.05"]), page: "bugs" }],
      { start: T0, end: T0 + 1000 },
    );
    expect(
      compareRun([machine("local", mac), machine("mac", pc)], null),
    ).toHaveLength(2);
  });

  test("whole-dollar totals: the rounding of the amount shown counts", () => {
    // ~$580 and ~$583 a few minutes apart: within the allowance plus a dollar of rounding.
    expect(
      pairLiveTotals(["text|~$580"], ["text|~$583"], 2.5).paired,
    ).toHaveLength(1);
    expect(
      pairLiveTotals(["text|~$580"], ["text|~$590"], 2.5).paired,
    ).toHaveLength(0);
  });

  test("a line with no amount is never paired", () => {
    const r = pairLiveTotals(
      ["text|Spent today"],
      ["text|Spent this week"],
      100,
    );
    expect(r.onlyA).toEqual(["text|Spent today"]);
    expect(r.onlyB).toEqual(["text|Spent this week"]);
  });
});
