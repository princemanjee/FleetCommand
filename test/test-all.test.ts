import { expect, test } from "bun:test";
import {
  parseCounts,
  shouldRetry,
  splitGroups,
  summarize,
} from "../scripts/test-all.ts";

test("splitGroups keeps every file once, in order, in near-equal groups", () => {
  const files = Array.from({ length: 10 }, (_, i) => `f${i}`);
  const groups = splitGroups(files, 4);
  expect(groups.map((g) => g.length)).toEqual([3, 3, 2, 2]);
  expect(groups.flat()).toEqual(files);
  expect(splitGroups(["a"], 4)).toEqual([["a"]]);
});

test("parseCounts reads Bun's summary and returns null without one", () => {
  const out = "\n 12 pass\n 1 skip\n 2 fail\nRan 15 tests across 3 files.\n";
  expect(parseCounts(out)).toEqual({ pass: 12, skip: 1, fail: 2 });
  expect(parseCounts("panic(main thread): Segmentation fault")).toBeNull();
});

test("summarize adds groups up and fails on a failing or crashed group", () => {
  const ok = {
    files: ["a"],
    exitCode: 0,
    counts: { pass: 3, fail: 0, skip: 1 },
  };
  const good = summarize([ok, ok]);
  expect(good.ok).toBe(true);
  expect(good.line).toContain("6 pass, 2 skip, 0 fail");

  const failing = {
    files: ["b"],
    exitCode: 1,
    counts: { pass: 1, fail: 1, skip: 0 },
  };
  const crashed = { files: ["c", "d"], exitCode: 3, counts: null };
  const bad = summarize([ok, failing, crashed]);
  expect(bad.ok).toBe(false);
  expect(bad.problems).toHaveLength(2);
  expect(bad.problems[0]).toContain("group 2 of 3");
  expect(bad.problems[1]).toContain("c d");
  expect(bad.problems[1]).toContain("crashed");
});

test("only a crashed group (no totals) is run again, and only twice", () => {
  const crashed = { files: ["a"], exitCode: 3, counts: null };
  const failing = {
    files: ["a"],
    exitCode: 1,
    counts: { pass: 1, fail: 1, skip: 0 },
  };
  expect(shouldRetry(crashed, 0)).toBe(true);
  expect(shouldRetry(crashed, 2)).toBe(false);
  expect(shouldRetry(failing, 0)).toBe(false);
  const rerun = summarize([
    {
      ...crashed,
      counts: { pass: 2, fail: 0, skip: 0 },
      exitCode: 0,
      retries: 1,
    },
  ]);
  expect(rerun.ok).toBe(true);
  expect(rerun.notes[0]).toContain("run again 1 time");
});
