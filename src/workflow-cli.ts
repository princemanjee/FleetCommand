// `fleetctl workflow run|resume|ls|show|stop` (task P21.SS4.SH1.T2). Starting, resuming or stopping a
// run is for the owner, or the First Mate on his order: from an agent's terminal or isolated copy it is
// refused (`assertNotAgent`, the same rule as loops). `ls` and `show` are for anyone.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ledgerPath, readLedger } from "./ledger.ts";
import { assertNotAgent, type PlanCommandOptions } from "./plan-command.ts";
import { findRepoRoot } from "./plan-store.ts";
import {
  type CallInfo,
  findRun,
  listRuns,
  type RunSummary,
  resumeRun,
  runCalls,
  startRun,
  stopRun,
  type WorkflowDeps,
} from "./workflow-run.ts";
import { workflowRunViews } from "./workflow-views.ts";

export const WORKFLOW_USAGE = `Usage: fleetctl workflow run <file> [--args <json>] [--budget <usd>] [--fresh] [--root DIR] [--json]
       fleetctl workflow resume <run> [--budget <usd>] [--root DIR] [--json]
       fleetctl workflow stop <run> [--root DIR]
       fleetctl workflow ls [--json] [--root DIR]
       fleetctl workflow show <run> [--json] [--root DIR]
       fleetctl workflow view [--json] [--root DIR]   every run with its phases and each call's state, tokens, dollars
  Each agent() call of the script becomes a Task in the standing Workflows Ship and is dispatched with its
  class and model. run waits for the run to end and prints its result. --budget is the run's shield in
  dollars: once its Tasks cost that much the run is held (budget.exceeded) until resume --budget raises it.
  A rerun replays the finished calls of the latest earlier run of the same name (--fresh: none).
  Only the owner, or the First Mate on his order, starts, resumes or stops a run.`;

export type WorkflowCommandOptions = Pick<
  PlanCommandOptions,
  "out" | "err" | "home" | "env" | "callerRole" | "cwd" | "platform"
> & {
  /** Test hooks for the runner (dispatch, usage, berths, the poll interval). */
  deps?: WorkflowDeps;
};

const VALUE_FLAGS = ["args", "budget", "root", "id", "loop"];
const BOOL_FLAGS = ["json", "fresh"];

function money(n: number | undefined): string {
  return n === undefined ? "no budget" : `$${n}`;
}

function oneLine(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s === undefined ? "" : s.length > 160 ? `${s.slice(0, 157)}...` : s;
}

function callLine(c: CallInfo): string {
  const what = c.label ? ` ${c.label}` : "";
  const tail =
    c.status === "done"
      ? `${c.replayed ? "replayed" : "done"}: ${oneLine(c.result)}`
      : c.status === "failed"
        ? `failed: ${c.error ?? ""}`
        : "running";
  return `  call ${c.index + 1}${what}  ${c.task ?? "(no Task)"}  ${tail}`;
}

function printSummary(
  s: RunSummary,
  o: WorkflowCommandOptions,
  json: boolean,
): void {
  if (json) {
    o.out(JSON.stringify(s, null, 2));
    return;
  }
  o.out(
    `workflow run ${s.id} (${s.name}): ${s.status}; dispatched ${s.ran}, replayed ${s.replayed}, spent $${s.spent_usd} of ${money(s.budget_usd)}`,
  );
  for (const c of s.calls) o.out(callLine(c));
  if (s.result !== undefined && s.status === "done")
    o.out(`result: ${oneLine(s.result)}`);
  if (s.error) o.out(`${s.status === "held" ? "held" : "error"}: ${s.error}`);
}

export async function runWorkflowCommand(
  args: string[],
  o: WorkflowCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (BOOL_FLAGS.includes(key)) {
        bools.add(key);
        continue;
      }
      const v = args[++i];
      if (!VALUE_FLAGS.includes(key) || v === undefined) {
        o.err(
          VALUE_FLAGS.includes(key)
            ? `option ${a} needs a value`
            : `unknown option ${a}`,
        );
        o.err(WORKFLOW_USAGE);
        return 1;
      }
      flags.set(key, v);
    } else positional.push(a);
  }
  const verb = positional.shift();
  const cwd = o.cwd ?? process.cwd();
  const json = bools.has("json");
  const platform = (o.platform ?? process.platform) as
    | "win32"
    | "linux"
    | "darwin";
  const guard = () =>
    assertNotAgent("start workflows", cwd, platform, {
      out: o.out,
      err: o.err,
      home: o.home,
      env: o.env,
      callerRole: o.callerRole,
    });
  const budgetFlag = (): number | undefined => {
    const b = flags.get("budget");
    if (b === undefined) return undefined;
    const n = Number(b);
    if (!(n > 0) || !Number.isFinite(n))
      throw new Error("--budget: expected a positive number of dollars");
    return n;
  };
  const deps: WorkflowDeps = {
    ...(o.deps ?? {}),
    log: o.deps?.log ?? ((l) => (json ? o.err(l) : o.out(l))),
  };
  try {
    const root = findRepoRoot(flags.get("root") ?? cwd, { home: o.home });
    if (verb === "run" && positional.length === 1) {
      await guard();
      const file = resolve(cwd, positional[0] as string);
      const source = readFileSync(file, "utf8");
      let runArgs: unknown;
      if (flags.has("args")) {
        try {
          runArgs = JSON.parse(flags.get("args") as string);
        } catch {
          throw new Error("--args: expected JSON");
        }
      }
      const budgetUsd = budgetFlag();
      const id = flags.get("id");
      const loop = flags.get("loop");
      if (!json) o.out(`starting workflow ${file}`);
      const s = await startRun(
        root,
        {
          source,
          ...(runArgs === undefined ? {} : { args: runArgs }),
          ...(budgetUsd === undefined ? {} : { budgetUsd }),
          ...(id === undefined ? {} : { id }),
          ...(loop === undefined ? {} : { loop }),
          fresh: bools.has("fresh"),
        },
        deps,
      );
      printSummary(s, o, json);
      return s.status === "done" ? 0 : 1;
    }
    if (verb === "resume" && positional.length === 1) {
      await guard();
      const budgetUsd = budgetFlag();
      const s = await resumeRun(
        root,
        positional[0] as string,
        budgetUsd === undefined ? {} : { budgetUsd },
        deps,
      );
      printSummary(s, o, json);
      return s.status === "done" ? 0 : 1;
    }
    if (verb === "stop" && positional.length === 1) {
      await guard();
      const id = positional[0] as string;
      const r = await stopRun(root, id, deps);
      o.out(
        r === "stopping"
          ? `stopping ${id}: its runner stops at its next check; Tasks already out keep running, and resume collects them`
          : r === "stopped"
            ? `stopped ${id} (its runner was not running)`
            : `${id} is not running`,
      );
      return 0;
    }
    if (verb === "ls" && positional.length === 0) {
      const runs = listRuns(root, deps);
      if (json) o.out(JSON.stringify(runs, null, 2));
      else if (runs.length === 0) o.out("no workflow runs");
      else
        for (const r of runs)
          o.out(
            `${r.id}  ${r.status}  ${r.name}  ${money(r.budget_usd)}  started ${r.started}${r.loop ? `  loop ${r.loop}` : ""}`,
          );
      return 0;
    }
    if (verb === "view" && positional.length === 0) {
      // What FleetView's Plans page reads: every run with its phases and each call's state, tokens and dollars.
      const views = workflowRunViews(
        readLedger(ledgerPath(root, deps.ledger ?? {})).records,
      );
      if (json) o.out(JSON.stringify(views, null, 2));
      else if (views.length === 0) o.out("no workflow runs");
      else
        for (const r of views) {
          o.out(
            `${r.id}  ${r.status}  ${r.name}  ${r.done}/${r.calls} calls done, ${r.running} running, ${r.failed} failed, ${r.tokens} tokens, $${r.cost_usd}`,
          );
          for (const p of r.phases)
            o.out(
              `  phase ${p.title}: ${p.done} done, ${p.running} running, ${p.failed} failed`,
            );
        }
      return 0;
    }
    if (verb === "show" && positional.length === 1) {
      const run = findRun(root, positional[0] as string, deps);
      const calls = runCalls(root, run.id, deps);
      if (json) o.out(JSON.stringify({ ...run, calls }, null, 2));
      else {
        o.out(`workflow run ${run.id} (${run.name}): ${run.status}`);
        o.out(
          `  started ${run.started}, last change ${run.updated}, budget ${money(run.budget_usd)}${run.loop ? `, loop ${run.loop}` : ""}`,
        );
        o.out(`  args: ${oneLine(run.args)}`);
        for (const c of calls) o.out(callLine(c));
        if (run.result !== undefined) o.out(`result: ${oneLine(run.result)}`);
        if (run.error)
          o.out(`${run.status === "held" ? "held" : "error"}: ${run.error}`);
      }
      return 0;
    }
    o.err(WORKFLOW_USAGE);
    return 1;
  } catch (e) {
    o.err(`fleetctl workflow ${verb ?? ""}: ${(e as Error).message}`);
    return 1;
  }
}
