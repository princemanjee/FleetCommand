// Ticket 23 (working slice): an agent's finished report shows the task as ready for the owner,
// in the plan and in `fleetctl agent ls`, and no agent report ever sets a task to done.
// The same command on macOS and Windows: bun test test/finished-state.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLASS_LABEL } from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { LABEL_TASK } from "../src/dispatch.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";
import { REPORT_STATES, report } from "../src/report.ts";
import { commitBerthWork, proveBerth } from "./berth-work.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-finished-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repo with one task in the plan, and an agent's isolated copy for it. */
async function repoWithBerth(): Promise<{ repo: string; berth: string }> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  commission(repo);
  await cmd("plan", ["init"], repo);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  const berth = getBerth(repo, "T1").berth.path;
  commitBerthWork(berth);
  return { repo, berth };
}

async function cmd(
  group: "plan" | "task",
  args: string[],
  repo: string,
  cwd = repo,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, [...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    callerRole: async () => undefined,
  });
  return { code, out, err };
}

const statusOf = (repo: string) => findItem(requirePlan(repo), "T1").status;
const noMirror = { mirrorDir: null };

test("the agent's finished report shows the task as ready for the owner in the plan", async () => {
  const { repo, berth } = await repoWithBerth();
  await cmd("task", ["start", "T1"], repo);
  expect(statusOf(repo)).toBe("doing");
  const r = await report(
    {
      state: "done",
      line: "ready for you: did it",
      proof: await proveBerth(berth),
    },
    { cwd: berth, ...noMirror },
  );
  expect(r.ready).toBe("T1");
  expect(statusOf(repo)).toBe("review");
  const list = await cmd("task", ["list"], repo);
  expect(list.out.join("\n")).toMatch(/T1\s+task\s+ready for you\s+T/);
  expect(list.out.join("\n")).not.toContain("backlog");
  const show = await cmd("task", ["show", "T1"], repo);
  expect(show.out).toContain("status: ready for you");
});

test("no agent report sets a task to done, and a done task stays done", async () => {
  const { repo, berth } = await repoWithBerth();
  for (const state of [...REPORT_STATES, "resolved"]) {
    await report(
      {
        state,
        line: `a ${state} line`,
        // An unknown is held as a question, so the resolved report closes it before the owner sets done.
        ...(state === "resolved" || state === "unknown" ? { key: "k" } : {}),
        ...(state === "done" ? { proof: await proveBerth(berth) } : {}),
      },
      { cwd: berth, ...noMirror },
    );
    expect(statusOf(repo)).not.toBe("done");
  }
  expect(statusOf(repo)).toBe("review");

  // The owner accepts and sets done; a later finished report leaves it done and accepted.
  const accepted = await cmd("task", ["accept", "T1", "looks good"], repo);
  expect(accepted.code).toBe(0);
  const done = await cmd("task", ["done", "T1"], repo);
  expect(done.err).toEqual([]);
  expect(statusOf(repo)).toBe("done");
  const again = await report(
    { state: "done", line: "ready for you" },
    { cwd: berth, ...noMirror },
  );
  expect(again.ready).toBeUndefined();
  expect(statusOf(repo)).toBe("done");
  expect(findItem(requirePlan(repo), "T1").accepted).toBeDefined();
});

test("a finished report from outside an agent's isolated copy changes no task", async () => {
  const { repo } = await repoWithBerth();
  const r = await report(
    { state: "done", line: "x" },
    { cwd: repo, ...noMirror },
  );
  expect(r.ready).toBeUndefined();
  expect(statusOf(repo)).toBe("backlog");
});

function agentSession(terminals: Terminal[]): HcSession {
  return {
    request: async (method: string) =>
      method === "hello"
        ? { generation: 1, core: {}, features: [], methods: [] }
        : method === "terminal.list"
          ? { terminals, hidden_finished: 0, machines: [] }
          : {},
    close: () => {},
  } as unknown as HcSession;
}

async function agentLs(args: string[], terminals: Terminal[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAgentCommand(["ls", ...args], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    connect: async () => agentSession(terminals),
  });
  return { code, out, err };
}

test("agent ls says what the terminal does, with the last report beside it", async () => {
  const { berth } = await repoWithBerth();
  const t: Terminal = {
    address: "t1",
    name: "cmd-t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: berth,
    labels: { [CLASS_LABEL]: "claude-code", [LABEL_TASK]: "T1" },
    rows: 120,
    screen: "exact",
    state: "live",
    status: { state: "idle" },
  } as Terminal;
  const before = await agentLs([], [t]);
  expect(before.err).toEqual([]);
  expect(before.out[1]).toMatch(
    /^t1\s+cmd-t1\s+claude-code\s+waiting for orders\s/,
  );

  await report(
    { state: "done", line: "ready for you", proof: await proveBerth(berth) },
    { cwd: berth, ...noMirror },
  );
  const after = await agentLs([], [t]);
  expect(after.err).toEqual([]);
  expect(after.out[1]).toMatch(
    /^t1\s+cmd-t1\s+claude-code\s+finished\s+done \S/,
  );
  const json = await agentLs(["--json"], [t]);
  const rows = JSON.parse(json.out.join("\n")) as Record<string, unknown>[];
  expect(rows[0]).toMatchObject({
    address: "t1",
    state: "idle",
    task: "T1",
    task_status: "review",
  });
});
