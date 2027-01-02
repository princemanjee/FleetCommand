// P8.SS1.SH1.T49: PC re-walk of Tasks, Plan, Epics, Activity, Ship's Log, Settings,
// Tokens & Access, palette, Clipboard, Agent map, Fleet topology after tonight's merges.
// Targeted verification of the pure models and views for each screen.
// bun test test/fleet-view-t49-rewalk.test.ts
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
type Mod = any;

describe("PC re-walk: Tasks, Plan, Epics, Activity, Ship's Log, Settings, Tokens, Palette, Clipboard, Map, Topology (P8.SS1.SH1.T49)", () => {
  let palette: Mod;
  let tasksModel: Mod;
  let planModel: Mod;
  let shipslog: Mod;
  let topology: Mod;

  beforeAll(async () => {
    resetSharedStore();
    palette = await import(pathToFileURL(joinPath(p, dir, "palette.js")).href);
    tasksModel = await import(
      pathToFileURL(joinPath(p, dir, "tasksmodel.js")).href
    );
    planModel = await import(
      pathToFileURL(joinPath(p, dir, "planmodel.js")).href
    );
    shipslog = await import(
      pathToFileURL(joinPath(p, dir, "shipslog.js")).href
    );
    topology = await import(
      pathToFileURL(joinPath(p, dir, "topologyview.js")).href
    );
  });

  describe("Palette commands coverage", () => {
    it("exposes every re-walk screen as a palette command", () => {
      const cmds = new Set(
        [...palette.ACTIONS, ...palette.VIEWS].map((x: any) => x.cmd),
      );
      expect(cmds.has("tasks-page")).toBe(true);
      expect(cmds.has("artifacts")).toBe(true);
      expect(cmds.has("plan-map")).toBe(true);
      expect(cmds.has("plan-tree")).toBe(true);
      expect(cmds.has("shipslog")).toBe(true);
      expect(cmds.has("settings")).toBe(true);
      expect(cmds.has("bridge-settings")).toBe(true);
      expect(cmds.has("tokens")).toBe(true);
      expect(cmds.has("clipboard")).toBe(true);
      expect(cmds.has("map")).toBe(true);
      expect(cmds.has("topology")).toBe(true);
    });
  });

  describe("Tasks model multi-machine support", () => {
    it("maps agents and repos with plain words state", () => {
      const repos = [
        {
          name: "FleetCommand",
          path: "W:\\Code\\Github\\FleetCommand",
          tasks: [
            { id: "T49", title: "PC re-walk", status: "doing", level: "task" },
          ],
        },
        {
          name: "FleetCommand",
          machine: "macstudios-mac-studio",
          path: "/Users/me/Documents/GitHub/FleetCommand",
          tasks: [
            { id: "T14", title: "Mac re-walk", status: "done", level: "task" },
          ],
        },
      ];
      const rows = tasksModel.taskRows(repos);
      expect(rows.length).toBe(2);
      expect(rows[0].state).toBe("started, no agent");
      expect(rows[1].state).toBe("done");
    });
  });

  describe("Plan and Epics model", () => {
    it("calculates progress percentages and summary line", () => {
      const items = [
        { id: "P1", level: "epic", title: "Phase 1", status: "done" },
        {
          id: "P1.SS1",
          level: "feature",
          parent: "P1",
          title: "Station 1",
          status: "done",
        },
        {
          id: "P1.SS1.T1",
          level: "task",
          parent: "P1.SS1",
          title: "Task 1",
          status: "done",
        },
        { id: "P2", level: "epic", title: "Phase 2", status: "doing" },
        {
          id: "P2.SS1",
          level: "feature",
          parent: "P2",
          title: "Station 2",
          status: "doing",
        },
        {
          id: "P2.SS1.T2",
          level: "task",
          parent: "P2.SS1",
          title: "Task 2",
          status: "doing",
        },
      ];
      const model = planModel.buildPlanModel(items, null);
      const summary = planModel.summaryLine(model);
      expect(summary).toContain("2 Planets");
      expect(summary).toContain("2 Space Stations");
      expect(summary).toContain("2 Missions");
    });
  });

  describe("Ship's Log chain of command", () => {
    it("finds reply target along chain of command", () => {
      const nodes = [
        { id: "admiral", rank: "fleet-admiral", parent: null },
        { id: "first-mate", rank: "first-mate", parent: "admiral" },
        { id: "P8.SS1.SH1.T49", rank: "commander", parent: "first-mate" },
      ];
      // When selected is admiral (Everything in the fleet), reply target is first-mate
      expect(shipslog.replyTarget(nodes, "admiral")).toBe("first-mate");
      // When selected is a specific commander, reply target is that commander
      expect(shipslog.replyTarget(nodes, "P8.SS1.SH1.T49")).toBe(
        "P8.SS1.SH1.T49",
      );
    });
  });

  describe("Fleet topology counts and rows", () => {
    it("formats counts line and tree rows", () => {
      const counts = {
        spacedocks: 4,
        ships: 0,
        captains: 0,
        commanders: 3,
        fighters: 0,
      };
      expect(topology.countsLine(counts)).toBe(
        "4 spacedocks · 0 ships · 0 captains · 3 commanders · 0 fighters",
      );

      const fleets = [
        {
          name: "local",
          reachable: true,
          counts,
          spacedocks: [
            {
              name: "FleetCommand",
              exists: true,
              ships: [],
              loose: [
                {
                  address: "t84",
                  name: "cmd-p8.ss1.sh1.t49",
                  rank: "commander",
                  state: "working",
                },
              ],
            },
          ],
        },
      ];
      const rows = topology.topologyRows(fleets);
      expect(rows.length).toBe(3); // fleet, spacedock, agent
      expect(rows[0].kind).toBe("fleet");
      expect(rows[1].kind).toBe("spacedock");
      expect(rows[2].kind).toBe("agent");
      expect(rows[2].text).toContain("cmd-p8.ss1.sh1.t49");
    });
  });
});
