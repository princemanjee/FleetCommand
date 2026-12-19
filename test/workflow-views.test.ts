// Task P21.SS4.SH1.T3: the workflow run view (phases, calls, tokens, dollars) and the Spend page's Workflow grouping.
import { describe, expect, test } from "bun:test";
import type { LedgerRecord } from "../src/ledger.ts";
import type { SpendBucket } from "../src/spend.ts";
import {
  workflowBuckets,
  workflowOfTasks,
  workflowRunViews,
} from "../src/workflow-views.ts";
// @ts-expect-error plain JS module of the FleetView mod
import { workflowRows } from "../mods/fleet-view/planmodel.js";

let n = 0;
const rec = (
  kind: string,
  data: Record<string, unknown>,
  ts = `2026-12-19T10:00:${String(n++).padStart(2, "0")}Z`,
): LedgerRecord => ({ kind, ts, actor: "workflow", data }) as LedgerRecord;
const tok = (task: string, input: number, output: number) =>
  rec("usage.tokens", {
    task,
    class: "claude-code",
    input,
    output,
    cached: 0,
    cacheWrite: 0,
  });

const records = [
  rec("workflow.run", {
    id: "wf-1",
    name: "review",
    status: "running",
    phases: [{ title: "Read" }, { title: "Judge" }],
  }),
  rec("workflow.call", {
    run: "wf-1",
    index: 0,
    key: "a",
    task: "P1.T1",
    status: "running",
    phase: "Read",
    label: "read-a",
  }),
  rec("workflow.call", {
    run: "wf-1",
    index: 0,
    key: "a",
    task: "P1.T1",
    status: "done",
    phase: "Read",
    label: "read-a",
    cost_usd: 0.25,
  }),
  rec("workflow.call", {
    run: "wf-1",
    index: 1,
    key: "b",
    task: "P1.T2",
    status: "running",
    phase: "Judge",
    label: "judge",
  }),
  tok("P1.T1", 100, 50),
  tok("P1.T2", 10, 5),
  rec("workflow.run", { id: "wf-0", name: "old", status: "done" }),
];

describe("workflowRunViews", () => {
  test("lists a run's declared phases with each call's state and tokens", () => {
    const run = workflowRunViews(records).find((r) => r.id === "wf-1");
    expect(run?.id).toBe("wf-1");
    expect(run?.phases.map((p) => p.title)).toEqual(["Read", "Judge"]);
    expect(run?.phases[0]?.calls[0]).toMatchObject({
      status: "done",
      tokens: 150,
      cost_usd: 0.25,
    });
    expect(run?.phases[1]?.calls[0]).toMatchObject({
      status: "running",
      tokens: 15,
    });
    expect(run).toMatchObject({
      calls: 2,
      done: 1,
      running: 1,
      failed: 0,
      tokens: 165,
      cost_usd: 0.25,
    });
  });
  test("a call whose phase meta did not declare gets its own phase; a run with no calls has none", () => {
    const views = workflowRunViews([
      rec("workflow.run", { id: "wf-2", name: "x", status: "running" }),
      rec("workflow.call", {
        run: "wf-2",
        index: 0,
        key: "k",
        status: "running",
      }),
    ]);
    expect(views[0]?.phases.map((p) => p.title)).toEqual(["(no phase)"]);
    expect(
      workflowRunViews([
        rec("workflow.run", { id: "wf-3", name: "y", status: "done" }),
      ])[0]?.phases,
    ).toEqual([]);
  });
});

describe("workflow spend grouping", () => {
  const b = (id: string, cost: number): SpendBucket => ({
    id,
    attributed: true,
    requests: 1,
    input: 100,
    output: 50,
    cost_usd: cost,
    cost_cents: cost * 100,
    local_requests: 0,
    local_tokens: 0,
  });
  test("sums the Task buckets of a run and leaves other Tasks out", () => {
    const g = workflowBuckets(
      [b("P1.T1", 0.5), b("P1.T2", 0.25), b("P9.T9", 3)],
      workflowOfTasks(records),
    );
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({
      id: "wf-1 review",
      cost_usd: 0.75,
      requests: 2,
      input: 200,
      output: 100,
    });
  });
});

describe("workflowRows (Plans page)", () => {
  test("a running run shows its phases and calls; a finished one only on open", () => {
    const runs = workflowRunViews(records);
    const rows = workflowRows(runs);
    expect(rows.map((r: { kind: string }) => r.kind)).toEqual([
      "run",
      "run",
      "phase",
      "call",
      "phase",
      "call",
    ]);
    expect(rows[3].text).toContain("read-a");
    expect(rows[3].text).toContain("done");
    expect(rows[5].text).toContain("running");
    expect(workflowRows(runs, new Set(["wf-0"])).length).toBe(rows.length);
  });
});
