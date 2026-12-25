// Task P30.SS1.SH1.T71: no run twice for the same code. A landing's whole run that passed is recorded
// with the git tree hash, the platform, the tool versions, the check's settings and what git ignores
// in the folder; a landing whose merged tree has such a record from this machine, a day old at most,
// does not run the suite again and says so; any difference runs it. An agent's own run records nothing.
// Throwaway repositories, a throwaway FLEET_HOME and the test's own lock file in a temporary
// folder; the machine's real records are never touched.
// The same command on macOS and Windows: bun test --timeout 120000 test/test-passed.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runRepoCheck } from "../src/merge-guard.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { TEST_LOCK_HELD_ENV } from "../src/test-lock.ts";
import {
  checkSettings,
  findPassedRun,
  ignoredMark,
  PASSED_MAX_AGE_HOURS,
  type PassedRun,
  passedDir,
  RECORD_ENV,
  recordPassedRun,
  runTools,
  SKIP_PASSED_ENV,
  skippedWords,
  treeOfCommit,
  treeOfFolder,
} from "../src/test-passed.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-passed-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const lockFile = () => join(base, `lock${n++}`);
/** The real runner, by its full name, so a throwaway repository's check can run it. */
const RUNNER = join(import.meta.dir, "..", "scripts", "test-all.ts").replaceAll(
  "\\",
  "/",
);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The lines the repository's one test wrote: one for each time it really ran. */
function ran(marks: string): number {
  return existsSync(marks)
    ? readFileSync(marks, "utf8").split("\n").filter(Boolean).length
    : 0;
}

/**
 * A repository whose check is the real runner over one test, with one accepted Task t1. The test
 * adds a line to `marks` each time it runs.
 */
async function repo(marks: string): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  const files: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: "passed-test", version: "1.0.0", scripts: { check: `bun ${RUNNER}` } }, null, 2)}\n`,
    "one.test.ts": [
      'import { test } from "bun:test";',
      'import { appendFileSync } from "node:fs";',
      `test("it runs", () => appendFileSync(${JSON.stringify(marks)}, "ran\\n"));`,
      "",
    ].join("\n"),
    "biome.json": '{ "root": true }\n',
    "tsconfig.json": "{}\n",
    ".gitignore": "node_modules\n.fleet/\n",
  };
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(dir, f), text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, { level: "sprint", id: "s1", parent: "SS1", title: "S" });
  await addItem(dir, {
    level: "task",
    id: "t1",
    parent: "s1",
    title: "Add a file",
    desc: "",
  });
  await acceptItem(dir, "t1", "accepted for the test");
  return dir;
}

/** A commit on t1's berth branch that writes `files`; the berth's folder. */
function work(dir: string, files: Record<string, string>): string {
  const { berth } = getBerth(dir, "t1", { ship: "s1" });
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(berth.path, f), text);
  git(berth.path, "add", "-A", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", "work t1");
  return berth.path;
}

/** Run the real runner in `cwd` as an agent would (`bun run test`), with the test's own lock. */
function suite(
  cwd: string,
  lock: string,
  args: string[] = [],
  more: Record<string, string> = {},
): { code: number | null; out: string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_TEST_LOCK: lock,
    FLEET_TEST_LOCK_POLL_MS: "20",
    ...more,
  };
  delete env[TEST_LOCK_HELD_ENV];
  if (more[SKIP_PASSED_ENV] === undefined) delete env[SKIP_PASSED_ENV];
  if (more[RECORD_ENV] === undefined) delete env[RECORD_ENV];
  const r = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** Run `fn` with the landing's environment pointed at the test's own lock. */
async function withLock<T>(
  lock: string,
  more: Record<string, string>,
  fn: () => Promise<T>,
): Promise<T> {
  const set: Record<string, string> = {
    FLEET_TEST_LOCK: lock,
    FLEET_TEST_LOCK_POLL_MS: "20",
    ...more,
  };
  const before = [...Object.keys(set), TEST_LOCK_HELD_ENV].map(
    (k) => [k, process.env[k]] as const,
  );
  Object.assign(process.env, set);
  delete process.env[TEST_LOCK_HELD_ENV];
  try {
    return await fn();
  } finally {
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

const tools = {
  host: "mac",
  platform: "darwin",
  arch: "arm64",
  os: "25.1.0",
  bun: "1.5.0",
  git: "git version 2.50.1",
};
const AT = "2026-12-25T09:43:00.000Z";
const passed = (tree: string): PassedRun => ({
  ...tools,
  tree,
  at: AT,
  cwd: "/check/t1",
  pass: 9000,
  skip: 12,
  settings: "s1",
  ignored: "i1",
});
/** What a landing looks for, an hour after the record was made. */
const want = { settings: "s1", ignored: "i1", now: Date.parse(AT) + 3600_000 };
/** The mark a landing's check hands its suite, in these tests. */
const LANDING = { [RECORD_ENV]: "the-landing" };

describe("the record of a run that passed whole", () => {
  test("is found again for the same tree, machine, system and tool versions; any difference finds none", () => {
    const lock = lockFile();
    const tree = "a".repeat(40);
    expect(findPassedRun(lock, tree, tools, want)).toBeUndefined();
    recordPassedRun(lock, passed(tree));
    expect(readdirSync(passedDir(lock))).toEqual([`${tree}.json`]);
    expect(findPassedRun(lock, tree, tools, want)).toEqual(passed(tree));
    expect(findPassedRun(lock, "b".repeat(40), tools, want)).toBeUndefined();
    for (const k of Object.keys(tools) as (keyof typeof tools)[])
      expect(
        findPassedRun(lock, tree, { ...tools, [k]: `${tools[k]}x` }, want),
      ).toBeUndefined();
    // Another lock file is another machine's worth of records.
    expect(findPassedRun(lockFile(), tree, tools, want)).toBeUndefined();
  });

  test("another check or setting, other ignored files, or a record over a day old finds none", () => {
    const lock = lockFile();
    const tree = "e".repeat(40);
    recordPassedRun(lock, passed(tree));
    expect(
      findPassedRun(lock, tree, tools, { ...want, settings: "s2" }),
    ).toBeUndefined();
    expect(
      findPassedRun(lock, tree, tools, { ...want, settings: "" }),
    ).toBeUndefined();
    expect(
      findPassedRun(lock, tree, tools, { ...want, ignored: "i2" }),
    ).toBeUndefined();
    // The landing's first look, before the packages are installed, does not know the folder yet.
    expect(
      findPassedRun(lock, tree, tools, { settings: "s1", now: want.now }),
    ).toEqual(passed(tree));
    const hour = 3600_000;
    const at = Date.parse(AT);
    const aged = (now: number) =>
      findPassedRun(lock, tree, tools, { ...want, now });
    expect(aged(at + PASSED_MAX_AGE_HOURS * hour)).toEqual(passed(tree));
    expect(aged(at + PASSED_MAX_AGE_HOURS * hour + 1)).toBeUndefined();
    // Dated ahead of now: not this machine's clock.
    expect(aged(at - hour)).toBeUndefined();
    // A record from before these were kept (no settings, no ignored files) never counts.
    const old = JSON.parse(
      readFileSync(join(passedDir(lock), `${tree}.json`), "utf8"),
    ) as Record<string, unknown>;
    delete old.ignored;
    writeFileSync(join(passedDir(lock), `${tree}.json`), JSON.stringify(old));
    expect(
      findPassedRun(lock, tree, tools, { settings: "s1", now: want.now }),
    ).toBeUndefined();
  });

  test("a record with a tool version unknown never counts", () => {
    const lock = lockFile();
    const tree = "c".repeat(40);
    recordPassedRun(lock, { ...passed(tree), bun: "" });
    expect(
      findPassedRun(lock, tree, { ...tools, bun: "" }, want),
    ).toBeUndefined();
  });

  test("the words say which tree passed, when, where and with what", () => {
    expect(skippedWords(passed("d".repeat(40)))).toBe(
      "the tests were not run again: this exact tree (dddddddddddd) passed whole in a landing's check on this machine at 2026-12-25T09:43:00.000Z in /check/t1 (9000 pass, 12 skip), on the same system with the same Bun 1.5.0 and git version 2.50.1, the same check and settings and the same installed packages",
    );
  });

  test("this machine's tools are all known", () => {
    const t = runTools();
    for (const v of Object.values(t)) expect(v).not.toBe("");
    expect(t.bun).toBe(Bun.version);
  });

  test("a folder's tree is clean only when it is exactly its commit", async () => {
    const dir = await repo(join(base, `marks${n++}`));
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    expect(treeOfFolder(dir)).toEqual({ tree, clean: true });
    expect(treeOfCommit(dir, "HEAD")).toBe(tree);
    writeFileSync(join(dir, "new.txt"), "x\n");
    expect(treeOfFolder(dir)).toEqual({ tree, clean: false });
    rmSync(join(dir, "new.txt"));
    writeFileSync(join(dir, "tsconfig.json"), "{ }\n");
    expect(treeOfFolder(dir)).toEqual({ tree, clean: false });
    expect(treeOfFolder(base)).toBeUndefined();
  });

  test("the check's mark changes with a step or a setting that changes a run, not with the queue's own", () => {
    const steps = ["bun install --frozen-lockfile", "bun run check"];
    const m = checkSettings(steps, { PATH: "/a" });
    expect(m).toMatch(/^[0-9a-f]{32}$/);
    expect(checkSettings(steps, { PATH: "/b" })).toBe(m);
    expect(
      checkSettings(steps, {
        FLEET_TEST_TASK: "t1",
        FLEET_TEST_LOCK_HELD: "/x",
        FLEET_TEST_SKIP_PASSED: "1",
      }),
    ).toBe(m);
    expect(checkSettings([...steps, "bun run more"], {})).not.toBe(m);
    expect(
      checkSettings([steps[1] as string, steps[0] as string], {}),
    ).not.toBe(m);
    for (const k of ["CI", "TZ", "NODE_ENV", "BUN_CONFIG_X", "FLEET_UI_TESTS"])
      expect(checkSettings(steps, { [k]: "1" })).not.toBe(m);
    expect(checkSettings(steps, { CI: "1" })).not.toBe(
      checkSettings(steps, { CI: "2" }),
    );
  });

  test("what git ignores in a folder has a mark: a package's version, a .env's content, a built file", async () => {
    const dir = await repo(join(base, `marks${n++}`));
    writeFileSync(
      join(dir, ".gitignore"),
      "node_modules\n.fleet/\n.env\ndist/\n",
    );
    git(dir, "commit", "-q", "-am", "ignore more");
    const pkg = (version: string) => {
      mkdirSync(join(dir, "node_modules", "@s", "p"), { recursive: true });
      writeFileSync(
        join(dir, "node_modules", "@s", "p", "package.json"),
        JSON.stringify({ name: "@s/p", version }),
      );
    };
    pkg("1.0.0");
    writeFileSync(join(dir, ".env"), "A=1\n");
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "out.js"), "1;\n");
    // Git sees none of it.
    expect(treeOfFolder(dir)?.clean).toBe(true);
    const m = ignoredMark(dir);
    expect(m).toMatch(/^[0-9a-f]{32}$/);
    expect(ignoredMark(dir)).toBe(m);
    pkg("1.0.1");
    expect(ignoredMark(dir)).not.toBe(m);
    pkg("1.0.0");
    expect(ignoredMark(dir)).toBe(m);
    writeFileSync(join(dir, ".env"), "A=2\n");
    expect(ignoredMark(dir)).not.toBe(m);
    writeFileSync(join(dir, ".env"), "A=1\n");
    writeFileSync(join(dir, "dist", "out.js"), "12;\n");
    expect(ignoredMark(dir)).not.toBe(m);
    writeFileSync(join(dir, "dist", "out.js"), "1;\n");
    writeFileSync(join(dir, "dist", "more.js"), "");
    expect(ignoredMark(dir)).not.toBe(m);
    expect(ignoredMark(join(base, "no-such-folder"))).toBeUndefined();
  });
});

describe("the suite records only a landing's whole run of a clean tree", () => {
  test("an agent's own whole pass is never recorded, and never stands in for a run", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    let r = suite(dir, lock);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("RECORDED:");
    expect(existsSync(passedDir(lock))).toBe(false);
    expect(ran(marks)).toBe(1);
    // Asking for a record without a landing's mark changes nothing: it runs.
    r = suite(dir, lock, [], { [SKIP_PASSED_ENV]: "1" });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("SKIPPED:");
    expect(ran(marks)).toBe(2);
    expect(existsSync(passedDir(lock))).toBe(false);
  });

  test("a landing's whole pass is recorded; a run of named files, a slice, a changed folder or a failing run never is", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const records = () =>
      existsSync(passedDir(lock)) ? readdirSync(passedDir(lock)) : [];

    // Some files only.
    let r = suite(dir, lock, ["./one.test.ts"], LANDING);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("RECORDED:");
    r = suite(dir, lock, ["--slice=1/1"], LANDING);
    expect(r.code).toBe(0);
    expect(records()).toEqual([]);

    // A file git has not committed.
    writeFileSync(join(dir, "note.txt"), "not committed\n");
    r = suite(dir, lock, [], LANDING);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "NOTE: the pass was not recorded: the folder has changes git has not committed",
    );
    expect(records()).toEqual([]);
    rmSync(join(dir, "note.txt"));

    // A failing run.
    writeFileSync(
      join(dir, "two.test.ts"),
      'import { expect, test } from "bun:test";\ntest("no", () => expect(1).toBe(2));\n',
    );
    git(dir, "add", "two.test.ts");
    git(dir, "commit", "-q", "-m", "a failing test");
    r = suite(dir, lock, [], LANDING);
    expect(r.code).toBe(1);
    expect(records()).toEqual([]);
    git(dir, "rm", "-q", "two.test.ts");
    git(dir, "commit", "-q", "-m", "take it out");

    // The whole suite, clean, passing.
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    const ignored = ignoredMark(dir) as string;
    r = suite(dir, lock, [], LANDING);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `RECORDED: tree ${tree.slice(0, 12)} passed whole in this landing's check`,
    );
    expect(records()).toEqual([`${tree}.json`]);
    expect(
      findPassedRun(lock, tree, runTools(), {
        settings: "the-landing",
        ignored,
      }),
    ).toMatchObject({ tree, pass: 1, cwd: realpathSync(dir) });

    // An agent's own run of the same tree still runs; only a landing asks for the record.
    const before = ran(marks);
    r = suite(dir, lock);
    expect(r.out).not.toContain("SKIPPED:");
    expect(ran(marks)).toBe(before + 1);
    // The same landing check does not.
    const again = { ...LANDING, [SKIP_PASSED_ENV]: "1" };
    r = suite(dir, lock, [], again);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `SKIPPED: the tests were not run again: this exact tree (${tree.slice(0, 12)}) passed whole in a landing's check on this machine`,
    );
    expect(ran(marks)).toBe(before + 1);
    // Another package version in the folder, which git does not see: it runs.
    mkdirSync(join(dir, "node_modules", "p"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules", "p", "package.json"),
      '{ "name": "p", "version": "2.0.0" }\n',
    );
    expect(treeOfFolder(dir)).toEqual({ tree, clean: true });
    r = suite(dir, lock, [], again);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("SKIPPED:");
    expect(ran(marks)).toBe(before + 2);
    // That run is on record with the folder as it is now. A landing with another check or
    // setting still runs.
    r = suite(dir, lock, [], {
      [SKIP_PASSED_ENV]: "1",
      [RECORD_ENV]: "another-check",
    });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("SKIPPED:");
    expect(ran(marks)).toBe(before + 3);
  });
});

// The review of 25 Dec, point 9.
describe("what the review asked a test for", () => {
  test("a folder that changed during the run is not recorded: a test that changes a file git follows", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    writeFileSync(
      join(dir, "leaves.test.ts"),
      'import { test } from "bun:test";\nimport { writeFileSync } from "node:fs";\ntest("changes a file", () => writeFileSync("tsconfig.json", "{ }\\n"));\n',
    );
    git(dir, "add", "leaves.test.ts");
    git(dir, "commit", "-q", "-m", "a test that changes a file git follows");
    // Clean as the run begins.
    expect(treeOfFolder(dir)?.clean).toBe(true);
    const r = suite(dir, lock, [], LANDING);
    if (r.code !== 0) console.log(r.out);
    expect(r.code).toBe(0);
    expect(r.out).toContain("TOTAL: 2 pass, 0 skip, 0 fail");
    expect(treeOfFolder(dir)?.clean).toBe(false);
    expect(r.out).not.toContain("RECORDED:");
    expect(existsSync(passedDir(lock))).toBe(false);
  });

  test("a commit made during the run is not recorded either: the tree is another by the end", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    writeFileSync(
      join(dir, "commits.test.ts"),
      [
        'import { test } from "bun:test";',
        'import { spawnSync } from "node:child_process";',
        'import { writeFileSync } from "node:fs";',
        'test("commits", () => {',
        '  writeFileSync("made.txt", "x\\n");',
        '  spawnSync("git", ["add", "made.txt"]);',
        '  spawnSync("git", ["commit", "-q", "-m", "made during the run"]);',
        "});",
        "",
      ].join("\n"),
    );
    git(dir, "add", "commits.test.ts");
    git(dir, "commit", "-q", "-m", "a test that commits");
    const before = git(dir, "rev-parse", "HEAD^{tree}");
    const r = suite(dir, lock, [], LANDING);
    expect(r.code).toBe(0);
    // Clean again by the end, and another tree.
    expect(treeOfFolder(dir)?.clean).toBe(true);
    expect(git(dir, "rev-parse", "HEAD^{tree}")).not.toBe(before);
    expect(r.out).not.toContain("RECORDED:");
    expect(existsSync(passedDir(lock))).toBe(false);
  });

  test("a landing check hands on its own words only: a skip or a mark it was started with never reaches its steps", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const seen = join(base, `seen${n++}.json`);
    writeFileSync(
      join(dir, "says.ts"),
      `require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ skip: process.env.${SKIP_PASSED_ENV} ?? null, record: process.env.${RECORD_ENV} ?? null, kind: process.env.FLEET_TEST_KIND ?? null }));\n`,
    );
    git(dir, "add", "says.ts");
    git(dir, "commit", "-q", "-m", "a step that says what it was given");
    const commit = git(dir, "rev-parse", "HEAD");
    // As when the landing itself runs inside another landing's suite, or a shell that has them.
    const r = await withLock(
      lock,
      { [SKIP_PASSED_ENV]: "1", [RECORD_ENV]: "someone-elses" },
      () => runRepoCheck(dir, commit, "t1", "bun says.ts"),
    );
    expect(r).toMatchObject({ ran: true, ok: true });
    const got = JSON.parse(readFileSync(seen, "utf8")) as Record<
      string,
      string | null
    >;
    // No record of this tree: nothing may be skipped.
    expect(got.skip).toBeNull();
    // The mark is this check's own.
    expect(got.record).toMatch(/^[0-9a-f]{32}$/);
    expect(got.record).not.toBe("someone-elses");
    expect(got.kind).toBe("landing");
  });
});

describe("a landing whose merged tree already passed", () => {
  test("does not run the tests again, takes no place in the queue, and its report says why", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const berth = work(dir, { "one.txt": "1\n" });
    const tree = git(berth, "rev-parse", "HEAD^{tree}");
    // The agent's own whole run, in its own folder: it runs and leaves no record.
    expect(suite(berth, lock).code).toBe(0);
    expect(ran(marks)).toBe(1);
    expect(existsSync(passedDir(lock))).toBe(false);
    // A landing's check of this tree passes (a landing that then did not finish, say).
    const first = await withLock(lock, {}, () =>
      runRepoCheck(dir, git(berth, "rev-parse", "HEAD"), "t1"),
    );
    expect(first).toMatchObject({ ran: true, ok: true });
    expect((first as { notes?: string[] }).notes).toBeUndefined();
    expect(ran(marks)).toBe(2);
    expect(readdirSync(passedDir(lock))).toEqual([`${tree}.json`]);

    // Another suite holds the machine's one run place the whole time: the landing does not wait.
    writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, cwd: "/another/suite", started: "" }),
    );
    const out: string[] = [];
    const err: string[] = [];
    const code = await withLock(
      lock,
      { FLEET_TEST_RUNS: "1", FLEET_TEST_LOCK_WAIT_MINUTES: "0.05" },
      async () =>
        main(
          ["ship", "merge", "t1", "--repo", dir],
          (l) => out.push(l),
          (l) => err.push(l),
        ),
    );
    expect(err.join("\n")).toContain(
      `fleetctl ship: the check: the tests were not run again: this exact tree (${tree.slice(0, 12)}) passed whole in a landing's check on this machine`,
    );
    expect(code).toBe(0);
    expect(git(dir, "rev-parse", "main^{tree}")).toBe(tree);
    // No second run by a landing.
    expect(ran(marks)).toBe(2);
    expect(
      readLedger(ledgerPath(dir)).records.some(
        (r) => r.kind === "ship.merge-refused",
      ),
    ).toBe(false);
  });

  test("one byte of difference runs them", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const berth = work(dir, { "one.txt": "1\n" });
    const first = await withLock(lock, {}, () =>
      runRepoCheck(dir, git(berth, "rev-parse", "HEAD"), "t1"),
    );
    expect(first).toMatchObject({ ran: true, ok: true });
    expect(ran(marks)).toBe(1);
    // One byte more, committed after the check that passed.
    work(dir, { "one.txt": "12\n" });
    const tree = git(berth, "rev-parse", "HEAD^{tree}");
    const err: string[] = [];
    const code = await withLock(lock, {}, async () =>
      main(
        ["ship", "merge", "t1", "--repo", dir],
        () => {},
        (l) => err.push(l),
      ),
    );
    expect(err.join("\n")).not.toContain("not run again");
    expect(code).toBe(0);
    expect(ran(marks)).toBe(2);
    // The landing's own whole pass is on record now, for this tree.
    expect(readdirSync(passedDir(lock)).sort()).toContain(`${tree}.json`);
  });

  test("the landing check itself: its record skips the next run and is named; another tool version, or a day gone by, runs it", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const commit = git(dir, "rev-parse", "HEAD");
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    const check = () =>
      withLock(lock, {}, () => runRepoCheck(dir, commit, "t1"));
    const notes = (r: unknown) => (r as { notes?: string[] }).notes;
    let r = await check();
    expect(r).toMatchObject({ ran: true, ok: true });
    expect(notes(r)).toBeUndefined();
    expect(ran(marks)).toBe(1);
    r = await check();
    expect(r).toMatchObject({ ran: true, ok: true });
    expect(notes(r)?.[0]).toStartWith(
      `the tests were not run again: this exact tree (${tree.slice(0, 12)})`,
    );
    expect(ran(marks)).toBe(1);
    // The same tree, passed with another Bun: not this machine's tools, so it runs.
    const file = join(passedDir(lock), `${tree}.json`);
    const kept = JSON.parse(readFileSync(file, "utf8")) as PassedRun;
    writeFileSync(file, JSON.stringify({ ...kept, bun: "0.0.1" }));
    r = await check();
    expect(r).toMatchObject({ ran: true, ok: true });
    expect(notes(r)).toBeUndefined();
    expect(ran(marks)).toBe(2);
    // The record that run left, made to look over a day old: it runs.
    const fresh = JSON.parse(readFileSync(file, "utf8")) as PassedRun;
    expect(fresh.bun).toBe(Bun.version);
    const longAgo = new Date(
      Date.now() - (PASSED_MAX_AGE_HOURS + 1) * 3600_000,
    ).toISOString();
    writeFileSync(file, JSON.stringify({ ...fresh, at: longAgo }));
    r = await check();
    expect(notes(r)).toBeUndefined();
    expect(ran(marks)).toBe(3);
  });
});
