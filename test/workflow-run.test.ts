// Plan-backed workflow runs (task P21.SS4.SH1.T2): each agent() call is a Task in the standing Workflows
// Ship, dispatched; its result is the done report plus the JSON result file. Everything runs in a
// throwaway fleet home and temporary repositories; the dispatch is a stand-in that plays the agent (it
// writes the result file in a pretend isolated copy and reports done), so no worker starts.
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
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runLoopCommand } from "../src/loop-cli.ts";
import { LOOP_RUN_KIND, listLoops, loopPass } from "../src/loops.ts";
import { requirePlan, WORKFLOWS_TITLE } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { BUDGET_KIND, wakeFromRecord } from "../src/wake-queue.ts";
import { runWorkflowCommand } from "../src/workflow-cli.ts";
import {
  callTaskText,
  RESULT_FILE,
  runCalls,
  WORKFLOW_CALL_KIND,
  WORKFLOW_RUN_KIND,
  type WorkflowDeps,
} from "../src/workflow-run.ts";
import type { AgentCall } from "../src/workflow-sandbox.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wfrun-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));
const SAMPLE = join(import.meta.dir, "..", "samples", "two-step.js");

let n = 0;
function registeredRepo(): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git(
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

/** The answer the pretend agent gives to the two-step sample's calls. */
function sampleAnswer(call: AgentCall): unknown {
  if (call.label === "list files") return { files: ["a.md", "b.ts", "c.json"] };
  return { file: "b.ts", bytes: 1234 };
}

type Fake = WorkflowDeps & {
  dispatched: { task: string; label?: string; model?: string }[];
};

/**
 * A dispatch that plays the agent: after a moment it writes the result file in the Task's pretend
 * isolated copy and appends the agent's `done` report. `hold(call)` true leaves that call's agent
 * silent (it never reports), `fail(call)` makes it report failed.
 */
function fakeDeps(
  repo: string,
  opts: {
    answer?: (call: AgentCall) => unknown;
    hold?: (call: AgentCall) => boolean;
    fail?: (call: AgentCall) => boolean;
    onDispatch?: (task: string, call: AgentCall) => void | Promise<void>;
    cost?: number;
    noFile?: boolean;
  } = {},
): Fake {
  const dispatched: Fake["dispatched"] = [];
  const berths = join(repo, "..", `berths-${repo.split(/[\\/]/).at(-1)}`);
  return {
    dispatched,
    pollMs: 20,
    berthOf: (_root, task) => join(berths, `cmd-${task}`),
    spent: async (tasks) => (opts.cost ?? 0) * tasks.length,
    dispatch: async (root, task, call) => {
      dispatched.push({ task, label: call.label, model: call.model });
      await opts.onDispatch?.(task, call);
      if (opts.hold?.(call)) return;
      setTimeout(async () => {
        const failed = opts.fail?.(call) ?? false;
        if (!failed && !opts.noFile) {
          const dir = join(berths, `cmd-${task}`, ".fleet");
          mkdirSync(dir, { recursive: true });
          writeFileSync(
            join(berths, `cmd-${task}`, ...RESULT_FILE.split("/")),
            JSON.stringify((opts.answer ?? sampleAnswer)(call)),
          );
        }
        await appendEvent(root, {
          kind: REPORT_KIND,
          actor: `cmd-${task}`,
          data: {
            state: failed ? "failed" : "done",
            line: failed ? "could not do it" : `did ${call.label ?? "it"}`,
          },
        });
      }, 10);
    },
  };
}

async function wf(
  args: string[],
  repo: string,
  deps: WorkflowDeps,
  role: string | undefined = undefined,
  cwd = repo,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runWorkflowCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    callerRole: async () => role,
    deps: { ...deps, log: () => {} },
  });
  return { code, out, err };
}

function ledger(repo: string) {
  return readLedger(ledgerPath(repo)).records;
}

function workflowTasks(repo: string) {
  const plan = requirePlan(repo);
  const ship = plan.items.find(
    (i) => i.level === "sprint" && i.title === WORKFLOWS_TITLE,
  );
  expect(ship).toBeDefined();
  return plan.items.filter((i) => i.parent === ship?.id);
}

function runIdOf(repo: string): string {
  const r = ledger(repo).find((x) => x.kind === WORKFLOW_RUN_KIND);
  return String(r?.data?.id);
}

describe("fleetctl workflow run", () => {
  test("a two-call sample makes two plan entries, dispatches them and returns their results", async () => {
    const repo = registeredRepo();
    const deps = fakeDeps(repo);
    const r = await wf(["run", SAMPLE, "--budget", "1", "--json"], repo, deps);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out.join("\n"));
    expect(s.status).toBe("done");
    expect(s.name).toBe("two-step");
    expect(s.ran).toBe(2);
    expect(s.result).toEqual({
      files: ["a.md", "b.ts", "c.json"],
      largest: { file: "b.ts", bytes: 1234 },
    });

    // Two Tasks in the standing Workflows Ship, each dispatched once with the call's model.
    const tasks = workflowTasks(repo);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]?.title).toContain("call 1: list files");
    expect(tasks[1]?.title).toContain("call 2: pick largest");
    expect(tasks[0]?.desc).toContain(RESULT_FILE);
    expect(tasks[0]?.desc).toContain("JSON Schema");
    expect(deps.dispatched.map((d) => d.task)).toEqual(tasks.map((t) => t.id));
    expect(deps.dispatched.every((d) => d.model === "haiku")).toBe(true);

    // The ledger: workflow.run running then done, workflow.call running then done for each call.
    const recs = ledger(repo);
    const runs = recs.filter((x) => x.kind === WORKFLOW_RUN_KIND);
    expect(runs.map((x) => x.data?.status)).toEqual(["running", "done"]);
    expect(runs[0]?.data?.name).toBe("two-step");
    expect(String(runs[0]?.data?.source_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(runs[0]?.data?.budget_usd).toBe(1);
    const calls = recs.filter((x) => x.kind === WORKFLOW_CALL_KIND);
    expect(calls.map((x) => `${x.data?.index}:${x.data?.status}`)).toEqual([
      "0:running",
      "0:done",
      "1:running",
      "1:done",
    ]);
    expect(calls[1]?.data?.result).toEqual({
      files: ["a.md", "b.ts", "c.json"],
    });
    expect(calls[1]?.data?.report).toBe("did list files");
    expect(calls[1]?.data?.task).toBe(tasks[0]?.id);

    // show reads it back.
    const id = String(s.id);
    const show = await wf(["show", id], repo, deps);
    expect(show.code).toBe(0);
    expect(show.out[0]).toBe(`workflow run ${id} (two-step): done`);
    expect(show.out.join("\n")).toContain(
      `call 2 pick largest  ${tasks[1]?.id}  done:`,
    );
    const ls = await wf(["ls"], repo, deps);
    expect(ls.out[0]).toContain(`${id}  done  two-step  $1`);
  });

  test("a call without a schema that writes no file returns its done report's line", async () => {
    const repo = registeredRepo();
    const script = join(repo, "one.js");
    writeFileSync(
      script,
      'export const meta = { name: "one", description: "" };\nreturn await agent("check the readme", { label: "readme" });\n',
    );
    const r = await wf(
      ["run", script, "--json"],
      repo,
      fakeDeps(repo, { noFile: true }),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out.join("\n")).result).toBe("did readme");
  });

  test("a failed report fails the call, and an uncaught failure fails the run", async () => {
    const repo = registeredRepo();
    const r = await wf(
      ["run", SAMPLE, "--json"],
      repo,
      fakeDeps(repo, { fail: (c) => c.label === "list files" }),
    );
    expect(r.code).toBe(1);
    const s = JSON.parse(r.out.join("\n"));
    expect(s.status).toBe("failed");
    expect(s.error).toContain("reported failed: could not do it");
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0].status).toBe("failed");
  });

  test("a result that does not fit the schema is asked for again in a new Task", async () => {
    const repo = registeredRepo();
    let first = true;
    const deps = fakeDeps(repo, {
      answer: (c) => {
        if (c.label === "list files" && first) {
          first = false;
          return { files: ["only-one"] };
        }
        return sampleAnswer(c);
      },
    });
    const r = await wf(["run", SAMPLE, "--json"], repo, deps);
    expect(r.code).toBe(0);
    const tasks = workflowTasks(repo);
    expect(tasks).toHaveLength(3);
    expect(tasks[1]?.title).toContain("(attempt 2)");
    expect(tasks[1]?.desc).toContain("did not fit the schema");
  });

  test("a rerun of the same script replays the finished calls instead of dispatching them; --fresh does not", async () => {
    const repo = registeredRepo();
    await wf(["run", SAMPLE], repo, fakeDeps(repo));
    const again = fakeDeps(repo);
    const r = await wf(["run", SAMPLE, "--json"], repo, again);
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out.join("\n"));
    expect(s.replayed).toBe(2);
    expect(s.ran).toBe(0);
    expect(again.dispatched).toEqual([]);
    expect(s.calls.every((c: { replayed?: boolean }) => c.replayed)).toBe(true);
    const fresh = fakeDeps(repo);
    await wf(["run", SAMPLE, "--fresh"], repo, fresh);
    expect(fresh.dispatched).toHaveLength(2);
  });
});

describe("stop and resume", () => {
  test("resume after a stop dispatches only the unfinished call", async () => {
    const repo = registeredRepo();
    // The second call's agent stays silent; once it is dispatched the run is stopped.
    let runId = "";
    const first = fakeDeps(repo, {
      hold: (c) => c.label === "pick largest",
      onDispatch: async (_task, c) => {
        if (c.label !== "pick largest") return;
        runId = runIdOf(repo);
        const stop = await wf(["stop", runId], repo, {});
        expect(stop.out[0]).toContain(`stopping ${runId}`);
      },
    });
    const r = await wf(["run", SAMPLE, "--json"], repo, first);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out.join("\n")).status).toBe("stopped");
    expect(first.dispatched).toHaveLength(2);
    const calls = runCalls(repo, runId);
    expect(calls.map((c) => c.status)).toEqual(["done", "running"]);

    const second = fakeDeps(repo);
    const res = await wf(["resume", runId, "--json"], repo, second);
    expect(res.err).toEqual([]);
    expect(res.code).toBe(0);
    const s = JSON.parse(res.out.join("\n"));
    expect(s.status).toBe("done");
    expect(s.replayed).toBe(1);
    expect(s.ran).toBe(1);
    // Only the unfinished call is dispatched, and on the Task it already had: no new plan entry.
    expect(second.dispatched.map((d) => d.label)).toEqual(["pick largest"]);
    expect(second.dispatched[0]?.task).toBe(String(calls[1]?.task));
    expect(workflowTasks(repo)).toHaveLength(2);
    const statuses = ledger(repo)
      .filter((x) => x.kind === WORKFLOW_RUN_KIND)
      .map((x) => x.data?.status);
    expect(statuses).toEqual(["running", "stopped", "running", "done"]);
  });

  test("a Task that reported while the run was stopped is collected on resume, not dispatched", async () => {
    const repo = registeredRepo();
    let runId = "";
    let held = "";
    const first = fakeDeps(repo, {
      hold: (c) => c.label === "pick largest",
      onDispatch: async (task, c) => {
        if (c.label !== "pick largest") return;
        held = task;
        runId = runIdOf(repo);
        await wf(["stop", runId], repo, {});
      },
    });
    await wf(["run", SAMPLE], repo, first);
    // The agent finishes after the stop.
    const berth = join(
      repo,
      "..",
      `berths-${repo.split(/[\\/]/).at(-1)}`,
      `cmd-${held}`,
    );
    mkdirSync(join(berth, ".fleet"), { recursive: true });
    writeFileSync(
      join(berth, ...RESULT_FILE.split("/")),
      JSON.stringify({ file: "c.json", bytes: 9 }),
    );
    await appendEvent(repo, {
      kind: REPORT_KIND,
      actor: `cmd-${held}`,
      data: { state: "done", line: "late" },
    });
    const second = fakeDeps(repo);
    const res = await wf(["resume", runId, "--json"], repo, second);
    expect(res.code).toBe(0);
    expect(second.dispatched).toEqual([]);
    expect(JSON.parse(res.out.join("\n")).result.largest).toEqual({
      file: "c.json",
      bytes: 9,
    });
  });

  test("a done run cannot be resumed; a run whose runner is gone is marked stopped at once", async () => {
    const repo = registeredRepo();
    const r = await wf(["run", SAMPLE, "--json"], repo, fakeDeps(repo));
    const id = JSON.parse(r.out.join("\n")).id;
    const res = await wf(["resume", id], repo, fakeDeps(repo));
    expect(res.code).toBe(1);
    expect(res.err[0]).toContain("is done; there is nothing to resume");
    // A run left "running" by a runner that died.
    await appendEvent(repo, {
      kind: WORKFLOW_RUN_KIND,
      actor: "workflow",
      data: {
        id: "wf-dead-run",
        name: "x",
        status: "running",
        source_hash: "0",
        args: null,
      },
    });
    const stop = await wf(["stop", "wf-dead-run"], repo, {});
    expect(stop.out[0]).toBe(
      "stopped wf-dead-run (its runner was not running)",
    );
    const bad = await wf(["show", "nope"], repo, {});
    expect(bad.err[0]).toContain("is not a workflow run id");
  });
});

describe("budget", () => {
  test("a run past its budget stops and holds, recorded as budget.exceeded; resume --budget finishes it", async () => {
    const repo = registeredRepo();
    const deps = fakeDeps(repo, { cost: 0.6 });
    const r = await wf(
      ["run", SAMPLE, "--budget", "0.5", "--json"],
      repo,
      deps,
    );
    expect(r.code).toBe(1);
    const s = JSON.parse(r.out.join("\n"));
    expect(s.status).toBe("held");
    expect(s.error).toContain("of its budget of $0.5");
    expect(s.spent_usd).toBe(0.6);
    // The second call was not made: no Task, no dispatch.
    expect(deps.dispatched).toHaveLength(1);
    expect(workflowTasks(repo)).toHaveLength(1);
    const exceeded = ledger(repo).filter((x) => x.kind === BUDGET_KIND);
    expect(exceeded).toHaveLength(1);
    expect(exceeded[0]?.data?.workflow).toBe(s.id);
    expect(exceeded[0]?.data?.budget_usd).toBe(0.5);
    expect(exceeded[0]?.data?.spent_usd).toBe(0.6);
    // It wakes the First Mate like any budget hold.
    const wake = wakeFromRecord("repo", exceeded[0] as never);
    expect(wake?.line).toContain(`workflow run ${s.id}`);

    // Resuming with the same budget holds again at once; a raised budget finishes it.
    const again = fakeDeps(repo, { cost: 0.6 });
    const still = await wf(["resume", s.id, "--json"], repo, again);
    expect(JSON.parse(still.out.join("\n")).status).toBe("held");
    expect(again.dispatched).toEqual([]);
    const raised = fakeDeps(repo, { cost: 0.6 });
    const done = await wf(
      ["resume", s.id, "--budget", "5", "--json"],
      repo,
      raised,
    );
    expect(done.code).toBe(0);
    const d = JSON.parse(done.out.join("\n"));
    expect(d.status).toBe("done");
    expect(raised.dispatched.map((x) => x.label)).toEqual(["pick largest"]);
    expect(d.budget_usd).toBe(5);
  });

  test("budget() in the script gives calls made, running, the cap and dollars against the budget", async () => {
    const repo = registeredRepo();
    const script = join(repo, "b.js");
    writeFileSync(
      script,
      'export const meta = { name: "b", description: "" };\nawait agent("one", { label: "one" });\nreturn budget();\n',
    );
    const r = await wf(
      ["run", script, "--budget", "3", "--json"],
      repo,
      fakeDeps(repo, { cost: 0.25, noFile: true }),
    );
    expect(JSON.parse(r.out.join("\n")).result).toEqual({
      calls: 1,
      running: 0,
      cap: 200,
      spentUsd: 0.25,
      budgetUsd: 3,
    });
  });
});

describe("who may start a workflow", () => {
  test("an agent other than the First Mate is refused; the First Mate and the owner are not", async () => {
    const repo = registeredRepo();
    for (const role of ["commander", "captain", "fighter"]) {
      for (const verb of [
        ["run", SAMPLE],
        ["resume", "wf-x-1"],
        ["stop", "wf-x-1"],
      ]) {
        const deps = fakeDeps(repo);
        const r = await wf(verb, repo, deps, role);
        expect(r.code).toBe(1);
        expect(r.err[0]).toContain(
          `this runs in an agent's terminal (${role})`,
        );
        expect(deps.dispatched).toEqual([]);
      }
    }
    expect(ledger(repo).filter((x) => x.kind === WORKFLOW_RUN_KIND)).toEqual(
      [],
    );
    // From an agent's isolated copy it is refused whatever the terminal.
    const berth = join(repo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    spawnSync("git", ["worktree", "add", "-q", "-b", "b1", berth], {
      cwd: repo,
    });
    const inCopy = await wf(
      ["run", SAMPLE],
      repo,
      fakeDeps(repo),
      undefined,
      berth,
    );
    expect(inCopy.code).toBe(1);
    expect(inCopy.err[0]).toContain("agent's isolated copy");
    // The First Mate (on the owner's order) and the owner's own terminal may.
    expect(
      (await wf(["run", SAMPLE], repo, fakeDeps(repo), "first-mate")).code,
    ).toBe(0);
    expect(
      (await wf(["run", SAMPLE, "--fresh"], repo, fakeDeps(repo))).code,
    ).toBe(0);
  });

  test("ls and show are for anyone", async () => {
    const repo = registeredRepo();
    expect((await wf(["ls"], repo, {}, "commander")).out).toEqual([
      "no workflow runs",
    ]);
  });
});

describe("a loop may name a workflow", () => {
  test("the charter takes workflow in place of task; loop add --workflow writes it", async () => {
    const c = parseCharter(
      'schema_version = 1\n\n[[loops]]\nid = "nightly"\nschedule = "every day"\nworkflow = "samples/two-step.js"\n',
    );
    expect(c.loops[0]).toEqual({
      id: "nightly",
      schedule: "every day",
      task: "",
      workflow: "samples/two-step.js",
    });
    expect(() =>
      parseCharter(
        'schema_version = 1\n\n[[loops]]\nid = "x"\nschedule = "every day"\n',
      ),
    ).toThrow(/Task template text \(or a workflow\)/);

    const repo = registeredRepo();
    mkdirSync(join(repo, "samples"));
    writeFileSync(
      join(repo, "samples", "two-step.js"),
      readFileSync(SAMPLE, "utf8"),
    );
    const out: string[] = [];
    const err: string[] = [];
    const code = await runLoopCommand(
      [
        "add",
        "every day",
        "--workflow",
        "samples/two-step.js",
        "--id",
        "nightly",
        "--budget",
        "2",
      ],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        cwd: repo,
        callerRole: async () => undefined,
      },
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(listLoops(repo)).toEqual([
      {
        id: "nightly",
        schedule: "every day",
        task: "",
        workflow: "samples/two-step.js",
        budget_usd: 2,
      },
    ]);
    const bad = await runLoopCommand(
      ["add", "every day", "--workflow", "nope.js"],
      {
        out: () => {},
        err: (l) => err.push(l),
        cwd: repo,
        callerRole: async () => undefined,
      },
    );
    expect(bad).toBe(1);
    expect(err.at(-1)).toContain("no script at");
  });

  test("the loop pass starts a workflow run for a due workflow loop", async () => {
    const repo = registeredRepo();
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[[loops]]\nid = "nightly"\nschedule = "every day"\nworkflow = "samples/two-step.js"\nbudget_usd = 2\n`,
    );
    const started: { runId: string; workflow?: string }[] = [];
    const res = await loopPass(repo, {
      now: () => Date.parse("2026-12-19T10:00:00Z"),
      spent: async () => 0,
      dispatch: async () => {
        throw new Error("a workflow loop dispatches no Task itself");
      },
      startWorkflow: async (_root, runId, d) => {
        started.push({ runId, workflow: d.workflow });
      },
    });
    expect(res.ran).toEqual(["nightly"]);
    expect(started).toEqual([
      { runId: "wf-nightly-20261219-1000", workflow: "samples/two-step.js" },
    ]);
    const run = ledger(repo).find((x) => x.kind === LOOP_RUN_KIND);
    expect(run?.data?.workflow_run).toBe("wf-nightly-20261219-1000");
    expect(run?.data?.task).toBeUndefined();
    // No Task was made for the loop itself.
    expect(
      existsSync(join(repo, ".fleet", "plan.json"))
        ? requirePlan(repo).items.filter((i) => i.level === "task")
        : [],
    ).toEqual([]);
  });
});

describe("the call's brief", () => {
  test("says where to write the result, the schema and how to report", () => {
    const text = callTaskText(
      {
        index: 1,
        key: "k",
        prompt: "Do X.",
        phase: "Look",
        schema: { type: "object" },
      },
      { id: "wf-a-1", name: "a" },
    );
    expect(text).toContain("Do X.");
    expect(text).toContain(
      'call 2 of the workflow run wf-a-1 ("a"), phase "Look"',
    );
    expect(text).toContain(RESULT_FILE);
    expect(text).toContain('{"type":"object"}');
    expect(text).toContain("fleetctl report done");
  });
});
