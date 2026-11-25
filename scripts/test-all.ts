// `bun run test`: run every test file in a few separate Bun processes and print one total.
//
// Why: on one Windows PC, a single Bun 1.4.2 process running all ~150 files sometimes ends with
// "panic(main thread): Segmentation fault" and no test named (ticket 33). Smaller processes have
// never crashed. Nothing is skipped: every file runs, with the same flags and the same preload
// (bunfig.toml) as `bun test <file>`. Same command on macOS and Windows.
import { Glob } from "bun";

export const GROUP_COUNT = 4;
export const TIMEOUT_MS = "120000";
/** A group that dies without printing Bun's totals is run again this many times. */
export const CRASH_RETRIES = 2;

export type Counts = { pass: number; fail: number; skip: number };
export type GroupResult = {
  files: string[];
  exitCode: number | null;
  counts: Counts | null;
  /** How many times the group was run again after Bun itself crashed. */
  retries?: number;
};

/** Only a Bun crash (no totals printed) is run again. A group that reports failures never is. */
export function shouldRetry(r: GroupResult, retriesDone: number): boolean {
  return r.counts === null && retriesDone < CRASH_RETRIES;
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
    if (r.retries) {
      notes.push(
        `group ${i + 1} was run again ${r.retries} time(s) after a Bun crash`,
      );
    }
    if (r.counts === null) {
      problems.push(
        `${name} crashed or printed no totals (exit code ${r.exitCode})`,
      );
      return;
    }
    pass += r.counts.pass;
    fail += r.counts.fail;
    skip += r.counts.skip;
    if (r.exitCode !== 0) {
      problems.push(
        `${name} failed (exit code ${r.exitCode}, ${r.counts.fail} failing tests)`,
      );
    }
  });
  const line = `TOTAL: ${pass} pass, ${skip} skip, ${fail} fail across ${results.length} groups`;
  return { pass, fail, skip, line, problems, notes, ok: problems.length === 0 };
}

async function runGroup(files: string[]): Promise<GroupResult> {
  const proc = Bun.spawn(
    [process.execPath, "test", "--timeout", TIMEOUT_MS, ...files],
    { stdout: "pipe", stderr: "pipe", stdin: "ignore" },
  );
  let text = "";
  const pump = async (
    stream: ReadableStream<Uint8Array>,
    out: NodeJS.WriteStream,
  ) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const s = decoder.decode(chunk, { stream: true });
      text += s;
      out.write(s);
    }
  };
  await Promise.all([
    pump(proc.stdout, process.stdout),
    pump(proc.stderr, process.stderr),
  ]);
  const exitCode = await proc.exited;
  return { files, exitCode, counts: parseCounts(text) };
}

if (import.meta.main) {
  const files = [
    ...new Glob("**/*.test.{ts,tsx,js,jsx}").scanSync({ cwd: ".", dot: false }),
  ]
    .filter((f) => !f.includes("node_modules"))
    .map((f) => `./${f.replaceAll("\\", "/")}`)
    .sort();
  if (files.length === 0) {
    console.error("no test files found");
    process.exit(1);
  }
  const groups = splitGroups(files, GROUP_COUNT);
  const results: GroupResult[] = [];
  for (const [i, g] of groups.entries()) {
    console.log(
      `\n=== group ${i + 1} of ${groups.length}: ${g.length} files ===`,
    );
    let r = await runGroup(g);
    let retries = 0;
    while (shouldRetry(r, retries)) {
      retries++;
      console.error(
        `
Bun crashed in group ${i + 1} (exit code ${r.exitCode}); running the whole group again (${retries} of ${CRASH_RETRIES})`,
      );
      r = await runGroup(g);
    }
    results.push({ ...r, retries });
  }
  const s = summarize(results);
  console.log(`\n${s.line}`);
  for (const n of s.notes) console.log(`NOTE: ${n}`);
  for (const p of s.problems) console.error(`FAILED: ${p}`);
  process.exit(s.ok ? 0 : 1);
}
