// Task P30.SS1.SH1.T54: the Mac's watcher keeps the live store's container running.
//
// On 25 Dec 2026 Docker restarted at 04:23 and started every container but the store, which stayed down until
// `fleetctl livestore up` was run by hand at 04:26. A join had the server read its users again with
// `docker kill --signal=HUP`, and Docker takes a container that was sent any signal that way for one stopped by hand,
// which `unless-stopped` leaves down. A join now sends the signal from inside (reloadArgs). This is the net under it:
// a container that is down on two looks in a row is started, and the First Mate is told once, when it is back, how long
// it was away.
//
// In `<fleet home>/live-store/`:
//   stopped.json  { at }: `fleetctl livestore down` was given; nothing is started while it is there. `up` takes it away
//   guard.json    what the last look saw (GuardState), so a watcher that is itself restarted still knows the length
// Only a fleet home where `fleetctl livestore up` has run is looked after, so a test's own home never reaches the store.
import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { storeDir } from "./livestore-users.ts";
import { enqueueWake, type WakeQueuePaths } from "./wake-queue.ts";
import { clock, duration, readJson, writeJson } from "./watch-outage.ts";

export const CONTAINER_NAME = "fleet-live-store";
/** Two looks and a start stay well inside a minute. */
export const GUARD_EVERY_MS = 15_000;
/** A container that has run for less than this is not back yet: it may end again at once. */
export const SETTLED_MS = 5_000;
/** An outage that something else ended is told from this length: `up` and `docker restart` take seconds. */
export const TELL_AFTER_MS = 60_000;
/** Down for this long: the First Mate is told once that it does not come back, and why. */
export const STUCK_AFTER_MS = 5 * 60_000;
/** A Docker that hangs is given up on after this. */
const DOCKER_TIMEOUT_MS = 20_000;

const STOPPED = "stopped.json";
const GUARD = "guard.json";

/** Has the server read its users again. Never `docker kill`: see the top of this file. */
export const reloadArgs = (container: string): string[] => [
  "exec",
  container,
  "kill",
  "-HUP",
  "1",
];

export function markStoreStopped(fleetHome: string, now = Date.now()): void {
  writeJson(storeDir(fleetHome), STOPPED, { at: new Date(now).toISOString() });
}

export function clearStoreStopped(fleetHome: string): void {
  rmSync(join(storeDir(fleetHome), STOPPED), { force: true });
}

export const storeStopped = (fleetHome: string): boolean =>
  existsSync(join(storeDir(fleetHome), STOPPED));

export interface GuardState {
  /** The last look that found it running, and since when it ran then. */
  upAt?: string;
  startedAt?: string;
  /** The outage now: when it began, and whether the watcher started the container or said that it cannot. */
  awayFrom?: string;
  looks?: number;
  started?: boolean;
  toldStuck?: boolean;
}

export type RunDocker = (
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

const realDocker: RunDocker = (args) =>
  new Promise((res) => {
    execFile(
      "docker",
      args,
      { timeout: DOCKER_TIMEOUT_MS, killSignal: "SIGKILL", windowsHide: true },
      (e, stdout, stderr) =>
        res({
          code: e === null ? 0 : typeof e.code === "number" ? e.code : 1,
          stdout: String(stdout),
          stderr: String(stderr).trim() || (e?.message ?? ""),
        }),
    );
  });

export interface GuardOptions {
  fleetHome: string;
  wakes: WakeQueuePaths;
  /** Default CONTAINER_NAME; a test names its own. */
  container?: string;
  docker?: RunDocker;
  now?: () => number;
  log?: (line: string) => void;
}

/** What `docker inspect` says of a container; Docker writes year 1 for "never". */
interface Seen {
  Running?: boolean;
  Restarting?: boolean;
  Status?: string;
  StartedAt?: string;
  FinishedAt?: string;
}

const time = (iso: string | undefined): number | undefined => {
  const t = Date.parse(iso ?? "");
  return t > 0 ? t : undefined;
};

/** One look. It never throws for a Docker that is away: that is part of the outage. */
export async function guardLiveStore(o: GuardOptions): Promise<void> {
  const dir = storeDir(o.fleetHome);
  if (!existsSync(join(dir, "docker-compose.yml"))) return;
  const forget = () => rmSync(join(dir, GUARD), { force: true });
  if (storeStopped(o.fleetHome)) return forget();
  const container = o.container ?? CONTAINER_NAME;
  const docker = o.docker ?? realDocker;
  const now = o.now ?? Date.now;
  const was = (readJson(join(dir, GUARD)) ?? {}) as GuardState;
  const keep = (s: GuardState) => writeJson(dir, GUARD, s);

  const at = now();
  const r = await docker([
    "container",
    "inspect",
    "--format",
    "{{json .State}}",
    container,
  ]);
  // `livestore down` may have been given while Docker answered.
  if (storeStopped(o.fleetHome)) return forget();
  // Taken away, not stopped: there is nothing to start (an older fleetctl's `down` leaves no mark).
  if (r.code !== 0 && /no such container/i.test(r.stderr)) return forget();
  let seen: Seen | undefined;
  try {
    if (r.code === 0) seen = JSON.parse(r.stdout) as Seen;
  } catch {
    // no answer to use: the same as none
  }

  const upAt = time(was.upAt);
  const started = time(seen?.StartedAt);
  const ended = time(seen?.FinishedAt);
  // Docker writes the end of a container it lost when it is itself back, so the first look without it can be earlier.
  const from = Math.min(
    time(was.awayFrom) ?? at,
    ended !== undefined && (upAt === undefined || ended > upAt) ? ended : at,
  );

  if (seen?.Running === true && seen.Restarting !== true) {
    // Docker did not answer for a while, but the container ran on: no outage.
    const same =
      was.startedAt !== undefined && was.startedAt === seen.StartedAt;
    const restarted = was.startedAt !== undefined && !same;
    if (!same && at - (started ?? at) < SETTLED_MS) return;
    keep({ upAt: new Date(at).toISOString(), startedAt: seen.StartedAt });
    if (same || started === undefined) return;
    const away = started - from;
    const byWatcher = was.started === true;
    if (!byWatcher && !(restarted && away >= TELL_AFTER_MS)) return;
    const line = `the live store on the Mac is back after ${duration(away)} away (${clock(from)} to ${clock(started)}). ${byWatcher ? "The watcher started its container again" : "Its container was started again, not by the watcher"}. Meanwhile no machine's feed or FleetView window had it`;
    o.log?.(line);
    enqueueWake(o.wakes, {
      id: `livestore-back-${from}`,
      ts: new Date(at).toISOString(),
      spacedock: "fleet",
      state: "live store back",
      line,
      reason: "livestore-back",
    });
    return;
  }

  // Only looks that saw it down count: `up` replaces the container, which is down for a moment.
  const looks = seen === undefined ? 0 : (was.looks ?? 0) + 1;
  const next: GuardState = {
    ...was,
    awayFrom: new Date(from).toISOString(),
    looks,
  };
  let why =
    seen === undefined
      ? `Docker does not answer: ${r.stderr.split("\n")[0]}`
      : `its container is ${seen.Status}`;
  if (seen !== undefined && seen.Restarting !== true && looks >= 2) {
    const s = await docker(["start", container]);
    if (s.code === 0) {
      next.started = true;
      o.log?.(`live store: ${why}; started it again`);
    } else {
      why = `it does not start: ${s.stderr.split("\n")[0]}`;
      o.log?.(`live store: ${why}`);
    }
  }
  if (at - from >= STUCK_AFTER_MS && next.toldStuck !== true) {
    next.toldStuck = true;
    const line = `the live store on the Mac has been away for ${duration(at - from)} (since ${clock(from)}) and does not come back: ${why}. The watcher keeps trying`;
    o.log?.(line);
    enqueueWake(o.wakes, {
      id: `livestore-away-${from}`,
      ts: new Date(at).toISOString(),
      spacedock: "fleet",
      state: "blocked",
      line,
      reason: "livestore-away",
    });
  }
  // A `down` given while the container was being started: its mark stands and this outage is over.
  if (storeStopped(o.fleetHome)) return forget();
  keep(next);
}
