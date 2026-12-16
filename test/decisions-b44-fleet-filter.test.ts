// Bug B44 (task P10.SS1.SH1.T57): ToolManager's direction question vanished from the PC's Decisions page. The Mac
// still had it (plan task E2.SS1.SH1.T1, blocked) and `fleetctl screen fleet --snapshots` on the PC still carried
// it; the page's fleet selector was set to "This fleet" (shared "mp.fleet" = "local" in the live window), so the
// page read the PC's bearings only, listed the PC's spacedocks only, said "1 waiting on you" in its header and
// badge, and said nothing about the Mac's three. Now the page reads every fleet's bearings, the header and badge
// count every fleet, and a one-fleet choice that hides anything says so on the page, with one click back.
import {
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const mod: Mod = await import(url("decisions.js"));
const sel: Mod = await import(url("fleetsel.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;

const MAC = "macstudios-mac-studio";
const TM = "/var/tester/firstmate/projects/ToolManager";
const PC = "C:\\Users\\owner\\Documents\\GitHub\\Poetry";
const item = (
  id: string,
  level: string,
  parent: string | null,
  extra = {},
) => ({
  id,
  level,
  parent,
  title: id,
  status: "doing",
  desc: "",
  ...extra,
});
const snap = (plan: unknown[]) => ({
  plan,
  show: {},
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: null,
  reservations: [],
});
// The Mac's ToolManager as the real `screen fleet --snapshots` gave it on 4 Dec: one blocked owner question.
const toolManagerPlan = [
  item("E2", "epic", null),
  item("E2.SS1", "feature", "E2"),
  item("E2.SS1.SH1", "sprint", "E2.SS1"),
  item("E2.SS1.SH1.T1", "task", "E2.SS1.SH1", {
    title: "Your choice of release direction",
    status: "blocked",
    desc: "(A, recommended) six-week validation; (B) stop and keep private; (C) open-source; (D) continue.",
  }),
];
const fleetJson = () => ({
  fleets: {
    fleets: [
      { name: "local", local: true, reachable: true, compatible: true },
      { name: MAC, local: false, reachable: true, compatible: true },
    ],
    unreachable: [],
  },
  groups: [
    {
      fleet: "local",
      ok: true,
      err: "",
      spacedocks: [{ name: "Poetry", path: PC }],
      agents: [],
      bearings: { decisions: [], answered: [], work: [] },
    },
    {
      fleet: MAC,
      ok: true,
      err: "",
      spacedocks: [{ name: "ToolManager", path: TM }],
      agents: [],
      bearings: {
        decisions: [
          {
            spacedock: "ToolManager",
            path: TM,
            holds: [
              {
                id: "E3.SS1.SH1.T2.D1",
                prompt: "Which pilot customer first?",
                options: ["Crew A", "Crew B"],
                reasons: "",
                state: "open",
              },
            ],
          },
        ],
        answered: [],
        work: [],
      },
    },
  ],
  snapshots: {
    local: { Poetry: snap([]) },
    [MAC]: { ToolManager: snap(toolManagerPlan) },
  },
  terminals: [],
});

beforeEach(() => {
  resetSharedStore();
  G.at = 0;
  G.busy = 0;
  G.raw = [];
  G.projects = [];
  G.sug = {};
  setExecHandler(
    async (_c, args = []) => {
      if (args.includes("screen") && args.includes("fleet"))
        return { code: 0, stdout: JSON.stringify(fleetJson()), stderr: "" };
      if (args[0] === "fleet" && args[1] === "ls")
        return {
          code: 0,
          stdout: JSON.stringify(fleetJson().fleets),
          stderr: "",
        };
      if (args.includes("suggest"))
        return { code: 0, stdout: "null", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    { raw: true },
  );
});

const waiting = (gs: Mod[]) => gs.reduce((s, g) => s + g.waiting, 0);

describe("bug B44: a one-fleet choice never hides another machine's decisions silently", () => {
  test("with every fleet shown, ToolManager's blocked question and its hold are on the page", async () => {
    await sel.loadFleetChoices(true);
    await mod.loadDecisions(true);
    const tm = mod
      .build(G.projects)
      .find((g: Mod) => g.project === "ToolManager");
    expect(tm?.plan.map((x: Mod) => x.x.id)).toEqual(["E2.SS1.SH1.T1"]);
    expect(tm?.items.map((x: Mod) => x.key)).toEqual(["E3.SS1.SH1.T2.D1"]);
    expect(mod.hiddenByFleet(G.projects, sel.ALL)).toBeNull();
  });

  test("with 'This fleet' chosen, the page says what is hidden on the Mac", async () => {
    await sel.loadFleetChoices(true);
    sel.setSelectedFleet("local");
    expect(sel.selectedFleet()).toBe("local");
    await mod.loadDecisions(true);
    // The Mac's bearings are read whatever the selector shows (today's main read the PC's alone).
    expect(G.raw.some((r: Mod) => r.fleet === MAC)).toBe(true);
    // Bug B46 (P10.SS1.SH1.T59): the header and the badge count the fleets the page shows, as its rows do; the
    // Mac's two are named by the note below instead (B44 had the badge count every fleet, so it said 2 over 0 rows).
    expect((sharedStore.get("mp.decisions") as Mod)?.n).toBe(0);
    // The page itself lists this fleet only ...
    const shown = mod.build(sel.filterByFleet(G.projects, "local"), "local");
    expect(waiting(shown)).toBe(0);
    // ... and says that two waiting items on another machine are hidden, naming ToolManager.
    const hidden = mod.hiddenByFleet(
      G.projects,
      "local",
      sel.fleetChoicesNow(),
    );
    expect(hidden?.n).toBe(2);
    expect(hidden?.names).toEqual(["ToolManager"]);
    expect(hidden?.label).toContain("Showing This fleet only");
    expect(hidden?.label).toContain("ToolManager");
  });

  test("choosing the Mac shows its question and hides nothing", async () => {
    await sel.loadFleetChoices(true);
    sel.setSelectedFleet(MAC);
    await mod.loadDecisions(true);
    expect(waiting(mod.build(sel.filterByFleet(G.projects, MAC), MAC))).toBe(2);
    expect(mod.hiddenByFleet(G.projects, MAC)).toBeNull();
  });
});
