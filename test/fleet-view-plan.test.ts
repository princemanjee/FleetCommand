// Plan task 131: FleetView task rows, Space Stations and Ships carry the fields the screens read.
// Uses a throwaway repository and fleet home with the real `fleetctl` CLI behind the mocked exec.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem } from "../src/plan-store.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

type Row = Record<string, any>;
interface Loaded {
  tasks: Row[];
  spaceStations: Row[];
  ships: Row[];
  holds: Row[];
  health: Row | null;
  planItems: Row[];
}
interface LibModule {
  clearSpacedockCache: () => void;
  loadProject: (slug: string) => Promise<Loaded | null>;
}

const p = { platform: process.platform as Platform };
const repoRootDir = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, repoRootDir, "src", "cli.ts");
const libPath = joinPath(p, repoRootDir, "mods", "fleet-view", "lib.js");

describe("fleet-view plan fields (plan task 131)", () => {
  let base: string;
  let home: string;
  let repo: string;
  let lib: LibModule;

  const run = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      // The owner's window runs it, never an agent's isolated copy (task P30.SS1.SH1.T47).
      cwd: tmpdir(),
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };
  const must = (args: string[]) => {
    const r = run([...args, "--root", repo]);
    if (r.code !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
  };
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t131-")));
    home = joinPath(p, base, "home");
    repo = joinPath(p, base, "app");
    mkdirSync(repo, { recursive: true });
    git("init", "-q");
    writeFileSync(joinPath(p, repo, "a.txt"), "a\n");
    git("add", "a.txt");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "-m",
      "init",
    );
    commission(repo, { fleetHome: home });
    must(["plan", "init"]);
    must(["plan", "add", "--level", "epic", "--title", "Planet"]);
    must([
      "plan",
      "add",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "Station",
    ]);
    must([
      "plan",
      "add",
      "--level",
      "sprint",
      "--parent",
      "P1.SS1",
      "--title",
      "Ship",
    ]);
    must([
      "task",
      "add",
      "--parent",
      "P1.SS1.SH1",
      "--title",
      "One",
      "--desc",
      "first",
    ]);
    must([
      "task",
      "add",
      "--parent",
      "P1.SS1.SH1",
      "--title",
      "Two",
      "--after",
      "P1.SS1.SH1.T1",
    ]);
    must(["task", "add", "--parent", "P1.SS1.SH1", "--title", "Three"]);
    must(["task", "start", "P1.SS1.SH1.T1"]);
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, "P1.SS1.SH1.T3", "accepted for the test");
    must(["task", "done", "P1.SS1.SH1.T3"]);
    for (const a of [
      ["ship", "launch", "P1.SS1.SH1"],
      ["berth", "get", "P1.SS1.SH1.T1"],
    ]) {
      const r = run([...a, "--repo", repo]);
      if (r.code !== 0) throw new Error(`${a.join(" ")}: ${r.stderr}`);
    }
    const h = run([
      "hold",
      "P1.SS1.SH1.T2",
      "--prompt",
      "Which way?",
      "--option",
      "a",
      "--option",
      "b",
      "--reasons",
      "a is simpler",
      "--root",
      repo,
    ]);
    if (h.code !== 0) throw new Error(h.stderr);

    lib = (await import(pathToFileURL(libPath).href)) as LibModule;
    lib.clearSpacedockCache();
    resetSharedStore();
    setExecHandler(async (_command, args = []) => {
      if (args[0] === "fleet" && args[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify({
            fleets: [
              { name: "local", local: true, reachable: true, compatible: true },
            ],
          }),
          stderr: "",
        };
      }
      return run(args);
    });
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const slug = () => "local:app";

  it("V8: task rows carry epic, agent, worktree, progress and the blocked reason", async () => {
    const sd = (await lib.loadProject(slug())) as Loaded;
    expect(sd).not.toBeNull();
    const byId = new Map(sd.tasks.map((t) => [t.id, t]));
    const one = byId.get("P1.SS1.SH1.T1") as Row;
    expect(one.epic).toBe("P1");
    expect(one.worktree?.branch).toBe("fleet/cmd/P1.SS1.SH1.T1");
    expect(typeof one.worktree?.path).toBe("string");
    expect(one.agent).toBeTruthy();
    const two = byId.get("P1.SS1.SH1.T2") as Row;
    expect(two.blocked_reason).toContain("Which way?");
    expect(two.worktree).toBeUndefined();
    const three = byId.get("P1.SS1.SH1.T3") as Row;
    expect(three.status).toBe("done");
    expect(three.progress).toBe(100);
    expect(one.progress).toBe(0);
    // A Planet's child tasks are found through `epic`.
    const kids = sd.tasks.filter((t) => t.epic === "P1" && t.level === "task");
    expect(kids.length).toBe(4);
  });

  it("V9: Space Stations and Ships are loaded with readiness, hold and landing state", async () => {
    const sd = (await lib.loadProject(slug())) as Loaded;
    expect(sd.spaceStations.map((s) => s.id)).toEqual(["P1.SS1"]);
    expect(sd.spaceStations[0]?.epic).toBe("P1");
    expect(sd.spaceStations[0]?.ready).toBe(false);
    expect(sd.spaceStations[0]?.blocked).toBe(true);
    const ship = sd.ships[0] as Row;
    expect(ship.id).toBe("P1.SS1.SH1");
    expect(ship.branch).toBe("fleet/ship/sprint-P1.SS1.SH1");
    expect(ship.launched).toBe(true);
    expect(ship.landing).toBe("in-flight");
    expect(ship.gate).toBeDefined();
    expect(ship.holds.map((h: Row) => h.id)).toEqual(["P1.SS1.SH1.T2.D1"]);
    expect(sd.holds.length).toBe(1);
    expect(sd.health?.items?.length).toBe(3);
  });

  it("V8r: task rows carry created, started, completed, the block reason, machine, links and evidence", async () => {
    const lib2 = lib as unknown as {
      hp: (
        pos: string[],
        opts: Record<string, unknown>,
      ) => Promise<{ ok: boolean; err: string }>;
    };
    must(["task", "add", "--parent", "P1.SS1.SH1", "--title", "Stuck"]);
    const id = "P1.SS1.SH1.T4";
    const blocked = await lib2.hp(["task", "block", id], {
      p: slug(),
      as: "ty",
      reason: "waiting for the licence",
    });
    expect(blocked.err).toBe("");
    expect(blocked.ok).toBe(true);
    const sd = (await lib.loadProject(slug())) as Loaded;
    const byId = new Map(sd.tasks.map((t) => [t.id, t]));
    const stuck = byId.get(id) as Row;
    expect(stuck.blocked_reason).toBe("waiting for the licence");
    expect(Number.isNaN(Date.parse(stuck.created))).toBe(false);
    expect(stuck.started).toBeUndefined();
    const one = byId.get("P1.SS1.SH1.T1") as Row;
    expect(Number.isNaN(Date.parse(one.started))).toBe(false);
    expect(one.completed).toBeUndefined();
    const three = byId.get("P1.SS1.SH1.T3") as Row;
    expect(Number.isNaN(Date.parse(three.completed))).toBe(false);
    // A pull request is a link, its verification the evidence, a live reservation the lease, a Sector the machine.
    const later = new Date(Date.now() + 3600_000).toISOString();
    const built = (
      lib as unknown as {
        buildPlanView: (items: Row[], extra: Row) => { tasks: Row[] };
      }
    ).buildPlanView(
      [
        {
          id: "T1",
          level: "task",
          title: "t",
          status: "review",
          pr: "https://example.invalid/pr/1",
          verification: { windows: "pass", macos: "not-run" },
        },
      ],
      {
        machine: "sector-a",
        reservations: [{ task: "T1", owner: "alice", expires: later }],
      },
    ).tasks[0] as Row;
    expect(built.links[0].url).toBe("https://example.invalid/pr/1");
    expect(built.evidence).toBe("windows: pass, macos: not-run");
    expect(built.lease).toEqual({ by: "alice", until: later });
    expect(built.machine).toBe("sector-a");
  });
});
