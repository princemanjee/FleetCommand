// Task P30.SS1.SH1.T71: no run twice for the same code. A whole run that passed is recorded with
// the git tree hash, the platform and the tool versions; a landing whose merged tree has such a
// record from this machine does not run the suite again and says so; one byte of difference runs
// it. Throwaway repositories, a throwaway FLEET_HOME and the test's own lock file in a temporary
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
  findPassedRun,
  type PassedRun,
  passedDir,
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
const passed = (tree: string): PassedRun => ({
  ...tools,
  tree,
  at: "2026-12-25T09:43:00.000Z",
  cwd: "/berth/t1",
  pass: 9000,
  skip: 12,
});

describe("the record of a run that passed whole", () => {
  test("is found again for the same tree, machine, system and tool versions; any difference finds none", () => {
    const lock = lockFile();
    const tree = "a".repeat(40);
    expect(findPassedRun(lock, tree, tools)).toBeUndefined();
    recordPassedRun(lock, passed(tree));
    expect(readdirSync(passedDir(lock))).toEqual([`${tree}.json`]);
    expect(findPassedRun(lock, tree, tools)).toEqual(passed(tree));
    expect(findPassedRun(lock, "b".repeat(40), tools)).toBeUndefined();
    for (const k of Object.keys(tools) as (keyof typeof tools)[])
      expect(
        findPassedRun(lock, tree, { ...tools, [k]: `${tools[k]}x` }),
      ).toBeUndefined();
    // Another lock file is another machine's worth of records.
    expect(findPassedRun(lockFile(), tree, tools)).toBeUndefined();
  });

  test("a record with a tool version unknown never counts", () => {
    const lock = lockFile();
    const tree = "c".repeat(40);
    recordPassedRun(lock, { ...passed(tree), bun: "" });
    expect(findPassedRun(lock, tree, { ...tools, bun: "" })).toBeUndefined();
  });

  test("the words say which tree passed, when, where and with what", () => {
    expect(skippedWords(passed("d".repeat(40)))).toBe(
      "the tests were not run again: this exact tree (dddddddddddd) passed whole on this machine at 2026-12-25T09:43:00.000Z in /berth/t1 (9000 pass, 12 skip), on the same system with the same Bun 1.5.0 and git version 2.50.1",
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
});

describe("the suite records only a whole run of a clean tree", () => {
  test("a whole pass is recorded; a run of named files, a slice, a changed folder or a failing run never is", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const records = () =>
      existsSync(passedDir(lock)) ? readdirSync(passedDir(lock)) : [];

    // Some files only.
    let r = suite(dir, lock, ["./one.test.ts"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("RECORDED:");
    r = suite(dir, lock, ["--slice=1/1"]);
    expect(r.code).toBe(0);
    expect(records()).toEqual([]);

    // A file git has not committed.
    writeFileSync(join(dir, "note.txt"), "not committed\n");
    r = suite(dir, lock);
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
    r = suite(dir, lock);
    expect(r.code).toBe(1);
    expect(records()).toEqual([]);
    git(dir, "rm", "-q", "two.test.ts");
    git(dir, "commit", "-q", "-m", "take it out");

    // The whole suite, clean, passing.
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    r = suite(dir, lock);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `RECORDED: tree ${tree.slice(0, 12)} passed whole on this machine`,
    );
    expect(records()).toEqual([`${tree}.json`]);
    expect(findPassedRun(lock, tree, runTools())).toMatchObject({
      tree,
      pass: 1,
      cwd: realpathSync(dir),
    });

    // An agent's own run of the same tree still runs; only a landing asks for the record.
    const before = ran(marks);
    r = suite(dir, lock);
    expect(r.out).not.toContain("SKIPPED:");
    expect(ran(marks)).toBe(before + 1);
    r = suite(dir, lock, [], { [SKIP_PASSED_ENV]: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `SKIPPED: the tests were not run again: this exact tree (${tree.slice(0, 12)}) passed whole on this machine`,
    );
    expect(ran(marks)).toBe(before + 1);
  });
});

describe("a landing whose merged tree already passed", () => {
  test("does not run the tests again, takes no place in the queue, and its report says why", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    const berth = work(dir, { "one.txt": "1\n" });
    // The agent's own whole run, in its berth, of the tree the landing will make.
    const mine = suite(berth, lock);
    expect(mine.code).toBe(0);
    expect(mine.out).toContain("RECORDED:");
    expect(ran(marks)).toBe(1);
    const tree = git(berth, "rev-parse", "HEAD^{tree}");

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
      `fleetctl ship: the check: the tests were not run again: this exact tree (${tree.slice(0, 12)}) passed whole on this machine`,
    );
    expect(code).toBe(0);
    expect(git(dir, "rev-parse", "main^{tree}")).toBe(tree);
    // No second run.
    expect(ran(marks)).toBe(1);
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
    expect(suite(berth, lock).out).toContain("RECORDED:");
    expect(ran(marks)).toBe(1);
    // One byte more, committed after the run that passed.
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
    expect(findPassedRun(lock, tree, runTools())).toMatchObject({ tree });
  });

  test("the landing check itself: a record skips the run and is named; another tool version runs it", async () => {
    const marks = join(base, `marks${n++}`);
    const dir = await repo(marks);
    const lock = lockFile();
    expect(suite(dir, lock).out).toContain("RECORDED:");
    const commit = git(dir, "rev-parse", "HEAD");
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    let r = await withLock(lock, {}, () => runRepoCheck(dir, commit, "t1"));
    expect(r).toMatchObject({ ran: true, ok: true });
    expect((r as { notes?: string[] }).notes?.[0]).toStartWith(
      `the tests were not run again: this exact tree (${tree.slice(0, 12)})`,
    );
    expect(ran(marks)).toBe(1);
    // The same tree, passed with another Bun: not this machine's tools, so it runs.
    const file = join(passedDir(lock), `${tree}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        bun: "0.0.1",
      }),
    );
    r = await withLock(lock, {}, () => runRepoCheck(dir, commit, "t1"));
    expect(r).toMatchObject({ ran: true, ok: true });
    expect((r as { notes?: string[] }).notes).toBeUndefined();
    expect(ran(marks)).toBe(2);
  });
});
