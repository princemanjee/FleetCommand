// Checking and ending processes (B26). A signal sent with `process.kill` does not
// reach a detached process on Windows, and the `kill(pid, 0)` health check is not
// Node-compatible there either, so the platform-native tools are used on win32:
// `tasklist` answers whether a pid is running and `taskkill /F` ends a process a
// signal missed. On POSIX the `kill(0)` health check and `SIGKILL` do the same.
// Argument lists only, no shell. Standard library only.
import { spawnSync } from "node:child_process";
import type { Platform } from "./paths.ts";
import { descendantsOf, isDescendant, sampleParents } from "./process-tree.ts";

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
}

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
 * On Windows, `taskkill /F /T /PID` is followed by a multi-pass sweep over the kernel32
 * process snapshot so descendants spawned mid-kill (such as a fast script cycle) cannot
 * survive as orphans. On POSIX, `SIGKILL` is sent to the process group (`-pid`, when
 * spawned with `detached: true`) and to any remaining descendants found via `ps`.
 */
export function processTreeEnd(pid: number, opts: TreeEndOptions = {}): void {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  const ignore = opts.ignorePids;
  const mayTouch = (p: number) =>
    p !== process.pid && (p === pid || !ignore?.has(p));

  const parents0 = sampleParents();
  const known = new Set<number>([pid]);
  if (parents0 !== undefined) {
    for (const d of descendantsOf(parents0, pid)) if (mayTouch(d)) known.add(d);
  }

  // On POSIX, killing the process group is one syscall and catches members whose
  // leader already exited.
  if (platform !== "win32" && opts.group) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // group already gone
    }
  }

  // Fast exit when the snapshot shows neither `pid` nor any descendant is alive.
  if (parents0 !== undefined && known.size === 1 && !parents0.has(pid)) return;

  if (parents0 === undefined || parents0.has(pid)) processEnd(pid);
  if (parents0 === undefined) return;

  // Sweep surviving descendants (and any children they spawned before dying) up to
  // three passes so a chain cannot outrun a single kill.
  for (let pass = 0; pass < 3; pass++) {
    const parents = sampleParents();
    if (parents === undefined) break;
    const survivors: number[] = [];
    for (const p of parents.keys()) {
      if (!mayTouch(p)) continue;
      for (const k of known) {
        if (isDescendant(parents, p, k)) {
          survivors.push(p);
          break;
        }
      }
    }
    if (survivors.length === 0) break;
    for (const p of survivors) known.add(p);
    for (const p of survivors) processEnd(p);
    if (platform !== "win32" && opts.group) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // group already gone
      }
    }
  }
}
