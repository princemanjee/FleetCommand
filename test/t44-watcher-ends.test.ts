// Task P30.SS1.SH1.T44: on 25 Dec 2026 a second watcher took the Mac's over while the first was only busy (36 s in one
// pass), and nothing on record said why. A live watcher now keeps its lock through a long pass, and every end is written
// down: by the watcher itself, or by the next one when the last ended without a word. Throwaway fleet homes only.
import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runWatchCommand } from "../src/watch-cli.ts";
import {
  ENDS_FILE,
  readEnds,
  readOutage,
  recordEnd,
} from "../src/watch-outage.ts";
import {
  acquireWatcher,
  BUSY_MS,
  runningWatcher,
  runWatcher,
  watcherPaths,
} from "../src/watcher.ts";

const base = mkdtempSync(join(tmpdir(), "fc-t44-ends-"));
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(base, { recursive: true, force: true });
});
let n = 0;
const newHome = () => join(base, `h${++n}`);

/** A lock held by `pid`, last touched `agoMs` ago. */
function lock(home: string, pid: number, agoMs: number) {
  const paths = watcherPaths(home);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(
    paths.pid,
    JSON.stringify({ pid, token: `t${pid}`, started: "2026-12-25T06:41:00Z" }),
  );
  const at = new Date(Date.now() - agoMs);
  utimesSync(paths.pid, at, at);
  return { paths, at: at.toISOString() };
}
const quiet = {
  connect: null,
  liveFeed: null,
  deltaSync: null,
  verifyMs: null,
  landMs: null,
  clonesMs: null,
  providerMs: null,
  memoryMs: null,
  brandMs: null,
  fleetMainMs: null,
  berthPushMs: null,
  homePullMs: null,
} as const;

describe("who holds the lock", () => {
  test("a live watcher in a long pass keeps it; one silent past the limit does not", () => {
    const home = newHome();
    const { paths } = lock(home, process.pid, 40_000);
    expect(runningWatcher(paths)?.pid).toBe(process.pid);
    lock(home, process.pid, BUSY_MS + 1_000);
    expect(runningWatcher(paths)).toBeUndefined();
  });

  test("a dead one never does, however fresh its last sign", () => {
    const { paths } = lock(newHome(), 2 ** 30, 0);
    expect(runningWatcher(paths)).toBeUndefined();
  });

  test("the heartbeat goes on while a pass waits for something slow", async () => {
    const home = newHome();
    const paths = watcherPaths(home);
    const stop = new AbortController();
    let beats = 0;
    let last = "";
    const looks = setInterval(() => {
      const file = join(paths.dir, "beat.json");
      const at = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (at !== last) beats += 1;
      last = at;
    }, 50);
    // One pass that waits: a core that does not answer for a while.
    const run = runWatcher({
      ...quiet,
      fleetHome: home,
      signal: stop.signal,
      beatMs: 100,
      showBeatMs: 100,
      connect: {
        openSocket: () =>
          new Promise((_, no) => setTimeout(() => no(new Error("late")), 3000)),
        env: { HC_SOCKET: join(base, "none.sock"), PATH: "" },
      },
    });
    await sleep(2_000);
    stop.abort();
    clearInterval(looks);
    await run;
    expect(beats).toBeGreaterThan(5);
  }, 30_000);
});

describe("every end is on record", () => {
  test("a watcher that is asked to stop writes why itself", async () => {
    const home = newHome();
    const stop = new AbortController();
    await runWatcher({
      ...quiet,
      fleetHome: home,
      signal: stop.signal,
      onPass: () => stop.abort("signal SIGTERM"),
    });
    const ends = readEnds(watcherPaths(home).dir);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({
      pid: process.pid,
      by: "itself",
      why: "signal SIGTERM",
    });
    // The next one finds a clean end and adds nothing.
    const got = await acquireWatcher(watcherPaths(home));
    expect("token" in got).toBe(true);
    expect(readEnds(watcherPaths(home).dir)).toHaveLength(1);
  });

  test("one whose lock was taken by another says so", async () => {
    const home = newHome();
    let passes = 0;
    await runWatcher({
      ...quiet,
      fleetHome: home,
      pollMs: 5,
      beatMs: 0,
      onPass: () => {
        if (++passes === 2) lock(home, 2 ** 30, 0);
      },
    });
    expect(readEnds(watcherPaths(home).dir)[0]).toMatchObject({
      pid: process.pid,
      by: "itself",
      why: "another watcher took the lock over",
    });
  });

  test("one that was silent though its process was there is told apart from a dead one", async () => {
    const home = newHome();
    const { paths, at } = lock(home, process.pid, BUSY_MS + 60_000);
    const got = await acquireWatcher(paths);
    if (!("token" in got)) throw new Error("not taken");
    expect(got.outage?.how).toBe("silent");
    const [end] = readEnds(paths.dir);
    expect(end).toMatchObject({ pid: process.pid, by: "the next watcher", at });
    expect(end?.why).toContain("its process was still there");
  });

  test("ended by force: the next one records that it ended without a word, and when", async () => {
    const home = newHome();
    const paths = watcherPaths(home);
    mkdirSync(home, { recursive: true });
    const child = spawn(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), "watch"],
      {
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          FLEET_HOME: home,
          HC_SOCKET: join(base, "none.sock"),
          FLEETCTL_NO_ICON: "1",
          FLEETCTL_NO_AUTOLAND: "1",
        },
        stdio: "ignore",
      },
    );
    children.push(child);
    const until = Date.now() + 20_000;
    while (runningWatcher(paths)?.pid !== child.pid) {
      if (Date.now() > until) throw new Error("the watcher did not start");
      await sleep(50);
    }
    while (!existsSync(join(paths.dir, "beat.json"))) await sleep(50);
    const ended = new Promise((r) => child.once("exit", r));
    child.kill("SIGKILL");
    await ended;
    const killed = Date.now();
    expect(readEnds(paths.dir)).toEqual([]);

    const got = await acquireWatcher(paths);
    if (!("token" in got)) throw new Error("not taken");
    const [end, ...more] = readEnds(paths.dir);
    expect(more).toEqual([]);
    expect(end).toMatchObject({ pid: child.pid, by: "the next watcher" });
    expect(end?.why).toContain("without a word");
    expect(end?.memoryMb).toBeGreaterThan(1);
    expect(Math.abs(killed - Date.parse(end?.at ?? ""))).toBeLessThan(10_000);
    expect(readOutage(paths.dir)?.how).toBe("died");

    const said: string[] = [];
    const was = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;
    try {
      await runWatchCommand(["status"], {
        out: (l) => said.push(l),
        err: (l) => said.push(l),
      });
    } finally {
      process.env.FLEET_HOME = was;
    }
    expect(said.join("\n")).toContain(
      `the last end: pid ${child.pid} at ${end?.at}: ${end?.why}`,
    );
  }, 30_000);

  test("the record stays small and a damaged line is passed over", () => {
    const dir = watcherPaths(newHome()).dir;
    const at = "2026-12-25T06:54:32.000Z";
    for (let i = 0; i < 700; i++)
      recordEnd(dir, { at, pid: i, by: "itself", why: "x".repeat(200) });
    appendFileSync(join(dir, ENDS_FILE), "half a li\n");
    recordEnd(dir, { at, pid: 700, by: "itself", why: "last" });
    const ends = readEnds(dir);
    expect(ends.at(-1)?.pid).toBe(700);
    expect(ends.length).toBeGreaterThanOrEqual(100);
    expect(readFileSync(join(dir, ENDS_FILE)).length).toBeLessThan(70_000);
  });
});
