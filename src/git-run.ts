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
): { code: number; out: string; err: string } {
  starts += 1;
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    code: r.error ? 127 : (r.status ?? 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
  };
}
