// `fleetctl watch` (plan task 48): the command line over src/watcher.ts.
import { spawn } from "node:child_process";
import { selfCommand } from "./dev-gate.ts";
import { handleRecord } from "./alerts.ts";
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import {
  markManualStop,
  readSupervisorState,
  resetRestarts,
} from "./supervisor.ts";
import {
  runningWatcher,
  runWatcher,
  stopWatcher,
  watcherPaths,
} from "./watcher.ts";
import { setTimeout as sleep } from "node:timers/promises";

export const WATCH_USAGE = `Usage: fleetctl watch [--terminal | --background]
       fleetctl watch stop | status
       fleetctl watch supervisor [--json]
       fleetctl watch manual-stop <spacedock/agent>
       fleetctl watch reset-restarts <spacedock/agent>
  Follows herdr-core events and every registered spacedock's ledger, resuming from the
  saved position. One watcher runs at a time: a second start reports the first and exits 0.
  --terminal    make sure one watcher runs, in its own Herdr terminal that stays open (the way to
                start it: one long-lived process, checks about once a minute, no console windows)
  --background  start it detached and return (scripts and tests; a detached watcher has no
                terminal, so prefer --terminal)`;

export const WATCHER_TERMINAL_NAME = "fleet-watcher";
export const WATCHER_ROLE_LABELS = { "fleet.role": "watcher" } as const;

/**
 * Make sure a watcher runs, in its own Herdr terminal: not detached, not orphaned, kept open.
 * Nothing starts when a watcher already holds the lock, or a watcher terminal is already there.
 */
export async function startWatcherTerminal(
  client: Pick<HcClient, "call">,
  fleetHome: string,
  o: { argv?: string[]; waitMs?: number } = {},
): Promise<
  { ok: true; pid: number; started: boolean } | { ok: false; problem: string }
> {
  const paths = watcherPaths(fleetHome);
  const held = runningWatcher(paths);
  if (held !== undefined) return { ok: true, pid: held.pid, started: false };
  const live = (
    await client.call("terminal.list", { labels: { ...WATCHER_ROLE_LABELS } })
  ).terminals;
  let started = false;
  if (live.length === 0) {
    await client.call("terminal.run", {
      argv: o.argv ?? [...selfCommand(), "watch"],
      name: WATCHER_TERMINAL_NAME,
      labels: { ...WATCHER_ROLE_LABELS },
      keep: true,
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
      ...(process.env.FLEET_HOME === undefined
        ? {}
        : { env: { FLEET_HOME: process.env.FLEET_HOME } }),
    });
    started = true;
  }
  // Checked about twice a second: each check of a Windows pid starts a process of its own.
  const deadline = Date.now() + (o.waitMs ?? 10_000);
  for (;;) {
    const h = runningWatcher(paths);
    if (h !== undefined) return { ok: true, pid: h.pid, started };
    if (Date.now() > deadline)
      return {
        ok: false,
        problem: started
          ? "the watcher terminal opened but no watcher took the lock"
          : "a watcher terminal is open but no watcher holds the lock yet",
      };
    await sleep(500);
  }
}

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
    await sleep(250);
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
  if (sub === "supervisor") {
    const json = args.length === 2 && args[1] === "--json";
    if (args.length > 2 || (args.length === 2 && !json)) {
      o.err(WATCH_USAGE);
      return 2;
    }
    const state = readSupervisorState(fleetHome);
    if (json) {
      o.out(JSON.stringify(state, null, 2));
      return 0;
    }
    if (state.updated === "") {
      o.out("no supervisor state recorded yet");
      return 0;
    }
    o.out(`updated: ${state.updated}`);
    for (const [dock, agents] of Object.entries(state.status)) {
      for (const [agent, info] of Object.entries(agents)) {
        const extra = [
          `open=${info.open}`,
          info.restarts > 0 ? `restarts=${info.restarts}` : "",
          info.gaveUp ? "gave-up" : "",
          info.manualStop ? "manual-stop" : "",
          info.lastAction ? `last=${info.lastAction.kind}` : "",
        ]
          .filter(Boolean)
          .join(" ");
        o.out(`${dock}/${agent}: ${info.status} (${extra})`);
      }
    }
    for (const a of state.actions.slice(-10))
      o.out(`  ${a.ts} [${a.kind}] ${a.spacedock}/${a.agent}: ${a.detail}`);
    return 0;
  }
  if (sub === "manual-stop") {
    const key = args[1];
    if (args.length !== 2 || key === undefined || key.trim() === "") {
      o.err(WATCH_USAGE);
      return 2;
    }
    await markManualStop(key, fleetHome);
    o.out(`manual stop recorded for ${key}`);
    return 0;
  }
  if (sub === "reset-restarts") {
    const key = args[1];
    if (args.length !== 2 || key === undefined || key.trim() === "") {
      o.err(WATCH_USAGE);
      return 2;
    }
    await resetRestarts(key, fleetHome);
    o.out(`restarts reset for ${key}`);
    return 0;
  }
  const terminal = args.length === 1 && sub === "--terminal";
  const background = args.length === 1 && sub === "--background";
  if (args.length > 0 && !background && !terminal) {
    o.err(WATCH_USAGE);
    return 2;
  }
  if (terminal) {
    let session: Awaited<ReturnType<typeof connectHc>> | undefined;
    try {
      session = await connectHc();
      const client = createHcClient(session);
      await client.hello();
      const r = await startWatcherTerminal(client, fleetHome);
      if (!r.ok) {
        o.err(r.problem);
        return 1;
      }
      o.out(
        r.started
          ? `watcher started in its own terminal, pid ${r.pid}`
          : `watcher already running, pid ${r.pid}`,
      );
      return 0;
    } catch (e) {
      o.err(`watch --terminal: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    } finally {
      session?.close();
    }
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
