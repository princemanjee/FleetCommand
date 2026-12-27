// A direct `bun test` of many files takes the machine's test lock too (task P10.SS1.SH1.T238).
// Every run here names its own lock file (FLEET_TEST_LOCK); the machine's real lock is never touched.
// The same command on macOS and Windows: bun test test/test-lock-direct.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  lockHolderAlive,
  TEST_LOCK_HELD_ENV,
  testLockHolder,
} from "../src/test-lock.ts";
import {
  FREE_TEST_FILES,
  ownArgv,
  splitWindowsCommandLine,
  testRunFiles,
} from "../src/test-lock-direct.ts";

const base = mkdtempSync(join(tmpdir(), "lock-direct-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A small repository whose preload is the gate alone, with `count` one-test files. */
function repo(name: string, count: number): string {
  const dir = join(base, name);
  mkdirSync(join(dir, "test"), { recursive: true });
  const gate = join(import.meta.dir, "..", "src", "test-lock-direct.ts");
  writeFileSync(join(dir, "bunfig.toml"), '[test]\npreload = ["./pre.ts"]\n');
  writeFileSync(
    join(dir, "pre.ts"),
    `import { gateDirectTestRun } from ${JSON.stringify(gate)};\nawait gateDirectTestRun();\n`,
  );
  for (let i = 0; i < count; i++)
    writeFileSync(
      join(dir, "test", `f${i}.test.ts`),
      'import { test } from "bun:test";\ntest("t", () => {});\n',
    );
  return dir;
}

function bunTest(cwd: string, lock: string, args: string[]) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_TEST_LOCK: lock,
    FLEET_TEST_LOCK_POLL_MS: "20",
    FLEET_TEST_RUNS: "1", // one run at a time here; test/test-queue.test.ts has more
  };
  delete env[TEST_LOCK_HELD_ENV];
  const child = spawn(process.execPath, ["test", ...args], { cwd, env });
  let out = "";
  child.stdout.on("data", (d) => {
    out += String(d);
  });
  child.stderr.on("data", (d) => {
    out += String(d);
  });
  const exit = new Promise<number | null>((r) => child.on("close", r));
  const says = async (text: string): Promise<void> => {
    while (!out.includes(text)) {
      if (child.exitCode !== null) throw new Error(`ended early: ${out}`);
      await Bun.sleep(20);
    }
  };
  return { child, exit, says, output: () => out };
}

function holder(lock: string, pid: number): void {
  writeFileSync(
    lock,
    JSON.stringify({ pid, cwd: "/another/suite", started: "then" }),
  );
}

describe("how many files a bun test command runs", () => {
  const dir = repo("count", 8);
  const count = (...args: string[]) =>
    testRunFiles(["bun", "test", ...args], dir);

  test("no names, a folder or a wide filter run them all", () => {
    expect(count()).toBe(8);
    expect(count("test/")).toBe(8);
    expect(count("./test")).toBe(8);
    expect(count(join(dir, "test"))).toBe(8);
    expect(count("f")).toBe(8);
  });

  test("named files are counted once each", () => {
    expect(count("test/f1.test.ts")).toBe(1);
    expect(count("./test/f1.test.ts", "test/f2.test.ts", "f2")).toBe(2);
    expect(count("nothing-here")).toBe(0);
  });

  test("a flag's value is not a file name", () => {
    expect(count("--timeout", "120000")).toBe(8);
    expect(count("-t", "one name", "--bail")).toBe(8);
    expect(count("--timeout=5", "f1.test")).toBe(1);
    expect(count("--reporter", "dots", "--seed", "3")).toBe(8);
  });

  test("files read from a list count too", () => {
    writeFileSync(join(dir, "list.txt"), "test/f1.test.ts\ntest/f2.test.ts\n");
    expect(count("--files-from", "list.txt")).toBe(2);
  });

  test("this process's own arguments are read without starting a process", () => {
    expect(ownArgv()).toContain("test");
  });

  test("a Windows command line is split as Windows does", () => {
    expect(
      splitWindowsCommandLine(
        '"C:\\Program Files\\bun.exe" test -t "a \\"b\\" c"  test\\',
      ),
    ).toEqual([
      "C:\\Program Files\\bun.exe",
      "test",
      "-t",
      'a "b" c',
      "test\\",
    ]);
  });
});

describe("a direct bun test and the lock", () => {
  const many = FREE_TEST_FILES + 1;

  test("a whole folder waits, naming the holder, and takes over when the holder is killed", async () => {
    const dir = repo("wait", many);
    const lock = join(base, "wait.lock");
    const other = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
    ]);
    holder(lock, other.pid as number);
    const run = bunTest(dir, lock, ["test/"]);
    try {
      await run.says("waiting for a test run: place 1 of 1 in the queue");
      expect(run.output()).toContain(`/another/suite (process ${other.pid}`);
      expect(testLockHolder(lock)?.pid).toBe(other.pid as number);
      other.kill("SIGKILL");
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain(`${many} pass`);
      expect(existsSync(lock)).toBe(false);
    } finally {
      other.kill("SIGKILL");
      run.child.kill("SIGKILL");
    }
  }, 30_000);

  // The holder in these is a process of its own, not this test or its parent: a run started by
  // the holder never waits on it (the process tree), so such a holder would prove nothing here.
  test("one named file runs at once while the lock is held", async () => {
    const dir = repo("one", many);
    const lock = join(base, "one.lock");
    const other = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
    ]);
    try {
      holder(lock, other.pid as number);
      const run = bunTest(dir, lock, ["test/f0.test.ts"]);
      expect(await run.exit).toBe(0);
      expect(run.output()).not.toContain("waiting");
      expect(testLockHolder(lock)?.pid).toBe(other.pid as number);
    } finally {
      other.kill("SIGKILL");
    }
  }, 30_000);

  test(`the limit is exact: ${FREE_TEST_FILES} named files run at once while the lock is held, one more waits`, async () => {
    expect(FREE_TEST_FILES).toBe(5);
    const dir = repo("limit", many + 2);
    const lock = join(base, "limit.lock");
    const names = (count: number) =>
      Array.from({ length: count }, (_, i) => `test/f${i}.test.ts`);
    const other = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
    ]);
    holder(lock, other.pid as number);
    const free = bunTest(dir, lock, names(FREE_TEST_FILES));
    const waits = bunTest(dir, lock, names(FREE_TEST_FILES + 1));
    try {
      expect(await free.exit).toBe(0);
      expect(free.output()).not.toContain("waiting");
      expect(free.output()).toContain(`${FREE_TEST_FILES} pass`);
      await waits.says("waiting for a test run: place 1 of 1 in the queue");
      expect(testLockHolder(lock)?.pid).toBe(other.pid as number);
      other.kill("SIGKILL");
      expect(await waits.exit).toBe(0);
      expect(waits.output()).toContain(`${FREE_TEST_FILES + 1} pass`);
    } finally {
      other.kill("SIGKILL");
      waits.child.kill("SIGKILL");
    }
  }, 40_000);

  test("a child of the holder never waits on it", async () => {
    const dir = repo("child", many);
    const lock = join(base, "child.lock");
    holder(lock, process.pid);
    writeFileSync(
      join(dir, "test", "f0.test.ts"),
      `import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
test("nested", () => {
  if (process.env.NESTED) return;
  const r = spawnSync(process.execPath, ["test", "test/"], {
    env: { ...process.env, NESTED: "1" },
  });
  expect(r.status).toBe(0);
});
`,
    );
    rmSync(lock);
    const run = bunTest(dir, lock, ["test/"]);
    expect(await run.exit).toBe(0);
    expect(run.output()).not.toContain("waiting");
  }, 30_000);

  // Seen on the PC on 25 Dec (task P30.SS1.SH1.T71): `bun run test` took its place, and each of its
  // groups (more than 5 files) then stood in the queue behind that very run, for ever. On Windows
  // a variable set on process.env after the start did not reach a group started with no
  // environment of its own, so the group never learned its run held a place.
  test("the groups of bun run test never wait behind their own run", async () => {
    const dir = repo("groups", 80); // 12 groups of 6 or 7 files: each one a gated run
    const lock = join(base, "groups.lock");
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_TEST_LOCK: lock,
      FLEET_TEST_LOCK_POLL_MS: "20",
      FLEET_TEST_LOCK_WAIT_MINUTES: "0.2",
      FLEET_TEST_RUNS: "1",
    };
    delete env[TEST_LOCK_HELD_ENV];
    const runner = join(import.meta.dir, "..", "scripts", "test-all.ts");
    const child = spawn(process.execPath, [runner], { cwd: dir, env });
    let out = "";
    child.stdout.on("data", (d) => {
      out += String(d);
    });
    child.stderr.on("data", (d) => {
      out += String(d);
    });
    const code = await new Promise<number | null>((r) => child.on("close", r));
    expect(out).not.toContain("waiting for a test run");
    expect(out).toContain("TOTAL: 80 pass, 0 skip, 0 fail across 12 groups");
    expect(code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  }, 120_000);
});

// `Bun.spawn` without `env` hands on the environment the process started with, not later changes,
// so a child never sees a variable its parent set for it.
describe("a child started without the holder's variable", () => {
  const groupSize = FREE_TEST_FILES + 1;

  test("bun run test's own groups do not wait on it", async () => {
    const dir = repo("groups", 12 * groupSize);
    const lock = join(base, "groups.lock");
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_TEST_LOCK: lock,
    };
    delete env[TEST_LOCK_HELD_ENV];
    const runner = join(import.meta.dir, "..", "scripts", "test-all.ts");
    const child = spawn(process.execPath, [runner], { cwd: dir, env });
    const limit = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const code = await new Promise((r) => child.on("close", r));
    clearTimeout(limit);
    expect(code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  }, 30_000);

  test("a run started by a direct bun test does not wait on it", async () => {
    const dir = repo("plain-child", groupSize);
    const lock = join(base, "plain-child.lock");
    writeFileSync(
      join(dir, "test", "f0.test.ts"),
      `import { expect, test } from "bun:test";
test("nested", () => {
  const fs = require("node:fs");
  if (fs.existsSync("nested")) return;
  fs.writeFileSync("nested", "");
  const r = Bun.spawnSync([process.execPath, "test", "test/"], {
    timeout: 10000,
  });
  expect(r.exitCode).toBe(0);
}, 20000);
`,
    );
    const run = bunTest(dir, lock, ["test/"]);
    expect(await run.exit).toBe(0);
  }, 30_000);

  // The supervisor's finding on P10.SS1.SH1.T238, 25 Dec: only a direct child was spared. A run
  // two steps down, through a shell (`cmd /c` on Windows), has the shell for its parent and
  // waited for its own suite, up to 180 minutes. The holder is known by the process tree now.
  test("a run two steps down from the holder, through a shell, does not wait on it", async () => {
    const dir = repo("grandchild", groupSize);
    const lock = join(base, "grandchild.lock");
    writeFileSync(
      join(dir, "test", "f0.test.ts"),
      `import { expect, test } from "bun:test";
test("nested through a shell", () => {
  const fs = require("node:fs");
  if (fs.existsSync("nested")) return;
  fs.writeFileSync("nested", "");
  const bun = process.execPath;
  // The shell stays between the two runs: it has a second command to run after the first.
  const cmd =
    process.platform === "win32"
      ? ["cmd", "/d", "/s", "/c", '"' + bun + '" test test/ & exit /b %errorlevel%']
      : ["sh", "-c", '"$0" test test/; exit $?', bun];
  const r = Bun.spawnSync(cmd, {
    timeout: 15000,
    windowsVerbatimArguments: true,
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = String(r.stdout) + String(r.stderr);
  expect(out).not.toContain("waiting");
  expect(r.exitCode).toBe(0);
}, 25000);
`,
    );
    const run = bunTest(dir, lock, ["test/"]);
    expect(await run.exit).toBe(0);
    expect(run.output()).not.toContain("waiting");
  }, 40_000);

  // scripts/test-all.ts starts each group with `env: process.env`. Without that line a group on
  // Windows gets the environment the run began with: it never learns the run holds a place, and
  // a word meant for this run only (the landing's record mark) reaches the runs its tests start.
  test("a group of bun run test gets the run's environment as it is now, not as it began", async () => {
    const dir = repo("group-env", 1);
    const lock = join(base, "group-env.lock");
    const seen = join(base, "group-env.seen");
    writeFileSync(
      join(dir, "test", "f0.test.ts"),
      `import { test } from "bun:test";
test("says what it was given", () => {
  require("node:fs").writeFileSync(
    ${JSON.stringify(seen)},
    JSON.stringify({
      held: process.env.FLEET_TEST_LOCK_HELD ?? null,
      record: process.env.FLEET_TEST_RECORD ?? null,
      skip: process.env.FLEET_TEST_SKIP_PASSED ?? null,
    }),
  );
});
`,
    );
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_TEST_LOCK: lock,
      FLEET_TEST_LOCK_POLL_MS: "20",
      FLEET_TEST_RECORD: "a-landing",
      FLEET_TEST_SKIP_PASSED: "1",
    };
    delete env[TEST_LOCK_HELD_ENV];
    const runner = join(import.meta.dir, "..", "scripts", "test-all.ts");
    const child = spawn(process.execPath, [runner], { cwd: dir, env });
    const code = await new Promise((r) => child.on("close", r));
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual({
      held: lock,
      record: null,
      skip: null,
    });
    // And the line itself, so it is not taken out as needless.
    const source = readFileSync(runner, "utf8");
    expect(source).toMatch(/Bun\.spawn\(argv, \{[^}]*\benv: process\.env,/);
  }, 40_000);
});

describe("checking the holder on Windows", () => {
  test("starts no process", () => {
    const path = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(lockHolderAlive(process.pid, "win32")).toBe(true);
      expect(lockHolderAlive(2 ** 30, "win32")).toBe(false);
    } finally {
      process.env.PATH = path;
    }
  });
});
