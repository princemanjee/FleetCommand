// The POSIX shell a test runs shell lines with. On Windows `sh` is often not on PATH: not in a PowerShell
// session, and not over ssh, where the merge check runs on the ROG (task P30.SS1.SH1.T79). Git for Windows
// ships one beside git, so it is found through git; its `bin\sh.exe` puts Git's own tools (tar, grep,
// mkdir) on the PATH of what it runs.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export function findSh(): string {
  if (process.platform !== "win32") return "sh";
  const onPath = spawnSync("where", ["sh"], { encoding: "utf8" });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0] as string;
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  const root = resolve(String(exec.stdout ?? "").trim(), "..", "..", "..");
  for (const rel of [
    ["bin", "sh.exe"],
    ["usr", "bin", "sh.exe"],
  ]) {
    const candidate = join(root, ...rel);
    if (existsSync(candidate)) return candidate;
  }
  return "sh";
}
