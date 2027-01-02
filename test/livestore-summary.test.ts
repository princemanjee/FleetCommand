// Task P30.SS1.SH1.T13: each spacedock's summary record, kept by the watcher from the values it puts.
import { describe, expect, test } from "bun:test";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import { Summaries, type SummaryValue } from "../src/livestore-summary.ts";
import { clientOf, FakeStore } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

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
    expect(s.changes().map((c) => c.key)).toEqual([
      "pc.B.summary",
      "pc.B.rows",
      "pc.B.head",
    ]);
  });

  test("every Planet and Station says how far it is, a finished one with no row too", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) =>
      s.note("tasks", `pc.A.${id}`, { id, ...v });
    put("P1", { level: "epic", status: "done" });
    put("P1.SS1", { level: "feature", parent: "P1", status: "doing" });
    put("P2", { level: "epic", status: "todo" });
    put("S1", { level: "sprint", parent: "P1.SS1", status: "doing" });
    put("T1", { parent: "S1", status: "done" });
    put("T2", { level: "task", parent: "S1", status: "todo" });
    put("D1", { level: "task", parent: "S1", status: "done", held: "x" });
    put("I1", { level: "item", parent: "T1", status: "done" });
    expect(one(s).progress).toEqual({
      P1: { done: 1, total: 2 },
      "P1.SS1": { done: 1, total: 2 },
      P2: { done: 0, total: 0 },
    });
  });

  test("says how many Tasks were made and finished on each of the last 30 days", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) =>
      s.note("tasks", `pc.A.${id}`, { id, status: "done", ...v });
    const today = "2026-12-23T10:00:00Z";
    const first = "2026-11-24T10:00:00Z"; // 29 days before today
    const before = "2026-11-23T10:00:00Z";
    put("T1", { created: first, completed: today });
    put("T2", { created: today, status: "todo", completed: today });
    put("T3", { created: before, completed: before });
    put("D1", { created: today, completed: today, held: "x" });
    put("S1", { level: "sprint", created: today, completed: today });
    expect(one(s).perDay).toEqual({
      "2026-11-24": { made: 1, done: 0 },
      "2026-12-23": { made: 1, done: 1 },
    });
  });

  test("names the newest 12 finished Tasks, newest first", () => {
    const s = new Summaries(() => NOW);
    const put = (id: string, v: object) =>
      s.note("tasks", `pc.A.${id}`, { id, status: "done", ...v });
    for (let d = 1; d <= 14; d++)
      put(`T${d}`, {
        completed: `2026-10-${String(d).padStart(2, "0")}T00:00:00Z`,
      });
    put("undated", {});
    put("S1", { level: "sprint", completed: "2026-12-01T00:00:00Z" });
    put("D1", { held: "x", completed: "2026-12-01T00:00:00Z" });
    expect(one(s).newest).toEqual(
      [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((d) => `T${d}`),
    );
  });

  test("of a plan as large as the owner's, read from the store: every count, every number, and few bytes", async () => {
    const plan = madeUpPlan("Made", 3578, NOW);
    const s = new Summaries(() => NOW);
    const live = new FakeStore();
    for (const x of plan.items) {
      s.note("tasks", `pc.Made.${x.id}`, x);
      live.put("tasks", `pc.Made.${x.id}`, x);
    }
    for (const c of s.changes())
      if (c.op === "put") live.put(c.bucket, c.key, c.value);
    const values = new store.LiveValues();
    await clientOf(live, values).pollOne([
      { bucket: "spacedocks", filter: "*.*.summary" },
    ]);
    const v = values.get("spacedocks", "pc.Made.summary") as SummaryValue;

    // A made-up id begins with its Planet's and Station's, so this counts them another way.
    const tasks = plan.items.filter((x) => x.level === "task");
    const heads = plan.items.filter(
      (x) => x.level === "epic" || x.level === "feature",
    );
    expect(heads.length).toBeGreaterThan(180);
    expect(v.progress).toEqual(
      Object.fromEntries(
        heads.map((h) => {
          const under = tasks.filter((t) =>
            String(t.id).startsWith(`${h.id}.`),
          );
          const done = under.filter((t) => t.status === "done").length;
          return [String(h.id), { done, total: under.length }];
        }),
      ),
    );
    const rows = v.tasks.filter((x) => x.level === "task");
    expect(rows.length).toBeGreaterThan(3000);
    // Each row says its Task's `ref` as `num`, and none as `ref`: a page would show that one by itself.
    const refs = new Map(tasks.map((t) => [t.id, t.ref]));
    expect(rows.filter((x) => x.num !== refs.get(x.id))).toEqual([]);
    expect(v.tasks.filter((x) => "ref" in x)).toEqual([]);
    expect(v.newest).toEqual(
      tasks
        .filter((t) => t.status === "done")
        .slice(-12)
        .reverse()
        .map((t) => String(t.id)),
    );

    expect(live.sent).toEqual(["$KV.spacedocks.pc.Made.summary"]);
    const bytes = (o: unknown) => Buffer.byteLength(JSON.stringify(o));
    // The new numbers are small beside the rows, and the summary beside the plan it is of.
    expect(bytes([v.progress, v.perDay, v.newest])).toBeLessThan(20_000);
    expect(bytes(v)).toBeLessThan(bytes(plan) / 5);
  });
});
