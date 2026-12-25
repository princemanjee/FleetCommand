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
import {
  clearGonePlace,
  KEPT_NOTE_MAX_MS,
  KEPT_PLACE_MS,
  lastStarted,
  processBorn,
  runningSuites,
  runPlacePath,
  stillRuns,
  type TestLockOptions,
  takeKeptPlace,
  takeTestLock,
  testLockHolder,
  testQueueDir,
  testQueueNow,
  waitingRuns,
} from "../src/test-lock.ts";
import {
  AGENT_TURN_AFTER_MS,
  DEFAULT_MOST_RUNS,
  LANDINGS_IN_A_ROW,
  type MachineNow,
  machineTestRuns,
  mostRuns,
  oneMoreFits,
  priorityFromItems,
  type QueueTicket,
  queueOrder,
  queueTurn,
  RUN_NEEDS_CORES,
  RUN_NEEDS_GB,
  repoOfFolder,
  runIdentity,
  taskOfFolder,
  WAIT_RAISES_MS,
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
    parents: () => new Map(),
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
  test("landings first, the most urgent first among landings and among agents, then the longest waiting (all came within half an hour)", () => {
    const order = queueOrder(
      [
        ticket({ pid: 1, priority: "low", since: "2026-12-25T09:16:00.000Z" }),
        ticket({ pid: 2, priority: "high", since: "2026-12-25T09:25:00.000Z" }),
        ticket({
          pid: 3,
          priority: "urgent",
          since: "2026-12-25T09:30:00.000Z",
        }),
        ticket({
          pid: 4,
          priority: "high",
          kind: "landing",
          since: "2026-12-25T09:20:00.000Z",
        }),
        ticket({ pid: 5, priority: "high", since: "2026-12-25T09:18:00.000Z" }),
        ticket({
          pid: 6,
          priority: "normal",
          since: "2026-12-25T09:30:00.000Z",
        }),
        ticket({
          pid: 7,
          priority: "low",
          kind: "landing",
          since: "2026-12-25T09:16:30.000Z",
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
          since: "2026-12-25T09:17:00.000Z",
        }),
      ],
      Date.parse("2026-12-25T09:45:00.000Z"),
    ).map((t) => t.pid);
    // The landings 8, 9, 4, 7 by priority then wait; then the agents' own runs the same way.
    expect(order).toEqual([8, 9, 4, 7, 3, 5, 2, 6, 1]);
  });

  // The review of 25 Dec, point 6: normal work could wait 180 minutes behind more urgent runs
  // that kept coming, and then fail.
  test("waiting raises a run's turn: one priority for each half hour, past urgent and past a landing", () => {
    const at = Date.parse("2026-12-25T12:00:00.000Z");
    const waited = (minutes: number) =>
      new Date(at - minutes * 60_000).toISOString();
    expect(WAIT_RAISES_MS).toBe(30 * 60_000);
    const turn = (o: Partial<QueueTicket>, minutes: number) =>
      queueTurn(ticket({ pid: 1, ...o, since: waited(minutes) }), at);
    expect(turn({ priority: "urgent", kind: "landing" }, 0)).toBe(0);
    expect(turn({ priority: "low", kind: "landing" }, 29)).toBe(3);
    expect(turn({ priority: "urgent" }, 0)).toBe(4);
    expect(turn({ priority: "normal" }, 0)).toBe(6);
    expect(turn({ priority: "normal" }, 30)).toBe(5);
    expect(turn({ priority: "normal" }, 185)).toBe(0);
    expect(turn({ priority: "low" }, 600)).toBe(-13);
    // A ticket whose time cannot be read has just come; one dated ahead has waited nothing.
    expect(queueTurn(ticket({ pid: 1, since: "?" }), at)).toBe(6);
    expect(turn({ priority: "normal" }, -90)).toBe(6);

    const order = (tickets: QueueTicket[]) =>
      queueOrder(tickets, at).map((t) => t.pid);
    // A normal run that has waited an hour goes before a high one that has just come.
    expect(
      order([
        ticket({ pid: 1, priority: "high", since: waited(1) }),
        ticket({ pid: 2, priority: "normal", since: waited(61) }),
      ]),
    ).toEqual([2, 1]);
    // And, after three and a half hours, before an urgent landing that has just come.
    expect(
      order([
        ticket({
          pid: 1,
          priority: "urgent",
          kind: "landing",
          since: waited(1),
        }),
        ticket({ pid: 2, priority: "normal", since: waited(211) }),
        ticket({ pid: 3, priority: "urgent", since: waited(5) }),
      ]),
    ).toEqual([2, 1, 3]);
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

  // The review of 25 Dec, point 8: the number was read from each copy's charter, so two waiting
  // runs could each count with another most.
  test("the most at once is the machine's test_runs, the same from every copy; FLEET_TEST_RUNS wins; else the built-in number", () => {
    const home = join(base, `home${n++}`);
    mkdirSync(home, { recursive: true });
    expect(mostRuns({}, home)).toBe(DEFAULT_MOST_RUNS);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ fleet_name: "f", test_runs: 3 }),
    );
    expect(machineTestRuns({}, home)).toBe(3);
    expect(mostRuns({}, home)).toBe(3);
    // The fleet home named by the environment is the machine's, whatever folder a run is in.
    expect(mostRuns({ FLEET_HOME: home })).toBe(3);
    expect(mostRuns({ FLEET_TEST_RUNS: "1" }, home)).toBe(1);
    expect(mostRuns({ FLEET_TEST_RUNS: "0" }, home)).toBe(3);
    expect(mostRuns({ FLEET_TEST_RUNS: "many" }, home)).toBe(3);
    for (const bad of [0, 9, 1.5, "2", null]) {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ test_runs: bad }),
      );
      expect(machineTestRuns({}, home)).toBeUndefined();
    }
    writeFileSync(join(home, "settings.json"), "not json");
    expect(mostRuns({}, home)).toBe(DEFAULT_MOST_RUNS);
  });

  test("a copy's charter does not set it: two runs from two copies count with one number", async () => {
    const home = join(base, `home${n++}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "settings.json"), '{ "test_runs": 1 }');
    // A copy whose charter asks for three, as the first build of this task read it.
    const copy = join(base, `copy${n++}`);
    mkdirSync(join(copy, ".fleet"), { recursive: true });
    writeFileSync(
      join(copy, ".fleet", "ops.toml"),
      "schema_version = 1\n\n[verify]\ntest_runs = 3\n",
    );
    const path = lockFile();
    const went: string[] = [];
    const env = { FLEET_HOME: home };
    const first = await waiter(path, "first", went, { pid: 70, env });
    const second = waiter(path, "second", went, {
      pid: 71,
      env,
      cwd: copy,
      root: copy,
      machine: () => idle,
    });
    await wait(80);
    expect(went).toEqual(["first"]);
    first();
    (await second)();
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
      parents: () => new Map(),
      pollMs: 5,
      env: {},
    });
    expect(testLockHolder(path)?.pid).toBe(30);
    expect(readdirSync(testQueueDir(path))).toEqual([]);
    release();
  });

  // The review of 25 Dec, point 4: a waiter was judged by its file's age on the clock, so after
  // the machine slept, or the clock was set, a live urgent run lost its place.
  test("a live waiter keeps its place whatever the clock says: an old file alone removes nobody", async () => {
    const path = lockFile();
    mkdirSync(testQueueDir(path), { recursive: true });
    const urgent = join(testQueueDir(path), "40.json");
    writeFileSync(
      urgent,
      JSON.stringify(
        ticket({
          pid: 40,
          priority: "urgent",
          since: new Date().toISOString(),
        }),
      ),
    );
    // As after ten minutes of sleep: the file's time is long past.
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(urgent, old, old);
    expect(waitingRuns(path, { alive: () => true }).map((t) => t.pid)).toEqual([
      40,
    ]);
    const went: string[] = [];
    const low = waiter(path, "low", went, {
      pid: 41,
      priority: "low",
      most: 1,
    });
    await wait(120);
    expect(went).toEqual([]);
    expect(existsSync(urgent)).toBe(true);
    expect(
      waitingRuns(path, { alive: () => true, clear: true }).map((t) => t.pid),
    ).toEqual([40, 41]);
    // The urgent run takes its place and ends; then the low one goes.
    rmSync(urgent);
    (await low)();
    expect(went).toEqual(["low"]);
  });

  test("a waiter that lives but stopped looking is passed over by one that watched its file stand still; it keeps its file", async () => {
    const path = lockFile();
    mkdirSync(testQueueDir(path), { recursive: true });
    const stuck = join(testQueueDir(path), "42.json");
    writeFileSync(
      stuck,
      JSON.stringify(
        ticket({
          pid: 42,
          priority: "urgent",
          since: new Date().toISOString(),
        }),
      ),
    );
    const began = Date.now();
    const release = await takeTestLock({
      path,
      pid: 43,
      priority: "low",
      most: 1,
      alive: () => true,
      parents: () => new Map(),
      pollMs: 5,
      staleMs: 60,
      env: {},
      cwd: "/elsewhere/low",
    });
    // Not at once: only after it watched for the time given.
    expect(Date.now() - began).toBeGreaterThanOrEqual(55);
    expect(testLockHolder(path)?.pid).toBe(43);
    expect(existsSync(stuck)).toBe(true);
    release();
  });

  test("a gap between two looks (the machine slept) passes nobody over", async () => {
    const path = lockFile();
    mkdirSync(testQueueDir(path), { recursive: true });
    const other = join(testQueueDir(path), "44.json");
    writeFileSync(
      other,
      JSON.stringify(
        ticket({
          pid: 44,
          priority: "urgent",
          since: new Date(0).toISOString(),
        }),
      ),
    );
    // Each look is an hour after the last, as the clock tells it.
    let t = 0;
    let looks = 0;
    await expect(
      takeTestLock({
        path,
        pid: 45,
        priority: "low",
        most: 1,
        alive: () => true,
        parents: () => new Map(),
        pollMs: 1_000,
        staleMs: 60_000,
        env: { FLEET_TEST_LOCK_WAIT_MINUTES: "600" },
        cwd: "/elsewhere/low",
        now: () => t,
        sleep: async () => {
          looks++;
          t += 3600_000;
        },
      }),
    ).rejects.toThrow("nothing was run");
    // Ten hours by the clock, ten looks: 3 s of watching each at most, far from a minute.
    expect(looks).toBe(10);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  // The review of 25 Dec, point 5: a process number is given out again, and a record of a run
  // that ended then counted as running for as long as the new process lived.
  test("a process with the same number that started at another time holds no place and no ticket", async () => {
    const path = lockFile();
    const bornOf = (pid: number) =>
      pid === 60 || pid === 61 ? "B" : undefined;
    const alive = () => true;
    writeFileSync(
      path,
      JSON.stringify({ pid: 60, cwd: "/gone", started: "x", born: "A" }),
    );
    mkdirSync(testQueueDir(path), { recursive: true });
    writeFileSync(
      join(testQueueDir(path), "61.json"),
      JSON.stringify({ ...ticket({ pid: 61, priority: "urgent" }), born: "A" }),
    );
    expect(stillRuns({ pid: 60, born: "A" }, alive, bornOf)).toBe(false);
    expect(stillRuns({ pid: 60, born: "B" }, alive, bornOf)).toBe(true);
    // A record with no start time, as an older copy writes it, is judged by the number alone.
    expect(stillRuns({ pid: 60 }, alive, bornOf)).toBe(true);
    // Where the system cannot say when a live process started, a live run keeps its place.
    expect(stillRuns({ pid: 62, born: "A" }, alive, bornOf)).toBe(true);
    expect(stillRuns({ pid: 60, born: "B" }, () => false, bornOf)).toBe(false);
    expect(runningSuites(path, alive, false, bornOf)).toEqual([]);
    expect(waitingRuns(path, { alive, bornOf })).toEqual([]);
    const release = await takeTestLock({
      path,
      pid: 63,
      born: "C",
      priority: "low",
      most: 1,
      alive,
      bornOf,
      pollMs: 5,
      env: {},
      cwd: "/elsewhere/low",
    });
    expect(testLockHolder(path)).toMatchObject({ pid: 63, born: "C" });
    expect(readdirSync(testQueueDir(path))).toEqual([]);
    release();
  });

  test("a real run's records carry when its process started, and it is found running by it", async () => {
    const path = lockFile();
    const release = await takeTestLock({
      path,
      most: 1,
      pollMs: 5,
      env: {},
      cwd: "/elsewhere/real",
    });
    const holder = testLockHolder(path);
    expect(holder?.pid).toBe(process.pid);
    expect(holder?.born).toBe(processBorn(process.pid) as string);
    expect(typeof holder?.born).toBe("string");
    expect(runningSuites(path).map((r) => r.pid)).toEqual([process.pid]);
    // The same number with another start: not this run.
    writeFileSync(path, JSON.stringify({ ...holder, born: "long ago" }));
    expect(runningSuites(path)).toEqual([]);
    writeFileSync(path, JSON.stringify(holder));
    release();
    expect(existsSync(path)).toBe(false);
  });

  // The review of 25 Dec, point 3: clearing a holder that is gone was "read, then delete". A run
  // that took the place between the two had its file deleted, and another run took the place too.
  test("clearing a place whose holder is gone never removes the file of a run that took it meanwhile", () => {
    const path = lockFile();
    const gone = {
      pid: 999_101,
      cwd: "/gone",
      started: "2026-12-25T09:00:00Z",
    };
    const live = { pid: 80, cwd: "/live", started: "2026-12-25T09:05:00Z" };
    // What was read is still there: it is removed.
    writeFileSync(path, JSON.stringify(gone));
    clearGonePlace(path, gone);
    expect(existsSync(path)).toBe(false);
    // Another run took the place after the read: its file stays, whole.
    writeFileSync(path, JSON.stringify(live));
    clearGonePlace(path, gone);
    expect(testLockHolder(path)).toEqual(live);
    // A file that could not be read when it was looked at, and holds a run by now: it stays.
    clearGonePlace(path, undefined);
    expect(testLockHolder(path)).toEqual(live);
    // One that still cannot be read is removed.
    writeFileSync(path, "");
    clearGonePlace(path, undefined);
    expect(existsSync(path)).toBe(false);
    // Nothing is left beside it, and a place that is not there is no error.
    clearGonePlace(path, gone);
    expect(readdirSync(base).filter((f) => f.includes(".gone-"))).toEqual([]);
  });

  // The review of 25 Dec, point 6: a run failed after 180 minutes of waiting.
  test("no run fails for having waited: with no limit asked for it waits on, and goes when the place is free", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, { pid: 85, most: 1 });
    let t = Date.now();
    let looks = 0;
    const patient = takeTestLock({
      path,
      pid: 86,
      cwd: "/elsewhere/patient",
      most: 1,
      alive: () => true,
      parents: () => new Map(),
      env: {},
      now: () => t,
      sleep: async () => {
        looks++;
        t += 10 * 60_000;
        // After 400 minutes of waiting by the clock, the running suite ends.
        if (looks === 40) running();
        await wait(0);
      },
    });
    const release = await patient;
    expect(looks).toBe(40);
    expect(testLockHolder(path)?.pid).toBe(86);
    release();
  }, 30_000);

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
  }, 60_000);

  // The review of 25 Dec, point 9 (the check after a place is taken): a run that takes a place
  // looks once more at who else started since it looked, and only the earliest keeps its place.
  test("a run that took a place in the same instant as an earlier one gives it back and waits on", async () => {
    const path = lockFile();
    const went: string[] = [];
    const first = await waiter(path, "first", went, { pid: 95, most: 2 });
    let measured = 0;
    const late = waiter(path, "late", went, {
      pid: 97,
      most: 2,
      machine: () => {
        // Between this run's look and its taking a place, another run takes the second place.
        if (measured++ === 0)
          writeFileSync(
            runPlacePath(path, 2),
            JSON.stringify({
              pid: 96,
              cwd: "/elsewhere/quick",
              started: new Date(Date.now() - 1_000).toISOString(),
            }),
          );
        return idle;
      },
    });
    await wait(80);
    // Two may run, and two do: the late one did not keep a third place.
    expect(went).toEqual(["first"]);
    expect(
      runningSuites(path, () => true)
        .map((r) => r.pid)
        .sort(),
    ).toEqual([95, 96]);
    expect(existsSync(runPlacePath(path, 3))).toBe(false);
    rmSync(runPlacePath(path, 2));
    (await late)();
    first();
  });

  // The supervisor's finding on P10.SS1.SH1.T238 and the review's point 7: only a direct child of
  // the holder was spared the wait. The whole chain of parents is walked.
  test("a run started inside a running suite, at any depth, never waits on it; any other run does", async () => {
    const path = lockFile();
    const holder = 500;
    writeFileSync(
      path,
      JSON.stringify({ pid: holder, cwd: "/a/suite", started: "then" }),
    );
    const inside = new Map([
      [process.pid, 400],
      [400, 300],
      [300, holder],
      [holder, 1],
    ]);
    const lines: string[] = [];
    const release = await takeTestLock({
      path,
      most: 1,
      alive: () => true,
      parents: () => inside,
      pollMs: 5,
      env: {},
      cwd: "/elsewhere/inside",
      log: (l) => lines.push(l),
    });
    // No waiting, no place of its own, and the suite's place is left alone.
    expect(lines).toEqual([]);
    release();
    expect(testLockHolder(path)?.pid).toBe(holder);
    expect(readdirSync(testQueueDir(path))).toEqual([]);

    // A run whose parents do not lead to the holder waits.
    const outside = new Map([
      [process.pid, 400],
      [400, 1],
      [holder, 1],
    ]);
    await expect(
      takeTestLock({
        path,
        most: 1,
        alive: () => true,
        parents: () => outside,
        pollMs: 5,
        env: { FLEET_TEST_LOCK_WAIT_MINUTES: "0.001" },
        cwd: "/elsewhere/outside",
      }),
    ).rejects.toThrow("nothing was run");
    // Where the system cannot give the tree, a direct child is still known.
    writeFileSync(
      path,
      JSON.stringify({ pid: process.ppid, cwd: "/a/suite", started: "then" }),
    );
    const direct = await takeTestLock({
      path,
      most: 1,
      alive: () => true,
      parents: () => undefined,
      pollMs: 5,
      env: {},
      cwd: "/elsewhere/direct",
    });
    direct();
    expect(testLockHolder(path)?.pid).toBe(process.ppid);
  });

  // The review of 24fe9c97, point 2: landings always went ahead and waiting has no limit, so an
  // agent's run could wait for hours behind a stream of landings.
  test("after two landings in a row, an agent's run that has waited over 15 minutes goes next", () => {
    expect(LANDINGS_IN_A_ROW).toBe(2);
    expect(AGENT_TURN_AFTER_MS).toBe(15 * 60_000);
    const at = Date.parse("2026-12-25T12:00:00.000Z");
    const waited = (minutes: number) =>
      new Date(at - minutes * 60_000).toISOString();
    const line = [
      ticket({ pid: 1, kind: "landing", priority: "urgent", since: waited(1) }),
      ticket({ pid: 2, kind: "landing", priority: "low", since: waited(2) }),
      ticket({ pid: 3, priority: "low", since: waited(20) }),
      ticket({ pid: 4, priority: "urgent", since: waited(16) }),
      ticket({ pid: 5, priority: "urgent", since: waited(14) }),
    ];
    const order = (last: ("landing" | "agent")[]) =>
      queueOrder(line, at, last).map((t) => t.pid);
    // By the turns alone: the landings, then the agents.
    expect(order([])).toEqual([1, 2, 4, 5, 3]);
    expect(order(["landing"])).toEqual([1, 2, 4, 5, 3]);
    expect(order(["landing", "agent"])).toEqual([1, 2, 4, 5, 3]);
    expect(order(["landing", "landing", "agent"])).toEqual([1, 2, 4, 5, 3]);
    // Two landings started last: the first agent's run that has waited over 15 minutes goes
    // next (the urgent one of 16 minutes; the one of 14 has not waited long enough).
    expect(order(["landing", "landing"])).toEqual([4, 1, 2, 5, 3]);
    expect(order(["agent", "landing", "landing"])).toEqual([4, 1, 2, 5, 3]);
    // No agent has waited that long: the landings go on.
    expect(
      queueOrder([line[0] as QueueTicket, line[4] as QueueTicket], at, [
        "landing",
        "landing",
      ]).map((t) => t.pid),
    ).toEqual([1, 5]);
  });

  test("the queue itself keeps what started last: two landings, then the agent that waited, then landings again", async () => {
    const path = lockFile();
    const went: string[] = [];
    const longAgo = Date.now() - 16 * 60_000;
    // The agent's run has waited 16 minutes: its ticket's time says so (a killed run's kept place).
    mkdirSync(testQueueDir(path), { recursive: true });
    const running = await waiter(path, "running", went, {
      pid: 300,
      most: 1,
      kind: "landing",
    });
    expect(lastStarted(path)).toEqual(["landing"]);
    const landings = [1, 2, 3].map((i) =>
      waiter(path, `landing ${i}`, went, {
        pid: 300 + i,
        most: 1,
        kind: "landing",
        priority: "urgent",
      }),
    );
    let t = longAgo;
    const agent = waiter(path, "agent", went, {
      pid: 310,
      most: 1,
      priority: "low",
      // Its clock began 16 minutes ago; from its first look on it tells the real time.
      now: () => {
        const v = t;
        t = Date.now();
        return v;
      },
    });
    await wait(60);
    running();
    for (const l of landings) {
      const release = await Promise.race([l, agent]);
      await wait(20);
      release();
      if (went.length === 3) break;
    }
    await wait(60);
    for (const p of [...landings, agent]) (await p)();
    // The run in place was a landing; one more landing makes two in a row; then the agent.
    expect(went.slice(0, 3)).toEqual(["running", "landing 1", "agent"]);
    expect(went).toHaveLength(5);
    expect(lastStarted(path)).toEqual([
      "landing",
      "landing",
      "agent",
      "landing",
      "landing",
    ]);
  });

  // The same review: a killed and retried run keeps its place in the line.
  test("a run killed while it waited, and tried again, has its place in the line back; another run does not get it", async () => {
    const path = lockFile();
    const went: string[] = [];
    const since = new Date(Date.now() - 40 * 60_000).toISOString();
    const dead = new Set([400]);
    const alive = (pid: number) => !dead.has(pid);
    mkdirSync(testQueueDir(path), { recursive: true });
    // It waited 40 minutes and was killed: its file is still there, its process is not.
    writeFileSync(
      join(testQueueDir(path), "400.json"),
      JSON.stringify(
        ticket({
          pid: 400,
          cwd: "/elsewhere/retried",
          task: "T5",
          priority: "low",
          since,
        }),
      ),
    );
    const running = await waiter(path, "running", went, {
      pid: 401,
      most: 1,
      alive,
      cwd: "/elsewhere/running",
    });
    // Another waiter clears the dead ticket; the place is kept.
    const other = waiter(path, "other", went, {
      pid: 402,
      most: 1,
      alive,
      priority: "normal",
    });
    await wait(40);
    expect(readdirSync(testQueueDir(path))).toEqual(["402.json"]);
    // The retry: the same folder, Task and kind, a new process.
    const retried = waiter(path, "retried", went, {
      pid: 403,
      most: 1,
      alive,
      cwd: "/elsewhere/retried",
      task: "T5",
      priority: "low",
    });
    await wait(40);
    const line = waitingRuns(path, { alive });
    // Low, and it came last; with its 40 minutes it goes before the normal run that just came.
    expect(line.map((x) => x.pid)).toEqual([403, 402]);
    expect(line[0]?.since).toBe(since);
    // The note is used up: a third run of that folder starts at the end of the line.
    expect(
      takeKeptPlace(
        path,
        { cwd: "/elsewhere/retried", task: "T5", kind: "agent" },
        { alive },
      ),
    ).toBeUndefined();
    running();
    (await retried)();
    (await other)();
    expect(went).toEqual(["running", "retried", "other"]);
  });

  test("a kept place is for the same Task and kind, whatever the folder, and for an hour", () => {
    const path = lockFile();
    const at = Date.parse("2026-12-25T12:00:00.000Z");
    const since = new Date(at - 10 * 60_000).toISOString();
    const dead = () => false;
    const killed = (cwd: string) => {
      mkdirSync(testQueueDir(path), { recursive: true });
      writeFileSync(
        join(testQueueDir(path), "500.json"),
        JSON.stringify(ticket({ pid: 500, cwd, task: "T5", since })),
      );
      waitingRuns(path, { alive: dead, clear: true, now: at });
    };
    const me = (cwd: string, task = "T5", kind = "agent") => ({
      cwd,
      task,
      kind,
    });
    // Another Task, or another kind, is another run.
    killed("/a");
    expect(takeKeptPlace(path, me("/a", "T6"), { now: at })).toBeUndefined();
    expect(
      takeKeptPlace(path, me("/a", "T5", "landing"), { now: at }),
    ).toBeUndefined();
    // The Task says whose place it is, not the folder: a landing check has a new folder each time.
    expect(takeKeptPlace(path, me("/b"), { now: at + 60_000 })).toBe(since);
    expect(takeKeptPlace(path, me("/a"), { now: at + 60_000 })).toBeUndefined();
    killed("/a");
    expect(KEPT_PLACE_MS).toBe(60 * 60_000);
    expect(
      takeKeptPlace(path, me("/a"), { now: at + KEPT_PLACE_MS + 1 }),
    ).toBeUndefined();
  });

  // The second review of 36e436f8: a landing's check gets a new folder each time, so its retry
  // never found the place kept under the old folder's name.
  test("a killed landing's retry keeps its place, though its check has another folder; a run with no Task goes by its folder", async () => {
    const path = lockFile();
    const went: string[] = [];
    const since = new Date(Date.now() - 20 * 60_000).toISOString();
    const dead = new Set([600, 601]);
    const alive = (pid: number) => !dead.has(pid);
    mkdirSync(testQueueDir(path), { recursive: true });
    writeFileSync(
      join(testQueueDir(path), "600.json"),
      JSON.stringify(
        ticket({
          pid: 600,
          cwd: "/repo/.fleet/merge-check/T5+first",
          task: "T5",
          kind: "landing",
          since,
        }),
      ),
    );
    const noTask = ticket({ pid: 601, cwd: "/some/folder", since });
    writeFileSync(join(testQueueDir(path), "601.json"), JSON.stringify(noTask));
    const running = await waiter(path, "running", went, {
      pid: 602,
      most: 1,
      alive,
    });
    const retry = waiter(path, "retry", went, {
      pid: 603,
      most: 1,
      alive,
      cwd: "/repo/.fleet/merge-check/T5+second",
      task: "T5",
      kind: "landing",
    });
    await wait(40);
    expect(waitingRuns(path, { alive })[0]).toMatchObject({ pid: 603, since });
    // No Task: the folder says whose it is.
    expect(
      takeKeptPlace(path, { cwd: "/another/folder", kind: "agent" }, { alive }),
    ).toBeUndefined();
    expect(
      takeKeptPlace(path, { cwd: "/Some/Folder", kind: "agent" }, { alive }),
    ).toBe(since);
    running();
    (await retry)();
  });

  test("kept notes older than a day are removed, used or not", () => {
    const path = lockFile();
    const at = Date.parse("2026-12-25T12:00:00.000Z");
    const since = new Date(at - 10 * 60_000).toISOString();
    expect(KEPT_NOTE_MAX_MS).toBe(24 * 3600_000);
    const killed = (task: string, now: number) => {
      mkdirSync(testQueueDir(path), { recursive: true });
      writeFileSync(
        join(testQueueDir(path), "700.json"),
        JSON.stringify(ticket({ pid: 700, cwd: "/a", task, since })),
      );
      waitingRuns(path, { alive: () => false, clear: true, now });
    };
    killed("T1", at);
    killed("T2", at + 23 * 3600_000);
    const kept = () => readdirSync(`${path}.kept`).length;
    expect(kept()).toBe(2);
    const nobody = { cwd: "/elsewhere", task: "T9", kind: "agent" };
    // Within a day of the first: both stay.
    takeKeptPlace(path, nobody, { now: at + KEPT_NOTE_MAX_MS });
    expect(kept()).toBe(2);
    // Past a day: the first is removed, though nobody came for it; the second stays.
    takeKeptPlace(path, nobody, { now: at + KEPT_NOTE_MAX_MS + 1 });
    expect(kept()).toBe(1);
    // One that cannot be read goes by its file's time.
    writeFileSync(join(`${path}.kept`, "broken.json"), "not json");
    const old = new Date(Date.now() - KEPT_NOTE_MAX_MS - 60_000);
    utimesSync(join(`${path}.kept`, "broken.json"), old, old);
    takeKeptPlace(path, nobody, { now: at + KEPT_NOTE_MAX_MS + 1 });
    expect(kept()).toBe(1);
  });

  // The same review: a landing's waiting line goes to its run log at the start and every 5
  // minutes, not at each change of place.
  test("a run that asks for it says its waiting line at the start and each time given only; and is told when it has its place", async () => {
    const path = lockFile();
    const went: string[] = [];
    const running = await waiter(path, "running", went, { pid: 800, most: 1 });
    let t = Date.now();
    let looks = 0;
    const lines: string[] = [];
    const places: [number, number][] = [];
    const began = t;
    const release = await takeTestLock({
      path,
      pid: 801,
      cwd: "/elsewhere/landing",
      kind: "landing",
      task: "T5",
      most: 1,
      alive: () => true,
      parents: () => new Map(),
      env: {},
      sayMs: 5 * 60_000,
      sayOnChange: false,
      log: (l) => lines.push(l),
      onPlace: (place, waited) => places.push([place, waited]),
      now: () => t,
      sleep: async () => {
        looks++;
        t += 60_000;
        // Its place changes on the way: a more urgent landing comes, and goes again.
        const other = join(testQueueDir(path), "802.json");
        if (looks === 2)
          writeFileSync(
            other,
            JSON.stringify(
              ticket({
                pid: 802,
                kind: "landing",
                priority: "urgent",
                since: new Date(t).toISOString(),
              }),
            ),
          );
        if (looks === 4) rmSync(other);
        if (looks === 16) running();
        await wait(0);
      },
    });
    // 16 minutes of waiting: a line at the start and at 5, 10 and 15 minutes.
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("waiting for a test run: place 1 of 1");
    expect(places).toEqual([[1, t - began]]);
    expect(t - began).toBe(16 * 60_000);
    release();
  }, 30_000);

  // The same review, point 3: a `bun test --parallel` worker takes the place in the name of the
  // run that started it, by that run's process number, and the record had no start time.
  test("a place taken in another process's name carries that process's start time", async () => {
    const path = lockFile();
    const release = await takeTestLock({
      path,
      pid: process.ppid,
      most: 1,
      pollMs: 5,
      env: {},
      cwd: "/elsewhere/worker",
    });
    const holder = testLockHolder(path);
    expect(holder?.pid).toBe(process.ppid);
    expect(typeof processBorn(process.ppid)).toBe("string");
    expect(holder?.born).toBe(processBorn(process.ppid) as string);
    // A later process with that number, started at another time, does not hold the place.
    expect(runningSuites(path).map((r) => r.pid)).toEqual([process.ppid]);
    expect(
      runningSuites(
        path,
        () => true,
        false,
        () => "another start",
      ),
    ).toEqual([]);
    release();
    // And with a stand-in reader, for a stand-in number.
    const second = await takeTestLock({
      path,
      pid: 77,
      most: 1,
      pollMs: 5,
      env: {},
      alive: () => true,
      parents: () => new Map(),
      bornOf: (pid) => (pid === 77 ? "W" : undefined),
      cwd: "/elsewhere/worker",
    });
    expect(testLockHolder(path)).toMatchObject({ pid: 77, born: "W" });
    second();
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
        parents: () => new Map(),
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
      parents: () => new Map(),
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
