// P1.SS2.SH1.T12: the Mac's Agents explorer showed FleetCommand as two groups in one colour (the project is a
// spacedock on the Mac and another on the PC). One project on two machines is one group, the First Mate first.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Agents explorer groups (P1.SS2.SH1.T12)", () => {
  let sb: Mod;
  beforeAll(async () => {
    resetSharedStore();
    sb = await import(pathToFileURL(joinPath(p, dir, "sidebar.js")).href);
  });

  it("one project on two machines is one group, its First Mate first; loose agents last", () => {
    const mac = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      fleet: "local",
      agents: [{ name: "cmd-t10" }, { name: "cmd-t12" }],
    };
    const pc = {
      slug: "prince-desktop:FleetCommand",
      name: "FleetCommand",
      fleet: "prince-desktop",
      agents: [{ name: "first-mate", firstMate: true }],
    };
    const wip = {
      slug: "local:wipEout",
      name: "wipEout",
      fleet: "local",
      agents: [{ name: "cmd-w1" }],
    };
    const loose = {
      slug: "loose-t14q",
      name: "fleet-watcher",
      loose: true,
      agents: [{ name: "fleet-watcher" }],
    };
    const projects = [mac, pc, wip, loose];
    const all = sb.allAgents(projects);
    const groups = sb.agentGroups(projects, all);
    expect(groups.map((g: Mod) => g.name)).toEqual([
      "FleetCommand",
      "wipEout",
      "Loose agents",
    ]);
    expect(groups[0].ag.map((x: Mod) => `${x.p.fleet}/${x.a.name}`)).toEqual([
      "prince-desktop/first-mate",
      "local/cmd-t10",
      "local/cmd-t12",
    ]);
    expect(groups[2].ag.map((x: Mod) => x.a.name)).toEqual(["fleet-watcher"]);
  });
});
