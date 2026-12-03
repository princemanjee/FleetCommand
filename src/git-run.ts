// The one way the watcher's own checks run git: no console window (windowsHide), longpaths on.
// Every start is counted so a check can report how many processes it began.
import { spawnSync } from "node:child_process";

let starts = 0;

/** How many git processes this process has started through {@link runGitHidden}. */
export function gitStartCount(): number {
  return starts;
}

export function runGitHidden(
  cwd: string,
  args: string[],
  timeoutMs?: number,
): { code: number; out: string; err: string; timedOut?: boolean } {
  starts += 1;
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  });
  // A time limit (B42) ends git with ETIMEDOUT: say so rather than report a plain failure.
  const timedOut =
    (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    code: r.error ? (timedOut ? 124 : 127) : (r.status ?? 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
    ...(timedOut ? { timedOut } : {}),
  };
}
