// Bug B45 (plan task P2.SS1.SH1.T68, mirror of P10.SS1.SH1.T58): the Mac holds two spacedocks named
// wipEout (the plan clone under firstmate/projects and the live-site build checkout). `screen fleet
// --snapshots` keyed each fleet's snapshots by name, and FleetView keyed each spacedock by fleet and name,
// so on the PC one wipEout hid the other and its blocked and review tasks never showed. Snapshots are now
// keyed by path, and two spacedocks of one name in one fleet keep their own slug, group and folder label
// on the Decisions, Tasks, Dashboard and Artifacts screens.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runScreenFleet } from "../src/screen-fleet.ts";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setHomes,
  setReadTextFileHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const PLAN_CLONE = "/Users/someone/Documents/GitHub/firstmate/projects/wipEout";
const BUILD = "/Users/someone/Documents/GitHub/wipEout";
const DOCKS = [
  {
    name: "wipEout",
    path: PLAN_CLONE,
    portable: "~/firstmate/projects/wipEout",
  },
  { name: "wipEout", path: BUILD, portable: "~/wipEout" },
  { name: "other", path: "/Users/someone/Documents/GitHub/other" },
];
const task = (id: string, status: string) => ({
  id,
  title: `Release task ${id}`,
  level: "task",
  status,
  parent: null,
});
// The plan clone has the blocked task, the build checkout the one in review.
const PLANS: Record<string, unknown[]> = {
  [PLAN_CLONE]: [task("T1", "blocked")],
  [BUILD]: [task("T2", "review")],
  "/Users/someone/Documents/GitHub/other": [],
};
const snapOf = (path: string) => ({
  plan: PLANS[path] ?? [],
  show: {},
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: {},
  reservations: [],
});

describe("screen fleet --snapshots with two spacedocks of one name (B45)", () => {
  it("keeps both of another fleet's snapshots, keyed by path", async () => {
    const lines: string[] = [];
    const code = await runScreenFleet(
      ["--snapshots", "--json"],
      {
        run: async (_args, out) => {
          out("[]");
          return 0;
        },
        out: (l) => lines.push(l),
        err: () => {},
      },
      {
        listing: async () =>
          ({
            fleets: [
              {
                name: "local",
                displayName: "local",
                label: "This fleet",
                local: true,
                version: "1",
                reachable: true,
                compatible: true,
              },
              {
                name: "mac",
                displayName: "mac",
                label: "mac",
                local: false,
                version: "1",
                reachable: true,
                compatible: true,
              },
            ],
            unreachable: [],
            // biome-ignore lint/suspicious/noExplicitAny: a stand-in listing
          }) as any,
        run: async (_fleet, args) => {
          if (args[0] === "spacedock")
            return { code: 0, stdout: JSON.stringify(DOCKS), stderr: "" };
          if (args[0] === "screen" && args[1] === "snapshot") {
            const root = args[args.indexOf("--root") + 1] as string;
            return {
              code: 0,
              stdout: JSON.stringify(snapOf(root)),
              stderr: "",
            };
          }
          return { code: 0, stdout: "[]", stderr: "" };
        },
        close: () => {},
      },
    );
    expect(code).toBe(0);
    const out = JSON.parse(lines.join("\n"));
    const mac = out.snapshots.mac as Record<string, { plan: unknown[] }>;
    expect(Object.keys(mac).sort()).toEqual(DOCKS.map((d) => d.path).sort());
    expect(mac[PLAN_CLONE]?.plan).toEqual(PLANS[PLAN_CLONE] as unknown[]);
    expect(mac[BUILD]?.plan).toEqual(PLANS[BUILD] as unknown[]);
  });
});

describe("FleetView with two spacedocks of one name on another machine (B45)", () => {
  let base = "";
  let home = "";
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let lib: any;
  function fake(
    _cmd: string,
    args: string[] = [],
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const w = args.map(String);
    if (w[0] === "screen" && w[1] === "fleet") {
      const out: Record<string, unknown> = {
        fleets: {
          fleets: [
            {
              name: "local",
              local: true,
              version: "1",
              compatible: true,
              reachable: true,
            },
            {
              name: "mac",
              local: false,
              version: "1",
              compatible: true,
              reachable: true,
            },
          ],
          unreachable: [],
        },
        groups: [
          {
            fleet: "local",
            ok: true,
            err: "",
            spacedocks: [],
            agents: [],
            bearings: { groups: [] },
          },
          {
            fleet: "mac",
            ok: true,
            err: "",
            spacedocks: DOCKS,
            agents: [],
            bearings: { groups: [] },
          },
        ],
        sectors: { machines: [] },
        here: { name: "this-pc", host: "this-pc", os: "Windows" },
        home: { home },
        supervisor: { updated: "", status: {}, actions: [] },
        secrets: [],
      };
      if (w.includes("--snapshots"))
        out.snapshots = {
          local: {},
          mac: Object.fromEntries(DOCKS.map((d) => [d.path, snapOf(d.path)])),
        };
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify(out),
        stderr: "",
      });
    }
    return Promise.resolve({ code: 1, stdout: "", stderr: "not in this test" });
  }
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "fv-b45-"));
    home = join(base, "fleet-home");
    mkdirSync(join(home, "screen", "projects"), { recursive: true });
    mkdirSync(join(base, "app", "mods", "fleet-view", ".gen"), {
      recursive: true,
    });
    setHomes({ home: base, appHome: join(base, "app") });
    setReadTextFileHandler(async () => null);
    setTerminalsList([]);
    setExecHandler(fake, { raw: true });
    lib = await import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
        .href
    );
    lib.resetStore();
  });
  afterAll(() => {
    setHomes({ home: null, appHome: null });
    resetReadTextFileHandler();
    rmSync(base, { recursive: true, force: true });
  });
  const wipeouts = async () =>
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
    (await lib.listProjects()).filter((p: any) => p.name === "wipEout");

  it("lists both, each with its own slug and its folder in its label", async () => {
    const two = await wipeouts();
    expect(two.length).toBe(2);
    expect(new Set(two.map((p: { slug: string }) => p.slug)).size).toBe(2);
    expect(two.map((p: { label: string }) => p.label).sort()).toEqual([
      "wipEout (~/firstmate/projects/wipEout)",
      "wipEout (~/wipEout)",
    ]);
    // A name its fleet holds once keeps its plain slug and label.
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
    const other = (await lib.listProjects()).find(
      (p: any) => p.name === "other",
    );
    expect(other.slug).toBe("mac:other");
    expect(lib.spacedockLabel(other)).toBe("other");
    expect(new Set(two.map(lib.projectBase)).size).toBe(2);
  });

  it("loads each one's own tasks from its own snapshot", async () => {
    const two = await wipeouts();
    const statuses: Record<string, string[]> = {};
    for (const p of two) {
      const full = await lib.loadProject(p.slug);
      statuses[p.path] = full.tasks.map((t: { status: string }) => t.status);
    }
    expect(statuses[PLAN_CLONE]).toEqual(["blocked"]);
    expect(statuses[BUILD]).toEqual(["review"]);
  });

  it("Tasks shows both as two repos", async () => {
    const tv = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "tasksview.js"),
      ).href
    );
    const repos = (await tv.otherMachineRepos()).filter(
      (r: { path: string }) => r.path === PLAN_CLONE || r.path === BUILD,
    );
    expect(repos.map((r: { name: string }) => r.name).sort()).toEqual([
      "wipEout (~/firstmate/projects/wipEout)",
      "wipEout (~/wipEout)",
    ]);
    expect(
      repos.every((r: { tasks?: unknown[] }) => r.tasks?.length === 1),
    ).toBe(true);
  });

  it("Decisions shows each spacedock's blocked task in its own group", async () => {
    const dec = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    );
    const projects = await Promise.all(
      (await wipeouts()).map(async (p: { slug: string }) => ({
        ...p,
        ...(await lib.loadProject(p.slug)),
      })),
    );
    // A task in review is not a decision (task P10.SS1.SH1.T74): both are read as blocked here.
    const groups = dec.build(
      projects.map((p: { tasks: object[] }) => ({
        ...p,
        tasks: p.tasks.map((x) => ({ ...x, status: "blocked" })),
      })),
    );
    const shown = groups
      .map((g: { project: string; plan: unknown[] }) => [
        g.project,
        g.plan.length,
      ])
      .sort();
    expect(shown).toEqual([
      ["wipEout (~/firstmate/projects/wipEout)", 1],
      ["wipEout (~/wipEout)", 1],
    ]);
  });

  it("Dashboard draws two activity series and Artifacts two plans", async () => {
    const dash = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "dashboard.js"),
      ).href
    );
    const two = await wipeouts();
    const series = dash.activityByProject(
      two.map((p: object) => ({ ...p, events: [] })),
      3,
      () => 0,
    );
    expect(series.map((s: { name: string }) => s.name).sort()).toEqual([
      "wipEout (~/firstmate/projects/wipEout)",
      "wipEout (~/wipEout)",
    ]);
    const art = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "artifacts.js"),
      ).href
    );
    const entries = two.map((p: object) => art.spacedockPlanEntry(p, []));
    expect(new Set(entries.map((e: { key: string }) => e.key)).size).toBe(2);
    expect(entries.map((e: { title: string }) => e.title).sort()).toEqual([
      "wipEout (~/firstmate/projects/wipEout) plan",
      "wipEout (~/wipEout) plan",
    ]);
  });
});
