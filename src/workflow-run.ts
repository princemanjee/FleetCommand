// Plan-backed workflow runs (task P21.SS4.SH1.T2, decision D3).
//
// A workflow script (src/workflow-sandbox.ts) is run with an agent function that puts each agent()
// call on the plan: a Task in the standing Workflows Ship, dispatched the normal way with the call's
// Ship Class and model (so caps, shields and landing apply as for any Task). The agent is told to
// write its result as JSON to `.fleet/workflow-result.json` in its isolated copy and then report
// `done`; the call's result is that file (checked against the call's schema by the sandbox), or the
// done report's line when the call has no schema and wrote no file. A `failed` report fails the call.
//
// The ledger records `workflow.run { id, name, source_hash, args, status }` at each change of a run's
// status and `workflow.call { run, index, key, task, status, result }` when a call's Task is
// dispatched (`running`) and when it ends (`done` or `failed`). A run's script and arguments are kept
// in `.fleet/workflows/<run>/`, so `resume` runs the same script: the calls that finished are
// replayed from the ledger, a call whose Task is still out is waited on (its Task is dispatched again,
// which a live agent refuses), and only the unfinished calls are dispatched. A fresh `run` of a script
// replays the finished calls of the latest earlier run of the same name whose keys still match
// (unless `fresh`), so a rerun does not pay for them again.
//
// Budget: `budgetUsd` is the run's shield. What the run's Tasks cost is read from StarFleet Command's
// usage (as loops do); once it is spent, the next call is not made: the run stops as `held` and one
// `budget.exceeded` record is appended (which wakes the First Mate). `resume --budget` raises it.
//
// Only the owner, or the First Mate on his order, starts, resumes or stops a run: the commands call
// `assertNotAgent` (src/workflow-cli.ts). The runner here does not check who called it.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { berthRootOf } from "./berth.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { emptyPlan } from "./plan-command.ts";
import { addItem, type PlanOptions } from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import { BUDGET_KIND } from "./wake-queue.ts";
import {
  type AgentCall,
  type CallRecord,
  type RunStatus,
  readWorkflowMeta,
  runWorkflow,
  type WorkflowMeta,
} from "./workflow-sandbox.ts";

export const WORKFLOW_RUN_KIND = "workflow.run";
export const WORKFLOW_CALL_KIND = "workflow.call";
/** Where, inside its isolated copy, a call's agent writes its result. Git-ignored through `/.fleet/`. */
export const RESULT_FILE = ".fleet/workflow-result.json";
const ACTOR = "workflow";

export type WorkflowRunStatus = "running" | RunStatus;

/** A call's dispatch was refused because its Task already has a live agent: wait for that one. */
export class DispatchBusyError extends Error {}
export class WorkflowError extends Error {}

export interface WorkflowDeps {
  ledger?: LedgerOptions;
  plan?: PlanOptions;
  /** Starts the Task's agent; default runs `fleetctl dispatch`. Throw `DispatchBusyError` for a live one. */
  dispatch?: (root: string, task: string, call: AgentCall) => Promise<void>;
  /** Dollars the Tasks' requests cost since `sinceIso`; default reads StarFleet Command's usage. */
  spent?: (tasks: string[], sinceIso: string) => Promise<number>;
  /** The isolated copy of a Task (default `<berth folder>/cmd-<task>`). */
  berthOf?: (root: string, task: string) => string;
  /** How often a waiting call reads the ledger and the stop mark, ms (default 3000). */
  pollMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface RunInfo {
  id: string;
  name: string;
  status: WorkflowRunStatus;
  source_hash: string;
  args: unknown;
  budget_usd?: number;
  started: string;
  updated: string;
  loop?: string;
  result?: unknown;
  error?: string;
}

export interface CallInfo {
  index: number;
  key: string;
  task?: string;
  status: "running" | "done" | "failed";
  label?: string;
  phase?: string;
  class?: string;
  model?: string;
  result?: unknown;
  report?: string;
  error?: string;
  replayed?: boolean;
  cost_usd?: number;
}

export interface RunSummary extends RunInfo {
  calls: CallInfo[];
  ran: number;
  replayed: number;
  logs: string[];
  spent_usd: number;
}

// ---------------------------------------------------------------------------
// Where a run lives

export function runDir(root: string, id: string): string {
  return join(root, ".fleet", "workflows", id);
}

const RUN_ID_RE = /^wf-[a-z0-9-]+$/;

function checkRunId(id: string): void {
  if (!RUN_ID_RE.test(id))
    throw new WorkflowError(
      `"${id}" is not a workflow run id (they look like wf-20261219-0416-ab12)`,
    );
}

export function newRunId(now: Date): string {
  const t = now.toISOString().replace(/[-:]/g, "");
  return `wf-${t.slice(0, 8)}-${t.slice(9, 13)}-${randomBytes(2).toString("hex")}`;
}

function sourceHash(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

// ---------------------------------------------------------------------------
// Reading runs back from the ledger

function records(root: string, deps: WorkflowDeps): LedgerRecord[] {
  return readLedger(ledgerPath(root, deps.ledger ?? {})).records;
}

/** Every run in the ledger, oldest first, each with its latest status. */
export function listRuns(root: string, deps: WorkflowDeps = {}): RunInfo[] {
  return runsOf(records(root, deps));
}

/** The runs in already-read ledger records, oldest first, each with its latest status. */
export function runsOf(all: readonly LedgerRecord[]): RunInfo[] {
  const runs = new Map<string, RunInfo>();
  for (const r of all) {
    if (r.kind !== WORKFLOW_RUN_KIND) continue;
    const d = r.data ?? {};
    const id = String(d.id ?? "");
    if (id === "") continue;
    const had = runs.get(id);
    const info: RunInfo = {
      id,
      name: String(d.name ?? had?.name ?? ""),
      status: String(d.status ?? had?.status ?? "running") as WorkflowRunStatus,
      source_hash: String(d.source_hash ?? had?.source_hash ?? ""),
      args: d.args === undefined ? (had?.args ?? null) : d.args,
      started: had?.started ?? r.ts,
      updated: r.ts,
    };
    const budget = d.budget_usd ?? had?.budget_usd;
    if (typeof budget === "number") info.budget_usd = budget;
    const loop = d.from_loop ?? had?.loop;
    if (typeof loop === "string") info.loop = loop;
    if (d.result !== undefined) info.result = d.result;
    if (typeof d.error === "string") info.error = d.error;
    runs.set(id, info);
  }
  return [...runs.values()];
}

/** The latest record of each call of a run, by index. */
export function runCalls(
  root: string,
  id: string,
  deps: WorkflowDeps = {},
  all: LedgerRecord[] = records(root, deps),
): CallInfo[] {
  const calls = new Map<number, CallInfo>();
  for (const r of all) {
    if (r.kind !== WORKFLOW_CALL_KIND || r.data?.run !== id) continue;
    const d = r.data;
    const index = Number(d.index);
    if (!Number.isInteger(index)) continue;
    const c: CallInfo = {
      index,
      key: String(d.key ?? ""),
      status: String(d.status ?? "running") as CallInfo["status"],
    };
    for (const k of [
      "task",
      "label",
      "phase",
      "class",
      "model",
      "report",
      "error",
    ] as const)
      if (typeof d[k] === "string") c[k] = d[k] as string;
    if (d.result !== undefined) c.result = d.result;
    if (d.replayed === true) c.replayed = true;
    if (typeof d.cost_usd === "number") c.cost_usd = d.cost_usd;
    calls.set(index, c);
  }
  return [...calls.values()].sort((a, b) => a.index - b.index);
}

export function findRun(
  root: string,
  id: string,
  deps: WorkflowDeps = {},
): RunInfo {
  checkRunId(id);
  const run = listRuns(root, deps).find((r) => r.id === id);
  if (run === undefined) throw new WorkflowError(`no workflow run ${id}`);
  return run;
}

/** The last report a Task's agent made: its state and line, or undefined. */
function lastReport(
  all: LedgerRecord[],
  task: string,
  sinceTs = "",
): { state: string; line: string } | undefined {
  const actor = `cmd-${task}`.toLowerCase();
  let last: { state: string; line: string } | undefined;
  for (const r of all) {
    if (r.kind !== REPORT_KIND || String(r.actor ?? "").toLowerCase() !== actor)
      continue;
    if (r.ts < sinceTs) continue;
    const state = String(r.data?.state ?? "");
    if (state === "done" || state === "failed")
      last = { state, line: String(r.data?.line ?? "") };
  }
  return last;
}

// ---------------------------------------------------------------------------
// The brief a call's Task carries

export function callTaskText(
  call: AgentCall,
  run: { id: string; name: string },
): string {
  const lines = [call.prompt.trim(), ""];
  lines.push(
    `This Task is call ${call.index + 1} of the workflow run ${run.id} ("${run.name}")${call.phase ? `, phase "${call.phase}"` : ""}. When you have finished:`,
    `1. Write your result as JSON to \`${RESULT_FILE}\` in your isolated copy. It is git-ignored: do not commit it.`,
  );
  if (call.schema)
    lines.push(
      `   It must fit this JSON Schema: ${JSON.stringify(call.schema)}`,
    );
  lines.push(
    '2. Run `fleetctl report done "<one line saying what you found or made>"`.',
    '   If you changed files, first run `fleetctl proof run --command "<a command that checks them>"` and add the `--proof` it names.',
    'If you cannot do it, run `fleetctl report failed "<why>"` instead.',
  );
  if (call.repair)
    lines.push(
      "",
      `This is attempt ${call.repair.attempt + 1}: the result before did not fit the schema (${call.repair.problems.join("; ")}).`,
    );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Running

export interface StartInput {
  /** The script's text. */
  source: string;
  args?: unknown;
  budgetUsd?: number;
  /** The run id to use (a loop names it); default a new one. */
  id?: string;
  /** The loop that started this run. */
  loop?: string;
  /** Replay nothing from earlier runs of the same name. */
  fresh?: boolean;
}

/** Start a run of a script and wait for it to end. */
export async function startRun(
  root: string,
  input: StartInput,
  deps: WorkflowDeps = {},
): Promise<RunSummary> {
  const meta = await readWorkflowMeta(input.source);
  const now = (deps.now ?? (() => new Date()))();
  const id = input.id ?? newRunId(now);
  checkRunId(id);
  if (listRuns(root, deps).some((r) => r.id === id))
    throw new WorkflowError(`a workflow run ${id} already exists`);
  if (input.budgetUsd !== undefined && !(input.budgetUsd > 0))
    throw new WorkflowError("the budget must be a positive number of dollars");
  const dir = runDir(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "script.js"), input.source);
  writeFileSync(join(dir, "args.json"), JSON.stringify(input.args ?? null));
  // A rerun replays the finished calls of the latest earlier run of the same script name.
  let previous: CallInfo[] = [];
  if (!input.fresh) {
    const earlier = listRuns(root, deps)
      .filter((r) => r.name === meta.name)
      .at(-1);
    if (earlier !== undefined) previous = runCalls(root, earlier.id, deps);
  }
  await appendEvent(
    root,
    {
      kind: WORKFLOW_RUN_KIND,
      actor: ACTOR,
      data: {
        id,
        name: meta.name,
        source_hash: sourceHash(input.source),
        args: input.args ?? null,
        status: "running",
        // The declared phases, so FleetView lists a phase before its first call is made.
        ...(meta.phases === undefined ? {} : { phases: meta.phases }),
        ...(input.budgetUsd === undefined
          ? {}
          : { budget_usd: input.budgetUsd }),
        // Not `loop`: the loop pass reads every record with `data.loop` as its own.
        ...(input.loop === undefined ? {} : { from_loop: input.loop }),
      },
    },
    deps.ledger,
  );
  return execute(
    root,
    id,
    meta,
    input.source,
    input.args ?? null,
    input.budgetUsd,
    previous,
    deps,
  );
}

/** Resume a stopped, held or failed run: finished calls replay, only the unfinished ones are dispatched. */
export async function resumeRun(
  root: string,
  id: string,
  opts: { budgetUsd?: number } = {},
  deps: WorkflowDeps = {},
): Promise<RunSummary> {
  const run = findRun(root, id, deps);
  if (run.status === "done")
    throw new WorkflowError(
      `workflow run ${id} is done; there is nothing to resume`,
    );
  if (run.status === "running" && runnerAlive(root, id))
    throw new WorkflowError(`workflow run ${id} is running; stop it first`);
  const dir = runDir(root, id);
  const scriptFile = join(dir, "script.js");
  if (!existsSync(scriptFile))
    throw new WorkflowError(`the script of ${id} is not in ${dir}`);
  const source = readFileSync(scriptFile, "utf8");
  if (sourceHash(source) !== run.source_hash)
    throw new WorkflowError(`the script in ${dir} changed since ${id} started`);
  const budget = opts.budgetUsd ?? run.budget_usd;
  if (budget !== undefined && !(budget > 0))
    throw new WorkflowError("the budget must be a positive number of dollars");
  const meta = await readWorkflowMeta(source);
  rmSync(join(dir, "stop"), { force: true });
  await appendEvent(
    root,
    {
      kind: WORKFLOW_RUN_KIND,
      actor: ACTOR,
      data: {
        id,
        status: "running",
        resumed: true,
        ...(budget === undefined ? {} : { budget_usd: budget }),
      },
    },
    deps.ledger,
  );
  return execute(
    root,
    id,
    meta,
    source,
    run.args,
    budget,
    runCalls(root, id, deps),
    deps,
    true,
  );
}

/** Ask a running run to stop; a run whose runner is gone is marked stopped at once. */
export async function stopRun(
  root: string,
  id: string,
  deps: WorkflowDeps = {},
): Promise<"stopping" | "stopped" | "not running"> {
  const run = findRun(root, id, deps);
  if (run.status !== "running") return "not running";
  const dir = runDir(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "stop"), new Date().toISOString());
  if (runnerAlive(root, id)) return "stopping";
  await appendEvent(
    root,
    {
      kind: WORKFLOW_RUN_KIND,
      actor: ACTOR,
      data: { id, status: "stopped", note: "its runner was no longer running" },
    },
    deps.ledger,
  );
  rmSync(join(dir, "stop"), { force: true });
  return "stopped";
}

function runnerAlive(root: string, id: string): boolean {
  const file = join(runDir(root, id), "runner.json");
  if (!existsSync(file)) return false;
  try {
    const pid = Number(JSON.parse(readFileSync(file, "utf8")).pid);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return true;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

async function execute(
  root: string,
  id: string,
  meta: WorkflowMeta,
  source: string,
  args: unknown,
  budgetUsd: number | undefined,
  previous: CallInfo[],
  deps: WorkflowDeps,
  resuming = false,
): Promise<RunSummary> {
  const log = deps.log ?? (() => {});
  const pollMs = deps.pollMs ?? 3000;
  const dispatch = deps.dispatch ?? realDispatch;
  const spentOf = deps.spent ?? (await defaultSpent());
  const berthOf =
    deps.berthOf ??
    ((r: string, task: string) =>
      join(
        berthRootOf(r, process.platform as "win32" | "linux" | "darwin"),
        `cmd-${task}`,
      ));
  const dir = runDir(root, id);
  writeFileSync(
    join(dir, "runner.json"),
    JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
  );
  const controller = new AbortController();
  const stopFile = join(dir, "stop");
  const watch = setInterval(
    () => {
      if (existsSync(stopFile)) controller.abort();
    },
    Math.max(50, Math.min(pollMs, 1000)),
  );

  // What earlier parts of this run (or the earlier run) left: done calls replay, out Tasks are reused.
  const prior = new Map(previous.map((c) => [c.index, c]));
  const taskOf = new Map<number, string>();
  const reportOf = new Map<number, string>();
  const runTasks = new Set<string>(
    resuming ? previous.flatMap((c) => (c.task ? [c.task] : [])) : [],
  );
  const runStart = (() => {
    const r = listRuns(root, deps).find((x) => x.id === id);
    return r?.started ?? new Date().toISOString();
  })();
  let spentBefore = 0;
  if (resuming && budgetUsd !== undefined && runTasks.size > 0)
    spentBefore = await spentOf([...runTasks], runStart);

  const callRecord = async (data: Record<string, unknown>) =>
    appendEvent(
      root,
      { kind: WORKFLOW_CALL_KIND, actor: ACTOR, data: { run: id, ...data } },
      deps.ledger,
    );

  const agent = async (call: AgentCall) => {
    const was = prior.get(call.index);
    let task: string | undefined;
    // A call whose Task is still out (stopped before it reported) keeps that Task.
    if (
      resuming &&
      !call.repair &&
      was?.key === call.key &&
      was.status === "running" &&
      was.task
    )
      task = was.task;
    const callStartTs = new Date().toISOString();
    if (task === undefined) {
      const item = await addItem(
        root,
        {
          level: "task",
          title: `Workflow ${meta.name} ${id} call ${call.index + 1}${call.label ? `: ${call.label}` : ""}${call.repair ? ` (attempt ${call.repair.attempt + 1})` : ""}`,
          desc: callTaskText(call, { id, name: meta.name }),
          status: "todo",
        },
        {
          ...(deps.plan ?? {}),
          workflows: true,
          newPlan: emptyPlan(basename(root)),
        },
      );
      task = item.id;
    }
    taskOf.set(call.index, task);
    runTasks.add(task);
    await callRecord({
      index: call.index,
      key: call.key,
      task,
      status: "running",
      ...(call.label === undefined ? {} : { label: call.label }),
      ...(call.phase === undefined ? {} : { phase: call.phase }),
      ...(call.class === undefined ? {} : { class: call.class }),
      ...(call.model === undefined ? {} : { model: call.model }),
    });
    // A reused Task that reported while the run was stopped is collected, not dispatched again.
    let report = lastReport(records(root, deps), task);
    if (report === undefined) {
      try {
        log(
          `call ${call.index + 1}${call.label ? ` (${call.label})` : ""}: dispatching ${task}`,
        );
        await dispatch(root, task, call);
      } catch (e) {
        if (!(e instanceof DispatchBusyError)) throw e;
        log(
          `call ${call.index + 1}: ${task} already has a live agent; waiting for it`,
        );
      }
    }
    while (report === undefined) {
      if (controller.signal.aborted) throw new Error("the run was stopped");
      await sleep(pollMs, controller.signal);
      report = lastReport(records(root, deps), task);
    }
    const costUsd = await spentOf([task], callStartTs).catch(() => 0);
    if (report.state === "failed")
      throw new Error(`${task} reported failed: ${report.line}`);
    reportOf.set(call.index, report.line);
    const file = join(berthOf(root, task), ...RESULT_FILE.split("/"));
    let result: unknown;
    if (existsSync(file)) {
      const text = readFileSync(file, "utf8");
      try {
        result = JSON.parse(text);
      } catch {
        throw new Error(`${task}'s result file ${file} is not JSON`);
      }
    } else result = call.schema ? null : report.line;
    log(`call ${call.index + 1}: ${task} done: ${report.line}`);
    return { result, costUsd };
  };

  const writes: Promise<unknown>[] = [];
  const onCall = (rec: CallRecord) => {
    // A call cut short by a stop or a hold is unfinished, not failed: its Task is still out.
    if (rec.status === "failed" && controller.signal.aborted) return;
    const task = taskOf.get(rec.index) ?? prior.get(rec.index)?.task;
    writes.push(
      callRecord({
        index: rec.index,
        key: rec.key,
        ...(task === undefined ? {} : { task }),
        status: rec.status,
        ...(rec.label === undefined ? {} : { label: rec.label }),
        ...(rec.phase === undefined ? {} : { phase: rec.phase }),
        ...(rec.result === undefined ? {} : { result: rec.result }),
        ...(reportOf.has(rec.index) ? { report: reportOf.get(rec.index) } : {}),
        ...(rec.error === undefined ? {} : { error: rec.error }),
        ...(rec.replayed ? { replayed: true } : {}),
        ...(rec.costUsd === undefined ? {} : { cost_usd: rec.costUsd }),
      }).catch((e) => log(`ledger: ${(e as Error).message}`)),
    );
  };

  let res: Awaited<ReturnType<typeof runWorkflow>>;
  try {
    res = await runWorkflow(source, {
      agent,
      args,
      previous: previous
        .filter((c) => c.status === "done")
        .map((c) => ({
          index: c.index,
          key: c.key,
          status: "done" as const,
          result: c.result,
          replayed: false,
        })),
      signal: controller.signal,
      ...(budgetUsd === undefined
        ? {}
        : { budgetUsd, holdOnBudget: true, spentBeforeUsd: spentBefore }),
      onCall,
      onLog: (l) => log(`log: ${l}`),
    });
  } finally {
    clearInterval(watch);
    // Calls still waiting (a hold, or a script that ended without awaiting them) stop waiting.
    controller.abort();
  }
  // The call records written by onCall land before the run's own record.
  await Promise.all(writes);
  const spent =
    spentBefore + res.calls.reduce((s, c) => s + (c.costUsd ?? 0), 0);
  if (res.status === "held") {
    await appendEvent(
      root,
      {
        kind: BUDGET_KIND,
        actor: ACTOR,
        data: {
          state: "blocked",
          line: `workflow run ${id} (${meta.name}) is held: it spent $${round(spent)} of its budget of $${budgetUsd}; resume it with fleetctl workflow resume ${id} --budget <usd>`,
          workflow: id,
          spent_usd: round(spent),
          budget_usd: budgetUsd,
        },
      },
      deps.ledger,
    );
  }
  await appendEvent(
    root,
    {
      kind: WORKFLOW_RUN_KIND,
      actor: ACTOR,
      data: {
        id,
        status: res.status,
        ran: res.ran,
        replayed: res.replayed,
        spent_usd: round(spent),
        ...(res.result === undefined ? {} : { result: res.result }),
        ...(res.error === undefined ? {} : { error: res.error }),
      },
    },
    deps.ledger,
  );
  rmSync(join(dir, "runner.json"), { force: true });
  rmSync(stopFile, { force: true });
  const info = findRun(root, id, deps);
  return {
    ...info,
    calls: runCalls(root, id, deps),
    ran: res.ran,
    replayed: res.replayed,
    logs: res.logs,
    spent_usd: round(spent),
  };
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

// ---------------------------------------------------------------------------
// The real steps

async function defaultSpent(): Promise<
  (tasks: string[], sinceIso: string) => Promise<number>
> {
  const { usageSpent } = await import("./loops.ts");
  return async (tasks, since) => {
    try {
      return await usageSpent(tasks, since);
    } catch {
      return 0;
    }
  };
}

/** What a workflow runs to start a call's Task. It names no kind (task P30.SS2.SH5.T4). */
export function workflowDispatchArgs(
  task: string,
  root: string,
  call: Pick<AgentCall, "class" | "model">,
): string[] {
  return [
    "dispatch",
    task,
    "--root",
    root,
    "--no-window",
    ...(call.class === undefined ? [] : ["--class", call.class]),
    ...(call.model === undefined ? [] : ["--model", call.model]),
  ];
}

/** `fleetctl dispatch <task>` with the call's class and model; waits for it to start the agent. */
export async function realDispatch(
  root: string,
  task: string,
  call: Pick<AgentCall, "class" | "model">,
): Promise<void> {
  const { selfCommand } = await import("./self-command.ts");
  const [cmd, ...pre] = selfCommand() as [string, ...string[]];
  const argv = [...pre, ...workflowDispatchArgs(task, root, call)];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let text = "";
    const take = (b: unknown) => {
      text += String(b);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) return resolve();
      if (/already has a live Commander/.test(text))
        return reject(new DispatchBusyError(text.trim()));
      const last =
        text.trim().split("\n").filter(Boolean).at(-1) ?? `exit ${code}`;
      reject(new Error(`dispatch ${task}: ${last}`));
    });
  });
}

/** The run ids that have a folder in `.fleet/workflows` (for cleaning up; the ledger is the record). */
export function runFolders(root: string): string[] {
  const d = join(root, ".fleet", "workflows");
  return existsSync(d) ? readdirSync(d).filter((n) => RUN_ID_RE.test(n)) : [];
}
