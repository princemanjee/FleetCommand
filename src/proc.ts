// Checking and ending processes (B26). A signal sent with `process.kill` does not
// reach a detached process on Windows, and the `kill(pid, 0)` health check is not
// Node-compatible there either, so the platform-native tools are used on win32:
// `tasklist` answers whether a pid is running and `taskkill /F` ends a process a
// signal missed. On POSIX the `kill(0)` health check and `SIGKILL` do the same.
// Argument lists only, no shell. Standard library only.
import { spawnSync } from "node:child_process";
import type { Platform } from "./paths.ts";

const platform = process.platform as Platform;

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
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** End a process outright, the way `SIGKILL` does on POSIX; a no-op when it is gone. */
export function processEnd(pid: number): void {
  if (platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], {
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
