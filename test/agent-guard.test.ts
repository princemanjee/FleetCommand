// Task P30.SS1.SH1.T47: on 25 Dec 2026 a catch-up worker ran `fleetctl ship merge` itself and put its branch on
// main. Merging, landing, accepting, setting a Task done and answering a decision refuse when an agent runs them
// from its terminal or its isolated copy, and say to report done; the supervisor, the owner's window and the
// landing queue keep working. A done report from a branch already on main says so and closes the landing.
// The same command on macOS and Windows: bun test test/agent-guard.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentCaller, stopRefusal, withoutAgent } from "../src/agent-guard.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { readRefusedRoutes } from "../src/empty-done.ts";
import { holdTask, runAnswerCommand, runHoldCommand } from "../src/hold.ts";
import {
  enqueueLanding,
  LAND_RUN_LOG,
  landDir,
  readLandQueue,
  runLandQueue,
} from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { ReportError, report } from "../src/report.ts";
import { runShipCommand } from "../src/ship-cli.ts";
import { mergeTask } from "../src/ship-merge.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-guard-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A repository whose accepted Task T1 has one commit in its isolated copy. */
async function sample(): Promise<{ repo: string; berth: string }> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  writeFileSync(
    join(repo, ".fleet", "ops.toml"),
    "schema_version = 1\n\n[land]\nauto = true\npush = false\n",
  );
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  const berth = getBerth(repo, "T1").berth.path;
  commitBerthWork(berth);
  await acceptItem(repo, "T1", "good");
  return { repo, berth };
}

type Caller = {
  cwd: string;
  env: Record<string, string | undefined>;
  callerRole?: () => Promise<string | undefined>;
};
const as = (cwd: string, role?: string): Caller => ({
  cwd,
  env: {},
  callerRole: async () => role,
});

type Run = (
  args: string[],
  io: Caller & { out: (l: string) => void; err: (l: string) => void },
) => Promise<number>;
async function run(cmd: Run, args: string[], caller: Caller) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await cmd(args, {
    ...caller,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const task: Run = (args, io) => runPlanCommand("task", args, io);
const plan: Run = (args, io) => runPlanCommand("plan", args, io);

const planText = (repo: string) =>
  readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8");

describe("a command only the owner or the supervisor runs", () => {
  const commands: [string, Run, (repo: string) => string[]][] = [
    ["ship merge", runShipCommand, (r) => ["merge", "T1", "--repo", r]],
    ["ship land", runShipCommand, (r) => ["land", "S1", "--repo", r]],
    ["task accept", task, (r) => ["accept", "T1", "ok", "--root", r]],
    ["task done", task, (r) => ["done", "T1", "--root", r]],
    ["plan done", plan, (r) => ["done", "T1", "--root", r]],
    ["plan set", plan, (r) => ["set", "T1", "--status", "done", "--root", r]],
    ["land run", runLandCommand, (r) => ["run", "--root", r]],
    ["land retry", runLandCommand, (r) => ["retry", "T1", "--root", r]],
    ["land cancel", runLandCommand, (r) => ["cancel", "T1", "--root", r]],
    [
      "hold answer",
      runHoldCommand,
      (r) => ["answer", "D", "--option", "1", "--words", "yes", "--root", r],
    ],
    [
      "answer",
      runAnswerCommand,
      (r) => ["D", "--option", "1", "--words", "yes", "--root", r],
    ],
  ];

  test("refuses from an agent's terminal and from its isolated copy, and changes nothing", async () => {
    const { repo, berth } = await sample();
    await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "U" });
    const held = await holdTask(repo, {
      origin: "T2",
      prompt: "Which?",
      options: ["a", "b"],
      reasons: "why",
    });
    await enqueueLanding(repo, "T1");
    const main = git(repo, "rev-parse", "main");
    const before = planText(repo);
    const callers: [string, Caller][] = [
      ["an agent's terminal (commander)", as(repo, "commander")],
      ["an agent's terminal (fighter)", as(repo, "fighter")],
      ["an agent's terminal (captain)", as(repo, "captain")],
      ["an agent's terminal (commodore)", as(repo, "commodore")],
      ["an agent's terminal (admiral)", as(repo, "admiral")],
      ["an agent's isolated copy (cmd-T1)", as(berth)],
      [
        "an agent's terminal (commander of T1)",
        { cwd: repo, env: { FLEET_COMMANDER_TASK: "T1" } },
      ],
    ];
    for (const [name, cmd, args] of commands)
      for (const [why, caller] of callers) {
        const r = await run(
          cmd,
          args(repo).map((a) => (a === "D" ? held.id : a)),
          caller,
        );
        expect([name, why, r.code]).toEqual([name, why, 1]);
        expect(r.err).toContain(why);
        expect(r.err).toContain("fleetctl report done");
      }
    expect(git(repo, "rev-parse", "main")).toBe(main);
    expect(planText(repo)).toBe(before);
    expect(readLandQueue(repo).map((e) => e.state)).toEqual(["queued"]);
  });

  test("the supervisor merges, and answers a decision", async () => {
    const { repo } = await sample();
    const mate = as(repo, "first-mate");
    const r = await run(runShipCommand, ["merge", "T1", "--repo", repo], mate);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(existsSync(join(repo, "work.txt"))).toBe(true);
    await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "U" });
    const held = await holdTask(repo, {
      origin: "T2",
      prompt: "Which?",
      options: ["a", "b"],
      reasons: "why",
    });
    const a = await run(
      runAnswerCommand,
      [held.id, "--option", "1", "--root", repo],
      mate,
    );
    expect(a.code).toBe(0);
  });

  test("an agent still closes a work item of its Task", async () => {
    const { repo, berth } = await sample();
    await addItem(repo, { level: "item", id: "I1", parent: "T1", title: "I" });
    const r = await run(
      plan,
      ["done", "I1", "--root", repo],
      as(berth, "commander"),
    );
    expect(r.err).toBe("");
    expect(findItem(requirePlan(repo), "I1").status).toBe("done");
  });

  test("a terminal the core knows decides over a FLEET_COMMANDER_TASK left in the environment", async () => {
    const { repo } = await sample();
    const env = { FLEET_COMMANDER_TASK: "T1" };
    for (const role of [undefined, "first-mate", "watcher", "shell"])
      expect(await agentCaller({ ...as(repo, role), env })).toBeUndefined();
    expect(await agentCaller({ cwd: repo, env })).toBeDefined();
    expect(await agentCaller({ cwd: repo, env: {} })).toBeUndefined();
  });

  test("a Captain, a Commodore and an Admiral stop no other agent; the supervisor does", async () => {
    const target = { address: "t5", labels: { "fleet.role": "commander" } };
    const ask = (role: string) =>
      stopRefusal(target, { HC_TERMINAL_ID: "t1" }, async () => ({
        address: "t1",
        labels: { "fleet.role": role },
      }));
    for (const role of ["captain", "commodore", "admiral"])
      expect(await ask(role)).toContain(
        `this runs in an agent's terminal (${role}, t1)`,
      );
    expect(await ask("first-mate")).toBeNull();
  });

  test("a landing an agent's report starts carries nothing of the agent", () => {
    expect(
      withoutAgent({
        FLEET_COMMANDER_TASK: "T1",
        HC_TERMINAL_ID: "t1",
        A: "b",
      }),
    ).toEqual({ A: "b" });
  });

  test("the real command refuses from the isolated copy and leaves main as it was", async () => {
    const { repo, berth } = await sample();
    const main = git(repo, "rev-parse", "main");
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    for (const args of [
      ["ship", "merge", "T1"],
      ["berth", "merge", "T1"],
    ]) {
      const r = spawnSync(process.execPath, [cli, ...args], {
        cwd: berth,
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("fleetctl report done");
    }
    expect(git(repo, "rev-parse", "main")).toBe(main);
  });
});

describe("report done from a branch that is already on main", () => {
  const opts = (berth: string, started: string[] = []) => ({
    cwd: berth,
    mirrorDir: join(base, `mirror${n++}`),
    fleetHome: join(base, "home"),
    push: false,
    transcripts: null,
    heredocScan: null,
    pane: null,
    land: {
      start: (root: string) => {
        started.push(root);
      },
    },
  });

  test("says so, and the landing that waited on the worker closes", async () => {
    const { repo, berth } = await sample();
    // main moves on, so the landing sends a catch-up worker.
    writeFileSync(join(repo, "b.txt"), "b\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-q", "-m", "main moves on");
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      'schema_version = 1\n\n[land]\nauto = true\npush = false\n\n[merge]\npolicy = "fast-forward"\n',
    );
    const steps = {
      dispatchCatchup: async (root: string, id: string) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task: id } });
        return "a stand-in worker";
      },
      teardown: async () => "closed",
      icon: false,
    };
    await enqueueLanding(repo, "T1", steps);
    await runLandQueue(repo, steps);
    expect(readLandQueue(repo)[0]?.state).toBe("catching-up");
    // The worker catches up, and the branch gets on main before it reports.
    git(berth, "merge", "-q", "--no-edit", "main");
    expect((await mergeTask(repo, "T1")).outcome).toBe("merged");
    const started: string[] = [];
    const r = await report(
      { state: "done", line: "merged main in" },
      opts(berth, started),
    );
    expect(r.onMain).toBe("main");
    expect(r.landing).toBe("queued");
    expect(started).toHaveLength(1);
    const landed = await runLandQueue(repo, steps);
    expect(landed.landed).toEqual(["T1"]);
    expect(readLandQueue(repo)[0]?.state).toBe("landed");
    expect(findItem(requirePlan(repo), "T1").status).toBe("done");
  });

  test("a stuck landing is taken up again too", async () => {
    const { repo, berth } = await sample();
    const boom = async () => {
      throw new Error("stopped");
    };
    await enqueueLanding(repo, "T1");
    await runLandQueue(repo, { merge: boom, icon: false });
    expect(readLandQueue(repo)[0]?.state).toBe("stuck");
    git(repo, "merge", "-q", "--ff-only", "fleet/cmd/T1"); // by hand: the ledger has no merge
    const started: string[] = [];
    const r = await report({ state: "done", line: "x" }, opts(berth, started));
    expect(r.onMain).toBe("main");
    expect(r.landing).toBe("queued");
    expect(started).toHaveLength(1);
  });

  test("the command prints it", async () => {
    const { repo, berth } = await sample();
    git(repo, "merge", "-q", "--ff-only", "fleet/cmd/T1");
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const r = spawnSync(process.execPath, [cli, "report", "done", "built"], {
      cwd: berth,
      encoding: "utf8",
    });
    expect(r.stderr).not.toContain("cannot be reported done");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("the branch is already on main");
  });

  test("uncommitted work is named, and no route is turned off for it", async () => {
    const { repo, berth } = await sample();
    git(repo, "merge", "-q", "--ff-only", "fleet/cmd/T1");
    writeFileSync(join(berth, "late.txt"), "late\n");
    const before = readRefusedRoutes(join(base, "home")).length;
    const e = await report({ state: "done", line: "x" }, opts(berth)).catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(ReportError);
    expect(e.message).toContain("already on main");
    expect(e.message).toContain("1 uncommitted change");
    expect(readRefusedRoutes(join(base, "home"))).toHaveLength(before);
  });

  test("a Task sent out again whose worker built nothing is still refused", async () => {
    const { repo, berth } = await sample();
    await mergeTask(repo, "T1");
    // Reflog times are whole seconds.
    await new Promise((r) => setTimeout(r, 1100));
    await appendEvent(repo, { kind: DISPATCH_EVENT, data: { task: "T1" } });
    const e = await report({ state: "done", line: "x" }, opts(berth)).catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(ReportError);
    expect(e.message).toContain("no file changes");
  });
});

test("the landing an agent starts from its own terminal is not refused", async () => {
  const { repo } = await sample();
  // startLandRun reads its own process's environment, so a child stands in for the agent's fleetctl.
  const script = join(base, "start.ts");
  writeFileSync(
    script,
    `import { startLandRun } from ${JSON.stringify(join(import.meta.dir, "..", "src", "land.ts"))};\nconsole.log(startLandRun(${JSON.stringify(repo)}));\n`,
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_COMMANDER_TASK: "T1",
  };
  delete env.FLEETCTL_NO_AUTOLAND;
  spawnSync(process.execPath, [script], { cwd: repo, env, encoding: "utf8" });
  const log = join(landDir(repo), LAND_RUN_LOG);
  const read = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const until = Date.now() + 60_000;
  while (Date.now() < until && !/nothing to land|refused/.test(read()))
    await new Promise((r) => setTimeout(r, 100));
  expect(read()).toContain("nothing to land");
});
