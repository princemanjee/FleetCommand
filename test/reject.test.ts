// Ticket 11 (working slice): the owner can reject a task with what is wrong. The words go into
// the agent's inbox, and the task goes back to working. The command refuses from inside an
// agent's isolated copy, from an agent's terminal, and wherever it cannot tell where it runs,
// because only the owner or the supervisor rejects work.
// The same command on macOS and Windows: bun test test/reject.test.ts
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
import { listInbox, runInboxCommand } from "../src/inbox.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { commitBerthWork, proveBerth } from "./berth-work.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-reject-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function repoWithTask(): Promise<{ repo: string; berth: string }> {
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
  const { berth } = getBerth(repo, "T1");
  commitBerthWork(berth.path);
  return { repo, berth: berth.path };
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

/** Run `plan ...` from `cwd`. */
async function plan(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("plan", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    callerRole: async () => undefined,
  });
  return { code, out, err };
}

/** Run `fleetctl inbox ...`. */
async function inbox(args: string[], repo: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: process.env.FLEET_HOME,
  });
  return { code, out, err };
}

const planText = (repo: string): string =>
  readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8");

test("rejecting puts the owner's words in the agent's inbox, and the task goes back to working", async () => {
  const { repo, berth } = await repoWithTask();

  // Agent finishes and reports done; task becomes "review" ("ready for you")
  await report(
    { state: "done", line: "ready for review", proof: await proveBerth(berth) },
    { cwd: berth, mirrorDir: null },
  );
  expect(findItem(requirePlan(repo), "T1").status).toBe("review");
  const beforeShow = await task(["show", "T1"], repo);
  expect(beforeShow.out).toContain("status: ready for you");

  // Owner rejects with what is wrong
  const r = await task(
    [
      "reject",
      "T1",
      "the",
      "readme",
      "line",
      "is",
      "in",
      "the",
      "wrong",
      "place",
    ],
    repo,
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.out).toEqual([
    'rejected T1: "the readme line is in the wrong place"',
  ]);

  // Task state goes back to working (doing)
  const item = findItem(requirePlan(repo), "T1");
  expect(item.status).toBe("doing");
  const shown = await task(["show", "T1"], repo);
  expect(shown.out).toContain("status: doing");
  const list = await task(["list"], repo);
  expect(list.out.join("\n")).toMatch(/T1\s+task\s+doing\s+T/);

  // Words are in the agent's inbox
  const msgs = listInbox(repo, "T1");
  expect(msgs).toHaveLength(1);
  expect(msgs[0]?.num).toBe(1);
  expect(msgs[0]?.line).toBe("the readme line is in the wrong place");

  // Inbox list command also shows the words
  const listed = await inbox(["list", "T1", "--root", repo], repo);
  expect(listed.code).toBe(0);
  expect(listed.out).toEqual([
    "0001  not read yet, sent just now  the readme line is in the wrong place",
  ]);
});

test("rejecting clears any previous acceptance record", async () => {
  const { repo } = await repoWithTask();
  await task(["accept", "T1", "initially accepted"], repo);
  expect(findItem(requirePlan(repo), "T1").accepted?.words).toBe(
    "initially accepted",
  );

  const r = await task(["reject", "T1", "found an issue"], repo);
  expect(r.code).toBe(0);
  const item = findItem(requirePlan(repo), "T1");
  expect(item.status).toBe("doing");
  expect(item.accepted).toBeUndefined();
  const shown = await task(["show", "T1"], repo);
  expect(shown.out.join("\n")).not.toContain("accepted:");
});

test("rejecting with no words is refused", async () => {
  const { repo } = await repoWithTask();
  const before = planText(repo);
  const r = await task(["reject", "T1"], repo);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain(
    "Usage: fleetctl task reject <id> <your words>",
  );
  expect(planText(repo)).toBe(before);
  expect(listInbox(repo, "T1")).toHaveLength(0);
});

test("from inside an agent's isolated copy, rejecting is refused and says why", async () => {
  const { repo, berth } = await repoWithTask();
  const before = planText(repo);
  const r = await task(
    [
      "reject",
      "T1",
      "the",
      "readme",
      "line",
      "is",
      "in",
      "the",
      "wrong",
      "place",
    ],
    berth,
  );
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("isolated copy");
  expect(r.err.join("\n")).toContain(
    "only the owner or the supervisor rejects work",
  );
  expect(planText(repo)).toBe(before);
  expect(listInbox(repo, "T1")).toHaveLength(0);
});

test("from an agent's terminal, rejecting is refused even from the repository itself", async () => {
  const { repo } = await repoWithTask();
  const before = planText(repo);
  const r = await task(["reject", "T1", "looks", "wrong"], repo, "commander");
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("an agent's terminal");
  expect(r.err.join("\n")).toContain(
    "only the owner or the supervisor rejects work",
  );
  expect(planText(repo)).toBe(before);
  expect(listInbox(repo, "T1")).toHaveLength(0);
});

test("from the supervisor's terminal, rejecting puts words in inbox and returns task to working", async () => {
  const { repo, berth } = await repoWithTask();
  await report(
    { state: "done", line: "ready for review", proof: await proveBerth(berth) },
    { cwd: berth, mirrorDir: null },
  );

  const r = await task(
    ["reject", "T1", "supervisor", "rejected"],
    repo,
    "first-mate",
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.out).toEqual(['rejected T1: "supervisor rejected"']);
  expect(findItem(requirePlan(repo), "T1").status).toBe("doing");
  const msgs = listInbox(repo, "T1");
  expect(msgs).toHaveLength(1);
  expect(msgs[0]?.line).toBe("supervisor rejected");
});

test("from a folder that is not in git, rejecting is refused rather than guessed", async () => {
  const { repo } = await repoWithTask();
  const outside = join(base, `outside${n++}`);
  mkdirSync(outside);
  const before = planText(repo);
  const r = await task(["reject", "T1", "wrong", "--root", repo], outside);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain(
    "cannot tell whether this is an agent's isolated copy",
  );
  expect(planText(repo)).toBe(before);
  expect(listInbox(repo, "T1")).toHaveLength(0);
});

test("rejecting an item that is not a task is refused", async () => {
  const { repo } = await repoWithTask();
  const before = planText(repo);
  const r = await task(["reject", "P1", "wrong"], repo);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("P1 is an epic, not a task");
  expect(planText(repo)).toBe(before);
  expect(listInbox(repo, "P1")).toHaveLength(0);
});

test("fleetctl plan reject is refused with usage", async () => {
  const { repo } = await repoWithTask();
  const r = await plan(["reject", "T1", "wrong"], repo);
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("Usage: fleetctl plan");
});
