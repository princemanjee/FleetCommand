// Ticket 10 (working slice): a task cannot become done unless the owner accepted it, through
// every way its state can be set, and only `task accept` can write an acceptance.
// The same command on macOS and Windows: bun test test/done-needs-acceptance.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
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
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  addItem,
  findItem,
  requirePlan,
  whileAccepted,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-done-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
async function repoWithTask(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commission(repo);
  await cmd("plan", ["init"], repo);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  return repo;
}

async function cmd(group: "plan" | "task", args: string[], repo: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, [...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: repo,
    callerRole: async () => undefined,
  });
  return { code, out, err };
}

const statusOf = (repo: string, id: string) =>
  findItem(requirePlan(repo), id).status;
const planFile = (repo: string) => join(repo, ".fleet", "ledger", "plan.json");

test("task done is refused without acceptance and says how to accept", async () => {
  const repo = await repoWithTask();
  const r = await cmd("task", ["done", "T1"], repo);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("fleetctl task accept T1");
  expect(statusOf(repo, "T1")).not.toBe("done");
});

test("task set --status done is refused without acceptance", async () => {
  const repo = await repoWithTask();
  const r = await cmd("task", ["set", "T1", "--status", "done"], repo);
  expect(r.code).toBe(1);
  expect(statusOf(repo, "T1")).not.toBe("done");
});

test("adding a task that is already done is refused", async () => {
  const repo = await repoWithTask();
  const r = await cmd(
    "task",
    ["add", "--parent", "S1", "--title", "Done at birth", "--status", "done"],
    repo,
  );
  expect(r.code).toBe(1);
  expect(requirePlan(repo).items.some((i) => i.title === "Done at birth")).toBe(
    false,
  );
});

test("importing a plan that marks a task done is refused", async () => {
  const repo = await repoWithTask();
  const plan = JSON.parse(readFileSync(planFile(repo), "utf8"));
  plan.items.find((i: { id: string }) => i.id === "T1").status = "done";
  const file = join(base, `import${n++}.json`);
  writeFileSync(file, JSON.stringify(plan));
  const r = await cmd("plan", ["import", file, "--replace"], repo);
  expect(r.code).toBe(1);
  expect(statusOf(repo, "T1")).not.toBe("done");
});

test("an acceptance cannot be written by importing a plan", async () => {
  const repo = await repoWithTask();
  const plan = JSON.parse(readFileSync(planFile(repo), "utf8"));
  plan.items.find((i: { id: string }) => i.id === "T1").accepted = {
    words: "forged",
    at: new Date().toISOString(),
  };
  const file = join(base, `import${n++}.json`);
  writeFileSync(file, JSON.stringify(plan));
  const r = await cmd("plan", ["import", file, "--replace"], repo);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("task accept");
  expect(findItem(requirePlan(repo), "T1").accepted).toBeUndefined();
});

test("with the owner's acceptance, done works through each command", async () => {
  const repo = await repoWithTask();
  expect((await cmd("task", ["accept", "T1", "good"], repo)).code).toBe(0);
  const r = await cmd("task", ["done", "T1"], repo);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(statusOf(repo, "T1")).toBe("done");
});

test("a plan that already has done tasks without acceptance still loads and changes", async () => {
  // Plans made before this rule keep their done tasks; only a new move to done is checked.
  const repo = await repoWithTask();
  const plan = JSON.parse(readFileSync(planFile(repo), "utf8"));
  plan.items.find((i: { id: string }) => i.id === "T1").status = "done";
  writeFileSync(planFile(repo), JSON.stringify(plan));
  const r = await cmd("task", ["set", "T1", "--title", "Renamed"], repo);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(statusOf(repo, "T1")).toBe("done");
});

test("emptying the plan and importing one with done tasks is refused", async () => {
  const repo = await repoWithTask();
  for (const id of ["T1", "S1", "F1", "P1"])
    expect((await cmd("plan", ["rm", id], repo)).code).toBe(0);
  const file = join(base, `import${n++}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(planFile(repo), "utf8")),
      items: [
        {
          id: "P1",
          level: "epic",
          parent: null,
          title: "E",
          status: "backlog",
          desc: "",
        },
        {
          id: "F1",
          level: "feature",
          parent: "P1",
          title: "F",
          status: "backlog",
          desc: "",
        },
        {
          id: "S1",
          level: "sprint",
          parent: "F1",
          title: "S",
          status: "backlog",
          desc: "",
        },
        {
          id: "T1",
          level: "task",
          parent: "S1",
          title: "T",
          status: "done",
          desc: "",
          ref: 1,
          after: [],
          priority: "normal",
        },
      ],
    }),
  );
  const r = await cmd("plan", ["import", file], repo);
  expect(r.code).toBe(1);
  expect(requirePlan(repo).items).toHaveLength(0);
});

test("a decision answer cannot be brought in by importing a plan", async () => {
  const repo = await repoWithTask();
  const plan = JSON.parse(readFileSync(planFile(repo), "utf8"));
  const t1 = plan.items.find((i: { id: string }) => i.id === "T1");
  t1.status = "done";
  t1.hold = {
    origin: "T1",
    prompt: "made up",
    options: ["yes"],
    reasons: "",
    state: "answered",
    answer: { option: "yes", words: "made up", at: new Date().toISOString() },
  };
  const file = join(base, `import${n++}.json`);
  writeFileSync(file, JSON.stringify(plan));
  const r = await cmd("plan", ["import", file, "--replace"], repo);
  expect(r.code).toBe(1);
  expect(statusOf(repo, "T1")).not.toBe("done");
});

test("reopening a done task clears its acceptance, so done needs a new one", async () => {
  const repo = await repoWithTask();
  expect((await cmd("task", ["accept", "T1", "good"], repo)).code).toBe(0);
  expect((await cmd("task", ["done", "T1"], repo)).code).toBe(0);
  const reopened = await cmd("task", ["set", "T1", "--status", "todo"], repo);
  expect(reopened.err).toEqual([]);
  expect(findItem(requirePlan(repo), "T1").accepted).toBeUndefined();
  expect((await cmd("task", ["done", "T1"], repo)).code).toBe(1);
});

test("work held to the owner's acceptance runs only while the task is accepted", async () => {
  const repo = await repoWithTask();
  let ran = 0;
  await expect(
    whileAccepted(repo, "T1", {}, () => {
      ran++;
    }),
  ).rejects.toThrow("fleetctl task accept T1");
  expect(ran).toBe(0);
  expect((await cmd("task", ["accept", "T1", "good"], repo)).code).toBe(0);
  await whileAccepted(repo, "T1", {}, () => {
    ran++;
  });
  expect(ran).toBe(1);
});
