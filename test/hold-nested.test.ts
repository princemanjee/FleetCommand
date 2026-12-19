import { describe, expect, test } from "bun:test";
import { addHold } from "../src/hold.ts";
import type { Plan } from "../src/plan-store.ts";

const labels = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};
const base = { desc: "", status: "todo" as const };

// Task P10.SS1.SH1.T143: a decision got its own nested decision asking the same question.
describe("a decision is not held again", () => {
  const plan: Plan = {
    title: "t",
    project: "p",
    labels,
    items: [
      { id: "P1", level: "epic", parent: null, title: "e", ...base },
      { id: "P1.SS1", level: "feature", parent: "P1", title: "f", ...base },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "s",
        ...base,
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "t",
        ...base,
      },
    ],
  };
  const input = {
    origin: "P1.SS1.SH1.T1",
    prompt: "Publish the docs update?",
    options: [
      { text: "Yes", recommended: true, reason: "a" },
      { text: "No", recommended: false, reason: "b" },
    ],
    reasons: "r",
  };

  test("holding a decision's own id is refused; the plan keeps one question", () => {
    const first = addHold(plan, input);
    expect(first.item.id).toBe("P1.SS1.SH1.T1.D1");
    expect(() =>
      addHold(first.plan, { ...input, origin: first.item.id }),
    ).toThrow("already a decision");
    expect(first.plan.items.filter((i) => i.hold !== undefined)).toHaveLength(
      1,
    );
  });

  test("a task itself can still be given a further decision", () => {
    const first = addHold(plan, input);
    expect(addHold(first.plan, input).item.id).toBe("P1.SS1.SH1.T1.D2");
  });
});
