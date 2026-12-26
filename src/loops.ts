// Loops (task P19.SS1.SH1.T1): scheduled Tasks the watcher runs. A loop is a `[[loops]]` entry in a
// spacedock's charter (`.fleet/ops.toml`): an id, a schedule (src/loop-schedule.ts), a Task template, and
// optionally a Ship Class, a model and a daily budget in dollars.
//
// Every minute the watcher calls `loopPass`. For each loop that is due it makes a Task in the standing
// Loops Ship, dispatches it, and appends `loop.run` to the spacedock's ledger. A loop whose runs spent its
// budget in the last 24 hours is held instead: `loop.held` is appended (once per hold) and nothing starts.
// A loop Task reports `done` with a line starting `quiet:` when it found nothing for the owner, which wakes
// no one and adds nothing to the Decisions page; a finding is a `needs-decision` report, which the
// Decisions page shows like any other (src/reported-decisions.ts). `settleQuietRuns` then closes a quiet
// run's Task so it never waits in review.
//
// Only the owner, or the First Mate on his order, adds or removes loops (`assertNotAgent`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { NO_BRANCH } from "./branch-head.ts";
import { type LoopDef, loadCharter, parseCharter } from "./charter.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { isDue, parseSchedule } from "./loop-schedule.ts";
import { emptyPlan } from "./plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  moveItem,
  PlanError,
  type PlanOptions,
  readPlan,
} from "./plan-store.ts";
import { acceptProof } from "./proof-cli.ts";
import { REPORT_KIND } from "./report.ts";

export const LOOP_RUN_KIND = "loop.run";
export const LOOP_HELD_KIND = "loop.held";
export const LOOP_FAILED_KIND = "loop.failed";
/** `WORKFLOW_CALL_KIND` of src/workflow-run.ts, named here so the watcher does not load the sandbox. */
const WORKFLOW_CALL_KIND = "workflow.call";
/** The words a loop Task's `done` report starts with when it found nothing for the owner. */
export const QUIET_PREFIX = "quiet:";
const QUIET_ACCEPTANCE =
  "a loop run that found nothing for the owner is closed without review (the loops rule)";
/** What a loop's runs may spend is counted over this long. */
export const BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ---------------------------------------------------------------------------
// The loops in the charter

function charterFileOf(root: string): string {
  return join(root, ".fleet", "ops.toml");
}

export function listLoops(root: string, o: { home?: string } = {}): LoopDef[] {
  return loadCharter(root, o).charter.loops;
}

function tomlString(v: string): string {
  return JSON.stringify(v);
}

/** The `[[loops]]` block for a loop, as charter text. */
export function loopBlock(d: LoopDef): string {
  const lines = [
    "[[loops]]",
    `id = ${tomlString(d.id)}`,
    `schedule = ${tomlString(d.schedule)}`,
  ];
  if (d.workflow === undefined || d.task !== "")
    lines.push(`task = ${tomlString(d.task)}`);
  if (d.workflow !== undefined)
    lines.push(`workflow = ${tomlString(d.workflow)}`);
  if (d.ship_class !== undefined)
    lines.push(`ship_class = ${tomlString(d.ship_class)}`);
  if (d.model !== undefined) lines.push(`model = ${tomlString(d.model)}`);
  if (d.budget_usd !== undefined) lines.push(`budget_usd = ${d.budget_usd}`);
  return `${lines.join("\n")}\n`;
}

/** Add a loop to the charter at `root`; the new text must still be a valid charter, or nothing is written. */
export function addLoop(root: string, d: LoopDef): void {
  if (!ID_RE.test(d.id))
    throw new PlanError(
      `loop name "${d.id}": use letters, digits, '.', '_' and '-', starting with a letter or digit`,
    );
  parseSchedule(d.schedule);
  const file = charterFileOf(root);
  if (!existsSync(file))
    throw new PlanError(`no charter at ${file}; run fleetctl commission first`);
  const text = readFileSync(file, "utf8");
  if (parseCharter(text).loops.some((l) => l.id === d.id))
    throw new PlanError(`a loop named ${d.id} already exists`);
  const sep =
    text === "" || text.endsWith("\n\n")
      ? ""
      : text.endsWith("\n")
        ? "\n"
        : "\n\n";
  const next = `${text}${sep}${loopBlock(d)}`;
  parseCharter(next);
  writeFileSync(file, next);
}

/** Remove a loop's block from the charter at `root`. Returns false when there is no such loop. */
export function removeLoop(root: string, id: string): boolean {
  const file = charterFileOf(root);
  if (!existsSync(file)) return false;
  const lines = readFileSync(file, "utf8").split(/(?<=\n)/);
  const out: string[] = [];
  let found = false;
  let skipping = false;
  let block: string[] = [];
  const flush = () => {
    if (block.length === 0) return;
    const own = block.join("");
    if (
      new RegExp(
        `^id\\s*=\\s*"${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*$`,
        "m",
      ).test(own)
    ) {
      found = true;
      // Drop the blank line that separated it from what came before.
      if (out.length > 0 && (out[out.length - 1] as string).trim() === "")
        out.pop();
    } else out.push(own);
    block = [];
  };
  for (const l of lines) {
    if (/^\s*\[\[loops\]\]\s*$/.test(l)) {
      flush();
      skipping = true;
      block = [l];
    } else if (skipping && /^\s*\[/.test(l)) {
      flush();
      skipping = false;
      out.push(l);
    } else if (skipping) block.push(l);
    else out.push(l);
  }
  flush();
  if (!found) return false;
  const next = out.join("");
  parseCharter(next);
  writeFileSync(file, next);
  return true;
}

// ---------------------------------------------------------------------------
// The brief and the rule for what a run reports

/** The Task a run is given: the loop's template, then the reporting rule. */
export function loopTaskText(d: LoopDef): string {
  return [
    d.task.trim(),
    "",
    `This is a run of the loop "${d.id}" (${d.schedule}). Report only when something needs the owner:`,
    `- Found nothing: run \`fleetctl report done "${QUIET_PREFIX} <one line saying what you checked>"\` and stop. Write nothing else, ask nothing.`,
    '- Found something for the owner: run `fleetctl report needs-decision "<what you found>" --key <slug> --option "<text>" --reason "<why>" --option "<text>" --reason "<why>" --recommend <number>`, then `fleetctl report done "found: <one line>"`.',
  ].join("\n");
}

export type RunOutcome = "quiet" | "finding" | "running";

/** How a run of a loop ended, from the reports its berth (`cmd-<task>`) made. */
export function runOutcome(
  records: readonly LedgerRecord[],
  task: string,
): RunOutcome {
  const actor = `cmd-${task}`.toLowerCase();
  let outcome: RunOutcome = "running";
  for (const r of records) {
    if (r.kind !== REPORT_KIND || String(r.actor ?? "").toLowerCase() !== actor)
      continue;
    const state = String(r.data?.state ?? "");
    const line = String(r.data?.line ?? "").trim();
    if (
      state === "needs-decision" ||
      state === "unknown" ||
      state === "blocked" ||
      state === "failed"
    )
      return "finding";
    if (state === "done")
      outcome = line.toLowerCase().startsWith(QUIET_PREFIX)
        ? "quiet"
        : "finding";
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// The pass

export interface LoopPassDeps {
  now?: () => number;
  ledger?: LedgerOptions;
  plan?: PlanOptions;
  /** Dollars the loop's runs (Tasks) spent since `sinceIso`; default reads StarFleet Command's usage. */
  spent: (tasks: string[], sinceIso: string) => Promise<number>;
  /** Starts the Task's worker; default runs `fleetctl dispatch`. A throw is a failed run. */
  dispatch: (root: string, task: string, d: LoopDef) => Promise<void>;
  /** Starts a run of the loop's workflow under the id `runId`; default runs `fleetctl workflow run`. */
  startWorkflow?: (root: string, runId: string, d: LoopDef) => Promise<void>;
  log?: (line: string) => void;
}

/** The id of a workflow loop's run: `wf-<loop>-<time>`, in the run id alphabet. */
export function workflowRunId(loop: string, now: number): string {
  const t = new Date(now).toISOString().replace(/[-:]/g, "");
  const name = loop
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 40);
  return `wf-${name}-${t.slice(0, 8)}-${t.slice(9, 13)}`;
}

export interface LoopPassResult {
  ran: string[];
  held: string[];
  failed: string[];
  settled: string[];
}

/** When a loop record happened by the watcher's clock (its `at`), else by the ledger's. */
function atOf(r: LedgerRecord): string {
  return typeof r.data?.at === "string" ? r.data.at : r.ts;
}

function loopOf(r: LedgerRecord): string | undefined {
  return typeof r.data?.loop === "string" ? r.data.loop : undefined;
}

/** Run every loop of the spacedock at `root` that is due; hold one over its budget. Never throws for one loop's failure. */
export async function loopPass(
  root: string,
  deps: LoopPassDeps,
): Promise<LoopPassResult> {
  const res: LoopPassResult = { ran: [], held: [], failed: [], settled: [] };
  if (!existsSync(charterFileOf(root))) return res;
  let loops: LoopDef[];
  try {
    loops = loadCharter(root).charter.loops;
  } catch (e) {
    deps.log?.(`loops: charter: ${(e as Error).message.split("\n")[0]}`);
    return res;
  }
  res.settled = await settleQuietRuns(root, deps);
  if (loops.length === 0) return res;
  const now = (deps.now ?? Date.now)();
  const records = readLedger(ledgerPath(root, deps.ledger ?? {})).records;
  for (const d of loops) {
    try {
      const mine = records.filter((r) => loopOf(r) === d.id);
      const started = mine.filter(
        (r) => r.kind === LOOP_RUN_KIND || r.kind === LOOP_FAILED_KIND,
      );
      const last = started.at(-1);
      if (
        !isDue(parseSchedule(d.schedule), last && Date.parse(atOf(last)), now)
      )
        continue;
      if (d.budget_usd !== undefined) {
        const since = new Date(now - BUDGET_WINDOW_MS).toISOString();
        const recent = mine.filter(
          (r) => r.kind === LOOP_RUN_KIND && atOf(r) >= since,
        );
        // A run of a workflow loop spent what its calls' Tasks spent.
        const runs = new Set(
          recent.flatMap((r) =>
            typeof r.data?.workflow_run === "string"
              ? [r.data.workflow_run]
              : [],
          ),
        );
        const tasks = [
          ...recent.map((r) => String(r.data?.task ?? "")),
          ...records
            .filter(
              (r) =>
                r.kind === WORKFLOW_CALL_KIND &&
                runs.has(String(r.data?.run ?? "")),
            )
            .map((r) => String(r.data?.task ?? "")),
        ].filter((t, i, all) => t !== "" && all.indexOf(t) === i);
        const spent = tasks.length === 0 ? 0 : await deps.spent(tasks, since);
        if (spent >= d.budget_usd) {
          const heldAlready = mine.at(-1)?.kind === LOOP_HELD_KIND;
          if (!heldAlready)
            await appendEvent(
              root,
              {
                kind: LOOP_HELD_KIND,
                actor: "watcher",
                data: {
                  loop: d.id,
                  at: new Date(now).toISOString(),
                  reason: "budget",
                  spent_usd: spent,
                  budget_usd: d.budget_usd,
                },
              },
              deps.ledger,
            );
          deps.log?.(
            `loop ${d.id} held: spent $${spent} of $${d.budget_usd} in the last 24 hours`,
          );
          res.held.push(d.id);
          continue;
        }
      }
      if (d.workflow !== undefined) {
        // A loop that names a workflow: each run is a workflow run, whose calls are the Tasks.
        const runId = workflowRunId(d.id, now);
        try {
          if (deps.startWorkflow === undefined)
            throw new Error("this watcher cannot start workflows");
          await deps.startWorkflow(root, runId, d);
        } catch (e) {
          await appendEvent(
            root,
            {
              kind: LOOP_FAILED_KIND,
              actor: "watcher",
              data: {
                loop: d.id,
                at: new Date(now).toISOString(),
                workflow_run: runId,
                error: (e as Error).message,
              },
            },
            deps.ledger,
          );
          deps.log?.(
            `loop ${d.id}: workflow start failed: ${(e as Error).message}`,
          );
          res.failed.push(d.id);
          continue;
        }
        await appendEvent(
          root,
          {
            kind: LOOP_RUN_KIND,
            actor: "watcher",
            data: {
              loop: d.id,
              at: new Date(now).toISOString(),
              workflow: d.workflow,
              workflow_run: runId,
              schedule: d.schedule,
            },
          },
          deps.ledger,
        );
        deps.log?.(`loop ${d.id}: workflow run ${runId}`);
        res.ran.push(d.id);
        continue;
      }
      const item = await addItem(
        root,
        {
          level: "task",
          title: `Loop ${d.id} ${new Date(now).toISOString().slice(0, 16)}Z`,
          desc: loopTaskText(d),
          status: "todo",
        },
        {
          ...(deps.plan ?? {}),
          loops: true,
          newPlan: emptyPlan(basename(root)),
        },
      );
      try {
        await deps.dispatch(root, item.id, d);
      } catch (e) {
        await appendEvent(
          root,
          {
            kind: LOOP_FAILED_KIND,
            actor: "watcher",
            data: {
              loop: d.id,
              at: new Date(now).toISOString(),
              task: item.id,
              error: (e as Error).message,
            },
          },
          deps.ledger,
        );
        deps.log?.(`loop ${d.id}: dispatch failed: ${(e as Error).message}`);
        res.failed.push(d.id);
        continue;
      }
      await appendEvent(
        root,
        {
          kind: LOOP_RUN_KIND,
          actor: "watcher",
          data: {
            loop: d.id,
            at: new Date(now).toISOString(),
            task: item.id,
            schedule: d.schedule,
            ...(d.ship_class === undefined ? {} : { class: d.ship_class }),
            ...(d.model === undefined ? {} : { model: d.model }),
          },
        },
        deps.ledger,
      );
      deps.log?.(`loop ${d.id}: run ${item.id}`);
      res.ran.push(d.id);
    } catch (e) {
      deps.log?.(`loop ${d.id}: ${(e as Error).message}`);
    }
  }
  return res;
}

/** Close the Tasks of runs that reported a quiet `done`, so none waits in review. Returns the Tasks closed. */
export async function settleQuietRuns(
  root: string,
  deps: Pick<LoopPassDeps, "ledger" | "plan" | "log">,
): Promise<string[]> {
  const plan = readPlan(root, deps.plan ?? {});
  if (plan === undefined) return [];
  const records = readLedger(ledgerPath(root, deps.ledger ?? {})).records;
  const closed: string[] = [];
  for (const r of records) {
    if (r.kind !== LOOP_RUN_KIND) continue;
    const task = String(r.data?.task ?? "");
    let status: string | undefined;
    try {
      status = findItem(plan, task).status;
    } catch {
      continue;
    }
    if (status === "done") continue;
    if (runOutcome(records, task) !== "quiet") continue;
    try {
      // The owner's rule for loops is the acceptance: a run that found nothing needs no review.
      const p = await acceptProof(root, task, {
        ...(deps.plan ?? {}),
        out: () => {},
        err: () => {},
        run: false,
      });
      for (const l of p.lines) deps.log?.(`loops: ${task}: ${l}`);
      if (!p.ok) continue;
      await acceptItem(root, task, QUIET_ACCEPTANCE, {
        ...deps.plan,
        acceptedCommit: p.commit ?? NO_BRANCH,
      });
      await moveItem(root, task, "done", deps.plan ?? {});
      closed.push(task);
    } catch (e) {
      deps.log?.(`loops: closing ${task}: ${(e as Error).message}`);
    }
  }
  return closed;
}

// ---------------------------------------------------------------------------
// The real steps, for the watcher

/** Dollars the usage service priced the Tasks' requests at since `sinceIso`; 0 when it cannot be asked. */
export async function usageSpent(
  tasks: string[],
  sinceIso: string,
): Promise<number> {
  const { resolveTarget } = await import("./route.ts");
  const { readUsageByTask, resolveAdminToken, resolvePeriod } = await import(
    "./spend.ts"
  );
  const url = resolveTarget({}).url;
  const token = await resolveAdminToken({});
  const period = resolvePeriod({ since: sinceIso.slice(0, 10) });
  let total = 0;
  for (const t of tasks) {
    const entries = await readUsageByTask(url, t, period, { token });
    for (const e of entries) total += e.costUsd ?? 0;
  }
  return total;
}

/** What a loop runs to start its Task. It names no kind (task P30.SS2.SH5.T4). */
export function loopDispatchArgs(
  task: string,
  root: string,
  d: { ship_class?: string; model?: string },
): string[] {
  return [
    "dispatch",
    task,
    "--root",
    root,
    "--no-window",
    ...(d.ship_class === undefined ? [] : ["--class", d.ship_class]),
    ...(d.model === undefined ? [] : ["--model", d.model]),
  ];
}

/** The watcher's loop steps: usage from StarFleet Command, and `fleetctl dispatch` started detached. */
export function realLoopDeps(log?: (line: string) => void): LoopPassDeps {
  return {
    ...(log === undefined ? {} : { log }),
    spent: usageSpent,
    dispatch: async (root, task, d) => {
      const { spawn } = await import("node:child_process");
      const { selfCommand } = await import("./self-command.ts");
      const [cmd, ...pre] = selfCommand() as [string, ...string[]];
      const argv = [...pre, ...loopDispatchArgs(task, root, d)];
      const child = spawn(cmd, argv, {
        cwd: root,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", (e) => log?.(`loop dispatch ${task}: ${e.message}`));
      child.unref();
    },
    startWorkflow: async (root, runId, d) => {
      const { spawn } = await import("node:child_process");
      const { selfCommand } = await import("./self-command.ts");
      const [cmd, ...pre] = selfCommand() as [string, ...string[]];
      const argv = [
        ...pre,
        "workflow",
        "run",
        d.workflow as string,
        "--root",
        root,
        "--id",
        runId,
        "--loop",
        d.id,
      ];
      if (d.budget_usd !== undefined)
        argv.push("--budget", String(d.budget_usd));
      const child = spawn(cmd, argv, {
        cwd: root,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", (e) => log?.(`loop workflow ${runId}: ${e.message}`));
      child.unref();
    },
  };
}
