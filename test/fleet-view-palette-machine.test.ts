// Task P1.SS2.SH1.T11, seen on the Mac: the palette listed FleetCommand twice (the Mac's and the PC's)
// and both spacedocks' agents and tasks, with nothing to tell which machine each row was on.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const src = readFileSync(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "palette.js"),
  "utf8",
);
// The per-project rows: the agents' (agentEntries) and load(), which calls it.
const load = src.slice(
  src.indexOf("  agentEntries("),
  src.indexOf("loadMachines()", src.indexOf("  async load() {")),
);

describe("palette: a row on another machine names it (P1.SS2.SH1.T11)", () => {
  it("adds the fleet's label only for a project that is not this fleet's", () => {
    expect(load).toContain(
      'const on = (text) => [text, p.local === false ? p.fleetLabel || p.fleetName || p.fleet : null].filter(Boolean).join(" · ");',
    );
  });

  it("project, agent, start/stop and task rows all use it", () => {
    expect(load).toContain("sub: on(agentsText(p))");
    expect(load).toContain('sub: on(p.loose ? "loose agent" : p.name)');
    expect(load.match(/sub: on\(p\.name\)/g)?.length).toBe(2);
    expect(load).toContain(
      "sub: `${on(p.name)} · a start request firstmate reads`",
    );
    expect(load).toContain(
      "sub: `${on(p.name)} · ${TASK_EN[x.status] ?? x.status}`",
    );
    // No row in the per-project loop names the project alone any more.
    expect(load).not.toMatch(/sub: p\.name\b/);
    expect(load).not.toMatch(/sub: `\$\{p\.name\} · /);
  });
});
