// What FleetView reads about workflow runs (task P21.SS4.SH1.T3): a run's phases with each call's state, tokens
// and dollars (the Plans page), and a run's dollars and tokens grouped for the Spend page. Pure functions over
// ledger records: `workflow.run`, `workflow.call` (src/workflow-run.ts) and `usage.tokens` (src/token-views.ts).
import type { LedgerRecord } from "./ledger.ts";
import type { SpendBucket } from "./spend.ts";
import { tokensByTask } from "./token-views.ts";
import {
  type CallInfo,
  type RunInfo,
  runCalls,
  runsOf,
  WORKFLOW_CALL_KIND,
  WORKFLOW_RUN_KIND,
} from "./workflow-run.ts";

/** The phase a call without one is listed under. */
export const NO_PHASE = "(no phase)";

export interface CallView extends CallInfo {
  tokens: number;
}

export interface PhaseView {
  title: string;
  /** The phase's detail from the script's meta, when it gave one. */
  detail?: string;
  calls: CallView[];
  running: number;
  done: number;
  failed: number;
}

export interface RunView extends RunInfo {
  /** The script's declared phases in order, then any phase a call named that meta did not. */
  phases: PhaseView[];
  calls: number;
  running: number;
  done: number;
  failed: number;
  tokens: number;
  /** Dollars the run's calls cost, from the calls' own records. */
  cost_usd: number;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Every run in the records, newest first, with its phases and calls. */
export function workflowRunViews(records: readonly LedgerRecord[]): RunView[] {
  const all = [...records];
  const tokens = new Map(tokensByTask(all).map((t) => [t.task, t.total]));
  const declared = new Map<string, { title: string; detail?: string }[]>();
  for (const r of all) {
    if (r.kind !== WORKFLOW_RUN_KIND || !Array.isArray(r.data?.phases))
      continue;
    declared.set(
      String(r.data.id),
      (r.data.phases as unknown[]).flatMap((p) =>
        p && typeof (p as { title?: unknown }).title === "string"
          ? [p as { title: string; detail?: string }]
          : [],
      ),
    );
  }
  return runsOf(all)
    .map((run): RunView => {
      const calls = runCalls("", run.id, {}, all).map(
        (c): CallView => ({
          ...c,
          tokens: c.task === undefined ? 0 : (tokens.get(c.task) ?? 0),
        }),
      );
      const phases: PhaseView[] = [];
      const phaseOf = (title: string, detail?: string): PhaseView => {
        let p = phases.find((x) => x.title === title);
        if (p === undefined) {
          p = {
            title,
            ...(detail === undefined ? {} : { detail }),
            calls: [],
            running: 0,
            done: 0,
            failed: 0,
          };
          phases.push(p);
        }
        return p;
      };
      for (const d of declared.get(run.id) ?? []) phaseOf(d.title, d.detail);
      for (const c of calls) {
        const p = phaseOf(c.phase ?? NO_PHASE);
        p.calls.push(c);
        p[c.status] += 1;
      }
      return {
        ...run,
        phases,
        calls: calls.length,
        running: calls.filter((c) => c.status === "running").length,
        done: calls.filter((c) => c.status === "done").length,
        failed: calls.filter((c) => c.status === "failed").length,
        tokens: calls.reduce((s, c) => s + c.tokens, 0),
        cost_usd: round(calls.reduce((s, c) => s + (c.cost_usd ?? 0), 0)),
      };
    })
    .reverse();
}

/** Task id -> "<run id> <name>" for every call of every run, for grouping Spend by workflow. */
export function workflowOfTasks(
  records: readonly LedgerRecord[],
): Map<string, string> {
  const names = new Map(runsOf([...records]).map((r) => [r.id, r.name]));
  const out = new Map<string, string>();
  for (const r of records) {
    if (r.kind !== WORKFLOW_CALL_KIND) continue;
    const run = String(r.data?.run ?? "");
    const task = r.data?.task;
    if (run !== "" && typeof task === "string")
      out.set(task, `${run} ${names.get(run) ?? ""}`.trim());
  }
  return out;
}

/**
 * The Spend page's "Workflow" grouping: the Task buckets (dollars and requests, from StarFleet Command) summed by
 * the workflow run their Task belongs to; Tasks that belong to no run are left out (the other dimensions show them).
 */
export function workflowBuckets(
  taskBuckets: readonly SpendBucket[],
  taskRun: ReadonlyMap<string, string>,
): SpendBucket[] {
  const out = new Map<string, SpendBucket>();
  for (const b of taskBuckets) {
    const run = taskRun.get(b.id);
    if (run === undefined) continue;
    const g = out.get(run) ?? {
      id: run,
      attributed: true,
      requests: 0,
      input: 0,
      output: 0,
      cost_usd: 0,
      cost_cents: 0,
      local_requests: 0,
      local_tokens: 0,
    };
    g.requests += b.requests;
    g.input += b.input;
    g.output += b.output;
    g.cost_usd = round(g.cost_usd + b.cost_usd);
    g.cost_cents += b.cost_cents;
    g.local_requests += b.local_requests;
    g.local_tokens += b.local_tokens;
    out.set(run, g);
  }
  return [...out.values()].sort((a, b) => b.cost_usd - a.cost_usd);
}
