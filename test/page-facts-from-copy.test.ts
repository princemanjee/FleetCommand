// Task P30.SS1.SH1.T13, the supervisor's message 28 ("fix every broken page"): Activity waited for ever on a project named
// by its plain name, the machines said "Measuring…", Limits said 0 running while three ran, and the sidebar said
// "spacedock list failed". Each now comes from the local copy, and a value not read yet is never a 0.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type SectorStats, statsSampler } from "../src/stats.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const STATS = {
  cpu: 12.5,
  memory: 40,
  memUsed: 4,
  memTotal: 10,
  disk: 70,
  diskUsed: 7,
  diskTotal: 10,
  cores: 8,
  uptime: 60,
  at: "2026-12-23T10:00:00.000Z",
};
let lib: Mod;
let limits: Mod;

beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  limits = await load("limitsmodel.js");
});
afterAll(() => {
  lib.setLivePages(null);
  forgetLive(lib, sharedStore);
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

function live() {
  const v = lib.liveValues();
  v.set("fleet", "mac._.machine", {
    reachable: true,
    os: "darwin",
    watcher: { lastPassAt: new Date().toISOString() },
    stats: STATS,
  });
  // Its watcher passed just now: without a sign of the last minute its agents do not count as running (P30.SS1.SH1.T63).
  v.set("fleet", "pc._.machine", {
    reachable: true,
    os: "win32",
    watcher: { lastPassAt: new Date().toISOString() },
  });
  for (const m of ["mac", "pc"])
    v.set("spacedocks", `${m}.Alpha.listing`, {
      name: "Alpha",
      path: `/${m}/Alpha`,
    });
  const agent = (task: string, cls: string, on: boolean) => ({
    task,
    name: `cmd-${task}`,
    rank: "build",
    class: cls,
    ...(on ? { live: { status: "idle", at: "x" }, terminal: `t${task}` } : {}),
  });
  v.set("agents", "pc.Alpha.T1", agent("T1", "claude-code", true));
  v.set("agents", "pc.Alpha.T2", agent("T2", "antigravity", true));
  v.set("agents", "pc.Alpha.T3", agent("T3", "claude-code", false));
  lib.setLiveWho({ here: "pc", home: "pc" });
  lib.setLiveState({ phase: "live" });
  lib.setLivePages({ ready: () => true });
}

describe("from the local copy", () => {
  it("a project opened by its plain name is found, this machine's first, so its page fills", async () => {
    live();
    const got = await lib.loadProject("Alpha");
    expect(got?.slug).toBe("local:Alpha");
    expect(
      lib.canonicalProjectView(
        { kind: "project", slug: "Alpha", tab: "activity" },
        got,
      ),
    ).toEqual({ kind: "project", slug: "local:Alpha", tab: "activity" });
  });

  it("no project list is said to have failed because `screen fleet` has not answered", () => {
    live();
    expect(lib.spacedockListErrors()).toEqual([]);
  });

  it("a machine's figures are the ones its watcher put", () => {
    live();
    const rows = lib.liveMachinesNow();
    const mac = rows.find((m: Mod) => m.name === "mac");
    expect(lib.statsOfMachine(mac)).toMatchObject({
      ok: true,
      cpu: 12.5,
      ram: 40,
      disk: 70,
      memTotal: 10,
    });
    expect(
      lib.statsOfMachine(rows.find((m: Mod) => m.name === "pc")),
    ).toBeNull();
  });

  it("this machine's own figures ask only for them, never the whole fleet", async () => {
    live();
    const ran: string[] = [];
    setExecHandler(async (...a: unknown[]) => {
      ran.push(JSON.stringify(a));
      return { code: 0, stdout: '{"cpu":{"usagePercent":3}}', stderr: "" };
    });
    const r = await lib.loadLocalStats();
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
    expect(r.json?.cpu?.usagePercent).toBe(3);
    expect(ran.join()).toContain("stats");
    expect(ran.join()).not.toContain("screen");
  });

  it("the running agents by class are the running agents, each once", () => {
    live();
    const all = lib.liveProjectsNow();
    expect(lib.runningByClass(all)).toEqual({
      "claude-code": 1,
      antigravity: 1,
    });
    expect(lib.runningAgents(all).running).toBe(2);
  });
});

it("an agent still starting runs, but is not counted as working, as in `agent ls`", () => {
  const all = [
    {
      slug: "local:A",
      name: "A",
      agents: [{ name: "one" }, { name: "two" }],
    },
  ];
  const live = (_p: Mod, name: string) => ({
    status: "working",
    starting: name === "two",
  });
  expect(lib.runningAgents(all, live)).toEqual({ running: 2, working: 1 });
});

it("one draw shares one look at the window's lists; the next turn looks again", async () => {
  const one = lib.turnIndex();
  expect(lib.turnIndex()).toBe(one);
  await null;
  expect(lib.turnIndex()).not.toBe(one);
});

it("a cap's running count that is not read yet is absent, not 0", () => {
  const show = { caps: { "claude-code": 20 } };
  expect(limits.capRows(show, null)[0].running).toBeUndefined();
  expect(limits.capRows(show, { byClass: {} })[0].running).toBe(0);
  const models = { ...show, modelCaps: { "claude-code.opus": 3 } };
  expect(limits.capRows(models, null)[0].models[0].running).toBeUndefined();
});

it("the watcher's figures are sampled beside its pass, at most every so often", async () => {
  let at = 0;
  let asked = 0;
  const one = {
    uptimeSeconds: 5,
    cpu: { cores: 2, usagePercent: 7 },
    memory: { totalBytes: 10, usedBytes: 5, usedPercent: 50 },
    disk: null,
  } as unknown as SectorStats;
  const get = statsSampler("/x", {
    everyMs: 1000,
    now: () => at,
    collect: async () => {
      asked++;
      return one;
    },
  });
  expect(get()).toBeUndefined();
  await Bun.sleep(1);
  expect(get()).toMatchObject({ cpu: 7, memory: 50, cores: 2 });
  expect(get()).not.toHaveProperty("disk");
  expect(asked).toBe(1);
  at = 1000;
  get();
  expect(asked).toBe(2);
});
