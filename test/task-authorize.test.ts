// Task P30.SS1.SH1.T109: the owner authorizes work to start. The mark in the plan and how two copies of it meet, the
// command, the Director's part (only authorized Tasks start while start = false, each gate stays, and the plan says why
// one waits), and the button and words in the panel.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { CLASS_LABEL } from "../src/adapters.ts";
import { runDirectorPass } from "../src/director.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  addItem,
  authorizeItems,
  findItem,
  type Plan,
  type PlanItem,
  readPlan,
  requirePlan,
  sayWaits,
  setItem,
  validatePlan,
} from "../src/plan-store.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const OFF = ownerCharter().replace("start = true", "start = false");
const READY = (file: string) =>
  `Build it. Try it: 1. Look at it.\nFiles: ${file}`;

/** What a second press says of a Task the Director has not looked at yet. */
const UNSTARTED =
  'T1 "Stand-in task 1": waits for the Director, which has not started it yet (waiting 0 min)';

let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

/** A project with start = false and `n` ready Tasks, each with its own file. */
async function off(n = 3): Promise<StandinFleet> {
  fleet = await makeStandinFleet({
    tasks: n,
    charter: OFF,
    prepared: false,
  });
  for (let i = 1; i <= n; i++)
    await setItem(fleet.repo, `T${i}`, { desc: READY(`src/t${i}.ts`) });
  return fleet;
}
const item = (f: StandinFleet, id: string): PlanItem =>
  findItem(requirePlan(f.repo), id);
const started = (f: StandinFleet) => f.starts.map((s) => s.start.task.id);
async function command(
  f: StandinFleet,
  args: string[],
  role?: string,
  cwd = f.repo,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", [...args, "--root", f.repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    callerRole: async () => role,
    env: {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the mark in the plan", () => {
  test("on a Ship it covers each Task inside that is open, and no done or running one", async () => {
    const f = await off(3);
    await setItem(f.repo, "T2", { status: "doing" });
    await setItem(f.repo, "T3", { status: "backlog" });
    const r = await authorizeItems(f.repo, "SH1", true);
    expect(r.tasks).toEqual(["T1", "T3"]);
    expect(Date.parse(item(f, "T1").authorized?.at ?? "")).toBeGreaterThan(0);
    expect(item(f, "T2").authorized).toBeUndefined();
    expect(item(f, "T0").authorized).toBeUndefined();
    // Its status stays: the authorization alone lets it start.
    expect(item(f, "T3").status).toBe("backlog");
  });

  test("pressed twice it keeps its first time", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true, {
      planNow: () => new Date("2026-12-26T10:00:00Z"),
    });
    const r = await authorizeItems(f.repo, "T1", true);
    expect(r.tasks).toEqual([]);
    expect(item(f, "T1").authorized?.at).toBe("2026-12-26T10:00:00.000Z");
  });

  test("a work item stands for its Task; a done one, or one of a Task at work, is refused", async () => {
    const f = await off(2);
    for (const [id, parent] of [
      ["TG1", "T1"],
      ["TG2", "T1"],
      ["TG3", "T2"],
    ] as const)
      await addItem(f.repo, { level: "item", id, parent, title: "step" });
    await setItem(f.repo, "TG2", { status: "done" });
    await setItem(f.repo, "T2", { status: "doing" });
    await expect(authorizeItems(f.repo, "TG2", true)).rejects.toThrow(
      "TG2 is done",
    );
    await expect(authorizeItems(f.repo, "TG3", true)).rejects.toThrow(
      "T2 is already being worked",
    );
    const of = { id: "T1", title: "Stand-in task 1" };
    expect(await authorizeItems(f.repo, "TG1", true)).toEqual({
      tasks: ["T1"],
      of,
    });
    expect(item(f, "T1").authorized?.off).toBeUndefined();
    expect(item(f, "TG1").authorized).toBeUndefined();
    expect(await authorizeItems(f.repo, "TG1", true)).toEqual({
      tasks: [],
      of,
    });
    await authorizeItems(f.repo, "TG1", false);
    expect(item(f, "T1").authorized?.off).toBe(true);
  });

  test("a done Task and a running Task are refused with the reason", async () => {
    const f = await off(2);
    await setItem(f.repo, "T2", { status: "doing" });
    const say = (id: string) =>
      authorizeItems(f.repo, id, true).then(
        () => "",
        (e: Error) => e.message,
      );
    expect(await say("T0")).toContain("is done");
    expect(await say("T2")).toContain("already being worked");
    expect(await say("nope")).toContain("no such item");
  });

  test("it is not taken back once an agent has started", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
    await expect(authorizeItems(f.repo, "T1", false)).rejects.toThrow(
      "an agent has started",
    );
  });

  test("a done Task that is opened again needs a new press", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    await f.finish("T1");
    await setItem(f.repo, "T1", { status: "todo" });
    expect(item(f, "T1").authorized?.off).toBe(true);
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
  });

  test("a wrong mark is no valid plan, and only a Task has one", async () => {
    const f = await off(1);
    const plan = requirePlan(f.repo);
    const withMark = (id: string, authorized: unknown) =>
      validatePlan({
        ...plan,
        items: plan.items.map((i) => (i.id === id ? { ...i, authorized } : i)),
      }).join("\n");
    expect(withMark("T1", { at: "soon" })).toContain("T1.authorized");
    expect(withMark("SH1", { at: "2026-12-26T10:00:00Z" })).toContain(
      "SH1.authorized",
    );
    expect(withMark("T1", { at: "2026-12-26T10:00:00Z" })).toBe("");
  });
});

describe("two copies of a plan that meet", () => {
  const at = (h: number) => `2026-12-26T1${h}:00:00.000Z`;
  const planWith = (authorized?: PlanItem["authorized"]): Plan => ({
    title: "p",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "T1",
        level: "task",
        parent: null,
        title: "t",
        status: "todo",
        desc: "",
        ref: 1,
        after: [],
        ...(authorized === undefined ? {} : { authorized }),
      },
    ],
  });
  const met = (
    base: Plan | undefined,
    ours: PlanItem["authorized"],
    theirs: PlanItem["authorized"],
  ) => {
    const a = mergePlans(base, planWith(ours), planWith(theirs), {
      machine: "a",
    });
    const b = mergePlans(base, planWith(theirs), planWith(ours), {
      machine: "b",
    });
    expect(a.plan.items[0]?.authorized).toEqual(b.plan.items[0]?.authorized);
    expect([...a.added, ...b.added]).toEqual([]);
    return a.plan.items[0]?.authorized;
  };

  test("an authorization reaches a copy without one, and an older copy does not undo it", () => {
    expect(met(planWith(), { at: at(1) }, undefined)).toEqual({ at: at(1) });
    expect(met(planWith({ at: at(1) }), { at: at(1) }, undefined)).toEqual({
      at: at(1),
    });
  });

  test("the later of a press and a take back stands", () => {
    const back = { at: at(2), off: true as const };
    expect(met(planWith(), { at: at(1) }, back)).toEqual(back);
    expect(met(undefined, { at: at(3) }, back)).toEqual({ at: at(3) });
  });

  test("of one press, the Director's later word stands", () => {
    const early = { at: at(1), waits: "room", checked: at(2) };
    const late = { at: at(1), checked: at(3) };
    expect(met(planWith({ at: at(1) }), early, late)).toEqual(late);
  });
});

describe("fleetctl task authorize", () => {
  test("authorizes and takes back, a Task or a Ship", async () => {
    const f = await off(3);
    expect(await command(f, ["authorize", "SH1"])).toMatchObject({
      code: 0,
      out: "authorized 3 Tasks to start: T1, T2, T3",
    });
    expect(await command(f, ["authorize", "T2", "--off"])).toMatchObject({
      code: 0,
      out: "taken back for 1 Task: T2",
    });
    expect(item(f, "T1").authorized?.off).toBeUndefined();
    expect(item(f, "T2").authorized?.off).toBe(true);
    expect((await command(f, ["authorize", "T1"])).out).toBe(
      `no change: T1 is already authorized\n${UNSTARTED}`,
    );
    expect((await command(f, ["show", "T1"])).out).toContain("authorized: ");
  });

  test("show prints authorized.waits only for backlog, todo or blocked Tasks (P31.SS1.SH1.T24)", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    const since = new Date(Date.now() - 71 * 60_000).toISOString();
    await sayWaits(
      f.repo,
      new Map([["T1", { waits: "P31.SS1.SH1.T13", since }]]),
    );

    const showAuthLine = async () =>
      (await command(f, ["show", "T1"])).out
        .split("\n")
        .find((l) => l.startsWith("authorized: "));

    for (const status of ["backlog", "todo", "blocked"] as const) {
      await setItem(f.repo, "T1", { status }, { byHand: true });
      const line = await showAuthLine();
      expect(line).toContain("waits for P31.SS1.SH1.T13");
      expect(line).toContain("waiting 1 h 11 min");
    }

    for (const status of ["doing", "review", "done"] as const) {
      if (status === "done") await f.finish("T1");
      else await setItem(f.repo, "T1", { status }, { byHand: true });
      expect(item(f, "T1").authorized?.waits).toBe("P31.SS1.SH1.T13");
      const line = await showAuthLine();
      expect(line).toBe(`authorized: ${item(f, "T1").authorized?.at}`);
    }
  });

  test("of a work item it says which Task it authorized", async () => {
    const f = await off(1);
    const step = { level: "item", id: "TG1", parent: "T1", title: "step" };
    await addItem(f.repo, { ...step, level: "item" });
    const its = 'T1 "Stand-in task 1", the Task of TG1';
    const say = async (...a: string[]) =>
      (await command(f, ["authorize", "TG1", ...a])).out;
    expect(await say()).toBe(`authorized ${its}, to start`);
    expect(await say()).toBe(
      `no change: ${its} is already authorized\n${UNSTARTED}`,
    );
    expect(await say("--off")).toBe(`taken back for ${its}`);
  });

  test("an agent is refused, by its terminal and by its isolated copy", async () => {
    const f = await off(1);
    const r = await command(f, ["authorize", "T1"], "commander");
    expect(r.code).toBe(1);
    expect(r.err).toContain("only the owner or the supervisor authorizes work");
    const berth = join(f.base, "cmd-T9");
    Bun.spawnSync(["git", "worktree", "add", "-q", berth, "-b", "x"], {
      cwd: f.repo,
      windowsHide: true,
    });
    const b = await command(f, ["authorize", "T1"], undefined, berth);
    expect(b.code).toBe(1);
    expect(b.err).toContain("isolated copy");
    expect(item(f, "T1").authorized).toBeUndefined();
  });
});

describe("the Director with start = false", () => {
  test("starts the authorized Task, in backlog too, and no other", async () => {
    const f = await off(3);
    expect((await f.pass()).idle).toContain("start = true");
    await setItem(f.repo, "T2", { status: "backlog" });
    await authorizeItems(f.repo, "T2", true);
    const r = await f.pass();
    expect(r.started.map((s) => s.task.id)).toEqual(["T2"]);
    await f.pass();
    expect(started(f)).toEqual(["T2"]);
  });

  test("a Task taken back does not start, also when that comes during the pass", async () => {
    const f = await off(2);
    await authorizeItems(f.repo, "T1", true);
    await authorizeItems(f.repo, "T1", false);
    await f.pass();
    expect(started(f)).toEqual([]);
    await setItem(f.repo, "T1", { priority: "urgent" });
    await setItem(f.repo, "T2", { priority: "low" });
    await authorizeItems(f.repo, "SH1", true);
    const start = f.deps.startTask;
    // Both are placed; T2 is taken back while T1 starts.
    f.deps.startTask = async (req) => {
      await authorizeItems(f.repo, "T2", false);
      return (await start?.(req)) ?? { ok: false, error: "none" };
    };
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
  });

  test("one that waits for another says which, and starts when that one is done", async () => {
    const f = await off(2);
    await setItem(f.repo, "T2", { after: ["T1"] });
    await authorizeItems(f.repo, "T2", true);
    await f.pass();
    expect(started(f)).toEqual([]);
    expect(item(f, "T2").authorized?.waits).toBe('T1 "Stand-in task 1"');
    await f.finish("T1");
    await f.pass();
    expect(started(f)).toEqual(["T2"]);
    expect(item(f, "T2").authorized?.waits).toBeUndefined();
  });

  test("Tasks of a Ship that share a file start one after the other", async () => {
    const f = await off(3);
    await setItem(f.repo, "T2", { desc: READY("src/t1.ts") });
    await authorizeItems(f.repo, "SH1", true);
    const first = await f.pass();
    expect(first.started).toHaveLength(2);
    const [one, two] = (
      started(f).includes("T1") ? ["T1", "T2"] : ["T2", "T1"]
    ) as [string, string];
    expect(item(f, two).authorized?.waits).toBe(
      `${one} "${item(f, one).title}", which changes src/t1.ts too`,
    );
    // Still at work: it waits on, and nothing new is written.
    const said = item(f, two).authorized;
    await f.pass();
    expect(item(f, two).authorized).toEqual(said);
    await f.finish(one);
    await f.pass();
    expect(started(f)).toHaveLength(3);
  });

  test("with no room it says so, and the limits stay", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    f.freeGb = 1;
    // The Mac has its first 5 cloud and 3 local agents; the other two machines are away.
    const agents = Array.from({ length: 8 }, (_, i) => ({
      address: `x${i}`,
      state: "live",
      labels: {
        [CLASS_LABEL]: i < 5 ? "claude-code" : "opencode",
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: "other",
        [LABEL_TASK]: `X${i}`,
      },
    })) as unknown as Terminal[];
    f.deps.list = async () => ({ terminals: agents, machines: [] });
    await f.pass();
    expect(started(f)).toEqual([]);
    expect(item(f, "T1").authorized?.waits).toBe("room for an agent");
  });

  test("without a file list or try-it steps it waits, and the First Mate is woken once", async () => {
    const f = await off(1);
    await setItem(f.repo, "T1", { desc: "Build it." });
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    await f.pass();
    expect(started(f)).toEqual([]);
    expect(item(f, "T1").authorized?.waits).toBe(
      "its file list and try-it steps; the First Mate was asked to add them (waiting under 30 min)",
    );
    const wakes = listPending(wakeQueuePaths(f.fleetHome));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.line).toContain("T1");
    expect(wakes[0]?.line).toContain("file list and try-it steps");
    await setItem(f.repo, "T1", { desc: READY("src/t1.ts") });
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
  });

  test("a start that fails is said, and tried again later", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    f.deps.startTask = async () => ({ ok: false, error: "no berth" });
    await f.pass();
    const said = "another try: its start failed (no berth)";
    expect(item(f, "T1").authorized?.waits).toBe(said);
    await f.pass();
    expect(item(f, "T1").authorized?.waits).toBe(said);
  });

  test("a blocked Task waits until it is unblocked", async () => {
    const f = await off(1);
    await authorizeItems(f.repo, "T1", true);
    await setItem(f.repo, "T1", { status: "blocked" }, { byHand: true });
    await f.pass();
    expect(started(f)).toEqual([]);
    expect(item(f, "T1").authorized?.waits).toContain("it is blocked");
  });

  test("a dry run writes nothing", async () => {
    const f = await off(2);
    await setItem(f.repo, "T2", { after: ["T1"] });
    await authorizeItems(f.repo, "SH1", true);
    const before = JSON.stringify(readPlan(f.repo));
    await runDirectorPass(f.runtime, f.deps, { dryRun: true });
    expect(JSON.stringify(readPlan(f.repo))).toBe(before);
    expect(started(f)).toEqual([]);
  });
});

test("with start = true an authorized Task goes before an urgent one that is not", async () => {
  fleet = await makeStandinFleet({ tasks: 3 });
  const f = fleet;
  for (const i of [1, 2, 3])
    await setItem(f.repo, `T${i}`, {
      desc: READY(`src/t${i}.ts`),
      priority: i === 3 ? "low" : "urgent",
    });
  await authorizeItems(f.repo, "T3", true);
  await f.pass();
  expect(started(f)[0]).toBe("T3");
  expect(started(f)).toHaveLength(3);
});

describe("standing Tasks and Tasks at work (P31.SS1.SH1.T21)", () => {
  test("standing Tasks and a Task at work raise no waiting alert; only an authorized Task truly lacking a file list does, once", async () => {
    const f = await off(1);
    const told: string[] = [];
    f.deps.tellOrchestrator = async (line) => {
      told.push(line);
    };
    const T0 = Date.parse("2026-12-30T19:00:00Z");
    f.deps.now = T0;

    // Standing Ship and the two standing Tasks (P12.SS1.SH1.T2 and T4 shape).
    await addItem(f.repo, {
      level: "epic",
      id: "P12",
      title: "Owner decisions",
    });
    await addItem(f.repo, {
      level: "feature",
      id: "P12.SS1",
      parent: "P12",
      title: "Owner decisions",
    });
    await addItem(f.repo, {
      level: "sprint",
      id: "P12.SS1.SH1",
      parent: "P12.SS1",
      title: "Owner decisions",
      desc: "The standing Ship for owner decisions recorded as open in a spec, ticket or ADR.",
    });
    await addItem(f.repo, {
      level: "task",
      id: "P12.SS1.SH1.T2",
      parent: "P12.SS1.SH1",
      title: "Publish the docs update",
      status: "backlog",
      desc: "The standing Task for the docs update decision. Between decisions the Task waits in the backlog; there is nothing to dispatch.",
    });
    await addItem(f.repo, {
      level: "task",
      id: "P12.SS1.SH1.T4",
      parent: "P12.SS1.SH1",
      title: "Lesson scan",
      status: "backlog",
      desc: "The standing Task for `fleetctl lesson scan`: each scan's proposals are held here as one multi-choice decision.",
    });
    await authorizeItems(f.repo, "P12.SS1.SH1.T2", true);
    await authorizeItems(f.repo, "P12.SS1.SH1.T4", true);

    // One Task at work (doing, and also a live terminal).
    await setItem(f.repo, "T1", {
      desc: "Build it. Try it: 1. Look at it.\nFiles: src/t1.ts",
    });
    await authorizeItems(f.repo, "T1", true);
    await setItem(f.repo, "T1", { status: "doing" });
    f.deps.list = async () => ({
      terminals: [
        {
          address: "t3dk",
          state: "live",
          labels: {
            [CLASS_LABEL]: "claude-code",
            [LABEL_ROLE]: "commander",
            [LABEL_SPACEDOCK]: "standin",
            [LABEL_TASK]: "T1",
          },
        } as unknown as Terminal,
      ],
      machines: [],
    });

    // Step 1: no alert for the two standing Tasks or the Task at work.
    await runDirectorPass(f.runtime, f.deps);
    expect(listPending(wakeQueuePaths(f.fleetHome))).toHaveLength(0);
    expect(item(f, "P12.SS1.SH1.T2").authorized?.waits).toBeUndefined();
    expect(item(f, "P12.SS1.SH1.T4").authorized?.waits).toBeUndefined();
    expect(told).toEqual([]);

    // Step 2: add one authorized Task without a file list (it has try-it steps).
    await addItem(f.repo, {
      level: "task",
      id: "T_NO_FILES",
      parent: "SH1",
      title: "Task missing files",
      status: "backlog",
      desc: "Fix it. Try it: 1. Check it.",
    });
    await authorizeItems(f.repo, "T_NO_FILES", true);
    f.deps.now = T0 + 60_000;
    await runDirectorPass(f.runtime, f.deps);
    const wakes = listPending(wakeQueuePaths(f.fleetHome));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.line).toContain("T_NO_FILES");
    expect(wakes[0]?.line).toContain("file list");
    expect(wakes[0]?.line).not.toContain("try-it steps");
    expect(wakes[0]?.line).not.toContain("P12.SS1.SH1.T2");
    expect(wakes[0]?.line).not.toContain("P12.SS1.SH1.T4");
    expect(wakes[0]?.line).not.toContain("T1 ");

    // Step 3: run it again with nothing changed -> no second alert.
    f.deps.now = T0 + 120_000;
    await runDirectorPass(f.runtime, f.deps);
    expect(listPending(wakeQueuePaths(f.fleetHome))).toHaveLength(1);

    // Even 31 minutes later, the Orchestrator only hears about T_NO_FILES, never standing Tasks or T1.
    f.deps.now = T0 + 32 * 60_000;
    await runDirectorPass(f.runtime, f.deps);
    const orch = told.filter((l) =>
      l.startsWith("Authorized work cannot start"),
    );
    expect(orch).toHaveLength(1);
    expect(orch[0]).toContain("T_NO_FILES");
    expect(orch[0]).toContain("file list");
    expect(orch[0]).not.toContain("P12.SS1.SH1.T2");
    expect(orch[0]).not.toContain("P12.SS1.SH1.T4");
    expect(orch[0]).not.toContain("T1 ");
  });

  test("an authorized Task with an assignee whose agent stopped is still named", async () => {
    const f = await off(1);
    const told: string[] = [];
    f.deps.tellOrchestrator = async (line) => {
      told.push(line);
    };
    const T0 = Date.parse("2026-12-30T19:00:00Z");
    f.deps.now = T0;

    await setItem(f.repo, "T1", {
      desc: "Fix it. Try it: 1. Check it.",
      status: "todo",
    });
    await authorizeItems(f.repo, "T1", true);
    await setItem(f.repo, "T1", { assignee: "cmd-stopped" });

    // No live terminal for T1: its agent stopped.
    f.deps.list = async () => ({ terminals: [], machines: [] });

    await runDirectorPass(f.runtime, f.deps);
    expect(item(f, "T1").authorized?.waits).toBe("cmd-stopped, who has it");

    f.deps.now = T0 + 31 * 60_000;
    await runDirectorPass(f.runtime, f.deps);
    const orch = told.filter((l) =>
      l.startsWith("Authorized work cannot start"),
    );
    expect(orch).toHaveLength(1);
    expect(orch[0]).toContain("T1");
    expect(orch[0]).toContain("cmd-stopped, who has it");
  });
});
