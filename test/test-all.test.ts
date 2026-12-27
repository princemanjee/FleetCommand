import { expect, test } from "bun:test";
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  chanceFile,
  failuresByFile,
  GROUP_COUNT,
  GROUP_LIMIT_MINUTES,
  groupLimitMs,
  halves,
  noteChance,
  PARALLEL,
  parallelFrom,
  parseCounts,
  processActivity,
  readUntil,
  RUN_AGAIN_MAX,
  runAgain,
  runCommandGroup,
  runPool,
  runSplitting,
  sliceFiles,
  STALL_MINUTES,
  splitGroups,
  stallMsFrom,
  stallWatch,
  strayProblems,
  summarize,
  TIMEOUT_MS,
  untrackedFiles,
} from "../scripts/test-all.ts";
import { DEFAULT_CHECK_TIMEOUT_MS } from "../src/merge-guard.ts";
import { scratchDir } from "../src/scratch.ts";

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

test("runSplitting keeps a clean run whole and leaves failing tests to runAgain", async () => {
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

// Task P2.SS1.SH1.T42: a test once left "\\private\\var\\folders\\...\\init-test" in the Mac checkout, and the
// stray file later stopped bun run pages:publish. A run that leaves a new untracked file now fails, naming it.
test("a file the test run left in the repository is a problem; one there before is not", () => {
  expect(strayProblems(["old.txt"], ["old.txt"])).toEqual([]);
  const p = strayProblems(
    ["old.txt"],
    ["old.txt", "\\private\\var\\x\\init-test"],
  );
  expect(p).toHaveLength(1);
  expect(p[0]).toContain("init-test");
  expect(p[0]).toContain("outside its temporary folder");
});

test("untrackedFiles lists untracked files only, and null outside git", () => {
  const dir = scratchDir("test-all-untracked-");
  try {
    expect(untrackedFiles(dir)).toBeNull();
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(0);
    expect(untrackedFiles(dir)).toEqual([]);
    writeFileSync(join(dir, "stray file.txt"), "");
    expect(untrackedFiles(dir)).toEqual(["stray file.txt"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Task P10.SS1.SH1.T161: on the ROG the fourth group "never finished". A group must not wait for ever.
test("output still held open after the group ended is read only until the stop", async () => {
  // A stream that gives one chunk and then never ends, as when a process a test left keeps the output.
  let text = "";
  const held = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(" 3 pass\n 0 fail\n"));
    },
  });
  const ended = await readUntil(
    held,
    (s) => {
      text += s;
    },
    new Promise((r) => setTimeout(r, 300)),
  );
  expect(ended).toBe(false);
  expect(parseCounts(text)).toEqual({ pass: 3, fail: 0, skip: 0 });
  const closed = new ReadableStream<Uint8Array>({
    start(c) {
      c.close();
    },
  });
  expect(await readUntil(closed, () => {}, new Promise(() => {}))).toBe(true);
  const s = summarize([
    {
      files: ["a"],
      exitCode: 0,
      counts: { pass: 3, fail: 0, skip: 0 },
      heldOpen: true,
    },
  ]);
  expect(s.ok).toBe(true);
  expect(s.notes.join("\n")).toContain("held its output open");
});

test("a group that ends is read to the end and counted", async () => {
  const r = await runCommandGroup(
    [process.execPath, "-e", 'console.log(" 2 pass"); console.log(" 0 fail")'],
    ["a"],
    { limitMs: 60_000, drainMs: 200 },
  );
  expect(r).toMatchObject({
    exitCode: 0,
    counts: { pass: 2, fail: 0, skip: 0 },
    timedOut: false,
    heldOpen: false,
  });
}, 60_000);

test("a group past its time limit is ended, named as failed and not run again", async () => {
  const beats: number[] = [];
  const t0 = Date.now();
  const r = await runCommandGroup(
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    ["slow.test.ts"],
    {
      limitMs: 1500,
      drainMs: 200,
      heartbeatMs: 400,
      heartbeat: (m) => beats.push(m),
    },
  );
  expect(Date.now() - t0).toBeLessThan(30_000);
  expect(r.timedOut).toBe(true);
  expect(r.counts).toBeNull();
  expect(beats.length).toBeGreaterThan(0);
  let runs = 0;
  const again = await runSplitting(["x", "y"], async (files) => {
    runs++;
    return { files, exitCode: null, counts: null, timedOut: true };
  });
  expect(runs).toBe(1);
  const s = summarize([again]);
  expect(s.ok).toBe(false);
  expect(s.problems.join("\n")).toContain("time limit");
}, 60_000);

// Task P30.SS1.SH1.T111: on 26 Dec Bun looped without end in a group and held a landing for 16 minutes.
test("a group is stalled after a whole core for the full window with no output and no new program", () => {
  let now = 0;
  const w = stallWatch(60_000, () => now);
  const at = (s: number, cpuSeconds: number, children: number[] = []) => {
    now = s * 1000;
    return w.sample({ cpuSeconds, children });
  };
  expect(at(0, 0)).toBe(false);
  expect(at(30, 30)).toBe(false);
  // Output starts the window again, and so does a program it started.
  w.output();
  expect(at(65, 65)).toBe(false);
  expect(at(70, 70, [7])).toBe(false);
  // The same program still running is not a new one.
  expect(at(125, 124, [7])).toBe(false);
  expect(at(131, 130, [7])).toBe(true);
  // A group that waits, or works at less than a core, is never stalled.
  const idle = stallWatch(60_000, () => now);
  for (let s = 0; s <= 600; s += 10) {
    now = s * 1000;
    expect(idle.sample({ cpuSeconds: s * 0.5, children: [] })).toBe(false);
  }
  // Nor is one the system tells nothing about.
  now += 600_000;
  expect(idle.sample(undefined)).toBe(false);
});

test("processActivity reads the CPU time and the programs of a real process", async () => {
  const busy = Bun.spawn([process.execPath, "-e", "for (;;) {}"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    const first = processActivity(busy.pid);
    await Bun.sleep(1500);
    const second = processActivity(busy.pid);
    expect(
      (second?.cpuSeconds ?? 0) - (first?.cpuSeconds ?? 0),
    ).toBeGreaterThan(0.3);
    expect(processActivity(process.pid)?.children).toContain(busy.pid);
  } finally {
    busy.kill();
    await busy.exited;
  }
}, 60_000);

test("a looping group is ended, split and run again; a waiting one is left alone", async () => {
  const opts = { limitMs: 60_000, drainMs: 200, stallMs: 2000 };
  const loop = await runCommandGroup(
    [process.execPath, "-e", "for (;;) {}"],
    ["loop"],
    opts,
  );
  expect(loop).toMatchObject({ stalled: true, timedOut: false, counts: null });
  const waits = await runCommandGroup(
    [
      process.execPath,
      "-e",
      'setTimeout(() => console.log(" 1 pass\\n 0 fail"), 5000)',
    ],
    ["waits"],
    opts,
  );
  expect(waits).toMatchObject({ stalled: false, counts: { pass: 1 } });

  const splits: (boolean | undefined)[] = [];
  const r = await runSplitting(
    ["a", "loop", "c"],
    async (files) =>
      files.includes("loop")
        ? { files, exitCode: 1, counts: null, stalled: true }
        : {
            files,
            exitCode: 0,
            counts: { pass: files.length, fail: 0, skip: 0 },
          },
    (_files, _code, stalled) => splits.push(stalled),
  );
  expect(splits).toEqual([true, true]);
  expect(r.counts).toEqual({ pass: 2, fail: 0, skip: 0 });
  const s = summarize([r]);
  expect(s.ok).toBe(false);
  expect(s.problems).toEqual([
    "loop made Bun loop without end on its own (run alone, ended with no totals printed)",
  ]);
  expect(s.notes[0]).toContain("looped without end");
}, 60_000);

test("stallMsFrom reads FLEET_TEST_STALL_MINUTES; the window is longer than one test may take", () => {
  expect(stallMsFrom({})).toBe(STALL_MINUTES * 60_000);
  expect(stallMsFrom({ FLEET_TEST_STALL_MINUTES: "0.5" })).toBe(30_000);
  for (const bad of ["x", "0", "-1"])
    expect(stallMsFrom({ FLEET_TEST_STALL_MINUTES: bad })).toBe(
      STALL_MINUTES * 60_000,
    );
  expect(STALL_MINUTES * 60_000).toBeGreaterThan(Number(TIMEOUT_MS));
  expect(STALL_MINUTES).toBeLessThan(GROUP_LIMIT_MINUTES);
});

test("the real runner ends a file that loops without end, runs its group's others and names it", () => {
  const dir = scratchDir("fc-test-all-loop-");
  // 13 files in 12 groups: the first two share a group.
  const names = Array.from(
    { length: 13 },
    (_, i) => `f${String(i).padStart(2, "0")}.test.ts`,
  );
  try {
    for (const [i, name] of names.entries())
      writeFileSync(
        join(dir, name),
        `import { test } from "bun:test";\ntest("${name}", () => { ${i === 0 ? "for (;;) {}" : ""} });\n`,
      );
    const r = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "..", "scripts", "test-all.ts")],
      {
        cwd: dir,
        env: { ...process.env, FLEET_TEST_STALL_MINUTES: "0.05" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const out = `${r.stdout.toString()}${r.stderr.toString()}`;
    expect(out).toContain("TOTAL: 12 pass, 0 skip, 0 fail across 12 groups");
    expect(out).toContain("Bun looped without end running 2 files");
    expect(out).toContain("FAILED: ./f00.test.ts made Bun loop without end");
    expect(r.exitCode).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("groupLimitMs reads FLEET_TEST_GROUP_MINUTES and falls back on a bad value", () => {
  expect(groupLimitMs({})).toBe(GROUP_LIMIT_MINUTES * 60_000);
  expect(groupLimitMs({ FLEET_TEST_GROUP_MINUTES: "5" })).toBe(300_000);
  expect(groupLimitMs({ FLEET_TEST_GROUP_MINUTES: "x" })).toBe(
    GROUP_LIMIT_MINUTES * 60_000,
  );
});

// Task P10.SS1.SH1.T236: run one after another, the four groups took 25.7 minutes on the PC, and the
// landing's check ends a step at 30 minutes, so a slow day or one hung group stopped every landing
// without naming the group.
test("a group's time limit ends it before the landing's 30-minute step limit does, so the run names it", () => {
  expect(GROUP_LIMIT_MINUTES * 60_000).toBeLessThan(DEFAULT_CHECK_TIMEOUT_MS);
});

test("there are more groups than run at once, so a free place takes the next one", () => {
  expect(GROUP_COUNT).toBeGreaterThan(PARALLEL);
});

test("parallelFrom reads FLEET_TEST_PARALLEL and falls back on a bad value", () => {
  expect(parallelFrom({})).toBe(PARALLEL);
  expect(PARALLEL).toBeGreaterThan(1);
  expect(parallelFrom({ FLEET_TEST_PARALLEL: "1" })).toBe(1);
  expect(parallelFrom({ FLEET_TEST_PARALLEL: "3" })).toBe(3);
  for (const bad of ["0", "-2", "x", "1.5"])
    expect(parallelFrom({ FLEET_TEST_PARALLEL: bad })).toBe(PARALLEL);
});

test("runPool runs at most n at once, keeps every result in its place, and runs each item once", async () => {
  let running = 0;
  let most = 0;
  const seen: number[] = [];
  const out = await runPool([30, 5, 20, 1, 10], 2, async (ms, i) => {
    running++;
    most = Math.max(most, running);
    seen.push(i);
    await new Promise((r) => setTimeout(r, ms));
    running--;
    return ms * 2;
  });
  expect(out).toEqual([60, 10, 40, 2, 20]);
  expect(most).toBe(2);
  expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
  expect(await runPool([1, 2], 1, async (x) => x)).toEqual([1, 2]);
  expect(await runPool([], 4, async (x) => x)).toEqual([]);
});

test("groups run side by side in the real runner, each group's output printed whole", async () => {
  const dir = scratchDir("fc-test-all-pool-");
  // Each test notes when it started and ended; side by side, the two spans overlap.
  const file = (name: string) =>
    writeFileSync(
      join(dir, name),
      `import { test } from "bun:test";\nimport { writeFileSync } from "node:fs";\ntest("${name}", async () => { const s = Date.now(); console.log("from ${name}"); await new Promise((r) => setTimeout(r, 1500)); writeFileSync(${JSON.stringify(join(dir, `${name}.span`))}, JSON.stringify([s, Date.now()])); });\n`,
    );
  const span = (name: string): [number, number] =>
    JSON.parse(readFileSync(join(dir, `${name}.span`), "utf8"));
  try {
    file("a.test.ts");
    file("b.test.ts");
    const r = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "..", "scripts", "test-all.ts")],
      {
        cwd: dir,
        env: { ...process.env, FLEET_TEST_PARALLEL: "2" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const out = `${r.stdout.toString()}${r.stderr.toString()}`;
    expect(out).toContain("TOTAL: 2 pass, 0 skip, 0 fail across 2 groups");
    expect(r.exitCode).toBe(0);
    const [as, ae] = span("a.test.ts");
    const [bs, be] = span("b.test.ts");
    expect(as < be && bs < ae).toBe(true);
    // Each group's block is whole: its header, then its own output.
    const ia = out.indexOf("=== group 1 of 2");
    const ib = out.indexOf("=== group 2 of 2");
    expect(ia).toBeGreaterThanOrEqual(0);
    expect(ib).toBeGreaterThan(ia);
    expect(out.indexOf("from a.test.ts")).toBeGreaterThan(ia);
    expect(out.indexOf("from a.test.ts")).toBeLessThan(ib);
    expect(out.indexOf("from b.test.ts")).toBeGreaterThan(ib);
    expect(out).toContain("groups at once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

// Task P30.SS1.SH1.T122: on 27 Dec one of 8,943 tests failed by chance and refused a whole merge.
const FAILED_OUT = `bun test v1.5.0

test/a.test.ts:
error: hook
(fail) (unnamed) [0.15ms]

test/b.test.ts:
error: expect(received).toBe(expected)
(fail) sums > adds up [1.10ms]
(fail) sums > takes away [0.10ms]

test/c.test.ts:

# Unhandled error between tests
-------------------------------
error: load

1 tests skipped:
(skip) other

4 tests failed:
(fail) (unnamed) [0.15ms]

 2 pass
 4 fail
 1 error
`;

test("failuresByFile names each failing file with its tests, once, and says nothing when it cannot tell", () => {
  const files = ["./test/a.test.ts", "./test/b.test.ts", "./test/c.test.ts"];
  expect(failuresByFile(FAILED_OUT, files, 4)).toEqual([
    { file: "./test/a.test.ts", tests: ["(unnamed)"] },
    {
      file: "./test/b.test.ts",
      tests: ["sums > adds up", "sums > takes away"],
    },
    { file: "./test/c.test.ts", tests: ["an error outside its tests"] },
  ]);
  // On Windows Bun may write the header with the other separator.
  expect(
    failuresByFile("test\\a.test.ts:\n(fail) x [1ms]\n", files, 1),
  ).toEqual([{ file: "./test/a.test.ts", tests: ["x"] }]);
  // Bun counted another number of failures than the ones found: some file would go unnamed.
  expect(failuresByFile(FAILED_OUT, files, 5)).toBeUndefined();
  expect(failuresByFile("(fail) x [1ms]\n", files, 1)).toBeUndefined();
  // The checks of the whole run (test/preload.ts) fail as an unnamed test under the last file.
  expect(
    failuresByFile("test/c.test.ts:\n(fail) (unnamed) [1ms]\n", files, 1),
  ).toBeUndefined();
});

/** A run of files that fails as `fails(files, nth run)` says. */
function madeUpRun(fails: (files: string[], nth: number) => string[]) {
  const calls: string[][] = [];
  const run = async (files: string[]) => {
    calls.push(files);
    const bad = fails(files, calls.length);
    return {
      files,
      exitCode: bad.length > 0 ? 1 : 0,
      counts: { pass: files.length - bad.length, fail: bad.length, skip: 0 },
      failures: bad.map((file) => ({ file, tests: [`${file} works`] })),
    };
  };
  return { calls, run };
}

test("a file that fails first and passes after, in its order and alone, passes its group and is named", async () => {
  const { calls, run } = madeUpRun((_f, nth) => (nth === 1 ? ["b"] : []));
  const r = await runAgain(await runSplitting(["a", "b", "c"], run), run);
  expect(calls).toEqual([["a", "b", "c"], ["a", "b"], ["b"]]);
  expect(r).toMatchObject({
    exitCode: 0,
    counts: { pass: 3, fail: 0, skip: 0 },
    passedAfter: [{ file: "b", tests: ["b works"] }],
  });
  const s = summarize([r]);
  expect(s.ok).toBe(true);
  expect(s.notes.join("\n")).toContain(
    "b failed first and passed after (b works)",
  );
});

test("a file that fails again, in its order or alone, still fails its group and is named", async () => {
  // Only after an earlier file; only alone.
  for (const [bad, runs, how] of [
    [(f: string[]) => f.length > 1, 2, "after the files before it"],
    [(f: string[], nth: number) => nth === 1 || f.length === 1, 3, "alone"],
  ] as const) {
    const { calls, run } = madeUpRun((f, nth) => (bad(f, nth) ? ["b"] : []));
    const r = await runAgain(await runSplitting(["a", "b", "c"], run), run);
    expect(calls).toHaveLength(runs);
    expect(r.exitCode).toBe(1);
    expect(r.counts?.fail).toBe(1);
    const s = summarize([r]);
    expect(s.ok).toBe(false);
    expect(s.problems.join("\n")).toContain(`b failed again, run ${how}`);
  }
});

test("one of two failing files that fails again fails the group; the other is still named", async () => {
  const { run } = madeUpRun((f, nth) =>
    nth === 1 ? ["a", "b"] : f.includes("b") ? ["b"] : [],
  );
  const s = summarize([
    await runAgain(await runSplitting(["a", "b"], run), run),
  ]);
  expect(s.ok).toBe(false);
  expect(s.problems.join("\n")).toContain("b failed again");
  expect(s.notes.join("\n")).toContain("a failed first and passed after");
});

test("nothing is run again when nothing failed, when too many files did, or when a file cannot be named", async () => {
  const many = Array.from({ length: RUN_AGAIN_MAX + 1 }, (_, i) => `f${i}`);
  const clean = madeUpRun(() => []);
  await runAgain(await runSplitting(many, clean.run), clean.run);
  expect(clean.calls).toHaveLength(1);

  const { calls, run } = madeUpRun((f) => f);
  const r = await runAgain(await runSplitting(many, run), run);
  expect(calls).toHaveLength(1);
  const s = summarize([r]);
  expect(s.ok).toBe(false);
  expect(s.notes.join("\n")).toContain("6 files failed, more than 5");

  let runs = 0;
  const unnamed = async (files: string[]) => {
    runs++;
    return { files, exitCode: 1, counts: { pass: 0, fail: 1, skip: 0 } };
  };
  const u = await runAgain(await runSplitting(["a", "b"], unnamed), unnamed);
  expect(runs).toBe(1);
  expect(summarize([u]).ok).toBe(false);
});

test("a group in which Bun also crashed on a file is not run again: it fails whatever the others do", async () => {
  let runs = 0;
  const run = async (files: string[]) => {
    runs++;
    if (files.includes("crash")) return { files, exitCode: 3, counts: null };
    return {
      files,
      exitCode: 1,
      counts: { pass: 0, fail: 1, skip: 0 },
      failures: [{ file: "bad", tests: ["x"] }],
    };
  };
  const first = await runSplitting(["bad", "crash"], run);
  const before = runs;
  expect(summarize([await runAgain(first, run)]).ok).toBe(false);
  expect(runs).toBe(before);
});

test("after a split, a failing file runs again after the files of its own smaller run", async () => {
  const calls: string[][] = [];
  const run = async (files: string[]) => {
    calls.push(files);
    if (files.length > 2) return { files, exitCode: 3, counts: null };
    const bad = calls.length === 3;
    return {
      files,
      exitCode: bad ? 1 : 0,
      counts: { pass: bad ? 1 : 2, fail: bad ? 1 : 0, skip: 0 },
      failures: bad ? [{ file: "d", tests: ["x"] }] : [],
    };
  };
  const r = await runAgain(await runSplitting(["a", "b", "c", "d"], run), run);
  expect(calls.slice(3)).toEqual([["c", "d"], ["d"]]);
  expect(summarize([r]).ok).toBe(true);
});

test("the chance failures are kept in one file with a count; a damaged file does not stop it", () => {
  const dir = scratchDir("fc-test-all-chance-");
  try {
    const file = chanceFile(dir);
    expect(file).toBe(join(dir, ".fleet", "chance-failures.json"));
    const f = [{ file: "./test/a.test.ts", tests: ["x"] }];
    expect(noteChance(file, f, "2026-12-27T10:00:00.000Z")).toEqual([1]);
    expect(noteChance(file, f, "2026-12-28T10:00:00.000Z")).toEqual([2]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      "./test/a.test.ts": {
        count: 2,
        first: "2026-12-27T10:00:00.000Z",
        last: "2026-12-28T10:00:00.000Z",
        tests: { x: 2 },
      },
    });
    writeFileSync(file, "{ not json");
    expect(noteChance(file, f, "2026-12-29T10:00:00.000Z")).toEqual([1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a merge's check worktree keeps the names in the repository's own .fleet, which outlives it", () => {
  const dir = scratchDir("fc-test-all-chance-tree-");
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
    expect(r.exitCode).toBe(0);
  };
  try {
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", "--detach", join(dir, "check"));
    expect(realpathSync(dirname(dirname(chanceFile(join(dir, "check")))))).toBe(
      realpathSync(dir),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Runs the real runner in a folder with one test file whose body is `body`. */
function realRunner(dir: string, body: string) {
  writeFileSync(
    join(dir, "made-up.test.ts"),
    `import { expect, test } from "bun:test";\nimport { existsSync, writeFileSync } from "node:fs";\ntest("a made-up test", () => { ${body} });\n`,
  );
  const r = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, "..", "scripts", "test-all.ts")],
    { cwd: dir, env: process.env, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: r.exitCode,
    out: `${r.stdout.toString()}${r.stderr.toString()}`,
  };
}

test("the real runner passes a test that fails only the first time, and names it", () => {
  const dir = scratchDir("fc-test-all-chance-real-");
  const mark = JSON.stringify(join(dir, "ran"));
  try {
    const r = realRunner(
      dir,
      `const again = existsSync(${mark}); writeFileSync(${mark}, ""); expect(again).toBe(true);`,
    );
    expect(r.out).toContain(
      "./made-up.test.ts failed first and passed after (a made-up test)",
    );
    expect(r.out).toContain("TOTAL: 1 pass, 0 skip, 0 fail across 1 groups");
    expect(r.code).toBe(0);
    expect(
      JSON.parse(readFileSync(chanceFile(dir), "utf8"))["./made-up.test.ts"]
        .count,
    ).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("the real runner fails a test that always fails, and names it", () => {
  const dir = scratchDir("fc-test-all-chance-always-");
  try {
    const r = realRunner(dir, "expect(1).toBe(2);");
    expect(r.out).toContain("./made-up.test.ts failed again");
    expect(r.out).toContain("a made-up test");
    expect(r.code).toBe(1);
    expect(existsSync(chanceFile(dir))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("sliceFiles: the slices together are every file once; a bad slice is refused", () => {
  const files = Array.from({ length: 21 }, (_, i) => `f${i}`);
  expect(sliceFiles(files, [])).toEqual(files);
  const slices = [1, 2, 3, 4].map((k) => sliceFiles(files, [`--slice=${k}/4`]));
  expect(slices.flat().sort()).toEqual([...files].sort());
  expect(slices[1]).toEqual(["f1", "f5", "f9", "f13", "f17"]);
  for (const bad of ["--slice=0/4", "--slice=5/4", "--slice=2", "--slice"])
    expect(() => sliceFiles(files, [bad])).toThrow("write --slice=k/n");
});
