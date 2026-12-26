// Bug B11 (P10.SS1.SH1.T15): the fleet watcher (`fleetctl watch`, fleet.role=watcher) is the fleet's
// background process, not an agent. Leave it out of every agent list, Dashboard Working column, Map ships,
// machine 'Agents with access' / 'Attached to', and sidebar loose list (as the counts already do from B7).
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  resetWindowState,
  setAgentsList,
  setExecHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, dir, f)).href);

const pcWatcherTerm = {
  address: "t6s",
  machine: null,
  name: "fleet-watcher",
  app: "pwsh.exe",
  state: "unknown",
  msg: null,
  folder: "C:\\Users\\owner",
  fleet: "local",
  spacedock: null,
  launched: "fleetcommand",
  role: "watcher",
  task: null,
};

const macWatcherTerm = {
  address: "macstudios-mac-studio/t176",
  machine: "macstudios-mac-studio",
  name: "fleet-watcher",
  app: "zsh",
  state: "unknown",
  msg: null,
  folder: "/",
  fleet: "macstudios-mac-studio",
  spacedock: null,
  launched: "fleetcommand",
  role: "watcher",
  task: null,
};

const realLooseTerm = {
  address: "t9a",
  machine: null,
  name: "scratch-helper",
  app: "claude-code",
  state: "working",
  msg: null,
  folder: "C:\\work\\scratch",
  fleet: "local",
  spacedock: null,
  launched: "outside",
  role: null,
  task: null,
};

const realCommanderTerm = {
  address: "t12j",
  machine: null,
  name: "cmd-p10.ss1.sh1.t15",
  app: "claude-code",
  state: "working",
  msg: null,
  folder: "C:\\work\\FleetCommand\\.fleet\\spacedock\\cmd-P10.SS1.SH1.T15",
  fleet: "local",
  spacedock: "FleetCommand",
  launched: "fleetcommand",
  role: "commander",
  task: "P10.SS1.SH1.T15",
};

const pcWatcherProject = {
  slug: "loose-t6s",
  name: "fleet-watcher",
  loose: true,
  fleet: "local",
  machines: ["pc"],
  tasks: [],
  agents: [
    {
      name: "fleet-watcher",
      role: "watcher",
      address: "t6s",
      machines: ["pc"],
      term: pcWatcherTerm,
    },
  ],
};

const macWatcherProject = {
  slug: "loose-macstudios-mac-studio-t176",
  name: "fleet-watcher",
  loose: true,
  fleet: "macstudios-mac-studio",
  machines: ["macstudios-mac-studio"],
  tasks: [],
  agents: [
    {
      name: "fleet-watcher",
      role: "watcher",
      address: "macstudios-mac-studio/t176",
      machine: "macstudios-mac-studio",
      machines: ["macstudios-mac-studio"],
      term: macWatcherTerm,
    },
  ],
};

const realLooseProject = {
  slug: "loose-t9a",
  name: "scratch-helper",
  loose: true,
  fleet: "local",
  machines: ["pc"],
  tasks: [],
  agents: [
    {
      name: "scratch-helper",
      role: "launched outside FleetCommand",
      address: "t9a",
      machines: ["pc"],
      term: realLooseTerm,
    },
  ],
};

const spacedockProject = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  fleet: "local",
  local: true,
  machines: [],
  tasks: [],
  agents: [
    {
      name: "cmd-p10.ss1.sh1.t15",
      role: "commander",
      commander: true,
      address: "t12j",
      machines: ["pc"],
      term: realCommanderTerm,
    },
  ],
};

describe("B11: fleet watchers stay out of every agent list, ship and machine access view", () => {
  let lib: Mod;
  let counts: Mod;
  let dash: Mod;
  let map: Mod;
  let vm: Mod;
  let sb: Mod;

  beforeAll(async () => {
    resetSharedStore();
    resetWindowState();
    lib = await load("lib.js");
    counts = await load("counts.js");
    dash = await load("dashboard.js");
    map = await load("mapview.js");
    vm = await load("vmview.js");
    sb = await load("sidebar.js");
  });

  afterEach(() => {
    setAgentsList([]);
    setTerminalsList([]);
  });

  it("drops watcher terminals in lib.js even when an older fleetctl still emits them", async () => {
    resetSharedStore();
    lib.resetStore?.();
    lib.resetReads?.();
    setAgentsList([]);
    setTerminalsList([
      {
        address: "t6s",
        name: "fleet-watcher",
        state: "live",
        labels: { "fleet.role": "watcher" },
      },
      {
        address: "macstudios-mac-studio/t176",
        name: "fleet-watcher",
        state: "live",
        labels: { "fleet.role": "watcher" },
      },
      {
        address: "t9a",
        name: "scratch-helper",
        state: "live",
        status: "working",
        agent: "claude-code",
      },
      {
        address: "t12j",
        name: "cmd-p10.ss1.sh1.t15",
        state: "live",
        status: "working",
        agent: "claude-code",
        labels: {
          "fleet.role": "commander",
          "fleet.spacedock": "FleetCommand",
          "fleet.task": "P10.SS1.SH1.T15",
        },
      },
    ]);
    const fleetAnswer = {
      fleets: {
        fleets: [
          {
            name: "local",
            local: true,
            version: "0.1.0",
            reachable: true,
            compatible: true,
          },
          {
            name: "macstudios-mac-studio",
            local: false,
            version: "0.1.0",
            reachable: true,
            compatible: true,
          },
        ],
        unreachable: [],
      },
      groups: [
        {
          fleet: "local",
          ok: true,
          err: "",
          spacedocks: [
            { name: "FleetCommand", path: "C:\\work\\FleetCommand" },
          ],
          agents: [],
          bearings: null,
        },
        {
          fleet: "macstudios-mac-studio",
          ok: true,
          err: "",
          spacedocks: [],
          agents: [],
          bearings: null,
        },
      ],
      sectors: [
        {
          name: "macstudios-mac-studio",
          state: "connected",
          target: "mac@studio",
        },
      ],
      here: { name: "pc", host: "pc" },
      home: null,
      supervisor: null,
      secrets: [],
      stats: null,
      terminals: [
        pcWatcherTerm,
        macWatcherTerm,
        realLooseTerm,
        realCommanderTerm,
      ],
    };
    setExecHandler(
      async (_command, args = []): Promise<ExecResult> => {
        const a = args.map(String);
        if (a.includes("screen") && a.includes("fleet"))
          return { code: 0, stdout: JSON.stringify(fleetAnswer), stderr: "" };
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
      { raw: true },
    );

    const all = await lib.listAllProjects();
    const looseSlugs = all.filter((x: Mod) => x.loose).map((x: Mod) => x.slug);
    expect(looseSlugs).toEqual(["loose-t9a"]);
    expect(looseSlugs).not.toContain("loose-t6s");
    expect(looseSlugs).not.toContain("loose-macstudios-mac-studio-t176");
    expect(
      lib
        .fleetAgents(all)
        .map(({ a }: Mod) => a.name)
        .sort(),
    ).toEqual(["cmd-p10.ss1.sh1.t15", "scratch-helper"]);
    // commandersOf and terminalsIn also refuse a watcher even if tagged with a spacedock
    expect(
      lib.commandersOf("local", "FleetCommand", [
        {
          address: "t6s",
          name: "fleet-watcher",
          state: "live",
          labels: {
            "fleet.role": "watcher",
            "fleet.spacedock": "FleetCommand",
          },
        },
      ]),
    ).toEqual([]);
    expect(
      lib.terminalsIn("local", "FleetCommand", [
        { ...pcWatcherTerm, spacedock: "FleetCommand" },
      ]),
    ).toEqual([]);
    expect(lib.withListed([], pcWatcherProject.agents)).toEqual([]);
  });

  it("leaves watchers out of Dashboard Working/Needs rows and counts", () => {
    setTerminalsList([
      { address: "t6s", state: "live" },
      { address: "macstudios-mac-studio/t176", state: "live" },
      // Agents by their label, as `fleetctl agent ls` lists them (task P30.SS1.SH1.T63).
      {
        address: "t9a",
        state: "live",
        status: "working",
        agent: "claude-code",
        labels: { "fleet.class": "claude-code" },
      },
      {
        address: "t12j",
        state: "live",
        status: "working",
        agent: "claude-code",
        labels: { "fleet.class": "claude-code" },
      },
    ]);
    const projects = [
      spacedockProject,
      pcWatcherProject,
      macWatcherProject,
      realLooseProject,
    ];
    const G = dash.dashboardRows(projects, [], new Set());
    expect(G.working.map((r: Mod) => r.name).sort()).toEqual([
      "cmd-p10.ss1.sh1.t15",
      "scratch-helper",
    ]);
    expect(G.needs).toEqual([]);
    // P30.SS1.SH1.T10: a second spacedock listing the same agents adds no row and no count.
    const again = [...projects, { ...spacedockProject, slug: "again" }];
    expect(dash.dashboardRows(again, [], new Set()).working).toHaveLength(2);
    expect(lib.workingAgents(again)).toBe(2);
    expect(lib.agentCount(projects)).toBe(2);
    expect(lib.workingAgents(projects)).toBe(2);
    expect(counts.agentCount(projects)).toBe(2);
  });

  it("draws no Map ship (neither active nor past) for PC or Mac watchers", () => {
    setTerminalsList([
      { address: "t6s", state: "live" },
      { address: "macstudios-mac-studio/t176", state: "live" },
      {
        address: "t12j",
        state: "live",
        status: "working",
        agent: "claude-code",
      },
    ]);
    const projects = [
      { ...spacedockProject, pastAgents: pcWatcherProject.agents },
      pcWatcherProject,
      macWatcherProject,
    ];
    const { all, past } = map.mapShipFacts(projects);
    expect(all.map((f: Mod) => f.a.name)).toEqual(["cmd-p10.ss1.sh1.t15"]);
    expect(past).toEqual([]);
  });

  it("leaves watchers out of each machine's 'Agents with access' and 'Attached to' lists", () => {
    const pc = { name: "pc", here: true, local: true, herdr: true };
    const mac = { name: "macstudios-mac-studio", here: false, herdr: true };
    const projects = [
      spacedockProject,
      pcWatcherProject,
      macWatcherProject,
      realLooseProject,
    ];

    const pcScope = vm.machineScope(projects, pc);
    expect(pcScope.agents.map(({ a }: Mod) => a.name).sort()).toEqual([
      "cmd-p10.ss1.sh1.t15",
      "scratch-helper",
    ]);
    expect(pcScope.attachable.map((x: Mod) => x.slug)).not.toContain(
      "loose-t6s",
    );
    expect(pcScope.attachable.map((x: Mod) => x.slug)).not.toContain(
      "loose-macstudios-mac-studio-t176",
    );

    const macScope = vm.machineScope(projects, mac);
    expect(macScope.agents).toEqual([]);
    expect(macScope.attached).toEqual([]);
  });

  it("leaves watchers out of the sidebar Agents explorer and loose list", () => {
    const projects = [
      spacedockProject,
      pcWatcherProject,
      macWatcherProject,
      realLooseProject,
    ];
    const all = sb.allAgents(projects);
    expect(all.map(({ a }: Mod) => a.name).sort()).toEqual([
      "cmd-p10.ss1.sh1.t15",
      "scratch-helper",
    ]);
    const groups = sb.agentGroups(projects, all);
    const looseGroup = groups.find((g: Mod) => g.id === "*loose");
    expect(looseGroup?.ag.map(({ a }: Mod) => a.name)).toEqual([
      "scratch-helper",
    ]);

    // herdrAgents also drops a watcher terminal if it ever shows up in herdr.agents()
    setTerminalsList([
      {
        address: "t6s",
        name: "fleet-watcher",
        state: "live",
        labels: { "fleet.role": "watcher" },
      },
    ]);
    setAgentsList([
      { address: "t6s", tab_name: "fleet-watcher", status: "working" },
      { address: "t99", tab_name: "real-herdr-agent", status: "idle" },
    ]);
    expect(sb.herdrAgents([]).map((a: Mod) => a.address)).toEqual(["t99"]);
  });
});
