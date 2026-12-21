// Task P10.SS1.SH1.T235: full test suites on one machine run one at a time. The lock file here is
// the test's own (FLEET_TEST_LOCK); the machine's real lock is never touched.
// The same command on macOS and Windows: bun test test/test-lock.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      pollMs: 5,
      log: (l) => lines.push(l),
    }).then((release) => {
      order.push("second runs");
      return release;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual([]);
    expect(lines[0]).toContain("waiting for the test suite already running");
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
        env: { FLEET_TEST_LOCK_WAIT_MINUTES: "1" },
        now: () => t,
        sleep: async () => {
          t += 30_000;
        },
      }),
    ).rejects.toThrow("held the machine's test lock");
    release();
  });

  test("letting go removes only our own lock", async () => {
    const path = lockFile();
    const release = await takeTestLock({ path, pid: 6, alive: () => true });
    writeFileSync(path, JSON.stringify({ pid: 7, cwd: "/other", started: "" }));
    release();
    expect(testLockHolder(path)?.pid).toBe(7);
  });

  // The real runner: two `bun run test`-style runs with one lock file never overlap.
  test("scripts/test-all.ts takes the lock before running and lets it go after", async () => {
    const path = lockFile();
    const holder = await takeTestLock({ path, pid: process.pid });
    const root = join(import.meta.dir, "..");
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_TEST_LOCK: path,
      FLEET_TEST_LOCK_POLL_MS: "20",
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
    await new Promise((r) => setTimeout(r, 1500));
    expect(out).toContain("waiting for the test suite already running");
    expect(out).not.toContain("=== group");
    holder();
    expect(await ended).toBe(0);
    expect(out).toContain("=== group");
    expect(existsSync(path)).toBe(false);
  }, 60_000);
});
