// Task P28.SS2.SH1.T3: an agent changes only its own Task in the plan. On 25 Dec 2026 a review found that a Commander
// could set another Task to doing or blocked, rename it and remove it. Each rank of the chain of command changes what
// it holds and what is under it, with and without --root; the First Mate and the owner change everything.
// The same command on macOS and Windows: bun test test/plan-rights.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { join } from "node:path";
import { LABEL_PLANET } from "../src/admiral.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { LABEL_TARGET } from "../src/fighter.ts";
import { HcRpcError } from "../src/herdr/client.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  heldBy,
  labelsFromCore,
  planHolder,
  type RightsIo,
} from "../src/plan-rights.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-rights-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** P1 > F1 > S1 > T1 (with I1), T2 (with I2); F1 > S2 > T3; P1 > F2 > S3 > T4; P2 > F3 > S4 > T5; T1 has a copy. */
async function sample(): Promise<{ repo: string; name: string; copy: string }> {
  const name = `repo${n++}`;
  const repo = join(base, name);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  const rows: [string, string | undefined, string][] = [
    ["epic", undefined, "P1"],
    ["feature", "P1", "F1"],
    ["sprint", "F1", "S1"],
    ["task", "S1", "T1"],
    ["item", "T1", "I1"],
    ["task", "S1", "T2"],
    ["item", "T2", "I2"],
    ["sprint", "F1", "S2"],
    ["task", "S2", "T3"],
    ["feature", "P1", "F2"],
    ["sprint", "F2", "S3"],
    ["task", "S3", "T4"],
    ["epic", undefined, "P2"],
    ["feature", "P2", "F3"],
    ["sprint", "F3", "S4"],
    ["task", "S4", "T5"],
  ];
  for (const [level, parent, id] of rows)
    await addItem(repo, {
      level: level as "task",
      id,
      ...(parent === undefined ? {} : { parent }),
      title: `title of ${id}`,
    });
  return { repo, name, copy: getBerth(repo, "T1").berth.path };
}

const terminal =
  (labels: Record<string, string> | undefined): RightsIo["callerLabels"] =>
  async () =>
    labels;
const noCore: RightsIo["callerLabels"] = async () => {
  throw new Error("no core");
};

async function run(group: "plan" | "task", args: string[], io: RightsIo) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, args, {
    env: {},
    callerLabels: terminal(undefined),
    ...io,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const planText = (repo: string) =>
  readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8");

const RANKS: [string, string, string, string[]][] = [
  ["fighter", "fleet.target", "I1", ["I1"]],
  ["commander", "fleet.task", "T1", ["T1", "I1"]],
  ["captain", "fleet.ship", "S1", ["S1", "T1", "I1", "T2", "I2"]],
  [
    "commodore",
    "fleet.station",
    "F1",
    ["F1", "S1", "T1", "I1", "T2", "I2", "S2", "T3"],
  ],
  [
    "admiral",
    "fleet.planet",
    "P1",
    ["P1", "F1", "S1", "T1", "I1", "T2", "I2", "S2", "T3", "F2", "S3", "T4"],
  ],
];
const ALL = "P1 F1 S1 T1 I1 T2 I2 S2 T3 F2 S3 T4 P2 F3 S4 T5".split(" ");

describe("each rank changes what it holds and what is under it", () => {
  for (const [role, label, held, may] of RANKS)
    for (const withRoot of [true, false])
      test(`${role} of ${held}, ${withRoot ? "with" : "without"} --root`, async () => {
        const { repo, name, copy } = await sample();
        const io: RightsIo = {
          // With --root it stands somewhere else altogether.
          cwd: withRoot ? base : role === "commander" ? copy : repo,
          callerLabels: terminal({
            "fleet.role": role,
            "fleet.spacedock": name,
            [label]: held,
          }),
        };
        const root = withRoot ? ["--root", repo] : [];
        for (const id of ALL) {
          const before = planText(repo);
          const r = await run(
            "plan",
            ["set", id, "--title", `new ${id}`, ...root],
            io,
          );
          expect([id, r.code, r.err === ""]).toEqual(
            may.includes(id) ? [id, 0, true] : [id, 1, false],
          );
          if (may.includes(id)) continue;
          expect(planText(repo)).toBe(before);
          expect(r.err).toContain(`of ${held} runs this`);
          expect(r.err).toContain("the First Mate or the owner");
        }
      });

  for (const role of ["first-mate", "orchestrator", "shell", "watcher", ""])
    test(`a terminal with the role "${role}" changes everything, also from an agent's copy`, async () => {
      const { repo, copy } = await sample();
      const io: RightsIo = {
        cwd: copy,
        // Left over from an agent that once started this program.
        env: { FLEET_COMMANDER_TASK: "T1" },
        callerLabels: terminal(role === "" ? {} : { "fleet.role": role }),
      };
      for (const id of ALL)
        expect(
          (await run("plan", ["set", id, "--title", `new ${id}`], io)).err,
        ).toBe("");
      expect((await run("task", ["rm", "T5"], io)).code).toBe(0);
      expect(requirePlan(repo).items.some((i) => i.id === "T5")).toBe(false);
    });

  test("a terminal with neither variable is the owner's, whatever the folder", async () => {
    const { repo, copy } = await sample();
    for (const cwd of [repo, copy])
      for (const callerLabels of [terminal(undefined), noCore])
        for (const env of [
          {},
          { HC_TERMINAL_ID: "", FLEET_COMMANDER_TASK: " " },
        ])
          for (const id of ALL) {
            const args = ["set", id, "--title", `new ${id}`];
            const r = await run("plan", args, { cwd, callerLabels, env });
            expect([cwd, id, r.code, r.err]).toEqual([cwd, id, 0, ""]);
          }
  });

  test("with one of the variables set and unknown to the core, the folder decides", async () => {
    const { repo, copy } = await sample();
    for (const env of [
      { HC_TERMINAL_ID: "t9" },
      { FLEET_COMMANDER_TASK: "T1" },
    ]) {
      const io = { env, callerLabels: terminal(undefined) };
      const inCopy = await run("task", ["start", "T5"], { ...io, cwd: copy });
      expect(inCopy.err).toContain("refused: the Commander of T1 runs this");
      const own = await run("task", ["start", "T1"], { ...io, cwd: copy });
      expect(own.err).toBe("");
      // The variable names the agent; a terminal the core does not know names none, so the writer does.
      const by = "FLEET_COMMANDER_TASK" in env ? [] : ["--by", "alice"];
      const outside = await run("task", ["note", "T5", "x", ...by], {
        ...io,
        cwd: repo,
      });
      expect(outside.err).toBe("");
    }
  });
});

describe("a Commander in its isolated copy", () => {
  const OTHERS: ["plan" | "task", string[]][] = [
    ["plan", ["set", "T2", "--status", "doing"]],
    ["task", ["set", "T2", "--title", "x"]],
    ["task", ["start", "T2"]],
    ["plan", ["block", "T2", "--reason", "x"]],
    ["plan", ["done", "I2"]],
    ["plan", ["move", "T2", "--top"]],
    ["task", ["note", "T2", "x"]],
    ["task", ["assign", "T2", "--for", "me"]],
    ["task", ["delegate", "T2", "--class", "codex"]],
    ["task", ["handoff", "T2", "--to", "me"]],
    ["task", ["rm", "T2"]],
    ["plan", ["rm", "I2"]],
    ["plan", ["mine", "--task", "T2"]],
    ["plan", ["mine"]],
    ["plan", ["import", "plan.json", "--replace"]],
    ["plan", ["fold", "plan.json", "--from", "x"]],
    ["plan", ["needs-plan", "--why", "x"]],
    ["plan", ["settle"]],
    ["plan", ["close-items"]],
    ["plan", ["conflicts", "--clear", "all"]],
    ["plan", ["backfill-agents"]],
    ["plan", ["home", "elsewhere"]],
  ];

  // The three ways it is told: its terminal, the variable from dispatch, and its folder when the core knows neither.
  const unknown = { env: { HC_TERMINAL_ID: "t9" } };
  const callers = (name: string): [string, Partial<RightsIo>][] => [
    [
      "terminal",
      {
        callerLabels: terminal({
          "fleet.role": "commander",
          "fleet.task": "T1",
          "fleet.spacedock": name,
        }),
      },
    ],
    ["variable", { callerLabels: noCore, env: { FLEET_COMMANDER_TASK: "T1" } }],
    ["folder", unknown],
  ];

  test("is refused every change to another Task and to the whole plan", async () => {
    const { repo, name, copy } = await sample();
    const before = planText(repo);
    for (const [how, io] of callers(name))
      for (const root of [[], ["--root", repo]])
        for (const [group, args] of OTHERS) {
          // These two take no --root to mean one project; without it they are the whole fleet's.
          if (args[0] === "home" && root.length > 0) continue;
          const r = await run(group, [...args, ...root], { cwd: copy, ...io });
          expect([how, args, r.code]).toEqual([how, args, 1]);
          expect(r.err).toContain("refused: the Commander of T1 runs this");
          expect(r.err).toContain("First Mate");
        }
    expect(planText(repo)).toBe(before);
  });

  test("changes its own Task and work items, and adds a child and a follow-up", async () => {
    const { repo, name, copy } = await sample();
    for (const [how, io] of callers(name))
      for (const root of [[], ["--root", repo]])
        for (const [group, args] of [
          ["task", ["start", "T1"]],
          ["task", ["block", "T1", "--reason", "waits"]],
          ["task", ["set", "T1", "--desc", `${how} ${root.length}`]],
          ["task", ["note", "T1", "a line"]],
          ["plan", ["set", "I1", "--title", `${how} ${root.length}`]],
          [
            "plan",
            ["add", "--level", "item", "--parent", "T1", "--title", "c"],
          ],
          ["task", ["add", "--parent", "S2", "--title", "follow-up"]],
          ["plan", ["list"]],
          ["plan", ["settle", "--dry-run"]],
          ["plan", ["conflicts"]],
          ["task", ["show", "T2"]],
        ] as ["plan" | "task", string[]][]) {
          const r = await run(group, [...args, ...root], { cwd: copy, ...io });
          expect([how, args, r.code, r.err]).toEqual([how, args, 0, ""]);
        }
    expect(findItem(requirePlan(repo), "T1").status).toBe("blocked");
  });

  test("the refusal names who may, nearest first", async () => {
    const { copy } = await sample();
    const r = await run("task", ["rm", "T3"], { cwd: copy, ...unknown });
    expect(r.err).toContain(
      "T3 is changed by the Commander of T3, the Captain of S2, the Commodore of F1, the Admiral of P1, the First Mate or the owner",
    );
    expect(r.err).toContain("fleetctl report");
  });

  test("an unknown id is still said to be unknown", async () => {
    const { copy } = await sample();
    const r = await run("task", ["rm", "T99"], { cwd: copy, ...unknown });
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("refused");
    expect(r.err).toContain("T99");
  });

  test("is refused its own id in another project of the fleet, by each way it is told", async () => {
    const mine = await sample();
    const other = await sample();
    rmSync(other.copy, { recursive: true, force: true });
    const before = planText(other.repo);
    for (const [how, io] of callers(mine.name)) {
      const r = await run("task", ["start", "T1", "--root", other.repo], {
        cwd: mine.copy,
        ...io,
      });
      expect([how, r.code]).toEqual([how, 1]);
      expect(r.err).toContain(other.repo);
    }
    expect(planText(other.repo)).toBe(before);
  });

  test("works freely in a made-up fleet with its own fleet home", async () => {
    const mine = await sample();
    process.env.FLEET_HOME = join(base, `made-up${n}`);
    try {
      const { repo } = await sample();
      rmSync(join(repo, ".fleet", "spacedock"), {
        recursive: true,
        force: true,
      });
      for (const [how, io] of callers(mine.name)) {
        // The variable alone names no project: it is the copy's folder that does.
        const r = await run("task", ["start", "T5", "--root", repo], {
          cwd: mine.copy,
          ...io,
        });
        expect([how, r.code, r.err]).toEqual([how, 0, ""]);
      }
    } finally {
      process.env.FLEET_HOME = fleetHome;
    }
  });
});

test("an Admiral accepts, rejects, authorizes and finishes no Task, under its own Planet too", async () => {
  const { repo, name } = await sample();
  const io: RightsIo = {
    cwd: repo,
    callerLabels: terminal({
      "fleet.role": "admiral",
      "fleet.planet": "P1",
      "fleet.spacedock": name,
    }),
    callerRole: async () => "admiral",
  };
  const before = planText(repo);
  for (const args of [
    ["accept", "T4", "good"],
    ["reject", "T4", "bad"],
    ["authorize", "T4"],
    ["done", "T4"],
  ]) {
    const r = await run("task", args, io);
    expect([args, r.code]).toEqual([args, 1]);
    expect(r.err).toContain("only the owner or the supervisor");
  }
  expect(planText(repo)).toBe(before);
});

test("an agent whose own item cannot be told changes nothing", async () => {
  const { repo, name } = await sample();
  const r = await run("task", ["start", "T1"], {
    cwd: repo,
    callerLabels: terminal({
      "fleet.role": "captain",
      "fleet.spacedock": name,
    }),
  });
  expect(r.code).toBe(1);
  expect(r.err).toContain("cannot be told");
});

test("the label names are those the agents are started with", () => {
  expect(heldBy("fighter")).toBe(LABEL_TARGET);
  expect(heldBy("admiral")).toBe(LABEL_PLANET);
});

describe("what herdr-core says of the caller", () => {
  const mine = { "fleet.role": "commander", "fleet.task": "T1" };
  const gone = async () => {
    throw new HcRpcError({
      code: -32000,
      message: "no such terminal",
      data: { kind: "not_found" },
    });
  };
  const env = { HC_TERMINAL_ID: "t1", FLEET_COMMANDER_TASK: "T1" };

  test("a live terminal decides", async () => {
    const core = {
      get: async () => ({ state: "live", labels: mine }),
      list: async () => [],
    };
    expect(await labelsFromCore(env, core)).toEqual(mine);
  });

  test("variables left from a finished agent are not an agent", async () => {
    for (const get of [
      gone,
      async () => ({ state: "finished", labels: mine }),
    ]) {
      const list = async () => [{ state: "finished", labels: mine }];
      expect(await labelsFromCore(env, { get, list })).toBeUndefined();
    }
  });

  test("the Task's variable counts while that Task's Commander is live", async () => {
    const list = async () => [{ state: "live", labels: mine }];
    expect(await labelsFromCore(env, { get: gone, list })).toEqual(mine);
  });

  test("a core that cannot be asked leaves it to the variable", async () => {
    expect(
      await planHolder({ cwd: base, env, callerLabels: noCore }),
    ).toMatchObject({ rank: "commander", item: "T1" });
    expect(
      await planHolder({ cwd: base, env: {}, callerLabels: noCore }),
    ).toBeUndefined();
  });
});

test("the real command, run by an agent in its copy, refuses to remove another Task and blocks its own; the owner removes it there", async () => {
  const { repo, copy } = await sample();
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const as = (own: Record<string, string>, ...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: copy,
      encoding: "utf8",
      // The preload took both variables out of process.env.
      env: { ...process.env, FLEET_HOME: fleetHome, ...own },
      windowsHide: true,
    });
  const real = (...args: string[]) =>
    as({ FLEET_COMMANDER_TASK: "T1" }, ...args);
  const rm = real("task", "rm", "T2");
  expect(rm.status).toBe(1);
  expect(rm.stderr).toContain("refused: the Commander of T1 runs this");
  const block = real("task", "block", "T1", "--reason", "waits");
  expect(block.stderr).toBe("");
  expect(block.status).toBe(0);
  expect(findItem(requirePlan(repo), "T1").status).toBe("blocked");
  expect(findItem(requirePlan(repo), "T2").status).not.toBe("blocked");
  const owner = as({}, "task", "rm", "T5");
  expect(owner.stderr).toBe("");
  expect(owner.status).toBe(0);
  expect(requirePlan(repo).items.some((i) => i.id === "T5")).toBe(false);
});
