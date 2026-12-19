import { describe, expect, test } from "bun:test";
import { DOCS_PROMPT } from "../src/docs-publish.ts";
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

// Task P10.SS1.SH1.T143: the docs-publish question exists once across the plan, not once per task.
describe("the docs update question is asked once", () => {
  const mk = (id: string): Plan["items"][number] => ({
    id,
    level: "task",
    parent: "P1.SS1.SH1",
    title: id,
    ...base,
  });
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
      mk("P1.SS1.SH1.T1"),
      mk("P1.SS1.SH1.T2"),
    ],
  };
  const docs = (origin: string, source?: string) => ({
    origin,
    prompt: DOCS_PROMPT,
    options: [
      { text: "Publish", recommended: true, reason: "a" },
      { text: "Not now", recommended: false, reason: "b" },
    ],
    reasons: "r",
    ...(source === undefined ? {} : { source }),
  });

  test("asking it on another task while one is open is refused", () => {
    const first = addHold(plan, docs("P1.SS1.SH1.T1"));
    expect(() => addHold(first.plan, docs("P1.SS1.SH1.T2"))).toThrow(
      "already asks the docs update question",
    );
  });

  test("once it is answered it may be asked again", () => {
    const first = addHold(plan, docs("P1.SS1.SH1.T1"));
    const answered = {
      ...first.plan,
      items: first.plan.items.map((i) =>
        i.id === first.item.id && i.hold
          ? { ...i, hold: { ...i.hold, state: "answered" as const } }
          : i,
      ),
    };
    expect(addHold(answered, docs("P1.SS1.SH1.T2")).item.hold?.origin).toBe(
      "P1.SS1.SH1.T2",
    );
  });
});
