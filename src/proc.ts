// Checking and ending processes (B26). A signal sent with `process.kill` does not
// reach a detached process on Windows, and the `kill(pid, 0)` health check is not
// Node-compatible there either, so the platform-native tools are used on win32:
// `tasklist` answers whether a pid is running and `taskkill /F` ends a process a
// signal missed. On POSIX the `kill(0)` health check and `SIGKILL` do the same.
// Argument lists only, no shell. Standard library only.
import { spawnSync } from "node:child_process";
import { processEndExact } from "./check-procs.ts";
import type { Platform } from "./paths.ts";
import {
  descendantsOf,
  type StartedOf,
  sampleParents,
  startedOnSystem,
} from "./process-tree.ts";

const platform = process.platform as Platform;

export interface TreeEndOptions {
  /**
   * True on POSIX when `pid` was started with `detached: true` (its pid is its
   * process group id, so `kill(-pid, "SIGKILL")` ends the whole group at once).
   */
  group?: boolean;
  /**
   * Pids that already existed before `pid` started, so a descendant sweep never
   * touches an unrelated pre-existing process if the OS later reuses a pid.
   */
  ignorePids?: ReadonlySet<number>;
  /**
   * When `pid` started, as its caller recorded it: another program that has the number by now is
   * left alone, and what `pid` started is still found once `pid` itself has ended.
   */
  started?: bigint;
  /** Told of each process just before it is ended, with its start and name where they are known. */
  ending?: (
    pid: number,
    started: bigint | undefined,
    name: string | undefined,
  ) => void;
  /** The machine the tree is on; tests give a made-up one. */
  system?: TreeSystem;
}

/** What `processTreeEnd` reads and does on the machine. */
export interface TreeSystem {
  /** The parent of every process; `names`, when given, gets each one's program name. */
  parents(names?: Map<number, string>): Map<number, number> | undefined;
  startedOf: StartedOf;
  /**
   * False where `startedOf` never knows a start (macOS, Linux): parent numbers are followed as they
   * are. Otherwise a number whose start cannot be read is never followed.
   */
  startsTold?: boolean;
  /** End one process alone; `started`, when known, is the start of the one meant. */
  end(pid: number, started: bigint | undefined): void;
}

const thisMachine: TreeSystem = {
  parents: sampleParents,
  startedOf: startedOnSystem,
  startsTold: process.platform === "win32",
  end(pid, started) {
    // Windows: only while the number still belongs to the process meant.
    if (started !== undefined && processEndExact(pid, String(started))) return;
    processEnd(pid, { alone: true });
  },
};

/** Whether a process with this pid is running, the same on both systems. */
export function processAlive(pid: number): boolean {
  if (platform === "win32") {
    // `tasklist /NH /FI "PID eq N"` prints one line per matching process,
    // <image> <pid> ...; with no match it prints a single line whose second
    // word is not the pid.
    const r = spawnSync("tasklist", ["/NH", "/FI", `PID eq ${pid}`], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    });
    const line = (r.stdout ?? "").trim().split(/\r?\n/)[0] ?? "";
    return line.split(/\s+/)[1] === String(pid);
  }
  try {
    process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
  return !isZombie(pid);
}

/**
 * POSIX: a process that was killed but not yet reaped by its parent still answers
 * `kill(pid, 0)`, yet it is dead. `ps` shows its state as `Z`.
 */
function isZombie(pid: number): boolean {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5_000,
    windowsHide: true,
  });
  return (r.stdout ?? "").trim().startsWith("Z");
}

/**
 * End a process outright, the way `SIGKILL` does on POSIX; a no-op when it is gone.
 * `alone` (Windows): without `/T`, which also ends whatever names this pid as its parent, and
 * that can be an unrelated program once Windows has given the pid out again. A caller that
 * has worked out the tree itself (src/agent-tree.ts) ends each process alone.
 */
export function processEnd(pid: number, o: { alone?: boolean } = {}): void {
  if (platform === "win32") {
    const args = o.alone ? ["/F"] : ["/F", "/T"];
    spawnSync("taskkill", [...args, "/PID", String(pid)], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/**
 * End `pid` and its entire process tree on both Windows and POSIX (bug B22).
 *
 * Each process is ended alone, never with `taskkill /T`, which follows parent numbers only.
 * Multi-pass sweeps over the process table follow the first kill so descendants spawned
 * mid-kill (such as a fast script cycle) cannot survive as orphans. On Windows the start time
 * of each process of the tree is noted when it is first seen: an older program that names a
 * reused number as its parent is not part of the tree, and a number of the tree that another
 * program has by now is left alone (task P30.SS1.SH1.T129). A number whose start could not be read
 * there is never followed, `pid` itself included unless `started` gives its start: which program
 * its children belong to cannot be told (task P30.SS2.SH5.T18). On POSIX, `SIGKILL` is also sent
 * to the process group (`-pid`, when spawned with `detached: true`).
 */
export function processTreeEnd(pid: number, opts: TreeEndOptions = {}): void {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  const system = opts.system ?? thisMachine;
  const ignore = opts.ignorePids;
  const mayTouch = (p: number) =>
    p !== process.pid && (p === pid || !ignore?.has(p));
  const startsTold = system.startsTold ?? true;

  /** The start of each process of the tree, as first read. */
  const noted = new Map<number, bigint>();
  const known = new Set<number>();
  const note = (p: number, started: bigint | undefined) => {
    known.add(p);
    if (started !== undefined) noted.set(p, started);
  };
  const names = new Map<number, string>();
  const told = new Set<number>();
  const tell = (p: number) => {
    if (told.has(p)) return;
    told.add(p);
    opts.ending?.(p, noted.get(p), names.get(p));
  };
  const end = (p: number) => {
    tell(p);
    system.end(p, noted.get(p));
  };

  /** Note every process of the tree in the list `parents`, and return them. */
  const noteTree = (parents: Map<number, number>): number[] => {
    // A number of the tree that another program has now: that program, and what it started,
    // are not part of the tree.
    for (const [k, started] of noted) {
      const holder = system.startedOf(k);
      if (holder === undefined || holder === started) continue;
      parents.delete(k);
      for (const [child, parent] of parents)
        if (parent === k && (system.startedOf(child) ?? 0n) >= holder)
          parents.delete(child);
    }
    // One read for each number, so it has one start all through this list.
    const read = new Map<number, bigint | undefined>(noted);
    const startedOf: StartedOf = (p) => {
      if (!read.has(p)) read.set(p, system.startedOf(p));
      return read.get(p);
    };
    const members = () => {
      const out = new Set<number>();
      for (const k of startsTold ? noted.keys() : known)
        for (const d of descendantsOf(parents, k, startedOf)) out.add(d);
      return [...out];
    };
    let found = members();
    const unread = found.filter((p) => startedOf(p) === undefined);
    if (startsTold && unread.length > 0) {
      for (const p of unread) parents.delete(p);
      found = members();
    }
    found = found.filter(mayTouch);
    for (const p of found) note(p, startedOf(p));
    return found;
  };

  note(pid, opts.started ?? system.startedOf(pid));
  const parents0 = system.parents(names);
  if (parents0 !== undefined) noteTree(parents0);

  const endGroup = () => {
    if (platform === "win32" || !opts.group || opts.system) return;
    // The group's members end here at once, so those found are told of first.
    for (const p of known) if (parents0?.has(p)) tell(p);
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // group already gone
    }
  };
  // On POSIX, killing the process group is one syscall and catches members whose
  // leader already exited.
  endGroup();

  // Fast exit when the snapshot shows neither `pid` nor any descendant is alive.
  if (parents0 !== undefined && known.size === 1 && !parents0.has(pid)) return;

  if (parents0 === undefined || parents0.has(pid)) end(pid);
  if (parents0 === undefined) return;

  // Sweep surviving descendants (and any children they spawned before dying) up to
  // three passes so a chain cannot outrun a single kill.
  for (let pass = 0; pass < 3; pass++) {
    const parents = system.parents(names);
    if (parents === undefined) break;
    const survivors = noteTree(parents);
    if (survivors.length === 0) break;
    for (const p of survivors) end(p);
    endGroup();
  }
}
