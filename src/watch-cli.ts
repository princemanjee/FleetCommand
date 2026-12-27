// `fleetctl watch` (plan task 48): the command line over src/watcher.ts.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { handleRecord } from "./alerts.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { withLedgerLock } from "./ledger.ts";
import { selfCommand } from "./self-command.ts";
import {
  type CoreView,
  coreView,
  passText,
  standingPass,
} from "./standing-orchestrators.ts";
import {
  markManualStop,
  readSupervisorState,
  resetRestarts,
} from "./supervisor.ts";
import { repeatPass, repeatText } from "./template-repeats.ts";
import { getVersion } from "./version.ts";
import {
  type AutostartDeps,
  autostartStatus,
  disableAutostart,
  enableAutostart,
  realAutostartDeps,
} from "./watch-autostart.ts";
import { markStoppedByHand, readEnds, stoppedByHand } from "./watch-outage.ts";
import {
  endOnError,
  type PidBody,
  runningWatcher,
  runWatcher,
  stopWatcher,
  watcherPaths,
} from "./watcher.ts";

/**
 * How long `watch --ensure` waits for herdr-core after a login (task P4.SS1.SH1.T18). The core starts when Herdr is
 * opened, which can be long after the login item ran (the ROG gave up after 3 minutes and no watcher ran until
 * started by hand), so it waits half a day; a watcher that starts meanwhile ends the wait.
 */
export const ENSURE_WAIT_MS = 12 * 3_600_000;

/**
 * One start or stop of this home's watcher at a time (task P30.SS1.SH1.T38): the timer, an upgrade, `hq` and a person
 * can all ask at the same moment, and a stop given while a start is under way must win. A start takes up to half a
 * minute (a kept terminal is looked at first, then typed into), so the lock is only given up for lost after two.
 */
function oneAtATime<T>(fleetHome: string, fn: () => Promise<T>): Promise<T> {
  return withLedgerLock(
    join(watcherPaths(fleetHome).dir, "start"),
    { lockTimeoutMs: 90_000, staleMs: 120_000 },
    fn,
  );
}

const handStop = (
  fleetHome: string,
): { ok: false; problem: string; stopped: string } | undefined => {
  const at = stoppedByHand(watcherPaths(fleetHome).dir);
  if (at === undefined) return undefined;
  const stopped = new Date(at).toISOString();
  return {
    ok: false,
    stopped,
    problem: `stopped by hand at ${stopped}; it stays stopped until \`fleetctl watch --terminal\` or \`fleetctl hq\` starts it`,
  };
};

/**
 * `watch --ensure` (task P8.SS1.SH1.T81): make sure one watcher runs in its own terminal, waiting for herdr-core
 * to answer first. A watcher already holding the lock is enough, and no core is asked. One stopped by hand is left
 * stopped (`stopped` says since when; task P30.SS1.SH1.T38).
 */
export async function ensureWatcher(
  fleetHome: string,
  o: {
    connect?: () => Promise<Awaited<ReturnType<typeof connectHc>>>;
    /** A client already connected (tests); no session is opened. */
    client?: Pick<HcClient, "call">;
    waitMs?: number;
    everyMs?: number;
    argv?: string[];
    /** How long a started watcher has to take the lock (default 10 s, 15 s in its kept terminal). */
    startWaitMs?: number;
  } = {},
): Promise<
  | { ok: true; pid: number; started: boolean }
  | { ok: false; problem: string; stopped?: string }
> {
  const deadline = Date.now() + (o.waitMs ?? ENSURE_WAIT_MS);
  let last = "";
  for (;;) {
    // A watcher started by hand while we wait is all that was wanted.
    const held = runningWatcher(watcherPaths(fleetHome));
    if (held !== undefined) return { ok: true, pid: held.pid, started: false };
    const stopped = handStop(fleetHome);
    if (stopped !== undefined) return stopped;
    let session: Awaited<ReturnType<typeof connectHc>> | undefined;
    try {
      let client: Pick<HcClient, "call">;
      if (o.client !== undefined) client = o.client;
      else {
        session = await (o.connect ?? connectHc)();
        const c = createHcClient(session);
        await c.hello();
        client = c;
      }
      const how = { argv: o.argv, waitMs: o.startWaitMs };
      return await oneAtATime(fleetHome, async () => {
        const stopped = handStop(fleetHome);
        if (stopped !== undefined) return stopped;
        return startNow(client, fleetHome, how);
      });
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    } finally {
      session?.close();
    }
    if (Date.now() >= deadline)
      return { ok: false, problem: `herdr-core did not answer: ${last}` };
    await sleep(o.everyMs ?? 5000);
  }
}

export const WATCH_USAGE = `Usage: fleetctl watch [--terminal | --background | --ensure]
       fleetctl watch stop | status | restart
       fleetctl watch autostart [on | off | status]
       fleetctl watch pass --once [--json]
       fleetctl watch supervisor [--json]
       fleetctl watch manual-stop <spacedock/agent>
       fleetctl watch reset-restarts <spacedock/agent>
  Follows herdr-core events and every registered spacedock's ledger, resuming from the
  saved position. One watcher runs at a time: a second start reports the first and exits 0.
  restart       stop the running watcher and start it again in the same terminal (fleet-watcher),
                so new code runs; the terminal is reused, never a second one, and Herdr stays open
  --terminal    make sure one watcher runs, in its own Herdr terminal that stays open (the way to
                start it: one long-lived process, checks about once a minute, no console windows)
  --background  start it detached and return (scripts and tests; a detached watcher has no
                terminal, so prefer --terminal)
  --ensure      as --terminal, but first wait for herdr-core to answer, up to 12 hours, and leave a
                watcher stopped with \`watch stop\` stopped (what the timer runs)
  stop          end the watcher and keep it stopped until it is started by hand (--terminal, hq)
  pass --once   compare the orchestrators the plans need (an Admiral, Commodore or Captain for each
                Planet, Space Station or Ship with a Task in flight) with those that run, queue a
                wake for the level above each new difference, print the wakes and end. It starts and
                stops no agent, and asks for a start only where the charter's [director] has start = true.
                It also proposes a template for each kind of work three accepted builder Tasks repeat
  autostart     the timer that runs \`watch --ensure\` every 30 s while you are signed in, so a
                watcher that ended is started again; install and upgrade turn it on`;

/** The name the watcher terminal had before each machine got its own; still found and reused. */
export const LEGACY_WATCHER_TERMINAL_NAME = "fleet-watcher";
/** Kept for callers that name the family; the terminal itself is `watcherTerminalName()`. */
export const WATCHER_TERMINAL_NAME = LEGACY_WATCHER_TERMINAL_NAME;

/**
 * The watcher terminal's name on this machine (task P4.SS1.SH1.T18): terminal names are shared across the mesh, so
 * one `fleet-watcher` on every machine clashed (`name_taken`, or another machine's terminal taken for ours).
 * `fleet-watcher-<machine>`, the machine name made lower-case letters, digits and dashes.
 */
export function watcherTerminalName(machine: string = hostname()): string {
  const slug = machine
    .split(".")[0]!
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const room = TERMINAL_NAME_MAX - LEGACY_WATCHER_TERMINAL_NAME.length - 1;
  if (slug.length <= room)
    return `${LEGACY_WATCHER_TERMINAL_NAME}-${slug || "local"}`;
  // Too long for Herdr's 32-character limit: keep a readable head and add a short hash of the whole host name,
  // so two long names sharing a head still differ.
  const hash = createHash("sha1").update(slug).digest("hex").slice(0, 5);
  const head = slug.slice(0, room - hash.length - 1).replace(/-+$/, "");
  return `${LEGACY_WATCHER_TERMINAL_NAME}-${head}-${hash}`;
}
/** Herdr refuses a terminal name longer than this. */
const TERMINAL_NAME_MAX = 32;
export const WATCHER_ROLE_LABELS = { "fleet.role": "watcher" } as const;

/**
 * `terminal.list` also returns the terminals of every connected machine, addressed
 * `machine/t7`. A watcher belongs to the machine that runs this command: another machine's
 * fleet-watcher terminal must never count as ours, nor be typed into.
 */
function onThisMachine<T extends { address: string; name?: string | null }>(
  terminals: T[],
): T[] {
  const mine = watcherTerminalName();
  return terminals.filter(
    (t) =>
      !t.address.includes("/") &&
      // Another machine's terminal can come back without its machine prefix; the name tells it apart.
      (t.name == null ||
        t.name === mine ||
        t.name === LEGACY_WATCHER_TERMINAL_NAME),
  );
}

/**
 * Make sure a watcher runs, in its own Herdr terminal: not detached, not orphaned, kept open.
 * Nothing starts when a watcher already holds the lock. A watcher terminal already there is never doubled: when its
 * watcher ended it holds only a shell (seen on the PC and the Mac on 8 Dec, and after every `watch stop`), and the
 * start line is typed into it, as `watch restart` does.
 */
export function startWatcherTerminal(
  client: Pick<HcClient, "call">,
  fleetHome: string,
  o: { argv?: string[]; waitMs?: number } = {},
): ReturnType<typeof startNow> {
  return oneAtATime(fleetHome, () => startNow(client, fleetHome, o));
}

async function startNow(
  client: Pick<HcClient, "call">,
  fleetHome: string,
  o: { argv?: string[]; waitMs?: number },
): Promise<
  { ok: true; pid: number; started: boolean } | { ok: false; problem: string }
> {
  const paths = watcherPaths(fleetHome);
  const held = runningWatcher(paths);
  if (held !== undefined) return { ok: true, pid: held.pid, started: false };
  const live = onThisMachine(
    (await client.call("terminal.list", { labels: { ...WATCHER_ROLE_LABELS } }))
      .terminals as { address: string; name?: string | null; state?: string }[],
  );
  let started = false;
  if (live.length === 0) {
    await client.call("terminal.run", {
      argv: o.argv ?? [...selfCommand(), "watch"],
      name: watcherTerminalName(),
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
  // Checked about twice a second: each check of a Windows pid starts a process of its own. In a terminal that was there
  // already only a start typed by hand can be under way (oneAtATime holds off the others): a short look is enough.
  const deadline = Date.now() + (o.waitMs ?? (started ? 10_000 : 2_000));
  for (;;) {
    const h = runningWatcher(paths);
    if (h !== undefined) return { ok: true, pid: h.pid, started };
    if (Date.now() > deadline) {
      if (started)
        return {
          ok: false,
          problem: "the watcher terminal opened but no watcher took the lock",
        };
      if (!live.some((t) => t.state === "live"))
        return {
          ok: false,
          problem:
            "a watcher terminal is open but no watcher holds the lock yet",
        };
      const again = await restartNow(client, fleetHome, o);
      return again.ok ? { ok: true, pid: again.pid, started: true } : again;
    }
    await sleep(500);
  }
}

/** The line that starts the watcher in a shell that already sits in the watcher's terminal. */
export function shellWatchLine(
  argv: string[],
  platform: string = process.platform,
): string {
  if (platform === "win32") {
    // PowerShell, the shell herdr-core gives on Windows: call operator and single-quoted words.
    const q = (w: string) => `'${w.replace(/'/g, "''")}'`;
    return `& ${argv.map(q).join(" ")}`;
  }
  const q = (w: string) => `'${w.replace(/'/g, "'\\''")}'`;
  return argv.map(q).join(" ");
}

export type RestartResult =
  | {
      ok: true;
      pid: number;
      /** The pid of the watcher that was stopped; undefined when none ran. */
      previous?: number;
      /** `in-place` typed into the kept terminal, `new-run` the terminal was started again, `none` when no terminal was needed. */
      how: "in-place" | "new-run";
    }
  | { ok: false; problem: string };

/**
 * Stop the running watcher and start it again in the same terminal, so new code runs. A kept
 * terminal whose watcher was lost holds a shell: the start line is typed into it, the same
 * terminal and window. A terminal that finished with the watcher is removed and started again
 * under the same name. Never closes Herdr, never takes focus (no focus call is made).
 */
export function restartWatcherTerminal(
  client: Pick<HcClient, "call">,
  fleetHome: string,
  o: { argv?: string[]; waitMs?: number; stopMs?: number } = {},
): Promise<RestartResult> {
  return oneAtATime(fleetHome, () => restartNow(client, fleetHome, o));
}

/** How long after a stop a start line left in the watcher's terminal has to show itself. */
const LEFT_LINE_MS = 2_500;

/**
 * Stop the watcher, and with it what its terminal still holds (task P30.SS1.SH1.T58). A start line typed into a
 * terminal whose watcher runs waits there, and the shell runs it the moment that watcher ends. On the PC, where
 * herdr-core names the shell as the foreground program even while the watcher runs, each restart then typed one more
 * behind the new watcher. So a watcher that starts by itself after the stop is kept and returned when it runs `build`,
 * and is stopped too when it does not.
 */
async function stopWithLeftLines(
  fleetHome: string,
  stopMs?: number,
  build?: string,
): Promise<PidBody | undefined> {
  const paths = watcherPaths(fleetHome);
  // Each round uses one line up; more than a few are never left.
  for (let i = 0; i < 5; i++) {
    if (!(await stopWatcher(fleetHome, stopMs))) return undefined;
    const until = Date.now() + LEFT_LINE_MS;
    let next = runningWatcher(paths);
    while (next === undefined && Date.now() < until) {
      await sleep(100);
      next = runningWatcher(paths);
    }
    if (next === undefined) return undefined;
    if (build !== undefined && next.build === build) return next;
  }
  await stopWatcher(fleetHome, stopMs);
  return undefined;
}

async function restartNow(
  client: Pick<HcClient, "call">,
  fleetHome: string,
  o: { argv?: string[]; waitMs?: number; stopMs?: number },
): Promise<RestartResult> {
  const paths = watcherPaths(fleetHome);
  const argv = o.argv ?? [...selfCommand(), "watch"];
  const held = runningWatcher(paths);
  if (held !== undefined) {
    const own = await stopWithLeftLines(fleetHome, o.stopMs, getVersion());
    if (own !== undefined)
      return { ok: true, pid: own.pid, how: "in-place", previous: held.pid };
  }
  const list = async () =>
    onThisMachine(
      (
        await client.call("terminal.list", {
          all: true,
          labels: { ...WATCHER_ROLE_LABELS },
        })
      ).terminals as {
        address: string;
        name?: string | null;
        state?: string;
        foreground?: { argv?: string[] } | null;
      }[],
    );
  let how: "in-place" | "new-run" = "new-run";
  let reused = false;
  for (const t of await list()) {
    const live = t.state === "live";
    if (live && !reused) {
      // A live terminal that does not run the watcher is a shell holding its place.
      const watching = (t.foreground?.argv ?? []).includes("watch");
      if (!watching) {
        await client.call("terminal.send", {
          terminal: t.address,
          text: shellWatchLine([...argv]),
          force: true,
        });
        reused = true;
        how = "in-place";
        continue;
      }
    }
    if (!live) await client.call("terminal.rm", { terminal: t.address });
  }
  if (!reused)
    await client.call("terminal.run", {
      argv,
      name: watcherTerminalName(),
      labels: { ...WATCHER_ROLE_LABELS },
      keep: true,
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
      ...(process.env.FLEET_HOME === undefined
        ? {}
        : { env: { FLEET_HOME: process.env.FLEET_HOME } }),
    });
  const deadline = Date.now() + (o.waitMs ?? 15_000);
  for (;;) {
    const h = runningWatcher(paths);
    if (h !== undefined)
      return {
        ok: true,
        pid: h.pid,
        how,
        ...(held === undefined ? {} : { previous: held.pid }),
      };
    if (Date.now() > deadline)
      return {
        ok: false,
        problem: "the restarted watcher did not take the lock",
      };
    await sleep(500);
  }
}

/** True when a watcher runs and its build differs from `build` (a lock an older build wrote has none). */
export function watcherIsStale(
  fleetHome: string,
  build: string = getVersion(),
): PidBody | undefined {
  const h = runningWatcher(watcherPaths(fleetHome));
  return h !== undefined && h.build !== build ? h : undefined;
}

/**
 * After an install or upgrade: restart the watcher when one runs a different build. Returns
 * the line to print, or undefined when nothing needed doing. Never throws.
 */
export async function restartStaleWatcher(
  fleetHome: string,
  o: { argv?: string[]; build?: string } = {},
): Promise<string | undefined> {
  const h = watcherIsStale(fleetHome, o.build);
  if (h === undefined) return undefined;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc();
    const client = createHcClient(session);
    await client.hello();
    const r = await restartWatcherTerminal(client, fleetHome, {
      argv: o.argv,
    });
    return r.ok
      ? `watcher restarted on the new build (pid ${h.pid} -> ${r.pid})`
      : `watcher restart: ${r.problem}`;
  } catch (e) {
    return `watcher restart: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    session?.close();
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
    /** The installed fleetctl a login item starts; undefined when there is none (a source checkout). */
    program?: string;
    autostart?: AutostartDeps;
    /** What `watch pass` compares with; tests pass a stand-in. Default: herdr-core's list. */
    standingCore?: () => Promise<CoreView>;
  },
): Promise<number> {
  const fleetHome = getFleetHome();
  const paths = watcherPaths(fleetHome);
  const sub = args[0];
  if (sub === "autostart" && args.length <= 2) {
    const verb = args[1] ?? "status";
    if (!["on", "off", "status"].includes(verb)) {
      o.err(WATCH_USAGE);
      return 2;
    }
    const program = o.autostart?.program ?? o.program;
    if (program === undefined) {
      o.err(
        "watch autostart: no installed fleetctl to start at login; run `fleetctl install` first",
      );
      return 1;
    }
    const d = o.autostart ?? (await realAutostartDeps(program));
    if (verb === "status") {
      const st = await autostartStatus(d);
      o.out(
        st.on
          ? `on: ${st.where} runs ${st.command ?? "?"}${st.stale ? " (another fleetctl than the installed one: run `fleetctl watch autostart on`)" : ""}`
          : `off (no ${st.where})`,
      );
      return st.on ? 0 : 1;
    }
    const r =
      verb === "on" ? await enableAutostart(d) : await disableAutostart(d);
    (r.ok ? o.out : o.err)(r.line);
    return r.ok ? 0 : 1;
  }
  if (sub === "--ensure" && args.length === 1) {
    const r = await ensureWatcher(fleetHome);
    if (!r.ok) {
      if (r.stopped !== undefined) {
        o.out(`watcher ${r.problem}`);
        return 0;
      }
      o.err(`watch --ensure: ${r.problem}`);
      return 1;
    }
    o.out(
      r.started
        ? `watcher started in its own terminal, pid ${r.pid}`
        : `watcher already running, pid ${r.pid}`,
    );
    return 0;
  }
  if (sub === "status" && args.length === 1) {
    const h = runningWatcher(paths);
    const stopped = handStop(fleetHome);
    o.out(
      h
        ? `running pid ${h.pid} since ${h.started}`
        : `not running${stopped === undefined ? "" : `: ${stopped.problem}`}`,
    );
    const end = readEnds(paths.dir).at(-1);
    if (end !== undefined)
      o.out(
        `the last end: pid ${end.pid} at ${end.at}: ${end.why}${end.memoryMb === undefined ? "" : ` (${end.memoryMb} MB)`}`,
      );
    return h ? 0 : 1;
  }
  if (sub === "stop" && args.length === 1) {
    // The mark first: a watcher that has just been ended must not be started again by the timer (P30.SS1.SH1.T38).
    const was = await oneAtATime(fleetHome, async () => {
      markStoppedByHand(paths.dir);
      const ran = runningWatcher(paths) !== undefined;
      await stopWithLeftLines(fleetHome);
      // One started by a line left in the terminal took the mark away before it was stopped too.
      if (handStop(fleetHome) === undefined) markStoppedByHand(paths.dir);
      return ran;
    });
    o.out(
      `${was ? "stopped" : "not running"}; it stays stopped until \`fleetctl watch --terminal\` or \`fleetctl hq\` starts it`,
    );
    return 0;
  }
  if (sub === "restart" && args.length === 1) {
    let session: Awaited<ReturnType<typeof connectHc>> | undefined;
    try {
      session = await connectHc();
      const client = createHcClient(session);
      await client.hello();
      const r = await restartWatcherTerminal(client, fleetHome);
      if (!r.ok) {
        o.err(r.problem);
        return 1;
      }
      o.out(
        `watcher restarted ${r.how === "in-place" ? "in its terminal" : `in a fresh ${watcherTerminalName()} terminal`}, pid ${r.previous ?? "none"} -> ${r.pid}`,
      );
      return 0;
    } catch (e) {
      o.err(`watch restart: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    } finally {
      session?.close();
    }
  }
  if (sub === "pass") {
    const rest = args.slice(1).filter((a) => a !== "--json");
    if (rest.length !== 1 || rest[0] !== "--once") {
      o.err(WATCH_USAGE);
      return 2;
    }
    let view: CoreView;
    try {
      view = await (o.standingCore ?? coreView)();
    } catch (e) {
      o.err(
        `watch pass: herdr-core did not answer, so which orchestrators run is not known and no wake is queued: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    }
    const r = await standingPass({
      fleetHome,
      spacedocks: listSpacedocks({ fleetHome }),
      ...view,
    });
    // And the template proposals for work that repeats (task P29.SS3.SH1.T1).
    const repeats = await repeatPass({
      fleetHome,
      spacedocks: listSpacedocks({ fleetHome }),
      view: async () => view,
    });
    if (args.includes("--json"))
      o.out(JSON.stringify({ ...r, templates: repeats }, null, 2));
    else {
      const proposed = repeatText(repeats);
      const none = r.wakes.length === 0 && repeats.wakes.length > 0;
      for (const l of passText(r))
        if (!(none && l === "no wake queued")) o.out(l);
      for (const l of proposed) o.out(l);
    }
    return r.problems.length + repeats.problems.length === 0 ? 0 : 1;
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
  // An error in work beside the loop ends the program, as before; now it says so on record first (task P30.SS1.SH1.T44).
  const failed = (e: unknown) => {
    endOnError(fleetHome, e);
    o.err(`watch: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    process.exit(1);
  };
  process.on("uncaughtException", failed);
  process.on("unhandledRejection", failed);
  const r = await runWatcher({
    fleetHome,
    signal: o.signal,
    ...(process.env.FLEETCTL_NO_ALERTS === undefined
      ? {
          alerts: (n, r) =>
            void handleRecord(n, r, {
              fleetHome,
              log: (l) => o.err(`watch: alerts: ${l}`),
            }),
        }
      : {}),
    log: (l) => o.err(`watch: ${l}`),
  });
  process.off("uncaughtException", failed);
  process.off("unhandledRejection", failed);
  if (!r.ok) {
    o.out(`watcher already running, pid ${r.heldBy}`);
    return 0;
  }
  return 0;
}
