// P8.SS1.SH1.T69: on the Dashboard's Activity board a click on a project (its legend entry or its part of a bar)
// shows that project's activity alone, on a scale of its own; a second click on it, or "All projects", shows
// every project again on the full scale.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const dashSrc = readFileSync(joinPath(p, dir, "dashboard.js"), "utf8");
const chartSrc = readFileSync(joinPath(p, dir, "charts.js"), "utf8");
const palSrc = readFileSync(joinPath(p, dir, "palette.js"), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const act = [
  { name: "FleetCommand", color: "#c98a62", v: [40, 10, 30] },
  { name: "wipEout", color: "#6aa58f", v: [2, 5, 1] },
  { name: "Other", color: "#6b6b80", v: [0, 1, 3] },
];

describe("Dashboard Activity filter (P8.SS1.SH1.T69)", () => {
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  it("all projects: every series shown, scale is the highest day's total", () => {
    const v = dash.actView(act, null);
    expect(v.sel).toBeNull();
    expect(v.shown.map((x: Mod) => x.name)).toEqual([
      "FleetCommand",
      "wipEout",
      "Other",
    ]);
    expect(v.max).toBe(42);
    expect(v.total).toBe(92);
  });

  it("one project: only its series, scale is its own highest day", () => {
    const v = dash.actView(act, "wipEout");
    expect(v.sel).toBe("wipEout");
    expect(v.shown.map((x: Mod) => x.name)).toEqual(["wipEout"]);
    expect(v.max).toBe(5);
    expect(v.total).toBe(8);
  });

  it("the name matches whatever its case; a project no longer listed falls back to all", () => {
    expect(dash.actView(act, "fleetcommand").sel).toBe("FleetCommand");
    expect(dash.actView(act, "fleetcommand").max).toBe(40);
    const gone = dash.actView(act, "Removed");
    expect(gone.sel).toBeNull();
    expect(gone.max).toBe(42);
  });

  it("a project with no events keeps a scale of at least 1", () => {
    expect(
      dash.actView([{ name: "Quiet", color: "#000", v: [0, 0, 0] }], "Quiet")
        .max,
    ).toBe(1);
  });

  it("a click selects a project; a second click on it, or All projects, clears it", () => {
    expect(dash.actToggle(null, "wipEout")).toBe("wipEout");
    expect(dash.actToggle("wipEout", "FleetCommand")).toBe("FleetCommand");
    expect(dash.actToggle("wipEout", "wipEout")).toBeNull();
    expect(dash.actToggle("WIPEOUT", "wipEout")).toBeNull();
  });

  it("the chart is drawn from the filtered series at the filtered scale", () => {
    expect(dashSrc).toMatch(/actView\(X\.act, shared\("mp\.dashAct"\)\)/);
    expect(dashSrc).toMatch(
      /columnChart\(t, "mp-dk-actc", cols, \{[^}]*max: V\.max/,
    );
    // The legend entries and "All projects" are clickable and the selected one is marked.
    expect(dashSrc).toContain('"mp-dk-act-all", "All projects"');
    expect(dashSrc).toMatch(/mp-dk-act-l\$\{i\}/);
  });

  it("a bar's segment is clickable and names its series", () => {
    expect(chartSrc).toMatch(/onSeg/);
    expect(chartSrc).toMatch(/\$\{id\}-c\$\{i\}-s\$\{k0\}/);
  });

  it("a command selects a project or all, for checks and screenshots", () => {
    expect(palSrc).toMatch(/dash-act\[:=\]/);
  });
});
