// A reused process number is no parent (task P30.SS2.SH1.T22): Windows keeps the parent number of a child after the
// parent ended and gives the number out again, so a `bun test` that got it was taken for the test above herdr-core.
import { expect, test } from "bun:test";
import { testAbove } from "../src/test-guard.ts";

// 95320 is a bun test that started at 170; herdr-core (200) names it as parent, but it started at 30 (before it).
const tree = () =>
  new Map([
    [300, 200], // fleetctl
    [200, 95320], // herdr-core
    [95320, 1],
    [1, 0],
  ]);
const lines = () => new Map([[95320, "bun test ./plan-share.test.ts"]]);

test("a parent that started after its child is no parent: the walk stops there", () => {
  const starts = new Map<number, bigint>([
    [300, 210n],
    [200, 30n],
    [95320, 170n],
  ]);
  expect(testAbove(300, tree, lines, (p) => starts.get(p))).toBeNull();
});

test("a real test above, with true start times, is still found", () => {
  const starts = new Map<number, bigint>([
    [300, 210n],
    [200, 180n],
    [95320, 170n],
  ]);
  expect(testAbove(300, tree, lines, (p) => starts.get(p))).toBe(
    "./plan-share.test.ts",
  );
});

test("a start time that cannot be read keeps the parent", () => {
  expect(testAbove(300, tree, lines, () => undefined)).toBe(
    "./plan-share.test.ts",
  );
});
