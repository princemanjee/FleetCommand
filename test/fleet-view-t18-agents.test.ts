// P1.SS2.SH1.T18 batch 2: Agents explorer, Project Agents tab, Overview summary, and Agent page.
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

describe("Agents screens fixes (P1.SS2.SH1.T18 batch 2)", () => {
  let lib: Mod;
  let ag: Mod;
  beforeAll(async () => {
    resetSharedStore();
    lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);
    ag = await import(pathToFileURL(joinPath(p, dir, "agentsview.js")).href);
  });

  it("compacts hierarchical Commander names so narrow rows stay distinguishable while plain names stay whole", () => {
    expect(lib.shortAgentName("cmd-p1.ss2.sh1.t18")).toBe("cmd-p1…t18");
    expect(lib.shortAgentName("cmd-p8.ss1.sh1.t50")).toBe("cmd-p8…t50");
    expect(lib.shortAgentName("first-mate")).toBe("first-mate");
    expect(lib.shortAgentName("fleet-watcher")).toBe("fleet-watcher");
  });

  it("derives machine access for spacedock agents when p.machines is empty", () => {
    const machines = [
      { name: "macos", here: true },
      { name: "prince-desktop", here: false },
    ];
    const pcProj = {
      slug: "prince-desktop:FleetCommand",
      fleet: "prince-desktop",
      machines: [],
    };
    const mate = { name: "first-mate", machines: [] };
    const acc = ag.agentMachineAccess(
      pcProj,
      mate,
      { machine: "prince-desktop", status: "done" },
      machines,
    );
    expect(acc).toEqual({
      "prince-desktop": { on: true, sudo: false },
      macos: { on: false, sudo: false },
    });

    const macProj = {
      slug: "local:FleetCommand",
      fleet: "local",
      machines: [],
    };
    const cmd = { name: "cmd-p1.ss2.sh1.t18", machines: [] };
    const macAcc = ag.agentMachineAccess(
      macProj,
      cmd,
      { machine: null, status: "working" },
      machines,
    );
    expect(macAcc).toEqual({
      macos: { on: true, sudo: false },
      "prince-desktop": { on: false, sudo: false },
    });
  });

  it("includes finished (done) agents in Project Overview summary and widens Name/Status columns", () => {
    const av = src("agentsview.js");
    expect(av).toContain('["done", "finished", INFO]');
    expect(av).toContain('["name", "Name", 230,');
    expect(av).toContain('["status", "Status", 124,');
    expect(src("sidebar.js")).toContain("display: shortAgentName(a.name)");
    expect(src("dashboard.js")).toContain("shortAgentName(r.name)");
  });
});
