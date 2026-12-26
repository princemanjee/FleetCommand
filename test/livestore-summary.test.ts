// Task P30.SS1.SH1.T13: each spacedock's summary record, kept by the watcher from the values it puts.
import { describe, expect, test } from "bun:test";
import { Summaries, type SummaryValue } from "../src/livestore-summary.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const one = (s: Summaries) =>
  (s.changes()[0] as { value?: unknown } | undefined)?.value as SummaryValue;

describe("a spacedock's summary", () => {
  test("counts every item, and rows only the tasks that wait or were finished this week", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) => s.note("tasks", `pc.A.${id}`, v);
    put("plan", { title: "A" });
    put("P1", { id: "P1", level: "epic", status: "doing" });
    put("T1", {
      id: "T1",
      level: "task",
      status: "blocked",
      title: "x".repeat(900),
      history: [{ ts: "a" }, { ts: "b", by: "me" }],
      detail: "long text no list shows",
    });
    put("T2", { id: "T2", status: "done", completed: "2026-12-22T00:00:00Z" });
    put("T3", { id: "T3", status: "done", completed: "2026-11-01T00:00:00Z" });
    expect(s.changes()[0]?.key).toBe("pc.A.summary");
    const v = one(s);
    expect(v.counts).toEqual({
      "epic:doing": 1,
      "task:blocked": 1,
      "task:done": 2,
    });
    expect(v.tasks.map((x) => x.id)).toEqual(["P1", "T1", "T2"]);
    expect(v.tasks[1]?.detail).toBeUndefined();
    expect(v.tasks[1]?.history).toEqual([{ ts: "b" }]);
    expect(String(v.tasks[1]?.title).length).toBe(200);
  });

  test("a task finished or made in the last month keeps its dates, for the Dashboard's charts; an undated one is counted", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) =>
      s.note("tasks", `pc.A.${id}`, { id, title: id, status: "done", ...v });
    put("T1", { completed: "2026-12-10T00:00:00Z", agent: "x" });
    put("T2", { completed: "2026-11-01T00:00:00Z" });
    put("T3", {});
    put("T4", { created: "2026-12-12T00:00:00Z" });
    const v = one(s);
    expect(v.tasks).toEqual([
      {
        id: "T1",
        title: "T1",
        status: "done",
        completed: "2026-12-10T00:00:00Z",
      },
      {
        id: "T4",
        title: "T4",
        status: "done",
        created: "2026-12-12T00:00:00Z",
      },
    ]);
    expect(v.undated).toBe(2); // T3 and T4
  });

  test("a sprint's row says how far its tasks are", () => {
    const s = new Summaries(() => NOW);
    s.note("tasks", "pc.A.S1", { id: "S1", level: "sprint", status: "doing" });
    for (const [id, status] of [
      ["T1", "done"],
      ["T2", "todo"],
    ])
      s.note("tasks", `pc.A.${id}`, {
        id,
        level: "task",
        parent: "S1",
        status,
      });
    expect(one(s).tasks.find((x) => x.id === "S1")?.progress).toEqual({
      done: 1,
      total: 2,
    });
  });

  test("a decision kept in the plan is no Task: not in a Ship's progress, nor in the Tasks counted", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) =>
      s.note("tasks", `pc.A.${id}`, { id, level: "task", parent: "S1", ...v });
    s.note("tasks", "pc.A.S1", { id: "S1", level: "sprint", status: "doing" });
    put("T1", { status: "todo" });
    put("T2", { status: "done" });
    put("T1.D1", { status: "done", held: "answered" });
    put("T1.D2", { status: "todo", held: "open" });
    const v = one(s);
    expect(v.tasks.find((x) => x.id === "S1")?.progress).toEqual({
      done: 1,
      total: 2,
    });
    expect(v.counts).toEqual({
      "decision:done": 1,
      "decision:todo": 1,
      "sprint:doing": 1,
      "task:done": 1,
      "task:todo": 1,
    });
  });

  test("names the open decisions, and an answered one moves to the newest answers", () => {
    const s = new Summaries(() => NOW);
    s.note("decisions", "pc.A.T1.D1", { kind: "hold", state: "open" });
    s.note("decisions", "pc.A.approval-9", {
      kind: "approval",
      status: "pending",
    });
    s.note("decisions", "pc.A.asks-bob", { kind: "asks", open: [{ id: 1 }] });
    s.note("decisions", "pc.A.T2.D1", { kind: "hold", state: "deferred" });
    s.note("decisions", "pc.A.suggest.T1.D1", { options: [{ text: "Yes" }] });
    expect(one(s).open).toEqual(["T1.D1", "T2.D1", "approval-9", "asks-bob"]);
    s.note("decisions", "pc.A.T1.D1", {
      kind: "hold",
      state: "answered",
      answer: { option: "Yes", at: "2026-12-23T11:00:00Z" },
    });
    s.note("decisions", "pc.A.asks-bob", null);
    expect(one(s).open).toEqual(["T2.D1", "approval-9"]);
    expect(one(s).recent).toEqual(["T1.D1"]);
  });

  test("lists an agent while its terminal is live, and no longer once the status is taken off", () => {
    const s = new Summaries(() => NOW);
    const v = { task: "T1", name: "cmd-T1", state: "working", at: "x" };
    s.note("agents", "pc.A.T1", { ...v, live: { status: "working", at: "y" } });
    expect(one(s).agents.T1).toMatchObject({ live: { status: "working" } });
    s.note("agents", "pc.A.T1", v);
    expect(one(s).agents).toEqual({});
    // Asleep with an open report: still listed as waiting, with no live status.
    s.note("agents", "pc.A.T1", { ...v, state: "paused", line: "waiting" });
    expect(one(s).agents.T1).toMatchObject({ state: "paused" });
    expect(one(s).agents.T1?.live).toBeUndefined();
  });

  // Task P30.SS1.SH1.T63: every page has the same Asleep group, with since when.
  test("lists an agent that sleeps with since when, until its Task is done", () => {
    const s = new Summaries(() => NOW);
    const sleptAt = "2026-12-21T14:20:00Z";
    s.note("agents", "pc.A.T1", {
      task: "T1",
      name: "cmd-T1",
      state: "done",
      asleep: true,
      sleptAt,
    });
    expect(one(s).agents.T1).toMatchObject({ asleep: true, sleptAt });
    s.note("tasks", "pc.A.T1", { id: "T1", status: "done", title: "One" });
    expect(one(s).agents).toEqual({});
  });

  test("only a spacedock that moved is put again", () => {
    const s = new Summaries(() => NOW);
    s.note("tasks", "pc.A.T1", { id: "T1", status: "todo" });
    s.note("tasks", "pc.B.T1", { id: "T1", status: "todo" });
    s.sent();
    expect(s.changes()).toEqual([]);
    s.note("spend", "pc._.panel", {});
    s.note("tasks", "pc.B.T1", { id: "T1", status: "doing" });
    expect(s.changes().map((c) => c.key)).toEqual(["pc.B.summary"]);
  });
});
