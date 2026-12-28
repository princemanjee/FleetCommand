// Who answered a decision on a Task decides whether it waits for the owner (task P30.SS1.SH1.T123): only the owner's
// own answer holds it back; a level below holds nothing back and is named.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hold, Plan, PlanItem } from "../src/plan-store.ts";
import { ownerWait } from "../src/review-hold-back.ts";

const root = mkdtempSync(join(tmpdir(), "fc-hold-back-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const AUTO = "approved by the standing order";

const task: PlanItem = {
  id: "P1.SS1.SH1.T1",
  level: "task",
  parent: "P1.SS1.SH1",
  title: "Build the screen",
  status: "review",
  desc: "",
};

type Answer = NonNullable<Hold["answer"]>;

function decision(
  id: string,
  answer: Partial<Answer> = {},
  hold: Partial<Hold> = {},
): PlanItem {
  return {
    ...task,
    id,
    title: "Which colour?",
    status: "done",
    hold: {
      origin: task.id,
      prompt: "Which colour?",
      options: ["Blue", "Green"],
      reasons: "",
      state: "answered",
      answer: {
        option: "Blue",
        words: "blue",
        at: "2026-01-01T00:00:00Z",
        ...answer,
      },
      ...hold,
    },
  };
}

function why(decisions: PlanItem[], t: PlanItem = task): string | undefined {
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [t, ...decisions],
  };
  return ownerWait({
    root,
    plan,
    task: t,
    bases: [],
    isAutomatic: (words) => words === AUTO,
  });
}

const OWNER = "the owner answered a decision on it";

describe("ownerWait goes by who answered", () => {
  test("the First Mate's answer holds nothing back", () => {
    expect(why([decision("D1", { by: "first-mate" })])).toBeUndefined();
  });

  test("the owner's answer holds the Task back", () => {
    expect(why([decision("D1", { by: "fleet-admiral" })])).toBe(OWNER);
  });

  test("an answer from before `by` was recorded is the owner's", () => {
    expect(why([decision("D1")])).toBe(OWNER);
  });

  test("an automatic approval holds nothing back", () => {
    expect(why([decision("D1", { words: AUTO })])).toBeUndefined();
  });

  test("the owner's words recorded by the First Mate are the owner's", () => {
    expect(why([decision("D1", { by: "first-mate", quoted: true })])).toBe(
      OWNER,
    );
  });

  test("a proof window's answer is no level's, so it still holds back", () => {
    expect(why([decision("D1", { by: "proof" })])).toBeDefined();
  });

  test("the owner's answer counts beside the First Mate's", () => {
    expect(
      why([
        decision("D1", { by: "first-mate" }),
        decision("D2", { by: "fleet-admiral" }),
      ]),
    ).toBe(OWNER);
  });

  test("a question only the owner answers is not settled by another", () => {
    expect(
      why([decision("D1", { by: "first-mate" }, { category: "money" })]),
    ).toBeDefined();
  });

  test("a copy of the owner's answer is the owner's", () => {
    const other = decision(
      "D0",
      { by: "fleet-admiral" },
      { origin: "P1.SS1.SH1.T9" },
    );
    const copy = decision("D1", { by: "first-mate" }, { copyOf: "D0" });
    expect(why([other, copy])).toBe(OWNER);
  });

  test("a copy of the First Mate's answer holds nothing back", () => {
    const other = decision(
      "D0",
      { by: "first-mate" },
      { origin: "P1.SS1.SH1.T9" },
    );
    const copy = decision("D1", { by: "first-mate" }, { copyOf: "D0" });
    expect(why([other, copy])).toBeUndefined();
  });

  test("a copy whose original is not here holds back", () => {
    expect(
      why([decision("D1", { by: "first-mate" }, { copyOf: "D0" })]),
    ).toBeDefined();
  });

  test("another reason names the level that answered, not the owner", () => {
    const t = { ...task, desc: "Never merge into main." };
    expect(why([decision("D1", { by: "first-mate" })], t)).toBe(
      "it never lands on main; the First Mate answered a decision on it",
    );
    expect(
      why([decision("D1", { by: "first-mate" }, { with: "captain" })], t),
    ).toBe("it never lands on main; the Captain answered a decision on it");
  });
});
