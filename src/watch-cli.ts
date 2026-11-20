// `fleetctl watch` (plan task 48): the command line over src/watcher.ts.
import { spawn } from "node:child_process";
import { selfCommand } from "./dev-gate.ts";
import { handleRecord } from "./alerts.ts";
import { getFleetHome } from "./fleet-home.ts";
import {
  runningWatcher,
  runWatcher,
  stopWatcher,
  watcherPaths,
} from "./watcher.ts";
import { setTimeout as sleep } from "node:timers/promises";

export const WATCH_USAGE = `Usage: fleetctl watch [--background]
       fleetctl watch stop | status
  Follows herdr-core events and every registered spacedock's ledger, resuming from the
  saved position. One watcher runs at a time: a second start reports the first and exits 0.
  --background  start it detached and return`;

/**
 * Make sure a watcher runs: start one detached unless one already does. `env` is the
 * environment the new process gets (default: this process's own).
 */
export async function startWatcherBackground(
  fleetHome: string,
  env?: Record<string, string | undefined>,
): Promise<
  { ok: true; pid: number; started: boolean } | { ok: false; problem: string }
> {
  const paths = watcherPaths(fleetHome);
  const [program, ...rest] = selfCommand();
  const child = spawn(program as string, [...rest, "watch"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    ...(env === undefined ? {} : { env: env as NodeJS.ProcessEnv }),
  });
  child.unref();
  // The child either takes the lock or finds it held and exits; report which.
  const deadline = Date.now() + 10_000;
  for (;;) {
    const h = runningWatcher(paths);
    if (h !== undefined)
      return { ok: true, pid: h.pid, started: h.pid === child.pid };
    if (Date.now() > deadline)
      return { ok: false, problem: "the watcher did not start" };
    await sleep(50);
  }
}

export async function runWatchCommand(
  args: string[],
  o: {
    out: (l: string) => void;
    err: (l: string) => void;
    signal?: AbortSignal;
  },
): Promise<number> {
  const fleetHome = getFleetHome();
  const paths = watcherPaths(fleetHome);
  const sub = args[0];
  if (sub === "status" && args.length === 1) {
    const h = runningWatcher(paths);
    o.out(h ? `running pid ${h.pid} since ${h.started}` : "not running");
    return h ? 0 : 1;
  }
  if (sub === "stop" && args.length === 1) {
    o.out((await stopWatcher(fleetHome)) ? "stopped" : "not running");
    return 0;
  }
  const background = args.length === 1 && sub === "--background";
  if (args.length > 0 && !background) {
    o.err(WATCH_USAGE);
    return 2;
  }
  if (background) {
    const r = await startWatcherBackground(fleetHome);
    if (!r.ok) {
      o.err(r.problem);
      return 1;
    }
    o.out(
      r.started
        ? `watcher started, pid ${r.pid}`
        : `watcher already running, pid ${r.pid}`,
    );
    return 0;
  }
  const r = await runWatcher({
    fleetHome,
    signal: o.signal,
    ...(process.env.FLEETCTL_NO_ALERTS === undefined
      ? { alerts: (n, r) => void handleRecord(n, r, { fleetHome }) }
      : {}),
    log: (l) => o.err(`watch: ${l}`),
  });
  if (!r.ok) {
    o.out(`watcher already running, pid ${r.heldBy}`);
    return 0;
  }
  return 0;
}
