// P1.SS2.SH1.T12: the Mac Dashboard's chart legends. The Activity legend named FleetCommand twice in one
// colour (the project is a spacedock on the Mac and another on the PC), and the legends, drawn beside the
// title in its fixed-height row, wrapped onto lines over the panel's top edge.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = readFileSync(joinPath(p, dir, "dashboard.js"), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Dashboard chart legends (P1.SS2.SH1.T12)", () => {
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  it("one project on two machines is one Activity series, its events added", () => {
    const day = (ts: string) => Number(ts.slice(8, 10)) - 1;
    const sd = (
      fleet: string,
      name: string,
      remote: string | null,
      days: string[],
    ) => ({
      slug: `${fleet}:${name}`,
      name,
      fleet,
      remote,
      color: "#c98a62",
      events: days.map((d) => ({ ts: `2026-11-${d}T10:00:00Z` })),
    });
    const per = dash.activityByProject(
      [
        sd("local", "FleetCommand", null, ["01", "02"]),
        sd(
          "prince-desktop",
          "FleetCommand",
          "github.com/princemanjee/fleetcommand",
          ["02", "03"],
        ),
        sd("local", "wipEout", null, ["03"]),
      ],
      5,
      day,
    );
    expect(per.map((x: Mod) => x.name)).toEqual(["FleetCommand", "wipEout"]);
    expect(per[0].v).toEqual([1, 2, 1, 0, 0]);
    expect(per[1].v).toEqual([0, 0, 1, 0, 0]);
  });

  it("each chart's legend sits on its own wrapping line, not in the fixed-height title row", () => {
    expect(src).not.toMatch(/head\([^\n]*legend\(/);
    for (const title of ["Activity", "Tokens per day", "Tasks throughput"])
      expect(src).toContain(`chartHead(t, "${title}"`);
    expect(src).toMatch(/const chartHead = [^\n]*v_flex\(\)/);
  });

  it("every stat tile opens what it counts on a click", () => {
    const tiles = src.slice(
      src.indexOf('label: "Agents working"'),
      src.indexOf("for (let i = 0; i < T6.length"),
    );
    const labels = [...tiles.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual([
      "Agents working",
      "Needs you",
      "Blocked · waiting on you",
      "Tasks done · 7d",
      "Open tasks",
      "Machines online",
      "Spend today",
      "Dollars wasted",
      "Not landed",
      "Tokens today",
    ]);
    const parts = tiles
      .split(/(?=\{ label: "|\[\{ label: ")/)
      .filter((x) => x.includes("label:"));
    for (const part of parts) expect(part).toContain("onClick:");
    expect(tiles).toContain('kind: "tasks-page"');
  });
});
