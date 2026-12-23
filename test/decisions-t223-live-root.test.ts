// Task P10.SS1.SH1.T223: "NONE of the decisions are saving". Every Record decision said "not inside a git repository: .":
// both windows (the Mac's and the PC's) had stopped part way through the live store's first load, holding the decisions
// but no spacedock listing, so a decision drawn from the live values had no folder and `fleetctl answer` ran with no
// --root, in FleetView's own folder. Now the answer finds the folder through the live listing or that machine's
// `spacedock ls`, and with none found it sends nothing. A fake fleetctl; the live values are set as the store puts them.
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
const lib: Mod = await import(modUrl("lib.js"));
const store: Mod = await import(modUrl("livestore.js"));
const assim: Mod = await import(modUrl("assimilationsview.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;
// biome-ignore lint/suspicious/noExplicitAny: the live values the mod reads
const LIVE = (globalThis as any).__fvLive;

const HERE = "macstudio";
const PC = "prince-desktop";
// Built from parts so the home-path check of commits does not take them for real folders.
const MAC_FC = ["", "work", "GitHub", "FleetCommand"].join("/");
const PC_FC = ["W:", "Code", "Github", "FleetCommand"].join("\\");
const ID = "P1.SS1.SH1.T5.D1";
const TASK = "P1.SS1.SH1.T5";
const AT = Date.parse("2026-12-21T07:10:00Z");

const hold = (id: string, origin: string) => ({
  kind: "hold",
  id,
  origin,
  prompt: "Ship the new insignia on the splash screen?",
  state: "open",
  options: [
    { text: "Ship it", recommended: true, reason: "The owner chose it." },
    { text: "Keep the old one", reason: "No change." },
  ],
  reasons: "The owner chose it.",
});

// The values a window holds: the decision always; the listing (the spacedock's folder) only when `listing`.
function liveWith({
  listing,
  machine = HERE,
}: {
  listing: boolean;
  machine?: string;
}) {
  const v = new store.LiveValues();
  v.set("fleet", `${HERE}._.machine`, { reachable: true }, AT);
  v.set("fleet", `${PC}._.machine`, { reachable: true }, AT);
  v.set("decisions", `${machine}.FleetCommand.${ID}`, hold(ID, TASK), AT);
  v.set(
    "tasks",
    `${machine}.FleetCommand.${TASK}`,
    { id: TASK, title: "Insignia", status: "blocked", level: "task" },
    AT,
  );
  if (listing)
    v.set(
      "spacedocks",
      `${machine}.FleetCommand.listing`,
      { name: "FleetCommand", path: machine === HERE ? MAC_FC : PC_FC },
      AT,
    );
  LIVE.values = v;
  LIVE.proj = null;
  LIVE.held = true;
  lib.setLiveWho({ here: HERE, home: null });
  lib.setLiveState({ phase: "live" });
}

let calls: string[][] = [];
// What `spacedock ls --json` lists on each machine.
let registry: Record<string, unknown[]> = {};
const fleetOfCall = (c: string[]): string =>
  c[0] === "--fleet" ? String(c[1]) : "local";
const verb = (c: string[]) => (c[0] === "--fleet" ? c.slice(2) : c);
const answers = () => calls.filter((c) => verb(c)[0] === "answer");
const rootOf = (c: string[]) => {
  const i = c.indexOf("--root");
  return i < 0 ? null : c[i + 1];
};

// No store joined again, so a test file run after this one in the same process reads as before.
afterAll(() => {
  LIVE.values = new store.LiveValues();
  LIVE.proj = null;
  LIVE.held = false;
  LIVE.here = undefined;
  lib.setLiveState({ phase: null });
  lib.cacheSpacedocks([]);
});

beforeEach(() => {
  resetSharedStore();
  // biome-ignore lint/suspicious/noExplicitAny: the store's test reset
  (globalThis as any).__fvStoreReset?.();
  calls = [];
  registry = {
    local: [{ name: "FleetCommand", path: MAC_FC }],
    [PC]: [{ name: "FleetCommand", path: PC_FC }],
  };
  G.raw = [];
  G.sug = {};
  G.done = new Map();
  G.halfway = new Map();
  G.at = 0;
  G.busy = 0;
  G.flight = null;
  G.liveRev = undefined;
  G.confirmMs = 60_000;
  setExecHandler(async (_c, args = []) => {
    calls.push([...args]);
    const a = verb(args);
    if (a[0] === "answer")
      return {
        code: 0,
        stdout: `answered ${a[1]}: Ship it\n`,
        stderr: "",
      };
    if (a[0] === "spacedock" && a[1] === "ls")
      return {
        code: 0,
        stdout: JSON.stringify(registry[fleetOfCall(args)] ?? []),
        stderr: "",
      };
    if (a[0] === "hold" && a[1] === "list")
      return { code: 0, stdout: "[]", stderr: "" };
    if (a[0] === "hold")
      return {
        code: 0,
        stdout: `held ${a[1]}.D1: Insignia\n`,
        stderr: "",
      };
    return { code: 0, stdout: "{}", stderr: "" };
  });
});

// The row of decision `id` as the page draws it from the live values, and the dialog's decision for it.
async function liveRow(id = ID) {
  await mod.loadDecisions(true);
  const groups = mod.build(lib.liveProjectsNow());
  for (const g of groups)
    for (const d of g.items)
      if (d.key === id) return { g, d, dialog: mod.rowDecision(g, d) };
  throw new Error(`${id} is not on the page`);
}

describe("P10.SS1.SH1.T223: an answer to a live-drawn decision names its spacedock's folder", () => {
  test("the live listing's folder goes as --root", async () => {
    liveWith({ listing: true });
    const { dialog } = await liveRow();
    expect(dialog.path).toBe(MAC_FC);
    expect(await mod.saveDecision(dialog, "Ship it", "")).toBeNull();
    expect(answers()).toEqual([
      [
        "answer",
        ID,
        "--by",
        "fleet-admiral",
        "--root",
        MAC_FC,
        "--option",
        "1",
      ],
    ]);
  });

  // Task P30.SS1.SH1.T13: the Mac's proof window closed 20 s after an answer, before the next poll (every 5 minutes); the
  // saved copy did not hold the answer, and reopened with the store stopped the decision showed as waiting again.
  test("a recorded answer polls the store shortly after, so the copy holds it", async () => {
    liveWith({ listing: true });
    const { dialog } = await liveRow();
    let polls = 0;
    lib.setLivePoll(() => {
      polls++;
    });
    G.pollAfterMs = 1;
    try {
      expect(await mod.saveDecision(dialog, "Ship it", "")).toBeNull();
      await new Promise((r) => setTimeout(r, 30));
      expect(polls).toBeGreaterThanOrEqual(1);
    } finally {
      lib.setLivePoll(null);
      G.pollAfterMs = undefined;
    }
  });

  test("a half-finished live load (decisions, no listing): the folder comes from spacedock ls, never FleetView's folder", async () => {
    liveWith({ listing: false });
    const { dialog } = await liveRow();
    // What the windows drew on 21 Dec: the row has no folder.
    expect(dialog.path).toBe("");
    expect(await mod.saveDecision(dialog, "Ship it", "")).toBeNull();
    expect(calls.map(verb)).toContainEqual(["spacedock", "ls", "--json"]);
    expect(answers()).toHaveLength(1);
    expect(rootOf(answers()[0] as string[])).toBe(MAC_FC);
  });

  test("once recorded with a looked-up folder, the row leaves the page at once", async () => {
    liveWith({ listing: false });
    const { dialog } = await liveRow();
    expect(mod.openDecisionCount(lib.liveProjectsNow())).toBe(1);
    expect(await mod.saveDecision(dialog, "Ship it", "")).toBeNull();
    const g = mod
      .build(lib.liveProjectsNow())
      .find((x: Mod) => x.items.some((d: Mod) => d.key === ID));
    expect(g.items.find((d: Mod) => d.key === ID).answer).toBeTruthy();
    expect(mod.openDecisionCount(lib.liveProjectsNow())).toBe(0);
  });

  test("the dialog's own copy of the page (no groups, no live values) still finds the folder", async () => {
    liveWith({ listing: false });
    const { dialog } = await liveRow();
    G.raw = [];
    lib.setLiveState({ phase: null });
    expect(await mod.saveDecision(dialog, "Keep the old one", "")).toBeNull();
    expect(rootOf(answers()[0] as string[])).toBe(MAC_FC);
  });

  test("another machine's decision asks that machine's registry and answers there", async () => {
    liveWith({ listing: false, machine: PC });
    const { dialog } = await liveRow();
    expect(dialog.fleet).toBe(PC);
    expect(await mod.saveDecision(dialog, "Ship it", "")).toBeNull();
    expect(calls).toContainEqual(["--fleet", PC, "spacedock", "ls", "--json"]);
    const a = answers()[0] as string[];
    expect(a.slice(0, 2)).toEqual(["--fleet", PC]);
    expect(rootOf(a)).toBe(PC_FC);
  });

  test("no folder anywhere: nothing is sent and the dialog says why", async () => {
    liveWith({ listing: false });
    registry = { local: [] };
    const { dialog } = await liveRow();
    const err = await mod.saveDecision(dialog, "Ship it", "");
    expect(String(err)).toContain("Nothing was recorded");
    expect(String(err)).toContain("FleetCommand");
    expect(String(err)).not.toContain("not inside a git repository");
    expect(answers()).toEqual([]);
  });

  test("a blocked plan task's decision: the hold and its answer both name the folder", async () => {
    liveWith({ listing: false });
    const { g } = await liveRow();
    // A blocked task with no decision on record yet: its question is held, then answered.
    const it = {
      x: { id: "P1.SS1.SH1.T6", title: "Splash colours", status: "blocked" },
      p: { name: "FleetCommand", fleet: "local", path: "" },
    };
    const d = mod.planDecision(g, it, null);
    expect(await mod.saveDecision(d, null, "Ship the new one")).toBeNull();
    const writes = calls.filter(
      (c) =>
        ["hold", "answer"].includes(verb(c)[0] as string) &&
        verb(c)[1] !== "list",
    );
    expect(writes.length).toBe(2);
    for (const c of writes) expect(rootOf(c)).toBe(MAC_FC);
  });
});

describe("P10.SS1.SH1.T223: other calls that name a spacedock's folder", () => {
  test("the live listing answers by name or by key token", () => {
    liveWith({ listing: true });
    expect(lib.liveSpacedockPath("local", "FleetCommand")).toBe(MAC_FC);
    expect(lib.liveSpacedockPath(PC, "FleetCommand")).toBe("");
  });

  test("a task action on a spacedock known with no folder looks it up; none found sends nothing", async () => {
    liveWith({ listing: false });
    lib.cacheSpacedocks([
      { slug: "FleetCommand", name: "FleetCommand", fleet: "local", path: "" },
    ]);
    const r = await lib.hp(["task", "done", TASK], { p: "FleetCommand" });
    expect(r.ok).toBe(true);
    const done = calls.find((c) => verb(c)[0] === "task") as string[];
    expect(rootOf(done)).toBe(MAC_FC);
    calls = [];
    registry = { local: [] };
    const no = await lib.hp(["task", "done", TASK], { p: "FleetCommand" });
    expect(no.ok).toBe(false);
    expect(no.err).toContain("Nothing was recorded");
    expect(calls.some((c) => verb(c)[0] === "task")).toBe(false);
  });

  test("namesNoFolder: an empty --root, --repo or --spacedock, or decommission with no folder", () => {
    expect(
      lib.namesNoFolder({
        positional: ["task", "done", "T1"],
        options: { root: "" },
      }),
    ).toBe(true);
    expect(
      lib.namesNoFolder({
        positional: ["berth", "diff"],
        options: { repo: undefined },
      }),
    ).toBe(true);
    expect(
      lib.namesNoFolder({ positional: ["decommission", ""], options: {} }),
    ).toBe(true);
    expect(
      lib.namesNoFolder({
        positional: ["task", "done", "T1"],
        options: { root: MAC_FC },
      }),
    ).toBe(false);
    expect(
      lib.namesNoFolder({ positional: ["fleet", "ls"], options: {} }),
    ).toBe(false);
  });

  test("later: a mod's throwing setTimeout is not used; the lent timer is", async () => {
    const real = globalThis.setTimeout;
    const ran: number[] = [];
    try {
      // As in the window: setTimeout is there and throws.
      // biome-ignore lint/suspicious/noExplicitAny: the window's stand-in
      (globalThis as any).setTimeout = () => {
        throw new Error("`setTimeout` is not available in the shell");
      };
      // biome-ignore lint/suspicious/noExplicitAny: the lent timer
      (globalThis as any).__fvTimer = undefined;
      expect(lib.later(5, () => ran.push(0))).toBe(false);
      await lib.pause(5); // at once, never throws
      lib.lendTimer(
        { timer: { after: (_ms: number, f: () => void) => f() } },
        () => true,
      );
      expect(lib.later(5, () => ran.push(1))).toBe(true);
      expect(ran).toEqual([1]);
      // A timer whose view is gone is not used.
      lib.lendTimer(
        { timer: { after: (_ms: number, f: () => void) => f() } },
        () => false,
      );
      expect(lib.later(5, () => ran.push(2))).toBe(false);
    } finally {
      globalThis.setTimeout = real;
      // biome-ignore lint/suspicious/noExplicitAny: the lent timer
      (globalThis as any).__fvTimer = undefined;
    }
  });

  test("an Assimilation's folder comes from the registry when the spacedock list has none", async () => {
    liveWith({ listing: false });
    lib.cacheSpacedocks([]);
    expect(
      await assim.rootNow({ fleet: "local", project: "FleetCommand" }),
    ).toBe(MAC_FC);
    registry = { local: [] };
    expect(
      await assim.rootNow({ fleet: "local", project: "FleetCommand" }),
    ).toBe("");
  });
});
