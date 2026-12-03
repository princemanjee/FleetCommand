// Bug B38 (P10.SS1.SH1.T49): after herdr-app updated itself to 0.1.19/0.1.20 on 3 Dec, the Dashboard's
// charts (Activity, Tokens per day, Tasks throughput) drew their bars up over the stat tiles above them.
// The plot box sits in a column (v_flex) and was flex_1() with h(h): flex_1's zero basis now wins over
// h in the app's layout, so the plot was 0 px tall and the bars, anchored to its bottom, rose upward.
// The chart is rendered through FleetView's stub harness with element recording on, and the plot box
// is read back: it must take its height from h alone (flex_none, no flex_1).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const has = (e: unknown, name: string) => ops(e).some(([n]) => n === name);
const arg = (e: unknown, name: string) =>
  ops(e).find(([n]) => n === name)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
const byId = (e: unknown, id: string): unknown =>
  arg(e, "id") === id
    ? e
    : children(e)
        .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
        .find(Boolean);

const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#0af",
  border: "#333333",
  hover: "#111",
};
const cols = Array.from({ length: 30 }, (_, i) => ({
  label: `Nov ${i + 1}`,
  segs: [
    [i + 1, "#c98a62"],
    [2, "#6aa58f"],
  ],
}));

describe("Dashboard charts keep their height under herdr-app 0.1.19+ (bug B38)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let charts: any;
  beforeAll(async () => {
    charts = await import(pathToFileURL(joinPath(p, modDir, "charts.js")).href);
    setRecordElements(true);
  });
  afterAll(() => setRecordElements(false));

  for (const h of [110, 170, 220]) {
    it(`the plot box is ${h} px tall by its own height, not by flex_1`, () => {
      const chart = charts.columnChart(theme, "c", cols, { h });
      const plot = byId(chart, "c-plot");
      expect(plot).toBeDefined();
      expect(arg(plot, "h")).toBe(h);
      expect(has(plot, "flex_none")).toBe(true);
      expect(has(plot, "flex_1")).toBe(false);
      expect(has(plot, "w_full")).toBe(true);
    });
  }

  it("the tallest bar fits inside the plot box", () => {
    const h = 170;
    const chart = charts.columnChart(theme, "d", cols, { h });
    const plot = byId(chart, "d-plot");
    const heights: number[] = [];
    const walk = (e: unknown) => {
      if (e && typeof e !== "string" && e !== plot) {
        const v = arg(e, "h");
        if (typeof v === "number" && has(e, "flex_none")) heights.push(v);
      }
      for (const c of children(e)) if (c && typeof c !== "string") walk(c);
    };
    for (const c of children(plot)) walk(c);
    expect(heights.length).toBeGreaterThan(0);
    // The segments of one column add up to at most the plot's height.
    expect(Math.max(...heights)).toBeLessThanOrEqual(h);
  });
});
