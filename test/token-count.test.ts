// Task P20.SS2.SH1.T1: the counter-reset guard and the restored-history flag.
// Run: bun test test/token-count.test.ts
import { expect, test } from "bun:test";
import {
  codexReading,
  deltasOf,
  isZero,
  type Reading,
  sum,
  ZERO_TOKENS,
} from "../src/token-count.ts";

const r = (
  input: number,
  cached: number,
  cacheWrite: number,
  output: number,
): Reading => ({
  input,
  cached,
  cacheWrite,
  output,
});

test("an ordinary feed gives the difference of each reading", () => {
  const d = deltasOf([r(10, 0, 5, 20), r(25, 100, 5, 50), r(25, 100, 9, 50)]);
  expect(d).toEqual([r(10, 0, 5, 20), r(15, 100, 0, 30), r(0, 0, 4, 0)]);
});

test("a reset in the middle never yields a negative or doubled count", () => {
  const feed = [
    r(10, 0, 0, 100),
    r(20, 0, 0, 200),
    r(5, 0, 0, 30),
    r(8, 0, 0, 70),
  ];
  const d = deltasOf(feed);
  // The reset reading adds nothing and becomes the base; the next one counts from it.
  expect(d[2]).toEqual(ZERO_TOKENS);
  expect(d[3]).toEqual(r(3, 0, 0, 40));
  for (const x of d)
    for (const v of Object.values(x)) expect(v).toBeGreaterThanOrEqual(0);
  // 200 output before the reset, 40 after it: the program's own totals, nothing counted twice.
  expect(d.reduce(sum).output).toBe(240);
});

test("a repeated reading adds nothing, so no skip-when-unchanged rule is needed", () => {
  const d = deltasOf([r(10, 0, 0, 5), r(10, 0, 0, 5), r(10, 0, 0, 5)]);
  expect(d.slice(1).every(isZero)).toBe(true);
});

test("a resumed session's first reading adds nothing, the next counts from it", () => {
  const d = deltasOf([r(500, 9000, 0, 800), r(520, 9100, 0, 830)], {
    restored: true,
  });
  expect(d[0]).toEqual(ZERO_TOKENS);
  expect(d[1]).toEqual(r(20, 100, 0, 30));
});

test("a fresh session's first reading counts in full", () => {
  expect(deltasOf([r(7, 0, 0, 3)])[0]).toEqual(r(7, 0, 0, 3));
});

test("Codex input excludes the cached part", () => {
  expect(
    codexReading({
      input_tokens: 1000,
      cached_input_tokens: 800,
      output_tokens: 50,
    }),
  ).toEqual(r(200, 800, 0, 50));
  // A report whose cached part exceeds the input never goes below zero.
  expect(
    codexReading({ input_tokens: 10, cached_input_tokens: 40 }).input,
  ).toBe(0);
});

test("garbage readings are read as zero", () => {
  const d = deltasOf([
    { input: Number.NaN, cached: -4, cacheWrite: 0, output: 3 },
  ]);
  expect(d[0]).toEqual(r(0, 0, 0, 3));
});
