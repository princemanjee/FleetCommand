import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  ASK_KIND,
  askApproval,
  DECIDE_KIND,
  decideApproval,
  getApproval,
  listApprovals,
  waitForApproval,
} from "../src/approvals.ts";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem, type Plan, planPath } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const p = { platform: process.platform as Platform };
const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-approvals-")));
const prevFleetHome = process.env.FLEET_HOME;
const prevFleetAgent = process.env.FLEET_AGENT;

afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  if (prevFleetAgent === undefined) delete process.env.FLEET_AGENT;
  else process.env.FLEET_AGENT = prevFleetAgent;
  rmSync(base, { recursive: true, force: true });
});

const fleetHome = joinPath(p, base, "fleet-home");
let repoCount = 0;

function sampleRepo(withCommit = false): string {
  const dir = joinPath(p, base, `repo${repoCount++}`);
  mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: "0",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const init = spawnSync("git", ["init", "-q"], { cwd: dir, env });
  if (init.status !== 0) throw new Error("git init failed");
  if (withCommit) {
    writeFileSync(joinPath(p, dir, "README.md"), "sample\n");
    spawnSync("git", ["add", "README.md"], { cwd: dir, env });
    const c = spawnSync("git", ["commit", "-q", "-m", "initial"], {
      cwd: dir,
      env,
    });
    if (c.status !== 0) throw new Error("git commit failed");
  }
  commission(dir, { fleetHome });
  return dir;
}

const TASK_ID = "P1.SS1.SH1.T1";

function writeSamplePlan(repo: string): void {
  const plan: Plan = {
    title: "Sample",
    project: "sample",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "Planet 1",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "Station 1",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "Ship 1",
        status: "doing",
        desc: "",
      },
      {
        id: TASK_ID,
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Run migration",
        status: "doing",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  };
  mkdirSync(joinPath(p, repo, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
}

/** Runs outside any repository unless told where: the owner answers, never an agent's isolated copy (P30.SS1.SH1.T47). */
function spawnFleetctl(args: string[], cwd: string = base) {
  const env: NodeJS.ProcessEnv = { ...process.env, FLEET_HOME: fleetHome };
  delete env.FLEET_AGENT;
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const done = new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done };
}

async function runCli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  process.env.FLEET_HOME = fleetHome;
  delete process.env.FLEET_AGENT;
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const mem = { mirrorDir: null };

describe("approvals and questions", () => {
  test("wait-approval blocks until approve runs from another process", async () => {
    const root = sampleRepo();
    const asked = spawnFleetctl([
      "ask",
      "Run schema migration 0042?",
      "--from",
      "alice",
      "--json",
      "--root",
      root,
    ]);
    const askRes = await asked.done;
    expect(askRes.code).toBe(0);
    const req = JSON.parse(askRes.stdout) as { id: string; status: string };
    expect(req.status).toBe("pending");

    // Start `fleetctl wait-approval` in one process and verify it blocks.
    const waiter = spawnFleetctl([
      "wait-approval",
      req.id,
      "--poll",
      "50",
      "--root",
      root,
    ]);
    let settled = false;
    void waiter.done.then(() => {
      settled = true;
    });
    await sleep(450);
    expect(settled).toBe(false);
    expect(waiter.child.exitCode).toBeNull();

    // Run `fleetctl approve` from a second, separate process.
    const words = '  "go ahead" — snapshot first  ';
    const approver = spawnFleetctl([
      "approve",
      req.id.slice(0, 8),
      "--by",
      "admiral",
      "--words",
      words,
      "--root",
      root,
    ]);
    const appRes = await approver.done;
    expect(appRes.code).toBe(0);
    expect(appRes.stdout.trim()).toBe("approved");

    // The waiting process unblocks and exits 0 with who answered and the exact words.
    const waitRes = await waiter.done;
    expect(waitRes.code).toBe(0);
    expect(waitRes.stdout.trim()).toBe(`approved by admiral: ${words}`.trim());

    // Ledger records both the request and the answer with exact verbatim words.
    const stored = getApproval(root, req.id, mem);
    expect(stored.status).toBe("approved");
    expect(stored.answer?.by).toBe("admiral");
    expect(stored.answer?.words).toBe(words);

    const records = readLedger(ledgerPath(root)).records;
    expect(records.map((r) => r.kind)).toEqual([ASK_KIND, DECIDE_KIND]);
  });

  test("wait-approval blocks until reject runs from another process and exits 1", async () => {
    const root = sampleRepo();
    const req = await askApproval(
      root,
      { from: "alice", to: "first-mate", prompt: "Drop staging table?" },
      mem,
    );

    const waiter = spawnFleetctl([
      "wait-approval",
      req.id,
      "--poll",
      "50",
      "--json",
      "--root",
      root,
    ]);
    let settled = false;
    void waiter.done.then(() => {
      settled = true;
    });
    await sleep(350);
    expect(settled).toBe(false);

    const rejector = spawnFleetctl([
      "reject",
      req.id,
      "--by",
      "first-mate",
      "--note",
      "No, archive it instead",
      "--root",
      root,
    ]);
    const rejRes = await rejector.done;
    expect(rejRes.code).toBe(0);
    expect(rejRes.stdout.trim()).toBe("rejected");

    const waitRes = await waiter.done;
    expect(waitRes.code).toBe(1);
    const body = JSON.parse(waitRes.stdout) as {
      status: string;
      answer: { by: string; words: string };
    };
    expect(body.status).toBe("rejected");
    expect(body.answer.by).toBe("first-mate");
    expect(body.answer.words).toBe("No, archive it instead");
  });

  test("request addressed to the Fleet Admiral becomes a hold in the plan and bearings", async () => {
    const root = sampleRepo();
    const dockHome = joinPath(p, base, "bearings-home");
    commission(root, { fleetHome: dockHome });
    writeSamplePlan(root);
    process.env.FLEET_HOME = dockHome;
    registerSpacedock({
      fleetHome: dockHome,
      spacedock: { name: "sample", path: root },
    });

    const asked = await runCli(
      "ask",
      "Switch storage engine?",
      "--from",
      "cmd-t1",
      "--task",
      TASK_ID,
      "--reasons",
      "Faster writes under load",
      "--json",
      "--root",
      root,
    );
    expect(asked.code).toBe(0);
    const req = JSON.parse(asked.out) as {
      id: string;
      to: string;
      hold: string;
    };
    expect(req.to).toBe("admiral");
    expect(req.hold).toBe(`${TASK_ID}.D1`);

    // Appears under decisions in `fleetctl bearings --json`.
    const bearings = await runCli("bearings", "--json", "--root", root);
    expect(bearings.code).toBe(0);
    const b = JSON.parse(bearings.out);
    expect(b.decisions).toHaveLength(1);
    expect(b.decisions[0].holds[0]).toMatchObject({
      id: `${TASK_ID}.D1`,
      prompt: "Switch storage engine?",
      options: ["Allow once", "Allow for the session", "Deny"],
      kind: "permission",
      reasons: "Faster writes under load",
      state: "open",
      gates: { id: TASK_ID, title: "Run migration", status: "doing" },
    });

    // Completing the task is refused while the hold is open.
    const blockedDone = await runCli("task", "done", TASK_ID, "--root", root);
    expect(blockedDone.code).toBe(1);
    expect(blockedDone.err).toContain("held for the Fleet Admiral");

    // Approving by hold id or approval id releases the hold and records exact words.
    const exactWords = "  Yes — switch it now.  ";
    const approved = await runCli(
      "approve",
      req.hold,
      "--words",
      exactWords,
      "--root",
      root,
    );
    expect(approved.code).toBe(0);
    expect(approved.out).toBe("approved");

    // Hold is answered in plan.json with exact words preserved.
    const storedPlan = JSON.parse(readFileSync(planPath(root), "utf8")) as Plan;
    const holdItem = storedPlan.items.find((i) => i.id === req.hold);
    expect(holdItem?.status).toBe("done");
    expect(holdItem?.hold?.state).toBe("answered");
    expect(holdItem?.hold?.answer?.option).toBe("Allow once");
    expect(holdItem?.hold?.answer?.words).toBe(exactWords);

    // Bearings is clear and the task can now complete.
    const bearingsAfter = await runCli("bearings", "--json", "--root", root);
    expect(JSON.parse(bearingsAfter.out).decisions).toEqual([]);
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(root, TASK_ID, "accepted for the test");
    const done = await runCli("task", "done", TASK_ID, "--root", root);
    expect(done.code).toBe(0);
  });

  test("answering the linked hold with `fleetctl hold answer` unblocks wait-approval", async () => {
    const root = sampleRepo();
    writeSamplePlan(root);
    const req = await askApproval(
      root,
      {
        from: "alice",
        to: "admiral",
        task: TASK_ID,
        prompt: "Enable feature flag?",
      },
      mem,
    );
    expect(req.hold).toBe(`${TASK_ID}.D1`);

    const waiter = spawnFleetctl([
      "wait-approval",
      req.id,
      "--poll",
      "50",
      "--root",
      root,
    ]);
    await sleep(300);
    expect(waiter.child.exitCode).toBeNull();

    const answerer = spawnFleetctl([
      "hold",
      "answer",
      req.hold as string,
      "--option",
      "Allow once",
      "--words",
      "Turn it on",
      "--root",
      root,
    ]);
    const ansRes = await answerer.done;
    expect(ansRes.code).toBe(0);

    const waitRes = await waiter.done;
    expect(waitRes.code).toBe(0);
    expect(waitRes.stdout.trim()).toBe("approved by admiral: Turn it on");
  });

  test("request addressed to another agent does not create a Fleet Admiral hold", async () => {
    const root = sampleRepo();
    writeSamplePlan(root);
    const req = await askApproval(
      root,
      {
        from: "alice",
        to: "first-mate",
        task: TASK_ID,
        prompt: "Use helper library?",
      },
      mem,
    );
    expect(req.hold).toBeUndefined();
    const bearings = await runCli("bearings", "--json", "--root", root);
    expect(JSON.parse(bearings.out).decisions).toEqual([]);
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(root, TASK_ID, "accepted for the test");
    const done = await runCli("task", "done", TASK_ID, "--root", root);
    expect(done.code).toBe(0);
  });

  test("asking from a Commander berth resolves the spacedock and infers the task hold", async () => {
    const root = sampleRepo(true);
    writeSamplePlan(root);
    const { berth } = getBerth(root, TASK_ID);

    const asked = spawnFleetctl(
      ["ask", "Publish package?", "--json"],
      berth.path,
    );
    const res = await asked.done;
    expect(res.code).toBe(0);
    const req = JSON.parse(res.stdout) as {
      id: string;
      from: string;
      to: string;
      task: string;
      hold: string;
    };
    expect(req.to).toBe("admiral");
    expect(req.task).toBe(TASK_ID);
    expect(req.hold).toBe(`${TASK_ID}.D1`);
    expect(listApprovals(root, mem)).toHaveLength(1);
  });

  test("timeout, already-decided refusal, and validation errors", async () => {
    const root = sampleRepo();
    const req = await askApproval(
      root,
      { from: "alice", prompt: "Reboot worker?" },
      mem,
    );

    // Timeout exits 2 while still pending.
    const timed = await runCli(
      "wait-approval",
      req.id,
      "--timeout",
      "0.15",
      "--poll",
      "30",
      "--root",
      root,
    );
    expect(timed.code).toBe(2);
    expect(timed.err).toContain("timed out");

    // Approve once, then refuse a second decision.
    const decided = await decideApproval(
      root,
      { id: req.id, decision: "approved", by: "admiral", words: "ok" },
      mem,
    );
    expect(decided.status).toBe("approved");
    await expect(
      decideApproval(
        root,
        { id: req.id, decision: "rejected", by: "admiral" },
        mem,
      ),
    ).rejects.toThrow("already approved");

    // wait-approval returns immediately when already decided.
    const immediate = await waitForApproval(root, req.id, mem);
    expect(immediate.outcome).toBe("decided");
    expect(immediate.approval.status).toBe("approved");

    // Passing both --words and --note is refused.
    const req2 = await askApproval(
      root,
      { from: "alice", prompt: "Second request?" },
      mem,
    );
    const both = await runCli(
      "approve",
      req2.id,
      "--words",
      "a",
      "--note",
      "b",
      "--root",
      root,
    );
    expect(both.code).toBe(1);
    expect(both.err).toContain("not both");

    // Unknown id fails cleanly.
    const missing = await runCli("wait-approval", "deadbeef", "--root", root);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("no approval request");
  });
});
