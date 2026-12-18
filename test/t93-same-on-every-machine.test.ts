// Task P10.SS1.SH1.T93: every FleetView page shows the whole fleet the same from every machine. A machine calls
// itself "local"; these tests give the same fleet as each machine sees it and check that the names and the order
// on screen do not depend on which machine draws.
import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { runScreenAssimilations } from "../src/assimilations.ts";
import { extDay, readExtUsage } from "../src/ext-usage.ts";
import { REA_VERSION, type Runner } from "../src/rea.ts";
import { canonRecord, type MachineRender } from "../src/screen-check.ts";
import { maskClock, type PageRecord } from "../src/screen-check-render.ts";
import { topologyAsk } from "../src/topology.ts";

const dir = join(import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(join(dir, f)).href);

const PC = "prince-desktop";
const MAC = "macstudios-mac-studio";
const ROG = "rog";
const BOX = "fc-tasks";
const ALL = [PC, MAC, ROG];

/** The fleet as `machine` sees it: itself "local", the others by name, the container behind the Mac. */
function seenFrom(machine: string) {
  const others = ALL.filter((m) => m !== machine);
  const fleets = {
    fleets: [
      { name: "local", local: true },
      ...others.map((name) => ({ name, reachable: true })),
      machine === MAC
        ? { name: BOX, reachable: true, hosted: true }
        : { name: BOX, reachable: true, via: MAC },
    ],
    unreachable: [],
  };
  const sectors = {
    members: [
      { name: machine, how: "this_machine" },
      ...others.map((name) => ({ name, how: "direct" })),
    ],
  };
  return { fleets, sectors };
}

describe("the one name and order of fleets (task P10.SS1.SH1.T93)", () => {
  it("the fleet list reads the same from the PC, the Mac and the ROG", async () => {
    const lib = await load("lib.js");
    const labels = ALL.map((m) =>
      lib
        .parseFleetListing(seenFrom(m).fleets, m)
        .fleets.map((f: Mod) => f.label),
    );
    expect(labels[0]).toEqual([MAC, PC, ROG, BOX]);
    expect(labels[1]).toEqual(labels[0]);
    expect(labels[2]).toEqual(labels[0]);
  });

  it("the fleet selector reads the same on every machine, All fleets last", async () => {
    const sel = await load("fleetsel.js");
    const labels = ALL.map((m) => {
      const v = seenFrom(m);
      return sel
        .fleetChoices(v.fleets, v.sectors)
        .map((c: Mod) => (c.value === "all" ? "all" : c.label));
    });
    expect(labels[0]).toEqual([MAC, PC, ROG, BOX, "all"]);
    expect(labels[1]).toEqual(labels[0]);
    expect(labels[2]).toEqual(labels[0]);
  });

  it("fleetLabel and fleetOrder name this machine as the others do and put it in its place by name", async () => {
    const lib = await load("lib.js");
    for (const m of ALL) {
      const v = seenFrom(m);
      expect(lib.fleetLabel("local", v)).toBe(m);
      const names = ["local", ...ALL.filter((x) => x !== m), BOX];
      const sorted = [...names]
        .sort((a, b) => lib.fleetOrder(a, b, v))
        .map((x) => lib.fleetLabel(x, v));
      expect(sorted).toEqual([MAC, PC, ROG, BOX]);
    }
  });

  it("with no machine name known, this fleet is still 'This fleet'", async () => {
    const lib = await load("lib.js");
    expect(lib.fleetLabel("local", { sectors: { members: [] } })).toBe(
      "This fleet",
    );
  });
});

describe("the Dashboard's sums are the whole fleet's on every machine", () => {
  it("Gemini tokens and Antigravity prompts are summed over every machine's usage answer", async () => {
    const dash = await load("dashboard.js");
    const pc = {
      days: [],
      ext: { gemini: { "2026-12-15": 100 }, agy: { "2026-12-15": 2 } },
    };
    const mac = {
      days: [],
      ext: { gemini: { "2026-12-15": 50 }, agy: { "2026-12-16": 3 } },
    };
    const a = dash.mergeUsageDays([pc, mac]);
    expect(a).toEqual({
      "2026-12-15": { claude: 0, codex: 0, gemini: 150, agy: 2 },
      "2026-12-16": { claude: 0, codex: 0, gemini: 0, agy: 3 },
    });
    // The order the answers come in (this machine's first) does not change the sum.
    expect(dash.mergeUsageDays([mac, pc])).toEqual(a);
    expect(dash.usageHasExt([pc])).toBe(true);
    expect(dash.usageHasExt([{ days: [] }])).toBe(false);
  });
});

describe("Assimilations list the same copy on every machine", () => {
  it("of one Assimilation on two machines the newest copy wins, whichever machine draws", async () => {
    const M = await load("assimilationmodel.js");
    const old = { id: "R1", project: "notes", updated: "2026-12-10T00:00:00Z" };
    const fresh = { ...old, updated: "2026-12-12T00:00:00Z", title: "new" };
    const fromPc = M.mergeLists([
      { fleet: "local", items: [old] },
      { fleet: MAC, items: [fresh] },
    ]);
    const fromMac = M.mergeLists([
      { fleet: "local", items: [fresh] },
      { fleet: PC, items: [old] },
    ]);
    expect(fromPc).toHaveLength(1);
    expect(fromPc[0].title).toBe("new");
    expect(fromMac[0].title).toBe("new");
  });
});

describe("Assimilations sector is ready on every machine once REA is on any", () => {
  const noRea: Runner = (cmd) =>
    cmd === "rea"
      ? null
      : {
          status: 0,
          stdout: cmd === "node" ? "v24.12.0" : "10.0.0",
          stderr: "",
        };
  const readout = async (reaElsewhere: boolean) => {
    const out: string[] = [];
    await runScreenAssimilations(["--json"], {
      out: (l) => out.push(l),
      err: () => {},
      rea: noRea,
      others: async () => ({
        names: [MAC],
        run: async () => ({
          code: 0,
          stdout: JSON.stringify({
            assimilations: [],
            rea: { installed: reaElsewhere, version: REA_VERSION },
          }),
          stderr: "",
        }),
      }),
    });
    return JSON.parse(out.join("\n")) as {
      rea: { installed: boolean };
      sector: { meaning: string };
    };
  };
  it("a machine without REA says Assimilations when the Mac has it, and Planned when no machine has", async () => {
    const yes = await readout(true);
    expect(yes.rea.installed).toBe(false);
    expect(yes.sector.meaning).toBe("Assimilations");
    expect((await readout(false)).sector.meaning).toMatch(/^Planned/);
  });
});

describe("fleetctl usage carries Gemini CLI and Antigravity use", () => {
  const home = mkdtempSync(join(tmpdir(), "fc-t93-ext-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  it("reads Gemini tokens per day and Antigravity prompts per day, leaving out slash commands", () => {
    const now = new Date("2026-12-16T12:00:00").getTime();
    const chats = join(home, ".gemini", "tmp", "proj", "chats");
    mkdirSync(chats, { recursive: true });
    writeFileSync(
      join(chats, "session-2026-12-15-a.json"),
      JSON.stringify({
        messages: [
          {
            id: "1",
            timestamp: "2026-12-15T10:00:00",
            tokens: { input: 10, output: 5 },
          },
          { id: "2", timestamp: "2026-12-15T11:00:00", tokens: { total: 100 } },
        ],
      }),
    );
    const agy = join(home, ".gemini", "antigravity-cli");
    mkdirSync(agy, { recursive: true });
    writeFileSync(
      join(agy, "history.jsonl"),
      [
        { timestamp: "2026-12-16T09:00:00", type: "prompt" },
        { timestamp: "2026-12-16T09:05:00", type: "slash_command" },
        { timestamp: new Date("2026-12-14T09:00:00").getTime() },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    expect(readExtUsage(home, now)).toEqual({
      gemini: { "2026-12-15": 115 },
      agy: { "2026-12-16": 1, "2026-12-14": 1 },
    });
    expect(extDay("nonsense")).toBeUndefined();
  });
});

describe("the screen check compares every page by what it says", () => {
  it("masks clock times and ages, so a draw a minute later reads the same", () => {
    expect(maskClock("newest 2026-12-02 04:39 $3.00")).toBe(
      "newest <time> $3.00",
    );
    expect(maskClock("read PC 5s ago · Mac 2 min ago")).toBe(
      "read PC <age> · Mac <age>",
    );
    expect(maskClock("12 tasks, 3 ships")).toBe("12 tasks, 3 ships");
  });

  it("names a fleet inside an item's id as every machine names it", () => {
    const r = {
      here: { name: "windows", host: "Prince-Desktop" },
      sectors: { macos: "macstudios-mac-studio.local" },
    } as unknown as MachineRender;
    const page: PageRecord = {
      page: "dashboard",
      choice: "local",
      counts: {},
      rows: ["local|FleetCommand|done:d:local:FleetCommand:T1"],
      projects: {},
      problems: [],
      text: [],
      ms: 0,
    };
    expect(canonRecord(r, page).rows).toEqual([
      "prince-desktop|FleetCommand|done:d:prince-desktop:FleetCommand:T1",
    ]);
  });
});

describe("Topology reads the containers behind the Mac from every machine", () => {
  it("asks a member reached through another machine through it, and a machine of its own directly", () => {
    expect(topologyAsk({ name: "fc-arch", via: MAC })).toEqual({
      on: MAC,
      args: ["--fleet", "fc-arch", "topology", "--local", "--json"],
    });
    expect(topologyAsk({ name: ROG })).toEqual({
      on: ROG,
      args: ["topology", "--local", "--json"],
    });
  });
});
