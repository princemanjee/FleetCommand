// Task P10.SS1.SH1.T100: an install into a throwaway home changes nothing outside it.
//
// Proving a release in a throwaway home (fresh HOME, FLEET_HOME, HERDR_APP_HOME, HC_SESSION) still reached two
// settings that belong to the whole user account, not to a home folder: on the Mac, `install`/`upgrade`
// re-pointed the user's launchd job com.fleetcommand.watcher at the throwaway copy (launchd labels are per user),
// and on Windows `upgrade --to` added its folder to the real User PATH (HKCU\Environment). The Windows Run key
// and the Linux systemd user manager are per account too.
//
// An install is the real one unless one of these says otherwise; then those settings are left as they are:
//   FLEET_HOME names a folder other than the one this account uses with no FLEET_HOME set
//   HOME (macOS, Linux) is not the account's own home folder, as the system's user directory records it
//   FLEETCTL_NO_AUTOSTART is set (no watcher login item) or FLEETCTL_NO_PATH_EDIT=1 (no Windows PATH edit)
// Pure apart from `realAccountHome`, which asks the system and is replaced in tests.
import { spawnSync } from "node:child_process";
import { getFleetHome } from "./fleet-home.ts";

export type Platform = "darwin" | "win32" | "linux";

export interface ScopeInput {
  platform: Platform;
  env: Record<string, string | undefined>;
  /** The account's own home folder from the system's user directory; undefined when it cannot be read. */
  accountHome: () => string | undefined;
  /** The fleet home this account uses when FLEET_HOME is not set. */
  defaultFleetHome: () => string;
  /** The fleet home in use (FLEET_HOME resolved). */
  fleetHome: () => string;
}

function fold(path: string, platform: Platform): string {
  const t = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return platform === "linux" ? t : t.toLowerCase();
}

/**
 * Why this install is a throwaway one whose user-wide settings must stay untouched, or undefined when it
 * is the real install. The reason reads after "left as it is: ".
 */
export function throwawayReason(o: ScopeInput): string | undefined {
  const fleetHomeVar = o.env.FLEET_HOME;
  if (fleetHomeVar !== undefined && fleetHomeVar.trim() !== "") {
    const used = o.fleetHome();
    if (fold(used, o.platform) !== fold(o.defaultFleetHome(), o.platform))
      return `FLEET_HOME is ${used}, not this account's own fleet home`;
  }
  if (o.platform !== "win32") {
    const home = o.env.HOME;
    if (home !== undefined && home.trim() !== "") {
      const own = o.accountHome();
      if (own !== undefined && fold(home, o.platform) !== fold(own, o.platform))
        return `HOME is ${home}, not this account's own home ${own}`;
    }
  }
  return undefined;
}

/** The account's home folder as the system records it (never $HOME): dscl on macOS, getent on Linux. */
export function realAccountHome(platform: Platform): string | undefined {
  const run = (cmd: string, args: string[]): string | undefined => {
    try {
      const r = spawnSync(cmd, args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: 10_000,
      });
      return r.status === 0 ? (r.stdout ?? "").trim() : undefined;
    } catch {
      return undefined;
    }
  };
  const uid = process.getuid?.();
  if (uid === undefined) return undefined;
  if (platform === "darwin") {
    const name = run("id", ["-un"]);
    if (name === undefined || name === "") return undefined;
    const out = run("dscl", [
      ".",
      "-read",
      `/Users/${name}`,
      "NFSHomeDirectory",
    ]);
    const m =
      out === undefined ? null : /NFSHomeDirectory:\s*(\S.*)$/m.exec(out);
    return m?.[1]?.trim();
  }
  if (platform === "linux") {
    const line = run("getent", ["passwd", String(uid)]);
    const home = line?.split(":")[5];
    return home === undefined || home === "" ? undefined : home;
  }
  return undefined;
}

/** throwawayReason for this process: the real fleet home rules and the system's user directory. */
export function realThrowawayReason(
  platform: Platform,
  env: Record<string, string | undefined>,
): string | undefined {
  return throwawayReason({
    platform,
    env,
    accountHome: () => realAccountHome(platform),
    defaultFleetHome: () =>
      getFleetHome({ env: { ...env, FLEET_HOME: undefined } }),
    fleetHome: () => getFleetHome({ env }),
  });
}

/**
 * The watcher login item step of install and upgrade: put it in place with `enable` for the real install,
 * and leave it as it is for a throwaway one (`enable` is never called). Returns the line to print, if any.
 */
export async function watcherLoginItemStep(o: {
  throwaway: () => string | undefined;
  program: string | undefined;
  enable: (program: string) => Promise<{ line: string }>;
}): Promise<string | undefined> {
  const reason = o.throwaway();
  if (reason !== undefined)
    return `watcher autostart: left as it is (${reason}); a throwaway install changes no login item`;
  if (o.program === undefined) return undefined;
  return (await o.enable(o.program)).line;
}
