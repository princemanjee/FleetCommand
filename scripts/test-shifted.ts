// `bun run test:shifted [test files...]` (task P32.SS1.SH2.T4): run tests with the clock they see moved 1 day
// ahead, 8 days ahead and to 1 s before midnight UTC (test/shifted-clock.ts), and name each test that is red
// only then. With no file named it runs every test file (the weekly run). `--added` runs only the test files
// this branch adds, and is a step of `bun run check`. `--root <dir>` runs another repository.
//
// Each file has a Bun process of its own, so every file starts just before midnight in that run. A file that
// ends within the second never passes midnight: it only sees the last second of the day. A test that fails is
// run again without the date moved, so a test that is broken today is not blamed on the date.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { forkPoint } from "../src/fork-point.ts";
import {
  TEST_LOCK_HELD_ENV,
  takeTestLock,
  testLockPath,
} from "../src/test-lock.ts";
import { RECORD_ENV, SKIP_PASSED_ENV } from "../src/test-passed.ts";
import { parallelFrom, runPool } from "./test-all.ts";

const DAY = 86_400_000;
/** How long before midnight UTC a file of the midnight run starts. */
const BEFORE_MIDNIGHT_MS = 1_000;
const FILE_LIMIT_MS = 20 * 60_000;
/** The name a file's own failure goes by: it did not run to the end, so no test of it can be named. */
const WHOLE_FILE = "(the file itself)";

export interface Scenario {
  name: string;
  /** The date the tests see (for the midnight run, the one they pass into). */
  date: string;
  /** FLEET_TEST_CLOCK_DAYS for a process started at `now`. */
  days: (now: number) => number;
}

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const midnightAfter = (ms: number): number => (Math.floor(ms / DAY) + 1) * DAY;

export function scenarios(now: number): Scenario[] {
  const ahead = (n: number): Scenario => ({
    name: n === 1 ? "1 day ahead" : `${n} days ahead`,
    date: dateOf(now + n * DAY),
    days: () => n,
  });
  return [
    ahead(1),
    ahead(8),
    {
      name: "across midnight UTC",
      date: dateOf(midnightAfter(now)),
      days: (at) => (midnightAfter(at) - BEFORE_MIDNIGHT_MS - at) / DAY,
    },
  ];
}

function git(root: string, args: string[]): string[] {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${r.stderr ?? r.error}`);
  return r.stdout.split(/\r?\n/).filter((l) => l.length > 0);
}

/** `origin/main`, else `main`; a local main may be far behind, and a clone may have none. */
function mainRef(root: string): string | undefined {
  return ["refs/remotes/origin/main", "refs/heads/main"].find(
    (ref) =>
      spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
        cwd: root,
      }).status === 0,
  );
}

/** The test files this branch adds to main, committed or not; undefined when there is no main. */
export function addedTests(root: string): string[] | undefined {
  const main = mainRef(root);
  if (main === undefined) return undefined;
  const base = forkPoint(root, main, "HEAD");
  if (base === undefined) throw new Error(`git found no fork from ${main}`);
  return [
    ...new Set([
      ...git(root, ["diff", "--name-only", "--diff-filter=A", base]),
      ...git(root, ["ls-files", "--others", "--exclude-standard"]),
    ]),
  ]
    .filter((f) => /\.test\.tsx?$/.test(f))
    .sort();
}

function allTests(root: string): string[] {
  return (readdirSync(join(root, "test"), { recursive: true }) as string[])
    .map((f) => `test/${f.replaceAll("\\", "/")}`)
    .filter((f) => /\.test\.tsx?$/.test(f))
    .sort();
}

const unescapeXml = (s: string): string =>
  s
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/** The failed tests of a JUnit report, as "describe > name". */
function failedIn(xml: string): string[] {
  const out: string[] = [];
  const suites: string[] = [];
  let current = "";
  const tags =
    /<(\/?)(testsuite|testcase|failure|error)\b((?:"[^"]*"|[^">])*?)(\/?)>/g;
  for (const [, close, tag, attrs = "", empty] of xml.matchAll(tags)) {
    const name = unescapeXml(/\sname="([^"]*)"/.exec(attrs)?.[1] ?? "");
    if (tag === "testsuite") {
      if (close) suites.pop();
      else if (!empty) suites.push(name);
    } else if (tag === "testcase" && !close) {
      // The outermost suite is the file.
      current = [...suites.slice(1), name].join(" > ");
    } else if (!close && tag !== "testcase") out.push(current);
  }
  return out;
}

/** Run one test file; the names of what failed in it. `days` undefined: the date is not moved. */
async function runFile(
  root: string,
  file: string,
  report: string,
  days: ((now: number) => number) | undefined,
): Promise<{ failed: string[]; output: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.BUN_OPTIONS;
  delete env.FLEET_TEST_CLOCK_DAYS;
  // The landing's two words are for its own run only: a whole test that a test starts would take itself for a landing.
  delete env[RECORD_ENV];
  delete env[SKIP_PASSED_ENV];
  if (days) env.FLEET_TEST_CLOCK_DAYS = String(days(Date.now()));
  let output = "";
  const code = await new Promise<number | null>((done) => {
    const child = spawn(
      process.execPath,
      [
        "test",
        "--timeout",
        "120000",
        "--reporter=junit",
        `--reporter-outfile=${report}`,
        `./${file}`,
      ],
      { cwd: root, env, timeout: FILE_LIMIT_MS, killSignal: "SIGKILL" },
    );
    const keep = (d: Buffer): void => {
      output = (output + d.toString()).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", () => done(null));
    child.on("close", done);
  });
  let failed: string[] = [];
  try {
    failed = failedIn(readFileSync(report, "utf8"));
  } catch {
    // no report: the process ended before Bun wrote one
  }
  rmSync(report, { force: true });
  if (code !== 0 && failed.length === 0) failed = [WHOLE_FILE];
  return { failed, output };
}

const label = (file: string, name: string): string =>
  name === WHOLE_FILE ? `${file} ${name}` : `${file} > ${name}`;

async function main(args: string[]): Promise<number> {
  let root = process.cwd();
  let added = false;
  const named: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--root") root = resolve(args[++i] ?? "");
    else if (a === "--added") added = true;
    else if (a.startsWith("--")) {
      console.error(`test:shifted: unknown option ${a}`);
      return 2;
    } else named.push(relative(root, resolve(root, a)).replaceAll("\\", "/"));
  }
  const files = added ? addedTests(root) : named;
  if (files === undefined) {
    console.log(
      "test:shifted: no origin/main or main to compare with, so no added test file is run.",
    );
    return 0;
  }
  if (added && files.length === 0) {
    console.log("test:shifted: no test file added by this branch.");
    return 0;
  }
  if (files.length === 0) files.push(...allTests(root));

  const runs = scenarios(Date.now());
  console.log(`test:shifted: ${files.length} test file(s), run on:`);
  for (const s of runs) console.log(`  ${s.date}  ${s.name}`);

  // The machine's test queue: these runs never load the machine beside another suite.
  const release = await takeTestLock({ log: (l) => console.log(l) });
  const held = testLockPath();
  if (held !== null) process.env[TEST_LOCK_HELD_ENV] = held;
  const reports = mkdtempSync(join(tmpdir(), "test-shifted-"));
  /** Each red test: the runs it was red in. */
  const shifted = new Map<string, string[]>();
  const today: string[] = [];
  try {
    let count = 0;
    await runPool(files, parallelFrom(process.env), async (file, i) => {
      const red: { run: string; name: string; output: string }[] = [];
      for (const [n, s] of runs.entries()) {
        const r = await runFile(
          root,
          file,
          join(reports, `${i}-${n}.xml`),
          s.days,
        );
        for (const name of r.failed)
          red.push({ run: s.name, name, output: r.output });
      }
      if (red.length > 0) {
        const plain = await runFile(
          root,
          file,
          join(reports, `${i}.xml`),
          undefined,
        );
        for (const { run, name, output } of red) {
          const key = label(file, name);
          if (
            plain.failed.includes(name) ||
            plain.failed.includes(WHOLE_FILE)
          ) {
            if (!today.includes(key)) today.push(key);
            continue;
          }
          if (!shifted.has(key)) {
            console.log(`\n--- ${key} (${run}) ---\n${output}`);
            shifted.set(key, []);
          }
          shifted.get(key)?.push(run);
        }
      }
      console.log(`... ${++count} of ${files.length}: ${file}`);
    });
  } finally {
    rmSync(reports, { recursive: true, force: true });
    release();
  }

  if (today.length > 0) {
    console.log("\nFailing, but red without the date moved too:");
    for (const key of today.sort()) console.log(`  ${key}`);
  }
  if (shifted.size === 0)
    console.log("\ntest:shifted: no test is red only with the date moved.");
  else {
    console.log(
      `\ntest:shifted: ${shifted.size} red only with the date moved:`,
    );
    for (const [key, where] of [...shifted].sort())
      console.log(`  ${key}  (red: ${where.join(", ")})`);
  }
  return shifted.size > 0 || today.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
