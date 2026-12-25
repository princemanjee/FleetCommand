// One full test suite at a time on a machine (task P10.SS1.SH1.T235). On the PC on 21 Dec the
// Commanders' own `bun run check` runs overlapped the landing check, up to five full suites at
// once: tests timed out, Bun crashed about 137 times and 7 recover tests failed only under that
// load, so landings failed on load and not on their code. `bun run test` (scripts/test-all.ts)
// now takes a machine-wide lock before it runs the full suite and waits while another holds it.
//
// The lock is a file, created only if absent, naming the holder's process, folder and start. A
// holder whose process is gone is taken over. `FLEET_TEST_LOCK` names another file (tests use
// their own); `FLEET_TEST_LOCK=off` runs with no lock. The temporary folder is per user, and every
// agent on a machine runs as its one user, so one file covers the machine.
//
// A waiting suite says so in a file beside the lock, `<lock>.wait-<pid>`, so the watcher never takes
// it for a hung command, on any system (task P10.SS1.SH1.T239).
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { processAlive } from "./proc.ts";

export const TEST_LOCK_FILE = "fleetcommand-test-suite.lock";
/** Set by the suite holding the lock, for its own children, so a nested run never waits on it. */
export const TEST_LOCK_HELD_ENV = "FLEET_TEST_LOCK_HELD";
/** How long a suite waits for the lock before it gives up; FLEET_TEST_LOCK_WAIT_MINUTES changes it. */
export const TEST_LOCK_WAIT_MINUTES = 180;
/** How often a waiting suite looks again. */
export const TEST_LOCK_POLL_MS = 2_000;
/** How often a waiting suite says it is still waiting. */
export const TEST_LOCK_SAY_MS = 60_000;

export interface TestLockHolder {
  pid: number;
  cwd: string;
  started: string;
}

export interface TestLockOptions {
  /** The lock file; default {@link testLockPath} of the environment. */
  path?: string;
  env?: Record<string, string | undefined>;
  pid?: number;
  cwd?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  alive?: (pid: number) => boolean;
  /** Where the waiting lines go. */
  log?: (line: string) => void;
  pollMs?: number;
  sayMs?: number;
}

/** The machine's lock file, or null when `FLEET_TEST_LOCK=off`. */
export function testLockPath(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const v = env.FLEET_TEST_LOCK?.trim();
  if (v === "off") return null;
  if (v !== undefined && v !== "") return v;
  return join(tmpdir(), TEST_LOCK_FILE);
}

function waitLimitMs(env: Record<string, string | undefined>): number {
  const n = Number(env.FLEET_TEST_LOCK_WAIT_MINUTES);
  return (Number.isFinite(n) && n > 0 ? n : TEST_LOCK_WAIT_MINUTES) * 60_000;
}

/** Who holds the lock at `path`, or undefined when nobody does or the file cannot be read. */
export function testLockHolder(path: string): TestLockHolder | undefined {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as TestLockHolder;
    return typeof v.pid === "number" ? v : undefined;
  } catch {
    return undefined;
  }
}

const waitFile = (path: string, pid: number): string => `${path}.wait-${pid}`;

/** Say that `me` waits, and clear what waiters that are gone left behind. Never stops the wait. */
function sayWaiting(
  path: string,
  me: TestLockHolder,
  alive: (pid: number) => boolean,
): void {
  try {
    writeFileSync(waitFile(path, me.pid), `${JSON.stringify(me)}\n`);
    const prefix = `${basename(path)}.wait-`;
    for (const f of readdirSync(dirname(path))) {
      if (!f.startsWith(prefix)) continue;
      const pid = Number(f.slice(prefix.length));
      if (pid !== me.pid && !alive(pid))
        rmSync(join(dirname(path), f), { force: true });
    }
  } catch {
    // only the watcher reads it
  }
}

/** Whether the process `pid`, started at `started` (ms), waits for the lock at `path` now. */
export function waitsForLock(
  path: string,
  pid: number,
  started: number,
): boolean {
  const since = Date.parse(testLockHolder(waitFile(path, pid))?.started ?? "");
  // One left by an earlier process with the same number is older than this process.
  return since >= started - 2_000;
}

function tryCreate(path: string, holder: TestLockHolder): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  try {
    writeSync(fd, `${JSON.stringify(holder)}\n`);
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * Take the machine's test lock, waiting while a live process holds it. Resolves with the function
 * that lets it go (only while this process still holds it). Throws when it waited past the limit.
 */
export async function takeTestLock(
  o: TestLockOptions = {},
): Promise<() => void> {
  const env = o.env ?? process.env;
  const path = o.path ?? testLockPath(env);
  // Off, or a run inside a suite that already holds it (its own children): nothing to take.
  if (path === null || env[TEST_LOCK_HELD_ENV] === path) return () => {};
  const pollEnv = Number(env.FLEET_TEST_LOCK_POLL_MS);
  const pollMs =
    o.pollMs ??
    (Number.isFinite(pollEnv) && pollEnv > 0 ? pollEnv : TEST_LOCK_POLL_MS);
  const now = o.now ?? Date.now;
  const sleep =
    o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const alive = o.alive ?? processAlive;
  const me: TestLockHolder = {
    pid: o.pid ?? process.pid,
    cwd: o.cwd ?? process.cwd(),
    started: new Date(now()).toISOString(),
  };
  const start = now();
  let said = start;
  let first = true;
  const waited = () => {
    if (!first) rmSync(waitFile(path, me.pid), { force: true });
  };
  for (;;) {
    if (tryCreate(path, { ...me, started: new Date(now()).toISOString() })) {
      waited();
      return () => {
        if (testLockHolder(path)?.pid === me.pid) rmSync(path, { force: true });
      };
    }
    const holder = testLockHolder(path);
    if (holder === undefined || holder.pid === me.pid || !alive(holder.pid)) {
      // Gone, half written or our own leftover: take it over.
      rmSync(path, { force: true });
      continue;
    }
    if (first || now() - said >= (o.sayMs ?? TEST_LOCK_SAY_MS)) {
      o.log?.(
        `waiting for the test suite already running in ${holder.cwd} (process ${holder.pid}, since ${holder.started}); one full suite runs at a time on a machine`,
      );
      said = now();
      if (first) sayWaiting(path, me, alive);
      first = false;
    }
    if (now() - start >= waitLimitMs(env)) {
      waited();
      throw new Error(
        `the test suite in ${holder.cwd} (process ${holder.pid}) held the machine's test lock (${path}) for over ${Math.round(waitLimitMs(env) / 60_000)} minutes; nothing was run`,
      );
    }
    await sleep(pollMs);
  }
}
