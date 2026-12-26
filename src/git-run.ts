// The one way the watcher's own checks run git: no console window (windowsHide), longpaths on.
// Every start is counted so a check can report how many processes it began.
import { execFile, spawnSync } from "node:child_process";

let starts = 0;

/** How many git processes this process has started through {@link runGitHidden}. */
export function gitStartCount(): number {
  return starts;
}

export function runGitHidden(
  cwd: string,
  args: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
): { code: number; out: string; err: string; timedOut?: boolean } {
  starts += 1;
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    // A shared plan read back from git (`git show :2:.fleet-plan/v2/plan.json`) is over 1 MB, spawnSync's default
    // limit, for FleetCommand (task P8.SS1.SH1.T90).
    maxBuffer: 256 * 1024 * 1024,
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

/**
 * The same git, without holding up the caller's process while it runs (task P30.SS1.SH1.T44): the watcher asks git of
 * every isolated copy, and pushes, and while it waited for those its heartbeat stood still.
 */
export function runGitFree(
  cwd: string,
  args: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
  /** Text for git's standard input. */
  input?: string,
): Promise<{ code: number; out: string; err: string; timedOut?: boolean }> {
  starts += 1;
  return new Promise((res) => {
    const child = execFile(
      "git",
      ["-c", "core.longpaths=true", ...args],
      {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, ...env },
        maxBuffer: 256 * 1024 * 1024,
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      },
      (e, stdout, stderr) => {
        const timedOut = e?.killed === true && timeoutMs !== undefined;
        const code =
          e === null
            ? 0
            : timedOut
              ? 124
              : typeof e.code === "number"
                ? e.code
                : 127;
        res({
          code,
          out: stdout.trim(),
          err: stderr.trim() || (code === 127 ? (e?.message ?? "") : ""),
          ...(timedOut ? { timedOut } : {}),
        });
      },
    );
    // git may end before it has read everything; its exit code says why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
