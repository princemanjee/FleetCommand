// Task P30.SS1.SH1.T38: a watcher that has been down says so when it is back, with how long; one stopped by hand
// stays stopped. Throwaway fleet homes; no real watcher, core or timer is touched.
import { afterAll, describe, expect, test } from "bun:test";
import {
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
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { ensureWatcher, runWatchCommand } from "../src/watch-cli.ts";
import {
  duration,
  outageLine,
  readOutage,
  stoppedByHand,
  tellOutage,
} from "../src/watch-outage.ts";
import { acquireWatcher, runWatcher, watcherPaths } from "../src/watcher.ts";

const base = mkdtempSync(join(tmpdir(), "fc-t38-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const newHome = () => join(base, `h${++n}`);
const MIN = 60_000;

/** A lock left by a watcher that was ended from outside `agoMs` ago. */
function deadLock(home: string, agoMs: number) {
  const paths = watcherPaths(home);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(
    paths.pid,
    JSON.stringify({ pid: 2 ** 30, token: "dead", started: "x" }),
  );
  const at = new Date(Date.now() - agoMs);
  utimesSync(paths.pid, at, at);
  return paths;
}
/** Run the watcher for one pass with nothing but the lock and the wake queue in play. */
async function onePass(home: string) {
  const stop = new AbortController();
  return runWatcher({
    fleetHome: home,
    signal: stop.signal,
    pollMs: 5,
    connect: {
      openSocket: async () => {
        throw new Error("no core");
      },
      env: { HC_SOCKET: join(base, "none.sock"), PATH: "" },
    },
    liveFeed: null,
    deltaSync: null,
    onPass: () => stop.abort(),
  });
}

describe("how long the watcher was down", () => {
  test("a duration in plain words", () => {
    expect(duration(40_000)).toBe("40 s");
    expect(duration(3 * MIN)).toBe("3 min");
    expect(duration(165 * MIN)).toBe("2 h 45 min");
    expect(duration(120 * MIN)).toBe("2 h");
    expect(duration(50 * 60 * MIN)).toBe("2 days 2 h");
  });

  test("the lock's last heartbeat is the start of the time down", async () => {
    const home = newHome();
    const paths = deadLock(home, 165 * MIN);
    const got = await acquireWatcher(paths);
    if (!("token" in got)) throw new Error("not taken");
    expect(got.outage?.how).toBe("died");
    expect(duration(got.outage?.ms ?? 0)).toBe("2 h 45 min");
    expect(readOutage(paths.dir)?.how).toBe("died");
  });

  test("the running watcher writes its time where FleetView can read it", async () => {
    const home = newHome();
    await onePass(home);
    const at = JSON.parse(
      readFileSync(join(watcherPaths(home).dir, "beat.json"), "utf8"),
    ).at;
    expect(Math.abs(Date.now() - Date.parse(at))).toBeLessThan(30_000);
  });

  test("a first start on a new home is no time down", async () => {
    const got = await acquireWatcher(watcherPaths(newHome()));
    if (!("token" in got)) throw new Error("not taken");
    expect(got.outage).toBeUndefined();
  });

  test("the First Mate is told once when the watcher is back, with how long", async () => {
    const home = newHome();
    deadLock(home, 165 * MIN);
    await onePass(home);
    const wakes = listPending(wakeQueuePaths(home)).filter(
      (w) => w.reason === "watcher-back",
    );
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.line).toContain("2 h 45 min");
    // It ended cleanly and starts again at once: a restart, nothing to tell.
    await onePass(home);
    expect(
      listPending(wakeQueuePaths(home)).filter(
        (w) => w.reason === "watcher-back",
      ),
    ).toHaveLength(1);
  });

  test("a killed watcher is told however short; one dying over and over is told once in ten minutes", () => {
    const now = Date.now();
    const died = (ms: number) => ({
      from: new Date(now - ms).toISOString(),
      to: new Date(now).toISOString(),
      ms,
      how: "died" as const,
    });
    expect(tellOutage(died(20_000), undefined)).toBe(true);
    expect(tellOutage(died(20_000), now - 5 * MIN)).toBe(false);
    expect(tellOutage(died(20_000), now - 11 * MIN)).toBe(true);
    expect(tellOutage(died(5 * MIN), now - 5 * MIN)).toBe(true);
    expect(tellOutage({ ...died(5_000), how: "ended" }, undefined)).toBe(false);
    expect(tellOutage({ ...died(5 * MIN), how: "ended" }, undefined)).toBe(
      true,
    );
  });

  test("the line says a stop by hand, and a machine that was started again meanwhile", () => {
    const o = {
      from: "2026-12-24T22:46:38.000Z",
      to: "2026-12-25T01:31:15.000Z",
      ms: 9_877_000,
      how: "stopped" as const,
    };
    expect(outageLine(o, "pc")).toContain("stopped by hand");
    expect(outageLine({ ...o, how: "died", rebooted: true }, "pc")).toContain(
      "the machine was started again",
    );
  });
});

describe("fleetctl watch stop stays stopped", () => {
  const home = newHome();
  const paths = watcherPaths(home);
  const said: string[] = [];
  const io = {
    out: (l: string) => void said.push(l),
    err: (l: string) => void said.push(l),
  };
  const watch = async (...args: string[]) => {
    const was = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;
    said.length = 0;
    try {
      return await runWatchCommand(args, io);
    } finally {
      process.env.FLEET_HOME = was;
    }
  };

  test("the timer's own command leaves it stopped, asks no core and is no failure", async () => {
    await watch("stop");
    expect(stoppedByHand(paths.dir)).toBeDefined();
    let asked = 0;
    const r = await ensureWatcher(home, {
      connect: async () => {
        asked++;
        throw new Error("no core");
      },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stopped).toBeDefined();
    expect(asked).toBe(0);
    expect(await watch("--ensure")).toBe(0);
    expect(said.join()).toContain("stopped by hand");
    expect(await watch("status")).toBe(1);
    expect(said.join()).toContain("stopped by hand");
  });

  test("a stop given while --ensure waits for the core ends the wait", async () => {
    const h = newHome();
    let asked = 0;
    const r = await ensureWatcher(h, {
      waitMs: 60_000,
      everyMs: 5,
      connect: async () => {
        if (++asked === 2) {
          mkdirSync(watcherPaths(h).dir, { recursive: true });
          writeFileSync(
            join(watcherPaths(h).dir, "stopped.json"),
            JSON.stringify({ at: new Date().toISOString() }),
          );
        }
        throw new Error("no core");
      },
    });
    expect(asked).toBe(2);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stopped).toBeDefined();
  });

  test("a start by hand takes the stop away", async () => {
    await onePass(home);
    expect(stoppedByHand(paths.dir)).toBeUndefined();
    expect(existsSync(join(paths.dir, "stopped.json"))).toBe(false);
  });
});

describe("started once", () => {
  test("two --ensure at the same moment start one watcher", async () => {
    const home = newHome();
    let runs = 0;
    const client = {
      call: (async (method: string) => {
        if (method === "terminal.list") return { terminals: [] };
        if (method === "terminal.run") {
          runs++;
          // The watcher takes a moment to come up, as the real one does.
          setTimeout(() => void acquireWatcher(watcherPaths(home)), 300);
        }
        return {};
      }) as never,
    };
    const o = { client, waitMs: 0, argv: ["fleetctl", "watch"] };
    const both = await Promise.all([
      ensureWatcher(home, o),
      ensureWatcher(home, o),
    ]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(runs).toBe(1);
  });
});
