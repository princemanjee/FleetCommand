// P1.SS2.SH1.T18 batch 1: Machines screens re-walk on Mac (real window, both machines).
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, dir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Machines screens fixes (P1.SS2.SH1.T18 batch 1)", () => {
  let vm: Mod;
  beforeAll(async () => {
    resetSharedStore();
    vm = await import(pathToFileURL(joinPath(p, dir, "vmview.js")).href);
  });

  it("marks a loose agent on its own machine as fixed 'lives here' in Machine > Access", () => {
    const mac = { name: "macos", here: true, local: true, herdr: true };
    const pc = { name: "prince-desktop", here: false, herdr: true };
    const macLoose = {
      slug: "loose-t1",
      name: "fleet-watcher",
      fleet: "local",
      loose: true,
      machines: ["macos"],
      agents: [{ name: "fleet-watcher" }],
    };
    const pcLoose = {
      slug: "loose-t2",
      name: "fleet-watcher",
      fleet: "prince-desktop",
      local: false,
      loose: true,
      machines: ["prince-desktop"],
      agents: [{ name: "fleet-watcher" }],
    };
    expect(vm.attachState(macLoose, mac)).toMatchObject({
      on: true,
      fixed: "lives here",
    });
    expect(vm.attachState(pcLoose, pc)).toMatchObject({
      on: true,
      fixed: "lives here",
    });
    expect(vm.attachState(pcLoose, mac).fixed).toBeNull();
  });

  it("disambiguates duplicate project and loose-agent chips across fleets with their machine name", () => {
    const macFc = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      fleet: "local",
      local: true,
    };
    const pcFc = {
      slug: "prince-desktop:FleetCommand",
      name: "FleetCommand",
      fleet: "prince-desktop",
      local: false,
    };
    const unique = {
      slug: "local:REA",
      name: "REA",
      fleet: "local",
      local: true,
    };
    const all = [macFc, pcFc, unique];
    expect(vm.attachChipLabel(unique, all)).toBe("REA");
    expect(vm.attachChipLabel(pcFc, all)).toBe("FleetCommand · prince");
    expect(vm.attachChipLabel(macFc, all)).toMatch(
      /^FleetCommand · (Mac|PC|Linux)$/,
    );
  });

  it("colors high Memory and Disk meters consistently with All machines", () => {
    expect(vm.loadMeterColor(94, "#6ea8e0")).toBe("#d57c74");
    expect(vm.loadMeterColor(83, "#6ea8e0")).toBe("#d4a35a");
    expect(vm.loadMeterColor(44, "#6ea8e0")).toBe("#6ea8e0");
  });

  it("hides Delete machine on this machine, avoids duplicate Description, and keeps Lights controls visible", () => {
    expect(src("toolbar.js")).toContain('!m.here && engineHas("vm", "rm")');
    expect(src("actions.js")).toContain('!m.here && engineHas("vm", "rm")');
    expect(src("toolbar.js")).toContain('metrics: "Metrics"');
    expect(src("vmview.js")).toContain(
      "const showDesc = Boolean(m.desc) && m.desc !== connText;",
    );
    expect(src("workspace.js")).toContain("const compact = cw < 680;");
    expect(src("toolbar.js")).toContain('id("mp-tutorial").flex_none()');
  });
});
