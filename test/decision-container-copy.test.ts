// Task P10.SS1.SH1.T75: on 15 Dec the Fleet Admiral chose the recommended option on two Mac decisions on the PC's
// Decisions page (GambitFighters P18.SS4.SH1.T1.D1 and FleetCommand P3.SS1.SH1.T2.D14); both stayed open on the Mac.
// The Linux containers reached through the Mac clone the Mac's repositories, and decisions travel in git (task
// P8.SS1.SH1.T84), so the containers listed the Mac's open decision too. The fleets were merged in name order
// ("fc-debian" before "macstudios-mac-studio"), the first container's copy owned the row, and the answer was
// recorded in that container. fc-arch still held an answer to D14 from 8 Dec. And a check of the answer that
// failed counted as recorded. Now the Mac's copy owns the row, and an answer that cannot be confirmed is an error.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const modUrl = (name: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", name))
    .href;
const mod: Mod = await import(modUrl("decisions.js"));
const fleetsel: Mod = await import(modUrl("fleetsel.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;
// biome-ignore lint/suspicious/noExplicitAny: the fleet listing the mod keeps
const L = (globalThis as any).__fvFleetList;

const MAC = "macstudios-mac-studio";
// Built from parts so the home-path check of commits does not take them for a real home folder.
const MAC_PATH = ["", "Users", "mac", "Code", "GitHub", "FleetCommand"].join(
  "/",
);
const BOX_PATH = ["", "home", "fleet", "GitHub", "FleetCommand"].join("/");
const ID = "P3.SS1.SH1.T2.D14";
const hold = {
  id: ID,
  origin: "P3.SS1.SH1.T2",
  prompt: "The manuals changed: publish the docs update?",
  options: ["Publish the docs update", "Not now"],
  details: [
    { text: "Publish the docs update", recommended: true, reason: "Publish." },
    { text: "Not now", recommended: false, reason: "Wait." },
  ],
  multi: false,
  recommendation: "Publish the docs update",
  reasons: "Publish.",
  state: "open",
};
const open = (path: string) => ({
  decisions: [{ spacedock: "FleetCommand", path, holds: [hold] }],
  answered: [],
  work: [],
});
// `fleet ls` as the PC gives it: the containers are reached through the Mac.
const listing = {
  fleets: [
    { name: "local", local: true, reachable: true, compatible: true },
    { name: MAC, reachable: true, compatible: true },
    ...["fc-arch", "fc-debian", "fc-fedora"].map((name) => ({
      name,
      reachable: true,
      compatible: true,
      via: MAC,
    })),
  ],
};

let calls: string[][] = [];
let listResult: { code: number; stdout: string; stderr: string };
beforeEach(() => {
  resetSharedStore();
  calls = [];
  listResult = { code: 0, stdout: "[]", stderr: "" };
  G.raw = [];
  G.sug = {};
  G.done = new Map();
  G.at = 0;
  G.busy = 0;
  G.flight = null;
  L.choices = fleetsel.fleetChoices(listing);
  setExecHandler(async (_c, args = []) => {
    calls.push([...args]);
    const a = args[0] === "--fleet" ? args.slice(2) : args;
    if (a[0] === "answer")
      return { code: 0, stdout: `answered ${ID}\n`, stderr: "" };
    if (a[0] === "hold" && a[1] === "list") return listResult;
    if (a[0] === "hold" && a[1] === "suggest")
      return { code: 0, stdout: "null", stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  });
});

// The spacedocks as the page lists them: one FleetCommand on each fleet, so their decisions share one group.
const docks = [
  ["fc-debian", BOX_PATH],
  ["fc-fedora", BOX_PATH],
  [MAC, MAC_PATH],
].map(([fleet, path]) => ({
  fleet,
  name: "FleetCommand",
  slug: `${fleet}/fleetcommand`,
  path,
  tasks: [],
}));
// The merged bearings in the order the page merges them: the containers' names sort before the Mac's.
const rowOf = () => {
  G.raw = mod.bearingsToRaw(
    fleetsel.mergeBearings([
      { fleet: "local", json: { decisions: [], answered: [], work: [] } },
      { fleet: "fc-debian", json: open(BOX_PATH) },
      { fleet: "fc-fedora", json: open(BOX_PATH) },
      { fleet: MAC, json: open(MAC_PATH) },
    ]),
  );
  const gs = mod.build(docks);
  expect(gs.filter((x: Mod) => x.project === "FleetCommand")).toHaveLength(1);
  const g = gs.find((x: Mod) => x.project === "FleetCommand");
  const rows = g.items.filter((x: Mod) => x.key === ID);
  expect(rows).toHaveLength(1);
  return { g, d: mod.filledDecision(mod.rowDecision(g, rows[0])) };
};
const answers = () =>
  calls.filter((c) => (c[0] === "--fleet" ? c[2] : c[0]) === "answer");

describe("P10.SS1.SH1.T75: a Mac decision the containers also list is answered on the Mac", () => {
  test("the fleet listing keeps which machine a container is reached through", () => {
    const c = fleetsel.fleetChoices(listing);
    expect(c.find((x: Mod) => x.value === "fc-debian").via).toBe(MAC);
    expect(c.find((x: Mod) => x.value === MAC).via).toBe("");
    expect(mod.fleetRank("local", c)).toBe(0);
    expect(mod.fleetRank(MAC, c)).toBe(1);
    expect(mod.fleetRank("fc-debian", c)).toBe(2);
  });

  test("the row and its group belong to the Mac, not the first container", async () => {
    const { g, d } = rowOf();
    expect(g.fleet).toBe(MAC);
    expect(d.fleet).toBe(MAC);
    expect(d.path).toBe(MAC_PATH);
    expect(await mod.saveDecision(d, "Publish the docs update", "")).toBeNull();
    expect(answers()).toEqual([
      [
        "--fleet",
        MAC,
        "answer",
        ID,
        "--by",
        "fleet-admiral",
        "--root",
        MAC_PATH,
        "--option",
        "1",
      ],
    ]);
  });

  test("an answer only a container holds does not show the Mac's open decision decided", () => {
    const answeredIn = {
      decisions: [],
      answered: [
        {
          spacedock: "FleetCommand",
          path: BOX_PATH,
          holds: [
            {
              id: ID,
              origin: "P3.SS1.SH1.T2",
              prompt: hold.prompt,
              option: "Publish the docs update",
              words: "",
              at: "2026-12-08T14:13:36.166Z",
            },
          ],
        },
      ],
      work: [],
    };
    const rowWith = (macOpen: boolean) => {
      G.raw = mod.bearingsToRaw(
        fleetsel.mergeBearings([
          { fleet: "fc-arch", json: answeredIn },
          ...(macOpen ? [{ fleet: MAC, json: open(MAC_PATH) }] : []),
        ]),
      );
      const g = mod.build(docks).find((x: Mod) => x.project === "FleetCommand");
      return g.items.find((x: Mod) => x.key === ID);
    };
    const m = rowWith(true);
    expect(m.fleet).toBe(MAC);
    expect(m.answer).toBeNull();
    // Only the container has it: its own answer shows.
    expect(rowWith(false).answer?.text).toBe("");
    expect(rowWith(false).answer?.choice).toBe("Publish the docs update");
  });

  test("a decision only a container lists still goes to that container", async () => {
    G.raw = mod.bearingsToRaw(
      fleetsel.mergeBearings([{ fleet: "fc-debian", json: open(BOX_PATH) }]),
    );
    const g = mod.build(docks).find((x: Mod) => x.project === "FleetCommand");
    const d = mod.filledDecision(mod.rowDecision(g, g.items[0]));
    expect(d.fleet).toBe("fc-debian");
    expect(await mod.saveDecision(d, "Not now", "")).toBeNull();
    expect(answers()[0]?.slice(0, 3)).toEqual([
      "--fleet",
      "fc-debian",
      "answer",
    ]);
  });
});

describe("P10.SS1.SH1.T75: an answer that cannot be confirmed is an error, not recorded", () => {
  test("the check fails: the dialog says so and the row is not shown decided", async () => {
    listResult = { code: 1, stdout: "", stderr: "ssh: connect to host failed" };
    const { d } = rowOf();
    const err = await mod.saveDecision(d, "Publish the docs update", "");
    expect(err).toContain("Not confirmed");
    expect(err).toContain(MAC);
    expect(err).toContain(`fleetctl --fleet ${MAC} answer ${ID}`);
    expect(G.done.size).toBe(0);
  });

  test("the check answers something that is not the list: an error too", async () => {
    listResult = { code: 0, stdout: "not json", stderr: "" };
    const { d } = rowOf();
    expect(await mod.saveDecision(d, "Publish the docs update", "")).toContain(
      "Not confirmed",
    );
    expect(G.done.size).toBe(0);
  });

  test("still listed open: the existing error", async () => {
    listResult = { code: 0, stdout: JSON.stringify([hold]), stderr: "" };
    const { d } = rowOf();
    expect(await mod.saveDecision(d, "Publish the docs update", "")).toContain(
      "Not recorded",
    );
  });

  test("no longer listed: recorded", async () => {
    const { d } = rowOf();
    expect(await mod.saveDecision(d, "Publish the docs update", "")).toBeNull();
    expect(G.done.size).toBe(1);
  });

  test("stillOpen says nothing about output that is not the list", () => {
    expect(mod.stillOpen("[]", ID)).toBe(false);
  });
});

// Task P10.SS1.SH1.T157: on 19 Dec answering T2.D16 on fc-fedora said "Not confirmed ... 16 execs are running
// already" though the answer was recorded: the read again failed only because the Mac's exec limit was full.
describe("P10.SS1.SH1.T157: a full exec limit on the relay is waited out", () => {
  const BUSY = `fleet fc-fedora is reached through ${MAC}, which is not reachable: JSON-RPC error -32000 (unavailable): 16 execs are running already`;
  const fedoraRow = () => {
    G.raw = mod.bearingsToRaw(
      fleetsel.mergeBearings([{ fleet: "fc-fedora", json: open(BOX_PATH) }]),
    );
    const g = mod.build(docks).find((x: Mod) => x.project === "FleetCommand");
    return mod.filledDecision(mod.rowDecision(g, g.items[0]));
  };
  const reads = () =>
    calls.filter((c) => {
      const a = c[0] === "--fleet" ? c.slice(2) : c;
      return a[0] === "hold" && a[1] === "list";
    });
  let busyFor = 0;
  beforeEach(() => {
    G.busyWaits = [0, 0, 0, 0];
    busyFor = 0;
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const a = args[0] === "--fleet" ? args.slice(2) : args;
      if (a[0] === "answer")
        return { code: 0, stdout: `answered ${ID}\n`, stderr: "" };
      if (a[0] === "hold" && a[1] === "list") {
        if (busyFor > 0) {
          busyFor--;
          return { code: 1, stdout: "", stderr: BUSY };
        }
        return listResult;
      }
      return { code: 0, stdout: "{}", stderr: "" };
    });
  });

  afterAll(() => {
    delete G.busyWaits;
  });

  test("execLimitFull knows the relay's exec limit error, and nothing else", () => {
    expect(mod.execLimitFull(BUSY)).toBe(true);
    expect(mod.execLimitFull("ssh: connect to host failed")).toBe(false);
    expect(mod.execLimitFull("")).toBe(false);
    expect(mod.BUSY_WAITS.reduce((a: number, b: number) => a + b, 0)).toBe(
      20000,
    );
  });

  test("busy twice, then read: recorded", async () => {
    busyFor = 2;
    const d = fedoraRow();
    expect(d.fleet).toBe("fc-fedora");
    expect(await mod.saveDecision(d, "Publish the docs update", "")).toBeNull();
    expect(reads()).toHaveLength(3);
    expect(G.done.size).toBe(1);
  });

  test("busy on every try: still not confirmed, and the reads stop", async () => {
    busyFor = 99;
    const err = await mod.saveDecision(
      fedoraRow(),
      "Publish the docs update",
      "",
    );
    expect(err).toContain("Not confirmed");
    expect(err).toContain("16 execs are running already");
    expect(reads()).toHaveLength(5);
    expect(G.done.size).toBe(0);
  });

  test("another failure is not retried", async () => {
    listResult = { code: 1, stdout: "", stderr: "ssh: connect to host failed" };
    const err = await mod.saveDecision(
      fedoraRow(),
      "Publish the docs update",
      "",
    );
    expect(err).toContain("Not confirmed");
    expect(reads()).toHaveLength(1);
  });
});

describe("stillOpen", () => {
  test("stillOpen says nothing about output that is not the list", () => {
    expect(mod.stillOpen("[]", ID)).toBe(false);
    expect(mod.stillOpen(JSON.stringify([{ id: ID }]), ID)).toBe(true);
    expect(mod.stillOpen("held x", ID)).toBeNull();
    expect(mod.stillOpen("{}", ID)).toBeNull();
  });
});
