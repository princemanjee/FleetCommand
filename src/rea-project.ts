// The standing "REA" project (REA ticket 03): the home of a REA task (Assimilation) that serves
// no project. It is a small git repository in the fleet home (`<fleet home>/REA`), created and commissioned the
// first time a REA task needs it, on the machine that runs the task, and reused after that.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { commission } from "./commission.ts";
import { assertRegistryReadable, getFleetHome } from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";

export const REA_PROJECT_NAME = "REA";

export interface ReaProjectOptions {
  platform?: Platform;
  home?: string;
}

/**
 * Where the standing REA project lives: `<fleet home>/REA`. FleetCommand never makes a
 * `projects` folder; a REA project made by an older build at `<fleet home>/projects/REA` is
 * still used where it is.
 */
export function reaProjectPath(o: ReaProjectOptions = {}): string {
  const platform = o.platform ?? (process.platform as Platform);
  const p = { platform, home: o.home };
  const fleetHome = getFleetHome({ platform, home: o.home });
  const legacy = joinPath(p, fleetHome, "projects", REA_PROJECT_NAME);
  if (existsSync(joinPath(p, legacy, ".git"))) return legacy;
  return joinPath(p, fleetHome, REA_PROJECT_NAME);
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0)
    throw new Error(
      `git ${args.join(" ")} failed in the REA project: ${r.error?.message ?? r.stderr.trim()}`,
    );
}

/** Make and commission the standing REA project if it is not there yet; returns its folder. */
export function ensureReaProject(o: ReaProjectOptions = {}): string {
  const dir = reaProjectPath(o);
  assertRegistryReadable(getFleetHome({ home: o.home }));
  if (
    !existsSync(
      joinPath(
        {
          platform: o.platform ?? (process.platform as Platform),
          home: o.home,
        },
        dir,
        ".git",
      ),
    )
  ) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, [
      "-c",
      "user.name=FleetCommand",
      "-c",
      "user.email=fleetcommand@localhost.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "The standing REA project",
    ]);
  }
  commission(dir, { platform: o.platform, home: o.home });
  return dir;
}
