// Full test suites on a machine wait their turn (tasks P10.SS1.SH1.T235 and P30.SS1.SH1.T71).
//
// T235, the PC, 21 Dec: the Commanders' own `bun run check` runs overlapped the landing check, up
// to five full suites at once: tests timed out, Bun crashed about 137 times and 7 recover tests
// failed only under that load, so landings failed on load and not on their code. `bun run test`
// (scripts/test-all.ts) took a machine-wide lock and waited while another held it.
//
// T71, the Mac, 25 Dec: twelve agents waited for that one lock, some for 30 minutes; whoever
// looked first got it, so the owner's top priority could come last. Now:
//   - A waiting run stands in a queue. Landings go first; then the most urgent waiting Task (its own
//     priority, else its nearest ancestor's), among landings and among agents' own runs; then
//     the longest waiting (src/test-queue.ts). A running suite is never stopped.
//   - More than one run at once where the machine can carry it: with a run going, one more starts
//     only when a place is left under the most allowed (the charter's `[verify] test_runs`) and the
//     cores, load and free memory measured just before allow it. With none going, one always starts.
//   - A waiting run says its place in the queue and who is ahead.
//
// Files, all beside the lock file: the lock file itself is the first run place and `<lock>.2`,
// `<lock>.3` ... the others, each naming its holder's process, folder, Task and start;
// `<lock>.queue/<process>.json` is one waiting run, kept fresh while it waits. A holder whose
// process is gone is taken over, and a waiter that is gone or stopped looking is passed over, so a
// dead process never blocks. `FLEET_TEST_LOCK` names another lock file (tests use their own);
// `FLEET_TEST_LOCK=off` runs with no lock. The temporary folder is per user, and every agent on a
// machine runs as its one user, so one set of files covers the machine. A copy of the repository
// from before T71 knows the first place only and no queue; it still never runs beside its holder.
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { processAlive } from "./proc.ts";
import { isDescendant, sampleParents } from "./process-tree.ts";
import {
  type MachineNow,
  machineNow,
  mostRuns,
  oneMoreFits,
  type QueueTicket,
  queueOrder,
  RUN_PLACES,
  RUN_SETTLE_MS,
  RUN_STEADY_MS,
  type RunIdentity,
  type RunKind,
  type RunPriority,
  repoOfFolder,
  runIdentity,
  taskOfFolder,
  ticketWords,
  whyNotOneMore,
} from "./test-queue.ts";

export const TEST_LOCK_FILE = "fleetcommand-test-suite.lock";
/** Set by the suite holding the lock, for its own children, so a nested run never waits on it. */
export const TEST_LOCK_HELD_ENV = "FLEET_TEST_LOCK_HELD";
/** How long a suite waits for the lock before it gives up; FLEET_TEST_LOCK_WAIT_MINUTES changes it. */
export const TEST_LOCK_WAIT_MINUTES = 180;
/** How often a waiting suite looks again. */
export const TEST_LOCK_POLL_MS = 2_000;
/** How often a waiting suite says it is still waiting. */
export const TEST_LOCK_SAY_MS = 60_000;
/** A waiter that has not looked for this long is passed over, even while its process lives. */
export const TEST_QUEUE_STALE_MS = 60_000;

export interface TestLockHolder extends Partial<RunIdentity> {
  pid: number;
  cwd: string;
  started: string;
}

/** A running suite and the run place it holds (1 is the lock file itself). */
export interface RunningSuite extends TestLockHolder {
  place: number;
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
  /** The Task the run is for; default from the environment and the folder (src/test-queue.ts). */
  task?: string;
  kind?: RunKind;
  priority?: RunPriority;
  /** The repository whose plan and charter are read; default from the folder. */
  root?: string;
  /** The most runs at once; default FLEET_TEST_RUNS, the charter's `[verify] test_runs`, then the built-in number. */
  most?: number;
  /** Measures the machine just before one more run starts beside another. */
  machine?: () => MachineNow | Promise<MachineNow>;
  /** How long after a run started before another may start beside it. */
  settleMs?: number;
  /** How long the machine must have had room, at every look, before a run starts beside another. */
  steadyMs?: number;
  /** The parent of every process, to know a suite this process runs inside; default `sampleParents`. */
  parents?: () => Map<number, number> | undefined;
  /** How long a waiter may go without looking before it is passed over. */
  staleMs?: number;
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

/** The file of run place `place` (1 and up) of the lock at `path`. */
export function runPlacePath(path: string, place: number): string {
  return place <= 1 ? path : `${path}.${place}`;
}

/** The folder of waiting runs of the lock at `path`. */
export function testQueueDir(path: string): string {
  return `${path}.queue`;
}

/**
 * Whether the lock's holder still runs. A waiting run asks every few seconds, so on Windows it
 * signals the process with 0, which starts nothing; `processAlive` starts a tasklist there each
 * time (task P10.SS1.SH1.T238).
 */
export function lockHolderAlive(
  pid: number,
  platform: string = process.platform,
): boolean {
  if (platform !== "win32") return processAlive(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function waitLimitMs(env: Record<string, string | undefined>): number {
  const n = Number(env.FLEET_TEST_LOCK_WAIT_MINUTES);
  return (Number.isFinite(n) && n > 0 ? n : TEST_LOCK_WAIT_MINUTES) * 60_000;
}

/** Who holds the file at `path`, or undefined when nobody does or the file cannot be read. */
export function testLockHolder(path: string): TestLockHolder | undefined {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as TestLockHolder;
    return typeof v.pid === "number" ? v : undefined;
  } catch {
    return undefined;
  }
}

const waitFile = (path: string, pid: number): string => `${path}.wait-${pid}`;

/**
 * Say that `me` waits, in a file beside the lock, `<lock>.wait-<pid>`, so the watcher never takes a
 * waiting suite for a hung command, on any system (task P10.SS1.SH1.T239); and clear what waiters
 * that are gone left behind. Never stops the wait.
 */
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

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The suites running now, by run place. With `clear`, a place whose holder is gone, or whose file
 * cannot be read, is emptied on the way.
 */
export function runningSuites(
  path: string,
  alive: (pid: number) => boolean = lockHolderAlive,
  clear = false,
): RunningSuite[] {
  const out: RunningSuite[] = [];
  for (let place = 1; place <= RUN_PLACES; place++) {
    const file = runPlacePath(path, place);
    const holder = testLockHolder(file);
    if (holder !== undefined && alive(holder.pid))
      out.push({ ...holder, place });
    // A file that cannot be read may be one being written this moment: it is left a few seconds.
    else if (clear && (holder !== undefined || olderThan(file, UNREAD_MS)))
      drop(file);
  }
  return out;
}

/** How long a run place's file that cannot be read is left before it is emptied. */
const UNREAD_MS = 5_000;

/** Remove a file; one another process holds open this moment (Windows) is left for the next look. */
function drop(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // Still open elsewhere: the next look removes it.
  }
}

function olderThan(file: string, ms: number): boolean {
  try {
    return Date.now() - statSync(file).mtimeMs >= ms;
  } catch {
    return false;
  }
}

/**
 * The runs waiting now, in the queue's order. A waiter whose process is gone, or that has not
 * looked for `staleMs`, is left out; with `clear` its file is removed on the way.
 */
export function waitingRuns(
  path: string,
  o: {
    alive?: (pid: number) => boolean;
    staleMs?: number;
    clear?: boolean;
  } = {},
): QueueTicket[] {
  const dir = testQueueDir(path);
  const alive = o.alive ?? lockHolderAlive;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: QueueTicket[] = [];
  for (const name of names) {
    const file = join(dir, name);
    if (!name.endsWith(".json")) {
      // A ticket a process was writing when it ended.
      if (o.clear === true && olderThan(file, TEST_QUEUE_STALE_MS)) drop(file);
      continue;
    }
    let fresh = false;
    let ticket: QueueTicket | undefined;
    try {
      fresh =
        Date.now() - statSync(file).mtimeMs <
        (o.staleMs ?? TEST_QUEUE_STALE_MS);
      const v = JSON.parse(readFileSync(file, "utf8")) as QueueTicket;
      if (typeof v.pid === "number") ticket = v;
    } catch {
      // Gone this moment, or half written: not in the queue yet.
    }
    if (ticket !== undefined && fresh && alive(ticket.pid)) out.push(ticket);
    else if (o.clear === true && (!fresh || ticket !== undefined)) drop(file);
  }
  return queueOrder(out);
}

/** The machine's test queue as it stands: what runs and what waits, in order. Changes nothing. */
export function testQueueNow(
  path: string,
  o: { alive?: (pid: number) => boolean; staleMs?: number } = {},
): { running: RunningSuite[]; waiting: QueueTicket[] } {
  return {
    running: runningSuites(path, o.alive),
    waiting: waitingRuns(path, o),
  };
}

/**
 * What a Task's test run does in the machine's queue just now, in words, or undefined when it has
 * none: the idle sleep leaves such an agent alone (task P30.SS1.SH1.T71; seven Mac agents lost their
 * place on 25 Dec when the watcher closed them after 30 idle minutes). A run is the Task's when its
 * folder is that Task's berth or landing check in the repository `root`, or, for a run started
 * elsewhere, when it names the Task.
 */
export function taskTestRun(
  path: string | null,
  root: string,
  task: string,
  o: { alive?: (pid: number) => boolean; staleMs?: number } = {},
): string | undefined {
  if (path === null) return undefined;
  const fold = (s: string) => s.replaceAll("\\", "/").toLowerCase();
  const mine = (r: { cwd: string; task?: string }): boolean => {
    const folder = taskOfFolder(r.cwd);
    const repo = repoOfFolder(r.cwd);
    if (folder !== undefined && repo !== undefined)
      return (
        fold(folder.task) === fold(task) &&
        fold(repo) === fold(root).replace(/\/+$/, "")
      );
    return r.task !== undefined && fold(r.task) === fold(task);
  };
  const q = testQueueNow(path, o);
  if (q.running.some(mine)) return "its test run is going";
  const at = q.waiting.findIndex(mine);
  return at < 0
    ? undefined
    : `its test run waits in the machine's queue, place ${at + 1} of ${q.waiting.length}`;
}

/**
 * Take the run place at `path` if it is free. The holder's lines are written to a file beside it
 * first, and that file is then given the place's name in one step that fails when the name is
 * taken (a hard link). So the place's file never stands empty. Seen on the PC on 25 Dec: a copy of
 * the repository from before this task takes an empty file over at once, as "half written", and
 * took a place in the instant between its file being made and written; both suites then ran.
 */
function tryCreate(path: string, holder: TestLockHolder): boolean {
  const text = `${JSON.stringify(holder)}\n`;
  const taken = (e: unknown): boolean =>
    ["EEXIST", "EPERM", "EBUSY", "EACCES"].includes(
      (e as NodeJS.ErrnoException).code ?? "",
    );
  const part = `${path}.${holder.pid}.${process.pid}.new`;
  try {
    writeFileSync(part, text);
    linkSync(part, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST" || exists(path))
      return false;
    // No hard links where the lock lives: make the file under its own name, as before.
  } finally {
    drop(part);
  }
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (e) {
    // Taken; or, on Windows, a file just removed that another process still has open.
    if (taken(e)) return false;
    throw e;
  }
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  return true;
}

/** A running suite in words. */
function suiteWords(h: TestLockHolder): string {
  return `${h.task ?? h.cwd} (process ${h.pid}, since ${h.started})`;
}

/** The waiting line: the run's place, who is ahead and what runs. */
export function waitingLine(
  me: number,
  waiting: readonly QueueTicket[],
  running: readonly TestLockHolder[],
  most: number,
  why?: string,
): string {
  const at = waiting.findIndex((t) => t.pid === me);
  const ahead = waiting.slice(0, Math.max(at, 0));
  return [
    `waiting for a test run: place ${at + 1} of ${waiting.length} in the queue`,
    ahead.length === 0
      ? "nobody ahead"
      : `ahead: ${ahead.map(ticketWords).join(", ")}`,
    `running, ${running.length} of at most ${most}: ${running.length === 0 ? "none" : running.map(suiteWords).join(", ")}`,
    ...(why === undefined ? [] : [why]),
  ].join("; ");
}

/**
 * Take a run place on the machine, waiting in the queue for it. Resolves with the function that
 * lets the place go (only while this process still holds it). Throws when it waited past the limit.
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
  const alive = o.alive ?? lockHolderAlive;
  const pid = o.pid ?? process.pid;
  const cwd = o.cwd ?? process.cwd();
  const root = o.root ?? repoOfFolder(cwd);
  const identity = (): RunIdentity =>
    runIdentity(cwd, env, {
      task: o.task,
      kind: o.kind,
      priority: o.priority,
      root,
    });
  const most = Math.max(1, o.most ?? mostRuns(env, root));
  const settleMs = o.settleMs ?? RUN_SETTLE_MS;
  const steadyMs = o.steadyMs ?? RUN_STEADY_MS;
  let roomSince: number | undefined;
  const staleMs = o.staleMs ?? Math.max(TEST_QUEUE_STALE_MS, pollMs * 20);
  const start = now();
  const dir = testQueueDir(path);
  const ticketFile = join(dir, `${pid}.json`);
  const ticket: QueueTicket = {
    pid,
    cwd,
    ...identity(),
    since: new Date(start).toISOString(),
  };
  const writeTicket = (): void => {
    mkdirSync(dir, { recursive: true });
    const part = `${ticketFile}.${process.pid}.part`;
    const text = `${JSON.stringify(ticket)}\n`;
    try {
      writeFileSync(part, text);
      renameSync(part, ticketFile);
    } catch {
      // Windows refuses to put a file over one another waiter is reading this moment. The ticket
      // that is there stays good; with none there, write it straight.
      drop(part);
      if (!exists(ticketFile)) writeFileSync(ticketFile, text);
    }
  };
  let saidWaiting = false;
  /** Holders already seen not to be this process's own suite. */
  const notMine = new Set<number>();
  const leaveQueue = (): void => {
    drop(ticketFile);
    if (saidWaiting) drop(waitFile(path, pid));
  };
  const release = (place: number) => (): void => {
    const file = runPlacePath(path, place);
    if (testLockHolder(file)?.pid !== pid) return;
    drop(file);
    // Windows may refuse while a waiter reads the file; a place never stays taken for that.
    if (exists(file) && testLockHolder(file)?.pid === pid)
      setTimeout(() => {
        if (testLockHolder(file)?.pid === pid) drop(file);
      }, 200).unref?.();
  };

  let said = start;
  let saidLine = "";
  let ticketAt = Number.NEGATIVE_INFINITY;
  try {
    for (;;) {
      // Keep the ticket fresh; once a minute read the priority again, as the owner may change it.
      if (now() - ticketAt >= TEST_LOCK_SAY_MS || !exists(ticketFile)) {
        Object.assign(ticket, identity());
        writeTicket();
        ticketAt = now();
      } else {
        const t = new Date();
        try {
          utimesSync(ticketFile, t, t);
        } catch {
          writeTicket();
        }
      }
      // The queue first, the run places after: a run leaves the queue only once it has its place,
      // so whoever is no longer ahead of us in the queue is already counted as running.
      const waiting = waitingRuns(path, { alive, staleMs, clear: true });
      const running = runningSuites(path, alive, true);
      const mine = running.find((r) => r.pid === pid);
      if (mine !== undefined) return release(mine.place);
      // A process started by a running suite, at any depth, never waits on it, also when it did
      // not get the held variable (task P10.SS1.SH1.T238). Seen on Windows: Bun hands a child
      // started with no environment of its own the one this process began with, so a run two
      // steps down (through `cmd /c`) waited for its own suite, up to 180 minutes. The holder is
      // known by the process tree, read once for each holder.
      if (running.some((r) => r.pid === process.ppid)) return () => {};
      const unknown = running.filter((r) => !notMine.has(r.pid));
      if (unknown.length > 0) {
        const parents = (o.parents ?? sampleParents)();
        for (const r of unknown) {
          if (
            parents !== undefined &&
            isDescendant(parents, process.pid, r.pid)
          )
            return () => {};
          notMine.add(r.pid);
        }
      }

      let why: string | undefined;
      if (waiting[0]?.pid === pid) {
        const newest = Math.max(
          ...running.map((r) => {
            const ms = Date.parse(r.started);
            return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
          }),
        );
        let fits = running.length === 0;
        if (!fits && running.length < most) {
          if (now() - newest < settleMs)
            why = `a run started ${Math.max(0, Math.round((now() - newest) / 1000))} s ago; the machine is measured ${Math.round(settleMs / 1000)} s after a start`;
          else {
            // Room at one look is not enough: a running suite's load dips for a moment between
            // its groups (seen on the PC on 25 Dec, where a second run then started beside one
            // that used every core). The room must be there at every look for `steadyMs`.
            const m = await (o.machine ?? machineNow)();
            if (oneMoreFits(running.length, most, m)) {
              roomSince ??= now();
              fits = now() - roomSince >= steadyMs;
              if (!fits)
                why = `the machine has room; a run starts beside another once it has had room for ${Math.round(steadyMs / 1000)} s`;
            } else {
              roomSince = undefined;
              why = whyNotOneMore(running.length, most, m);
            }
          }
        } else roomSince = undefined;
        if (fits) {
          const holder: TestLockHolder = {
            pid,
            cwd,
            started: new Date(now()).toISOString(),
            ...(ticket.task === undefined ? {} : { task: ticket.task }),
            priority: ticket.priority,
            kind: ticket.kind,
          };
          for (let place = 1; place <= RUN_PLACES; place++) {
            if (!tryCreate(runPlacePath(path, place), holder)) continue;
            // Two runs that arrived in the same moment can each have seen itself first in the
            // queue. Of the runs that started since this one looked, only the earliest keeps its
            // place; the others give theirs back and wait on.
            const known = new Set(running.map((r) => r.pid));
            const fresh = runningSuites(path, alive).filter(
              (r) => !known.has(r.pid),
            );
            const first = fresh.reduce(
              (a, b) =>
                a.started < b.started ||
                (a.started === b.started && a.pid <= b.pid)
                  ? a
                  : b,
              { ...holder, place },
            );
            // And the place must still be this run's: a copy from before this task may have taken
            // the file over.
            const still =
              testLockHolder(runPlacePath(path, place))?.pid === pid;
            if (still && first.pid === pid) return release(place);
            release(place)();
            break;
          }
        }
      }
      if (!saidWaiting) {
        saidWaiting = true;
        sayWaiting(
          path,
          { pid, cwd, started: new Date(now()).toISOString() },
          alive,
        );
      }
      const line = waitingLine(pid, waiting, running, most, why);
      // Said at once when its place or who is ahead changed, and each minute otherwise.
      const shape = line.split("; running, ")[0] as string;
      if (
        saidLine === "" ||
        (shape !== saidLine && waiting.some((t) => t.pid === pid)) ||
        now() - said >= (o.sayMs ?? TEST_LOCK_SAY_MS)
      ) {
        o.log?.(line);
        said = now();
        saidLine = shape;
      }
      if (now() - start >= waitLimitMs(env))
        throw new Error(
          `waited over ${Math.round(waitLimitMs(env) / 60_000)} minutes for a test run and did not get one (${line}; the machine's test lock is ${path}); nothing was run`,
        );
      await sleep(pollMs);
    }
  } finally {
    leaveQueue();
  }
}
