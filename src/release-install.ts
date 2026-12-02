// A release install (decision D24): fleetctl put in place by `new-machine.sh --download` or
// `new-machine.ps1 -Download`, with no source checkout. `bun run upgrade` needs a checkout, so
// what doctor tells such a user to do must name the download script instead.
// Standard library only.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { joinPath, type Platform } from "./paths.ts";
import { selfCommand } from "./self-command.ts";

export interface ReleaseInstallOptions {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
}

/**
 * Where the download scripts keep the unpacked release: `~/.local/share/fleetcommand/release`
 * on a Mac, `%LOCALAPPDATA%\Programs\fleetctl-release` on Windows.
 */
export function releaseFolder(o: ReleaseInstallOptions = {}): string {
  const platform = o.platform ?? (process.platform as Platform);
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  if (platform === "win32") {
    const local =
      env.LOCALAPPDATA ??
      joinPath({ platform, home }, home, "AppData", "Local");
    return joinPath({ platform, home }, local, "Programs", "fleetctl-release");
  }
  return joinPath(
    { platform, home },
    home,
    ".local",
    "share",
    "fleetcommand",
    "release",
  );
}

/** Where the download scripts put fleetctl itself. */
export function releaseBinFolder(o: ReleaseInstallOptions = {}): string {
  const platform = o.platform ?? (process.platform as Platform);
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  if (platform === "win32") {
    const local =
      env.LOCALAPPDATA ??
      joinPath({ platform, home }, home, "AppData", "Local");
    return joinPath({ platform, home }, local, "Programs", "fleetctl");
  }
  return joinPath({ platform, home }, home, ".local", "bin");
}

/**
 * Whether this fleetctl is a release install: a compiled build (not `bun src/cli.ts` from a
 * checkout) on a machine where a download script left its release folder.
 */
export function isReleaseInstall(
  o: ReleaseInstallOptions & {
    exists?: (path: string) => boolean;
    fromSource?: boolean;
  } = {},
): boolean {
  const fromSource = o.fromSource ?? selfCommand().length > 1;
  if (fromSource) return false;
  return (o.exists ?? existsSync)(releaseFolder(o));
}

/** The command that installs the latest release again, for this platform. */
export function releaseUpgradeCommand(platform: Platform): string {
  return platform === "win32"
    ? "powershell -ExecutionPolicy Bypass -File new-machine.ps1 -Download"
    : "zsh new-machine.sh --download";
}
