// `fleetctl window check` (task P30.SS2.SH1.T1): the known-faults file. A line names one page, one place, one exact
// text and an open Task that exists. The fault it names stays red and does not fail the run; anything else fails it.
// No pattern and no blanket: the second review showed a pattern line excuse a raw error and a wrong count.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Finding,
  heldPasses,
  holdKnown,
  type KnownFault,
  knownFaultsGrew,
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
const ZERO = "bugs reported: the window says 0, and fleetctl says 2";
const line = (
  page: string,
  text: string,
  more: Partial<KnownFault> = {},
): KnownFault => ({
  page,
  part: "view bugs",
  text,
  task: "P30.SS2.SH2.T2",
  ...more,
});
/** The plan's Tasks and their status. */
const plan = { "P30.SS2.SH2.T2": "backlog", "P30.SS2.SH9.T1": "done" };

describe("window check: the known-faults file", () => {
  test("a listed fault stays red, is marked with its Task and does not fail the run", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], plan);
    expect(heldPasses(held)).toBe(true);
    expect(held.used).toEqual([{ line: line("bugs", ZERO), findings: 1 }]);
    expect(rows[0]?.findings[0]?.known).toBe("P30.SS2.SH2.T2");
    expect(rowVerdict(rows[0] as PageResult)).toBe("red");
  });

  test("the text is held word for word: a pattern, a beginning or a dot excuses nothing", () => {
    for (const text of [
      "^bugs reported",
      "bugs reported: the window says 0",
      ".",
      ".*",
      "bugs reported: the window says ., and fleetctl says 2",
    ]) {
      const rows = [row("bugs", [finding(ZERO)])];
      const held = holdKnown(rows, [line("bugs", text)], plan);
      expect(held.fresh).toEqual([
        { page: "bugs", part: "view bugs", text: ZERO },
      ]);
      expect(rows[0]?.findings[0]?.known).toBeUndefined();
      expect(heldPasses(held)).toBe(false);
    }
  });

  test("a line is for its own page and its own place only", () => {
    const rows = [row("tokens", [finding(ZERO)])];
    expect(holdKnown(rows, [line("bugs", ZERO)], plan).fresh.length).toBe(1);
    const side = [row("bugs", [finding(ZERO, { part: "sidebar bugs" })])];
    expect(holdKnown(side, [line("bugs", ZERO)], plan).fresh.length).toBe(1);
  });

  test("a fault no line lists fails the run, also on a page that has a listed one", () => {
    const raw = 'the page (bugs) shows a raw error: "TypeError"';
    const rows = [row("bugs", [finding(ZERO), finding(raw)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], plan);
    expect(held.fresh).toEqual([
      { page: "bugs", part: "view bugs", text: raw },
    ]);
    expect(heldPasses(held)).toBe(false);
  });

  test("a listed fault that is gone must be taken out; not so for a page that was not visited", () => {
    const held = holdKnown([row("bugs", [])], [line("bugs", ZERO)], plan);
    expect(held.gone).toEqual([line("bugs", ZERO)]);
    expect(heldPasses(held)).toBe(false);
    const other = holdKnown([row("tokens", [])], [line("bugs", ZERO)], plan);
    expect(other.gone).toEqual([]);
    expect(heldPasses(other)).toBe(true);
  });

  test("something not proven is never excused: it is counted, and fails the run", () => {
    const text =
      '2 numbers in the page (bugs) with no expected value: "7", "4"';
    const rows = [row("bugs", [finding(text, { level: "unproven" })])];
    const held = holdKnown(rows, [line("bugs", text)], plan);
    expect(held.unproven).toEqual([{ page: "bugs", part: "view bugs", text }]);
    expect(held.fresh).toEqual([]);
    expect(rows[0]?.findings[0]?.known).toBeUndefined();
    expect(held.bad).toEqual([
      `${JSON.stringify(line("bugs", text))}: this is something not proven, not a fault: it cannot be excused`,
    ]);
    expect(heldPasses(held)).toBe(false);
    expect(rowVerdict(rows[0] as PageResult)).toBe("not proven");
  });

  test("a fault of the run itself is never excused", () => {
    const text = "the picture after 10 seconds was not taken";
    const rows = [row("bugs", [finding(text, { part: "run" })])];
    const held = holdKnown(rows, [line("bugs", text, { part: "run" })], plan);
    expect(held.fresh.length).toBe(1);
    expect(heldPasses(held)).toBe(false);
  });

  test("a line needs a page, a place, a text and a Task; the Task must be in the plan and open", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const none = { ...line("bugs", ZERO), task: " " };
    const unknown = line("bugs", ZERO, { task: "P99.SS1.SH1.T1" });
    const closed = line("bugs", ZERO, { task: "P30.SS2.SH9.T1" });
    const place = { page: "bugs", text: ZERO, task: "P30.SS2.SH2.T2" };
    const held = holdKnown(
      rows,
      [none, unknown, closed, place as unknown as KnownFault],
      plan,
    );
    expect(held.bad).toEqual([
      `${JSON.stringify(none)}: a line needs a page, a place, a text and a Task`,
      `${JSON.stringify(unknown)}: the plan has no Task P99.SS1.SH1.T1`,
      `${JSON.stringify(closed)}: the Task P30.SS2.SH9.T1 is done: a closed Task excuses nothing`,
      `${JSON.stringify(place)}: a line needs a page, a place, a text and a Task`,
    ]);
    expect(held.fresh.length).toBe(1);
  });

  test("with no plan to look in, no line can be used", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], undefined);
    expect(held.bad).toEqual([
      `${JSON.stringify(line("bugs", ZERO))}: the plan could not be read, so the Task could not be looked up`,
    ]);
    expect(held.fresh.length).toBe(1);
  });

  test("a fault of the frame is named once, without the pages it was seen on", () => {
    const text =
      "agents waiting for orders: the window says 2, and the made-up fleet has 1";
    const rows = [
      row("frame", [
        finding(text, { part: "status", on: "on 3 of 37 pages: A, B, C" }),
      ]),
    ];
    const listed = line("frame", text, { part: "status" });
    expect(heldPasses(holdKnown(rows, [listed], plan))).toBe(true);
  });

  test("the report says every excuse, what is new and gone, and what is not proven", () => {
    const open = '1 number in the page (bugs) with no expected value: "7"';
    const rows = [
      row("bugs", [finding(ZERO), finding(open, { level: "unproven" })]),
      row("tokens", [
        finding("secrets: the window says 0", { part: "view secrets" }),
      ]),
    ];
    const held = holdKnown(
      rows,
      [line("bugs", ZERO), line("bugs", "a fault that is gone")],
      plan,
    );
    const html = renderReport({
      at: "2026-12-25T12:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth: {},
      pages: rows,
      held,
    });
    expect(html).toContain("known fault, P30.SS2.SH2.T2");
    expect(html).toContain("The run fails");
    expect(html).toContain("a fault that is gone");
    expect(html).toContain("secrets: the window says 0");
    expect(html).toContain("Not proven");
  });
});

describe("window check: the known-faults file may not grow", () => {
  const main = [line("bugs", ZERO)];
  test("the same lines, or fewer, are fine", () => {
    expect(knownFaultsGrew(main, main)).toEqual([]);
    expect(knownFaultsGrew([], main)).toEqual([]);
  });
  test("a new line, a changed text, another page, place or Task is refused", () => {
    const more = [
      line("bugs", ZERO),
      line("bugs", "another fault"),
      line("tokens", ZERO),
      line("bugs", ZERO, { part: "sidebar bugs" }),
      line("bugs", ZERO, { task: "P30.SS2.SH2.T1" }),
    ];
    expect(knownFaultsGrew(more, main)).toEqual(more.slice(1));
  });

  const file = join(
    import.meta.dir,
    "..",
    "dev",
    "window-check-known-faults.json",
  );
  const mine = JSON.parse(readFileSync(file, "utf8")) as KnownFault[];
  test("the file in dev/ is a list of lines, each with a page, a place, an exact text and a Task", () => {
    expect(Array.isArray(mine)).toBe(true);
    for (const l of mine) {
      expect(Object.keys(l).sort()).toEqual(["page", "part", "task", "text"]);
      expect(l.task).toMatch(/^P\d+(\.[A-Z]+\d+)+$/);
      expect(l.text.length).toBeGreaterThan(10);
      // Something not proven is not a fault.
      expect(l.text).not.toMatch(/with no expected value/);
    }
    expect(new Set(mine.map((l) => JSON.stringify(l))).size).toBe(mine.length);
  });
  test("the file in dev/ has no line that main's file does not have", () => {
    // Main's file, as git has it. Before the file is on main at all (this Task lands it) there is nothing to compare.
    const got = spawnSync(
      "git",
      ["show", "origin/main:dev/window-check-known-faults.json"],
      { cwd: join(import.meta.dir, ".."), encoding: "utf8" },
    );
    if (got.status !== 0) return;
    const theirs = JSON.parse(got.stdout) as KnownFault[];
    expect(knownFaultsGrew(mine, theirs)).toEqual([]);
  });
});
