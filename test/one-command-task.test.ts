// Ticket 22 (working slice): the owner adds a task with one command. In a registered repo with
// no plan, `fleetctl task add --title ...` makes the plan and the task. Tasks added without a
// parent all go into one default sprint, made the first time it is needed. A wrong parent gets
// an error that says a task's parent must be a sprint and how to list the sprints.
// The same command on macOS and Windows: bun test test/one-command-task.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  addItem,
  findItem,
  type PlanItem,
  readPlan,
  requirePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-task22-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A registered repo with one commit and no plan. */
function registeredRepo(): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  commission(repo);
  return repo;
}

async function task(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
  });
  return { code, out, err };
}

test("one task add in a registered repo with no plan adds the task", async () => {
  const repo = registeredRepo();
  expect(readPlan(repo)).toBeUndefined();
  const r = await task(["add", "--title", "Add a line to the readme"], repo);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const plan = requirePlan(repo);
  const tasks = plan.items.filter((i) => i.level === "task");
  expect(tasks.map((t) => t.title)).toEqual(["Add a line to the readme"]);
  const t = tasks[0] as PlanItem;
  expect(r.out.join("\n")).toContain(`added ${t.id}`);
  const sprint = findItem(plan, t.parent as string);
  expect(sprint.level).toBe("sprint");
  const feature = findItem(plan, sprint.parent as string);
  expect(feature.level).toBe("feature");
  expect(findItem(plan, feature.parent as string).level).toBe("epic");

  const list = await task(["list"], repo);
  expect(list.code).toBe(0);
  expect(list.out.join("\n")).toContain("Add a line to the readme");
});

test("tasks added without a parent all land in the same default sprint", async () => {
  const repo = registeredRepo();
  for (const title of ["one", "two", "three"]) {
    const r = await task(["add", "--title", title], repo);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  }
  const plan = requirePlan(repo);
  const tasks = plan.items.filter((i) => i.level === "task");
  expect(tasks.length).toBe(3);
  expect(new Set(tasks.map((t) => t.parent)).size).toBe(1);
  expect(plan.items.filter((i) => i.level === "sprint").length).toBe(1);
  expect(plan.items.filter((i) => i.level === "feature").length).toBe(1);
  expect(plan.items.filter((i) => i.level === "epic").length).toBe(1);
});

test("the default sprint is made the first time a task without a parent needs it, beside the owner's own sprints", async () => {
  const repo = registeredRepo();
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", title: "Mine" });
  await addItem(repo, { level: "feature", parent: "P1", title: "Mine" });
  await addItem(repo, { level: "sprint", parent: "P1.SS1", title: "Mine" });
  const before = requirePlan(repo).items.length;

  const withParent = await task(
    ["add", "--parent", "P1.SS1.SH1", "--title", "placed"],
    repo,
  );
  expect(withParent.err).toEqual([]);
  expect(withParent.out.at(-1)).toBe("added P1.SS1.SH1.T1");
  expect(withParent.out[0]).toStartWith("agent builder (suggested");
  expect(requirePlan(repo).items.length).toBe(before + 1);

  expect((await task(["add", "--title", "a"], repo)).code).toBe(0);
  expect((await task(["add", "--title", "b"], repo)).code).toBe(0);
  const plan = requirePlan(repo);
  const a = plan.items.find((i) => i.title === "a") as PlanItem;
  const b = plan.items.find((i) => i.title === "b") as PlanItem;
  expect(a.parent).toBe(b.parent);
  expect(a.parent).not.toBe("P1.SS1.SH1");
  expect(plan.items.filter((i) => i.level === "sprint").length).toBe(2);
});

test("a wrong parent gets an error naming a task's parent and how to list them", async () => {
  const repo = registeredRepo();
  expect((await task(["add", "--title", "first"], repo)).code).toBe(0);
  const plan = requirePlan(repo);
  const t = plan.items.find((i) => i.level === "task") as PlanItem;
  const sprint = findItem(plan, t.parent as string);
  const epic = findItem(
    plan,
    findItem(plan, sprint.parent as string).parent as string,
  );

  for (const wrong of [epic.id, t.id, "NOPE"]) {
    const r = await task(["add", "--parent", wrong, "--title", "x"], repo);
    console.log(`task add --parent ${wrong}:`, r.err.join(" | "));
    expect(r.code).toBe(1);
    const e = r.err.join("\n");
    expect(e).toContain(wrong);
    expect(e).toContain("a task's parent must be a sprint");
    expect(e).toContain("fleetctl plan list --level sprint");
  }
  expect(requirePlan(repo).items.length).toBe(plan.items.length);
});
