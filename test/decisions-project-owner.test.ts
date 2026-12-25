// Task P10.SS1.SH1.T68: Decisions (all fleets) project-owner resolution and offline-machine handling.
// 1. Test containers (loopback/via/temporary, such as fc-debian on the Mac) are marked hosted so neither
//    the host machine nor any peer attributes a project or decision to a test container.
// 2. Shared repos registered on both PC and Mac resolve to the same real owner on every machine (newest
//    planAt, else earliest registered_at, else canonical host), so PC and Mac agree in screen check.
// 3. An offline machine (ROG) never produces a spurious read error on Decisions and selecting it renders
//    a calm offline notice with one click back to all reachable fleets.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { listFleets } from "../src/fleets.ts";
import type { MachineView } from "../src/herdr/types.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  compareRun,
  type MachineRender,
  type MachineResult,
} from "../src/screen-check.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing plain JS FleetView modules
type Mod = any;
const p = { platform: process.platform as Platform };
const modUrl = (name: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", name))
    .href;
const dec: Mod = await import(modUrl("decisions.js"));
const sel: Mod = await import(modUrl("fleetsel.js"));
const lib: Mod = await import(modUrl("lib.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of FleetView modules
const G = (globalThis as any).__fvDec3;
// biome-ignore lint/suspicious/noExplicitAny: fleet choices cache
const L = (globalThis as any).__fvFleetList;

const V = "0.7.3 (test 2026-12-16)";
const PC_ROOT = "W:\\Code\\Github\\FleetCommand";
const macPath = (...parts: string[]) =>
  ["", "Users", "mac", ...parts].join("/");
const MAC_ROOT = macPath("Code", "GitHub", "FleetCommand");
const BOX_ROOT = [
  "",
  "home",
  "fleet",
  "Documents",
  "GitHub",
  "FleetCommand",
].join("/");

const fakeCore = (machines: Partial<MachineView>[]) => ({
  async call(method: string, params: Record<string, unknown>) {
    if (method === "machine.list")
      return {
        machines: machines.map((m) => ({
          name: m.name ?? "m",
          target: m.target ?? "u@10.0.0.10",
          state: m.state ?? "connected",
          via: m.via ?? false,
          temporary: m.temporary ?? false,
          ...m,
        })),
      };
    if (method === "machine.exec") {
      const argv = params.argv as string[];
      if (argv[1] === "--version")
        return {
          code: 0,
          stdout: Buffer.from(`${V}\n`).toString("base64"),
          stderr: "",
          timed_out: false,
          truncated: false,
          ms: 1,
        };
    }
    throw new Error(`unexpected ${method}`);
  },
});

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? [...(a[0] as unknown[])] : [],
  );
const walk = (e: unknown, out: unknown[] = []): unknown[] => {
  if (!e || typeof e === "string" || out.includes(e)) return out;
  out.push(e);
  for (const c of kids(e)) walk(c, out);
  return out;
};
const idOf = (e: unknown) =>
  String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
const allText = (e: unknown): string[] =>
  walk(e)
    .flatMap((n) => kids(n).filter((c): c is string => typeof c === "string"))
    .map((s) => s.trim())
    .filter(Boolean);

beforeAll(() => setRecordElements(true));
afterAll(() => setRecordElements(false));
beforeEach(() => {
  resetSharedStore();
  G.raw = [];
  G.projects = [];
  G.sug = {};
  G.done = new Map();
  G.error = null;
  G.at = 0;
  G.busy = 0;
  G.flight = null;
  G.sel = null;
  G.filter = null;
  G.lastSlug = undefined;
  L.at = 0;
  L.busy = 0;
  L.flight = null;
  L.choices = sel.fleetChoices(null);
  lib.storeChanged?.();
});

describe("P10.SS1.SH1.T68: hosted containers are marked on their host machine too", () => {
  test("listFleets marks loopback and temporary machines hosted, not real peers", async () => {
    const client = fakeCore([
      {
        name: "fc-debian",
        target: "ssh://fleet@127.0.0.1:2222",
        state: "connected",
      },
      {
        name: "temp-box",
        target: "u@10.0.0.50",
        temporary: true,
        state: "connected",
      },
      {
        name: "prince-desktop",
        target: "princ@10.0.0.12",
        state: "connected",
      },
      {
        name: "rog",
        target: "prince@100.106.214.69",
        state: "unreachable",
      },
    ]);
    const listing = await listFleets(client as never, {
      version: V,
      direct: true,
    });
    expect(listing.fleets.find((f) => f.name === "fc-debian")?.hosted).toBe(
      true,
    );
    expect(listing.fleets.find((f) => f.name === "temp-box")?.hosted).toBe(
      true,
    );
    expect(
      listing.fleets.find((f) => f.name === "prince-desktop")?.hosted,
    ).toBeUndefined();
    expect(
      listing.unreachable.find((u) => u.name === "rog")?.hosted,
    ).toBeUndefined();
  });

  test("on the Mac, fc-debian (loopback target) gets rank 2 and never owns FleetCommand", () => {
    const macFleets = {
      fleets: [
        { name: "local", local: true, reachable: true, compatible: true },
        { name: "fc-debian", reachable: true, compatible: true },
        { name: "prince-desktop", reachable: true, compatible: true },
      ],
      unreachable: [{ name: "rog", reason: "sector is unreachable" }],
    };
    // Even without hosted: true in fleet ls (an older fleetctl), sector ls carries the loopback target.
    const macSectors = {
      machines: [
        {
          name: "fc-debian",
          host: "fc-debian",
          target: "ssh://fleet@127.0.0.1:2222",
          state: "connected",
        },
        {
          name: "prince-desktop",
          host: "PRINCE-Desktop",
          target: "princ@10.0.0.12",
          state: "connected",
        },
        {
          name: "rog",
          host: "laptop-tp0nnl4l",
          target: "prince@100.106.214.69",
          state: "unreachable",
        },
      ],
    };
    const macHere = { name: "macos", host: "MacStudios-Mac-Studio.local" };
    L.choices = sel.fleetChoices(macFleets, macSectors, macHere);
    expect(dec.fleetRank("local", L.choices)).toBe(0);
    expect(dec.fleetRank("prince-desktop", L.choices)).toBe(1);
    expect(dec.fleetRank("fc-debian", L.choices)).toBe(2);

    // Exact live Mac bug: fc-debian has an open decision (processed first in bearingsToRaw), while
    // Mac (local) and PC (prince-desktop) have it answered.
    const id = "P3.SS1.SH1.T2.D14";
    const prompt = "The manuals changed: publish the docs update?";
    G.raw = dec.bearingsToRaw(
      sel.mergeBearings([
        {
          fleet: "fc-debian",
          json: {
            decisions: [
              {
                spacedock: "FleetCommand",
                path: BOX_ROOT,
                holds: [
                  {
                    id,
                    origin: "P3.SS1.SH1.T2",
                    prompt,
                    options: ["Publish the docs update", "Not now"],
                    reasons: "Docs changed.",
                    state: "open",
                  },
                ],
              },
            ],
            answered: [],
          },
        },
        {
          fleet: "local",
          json: {
            decisions: [],
            answered: [
              {
                spacedock: "FleetCommand",
                path: MAC_ROOT,
                holds: [
                  {
                    id,
                    origin: "P3.SS1.SH1.T2",
                    prompt,
                    option: "Publish the docs update",
                    at: "2026-12-15T20:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      ]),
    );
    const projects = [
      {
        fleet: "fc-debian",
        name: "FleetCommand",
        slug: "fc-debian:FleetCommand",
        path: BOX_ROOT,
        planAt: "2026-12-08T00:00:00Z",
        tasks: [],
      },
      {
        fleet: "local",
        name: "FleetCommand",
        slug: "local:FleetCommand",
        path: MAC_ROOT,
        planAt: "2026-12-15T22:07:12Z",
        tasks: [],
      },
      {
        fleet: "prince-desktop",
        name: "FleetCommand",
        slug: "prince-desktop:FleetCommand",
        path: PC_ROOT,
        planAt: "2026-12-16T12:34:28Z",
        tasks: [],
      },
    ];
    const groups = dec.build(projects);
    const fc = groups.find((g: Mod) => g.project === "FleetCommand");
    expect(fc).toBeDefined();
    expect(fc.fleet).toBe("prince-desktop");
    expect(fc.waiting).toBe(0);
  });
});

describe("P10.SS1.SH1.T68: shared repos resolve to the same real owner on PC and Mac", () => {
  test("PC and Mac produce identical all-fleets projects and rows in screen check", () => {
    const answeredDoc = (spacedock: string, path: string, id: string) => ({
      decisions: [],
      answered: [
        {
          spacedock,
          path,
          holds: [
            {
              id,
              origin: id.replace(/\.D\d+$/, ""),
              prompt: `Question ${id}`,
              option: "Yes",
              at: "2026-12-15T10:00:00Z",
            },
          ],
        },
      ],
    });
    const buildMachine = (
      side: "pc" | "mac",
    ): { render: MachineRender; result: MachineResult } => {
      const isPc = side === "pc";
      const peer = isPc ? "macstudios-mac-studio" : "prince-desktop";
      const here = isPc
        ? { name: "windows", host: "PRINCE-Desktop" }
        : { name: "macos", host: "MacStudios-Mac-Studio.local" };
      const sectors = isPc
        ? {
            machines: [
              {
                name: "macstudios-mac-studio",
                host: "macstudios-mac-studio",
                target: "macstudio@MacStudios-Mac-Studio.local",
                state: "connected",
              },
              {
                name: "rog",
                host: "laptop-tp0nnl4l",
                target: "prince@100.106.214.69",
                state: "unreachable",
              },
            ],
            members: [
              {
                name: "fc-debian",
                how: "through",
                through: "macstudios-mac-studio",
                target: "ssh://fleet@127.0.0.1:2222",
              },
            ],
          }
        : {
            machines: [
              {
                name: "fc-debian",
                host: "fc-debian",
                target: "ssh://fleet@127.0.0.1:2222",
                state: "connected",
              },
              {
                name: "prince-desktop",
                host: "PRINCE-Desktop",
                target: "princ@10.0.0.12",
                state: "connected",
              },
              {
                name: "rog",
                host: "laptop-tp0nnl4l",
                target: "prince@100.106.214.69",
                state: "unreachable",
              },
            ],
          };
      const fleetLs = {
        fleets: [
          { name: "local", local: true, reachable: true, compatible: true },
          { name: peer, reachable: true, compatible: true },
          {
            name: "fc-debian",
            reachable: true,
            compatible: true,
            ...(isPc ? { via: peer } : { hosted: true }),
          },
        ],
        unreachable: [{ name: "rog", reason: "sector is unreachable" }],
      };
      L.choices = sel.fleetChoices(fleetLs, sectors, here);
      const pcFleet = isPc ? "local" : "prince-desktop";
      const macFleet = isPc ? "macstudios-mac-studio" : "local";

      // Shared repos:
      // - FleetCommand: PC newer planAt (plus fc-debian clone with open copy)
      // - GambitFighters: Mac newer planAt
      // - MPS-Open: same planAt, PC registered earlier
      // - StartupGenerator: no planAt or registered_at, canonical host tie-breaker (macstudios-mac-studio < prince-desktop)
      G.raw = dec.bearingsToRaw(
        sel.mergeBearings([
          {
            fleet: "fc-debian",
            json: {
              decisions: [
                {
                  spacedock: "FleetCommand",
                  path: BOX_ROOT,
                  holds: [
                    {
                      id: "P3.SS1.SH1.T2.D14",
                      origin: "P3.SS1.SH1.T2",
                      prompt: "Publish?",
                      options: ["Publish", "Not now"],
                      reasons: "Docs changed.",
                      state: "open",
                    },
                  ],
                },
              ],
              answered: [],
            },
          },
          {
            fleet: pcFleet,
            json: {
              decisions: [],
              answered: [
                ...answeredDoc("FleetCommand", PC_ROOT, "P3.SS1.SH1.T2.D14")
                  .answered,
                ...answeredDoc(
                  "GambitFighters",
                  "W:\\Code\\Github\\GambitFighters",
                  "P1.T1.D1",
                ).answered,
                ...answeredDoc(
                  "MPS-Open",
                  "W:\\Code\\Github\\MPS-Open",
                  "P2.T1.D1",
                ).answered,
                ...answeredDoc(
                  "StartupGenerator",
                  "W:\\Code\\Github\\StartupGenerator",
                  "P3.T1.D1",
                ).answered,
              ],
            },
          },
          {
            fleet: macFleet,
            json: {
              decisions: [],
              answered: [
                ...answeredDoc("FleetCommand", MAC_ROOT, "P3.SS1.SH1.T2.D14")
                  .answered,
                ...answeredDoc(
                  "GambitFighters",
                  macPath("GambitFighters"),
                  "P1.T1.D1",
                ).answered,
                ...answeredDoc("MPS-Open", macPath("MPS-Open"), "P2.T1.D1")
                  .answered,
                ...answeredDoc(
                  "StartupGenerator",
                  macPath("StartupGenerator"),
                  "P3.T1.D1",
                ).answered,
              ],
            },
          },
        ]),
      );
      const projects = [
        {
          fleet: "fc-debian",
          name: "FleetCommand",
          slug: "fc-debian:FleetCommand",
          path: BOX_ROOT,
          planAt: "2026-12-08T00:00:00Z",
          tasks: [],
        },
        {
          fleet: pcFleet,
          name: "FleetCommand",
          slug: `${pcFleet}:FleetCommand`,
          path: PC_ROOT,
          planAt: "2026-12-16T12:00:00Z",
          registered_at: "2026-11-20T00:00:00Z",
          tasks: [],
        },
        {
          fleet: macFleet,
          name: "FleetCommand",
          slug: `${macFleet}:FleetCommand`,
          path: MAC_ROOT,
          planAt: "2026-12-15T12:00:00Z",
          registered_at: "2026-11-21T00:00:00Z",
          tasks: [],
        },
        {
          fleet: pcFleet,
          name: "GambitFighters",
          slug: `${pcFleet}:GambitFighters`,
          path: "W:\\Code\\Github\\GambitFighters",
          planAt: "2026-12-11T00:00:00Z",
          registered_at: "2026-12-06T00:00:00Z",
          tasks: [],
        },
        {
          fleet: macFleet,
          name: "GambitFighters",
          slug: `${macFleet}:GambitFighters`,
          path: macPath("GambitFighters"),
          planAt: "2026-12-16T00:00:00Z",
          registered_at: "2026-12-07T00:00:00Z",
          tasks: [],
        },
        {
          fleet: pcFleet,
          name: "MPS-Open",
          slug: `${pcFleet}:MPS-Open`,
          path: "W:\\Code\\Github\\MPS-Open",
          planAt: "2026-12-10T00:00:00Z",
          registered_at: "2026-12-02T04:00:00Z",
          tasks: [],
        },
        {
          fleet: macFleet,
          name: "MPS-Open",
          slug: `${macFleet}:MPS-Open`,
          path: macPath("MPS-Open"),
          planAt: "2026-12-10T00:00:00Z",
          registered_at: "2026-12-02T07:00:00Z",
          tasks: [],
        },
        {
          fleet: pcFleet,
          name: "StartupGenerator",
          slug: `${pcFleet}:StartupGenerator`,
          path: "W:\\Code\\Github\\StartupGenerator",
          tasks: [],
        },
        {
          fleet: macFleet,
          name: "StartupGenerator",
          slug: `${macFleet}:StartupGenerator`,
          path: macPath("StartupGenerator"),
          tasks: [],
        },
      ];
      // Put local first as FleetView does on each machine.
      projects.sort(
        (a, b) => Number(a.fleet !== "local") - Number(b.fleet !== "local"),
      );
      const groups = dec.build(projects);
      const byFleet: Record<string, string[]> = {};
      for (const g of groups) {
        const f = lib.isLocalFleet(g.fleet) ? "local" : String(g.fleet);
        const list = byFleet[f] ?? [];
        list.push(g.project);
        byFleet[f] = list;
      }
      const sectorMap: Record<string, string> = {};
      for (const m of sectors.machines ?? []) sectorMap[m.name] = m.host;
      for (const m of sectors.members ?? []) sectorMap[m.name] ??= m.name;
      const render: MachineRender = {
        modDir: "x",
        choices: [],
        refused: [],
        here,
        sectors: sectorMap,
        version: "t",
        pages: [
          {
            page: "decisions",
            choice: "all",
            counts: {
              waiting: 0,
              pageRows: 0,
              header: 0,
              sidebarBadge: 0,
              sidebarTooltip: 0,
            },
            rows: [],
            projects: byFleet,
            problems: [],
            text: [],
            ms: 1,
          },
        ],
      };
      const machineName = isPc ? "prince-desktop" : "macstudios-mac-studio";
      return {
        render,
        result: {
          machine: machineName,
          fleet: isPc ? "local" : "macstudios-mac-studio",
          ok: true,
          reason: "",
          note: "",
          render,
        },
      };
    };

    const pc = buildMachine("pc");
    const mac = buildMachine("mac");
    expect(compareRun([pc.result, mac.result], null)).toEqual([]);
    expect(pc.render.pages[0]?.projects).toEqual({
      local: ["FleetCommand", "MPS-Open"],
      "macstudios-mac-studio": ["GambitFighters", "StartupGenerator"],
    });
    expect(mac.render.pages[0]?.projects).toEqual({
      "prince-desktop": ["FleetCommand", "MPS-Open"],
      local: ["GambitFighters", "StartupGenerator"],
    });
  });
});

describe("P10.SS1.SH1.T68: an offline machine (ROG) never breaks the Decisions view", () => {
  const cx = { spawn: () => {}, notify: () => {} };
  const theme = {
    foreground: "#fff",
    muted: "#aaa",
    dim: "#888",
    surface: "#222",
    raised: "#333",
    hover: "#444",
    border: "#555",
    accent: "#69f",
  };

  test("a machine going offline between loads does not produce a spurious read error on Decisions", async () => {
    // Cached choices still think rog is reachable (from an earlier poll).
    L.choices = sel.fleetChoices({
      fleets: [
        { name: "local", local: true, reachable: true, compatible: true },
        { name: "rog", reachable: true, compatible: true },
      ],
      unreachable: [],
    });
    L.at = Date.now();

    // Fresh screen fleet now reports rog unreachable and omits its group.
    const freshFleet = {
      fleets: {
        fleets: [
          {
            name: "local",
            local: true,
            version: V,
            reachable: true,
            compatible: true,
          },
        ],
        unreachable: [{ name: "rog", reason: "sector is unreachable" }],
      },
      groups: [
        {
          fleet: "local",
          ok: true,
          err: "",
          spacedocks: [
            {
              name: "FleetCommand",
              path: PC_ROOT,
              exists: true,
              registered_at: "2026-11-20T00:00:00Z",
            },
          ],
          agents: [],
          bearings: {
            decisions: [
              {
                spacedock: "FleetCommand",
                path: PC_ROOT,
                holds: [
                  {
                    id: "P1.T1.D1",
                    prompt: "Ship it?",
                    options: ["Yes", "No"],
                    reasons: "Ready.",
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
      sectors: {
        machines: [
          {
            name: "rog",
            host: "laptop-tp0nnl4l",
            target: "prince@100.106.214.69",
            state: "unreachable",
          },
        ],
      },
      here: { name: "windows", host: "PRINCE-Desktop" },
      snapshots: {
        local: {
          [PC_ROOT]: { plan: [], planAt: "2026-12-16T12:00:00Z" },
        },
      },
    };
    setExecHandler(
      async (_c, args = []) => {
        if (args.includes("screen") && args.includes("fleet"))
          return { code: 0, stdout: JSON.stringify(freshFleet), stderr: "" };
        if (args.includes("fleet") && args.includes("ls"))
          return {
            code: 0,
            stdout: JSON.stringify(freshFleet.fleets),
            stderr: "",
          };
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );

    await dec.loadDecisions(true);
    expect(G.error).toBeNull();
    expect(dec.decisionsWaiting().n).toBe(1);

    const tree = dec.decisionsView(
      { projects: G.projects },
      theme,
      cx,
      () => {},
    );
    const text = allText(tree);
    expect(text.some((s) => /Could not read the decisions/i.test(s))).toBe(
      false,
    );
    expect(text.some((s) => s.includes("rog · unreachable"))).toBe(true);
    expect(text.some((s) => s.includes("Ship it?"))).toBe(true);
  });

  test("selecting an offline machine shows an offline notice with one click back to all fleets", () => {
    L.choices = sel.fleetChoices({
      fleets: [
        { name: "local", local: true, reachable: true, compatible: true },
      ],
      unreachable: [{ name: "rog", reason: "sector is unreachable" }],
    });
    G.at = Date.now();
    G.raw = dec.bearingsToRaw({
      decisions: [
        {
          fleet: "local",
          spacedock: "FleetCommand",
          path: PC_ROOT,
          holds: [
            {
              id: "P1.T1.D1",
              prompt: "Ship it?",
              options: ["Yes", "No"],
              reasons: "Ready.",
              state: "open",
            },
          ],
        },
      ],
      answered: [],
    });
    G.projects = [
      {
        fleet: "local",
        name: "FleetCommand",
        slug: "local:FleetCommand",
        path: PC_ROOT,
        tasks: [],
      },
    ];
    sel.setSelectedFleet("rog");
    const tree = dec.decisionsView(
      { projects: G.projects },
      theme,
      cx,
      () => {},
    );
    const text = allText(tree);
    expect(walk(tree).some((e) => idOf(e) === "mp-dec-offline")).toBe(true);
    expect(
      text.some(
        (s) =>
          s.includes("rog is offline (sector is unreachable)") &&
          s.includes("1 waiting on other machines hidden (FleetCommand)") &&
          s.includes("click to show all fleets"),
      ),
    ).toBe(true);
    expect(text.some((s) => s.includes("rog is offline right now."))).toBe(
      true,
    );
    // A connected machine that never joined the live store is not said to be offline (task P30.SS1.SH1.T37).
    L.choices = sel.fleetChoices({
      fleets: [
        { name: "local", local: true, reachable: true, compatible: true },
      ],
      unreachable: [{ name: "rog", reason: "not joined to the live store" }],
    });
    const said = allText(
      dec.decisionsView({ projects: G.projects }, theme, cx, () => {}),
    ).join("\n");
    expect(said).toContain("rog has no values here");
    expect(said).toContain("rog has not joined the live store");
    expect(said).toContain("rog · not joined");
    expect(said).not.toContain("offline");
  });

  test("an offline copy never beats a reachable real owner for a shared repo", () => {
    L.choices = sel.fleetChoices({
      fleets: [
        { name: "local", local: true, reachable: true, compatible: true },
      ],
      unreachable: [{ name: "rog", reason: "sector is unreachable" }],
    });
    const { copy } = dec.projectOwner(
      [
        {
          fleet: "rog",
          name: "FleetCommand",
          path: "C:\\rog\\FleetCommand",
          planAt: "2026-12-20T00:00:00Z",
        },
        {
          fleet: "local",
          name: "FleetCommand",
          path: PC_ROOT,
          planAt: "2026-12-16T00:00:00Z",
        },
      ],
      L.choices,
    );
    expect(copy?.fleet).toBe("local");
  });
});
