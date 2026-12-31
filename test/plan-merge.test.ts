// Start work NOW where two copies of a plan meet (task P33.SS1.SH2.T2): the mark travels as the authorization does.
import { describe, expect, test } from "bun:test";
import { laterMark, mergePlans } from "../src/plan-merge.ts";
import type { Authorization, Plan } from "../src/plan-store.ts";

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
