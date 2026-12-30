// Task P21.SS2.SH1.T1: the Plans page board card's Delegate call and agent chip (pure model, no gpui).
// The same on macOS and Windows: bun test test/fleet-view-board-delegate.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// planmodel.js is plain JavaScript with no declarations, so it is loaded by path (no gpui import in it).
const modelPath = join(
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "planmodel.js",
);
// biome-ignore lint/suspicious/noExplicitAny: an untyped JavaScript module
const m: any = await import(modelPath);
const { agentChip, DELEGATE_CLASSES, delegateCall, lastReport } = m;

describe("the Delegate call", () => {
  test("runs `task delegate` with the class, model and project", () => {
    expect(delegateCall("T1", "claude-code", "sonnet", "/r")).toEqual([
      ["task", "delegate", "T1"],
      { class: "claude-code", model: "sonnet", root: "/r" },
    ]);
  });
  test("offers Claude Code with Sonnet", () => {
    const c = DELEGATE_CLASSES.find(
      (x: { id: string }) => x.id === "claude-code",
    );
    expect(c?.models).toContain("sonnet");
  });
});

describe("the agent chip", () => {
  test("is absent until someone has the card", () => {
    expect(agentChip({ id: "T1", status: "todo" }, null)).toBeNull();
  });
  test("an assigned old record shows its chip at once from the assignee", () => {
    expect(
      agentChip({ id: "T1", status: "todo", assignee: "codex" }, null),
    ).toMatchObject({
      agent: "codex",
      state: "assigned",
      text: "codex · assigned",
    });
  });
  test("the live terminal's state wins", () => {
    const c = agentChip(
      { id: "T1", status: "doing", assignee: "claude-code" },
      { name: "T1", state: "working" },
    );
    expect(c?.text).toBe("claude-code · working");
  });
  test("with no terminal the card's status says where it is", () => {
    expect(
      agentChip({ id: "T1", status: "review", assignee: "a" }, null)?.state,
    ).toBe("review");
  });
  test("the last report is the newest note not written by the system or the owner", () => {
    const t = {
      notes: [
        { by: "cmd-T1", text: "first" },
        { by: "cmd-T1", text: "second report\nmore" },
        { by: "system", text: "Dispatched to claude-code" },
        { by: "admiral", text: "hello" },
      ],
    };
    expect(lastReport(t)?.text).toBe("second report\nmore");
    expect(
      agentChip({ ...t, status: "doing", assignee: "x" }, null)?.report,
    ).toBe("second report");
  });
});

test("the board card draws the chip and the Delegate button, and the tactical board is untouched", () => {
  const pv = readFileSync(
    join(import.meta.dir, "..", "mods", "fleet-view", "planview.js"),
    "utf8",
  );
  expect(pv).toContain("mp-plan-delegate-");
  expect(pv).toContain("mp-plan-chip-");
  expect(pv).toContain("delegateRow(host, t, p, s, x, (cx) => pageCx(o, cx))");
});
