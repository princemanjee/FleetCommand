// Task P30.SS1.SH1.T58: on 25 Dec 2026 two upgrades on the PC woke the First Mate with "ended from outside or crashed".
// A start line left in the watcher's terminal ran the moment the old watcher was stopped, and that new watcher found
// the lock before the stop had put the end on record. Throwaway fleet homes and stand-in processes only.
import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getVersion } from "../src/version.ts";
import { restartWatcherTerminal, runWatchCommand } from "../src/watch-cli.ts";
import {
  markStopping,
  readEnds,
  readOutage,
  stoppedByHand,
} from "../src/watch-outage.ts";
import {
  acquireWatcher,
  runningWatcher,
  stopWatcher,
  watcherPaths,
} from "../src/watcher.ts";

const base = mkdtempSync(join(tmpdir(), "fc-t58-"));
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(base, { recursive: true, force: true });
});
let n = 0;
const newHome = () => join(base, `h${++n}`);

/** A process that stands in for a watcher and holds the lock. */
function standIn(home: string, build = "old"): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
    stdio: "ignore",
  });
  children.push(child);
  hold(home, child.pid as number, build);
  return child;
}
function hold(home: string, pid: number, build = "old", agoMs = 0) {
  const paths = watcherPaths(home);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(
    paths.pid,
    JSON.stringify({
      pid,
      token: `t${pid}`,
      started: new Date().toISOString(),
      build,
    }),
  );
  const at = new Date(Date.now() - agoMs);
  utimesSync(paths.pid, at, at);
  return paths;
}
const gone = 2 ** 30;

describe("a watcher that fleetctl stops", () => {
  test("raises no alert when the next one takes the lock before the stop is done", async () => {
    const paths = hold(newHome(), gone);
    markStopping(paths.dir, { pid: gone, token: `t${gone}` });
    const got = await acquireWatcher(paths);
    if (!("token" in got)) throw new Error("not taken");
    expect(got.outage).toBeUndefined();
    expect(readOutage(paths.dir)).toBeUndefined();
    expect(readEnds(paths.dir)).toMatchObject([
      { pid: gone, by: "fleetctl watch stop" },
    ]);
  });

  test("is on record once, whoever comes first", async () => {
    const home = newHome();
    const paths = watcherPaths(home);
    const child = standIn(home);
    const next = new Promise<Awaited<ReturnType<typeof acquireWatcher>>>(
      (r) => void child.once("exit", () => r(acquireWatcher(paths))),
    );
    expect(await stopWatcher(home)).toBe(true);
    const got = await next;
    if (!("token" in got)) throw new Error("not taken");
    expect(got.outage).toBeUndefined();
    expect(readEnds(paths.dir)).toMatchObject([
      { pid: child.pid, by: "fleetctl watch stop" },
    ]);
    expect(runningWatcher(paths)?.pid).toBe(process.pid);
  }, 20_000);
});

describe("a watcher that is killed still raises one alert", () => {
  test("with no stop under way", async () => {
    const paths = hold(newHome(), gone);
    const got = await acquireWatcher(paths);
    expect("token" in got && got.outage?.how).toBe("died");
  });

  test("when it outlived a stop that was cut short", async () => {
    const paths = hold(newHome(), gone);
    const token = `t${gone}`;
    markStopping(paths.dir, { pid: gone, token }, Date.now() - 60_000);
    const got = await acquireWatcher(paths);
    expect("token" in got && got.outage?.how).toBe("died");
  });

  test("when the stop was of another watcher", async () => {
    const paths = hold(newHome(), gone);
    markStopping(paths.dir, { pid: 1, token: "other" });
    const got = await acquireWatcher(paths);
    expect("token" in got && got.outage?.how).toBe("died");
  });
});

describe("a start line left in the watcher's terminal", () => {
  /** A core whose terminal holds a shell, though a watcher runs in it: what Windows' core said on 25 Dec. */
  const core = () => {
    const sent: string[] = [];
    return {
      sent,
      call: async (method: string, p: Record<string, unknown>) => {
        if (method === "terminal.send") sent.push(String(p.text));
        return method === "terminal.list"
          ? {
              terminals: [
                {
                  address: "t6s",
                  state: "live",
                  foreground: { argv: ["pwsh.exe"] },
                },
              ],
            }
          : {};
      },
    };
  };

  test("is used by a restart, which types no other behind it", async () => {
    const home = newHome();
    const old = standIn(home);
    let left: ChildProcess | undefined;
    old.once("exit", () =>
      setTimeout(() => {
        left = standIn(home, getVersion());
      }, 400),
    );
    const c = core();
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 1000,
    });
    expect(r).toMatchObject({ ok: true, how: "in-place", previous: old.pid });
    expect(r.ok && r.pid).toBe(left?.pid as number);
    expect(c.sent).toEqual([]);
  }, 20_000);

  test("on another build is stopped too, and the new line is typed", async () => {
    const home = newHome();
    const old = standIn(home);
    let left: ChildProcess | undefined;
    old.once("exit", () =>
      setTimeout(() => {
        left = standIn(home, "older");
      }, 400),
    );
    const c = core();
    const call = c.call;
    c.call = async (m, p) => {
      const r = await call(m, p);
      if (m === "terminal.send") hold(home, process.pid, getVersion());
      return r;
    };
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 1000,
    });
    expect(r).toMatchObject({ ok: true, pid: process.pid, previous: old.pid });
    expect(c.sent).toHaveLength(1);
    expect(left).toBeDefined();
    expect(left?.exitCode ?? left?.signalCode).not.toBeNull();
  }, 20_000);

  test("does not undo a stop by hand", async () => {
    const home = newHome();
    const paths = watcherPaths(home);
    const old = standIn(home);
    let left: ChildProcess | undefined;
    old.once("exit", () =>
      setTimeout(() => {
        // What a watcher that starts does: the mark of the stop goes, the lock is its own.
        rmSync(join(paths.dir, "stopped.json"), { force: true });
        left = standIn(home, getVersion());
      }, 400),
    );
    const was = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;
    try {
      await runWatchCommand(["stop"], { out: () => {}, err: () => {} });
    } finally {
      process.env.FLEET_HOME = was;
    }
    await sleep(600);
    expect(left).toBeDefined();
    expect(runningWatcher(paths)).toBeUndefined();
    expect(stoppedByHand(paths.dir)).toBeDefined();
  }, 20_000);
});
