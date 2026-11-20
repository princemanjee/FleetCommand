// Plan task 137: token usage, the disk figure and fleet-wide agents in FleetView (bugs V12, V13, V14).
// Real fleetctl commands run in throwaway fleet homes; nothing touches a real fleet.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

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
    expect(lib.agentUsageFrom(by, agents, "b")?.input).toBe(50);
    // Two Claude agents share one provider total: it belongs to neither.
    expect(lib.agentUsageFrom(by, agents, "a")).toBeNull();
    expect(lib.agentUsageFrom(by, agents, "missing")).toBeNull();
    expect(lib.usageByEngine(null)).toEqual({});
  });

  it("V13: the disk figure is the home folder's, not the folder fleetctl runs in", async () => {
    expect(lib.statsPath()).toBe(homedir());
    calls.length = 0;
    const r = await lib.loadLocalStats();
    const call = calls.find((c) => c[0] === "stats");
    expect(call?.[call.indexOf("--path") + 1]).toBe(homedir());
    expect(r.ok).toBe(true);
    expect(r.json.disk.path).toBe(homedir());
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
