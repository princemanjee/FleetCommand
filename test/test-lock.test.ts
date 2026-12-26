// Task P10.SS1.SH1.T235: full test suites on one machine run one at a time. The lock file here is
// the test's own (FLEET_TEST_LOCK); the machine's real lock is never touched.
// The same command on macOS and Windows: bun test test/test-lock.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRepoCheck } from "../src/merge-guard.ts";
import {
  TEST_LOCK_FILE,
  TEST_LOCK_HELD_ENV,
  takeTestLock,
  testLockHolder,
  testLockPath,
} from "../src/test-lock.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-testlock-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const lockFile = () => join(base, `lock${n++}`);

describe("the machine's test lock", () => {
  test("its file is in the temporary folder; FLEET_TEST_LOCK names another, or off", () => {
    expect(testLockPath({})).toBe(join(tmpdir(), TEST_LOCK_FILE));
    expect(testLockPath({ FLEET_TEST_LOCK: "/x/y.lock" })).toBe("/x/y.lock");
    expect(testLockPath({ FLEET_TEST_LOCK: "off" })).toBeNull();
  });

  test("a run inside the suite that holds it does not wait on it", async () => {
    const path = lockFile();
    const outer = await takeTestLock({ path, pid: 8, alive: () => true });
    const inner = await takeTestLock({
      path,
      pid: 9,
      alive: () => true,
      parents: () => new Map(),
      env: { [TEST_LOCK_HELD_ENV]: path },
    });
    inner();
    expect(testLockHolder(path)?.pid).toBe(8);
    outer();
  });

  test("a second suite waits while the first holds it, then runs; never both at once", async () => {
    const path = lockFile();
    const order: string[] = [];
    const release1 = await takeTestLock({ path, pid: 1, alive: () => true });
    expect(testLockHolder(path)?.pid).toBe(1);
    const lines: string[] = [];
    const second = takeTestLock({
      path,
      pid: 2,
      alive: () => true,
      parents: () => new Map(),
      pollMs: 5,
      most: 1,
      log: (l) => lines.push(l),
    }).then((release) => {
      order.push("second runs");
      return release;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual([]);
    expect(lines[0]).toContain("waiting for a test run: place 1 of 1");
    order.push("first ends");
    release1();
    const release2 = await second;
    expect(order).toEqual(["first ends", "second runs"]);
    expect(testLockHolder(path)?.pid).toBe(2);
    release2();
    expect(existsSync(path)).toBe(false);
  });

  test("a holder whose process is gone is taken over", async () => {
    const path = lockFile();
    writeFileSync(
      path,
      JSON.stringify({ pid: 999_999, cwd: "/gone", started: "x" }),
    );
    const release = await takeTestLock({
      path,
      pid: 3,
      alive: (pid) => pid !== 999_999,
    });
    expect(testLockHolder(path)?.pid).toBe(3);
    release();
  });

  test("a suite that waited past the limit runs nothing and says who held it", async () => {
    const path = lockFile();
    const release = await takeTestLock({ path, pid: 4, alive: () => true });
    let t = 0;
    await expect(
      takeTestLock({
        path,
        pid: 5,
        alive: () => true,
        parents: () => new Map(),
        most: 1,
        env: { FLEET_TEST_LOCK_WAIT_MINUTES: "1" },
        now: () => t,
        sleep: async () => {
          t += 30_000;
        },
      }),
    ).rejects.toThrow("nothing was run");
    release();
  });

  test("letting go removes only our own lock", async () => {
    const path = lockFile();
    const release = await takeTestLock({ path, pid: 6, alive: () => true });
    writeFileSync(path, JSON.stringify({ pid: 7, cwd: "/other", started: "" }));
    release();
    expect(testLockHolder(path)?.pid).toBe(7);
  });

  // The landing check takes the lock before its timed steps, so waiting never counts against a
  // step's time limit, and its own suite sees the lock as held and does not wait again.
  test("the landing check waits for the lock outside its step time limit and passes it on", async () => {
    const repo = join(base, `repo${n++}`);
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
        { cwd: repo },
      );
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    const seen = join(base, `seen${n++}`);
    writeFileSync(
      join(repo, "say-held.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(seen)}, process.env.FLEET_TEST_LOCK_HELD ?? "none");\n`,
    );
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ scripts: { check: "bun say-held.js" } }),
    );
    git("add", "say-held.js");
    git("add", "package.json");
    git("commit", "-q", "-m", "init");
    const commit = String(git("rev-parse", "HEAD").stdout).trim();

    const path = lockFile();
    const sleeper = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 6000)",
    ]);
    writeFileSync(
      path,
      JSON.stringify({ pid: sleeper.pid, cwd: "/another/suite", started: "" }),
    );
    const saved = {
      lock: process.env.FLEET_TEST_LOCK,
      held: process.env[TEST_LOCK_HELD_ENV],
      poll: process.env.FLEET_TEST_LOCK_POLL_MS,
      runs: process.env.FLEET_TEST_RUNS,
    };
    process.env.FLEET_TEST_LOCK = path;
    process.env.FLEET_TEST_LOCK_POLL_MS = "50";
    process.env.FLEET_TEST_RUNS = "1";
    delete process.env[TEST_LOCK_HELD_ENV];
    try {
      const started = Date.now();
      const r = await runRepoCheck(repo, commit, "T1", undefined, {
        // Shorter than the wait: the wait must not count. The step itself starts real programs, so it is given seconds.
        timeoutMs: 5000,
      });
      expect(Date.now() - started).toBeGreaterThan(5000);
      expect(r).toMatchObject({ ran: true, ok: true });
      expect(readFileSync(seen, "utf8")).toBe(path);
      expect(existsSync(path)).toBe(false);
    } finally {
      sleeper.kill();
      for (const [k, v] of [
        ["FLEET_TEST_LOCK", saved.lock],
        [TEST_LOCK_HELD_ENV, saved.held],
        ["FLEET_TEST_LOCK_POLL_MS", saved.poll],
        ["FLEET_TEST_RUNS", saved.runs],
      ] as const)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  }, 60_000);

  // The real runner: two `bun run test`-style runs with one lock file never overlap.
  test("scripts/test-all.ts takes the lock before running and lets it go after", async () => {
    const path = lockFile();
    // Another run's process, not this one: a child of the holder does not wait on it.
    const other = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
    ]);
    const holder = await takeTestLock({ path, pid: other.pid });
    const root = join(import.meta.dir, "..");
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_TEST_LOCK: path,
      FLEET_TEST_LOCK_POLL_MS: "20",
      FLEET_TEST_RUNS: "1",
    };
    delete env[TEST_LOCK_HELD_ENV]; // this file may itself run under a suite holding the real lock
    const child = spawn(
      process.execPath,
      ["scripts/test-all.ts", "./test/agent-contract.test.ts"],
      { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout?.on("data", (d) => {
      out += d;
    });
    child.stderr?.on("data", (d) => {
      out += d;
    });
    const ended = new Promise<number | null>((r) => child.on("close", r));
    // Until it says so, however long the machine takes to start it; the test's own limit ends a hang.
    while (!out.includes("waiting for a test run: place 1 of 1"))
      await new Promise((r) => setTimeout(r, 20));
    expect(out).toContain("waiting for a test run: place 1 of 1");
    expect(out).not.toContain("=== group");
    holder();
    other.kill();
    expect(await ended).toBe(0);
    expect(out).toContain("=== group");
    expect(existsSync(path)).toBe(false);
  }, 60_000);
});
