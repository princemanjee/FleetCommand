// Task P21.SS2.SH1.T1: `fleetctl task delegate <id> [--agent] [--class] [--model]` assigns, dispatches and adds
// the system note "Dispatched to <agent>"; a Task that is already running is refused with its agent named.
// Dispatch itself is a stand-in here; the real one has its own tests (test/dispatch.test.ts).
// The same command on macOS and Windows: bun test test/task-delegate.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-delegate-")));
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

async function task(
  args: string[],
  cwd: string,
  dispatch: (a: string[]) => Promise<{ code: number; err: string[] }>,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    dispatch,
  });
  return { code, out, err };
}

test("delegate dispatches with the class and model, sets the assignee and adds the system note", async () => {
  const repo = await repoWithTask();
  const seen: string[][] = [];
  const r = await task(
    ["delegate", "T1", "--class", "claude-code", "--model", "sonnet"],
    repo,
    async (a) => {
      seen.push(a);
      return { code: 0, err: [] };
    },
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.out).toEqual(["delegated T1 to claude-code"]);
  expect(seen[0]).toContain("--class");
  expect(seen[0]).toContain("claude-code");
  expect(seen[0]).toContain("sonnet");
  const item = findItem(requirePlan(repo), "T1");
  expect(item.assignee).toBe("claude-code");
  const note = item.notes?.at(-1);
  expect(note?.text).toBe("Dispatched to claude-code");
  expect(note?.by).toBe("system");
});

test("an agent card names the agent", async () => {
  const repo = await repoWithTask();
  const r = await task(
    ["delegate", "T1", "--agent", "front-end"],
    repo,
    async () => ({ code: 0, err: [] }),
  );
  expect(r.code).toBe(0);
  expect(findItem(requirePlan(repo), "T1").assignee).toBe("front-end");
});

test("a Task that is already running is refused with its agent named, and nothing changes", async () => {
  const repo = await repoWithTask();
  await task(["assign", "T1", "--for", "claude-code"], repo, async () => ({
    code: 0,
    err: [],
  }));
  const r = await task(
    ["delegate", "T1", "--class", "codex"],
    repo,
    async () => ({
      code: 1,
      err: [
        "fleetctl dispatch: already_dispatched: T1 in repo already has a live Commander (cmd-T1)",
      ],
    }),
  );
  expect(r.code).toBe(1);
  expect(r.err.join("\n")).toContain("already running with claude-code");
  expect(r.err.join("\n")).toContain("cmd-T1");
  const item = findItem(requirePlan(repo), "T1");
  expect(item.assignee).toBe("claude-code");
  expect(item.notes ?? []).toEqual([]);
});

test("delegate with no agent or class is refused", async () => {
  const repo = await repoWithTask();
  const r = await task(["delegate", "T1"], repo, async () => ({
    code: 0,
    err: [],
  }));
  expect(r.code).toBe(1);
  expect(findItem(requirePlan(repo), "T1").assignee).toBeUndefined();
});
