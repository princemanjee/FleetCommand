// Plan task 137: token usage, the disk figure and fleet-wide agents in FleetView (bugs V12, V13, V14).
// Real fleetctl commands run in throwaway fleet homes; nothing touches a real fleet.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

// Each test starts the real CLI, some several times: Bun's 5 s default is too short on a loaded PC when
// the file runs alone (task P10.SS1.SH1.T161). Same limit as `bun run test`.
setDefaultTimeout(120_000);

const p = { platform: process.platform as Platform };
const repoRootDir = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, repoRootDir, "src", "cli.ts");
const modDir = joinPath(p, repoRootDir, "mods", "fleet-view");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("FleetView fleet-wide data (plan task 137)", () => {
  let base: string;
  let fleetHome: string;
  let lib: Mod;
  let form: Mod;
  let calls: string[][];

  const real = (args: string[]): ExecResult => {
    const res = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: fleetHome },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      code: res.status ?? 1,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
    };
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleetctl-t137-")));
    fleetHome = joinPath(p, base, "fleet");
    mkdirSync(fleetHome, { recursive: true });
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    form = await import(pathToFileURL(joinPath(p, modDir, "form.js")).href);
    calls = [];
    resetSharedStore();
    setExecHandler(async (_command, args = []) => {
      calls.push([...args]);
      return real(args);
    });
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("V12: usage is read per spacedock folder as provider totals, with flags fleetctl accepts", async () => {
    // The old call: `usage --p <slug>` is rejected by fleetctl.
    expect(real(["usage", "--p", "local:repo"]).code).not.toBe(0);
    calls.length = 0;
    const got = await lib.loadUsageByEngine({
      fleet: "local",
      path: joinPath(p, base, "some-repo"),
    });
    const call = calls.find((c) => c[0] === "usage");
    expect(call).toBeDefined();
    expect(call).toContain("--json");
    expect(call).not.toContain("--p");
    expect(call?.[call.indexOf("--repo") + 1]).toBe(
      joinPath(p, base, "some-repo"),
    );
    expect(got).not.toBeNull();
  });

  it("V12: per-day provider totals become the shape the screens read", () => {
    const report = {
      days: [
        {
          day: "2026-11-18",
          agents: {
            claude: { input: 10, output: 5, cacheRead: 100, cacheWrite: 7 },
          },
        },
        {
          day: "2026-11-19",
          agents: {
            claude: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
            codex: { input: 50, output: 6, cacheRead: 0, cacheWrite: 0 },
          },
        },
      ],
    };
    const by = lib.usageByEngine(report);
    expect(by.claude).toMatchObject({
      engine: "claude",
      input: 11,
      output: 7,
      cache_read: 103,
      cache_write: 11,
      last: "2026-11-19",
    });
    expect(by.codex.input).toBe(50);
    const agents = [
      { name: "a", app: "claude", class: "claude-code" },
      { name: "b", app: "codex", class: "codex" },
      { name: "c", app: "claude", class: "claude-code" },
    ];
    // The provider's totals are not an agent's: with no terminal of its own an agent has no figures.
    expect(lib.agentUsageFrom(by, agents, "b")).toBeNull();
    expect(lib.agentUsageFrom(by, agents, "a")).toBeNull();
    expect(lib.agentUsageFrom(by, agents, "missing")).toBeNull();
    // Its own figures are the sessions that ran in the folder of its terminal, and in nothing else.
    const withFolders = Object.defineProperties(
      { ...by },
      {
        terminals: {
          value: [
            { name: "a", cwd: "/work/repo/.fleet/spacedock/T1" },
            { name: "c", cwd: "C:\\work\\repo\\.fleet\\spacedock\\T2" },
          ],
        },
        folders: {
          value: [
            {
              agent: "claude",
              cwd: "/work/repo/.fleet/spacedock/T1",
              input: 5,
              output: 6,
              cacheRead: 7,
              cacheWrite: 8,
              sessions: 2,
            },
            {
              agent: "claude",
              cwd: "/work/repo/.fleet/spacedock/T1/sub",
              input: 1,
              output: 1,
              cacheRead: 1,
              cacheWrite: 1,
              sessions: 1,
            },
            {
              agent: "claude",
              cwd: "c:/work/repo/.fleet/spacedock/t2",
              input: 100,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              sessions: 4,
            },
            {
              agent: "claude",
              cwd: "/work/repo",
              input: 9999,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              sessions: 9,
            },
          ],
        },
      },
    );
    expect(lib.agentUsageFrom(withFolders, agents, "a")).toMatchObject({
      input: 6,
      output: 7,
      cache_read: 8,
      cache_write: 9,
      sessions: 3,
    });
    expect(lib.agentUsageFrom(withFolders, agents, "c")).toMatchObject({
      input: 100,
      sessions: 4,
    });
    expect(lib.agentUsageFrom(withFolders, agents, "b")).toBeNull();
    expect(lib.usageByEngine(null)).toEqual({});
  });

  // Task P30.SS1.SH1.T27: the fleet home's disk, as the watcher measures it, so every machine shows the same figure.
  it("V13: the disk figure is the fleet home's, not the folder fleetctl runs in", async () => {
    await lib.primeFleetHome();
    const disk = lib.fleetHome();
    expect(lib.statsPath()).toBe(disk);
    calls.length = 0;
    const r = await lib.loadLocalStats();
    const call = calls.find((c) => c[0] === "stats");
    expect(call?.[call.indexOf("--path") + 1]).toBe(disk);
    expect(r.ok).toBe(true);
    expect(r.json.disk.path).toBe(disk);
  });

  it("V14: an agent shared by two spacedocks of a fleet is counted once", () => {
    const alice = { name: "alice", app: "claude" };
    const projects = [
      { slug: "local:one", fleet: "local", agents: [alice] },
      { slug: "local:two", fleet: "local", agents: [alice] },
      { slug: "box:three", fleet: "box", agents: [alice] },
    ];
    // One per fleet: the same name in another fleet is another agent.
    expect(lib.fleetAgents(projects).map((x: Mod) => x.p.slug)).toEqual([
      "local:one",
      "box:three",
    ]);
    expect(lib.fleetAgents([projects[0], projects[1]])).toHaveLength(1);
  });

  // Task P30.SS1.SH1.T13 (review 1): the Dashboard read "6 working of 59" where fleetctl agent ls had 4 running: the 59
  // was every agent ever named. Running and working are counted once each, by the one rule the status bar uses.
  it("running and working count each running agent once; a finished one is not counted", () => {
    const a = { name: "a" },
      b = { name: "b" },
      c = { name: "c" };
    const projects = [
      { slug: "local:one", fleet: "local", agents: [a, b, c] },
      { slug: "local:two", fleet: "local", agents: [a] },
    ];
    const live = (_p: unknown, n: string) =>
      n === "a" ? { status: "working" } : n === "b" ? { status: "idle" } : null;
    expect(lib.runningAgents(projects, live)).toEqual({
      running: 2,
      working: 1,
    });
  });

  it("V14: adding an existing agent name says agents are fleet-wide", async () => {
    const sd = { name: "one", fleet: "local" };
    const first = await form.createAgentInSpacedock(sd, {
      name: "alice",
      app: "claude",
      risk: "balanced",
    });
    expect(first.ok).toBe(true);
    const again = await form.createAgentInSpacedock(
      { name: "two", fleet: "local" },
      { name: "alice", app: "claude", risk: "balanced" },
    );
    expect(again.ok).toBe(false);
    expect(again.err).toContain("fleet-wide");
    expect(again.err).not.toContain("already joined");
  });
});
