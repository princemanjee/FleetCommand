import { expect, test } from "bun:test";
import {
  halves,
  parseCounts,
  runSplitting,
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

test("halves splits a crashed group in two and cannot split one file", () => {
  expect(halves(["a", "b", "c", "d"])).toEqual([
    ["a", "b"],
    ["c", "d"],
  ]);
  expect(halves(["a", "b", "c"])).toEqual([["a", "b"], ["c"]]);
  expect(halves(["a"])).toBeNull();
});

test("runSplitting keeps a clean run whole and never reruns failing tests", async () => {
  const calls: string[][] = [];
  const clean = await runSplitting(["a", "b"], async (files) => {
    calls.push(files);
    return { files, exitCode: 0, counts: { pass: 4, fail: 0, skip: 1 } };
  });
  expect(calls).toEqual([["a", "b"]]);
  expect(clean.counts).toEqual({ pass: 4, fail: 0, skip: 1 });

  calls.length = 0;
  const failing = await runSplitting(["a", "b"], async (files) => {
    calls.push(files);
    return { files, exitCode: 1, counts: { pass: 1, fail: 2, skip: 0 } };
  });
  expect(calls).toHaveLength(1);
  expect(failing.exitCode).toBe(1);
});

test("runSplitting reruns a crashed group as halves and adds the totals up", async () => {
  const calls: string[][] = [];
  const r = await runSplitting(["a", "b", "c", "d"], async (files) => {
    calls.push(files);
    if (files.length > 2) return { files, exitCode: 3, counts: null };
    return {
      files,
      exitCode: 0,
      counts: { pass: files.length, fail: 0, skip: 0 },
    };
  });
  expect(calls).toEqual([
    ["a", "b", "c", "d"],
    ["a", "b"],
    ["c", "d"],
  ]);
  expect(r.counts).toEqual({ pass: 4, fail: 0, skip: 0 });
  expect(r.exitCode).toBe(0);
  expect(r.splits).toBe(1);
  expect(r.crashedFiles).toEqual([]);
  expect(summarize([r]).ok).toBe(true);
  expect(summarize([r]).notes[0]).toContain("split");
});

test("runSplitting splits down to a single file that crashes on its own and names it", async () => {
  const r = await runSplitting(["a", "bad", "c"], async (files) => {
    if (files.includes("bad")) return { files, exitCode: 3, counts: null };
    return {
      files,
      exitCode: 0,
      counts: { pass: files.length, fail: 0, skip: 0 },
    };
  });
  expect(r.crashedFiles).toEqual(["bad"]);
  expect(r.counts).toEqual({ pass: 2, fail: 0, skip: 0 });
  const s = summarize([r]);
  expect(s.ok).toBe(false);
  expect(s.problems.join("\n")).toContain("bad");
  expect(s.problems.join("\n")).toContain("on its own");
});
