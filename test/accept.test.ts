// Ticket 09 (working slice): the owner accepts a task in their own words. The words and the
// time are kept on the task and shown with it. The command refuses from inside an agent's
// isolated copy, from an agent's terminal, and wherever it cannot tell where it runs, because
// only the owner or the supervisor accepts work. Ticket 29: the supervisor's terminal (the
// First Mate's, label fleet.role=first-mate) can accept.
// The same command on macOS and Windows: bun test test/accept.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-accept-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function repoWithTask(): Promise<string> {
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
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  return repo;
}

/** Run `task ...` from `cwd`; `role` stands in for the label of the terminal it runs in. */
async function task(args: string[], cwd: string, role?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    callerRole: async () => role,
  });
  return { code, out, err };
}

const planText = (repo: string): string =>
  readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8");

test("accepting records the owner's words and the time, and show prints them", async () => {
  const repo = await repoWithTask();
  const r = await task(["accept", "T1", "looks", "right"], repo);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.out).toEqual(['accepted T1: "looks right"']);
  const item = findItem(requirePlan(repo), "T1");
  expect(item.accepted?.words).toBe("looks right");
  expect(Number.isNaN(Date.parse(item.accepted?.at ?? ""))).toBe(false);
  const shown = await task(["show", "T1"], repo);
  expect(shown.out).toContain(`accepted: ${item.accepted?.at} "looks right"`);
});

test("accepting with no words is refused", async () => {
  const repo = await repoWithTask();
  const before = planText(repo);
  const r = await task(["accept", "T1"], repo);
  expect(r.code).toBe(1);
  expect(planText(repo)).toBe(before);
});

test("from inside an agent's isolated copy, accepting is refused and says why", async () => {
  const repo = await repoWithTask();
  const { berth } = getBerth(repo, "T1");
  const before = planText(repo);
  const r = await task(["accept", "T1", "looks", "right"], berth.path);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("isolated copy");
  expect(r.err.join("\n")).toContain(
    "only the owner or the supervisor accepts work",
  );
  expect(planText(repo)).toBe(before);
});

test("from an agent's terminal, accepting is refused even from the repository itself", async () => {
  const repo = await repoWithTask();
  const before = planText(repo);
  const r = await task(["accept", "T1", "looks", "right"], repo, "commander");
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("an agent's terminal");
  expect(r.err.join("\n")).toContain(
    "only the owner or the supervisor accepts work",
  );
  expect(planText(repo)).toBe(before);
});

test("from the supervisor's terminal, accepting records the supervisor's words", async () => {
  const repo = await repoWithTask();
  const r = await task(
    ["accept", "T1", "check", "passes", "and", "diff", "in", "scope"],
    repo,
    "first-mate",
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.out).toEqual(['accepted T1: "check passes and diff in scope"']);
  expect(findItem(requirePlan(repo), "T1").accepted?.words).toBe(
    "check passes and diff in scope",
  );
});

test("from a folder that is not in git, accepting is refused rather than guessed", async () => {
  const repo = await repoWithTask();
  const outside = join(base, `outside${n++}`);
  mkdirSync(outside);
  const before = planText(repo);
  const r = await task(["accept", "T1", "ok", "--root", repo], outside);
  expect(r.code).toBe(1);
  expect(planText(repo)).toBe(before);
});
