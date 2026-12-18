// Linux Sectors only (task P17.SS4.SH1.T1, ticket 19): when memory runs out, the kernel
// should kill what an agent's commands started before it kills the agent program, and the
// commands should not spawn more worker threads than the container's CPU quota allows.
//  - Kill order: the agent starts with `SHELL` set to a small wrapper that raises its own
//    `oom_score_adj` and then runs the real shell, so every command the agent runs through
//    its shell has the higher score. The agent program keeps the score it started with.
//    (A process may always raise its own score, so this needs no privilege.)
//  - Threads: the CPU quota (cgroup v2 `cpu.max`, else v1 `cpu.cfs_quota_us`) rounded up
//    to whole CPUs sets the usual thread-count variables.
// On macOS and Windows nothing is returned. Standard library only.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path/posix";
import { getFleetHome } from "./fleet-home.ts";

/** The score a command gets: far above the agent's (usually 0), under the kernel's cap of 1000. */
export const COMMAND_OOM_SCORE = 500;
/** Variables set to the CPU count. */
export const THREAD_VARS = [
  "OMP_NUM_THREADS",
  "MKL_NUM_THREADS",
  "OPENBLAS_NUM_THREADS",
  "NUMEXPR_NUM_THREADS",
  "VECLIB_MAXIMUM_THREADS",
  "RAYON_NUM_THREADS",
  "GOMAXPROCS",
] as const;

export interface LinuxLaunchDeps {
  platform?: string;
  /** Reads a file as text; null when absent. Default: the real file system. */
  readFile?: (path: string) => string | null;
  /** The machine's CPU count, the fallback bound. */
  cpus?: number;
  /** The shell the agent would otherwise use. Default: `SHELL` of this process, else /bin/sh. */
  shell?: string;
  /** Where the wrapper script goes. Default: `<fleet home>/linux-oom`. */
  dir?: string;
  /** Writes the wrapper. Default: the real file system. */
  writeScript?: (path: string, text: string) => void;
}

function realRead(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The CPU quota as a whole number of CPUs (at least 1), or null when there is none. */
export function cpuQuota(
  readFile: (path: string) => string | null = realRead,
): number | null {
  const v2 = readFile("/sys/fs/cgroup/cpu.max");
  if (v2 !== null) {
    const [q, p] = v2.trim().split(/\s+/);
    if (q !== undefined && q !== "max" && p !== undefined) {
      const quota = Number(q);
      const period = Number(p);
      if (quota > 0 && period > 0)
        return Math.max(1, Math.ceil(quota / period));
    }
    return null;
  }
  const q1 = readFile("/sys/fs/cgroup/cpu/cpu.cfs_quota_us");
  const p1 = readFile("/sys/fs/cgroup/cpu/cpu.cfs_period_us");
  if (q1 !== null && p1 !== null) {
    const quota = Number(q1.trim());
    const period = Number(p1.trim());
    if (quota > 0 && period > 0) return Math.max(1, Math.ceil(quota / period));
  }
  return null;
}

/** The wrapper's text: raise this process's score, then become the real shell. */
export function wrapperScript(shell: string): string {
  const q = `'${shell.replace(/'/g, `'\''`)}'`;
  return `#!/bin/sh\n# FleetCommand: commands are killed before the agent program when memory runs out.\necho ${COMMAND_OOM_SCORE} > /proc/self/oom_score_adj 2>/dev/null\nexec ${q} "$@"\n`;
}

/** The environment a Linux Sector's agent starts with; empty on every other platform. */
export function linuxLaunchEnv(
  d: LinuxLaunchDeps = {},
): Record<string, string> {
  if ((d.platform ?? process.platform) !== "linux") return {};
  const env: Record<string, string> = {};
  const quota = cpuQuota(d.readFile ?? realRead);
  if (quota !== null) {
    const bound = d.cpus === undefined ? quota : Math.min(quota, d.cpus);
    for (const name of THREAD_VARS) env[name] = String(bound);
  }
  const dir = d.dir ?? join(getFleetHome(), "linux-oom");
  const current = d.shell ?? process.env.SHELL ?? "/bin/sh";
  // Already our wrapper (a nested launch): keep it, never wrap twice.
  if (current.startsWith(`${dir}/`)) return { ...env, SHELL: current };
  const path = join(dir, "shell");
  try {
    if (d.writeScript !== undefined)
      d.writeScript(path, wrapperScript(current));
    else {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, wrapperScript(current));
      chmodSync(path, 0o755);
    }
    env.SHELL = path;
  } catch {
    // No wrapper, no kill order; the thread variables still apply.
  }
  return env;
}
