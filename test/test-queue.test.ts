// Task P30.SS1.SH1.T71: the machine's test queue. The owner's priorities go first, as many runs as
// the machine can carry, and a waiting run says its place. Every lock file here is the test's own
// (a temporary folder); the machine's real queue is never touched.
// The same command on macOS and Windows: bun test test/test-queue.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCharter } from "../src/charter.ts";
import {
  runningSuites,
  runPlacePath,
  type TestLockOptions,
  takeTestLock,
  testLockHolder,
  testQueueDir,
  testQueueNow,
  waitingRuns,
} from "../src/test-lock.ts";
import {
  charterTestRuns,
  DEFAULT_MOST_RUNS,
  type MachineNow,
  mostRuns,
  oneMoreFits,
  priorityFromItems,
  type QueueTicket,
  queueOrder,
  RUN_NEEDS_CORES,
  RUN_NEEDS_GB,
  repoOfFolder,
  runIdentity,
  taskOfFolder,
  whyNotOneMore,
} from "../src/test-queue.ts";
import { runTestsCommand } from "../src/test-queue-cli.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-testqueue-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const lockFile = () => join(base, `lock${n++}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const idle: MachineNow = { cores: 28, load: 2, freeGb: 60 };
const busy: MachineNow = { cores: 28, load: 27, freeGb: 60 };

const ticket = (o: Partial<QueueTicket> & { pid: number }): QueueTicket => ({
  cwd: `/berth/${o.pid}`,
  priority: "normal",
  kind: "agent",
  since: "2026-12-25T09:00:00.000Z",
  ...o,
});

/** Start a waiter; `went` gets its name when it has its run place. */
function waiter(
  path: string,
  name: string,
  went: string[],
  o: TestLockOptions,
): Promise<() => void> {
  return takeTestLock({
    path,
    alive: () => true,
    pollMs: 5,
    settleMs: 0,
    steadyMs: 0,
    env: {},
    // Not this folder: a berth's own Task and priority must not reach the test.
    cwd: `/elsewhere/${name}`,
    ...o,
  }).then((release) => {
    went.push(name);
    return release;
  });
}

describe("the order of the queue", () => {
  test("landings first, the most urgent first among landings and among agents, then the longest waiting", () => {
    const order = queueOrder([
      ticket({ pid: 1, priority: "low", since: "2026-12-25T08:00:00.000Z" }),
      ticket({ pid: 2, priority: "high", since: "2026-12-25T09:10:00.000Z" }),
      ticket({ pid: 3, priority: "urgent", since: "2026-12-25T09:30:00.000Z" }),
      ticket({
        pid: 4,
        priority: "high",
        kind: "landing",
        since: "2026-12-25T09:20:00.000Z",
      }),
      ticket({ pid: 5, priority: "high", since: "2026-12-25T09:05:00.000Z" }),
      ticket({ pid: 6, priority: "normal" }),
      ticket({
        pid: 7,
        priority: "low",
        kind: "landing",
        since: "2026-12-25T09:00:00.000Z",
      }),
      ticket({
        pid: 8,
        priority: "urgent",
        kind: "landing",
        since: "2026-12-25T09:40:00.000Z",
      }),
      ticket({
        pid: 9,
        priority: "high",
        kind: "landing",
        since: "2026-12-25T09:15:00.000Z",
      }),
    ]).map((t) => t.pid);
    // The landings 8, 9, 4, 7 by priority then wait; then the agents' own runs the same way.
    expect(order).toEqual([8, 9, 4, 7, 3, 5, 2, 6, 1]);
  });

  test("a Task's priority is its own, else its nearest ancestor's", () => {
    const items = [
      { id: "P30", parent: null, priority: "high" },
      { id: "P30.SS1", parent: "P30" },
      { id: "P30.SS1.SH1", parent: "P30.SS1", priority: "low" },
      { id: "P30.SS1.SH1.T63", parent: "P30.SS1.SH1", priority: "urgent" },
      { id: "P30.SS1.SH1.T64", parent: "P30.SS1.SH1" },
      { id: "P30.SS2", parent: "P30" },
      { id: "P30.SS2.SH1", parent: "P30.SS2" },
      { id: "P30.SS2.SH1.T1", parent: "P30.SS2.SH1" },
      { id: "P9", parent: null },
      { id: "P9.T1", parent: "P9" },
    ];
    expect(priorityFromItems(items, "P30.SS1.SH1.T63")).toBe("urgent");
    expect(priorityFromItems(items, "p30.ss1.sh1.t64")).toBe("low");
    expect(priorityFromItems(items, "P30.SS2.SH1.T1")).toBe("high");
    expect(priorityFromItems(items, "P9.T1")).toBeUndefined();
    expect(priorityFromItems(items, "P99.T1")).toBeUndefined();
  });

  test("a run is its folder's Task: a berth is the agent, a landing check the landing", () => {
    expect(
      taskOfFolder("W:\\Code\\Repo\\.fleet\\spacedock\\cmd-P30.SS1.SH1.T71"),
    ).toEqual({ task: "P30.SS1.SH1.T71", kind: "agent" });
    expect(
      taskOfFolder("/Users/m/Repo/.fleet/merge-check/P30.SS1.SH1.T63+k3x/sub"),
    ).toEqual({ task: "P30.SS1.SH1.T63", kind: "landing" });
    expect(taskOfFolder("/Users/m/Repo")).toBeUndefined();
    expect(repoOfFolder("/Users/m/Repo/.fleet/spacedock/cmd-T1")).toBe(
      "/Users/m/Repo",
    );
  });

  test("the priority comes from the repository's plan; the environment or the caller can say it", () => {
    const root = join(base, `repo${n++}`);
    mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(root, ".fleet", "ledger", "plan.json"),
      JSON.stringify({
        items: [
          { id: "P1", parent: null, priority: "high" },
          { id: "P1.T1", parent: "P1" },
          { id: "P1.T2", parent: "P1", priority: "urgent" },
        ],
      }),
    );
    const berth = (t: string) => join(root, ".fleet", "spacedock", `cmd-${t}`);
    expect(runIdentity(berth("P1.T1"), {})).toEqual({
      task: "P1.T1",
      priority: "high",
      kind: "agent",
    });
    expect(runIdentity(berth("P1.T2"), {})).toMatchObject({
      priority: "urgent",
    });
    expect(runIdentity(berth("P1.T9"), {})).toMatchObject({
      priority: "normal",
    });
    expect(
      runIdentity(berth("P1.T1"), { FLEET_TEST_PRIORITY: "low" }),
    ).toMatchObject({ priority: "low" });
    expect(
      runIdentity("/elsewhere", {
        FLEET_TEST_TASK: "P1.T2",
        FLEET_TEST_KIND: "landing",
      }),
    ).toEqual({ task: "P1.T2", priority: "normal", kind: "landing" });
    expect(
      runIdentity("/elsewhere", {}, { task: "P1.T2", kind: "landing", root }),
    ).toEqual({ task: "P1.T2", priority: "urgent", kind: "landing" });
  });
});

describe("how many runs a machine carries", () => {
  test("with none running one always starts; one more needs a place, idle cores and free memory", () => {
    expect(oneMoreFits(0, 1, busy)).toBe(true);
    expect(oneMoreFits(0, 3, { cores: 2, load: 9, freeGb: 0.1 })).toBe(true);
    expect(oneMoreFits(1, 1, idle)).toBe(false);
    expect(oneMoreFits(1, 2, idle)).toBe(true);
    expect(oneMoreFits(2, 2, idle)).toBe(false);
    expect(oneMoreFits(2, 3, idle)).toBe(true);
    expect(oneMoreFits(1, 3, busy)).toBe(false);
    expect(
      oneMoreFits(1, 3, { cores: 28, load: 28 - RUN_NEEDS_CORES, freeGb: 60 }),
    ).toBe(true);
    expect(
      oneMoreFits(1, 3, { cores: 28, load: 2, freeGb: RUN_NEEDS_GB - 0.5 }),
    ).toBe(false);
    expect(whyNotOneMore(1, 3, busy)).toContain("the machine is busy");
    expect(whyNotOneMore(1, 3, { ...idle, freeGb: 1 })).toContain(
      "short of memory",
    );
    expect(whyNotOneMore(2, 2, idle)).toContain("the most at once is 2");
    expect(whyNotOneMore(1, 2, idle)).toBeUndefined();
  });

  test("the most at once is the charter's [verify] test_runs; FLEET_TEST_RUNS wins; else the built-in number", () => {
    const root = join(base, `repo${n++}`);
    mkdirSync(join(root, ".fleet"), { recursive: true });
    expect(mostRuns({}, root)).toBe(DEFAULT_MOST_RUNS);
    writeFileSync(
      join(root, ".fleet", "ops.toml"),
      'schema_version = 1\n\n[merge]\ntest_runs = 7\n\n[verify]\ncheck = "bun run check"\ntest_runs = 3 # the Mac carries three\n',
    );
    expect(charterTestRuns(root)).toBe(3);
    expect(mostRuns({}, root)).toBe(3);
    expect(mostRuns({ FLEET_TEST_RUNS: "1" }, root)).toBe(1);
    expect(mostRuns({ FLEET_TEST_RUNS: "0" }, root)).toBe(3);
    expect(mostRuns({ FLEET_TEST_RUNS: "many" }, root)).toBe(3);
  });

  test("the charter takes test_runs as a whole number from 1 to 8 and refuses anything else", () => {
    expect(
      parseCharter("schema_version = 1\n[verify]\ntest_runs = 3\n").verify
        .test_runs,
    ).toBe(3);
    expect(
      parseCharter("schema_version = 1\n").verify.test_runs,
    ).toBeUndefined();
    for (const bad of ["0", "9", "1.5", '"2"'])
      expect(() =>
        parseCharter(`schema_version = 1\n[verify]\ntest_runs = ${bad}\n`),
      ).toThrow();
  });
});

describe("waiting for a test run", () => {
  test("three waiting runs of different priority go in order, and the running suite is never stopped", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, {
      pid: 10,
      priority: "low",
      most: 1,
    });
    const low = waiter(path, "low", went, {
      pid: 11,
      priority: "low",
      most: 1,
    });
    await wait(30);
    const urgent = waiter(path, "urgent", went, {
      pid: 12,
      priority: "urgent",
      most: 1,
    });
    await wait(30);
    const high = waiter(path, "high", went, {
      pid: 13,
      priority: "high",
      most: 1,
    });
    await wait(60);
    // The urgent run came last and still waits: the suite that runs is left to end.
    expect(went).toEqual(["running"]);
    expect(testLockHolder(path)?.pid).toBe(10);
    expect(waitingRuns(path, { alive: () => true }).map((t) => t.pid)).toEqual([
      12, 13, 11,
    ]);
    running();
    (await urgent)();
    (await high)();
    (await low)();
    expect(went).toEqual(["running", "urgent", "high", "low"]);
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(testQueueDir(path))).toEqual([]);
  });

  test("a landing goes before agents' own runs, also more urgent ones; the longest waiting goes first among equals", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, { pid: 20, most: 1 });
    const first = waiter(path, "agent 1", went, {
      pid: 21,
      most: 1,
      priority: "urgent",
    });
    await wait(30);
    const second = waiter(path, "agent 2", went, {
      pid: 22,
      most: 1,
      priority: "urgent",
    });
    await wait(30);
    const landing = waiter(path, "landing", went, {
      pid: 23,
      most: 1,
      kind: "landing",
      task: "T9",
      priority: "low",
    });
    await wait(60);
    running();
    (await landing)();
    (await first)();
    (await second)();
    expect(went).toEqual(["running", "landing", "agent 1", "agent 2"]);
  });

  test("a dead holder never blocks, and neither does a dead waiter at the head of the queue", async () => {
    const path = lockFile();
    const dead = new Set([999_001, 999_002]);
    writeFileSync(
      path,
      JSON.stringify({ pid: 999_001, cwd: "/gone", started: "x" }),
    );
    mkdirSync(testQueueDir(path), { recursive: true });
    writeFileSync(
      join(testQueueDir(path), "999002.json"),
      JSON.stringify(ticket({ pid: 999_002, priority: "urgent" })),
    );
    const release = await takeTestLock({
      path,
      pid: 30,
      priority: "low",
      most: 1,
      alive: (pid) => !dead.has(pid),
      pollMs: 5,
      env: {},
    });
    expect(testLockHolder(path)?.pid).toBe(30);
    expect(readdirSync(testQueueDir(path))).toEqual([]);
    release();
  });

  test("a waiter that stopped looking is passed over, even while its process lives", async () => {
    const path = lockFile();
    mkdirSync(testQueueDir(path), { recursive: true });
    const stuck = join(testQueueDir(path), "40.json");
    writeFileSync(
      stuck,
      JSON.stringify(ticket({ pid: 40, priority: "urgent" })),
    );
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(stuck, old, old);
    const release = await takeTestLock({
      path,
      pid: 41,
      priority: "low",
      most: 1,
      alive: () => true,
      pollMs: 5,
      env: {},
    });
    expect(testLockHolder(path)?.pid).toBe(41);
    release();
  });

  test("a second run starts beside the first when the machine can carry it, in its own place", async () => {
    const path = lockFile();
    const went: string[] = [];
    const first = await waiter(path, "first", went, { pid: 50, most: 2 });
    const second = await waiter(path, "second", went, {
      pid: 51,
      most: 2,
      machine: () => idle,
    });
    expect(
      runningSuites(path, () => true).map((r) => [r.place, r.pid]),
    ).toEqual([
      [1, 50],
      [2, 51],
    ]);
    expect(testLockHolder(runPlacePath(path, 2))?.pid).toBe(51);
    // The places are full: a third waits, however idle the machine.
    const third = waiter(path, "third", went, {
      pid: 52,
      most: 2,
      machine: () => idle,
    });
    await wait(60);
    expect(went).toEqual(["first", "second"]);
    first();
    const releaseThird = await third;
    expect(testLockHolder(path)?.pid).toBe(52);
    releaseThird();
    second();
    expect(existsSync(runPlacePath(path, 2))).toBe(false);
  });

  test("a busy machine carries one run only; the next starts when the load has gone", async () => {
    const path = lockFile();
    const went: string[] = [];
    let machine = busy;
    const lines: string[] = [];
    const first = await waiter(path, "first", went, { pid: 60, most: 3 });
    const second = waiter(path, "second", went, {
      pid: 61,
      most: 3,
      machine: () => machine,
      log: (l) => lines.push(l),
    });
    await wait(60);
    expect(went).toEqual(["first"]);
    expect(lines.join("\n")).toContain("the machine is busy: load 27.0");
    machine = idle;
    (await second)();
    expect(went).toEqual(["first", "second"]);
    first();
  });

  test("the machine is measured only once a run that just started has had time to show its load", async () => {
    const path = lockFile();
    const went: string[] = [];
    let measured = 0;
    const lines: string[] = [];
    const first = await waiter(path, "first", went, { pid: 70, most: 2 });
    const second = waiter(path, "second", went, {
      pid: 71,
      most: 2,
      settleMs: 150,
      machine: () => {
        measured++;
        return idle;
      },
      log: (l) => lines.push(l),
    });
    await wait(60);
    expect(measured).toBe(0);
    expect(went).toEqual(["first"]);
    expect(lines[0]).toContain("the machine is measured 0 s after a start");
    (await second)();
    expect(measured).toBe(1);
    first();
  });

  // Seen on the PC on 25 Dec: one suite used 11 to 16 of 16 cores, its load dipped for a moment
  // between two groups, and a second suite started beside it.
  test("room for a moment starts nothing: the machine must have room at every look for a while", async () => {
    const path = lockFile();
    const went: string[] = [];
    let looks = 0;
    let dips = true;
    const lines: string[] = [];
    const first = await waiter(path, "first", went, { pid: 75, most: 2 });
    const second = waiter(path, "second", went, {
      pid: 76,
      most: 2,
      steadyMs: 80,
      // Busy, with room at every third look only.
      machine: () => (!dips || ++looks % 3 === 0 ? idle : busy),
      log: (l) => lines.push(l),
    });
    await wait(400);
    expect(looks).toBeGreaterThan(9);
    expect(went).toEqual(["first"]);
    expect(lines[0]).toContain("the machine is busy");
    dips = false;
    (await second)();
    expect(went).toEqual(["first", "second"]);
    first();
  });

  test("a waiting run says its place in the queue and who is ahead", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, {
      pid: 80,
      most: 1,
      task: "P30.SS1.SH1.T68",
      cwd: "/berth/t68",
    });
    const ahead = waiter(path, "ahead", went, {
      pid: 81,
      most: 1,
      task: "P30.SS1.SH1.T63",
      priority: "urgent",
      kind: "landing",
    });
    await wait(30);
    const lines: string[] = [];
    const me = waiter(path, "me", went, {
      pid: 82,
      most: 1,
      task: "P30.SS1.SH1.T64",
      priority: "high",
      log: (l) => lines.push(l),
    });
    await wait(60);
    expect(lines[0]).toStartWith(
      "waiting for a test run: place 2 of 2 in the queue; ahead: P30.SS1.SH1.T63 (urgent, landing); running, 1 of at most 1: P30.SS1.SH1.T68 (process 80, since ",
    );
    running();
    const releaseAhead = await ahead;
    await wait(60);
    // Its place changed, so it says so without waiting for the minute.
    expect(lines).toHaveLength(2);
    expect(lines[1]).toStartWith(
      "waiting for a test run: place 1 of 1 in the queue; nobody ahead; running, ",
    );
    releaseAhead();
    (await me)();
  });

  test("two runs that arrive in the same moment never both start where one may run", async () => {
    for (let round = 0; round < 5; round++) {
      const path = lockFile();
      const went: string[] = [];
      const all = [1, 2, 3, 4, 5, 6].map((i) =>
        waiter(path, `run ${i}`, went, { pid: 200 + i, most: 1, pollMs: 1 }),
      );
      let most = 0;
      const ended: Promise<void>[] = [];
      for (const one of all)
        ended.push(
          one.then(async (release) => {
            most = Math.max(most, runningSuites(path, () => true).length);
            await wait(10);
            most = Math.max(most, runningSuites(path, () => true).length);
            release();
          }),
        );
      await Promise.all(ended);
      expect(went).toHaveLength(6);
      expect(most).toBe(1);
    }
  });

  test("a run that gave up waiting leaves the queue", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, { pid: 90, most: 1 });
    let t = 0;
    await expect(
      takeTestLock({
        path,
        pid: 91,
        cwd: "/elsewhere",
        most: 1,
        alive: () => true,
        env: { FLEET_TEST_LOCK_WAIT_MINUTES: "1" },
        now: () => t,
        sleep: async () => {
          t += 30_000;
        },
      }),
    ).rejects.toThrow("nothing was run");
    expect(readdirSync(testQueueDir(path))).toEqual([]);
    running();
  });
});

describe("fleetctl tests queue", () => {
  test("shows what runs and what waits, in the order they go", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, {
      pid: 100,
      most: 1,
      task: "P30.SS1.SH1.T68",
      priority: "normal",
      cwd: "/berth/t68",
    });
    const low = waiter(path, "low", went, {
      pid: 101,
      most: 1,
      task: "P2.T1",
      priority: "low",
      cwd: "/berth/p2t1",
    });
    await wait(30);
    const urgent = waiter(path, "urgent", went, {
      pid: 102,
      most: 1,
      task: "P30.SS1.SH1.T63",
      priority: "urgent",
      kind: "landing",
      cwd: "/check/t63",
    });
    await wait(60);
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(`ERR ${l}`),
      env: { FLEET_TEST_LOCK: path, FLEET_TEST_RUNS: "1" },
      cwd: base,
      alive: () => true,
    };
    expect(runTestsCommand(["queue"], o)).toBe(0);
    expect(out[0]).toBe(
      "test runs on this machine: 1 running, 2 waiting; at most 1 at once, fewer when the machine is busy, never none",
    );
    expect(out[1]).toBe("running:");
    expect(out[2]).toBe(
      "  P30.SS1.SH1.T68 (normal, agent), under a minute so far, process 100, /berth/t68",
    );
    expect(out[3]).toStartWith("waiting, in the order they go");
    expect(out[4]).toBe(
      "  1. P30.SS1.SH1.T63 (urgent, landing), waiting under a minute, process 102, /check/t63",
    );
    expect(out[5]).toBe(
      "  2. P2.T1 (low, agent), waiting under a minute, process 101, /berth/p2t1",
    );
    out.length = 0;
    expect(runTestsCommand(["queue", "--json"], o)).toBe(0);
    const json = JSON.parse(out[0] as string);
    expect(json.most).toBe(1);
    expect(json.running.map((r: { pid: number }) => r.pid)).toEqual([100]);
    expect(json.waiting.map((t: { pid: number }) => t.pid)).toEqual([102, 101]);
    // A read: the queue is as it was.
    expect(testQueueNow(path, { alive: () => true }).waiting).toHaveLength(2);
    running();
    (await urgent)();
    (await low)();

    out.length = 0;
    expect(runTestsCommand(["queue"], o)).toBe(0);
    expect(out.slice(1)).toEqual(["running: none", "waiting: none"]);
    out.length = 0;
    expect(runTestsCommand(["nonsense"], o)).toBe(1);
    expect(out[0]).toBe("ERR Usage: fleetctl tests queue [--json]");
  });
});
