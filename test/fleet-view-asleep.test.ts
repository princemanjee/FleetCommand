// Task P16.SS2.SH1.T1: FleetView shows an asleep Commander as Asleep. `screen fleet` carries each fleet's
// `agent asleep --json` as groups[].asleep; lib.js withAsleep turns it into the spacedock's agent row (it has no
// terminal), and offWord names an agent with no live terminal "Asleep" rather than "Stopped".
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
let lib: any;
beforeAll(async () => {
  lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
});

const asleep = [
  {
    address: "-",
    name: "cmd-p16.ss2.sh1.t1",
    class: "claude-code",
    state: "asleep",
    task: "P16.SS2.SH1.T1",
    spacedock: "FleetCommand",
    asleep_since: "2026-12-18T20:00:00.000Z",
  },
  {
    address: "-",
    name: "cmd-other",
    class: "codex",
    state: "asleep",
    task: "T9",
    spacedock: "Elsewhere",
  },
];

describe("FleetView asleep Commanders", () => {
  it("adds an asleep Commander of this spacedock as an asleep row, and not another spacedock's", () => {
    const rows = lib.withAsleep([], asleep, "local", "FleetCommand");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "cmd-p16.ss2.sh1.t1",
      task: "P16.SS2.SH1.T1",
      commander: true,
      asleep: true,
      asleepSince: "2026-12-18T20:00:00.000Z",
    });
    expect(lib.offWord(rows[0])).toBe("Asleep");
    expect(lib.isAsleep({ agents: rows }, "cmd-p16.ss2.sh1.t1")).toBe(true);
  });

  it("marks a roster row of the same Task asleep, and leaves a row with a live terminal alone", () => {
    const roster = [{ name: "cmd-p16.ss2.sh1.t1", task: "P16.SS2.SH1.T1" }];
    const marked = lib.withAsleep(roster, asleep, "local", "FleetCommand");
    expect(marked).toHaveLength(1);
    expect(marked[0].asleep).toBe(true);
    const live = [
      {
        name: "cmd-p16.ss2.sh1.t1",
        task: "P16.SS2.SH1.T1",
        term: { address: "t4" },
      },
    ];
    const kept = lib.withAsleep(live, asleep, "local", "FleetCommand");
    expect(kept[0].asleep).toBeUndefined();
    expect(lib.offWord(kept[0])).toBe("Stopped");
  });

  it("an older fleetctl with no asleep list changes nothing", () => {
    const roster = [{ name: "a" }];
    expect(lib.withAsleep(roster, null, "local", "FleetCommand")).toEqual(
      roster,
    );
  });
});
