// Task P32.SS1.SH2.T4: `scripts/test-shifted.ts` runs tests 1 day ahead, 8 days ahead and across midnight UTC
// and names each test that is red only then.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedTests, scenarios } from "../scripts/test-shifted.ts";

const DAY = 86_400_000;
const SCRIPT = join(import.meta.dir, "..", "scripts", "test-shifted.ts");
const SHIM = join(import.meta.dir, "shifted-clock.ts");
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A small repository of its own, with the clock preload and the given test files. */
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "shifted-run-"));
  roots.push(root);
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "bunfig.toml"),
    `[test]\npreload = [${JSON.stringify(SHIM)}]\n`,
  );
  for (const [name, body] of Object.entries(files))
    writeFileSync(
      join(root, "test", name),
      `import { describe, expect, test } from "bun:test";\n${body}`,
    );
  return root;
}

function run(root: string, ...args: string[]) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_TEST_LOCK: "off",
  };
  delete env.BUN_OPTIONS;
  delete env.FLEET_TEST_CLOCK_DAYS;
  const r = spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], {
    encoding: "utf8",
    env,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The machine's own time: the script run below never sees this file's clock moved, if it is. */
const realNow = () => performance.timeOrigin + performance.now();

test("the three moved clocks: 1 day ahead, 8 days ahead, and 1 s before midnight UTC", () => {
  const now = Date.parse("2026-12-31T10:00:00.000Z");
  const runs = scenarios(now);
  expect(
    runs.map((s) => new Date(now + s.days(now) * DAY).toISOString()),
  ).toEqual([
    "2027-01-01T10:00:00.000Z",
    "2027-01-08T10:00:00.000Z",
    "2026-12-31T23:59:59.000Z",
  ]);
  expect(runs.map((s) => s.date)).toEqual([
    "2027-01-01",
    "2027-01-08",
    "2027-01-01",
  ]);
});

describe("a run", () => {
  test("of a test no date touches names the three dates and passes", () => {
    const root = repo({ "a.test.ts": `test("adds", () => {});\n` });
    const before = realNow();
    const r = run(root, "test/a.test.ts");
    expect(r.out).toContain(day(before + DAY));
    expect(r.out).toContain(day(before + 8 * DAY));
    expect(r.out).toContain("midnight UTC");
    expect(r.out).toContain("no test is red only with the date moved");
    expect(r.code).toBe(0);
  }, 30_000);

  test("names a test that holds a fixed date, and one that crosses midnight", () => {
    // Good for three more days: green now and 1 day ahead, red 8 days ahead.
    const until = realNow() + 3 * DAY;
    const root = repo({
      "fixed.test.ts": `describe("a licence", () => {
  test("has not run out", () => expect(Date.now()).toBeLessThan(${until}));
});
test("is fine", () => {});
`,
      "night.test.ts": `test("stays on one day", async () => {
  const day = () => new Date().toISOString().slice(0, 10);
  const first = day();
  await Bun.sleep(1500);
  expect(day()).toBe(first);
});
`,
    });
    const r = run(root, "test/fixed.test.ts", "test/night.test.ts");
    expect(r.out).toMatch(
      /test\/fixed\.test\.ts > a licence > has not run out {2}\(red: 8 days ahead\)/,
    );
    expect(r.out).toMatch(
      /test\/night\.test\.ts > stays on one day {2}\(red: across midnight UTC\)/,
    );
    // Bun may print "(pass) is fine" above; only the list of red tests counts.
    expect(r.out).not.toMatch(/is fine {2}\(red:/);
    expect(r.code).toBe(1);
  }, 60_000);

  test("does not blame the date for a test that is red today", () => {
    const root = repo({
      "bad.test.ts": `test("is broken", () => expect(1).toBe(2));\n`,
    });
    const r = run(root, "test/bad.test.ts");
    expect(r.out).toContain("red without the date moved too");
    expect(r.out).toContain("no test is red only with the date moved");
    expect(r.code).toBe(1);
  }, 30_000);

  test("does not hand a landing's two words on to the tests (P32.SS1.SH2.T5)", () => {
    const root = repo({
      "words.test.ts": `test("has neither", () =>
  expect([process.env.FLEET_TEST_RECORD, process.env.FLEET_TEST_SKIP_PASSED]).toEqual([undefined, undefined]));
`,
    });
    const names = ["FLEET_TEST_RECORD", "FLEET_TEST_SKIP_PASSED"];
    const before = names.map((n) => process.env[n]);
    for (const n of names) process.env[n] = "1";
    try {
      const r = run(root, "test/words.test.ts");
      expect(r.out).toContain("no test is red only with the date moved");
      expect(r.code).toBe(0);
    } finally {
      names.forEach((n, i) => {
        if (before[i] === undefined) delete process.env[n];
        else process.env[n] = before[i];
      });
    }
  }, 30_000);

  test("names a file that cannot run with the date moved", () => {
    const root = repo({
      "boom.test.ts": `if (process.env.FLEET_TEST_CLOCK_DAYS) throw new Error("boom");
test("x", () => {});
`,
    });
    const r = run(root, "test/boom.test.ts");
    // On Windows Bun writes no failure for it in its report, so the file itself is named.
    expect(r.out).toMatch(
      /test\/boom\.test\.ts (> \(unhandled error\)|\(the file itself\)) {2}\(red:/,
    );
    expect(r.code).toBe(1);
  }, 30_000);
});

describe("--added", () => {
  const git = (root: string, ...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
    });

  test("runs only the test files the branch adds, and nothing when it adds none", () => {
    const root = repo({ "old.test.ts": `test("old", () => {});\n` });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "one");
    git(root, "checkout", "-qb", "work");
    const none = run(root, "--added");
    expect(none.out).toContain("no test file added");
    expect(none.code).toBe(0);

    writeFileSync(join(root, "test", "old.test.ts"), "// changed\n");
    writeFileSync(join(root, "test", "new.test.ts"), "// new\n");
    git(root, "add", "test/new.test.ts");
    git(root, "commit", "-qm", "two");
    writeFileSync(join(root, "test", "loose.test.ts"), "// not committed\n");
    expect(addedTests(root)).toEqual([
      "test/loose.test.ts",
      "test/new.test.ts",
    ]);
  }, 30_000);

  /** A repository on branch `work`, with no local main, that added `new.test.ts` after `first`. */
  function branch(): { root: string; first: string } {
    const root = repo({ "old.test.ts": `test("old", () => {});\n` });
    git(root, "init", "-q", "-b", "work");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "one");
    const first = String(git(root, "rev-parse", "HEAD").stdout).trim();
    writeFileSync(join(root, "test", "new.test.ts"), "// new\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "two");
    return { root, first };
  }

  test("compares with origin/main when it exists, not with an old local main", () => {
    const { root, first } = branch();
    // The local main is behind: origin/main already has new.test.ts.
    git(root, "branch", "main", first);
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(root, "test", "mine.test.ts"), "// mine\n");
    expect(addedTests(root)).toEqual(["test/mine.test.ts"]);
  }, 30_000);

  test("compares with main when there is no origin/main", () => {
    const { root, first } = branch();
    git(root, "branch", "main", first);
    expect(addedTests(root)).toEqual(["test/new.test.ts"]);
  }, 30_000);

  test("counts no test file that came in with main when there are two merge bases (P32.SS1.SH2.T19)", () => {
    const root = repo({ "old.test.ts": `test("old", () => {});\n` });
    const must = (...args: string[]) =>
      expect(git(root, ...args).status).toBe(0);
    const add = (name: string) => {
      writeFileSync(join(root, "test", name), "// new\n");
      must("add", "-A");
      must("commit", "-qm", name);
    };
    must("init", "-q", "-b", "main");
    must("add", "-A");
    must("commit", "-qm", "one");
    must("checkout", "-qb", "work");
    add("mine.test.ts");
    must("checkout", "-qb", "other", "main");
    add("other.test.ts");
    must("checkout", "-q", "main");
    add("main.test.ts");
    must("checkout", "-q", "work");
    must("merge", "-q", "--no-edit", "main");
    must("merge", "-q", "--no-edit", "other");
    must("checkout", "-q", "main");
    must("merge", "-q", "--no-ff", "--no-edit", "other");
    must("checkout", "-q", "work");
    expect(addedTests(root)).toEqual(["test/mine.test.ts"]);
  }, 30_000);

  test("says there is no main to compare with, and passes", () => {
    const { root } = branch();
    expect(addedTests(root)).toBeUndefined();
    const r = run(root, "--added");
    expect(r.out.trim()).toBe(
      "test:shifted: no origin/main or main to compare with, so no added test file is run.",
    );
    expect(r.code).toBe(0);
  }, 30_000);
});
