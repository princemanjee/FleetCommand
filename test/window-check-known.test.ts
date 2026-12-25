// `fleetctl window check` (task P30.SS2.SH1.T1): the known-faults file. A fault it lists stays red and does not fail
// the run; a new one fails it; a line whose fault is gone fails it until the line is taken out.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Finding,
  heldPasses,
  holdKnown,
  type KnownFault,
  type PageResult,
  renderReport,
  rowVerdict,
} from "../src/window-check.ts";

const finding = (text: string, more: Partial<Finding> = {}): Finding => ({
  rule: "count",
  second: 10,
  part: "view bugs",
  text,
  ...more,
});
const row = (id: string, findings: Finding[]): PageResult => ({
  spec: { id, title: id, go: `fleet-view.go:${id}` },
  captures: [],
  findings,
});
const line = (
  page: string,
  fault: string,
  task = "P30.SS2.SH1.T9",
): KnownFault => ({ page, fault, task });

describe("window check: the known-faults file", () => {
  test("a listed fault stays red, is marked with its Task and does not fail the run", () => {
    const rows = [
      row("bugs", [
        finding("bugs reported: the window says 0, and fleetctl says 2"),
      ]),
    ];
    const held = holdKnown(rows, [
      line("bugs", "^bugs reported: the window says 0"),
    ]);
    expect(heldPasses(held)).toBe(true);
    expect(held.used).toEqual([
      { line: line("bugs", "^bugs reported: the window says 0"), findings: 1 },
    ]);
    expect(rows[0]?.findings[0]?.known).toBe("P30.SS2.SH1.T9");
    expect(rowVerdict(rows[0] as PageResult)).toBe("red");
  });

  test("a fault no line lists fails the run, also on a page that has a listed one", () => {
    const rows = [
      row("bugs", [
        finding("bugs reported: the window says 0, and fleetctl says 2"),
        finding('the page (bugs) shows a raw error: "TypeError"', {
          rule: "raw error",
        }),
      ]),
    ];
    const held = holdKnown(rows, [line("bugs", "^bugs reported")]);
    expect(heldPasses(held)).toBe(false);
    expect(held.fresh).toEqual([
      { page: "bugs", text: 'the page (bugs) shows a raw error: "TypeError"' },
    ]);
  });

  test("a line is for its own page only", () => {
    const rows = [row("map", [finding("bugs reported: the window says 0")])];
    const held = holdKnown(rows, [line("bugs", "^bugs reported")]);
    expect(held.fresh.length).toBe(1);
  });

  test("a listed fault that is gone must be taken out: the run fails until then", () => {
    const held = holdKnown([row("bugs", [])], [line("bugs", "^bugs reported")]);
    expect(heldPasses(held)).toBe(false);
    expect(held.gone).toEqual([line("bugs", "^bugs reported")]);
  });

  test("a line for a page that was not visited is neither used nor gone", () => {
    const held = holdKnown([row("map", [])], [line("bugs", "^bugs reported")]);
    expect(held.gone).toEqual([]);
    expect(heldPasses(held)).toBe(true);
  });

  test("something not proven needs a line too", () => {
    const rows = [
      row("map", [
        finding('1 number with no expected value: "8"', {
          rule: "number",
          level: "unproven",
        }),
      ]),
    ];
    expect(heldPasses(holdKnown(rows, []))).toBe(false);
    const held = holdKnown(rows, [
      line("map", "number with no expected value"),
    ]);
    expect(heldPasses(held)).toBe(true);
    expect(rowVerdict(rows[0] as PageResult)).toBe("not proven");
  });

  test("a fault of the run itself is never excused", () => {
    const rows = [
      row("frame", [
        finding("the picture of Bugs at 10 s was not taken", {
          rule: "missing",
          second: 0,
          part: "run",
        }),
      ]),
    ];
    const held = holdKnown(rows, [line("frame", "the picture")]);
    expect(held.fresh.length).toBe(1);
    expect(heldPasses(held)).toBe(false);
  });

  test("a line without a Task, or with a broken expression, fails the run", () => {
    const held = holdKnown(
      [row("bugs", [])],
      [line("bugs", "x", " "), line("bugs", "([")],
    );
    expect(held.bad.length).toBe(2);
    expect(heldPasses(held)).toBe(false);
  });

  test("the report says every excuse, and what is new and gone", () => {
    const rows = [
      row("bugs", [
        finding("bugs reported: the window says 0, and fleetctl says 2"),
        finding("a new fault"),
      ]),
    ];
    const held = holdKnown(rows, [
      line("bugs", "^bugs reported"),
      line("bugs", "^never seen", "P30.SS2.SH1.T10"),
    ]);
    const html = renderReport({
      at: "2026-12-25T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth: {},
      pages: rows,
      held,
    });
    expect(html).toContain("Known faults");
    expect(html).toContain("known fault, P30.SS2.SH1.T9");
    expect(html).toContain("The run fails:");
    expect(html).toContain("1 finding not in the known-faults file");
    expect(html).toContain("P30.SS2.SH1.T10");
    expect(html).toContain("a new fault");
  });

  test("the file in dev/ is a list of lines, each with a page, a fault and a Task", () => {
    const list = JSON.parse(
      readFileSync(
        join(import.meta.dir, "..", "dev", "window-check-known-faults.json"),
        "utf8",
      ),
    ) as KnownFault[];
    expect(Array.isArray(list)).toBe(true);
    expect(holdKnown([], list).bad).toEqual([]);
  });
});
