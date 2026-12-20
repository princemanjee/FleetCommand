// Task P10.SS1.SH1.T167: `bun run upgrade` compiled before installing dependencies, so a dependency
// a landed branch added (quickjs-emscripten-core) failed the build with "Could not resolve" and the
// machine kept its older build. The upgrade now installs from the lockfile first; with nothing new
// it is a quick no-op, so it runs every time rather than guessing whether bun.lock changed.

import { spawnSync } from "node:child_process";

export type InstallResult = { ok: true } | { ok: false; reason: string };

/** Runs a program in a folder, inheriting output; returns its exit code. */
export type InstallRunner = (
  cmd: string,
  args: string[],
  cwd: string,
) => number;

const realRunner: InstallRunner = (cmd, args, cwd) =>
  spawnSync(cmd, args, { cwd, stdio: "inherit", windowsHide: true }).status ??
  1;

/** Runs `bun install --frozen-lockfile` in `cwd`. */
export function installDependencies(
  cwd: string,
  bun: string = process.execPath,
  run: InstallRunner = realRunner,
): InstallResult {
  const code = run(bun, ["install", "--frozen-lockfile"], cwd);
  return code === 0
    ? { ok: true }
    : {
        ok: false,
        reason: `bun install --frozen-lockfile failed in ${cwd} (exit ${code}); run bun install there and commit bun.lock if it changed`,
      };
}
