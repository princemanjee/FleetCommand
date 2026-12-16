// Plan task 120: the fleet selector. Two fleets are faked behind the same `fleetctl` call the screens make:
// a call with `--fleet other` is answered by the other fleet's own data, any other call by this fleet's.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, dir, f)).href);

const totals = (n: number) => ({
  requests: n,
  input: 10 * n,
  output: 5 * n,
  cost_usd: 1.5 * n,
  cost_cents: 150 * n,
  local_requests: 0,
  local_tokens: 0,
});
const panel = (n: number, ship: string) => ({
  day: "2026-11-20",
  period: { since: "2026-11-20", until: "2026-11-20" },
  total: totals(n),
  by: {
    spacedock: [{ id: `repo-${ship}`, attributed: true, ...totals(n) }],
    ship: [{ id: ship, attributed: true, ...totals(n) }],
    rank: [{ id: "commander", attributed: true, ...totals(n) }],
    task: [],
  },
  ships: [
    {
      ship,
      shield_usd: 10,
      spent_usd: 1.5 * n,
      remaining_usd: 10 - 1.5 * n,
      local_requests: 0,
      local_tokens: 0,
    },
  ],
  agents: [
    {
      agent: "claude",
      log_tokens: 100 * n,
      log_cost_usd: n,
      gateway_tokens: 50 * n,
      outside_tokens: 50 * n,
      outside_gateway: true,
    },
    {
      agent: "codex",
      log_tokens: 0,
      log_cost_usd: 0,
      gateway_tokens: 0,
      outside_tokens: 0,
      outside_gateway: false,
    },
  ],
});
const hold = (id: string) => ({
  id,
  prompt: `Question ${id}`,
  options: ["Yes", "No"],
  recommendation: "Yes",
  reasons: "because",
  state: "open",
  gates: null,
});

describe("fleet selector (plan task 120)", () => {
  let sel: Mod;
  let dec: Mod;
  let spend: Mod;
  let topo: Mod;
  let calls: string[][];
  let otherHolds: string[];
  const fleetLs = {
    fleets: [
      { name: "local", local: true, reachable: true, compatible: true },
      { name: "pc", local: false, reachable: true, compatible: true },
    ],
    unreachable: [{ name: "lab", reason: "no route" }],
  };

  beforeAll(async () => {
    resetSharedStore();
    sel = await load("fleetsel.js");
    dec = await load("decisions.js");
    spend = await load("spendview.js");
    topo = await load("topologyview.js");
    calls = [];
    otherHolds = ["D9"];
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const remote = args[0] === "--fleet";
      const rest = remote ? args.slice(2) : args;
      const out = (v: unknown) => ({
        code: 0,
        stdout: JSON.stringify(v),
        stderr: "",
      });
      if (rest[0] === "fleet" && rest[1] === "ls") return out(fleetLs);
      if (rest[0] === "spend")
        return out(remote ? panel(4, "S2") : panel(1, "S1"));
      if (rest[0] === "bearings")
        return out({
          decisions: [
            {
              spacedock: "repo",
              path: remote ? "/pc/repo" : "/mac/repo",
              holds: (remote ? otherHolds : ["D1"]).map(hold),
            },
          ],
          work: [],
          answered: [],
        });
      if (rest[0] === "answer") {
        if (remote) otherHolds = otherHolds.filter((h) => h !== rest[1]);
        return out({ ok: true });
      }
      return out([]);
    });
    await sel.loadFleetChoices(true);
  });

  it("lists every fleet in one order by name (task P10.SS1.SH1.T93), marks the unreachable one, and ends with all fleets", () => {
    const c = sel.fleetChoices(fleetLs);
    // No machine name is given here, so this fleet is "This fleet" and sorts by that name.
    expect(c.map((x: Mod) => x.value)).toEqual(["lab", "pc", "local", "all"]);
    expect(c.find((x: Mod) => x.value === "lab")).toMatchObject({
      reachable: false,
      reason: "no route",
    });
    expect(c.find((x: Mod) => x.value === "local").label).toBe("This fleet");
    expect(c[c.length - 1].value).toBe("all");
    expect(sel.targetFleets("all", c)).toEqual(["pc", "local"]);
    expect(sel.targetFleets("pc", c)).toEqual(["pc"]);
  });

  it("spend of the chosen fleet equals that fleet's own panel, and all adds both", async () => {
    const one = await sel.readSelected("pc", ["spend", "panel"], {
      json: true,
    });
    expect(one).toHaveLength(1);
    expect(one[0].json).toEqual(panel(4, "S2"));
    const calls1 = calls.find((a) => a[0] === "--fleet" && a[2] === "spend");
    expect(calls1?.slice(0, 2)).toEqual(["--fleet", "pc"]);
    const all = await sel.readSelected("all", ["spend", "panel"], {
      json: true,
    });
    const merged = sel.mergeSpendPanels(all.map((g: Mod) => g.json));
    expect(merged.total.cost_usd).toBeCloseTo(1.5 + 6, 6);
    expect(merged.total.requests).toBe(5);
    expect(merged.ships.map((s: Mod) => s.ship).sort()).toEqual(["S1", "S2"]);
    expect(
      merged.agents.find((a: Mod) => a.agent === "claude").log_tokens,
    ).toBe(500);
    expect(spend.usd(merged.total.cost_usd)).toBe("$7.50");
  });

  it("decisions of the chosen fleet equal its bearings; an answer goes to the owner and closes it there", async () => {
    sel.setSelectedFleet("pc");
    await dec.loadDecisions(true);
    // biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
    const G = (globalThis as any).__fvDec3;
    // Every fleet is read (bug B44); the page lists the chosen fleet's decisions only.
    const shown = dec.build([], "pc");
    expect(
      shown.map((g: Mod) => [g.fleet, g.items.map((i: Mod) => i.key)]),
    ).toEqual([["pc", ["D9"]]]);
    expect(shown[0].items[0].fleet).toBe("pc");
    sel.setSelectedFleet("all");
    await dec.loadDecisions(true);
    expect(G.raw.map((r: Mod) => r.fleet).sort()).toEqual(["local", "pc"]);
    const d = G.raw.find((r: Mod) => r.fleet === "pc").items[0];
    calls.length = 0;
    const err = await dec.saveDecision({ ...d, id: d.key }, d.options[0], "");
    expect(err).toBeNull();
    const ans = calls.find((a) => a.includes("answer"));
    expect(ans?.slice(0, 3)).toEqual(["--fleet", "pc", "answer"]);
    expect(ans).toContain("D9");
    expect(ans).toContain("/pc/repo");
    expect(otherHolds).toEqual([]);
    // Reloaded (in the background since task P8.SS1.SH1.T81: waited for here): the other fleet's decision is gone
    // there, this fleet's D1 is untouched.
    await dec.loadDecisions(true);
    expect(
      G.raw.flatMap((r: Mod) => r.items.map((i: Mod) => `${r.fleet}:${i.key}`)),
    ).toEqual(["local:D1"]);
  });

  it("filters spacedocks and the topology by the selection", () => {
    const sd = [
      { fleet: "local", name: "a" },
      { fleet: "pc", name: "b" },
      { loose: true, name: "x" },
    ];
    expect(sel.filterByFleet(sd, "local").map((x: Mod) => x.name)).toEqual([
      "a",
      "x",
    ]);
    expect(sel.filterByFleet(sd, "pc").map((x: Mod) => x.name)).toEqual([
      "b",
      "x",
    ]);
    expect(sel.filterByFleet(sd, "all")).toHaveLength(3);
    const fleets = [{ name: "local" }, { name: "pc" }];
    expect(sel.topologyFleets(fleets, "pc")).toEqual([{ name: "pc" }]);
    expect(topo.topologyRows(sel.topologyFleets(fleets, "all"))).toHaveLength(
      2,
    );
  });

  it("a terminal row remembers the fleet that owns it", () => {
    const rows = topo.topologyRows([
      {
        name: "pc",
        reachable: true,
        counts: {
          spacedocks: 1,
          ships: 0,
          captains: 0,
          commanders: 1,
          fighters: 0,
        },
        spacedocks: [
          {
            name: "r",
            exists: true,
            ships: [],
            loose: [
              { address: "t1", name: "c", state: "working", rank: "commander" },
            ],
          },
        ],
      },
    ]);
    expect(rows.find((r: Mod) => r.kind === "agent").fleet).toBe("pc");
  });
});
