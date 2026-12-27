// Task P30.SS1.SH1.T71, the second review of 36e436f8: a landing that waits for the machine's test
// place says so. On 25 Dec one waited 28 minutes behind agents' runs while `fleetctl land status`
// said only `landing`, so it looked hung. Every lock file and repository here is the test's own.
// The same command on macOS and Windows: bun test --timeout 60000 test/land-tests-queue.test.ts
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type LandEntry,
  landDir,
  landStatus,
  landTests,
  landTestsWords,
  waitingLine,
} from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { CHECK_WAIT_SAY_MS, runRepoCheck } from "../src/merge-guard.ts";
import {
  runPlacePath,
  takeKeptPlace,
  takeTestLock,
  testQueueDir,
  testQueueNow,
} from "../src/test-lock.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-landtests-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const lockFile = () => join(base, `lock${n++}`);
const AT = Date.parse("2026-12-25T12:00:00.000Z");
const ago = (minutes: number) => new Date(AT - minutes * 60_000).toISOString();
const alive = () => true;

function waits(lock: string, pid: number, o: Record<string, unknown>): void {
  mkdirSync(testQueueDir(lock), { recursive: true });
  writeFileSync(
    join(testQueueDir(lock), `${pid}.json`),
    JSON.stringify({
      pid,
      cwd: "/elsewhere",
      priority: "normal",
      kind: "agent",
      since: ago(1),
      ...o,
    }),
  );
}

function runs(lock: string, place: number, o: Record<string, unknown>): void {
  writeFileSync(
    runPlacePath(lock, place),
    JSON.stringify({ pid: 9000 + place, cwd: "/elsewhere", ...o }),
  );
}

/** A repository with one commit and, when asked, a landing queue holding `task` as `landing`. */
function repo(task?: string): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const git = (...args: string[]) =>
    spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
      { cwd: dir },
    );
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  writeFileSync(join(dir, "ok.js"), "process.exit(0);\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  if (task !== undefined) {
    const entry: LandEntry = {
      task,
      accepted_at: ago(30),
      state: "landing",
      steps: [],
      catchups: 0,
      warnings: [],
      updated_at: ago(30),
    };
    mkdirSync(landDir(dir), { recursive: true });
    writeFileSync(
      join(landDir(dir), "queue.json"),
      JSON.stringify({ schema_version: 1, entries: [entry] }),
    );
  }
  return dir;
}

/** Run `fn` with the machine's lock named by the environment, as a landing finds it. */
async function withLock<T>(lock: string, fn: () => T | Promise<T>): Promise<T> {
  const keys = [
    "FLEET_TEST_LOCK",
    "FLEET_TEST_LOCK_HELD",
    "FLEET_TEST_LOCK_POLL_MS",
    "FLEET_TEST_RUNS",
  ];
  const before = keys.map((k) => [k, process.env[k]] as const);
  process.env.FLEET_TEST_LOCK = lock;
  process.env.FLEET_TEST_LOCK_POLL_MS = "40";
  process.env.FLEET_TEST_RUNS = "1";
  delete process.env.FLEET_TEST_LOCK_HELD;
  try {
    return await fn();
  } finally {
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

describe("a landing's check in the machine's test queue", () => {
  test("while it waits: whose tests it waits for, on which machine, its place and for how long", () => {
    const lock = lockFile();
    const root = "/repos/One";
    runs(lock, 1, { task: "P30.SS1.SH1.T63", kind: "agent", started: ago(9) });
    waits(lock, 1, {
      task: "T9",
      kind: "landing",
      priority: "urgent",
      repo: "/repos/other",
    });
    waits(lock, 2, {
      task: "T71",
      kind: "landing",
      repo: "/repos/one/",
      since: ago(12),
    });
    waits(lock, 3, { task: "T71", kind: "agent", cwd: "/repos/one/x" });
    const t = landTests(root, "t71", {
      lock,
      now: AT,
      alive,
      machine: "the-pc",
    });
    expect(t).toEqual({
      state: "waiting",
      since: ago(12),
      for_ms: 12 * 60_000,
      place: 2,
      of: 3,
      behind: ["P30.SS1.SH1.T63"],
      machine: "the-pc",
    });
    expect(landTestsWords(t as NonNullable<typeof t>)).toBe(
      "waiting for the tests of P30.SS1.SH1.T63 on the-pc, place 2 of 3, for 12 min",
    );
    // The running suite names no Task: its folder is said.
    runs(lock, 1, { cwd: "W:\\Code\\Other", started: ago(9) });
    expect(
      landTestsWords(
        landTests(root, "T71", {
          lock,
          now: AT,
          alive,
          machine: "the-pc",
        }) as NonNullable<typeof t>,
      ),
    ).toBe(
      "waiting for the tests of W:\\Code\\Other on the-pc, place 2 of 3, for 12 min",
    );
  });

  test("once it has its place: testing, and since when", () => {
    const lock = lockFile();
    runs(lock, 2, {
      task: "T71",
      kind: "landing",
      repo: "/repos/one",
      started: ago(4),
    });
    const t = landTests("/repos/one", "T71", {
      lock,
      now: AT,
      alive,
      machine: "the-mac",
    });
    expect(t).toEqual({
      state: "testing",
      since: ago(4),
      for_ms: 4 * 60_000,
      machine: "the-mac",
    });
    expect(landTestsWords(t as NonNullable<typeof t>)).toBe(
      `testing on the-mac since ${ago(4)} (4 min)`,
    );
  });

  test("only that Task's landing in that repository counts; with no queue there is nothing to say", () => {
    const lock = lockFile();
    const o = { lock, now: AT, alive, machine: "m" };
    expect(landTests("/repos/one", "T71", o)).toBeUndefined();
    // Another repository's landing of a Task with the same name.
    waits(lock, 1, { task: "T71", kind: "landing", repo: "/repos/two" });
    // The Task's agent, not its landing.
    waits(lock, 2, { task: "T71", kind: "agent", repo: "/repos/one" });
    // Another Task's landing here.
    waits(lock, 3, { task: "T72", kind: "landing", repo: "/repos/one" });
    expect(landTests("/repos/one", "T71", o)).toBeUndefined();
    // A run that names no repository is known by its folder: the check's own folder is inside it.
    waits(lock, 4, {
      task: "T71",
      kind: "landing",
      cwd: "/repos/one/.fleet/merge-check/T71+abc",
    });
    expect(landTests("/repos/one", "T71", o)?.state).toBe("waiting");
    expect(
      landTests("/repos/one", "T71", { ...o, lock: null }),
    ).toBeUndefined();
  });
});

describe("fleetctl land status", () => {
  test("a landing that waits for its test place says so, in words and in --json", async () => {
    const dir = repo("T1");
    const lock = lockFile();
    runs(lock, 1, {
      pid: process.pid,
      task: "P30.SS1.SH1.T63",
      kind: "agent",
      started: new Date().toISOString(),
    });
    waits(lock, process.pid, {
      task: "T1",
      kind: "landing",
      repo: dir,
      since: new Date(Date.now() - 12 * 60_000 - 5_000).toISOString(),
    });
    await withLock(lock, async () => {
      const w = landStatus(dir)[0];
      expect(w?.tests).toMatchObject({
        state: "waiting",
        place: 1,
        of: 1,
        behind: ["P30.SS1.SH1.T63"],
      });
      expect(waitingLine(w as NonNullable<typeof w>)).toMatch(
        /^T1 {2}waited .+ {2}landing.*: waiting for the tests of P30\.SS1\.SH1\.T63 on \S+, place 1 of 1, for 12 min$/,
      );
      const said = async (...args: string[]) => {
        const lines: string[] = [];
        const code = await runLandCommand(["status", "--root", dir, ...args], {
          out: (l) => lines.push(l),
          err: (l) => lines.push(l),
          land: { onSectors: async () => [], icon: false },
          start: async () => false,
        });
        expect(code).toBe(0);
        return lines.join("\n");
      };
      expect(await said()).toContain(
        "waiting for the tests of P30.SS1.SH1.T63 on ",
      );
      const json = JSON.parse(await said("--json")) as {
        spacedocks: { waiting: { task: string; tests?: unknown }[] }[];
      };
      expect(json.spacedocks[0]?.waiting[0]).toMatchObject({
        task: "T1",
        state: "landing",
        tests: { state: "waiting", place: 1, of: 1 },
      });
    });
    // With no run of it in the queue, the line is as it was.
    await withLock(lockFile(), () => {
      const w = landStatus(dir)[0];
      expect(w?.tests).toBeUndefined();
      expect(waitingLine(w as NonNullable<typeof w>)).not.toContain("tests");
    });
  }, 60_000);
});

// Task P30.SS1.SH1.T86: the note of a kept place named the Task and the kind only, so two projects
// with a Task of the same number shared one, and the first to retry took the other's waiting time.
describe("a killed run's kept place belongs to its repository", () => {
  const dead = { alive: () => false, now: AT };
  test.each([
    ["landing", "merge-check/T1+first", "merge-check/T1+second"],
    ["agent", "spacedock/cmd-T1", "spacedock/cmd-T1"],
  ])(
    "two projects with a Task of the same number each keep their own (%s)",
    (kind, was, is) => {
      const lock = lockFile();
      waits(lock, 1, {
        task: "T1",
        kind,
        cwd: `/repos/one/.fleet/${was}`,
        since: ago(40),
      });
      waits(lock, 2, {
        task: "T1",
        kind,
        cwd: `/repos/two/.fleet/${was}`,
        since: ago(20),
      });
      const retry = (name: string) =>
        takeKeptPlace(
          lock,
          { task: "T1", kind, cwd: `/repos/${name}/.fleet/${is}` },
          dead,
        );
      expect(retry("three")).toBeUndefined();
      expect(retry("two")).toBe(ago(20));
      expect(retry("one")).toBe(ago(40));
      expect(retry("one")).toBeUndefined();
    },
  );

  test("a landing names its repository, however the path is written; its folder does not say it", () => {
    const lock = lockFile();
    const landing = { task: "T1", kind: "landing", cwd: "/elsewhere" };
    waits(lock, 1, { ...landing, repo: "W:\\Repos\\One", since: ago(40) });
    waits(lock, 2, { ...landing, repo: "W:\\Repos\\Two", since: ago(20) });
    const retry = (repo: string) =>
      takeKeptPlace(lock, { ...landing, repo }, dead);
    expect(retry("w:/repos/two/")).toBe(ago(20));
    expect(retry("w:/repos/one")).toBe(ago(40));
  });

  test("through the queue: each project's killed landing, tried again, waits since its own time", async () => {
    const lock = lockFile();
    const gone = new Set([1, 2]);
    const living = (pid: number) => !gone.has(pid);
    const since = [40, 20].map((m) =>
      new Date(Date.now() - m * 60_000).toISOString(),
    );
    const roots = ["/repos/one", "/repos/two"];
    for (const i of [0, 1])
      waits(lock, i + 1, {
        task: "T1",
        kind: "landing",
        repo: roots[i],
        since: since[i],
      });
    runs(lock, 1, { pid: 5, started: new Date().toISOString() });
    // The second project's landing is tried again first.
    const retries = [1, 0].map((i) =>
      takeTestLock({
        path: lock,
        env: {},
        pid: 10 + i,
        born: "b",
        cwd: "/elsewhere",
        root: roots[i],
        task: "T1",
        kind: "landing",
        most: 1,
        pollMs: 10,
        alive: living,
        bornOf: () => undefined,
        parents: () => new Map(),
      }),
    );
    await Bun.sleep(100);
    const line = testQueueNow(lock, {
      alive: living,
      bornOf: () => undefined,
    }).waiting.map((t) => [t.repo, t.since]);
    gone.add(5);
    // Each lets its place go for the next, whichever goes first.
    await Promise.all(retries.map(async (r) => (await r)()));
    expect(line).toEqual([
      [roots[0], since[0]],
      [roots[1], since[1]],
    ]);
  }, 30_000);
});

describe("the landing check's own lines", () => {
  test("it says once that it waits, and when it has its place; a check that does not wait says nothing", async () => {
    expect(CHECK_WAIT_SAY_MS).toBe(5 * 60_000);
    const dir = repo();
    const commit = String(
      spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir }).stdout,
    ).trim();
    const lock = lockFile();
    // Another suite holds the one place for a second and a half.
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"]);
    runs(lock, 1, {
      pid: other.pid,
      task: "P30.SS1.SH1.T63",
      kind: "agent",
      started: new Date().toISOString(),
    });
    const lines: string[] = [];
    try {
      await withLock(lock, async () => {
        const r = await runRepoCheck(dir, commit, "T1", "bun ok.js", {
          log: (l) => lines.push(l),
        });
        expect(r).toMatchObject({ ran: true, ok: true });
        // The place is free now: nothing more is said.
        const again = await runRepoCheck(dir, commit, "T1", "bun ok.js", {
          log: (l) => lines.push(l),
        });
        expect(again).toMatchObject({ ran: true, ok: true });
      });
    } finally {
      other.kill();
    }
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z landing of T1: waiting for a test run: place 1 of 1 in the queue; nobody ahead; running, 1 of at most 1: P30\.SS1\.SH1\.T63 /,
    );
    expect(lines[1]).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z landing of T1: testing since \d{4}-\d\d-\d\dT[\d:.]+Z \(test place 1\), after waiting 0 min$/,
    );
  }, 60_000);

  // Task P30.SS1.SH1.T86: without `sayMs: CHECK_WAIT_SAY_MS` the line came every minute, unseen.
  test("while it waits it says so again every 5 minutes, and not before", async () => {
    const dir = repo();
    const commit = String(
      spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir }).stdout,
    ).trim();
    const lock = lockFile();
    const other = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60_000)",
    ]);
    runs(lock, 1, {
      pid: other.pid,
      task: "P30.SS1.SH1.T63",
      kind: "agent",
      started: new Date().toISOString(),
    });
    const lines: string[] = [];
    const waiting = () => lines.filter((l) => l.includes("waiting for a test"));
    const until = async (done: () => boolean) => {
      const end = performance.now() + 20_000;
      while (!done() && performance.now() < end) await Bun.sleep(20);
    };
    // The clock is moved on by hand; the check looks at its place every 40 ms meanwhile.
    const realNow = Date.now;
    let ahead = 0;
    const clock = spyOn(Date, "now").mockImplementation(
      () => realNow.call(Date) + ahead,
    );
    try {
      await withLock(lock, async () => {
        const check = runRepoCheck(dir, commit, "T1", "bun ok.js", {
          log: (l) => lines.push(l),
        });
        await until(() => waiting().length === 1);
        expect(waiting()).toHaveLength(1);
        ahead = CHECK_WAIT_SAY_MS - 30_000;
        await Bun.sleep(400);
        expect(waiting()).toHaveLength(1);
        ahead = CHECK_WAIT_SAY_MS + 1_000;
        await until(() => waiting().length === 2);
        await Bun.sleep(400);
        expect(waiting()).toHaveLength(2);
        ahead = 2 * CHECK_WAIT_SAY_MS + 2_000;
        await until(() => waiting().length === 3);
        expect(waiting()).toHaveLength(3);
        other.kill();
        expect(await check).toMatchObject({ ran: true, ok: true });
      });
    } finally {
      clock.mockRestore();
      other.kill();
    }
  }, 60_000);
});
