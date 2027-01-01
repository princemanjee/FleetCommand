// Start work NOW where two copies of a plan meet (task P33.SS1.SH2.T2): the mark travels as the authorization does.
import { describe, expect, test } from "bun:test";
import { laterMark, mergePlans } from "../src/plan-merge.ts";
import type { Authorization, Plan, PlanItem } from "../src/plan-store.ts";

const at = (h: number) => `2026-12-31T1${h}:00:00.000Z`;

const planWith = (authorized?: Authorization): Plan => ({
  title: "p",
  project: "p",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: "T1",
      level: "task",
      parent: null,
      title: "t",
      status: "todo",
      desc: "",
      ref: 1,
      after: [],
      ...(authorized === undefined ? {} : { authorized }),
    },
  ],
});

/** The mark both machines end with, whichever of them merges. */
function met(
  base: Authorization | undefined,
  ours: Authorization | undefined,
  theirs: Authorization | undefined,
): Authorization | undefined {
  const one = (o?: Authorization, t?: Authorization) =>
    mergePlans(planWith(base), planWith(o), planWith(t), { machine: "a" });
  const [a, b] = [one(ours, theirs), one(theirs, ours)];
  expect(a.plan.items[0]?.authorized).toEqual(b.plan.items[0]?.authorized);
  return a.plan.items[0]?.authorized;
}

describe("Start work NOW in two copies of a plan", () => {
  const first = true as const;

  test("it reaches a copy that has the earlier press, and one that has none", () => {
    const now = { at: at(2), first };
    expect(met({ at: at(1) }, now, { at: at(1) })).toEqual(now);
    expect(met(undefined, now, undefined)).toEqual(now);
  });

  test("a later take back stands over it, and a later NOW over a take back", () => {
    const back = { at: at(3), off: true as const };
    expect(met({ at: at(1) }, { at: at(2), first }, back)).toEqual(back);
    const again = { at: at(4), first };
    expect(met({ at: at(1) }, again, back)).toEqual(again);
  });

  test("an older build's Director that wrote its word without the mark does not undo it", () => {
    const now = { at: at(2), first };
    const older = { at: at(2), waits: "room for an agent", checked: at(3) };
    expect(met(now, now, older)).toEqual({ ...older, first });
  });

  test("a take back of the same time is never given the mark", () => {
    const back = { at: at(2), off: true as const, checked: at(3) };
    expect(laterMark<Authorization>({ at: at(2), first }, back)).toEqual(back);
  });
});

describe("a Task added elsewhere under a closed Planet", () => {
  const above = (id: string, level: PlanItem["level"]): PlanItem => ({
    id,
    level,
    parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
    title: id,
    status: "backlog",
    desc: "",
  });
  const task = (id: string, more: Partial<PlanItem> = {}): PlanItem => ({
    ...above(id, "task"),
    ref: 1,
    after: [],
    created: at(1),
    ...more,
  });
  /** Planets P1 and P2, with P1 closed or open, and `tasks`. */
  const plan = (closed: boolean, ...tasks: PlanItem[]): Plan => ({
    ...planWith(),
    items: [
      ...["P1", "P2"].flatMap((p) => [
        {
          ...above(p, "epic"),
          ...(closed && p === "P1"
            ? {
                detail: { closed_next: "P2" },
                detail_sources: { closed_next: "recorded" as const },
              }
            : {}),
        },
        above(`${p}.SS1`, "feature"),
        above(`${p}.SS1.SH1`, "sprint"),
      ]),
      ...tasks,
    ],
  });
  const id = "P1.SS1.SH1.T1";
  const merge = (b: Plan | undefined, o: Plan, t: Plan, hour = 5) =>
    mergePlans(b, o, t, { machine: "a", now: at(hour) }).plan;
  const got = (p: Plan, which = id) => p.items.find((i) => i.id === which);

  test("it is kept and marked, whichever machine merges, and a second merge changes nothing", () => {
    const [start, closed] = [plan(false), plan(true)];
    const theirs = plan(false, task(id), task("P2.SS1.SH1.T1", { ref: 2 }));
    const a = merge(start, closed, theirs, 5);
    expect(got(a)?.detail?.closed_exception).toBe("other-machine");
    expect(got(a)?.detail_sources?.closed_exception).toBe("recorded");
    expect(got(a)?.notes).toHaveLength(1);
    expect(got(a)?.notes?.[0]?.text).toContain("P1 is closed for new Tasks");
    expect(got(a, "P2.SS1.SH1.T1")).toEqual(got(theirs, "P2.SS1.SH1.T1"));
    expect(got(theirs)?.detail).toBeUndefined();

    expect(got(merge(start, theirs, closed, 6))).toEqual(got(a));
    expect(merge(start, a, theirs, 7)).toEqual(a);
    expect(merge(theirs, a, theirs, 7)).toEqual(a);
    expect(merge(a, a, a, 7)).toEqual(a);
  });

  test("a Task with no created time gets one note, whenever each machine merges", () => {
    const start = plan(false);
    const closed = plan(true);
    const theirs = plan(false, task(id, { created: undefined }));
    const a = merge(start, closed, theirs, 5);
    const b = merge(start, theirs, closed, 6);
    expect(got(a)?.notes).toHaveLength(1);
    expect(got(b)).toEqual(got(a));
    expect(got(merge(start, a, b, 7))?.notes).toEqual(got(a)?.notes);
  });

  test("it is marked where the Planet was closed before the two parted, and with no common base", () => {
    for (const r of [
      merge(plan(true), plan(true), plan(true, task(id))),
      merge(undefined, plan(true), plan(false, task(id))),
    ])
      expect(got(r)?.detail?.closed_exception).toBe("other-machine");
  });

  test("the mark stays beside what else the Task's detail says", () => {
    const theirs = plan(
      false,
      task(id, {
        detail: { try_checked: "checked" },
        detail_sources: { try_checked: "recorded" },
      }),
    );
    const a = merge(plan(false), plan(true), theirs);
    expect(got(a)?.detail).toEqual({
      try_checked: "checked",
      closed_exception: "other-machine",
    });
    const again = merge(plan(false), theirs, a, 7);
    expect(got(again)).toEqual(got(a));
    expect(again.conflicts).toBeUndefined();
  });

  test("a Task there before the Planet was closed, an exception and a decision are left as they are", () => {
    const had = plan(true, task(id));
    expect(got(merge(plan(false), had, plan(false)))).toEqual(got(had));
    expect(got(merge(plan(false), plan(false), had))).toEqual(got(had));
    const before = plan(false, task(id));
    expect(got(merge(before, had, before))).toEqual(got(had));
    for (const more of [
      { detail: { closed_exception: "crash" } },
      { hold: { kind: "decision", origin: "P1", state: "open" } },
    ] as unknown as Partial<PlanItem>[]) {
      const theirs = plan(false, task(id, more));
      expect(got(merge(plan(false), plan(true), theirs))).toEqual(got(theirs));
    }
  });
});
