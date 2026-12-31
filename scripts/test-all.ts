// `bun run test`: run every test file in a few separate Bun processes and print one total.
//
// Why: on one Windows PC, a single Bun 1.4.2 process running all ~150 files sometimes ends with
// "panic(main thread): Segmentation fault" and no test named (ticket 33). Smaller processes have
// never crashed. Nothing is skipped: every file runs, with the same flags and the same preload
// (bunfig.toml) as `bun test <file>`. Same command on macOS and Windows.
//
// A group never waits forever (task P10.SS1.SH1.T161: on the ROG the fourth group "never finished").
// The runner waits for a group's output only until a few seconds after its Bun process ends, so a
// process a test left running with the output still open cannot hold the run; a group that runs past
// its time limit is ended with its whole process tree and named as failed; and a line each minute
// shows a long group is still running, because Bun prints nothing for passing files when its output
// is not a terminal.
//
// A group whose Bun loops without end (task P30.SS1.SH1.T111: on 26 Dec one held a landing for 16
// minutes) is ended after a few minutes of a whole core with no output and no program started, and
// is then handled as a crash: split and run again.
//
// One chance failure does not refuse a merge (task P30.SS1.SH1.T122: on 27 Dec one of 8,943 tests failed by
// chance after 30 minutes). Each file that failed runs again: after the files before it in its group, and once
// alone. Only when both pass does the group pass, and the run says which file failed first; the names are
// counted in `.fleet/chance-failures.json`, so a test that does it often is seen. When nothing fails, nothing
// runs again.
//
// One run at a time on a machine (task P10.SS1.SH1.T235, src/test-lock.ts): a run waits, saying
// whose run it waits for, while another holds the machine's test lock. Test files named on the
// command line run instead of all of them.
// The groups run side by side (task P10.SS1.SH1.T236): one after another they took 25.7 minutes on the
// PC, against the landing check's 30-minute limit. Each group's output is printed whole, in order.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Glob } from "bun";
import { processTreeEnd } from "../src/proc.ts";
import { sampleParents } from "../src/process-tree.ts";
import {
  TEST_LOCK_HELD_ENV,
  takeTestLock,
  testLockPath,
} from "../src/test-lock.ts";
import {
  findPassedRun,
  ignoredMark,
  PASSED_MAX_AGE_HOURS,
  RECORD_ENV,
  recordPassedRun,
  runTools,
  SKIP_PASSED_ENV,
  SKIPPED_WORD,
  skippedWords,
  treeOfFolder,
} from "../src/test-passed.ts";
import { outcomeOf, startWholeRun } from "../src/whole-test-result.ts";

/**
 * More groups than run at once, so a free place takes the next group and the time evens out. The
 * groups stay contiguous in sorted order: some files leave module state behind, and dealing the files
 * round the groups gave them new neighbours in one process and failed 8 tests that pass alone (task
 * P10.SS1.SH1.T236).
 */
export const GROUP_COUNT = 12;
export const TIMEOUT_MS = "120000";
/**
 * A group's time limit; FLEET_TEST_GROUP_MINUTES changes it. The ROG's slowest group took 12.5
 * minutes, the PC's 9.6 (task P10.SS1.SH1.T236). It stays under the landing check's 30-minute step
 * limit, so a hung group is ended and named here instead of the landing killing the whole run.
 */
export const GROUP_LIMIT_MINUTES = 20;
/**
 * How long a group's Bun may use a whole core with no output and no program started before it is
 * taken to loop without end; FLEET_TEST_STALL_MINUTES changes it. Longer than one test may take
 * (TIMEOUT_MS), as Bun prints nothing for a passing file.
 */
export const STALL_MINUTES = 3;
/** The part of the window's time a looping Bun has used the processor for: a loaded machine gives less than all. */
export const WHOLE_CORE = 0.8;
/**
 * How many groups run at once; FLEET_TEST_PARALLEL changes it (1 runs them one after another).
 * Task P10.SS1.SH1.T236: one after another, the four groups took 25.7 minutes on the PC, too close
 * to the landing's 30. Each group is its own Bun process with its own temporary fleet home.
 */
export const PARALLEL = 4;
/** How long to read a group's output after its Bun process ended. */
export const DRAIN_MS = 10_000;
/** How often a running group says it is still running. */
export const HEARTBEAT_MS = 60_000;
/** More failing files than this in one group, and none is run again: that is no chance. */
export const RUN_AGAIN_MAX = 5;
/** A test file that failed, with the names of its failing tests. */
export type FileFailure = { file: string; tests: string[] };
export type Counts = { pass: number; fail: number; skip: number };
export type GroupResult = {
  files: string[];
  exitCode: number | null;
  counts: Counts | null;
  /** How many times a crashed group was split in two and run again. */
  splits?: number;
  /** Single files that crashed Bun, or made it loop without end, when run on their own. */
  crashedFiles?: string[];
  /** Those of `crashedFiles` that made Bun loop without end. */
  loopedFiles?: string[];
  /** Bun looped without end and was ended; handled as a crash. */
  stalled?: boolean;
  /** The group ran past its time limit and was ended; it is not run again. */
  timedOut?: boolean;
  /** Bun ended but a process it started still held the output open; reading stopped. */
  heldOpen?: boolean;
  /** The files that failed, each with the `order` it ran in, itself last; undefined when a failure's file is not known. */
  failures?: (FileFailure & { order?: string[] })[];
  /** Files that failed first and passed both times they ran again (`runAgain`). */
  passedAfter?: FileFailure[];
  /** Files that ran again and failed again, and how they ran then. */
  failedAgain?: (FileFailure & { how: string })[];
};

/** The group time limit in milliseconds: FLEET_TEST_GROUP_MINUTES when it is a positive number. */
export function groupLimitMs(env: Record<string, string | undefined>): number {
  const n = Number(env.FLEET_TEST_GROUP_MINUTES);
  return (Number.isFinite(n) && n > 0 ? n : GROUP_LIMIT_MINUTES) * 60_000;
}

/** The stall window in milliseconds: FLEET_TEST_STALL_MINUTES when it is a positive number. */
export function stallMsFrom(env: Record<string, string | undefined>): number {
  const n = Number(env.FLEET_TEST_STALL_MINUTES);
  return (Number.isFinite(n) && n > 0 ? n : STALL_MINUTES) * 60_000;
}

/** What a process has done so far: its own processor time, and the programs it started that run now. */
export type Activity = { cpuSeconds: number; children: number[] };

/** The activity of `pid`; undefined when it is gone or the system cannot tell. */
export function processActivity(pid: number): Activity | undefined {
  const cpuSeconds = processCpuSeconds(pid);
  const parents = sampleParents();
  if (cpuSeconds === undefined || parents === undefined) return undefined;
  const children = [...parents].filter(([, p]) => p === pid).map(([c]) => c);
  return { cpuSeconds, children };
}

function processCpuSeconds(pid: number): number | undefined {
  if (process.platform === "win32") return cpuSecondsWindows(pid);
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      // The state (field 3) is first here; user and system time are fields 14 and 15, 100 a second.
      return (Number(fields[11]) + Number(fields[12])) / 100;
    } catch {
      return undefined;
    }
  }
  const r = spawnSync("ps", ["-o", "time=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5_000,
  });
  // [hours:]minutes:seconds
  const text = (r.stdout ?? "").trim();
  if (r.status !== 0 || !/^[\d:.]+$/.test(text)) return undefined;
  return text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

let kernel: ReturnType<typeof openKernel> | undefined;

function openKernel() {
  // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only on Windows.
  const { dlopen, FFIType, ptr } =
    require("bun:ffi") as typeof import("bun:ffi");
  const k = dlopen("kernel32.dll", {
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.ptr,
    },
    GetProcessTimes: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  return { symbols: k.symbols, ptr };
}

function cpuSecondsWindows(pid: number): number | undefined {
  kernel ??= openKernel();
  const { symbols: k, ptr } = kernel;
  const h = k.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (h === null || Number(h) === 0) return undefined;
  try {
    // Started, ended, kernel time, user time; each in units of 100 ns.
    const times = new BigUint64Array(4);
    const at = (i: number) => ptr(times, i * 8);
    if (!k.GetProcessTimes(h, at(0), at(1), at(2), at(3))) return undefined;
    return (Number(times[2]) + Number(times[3])) / 1e7;
  } finally {
    k.CloseHandle(h);
  }
}

/**
 * Tells a group that loops without end from one that works or waits. `sample` is true once the
 * process has used a whole core for `windowMs` with no output (`output`) and no new program.
 */
export function stallWatch(
  windowMs: number,
  now: () => number = Date.now,
): { output(): void; sample(a: Activity | undefined): boolean } {
  let from: { at: number; cpuSeconds: number } | undefined;
  let known = new Set<number>();
  return {
    output() {
      from = undefined;
    },
    sample(a) {
      if (a === undefined) {
        from = undefined;
        return false;
      }
      const started = a.children.some((c) => !known.has(c));
      known = new Set(a.children);
      const at = now();
      const ms = from === undefined ? 0 : at - from.at;
      const usedMs = (a.cpuSeconds - (from?.cpuSeconds ?? 0)) * 1000;
      if (from === undefined || started || usedMs < ms * WHOLE_CORE) {
        from = { at, cpuSeconds: a.cpuSeconds };
        return false;
      }
      return ms >= windowMs;
    },
  };
}

/** How many groups run at once: FLEET_TEST_PARALLEL when it is a whole number of 1 or more. */
export function parallelFrom(env: Record<string, string | undefined>): number {
  const n = Number(env.FLEET_TEST_PARALLEL);
  return Number.isInteger(n) && n >= 1 ? n : PARALLEL;
}

/** Run `fn` on every item, at most `n` at once; the results keep the items' order. */
export async function runPool<T, R>(
  items: T[],
  n: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker),
  );
  return results;
}

/**
 * Read `stream` into `onText` until it ends or `stop` settles, whichever is first; then let it go.
 * True when the stream ended by itself, false when reading stopped at `stop`.
 */
export async function readUntil(
  stream: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
  stop: Promise<unknown>,
): Promise<boolean> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const stopped = stop.then(() => "stop" as const);
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), stopped]);
      if (next === "stop") return false;
      if (next.done) return true;
      onText(decoder.decode(next.value, { stream: true }));
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Two contiguous halves of a crashed group; null for one file, which cannot be split. */
export function halves(files: string[]): [string[], string[]] | null {
  if (files.length < 2) return null;
  const mid = Math.ceil(files.length / 2);
  return [files.slice(0, mid), files.slice(mid)];
}

/**
 * Run a group. If Bun crashes (no totals printed) or is ended for looping, run it again as two halves, splitting further
 * down to single files, and add the totals up. A single file that still crashes is named in
 * `crashedFiles`. A group that reports failing tests is not split; `runAgain` looks at those.
 */
export async function runSplitting(
  files: string[],
  run: (files: string[]) => Promise<GroupResult>,
  onSplit: (
    files: string[],
    exitCode: number | null,
    stalled?: boolean,
  ) => void = () => {},
): Promise<GroupResult> {
  const r = await run(files);
  if (r.counts !== null || r.timedOut)
    return {
      ...r,
      splits: 0,
      crashedFiles: [],
      failures: r.failures?.map((f) => ({
        ...f,
        order: files.slice(0, files.indexOf(f.file) + 1),
      })),
    };
  const parts = halves(files);
  if (parts === null) {
    return {
      files,
      exitCode: r.exitCode,
      counts: null,
      splits: 0,
      crashedFiles: [...files],
      loopedFiles: r.stalled ? [...files] : [],
      stalled: r.stalled,
    };
  }
  onSplit(files, r.exitCode, r.stalled);
  const sub: GroupResult[] = [];
  for (const part of parts) sub.push(await runSplitting(part, run, onSplit));
  const counts: Counts = { pass: 0, fail: 0, skip: 0 };
  for (const x of sub) {
    if (!x.counts) continue;
    counts.pass += x.counts.pass;
    counts.fail += x.counts.fail;
    counts.skip += x.counts.skip;
  }
  const crashedFiles = sub.flatMap((x) => x.crashedFiles ?? []);
  const failed = crashedFiles.length > 0 || sub.some((x) => x.exitCode !== 0);
  return {
    files,
    exitCode: failed ? 1 : 0,
    counts,
    splits: 1 + sub.reduce((n, x) => n + (x.splits ?? 0), 0),
    crashedFiles,
    loopedFiles: sub.flatMap((x) => x.loopedFiles ?? []),
    stalled: r.stalled || sub.some((x) => x.stalled),
    timedOut: sub.some((x) => x.timedOut),
    heldOpen: sub.some((x) => x.heldOpen),
    // One half with a failure nobody can name leaves the whole group's unknown.
    failures: sub.some((x) => x.counts?.fail && !x.failures)
      ? undefined
      : sub.flatMap((x) => x.failures ?? []),
  };
}

/**
 * The files that failed and their tests, from what Bun wrote about a run of `files`. Undefined when that does
 * not account for all `fail` failures, or when one may be a check of the whole run (test/preload.ts looks
 * for processes and files the run left behind): Bun prints that as an unnamed test of the last file, and
 * running fewer files again could hide it.
 */
export function failuresByFile(
  output: string,
  files: string[],
  fail: number,
): FileFailure[] | undefined {
  const plain = (f: string) => f.replaceAll("\\", "/").replace(/^\.\//, "");
  const byName = new Map(files.map((f) => [plain(f), f]));
  const found = new Map<string, string[]>();
  let file: string | undefined;
  let seen = 0;
  for (const line of output.split(/\r?\n/)) {
    // Bun's list at the end names every failure a second time.
    if (/^\d+ tests? (failed|skipped|todo):$/.test(line)) break;
    const header = line.endsWith(":")
      ? byName.get(plain(line.slice(0, -1)))
      : undefined;
    if (header !== undefined) {
      file = header;
      continue;
    }
    const name = line.startsWith("# Unhandled error between tests")
      ? "an error outside its tests"
      : /^\(fail\) (.*?)(?: \[[\d.]+ ?m?s\])?$/.exec(line)?.[1];
    if (name === undefined) continue;
    if (file === undefined) return undefined;
    if (name === "(unnamed)" && file === files.at(-1)) return undefined;
    seen++;
    found.set(file, [...(found.get(file) ?? []), name]);
  }
  if (seen !== fail) return undefined;
  return [...found].map(([f, tests]) => ({ file: f, tests }));
}

/**
 * Run each failing file of a finished group again: after the files that ran before it, then alone. When both
 * pass for every one of them the group passes, with the files in `passedAfter`; a file that fails again
 * keeps the group failed. Nothing runs again when nothing failed, when the group fails anyway (a crash, the
 * time limit), when more than `RUN_AGAIN_MAX` files failed or when a failure's file is not known.
 */
export async function runAgain(
  r: GroupResult,
  run: (files: string[]) => Promise<GroupResult>,
  say: (line: string) => void = () => {},
): Promise<GroupResult> {
  const failures = r.failures ?? [];
  if (
    r.exitCode === 0 ||
    r.counts === null ||
    r.timedOut ||
    r.crashedFiles?.length ||
    failures.length === 0 ||
    failures.length > RUN_AGAIN_MAX
  )
    return r;
  const passedAfter: FileFailure[] = [];
  const failedAgain: (FileFailure & { how: string })[] = [];
  for (const { file, tests, order = [file] } of failures) {
    let how: string | undefined;
    for (const [files, words] of [
      [order, "after the files before it"],
      [[file], "alone"],
    ] as const) {
      say(`${file} failed (${tests.join("; ")}); running it again ${words}`);
      const again = await run([...files]);
      if (again.exitCode === 0 && again.counts?.fail === 0) continue;
      how = words;
      break;
    }
    if (how === undefined) passedAfter.push({ file, tests });
    else failedAgain.push({ file, tests, how });
  }
  if (failedAgain.length > 0) return { ...r, passedAfter, failedAgain };
  const passed = passedAfter.reduce((n, f) => n + f.tests.length, 0);
  return {
    ...r,
    exitCode: 0,
    counts: { ...r.counts, pass: r.counts.pass + passed, fail: 0 },
    passedAfter,
  };
}

/**
 * Where the files that failed first and passed after are counted: `.fleet/chance-failures.json` of the
 * repository `cwd` belongs to, never of a merge's check worktree, which is removed after the check.
 */
export function chanceFile(cwd = "."): string {
  const r = Bun.spawnSync(["git", "rev-parse", "--git-common-dir"], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
  });
  const common = resolve(cwd, new TextDecoder().decode(r.stdout).trim());
  const root =
    r.exitCode === 0 && basename(common) === ".git" ? dirname(common) : cwd;
  return join(resolve(root), ".fleet", "chance-failures.json");
}

type ChanceEntry = {
  count: number;
  first: string;
  last: string;
  tests: Record<string, number>;
};

/** Count each of `failures` in `path`; how many times each file has done it now, in the same order. */
export function noteChance(
  path: string,
  failures: FileFailure[],
  at: string,
): number[] {
  let all: Record<string, ChanceEntry> = {};
  try {
    const kept = JSON.parse(readFileSync(path, "utf8"));
    if (kept !== null && typeof kept === "object" && !Array.isArray(kept))
      all = kept;
  } catch {
    // None yet, or a damaged one: the count starts again.
  }
  const counts = failures.map(({ file, tests }) => {
    const was = all[file];
    const named = { ...was?.tests };
    for (const t of tests) named[t] = (named[t] ?? 0) + 1;
    const count = (was?.count ?? 0) + 1;
    all[file] = { count, first: was?.first ?? at, last: at, tests: named };
    return count;
  });
  mkdirSync(dirname(path), { recursive: true });
  // Whole or not at all, also when two runs end at once.
  const part = `${path}.${process.pid}.tmp`;
  writeFileSync(part, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(part, path);
  return counts;
}

/**
 * The files of one slice, `--slice=k/n`: every nth file from the kth, so slow neighbours spread
 * out. `verify:sectors` runs a remote check's tests in slices that each fit one herdr-core exec.
 * All files without the flag; throws on a slice that is not k/n with 1 <= k <= n.
 */
export function sliceFiles(files: string[], args: string[]): string[] {
  const flag = args.find((a) => a.startsWith("--slice"));
  if (flag === undefined) return files;
  const m = flag.match(/^--slice=(\d+)\/(\d+)$/);
  const k = Number(m?.[1]);
  const n = Number(m?.[2]);
  if (!m || k < 1 || k > n) throw new Error(`${flag}: write --slice=k/n`);
  return files.filter((_, i) => i % n === k - 1);
}

/** The test files named on the command line (anything not a `--` flag), with `./` and `/` separators. */
export function namedFiles(args: string[]): string[] {
  return args
    .filter((a) => !a.startsWith("--"))
    .map((a) => a.replaceAll("\\", "/"))
    .map((a) => (a.startsWith("./") || a.startsWith("/") ? a : `./${a}`));
}

/** Split files (already sorted) into at most `n` contiguous groups of near-equal size. */
export function splitGroups(files: string[], n: number): string[][] {
  const count = Math.max(1, Math.min(n, files.length));
  const groups: string[][] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((files.length - start) / (count - i));
    groups.push(files.slice(start, start + size));
    start += size;
  }
  return groups;
}

/** Read Bun's " N pass / N skip / N fail" summary lines; null if there is no summary (a crash). */
export function parseCounts(output: string): Counts | null {
  const pick = (word: string): number | null => {
    const m = output.match(new RegExp(String.raw`^\s*(\d+) ${word}\s*$`, "m"));
    return m ? Number(m[1]) : null;
  };
  const pass = pick("pass");
  const fail = pick("fail");
  if (pass === null || fail === null) return null;
  return { pass, fail, skip: pick("skip") ?? 0 };
}

/** Add the groups up. `ok` needs every group to exit 0 with a summary and no failures. */
export function summarize(results: GroupResult[]): {
  pass: number;
  fail: number;
  skip: number;
  line: string;
  problems: string[];
  notes: string[];
  ok: boolean;
} {
  let pass = 0;
  let fail = 0;
  let skip = 0;
  const problems: string[] = [];
  const notes: string[] = [];
  results.forEach((r, i) => {
    const name = `group ${i + 1} of ${results.length} (${r.files.length} files: ${r.files.join(" ")})`;
    if (r.splits) {
      notes.push(
        `group ${i + 1} ${r.stalled ? "looped without end in Bun, was ended" : "crashed Bun"} and was split into smaller runs (${r.splits} split(s)); totals are added up`,
      );
    }
    for (const f of r.crashedFiles ?? []) {
      problems.push(
        r.loopedFiles?.includes(f)
          ? `${f} made Bun loop without end on its own (run alone, ended with no totals printed)`
          : `${f} crashed Bun on its own (run alone, no totals printed)`,
      );
    }
    for (const f of r.passedAfter ?? [])
      notes.push(
        `${f.file} failed first and passed after (${f.tests.join("; ")}): it ran again after the files before it in group ${i + 1} and once alone, and passed both times`,
      );
    for (const f of r.failedAgain ?? [])
      problems.push(
        `${f.file} failed again, run ${f.how} (${f.tests.join("; ")})`,
      );
    if ((r.failures?.length ?? 0) > RUN_AGAIN_MAX)
      notes.push(
        `group ${i + 1}: ${r.failures?.length} files failed, more than ${RUN_AGAIN_MAX}, so none was run again`,
      );
    if (r.heldOpen) {
      notes.push(
        `group ${i + 1}: Bun ended but a process a test started still held its output open; the runner stopped reading after ${DRAIN_MS / 1000} s`,
      );
    }
    if (r.timedOut) {
      problems.push(
        `${name} ran past its time limit and was ended with its processes (FLEET_TEST_GROUP_MINUTES sets the limit)`,
      );
      return;
    }
    if (r.counts === null) {
      if (r.crashedFiles?.length) return;
      problems.push(
        `${name} crashed or printed no totals (exit code ${r.exitCode})`,
      );
      return;
    }
    pass += r.counts.pass;
    fail += r.counts.fail;
    skip += r.counts.skip;
    if (r.exitCode !== 0 && (r.counts.fail > 0 || !r.splits)) {
      problems.push(
        `${name} failed (exit code ${r.exitCode}, ${r.counts.fail} failing tests)`,
      );
    }
  });
  const line = `TOTAL: ${pass} pass, ${skip} skip, ${fail} fail across ${results.length} groups`;
  return { pass, fail, skip, line, problems, notes, ok: problems.length === 0 };
}

/** The untracked files under `cwd` (`git status --porcelain --untracked-files=all`), or null outside git. */
export function untrackedFiles(cwd = "."): string[] | null {
  const r = Bun.spawnSync(
    ["git", "status", "--porcelain", "--untracked-files=all", "-z"],
    { cwd, stdout: "pipe", stderr: "ignore" },
  );
  if (r.exitCode !== 0) return null;
  return new TextDecoder()
    .decode(r.stdout)
    .split("\0")
    .filter((l) => l.startsWith("?? "))
    .map((l) => l.slice(3));
}

/**
 * The files a test run left in the repository (task P2.SS1.SH1.T42): a test once wrote its temporary fleet
 * home into the Mac checkout as a file named "\\private\\var\\folders\\...\\init-test", and that stray file
 * later stopped `bun run pages:publish`. Each new untracked file is a problem naming it.
 */
export function strayProblems(before: string[], after: string[]): string[] {
  const had = new Set(before);
  return after
    .filter((f) => !had.has(f))
    .map(
      (f) =>
        `the test run left ${JSON.stringify(f)} in the repository; a test wrote outside its temporary folder`,
    );
}

/**
 * Run `argv` as one group: copy its output through, stop reading `drainMs` after it ends, and end
 * it with its process tree after `limitMs`, or once it has looped for `stallMs` (`stallWatch`;
 * never looked for when it is not given). `heartbeat` is called every `heartbeatMs` with the
 * minutes it has run.
 */
export async function runCommandGroup(
  argv: string[],
  files: string[],
  opts: {
    limitMs: number;
    drainMs?: number;
    stallMs?: number;
    onStall?: () => void;
    heartbeatMs?: number;
    heartbeat?: (minutes: number) => void;
    stdout?: (s: string) => void;
    stderr?: (s: string) => void;
  },
): Promise<GroupResult> {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    // Passed on purpose: without it Bun hands on the environment this process started with, so the
    // groups never saw that the lock is held and waited on it (task P10.SS1.SH1.T238).
    env: process.env,
  });
  const started = Date.now();
  let timedOut = false;
  const limit = setTimeout(() => {
    timedOut = true;
    processTreeEnd(proc.pid);
  }, opts.limitMs);
  let stalled = false;
  const watch =
    opts.stallMs === undefined ? undefined : stallWatch(opts.stallMs);
  const look = setInterval(
    () => {
      if (stalled || timedOut || !watch?.sample(processActivity(proc.pid)))
        return;
      stalled = true;
      opts.onStall?.();
      processTreeEnd(proc.pid);
    },
    Math.min(5_000, (opts.stallMs ?? 60_000) / 10),
  );
  if (watch === undefined) clearInterval(look);
  const beat = setInterval(
    () => opts.heartbeat?.(Math.round((Date.now() - started) / 60_000)),
    opts.heartbeatMs ?? HEARTBEAT_MS,
  );
  const drained = proc.exited.then(
    () => new Promise((r) => setTimeout(r, opts.drainMs ?? DRAIN_MS)),
  );
  let text = "";
  let bunText = ""; // stderr: Bun's own lines, apart from what the tests print
  const sink = (write?: (s: string) => void) => (s: string) => {
    text += s;
    watch?.output();
    write?.(s);
  };
  try {
    const ended = await Promise.all([
      readUntil(proc.stdout, sink(opts.stdout), drained),
      readUntil(
        proc.stderr,
        sink((s) => {
          bunText += s;
          opts.stderr?.(s);
        }),
        drained,
      ),
    ]);
    const exitCode = await proc.exited;
    const counts = timedOut || stalled ? null : parseCounts(text);
    return {
      files,
      exitCode,
      counts,
      failures: counts?.fail
        ? failuresByFile(bunText, files, counts.fail)
        : undefined,
      timedOut,
      stalled,
      heldOpen: ended.includes(false),
    };
  } finally {
    clearTimeout(limit);
    clearInterval(look);
    clearInterval(beat);
  }
}

/** One group run whose output is kept, to be printed whole once the group ends. */
function runGroup(
  label: string,
  write: (s: string) => void,
  limitMs: () => number = () => groupLimitMs(process.env),
): (files: string[]) => Promise<GroupResult> {
  return (files) =>
    runCommandGroup(
      [process.execPath, "test", "--timeout", TIMEOUT_MS, ...files],
      files,
      {
        limitMs: limitMs(),
        stallMs: stallMsFrom(process.env),
        onStall: () =>
          console.log(
            `... ${label}: Bun looped without end (a whole core, no output, no program started for ${stallMsFrom(process.env) / 60_000} min) running ${files.length} files; ended: ${files.join(" ")}`,
          ),
        // Straight out, not kept: it shows the run is alive while the groups' output waits.
        heartbeat: (m) =>
          console.log(
            `... ${label}: ${files.length} files still running, ${m} min`,
          ),
        stdout: write,
        stderr: write,
      },
    );
}

if (import.meta.main) {
  const all = [
    ...new Glob("**/*.test.{ts,tsx,js,jsx}").scanSync({ cwd: ".", dot: false }),
  ]
    .filter((f) => !f.includes("node_modules"))
    .map((f) => `./${f.replaceAll("\\", "/")}`)
    .sort();
  const args = process.argv.slice(2);
  const named = namedFiles(args);
  const files = sliceFiles(named.length > 0 ? named : all, args);
  if (files.length === 0) {
    console.error("no test files found");
    process.exit(1);
  }
  // No run twice for the same code (task P30.SS1.SH1.T71, src/test-passed.ts). Only a landing's run
  // (it hands its check's settings mark on) of every file, from a folder that is exactly its
  // commit's tree, can be recorded or stand in for a run. A run started by hand or by an agent
  // records nothing and always runs: its folder holds what git does not see.
  const lockFile = testLockPath();
  const whole =
    named.length === 0 && !args.some((a) => a.startsWith("--slice"));
  const settings = process.env[RECORD_ENV] ?? "";
  const forLanding = whole && lockFile !== null && settings !== "";
  const treeBefore = forLanding ? treeOfFolder(".") : undefined;
  const tools = treeBefore?.clean ? runTools() : undefined;
  // What git ignores in the folder (the installed packages, a `.env`), as the run begins.
  const ignored = tools === undefined ? undefined : ignoredMark(".");
  if (
    lockFile !== null &&
    treeBefore?.clean &&
    tools !== undefined &&
    ignored !== undefined &&
    process.env[SKIP_PASSED_ENV] === "1"
  ) {
    const passed = findPassedRun(lockFile, treeBefore.tree, tools, {
      settings,
      ignored,
    });
    if (passed !== undefined) {
      console.log(`${SKIPPED_WORD} ${skippedWords(passed)}`);
      process.exit(0);
    }
  }
  // The landing's two words are for this run only, never for a run one of its tests starts.
  delete process.env[RECORD_ENV];
  delete process.env[SKIP_PASSED_ENV];
  // The branch's new and changed test files pass on every machine first (task P32.SS1.SH2.T3). Not asked of a landing:
  // it runs the merged tree, whose commit is on this machine alone, and its branch was asked when it reported done.
  if (whole && settings === "") {
    const { longCheck } = await import("../src/new-tests-everywhere.ts");
    const keepRefusal = startWholeRun(".");
    const no = await longCheck(".");
    if (no !== undefined) {
      console.error(`FAILED: ${no.refusal}`);
      // On record as a red whole test, so that the landing gate names the red tests.
      if (keepRefusal !== undefined)
        console.log(`NOTE: ${await keepRefusal(no.outcome)}`);
      process.exit(1);
    }
  }
  // The machine's test queue (tasks P10.SS1.SH1.T235 and P30.SS1.SH1.T71): a landing check is never
  // failed by load from other suites. The holder tells its own children, so a nested run never waits.
  let release: () => void;
  try {
    release = await takeTestLock({ log: (l) => console.log(l) });
  } catch (e) {
    console.error(`FAILED: ${(e as Error).message}`);
    process.exit(1);
  }
  const held = testLockPath();
  if (held !== null) process.env[TEST_LOCK_HELD_ENV] = held;
  process.on("exit", () => release());
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      release();
      process.exit(130);
    });
  // The result of a run of every file is kept for its commit (src/whole-test-result.ts). Not a landing's own: it is
  // of the merged tree, not of a branch's commit, and writing it would change what `ignoredMark` sees.
  const keep = whole && settings === "" ? startWholeRun(".") : undefined;
  const groups = splitGroups(files, GROUP_COUNT);
  const untrackedBefore = untrackedFiles();
  const parallel = parallelFrom(process.env);
  const started = Date.now();
  console.log(
    `${files.length} files in ${groups.length} groups, ${Math.min(parallel, groups.length)} groups at once (FLEET_TEST_PARALLEL sets it)`,
  );
  // Groups run side by side; each one's output is kept and printed whole, in group order, so the
  // log reads as if they ran one after another.
  const kept: string[] = groups.map(() => "");
  const done: boolean[] = groups.map(() => false);
  let printed = 0;
  const flush = (): void => {
    while (printed < groups.length && done[printed]) {
      process.stdout.write(kept[printed] as string);
      kept[printed] = "";
      printed++;
    }
  };
  const results = await runPool(groups, parallel, async (g, i) => {
    const label = `group ${i + 1} of ${groups.length}`;
    const write = (s: string): void => {
      kept[i] += s;
    };
    write(`\n=== ${label}: ${g.length} files ===\n`);
    const groupStarted = Date.now();
    const first = await runSplitting(
      g,
      runGroup(label, write),
      (f, code, stalled) =>
        write(
          `\nBun ${stalled ? "looped without end" : `crashed (exit code ${code})`} running ${f.length} files; running them again as two halves\n`,
        ),
    );
    // Within the group's own time limit, so a run with a real failure still ends before the landing's step limit.
    const left = () =>
      Math.max(60_000, groupLimitMs(process.env) - (Date.now() - groupStarted));
    const r = await runAgain(first, runGroup(label, write, left), (l) => {
      write(`\n${l}\n`);
      console.log(`... ${label}: ${l}`);
    });
    write(
      `=== ${label} ended in ${Math.round((Date.now() - started) / 1000)} s ===\n`,
    );
    done[i] = true;
    flush();
    return r;
  });
  const s = summarize(results);
  const untrackedAfter = untrackedFiles();
  const strays =
    untrackedBefore === null || untrackedAfter === null
      ? []
      : strayProblems(untrackedBefore, untrackedAfter);
  console.log(`\n${s.line}`);
  const secs = Math.round((Date.now() - started) / 1000);
  console.log(
    `TIME: ${Math.floor(secs / 60)} min ${secs % 60} s for the whole test run`,
  );
  const chance = results.flatMap((r) => r.passedAfter ?? []);
  if (chance.length > 0) {
    try {
      const file = chanceFile();
      const counts = noteChance(file, chance, new Date().toISOString());
      chance.forEach((f, i) => {
        s.notes.push(
          `${f.file} has failed first and passed after ${counts[i]} time(s) on this machine; ${file} keeps the count`,
        );
      });
    } catch (e) {
      s.notes.push(
        `the files that failed first and passed after were not counted: ${(e as Error).message}`,
      );
    }
  }
  for (const n of s.notes) console.log(`NOTE: ${n}`);
  for (const p of [...s.problems, ...strays]) console.error(`FAILED: ${p}`);
  const ok = s.ok && strays.length === 0;
  if (keep !== undefined)
    console.log(`NOTE: ${await keep(outcomeOf(results, strays))}`);
  if (
    ok &&
    lockFile !== null &&
    treeBefore?.clean &&
    tools !== undefined &&
    ignored !== undefined
  ) {
    const treeAfter = treeOfFolder(".");
    if (treeAfter?.clean && treeAfter.tree === treeBefore.tree) {
      try {
        recordPassedRun(lockFile, {
          ...tools,
          tree: treeBefore.tree,
          at: new Date().toISOString(),
          cwd: process.cwd(),
          pass: s.pass,
          skip: s.skip,
          settings,
          ignored,
        });
        console.log(
          `RECORDED: tree ${treeBefore.tree.slice(0, 12)} passed whole in this landing's check; for ${PASSED_MAX_AGE_HOURS} hours a landing of this exact tree, with the same check, settings and packages, will not run the tests again`,
        );
      } catch (e) {
        console.log(`NOTE: the pass was not recorded: ${(e as Error).message}`);
      }
    }
  } else if (ok && forLanding && treeBefore?.clean === false)
    console.log(
      "NOTE: the pass was not recorded: the folder has changes git has not committed",
    );
  process.exit(ok ? 0 : 1);
}
