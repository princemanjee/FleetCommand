// Plan task 128: the screens pass only options and verbs fleetctl accepts (V1, V2, V11).
// Runs the real fleetctl CLI against a throwaway commissioned repository and fleet home.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

interface EngineResult {
  ok: boolean;
  out: string;
  json: unknown;
  err: string;
}
interface Call {
  positional: string[];
  options: Record<string, unknown>;
}
interface Lib {
  hp: (
    positional: unknown[],
    options?: Record<string, unknown>,
  ) => Promise<EngineResult>;
  toFleetctlCalls: (
    positional: unknown[],
    options: Record<string, unknown>,
    resolve: (p: string) => unknown,
  ) => Call[];
  listProjects: () => Promise<Array<{ slug: string; name: string }>>;
  clearSpacedockCache: () => void;
  agentPrompt: (
    project: Record<string, unknown>,
    agent: Record<string, unknown>,
    goal?: string,
  ) => string;
}

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");

describe("fleet-view passes only options fleetctl accepts (plan task 128)", () => {
  let base: string;
  let home: string;
  let repo: string;
  let user: string;
  let lib: Lib;
  let slug: string;
  const calls: string[][] = [];

  const fleetctl = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      // An empty user home: `usage` reads every agent session log under the home folder, and
      // the machine's real logs take longer than a test may run.
      env: { ...process.env, FLEET_HOME: home, HOME: user, USERPROFILE: user },
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repo,
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };
  const must = (args: string[]): string => {
    const r = fleetctl(args);
    if (r.code !== 0)
      throw new Error(`fleetctl ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t128-")));
    home = joinPath(p, base, "fleet");
    repo = joinPath(p, base, "app");
    user = joinPath(p, base, "user");
    mkdirSync(repo, { recursive: true });
    mkdirSync(user, { recursive: true });
    const git = (...a: string[]) => {
      const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    git("init", "-q");
    writeFileSync(joinPath(p, repo, "README.md"), "x\n");
    git("add", "README.md");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "-m",
      "i",
    );
    commission(repo, { fleetHome: home });
    must(["plan", "init", "--root", repo]);
    must(["plan", "add", "--level", "epic", "--title", "e", "--root", repo]);
    must([
      "plan",
      "add",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "f",
      "--root",
      repo,
    ]);
    must([
      "plan",
      "add",
      "--level",
      "sprint",
      "--parent",
      "P1.SS1",
      "--title",
      "s",
      "--root",
      repo,
    ]);
    must([
      "task",
      "add",
      "--title",
      "t",
      "--parent",
      "P1.SS1.SH1",
      "--root",
      repo,
    ]);
    must(["agent", "join", "alice"]);

    lib = (await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    )) as Lib;
    resetSharedStore();
    lib.clearSpacedockCache();
    setExecHandler(async (_cmd, args = []) => {
      calls.push([...args]);
      if (args[0] === "fleet" && args[1] === "ls")
        return { code: 1, stdout: "", stderr: "no core" }; // never touch a live core
      return fleetctl(args);
    });
    const list = await lib.listProjects();
    slug = list.find((s) => s.name === "app")?.slug ?? "";
    expect(slug).not.toBe("");
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  // The plan's status word: the printed list says some in plain words ("ready for you").
  const status = (): string =>
    (
      JSON.parse(must(["task", "list", "--root", repo, "--json"])) as {
        status: string;
      }[]
    )[0]?.status ?? "";
  const TASK = "P1.SS1.SH1.T1";

  it("V1/V2: moves a task to every status column with task set --status", async () => {
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, TASK, "accepted for the test");
    for (const s of [
      "backlog",
      "todo",
      "doing",
      "review",
      "blocked",
      "done",
      "todo",
    ]) {
      const r = await lib.hp(["task", "set", TASK], {
        p: slug,
        as: "ty",
        status: s,
      });
      expect(r.err).toBe("");
      expect(r.ok).toBe(true);
      expect(status()).toBe(s);
    }
  });

  it("V1: changes a task's priority", async () => {
    const r = await lib.hp(["task", "set", TASK], {
      p: slug,
      as: "ty",
      priority: "high",
    });
    expect(r.err).toBe("");
    expect(r.ok).toBe(true);
  });

  it("V1: start, block and done (reason and note are not fleetctl options)", async () => {
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, TASK, "accepted for the test");
    for (const [verb, extra] of [
      ["start", {}],
      ["block", { reason: "x" }],
      ["done", { note: "archived" }],
    ] as const) {
      const r = await lib.hp(["task", verb, TASK], {
        p: slug,
        as: "ty",
        ...extra,
      });
      expect(r.err).toBe("");
      expect(r.ok).toBe(true);
    }
  });

  it("V1: changes and removes an agent without --p", async () => {
    const set = await lib.hp(["agent", "set", "alice"], {
      p: slug,
      risk: "high",
    });
    expect(set.err).toBe("");
    expect(set.ok).toBe(true);
    const lead = await lib.hp(["agent", "set", "alice"], {
      p: slug,
      lead: "on",
    });
    expect(lead.ok).toBe(true);
    const rm = await lib.hp(["agent", "rm", "alice"], { p: slug });
    expect(rm.err).toBe("");
    expect(rm.ok).toBe(true);
    must(["agent", "join", "alice"]);
  });

  it("V1: sends a chat message with say <to> <text> --from", async () => {
    const r = await lib.hp(["say", "hello"], {
      p: slug,
      as: "ty",
      to: "alice",
      task: TASK,
    });
    expect(r.err).toBe("");
    expect(r.ok).toBe(true);
    expect(must(["mailbox", "inbox", "alice", "--root", repo])).toContain(
      "hello",
    );
  });

  it("V1: loads usage and pauses the spacedock", async () => {
    const u = await lib.hp(["usage"], { p: slug });
    expect(u.err).toBe("");
    expect(u.ok).toBe(true);
    const s = await lib.hp(["project", "set"], { p: slug, status: "paused" });
    expect(s.err).toBe("");
    expect(s.ok).toBe(true);
    const r = await lib.hp(["project", "set"], { p: slug, status: "active" });
    expect(r.ok).toBe(true);
  });

  it("V1: no fleetctl call carries --p, --as, --note, --to or --confirm, nor --reason except on task block", () => {
    const sd = {
      name: "app",
      path: "/r",
      fleet: "local",
      agents: [{ name: "a1" }, { name: "a2" }],
    };
    const resolve = () => sd;
    const out = [
      lib.toFleetctlCalls(["secret", "share", "nm"], { p: "x" }, resolve),
      lib.toFleetctlCalls(
        ["say", "hi"],
        { p: "x", as: "ty", to: "bob", task: "T" },
        resolve,
      ),
      lib.toFleetctlCalls(
        ["task", "block", "T1"],
        { p: "x", as: "ty", reason: "r" },
        resolve,
      ),
    ];
    expect(out[0]?.map((c) => c.options)).toEqual([
      { with: "a1", spacedock: "app" },
      { with: "a2", spacedock: "app" },
    ]);
    expect(out[1]).toEqual([
      { positional: ["say", "bob", "hi"], options: { from: "ty", root: "/r" } },
    ]);
    // `task block` keeps its reason: fleetctl stores it.
    expect(out[2]).toEqual([
      {
        positional: ["task", "block", "T1"],
        options: { reason: "r", root: "/r" },
      },
    ]);
    const remote = lib.toFleetctlCalls(
      ["task", "done", "T1"],
      { p: "x" },
      () => ({ ...sd, fleet: "win" }),
    );
    expect(remote[0]?.positional).toEqual([
      "--fleet",
      "win",
      "task",
      "done",
      "T1",
    ]);
  });

  it("V2: the screens' status menus use task set --status, not a verb per column", () => {
    for (const f of ["actions.js", "taskpanel.js"]) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(src).not.toContain("VERB[");
      expect(src).not.toMatch(/"backlog": ?"backlog"|backlog: "backlog"/);
    }
  });

  it("V11: a started agent is told real fleetctl commands, all of which run", () => {
    const prompt = lib.agentPrompt(
      { name: "app", agents: [], tasks: [] },
      { name: "alice", role: "dev" },
    );
    expect(prompt).not.toMatch(/\bhp\b/);
    expect(prompt).not.toContain("--as");
    expect(fleetctl(["task", "list"]).code).toBe(0);
    expect(fleetctl(["mailbox", "inbox", "alice"]).code).toBe(0);
    expect(fleetctl(["agent", "list"]).code).toBe(0);
    for (const cmd of [
      "fleetctl task list",
      "fleetctl mailbox inbox alice",
      "fleetctl agent list",
      "fleetctl report <state> <line>",
    ])
      expect(prompt).toContain(cmd);
    for (const f of ["chat.js", "toolbar.js", "mapview.js", "actions.js"]) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(src).not.toMatch(/Check: hp |\(hp wait\)|\(hp task list/);
    }
  });
});
