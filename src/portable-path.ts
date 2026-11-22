// Portable paths: one way to name a folder that reads the same on every machine.
//
// Each machine's fleet may name one projects folder (`projects_root` in the fleet home's
// settings.json, set with `fleetctl fleet root <path>`). A folder under it is written `~/<rest>`
// with forward slashes, so `W:\Code\Github\Firstmate\Projects\REA` on one machine and
// `/Users/me/Documents/GitHub/firstmate/projects/REA` on another are both `~/REA`. With no
// projects folder set, `~` is the home folder. A folder outside both keeps its full path.
// A portable path given to a command (`--root ~/REA`) is turned back into this machine's own.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import { normalizePath, type Platform, toForwardSlashes } from "./paths.ts";

export interface PortableOptions {
  platform?: Platform;
  /** The home folder; default: this user's. */
  home?: string;
  /** The projects folder; default: the fleet's setting. `null` means none is set. */
  root?: string | null;
  /** The fleet home to read the setting from. */
  fleetHome?: string;
  exists?: (path: string) => boolean;
}

const plat = (o: PortableOptions): Platform =>
  o.platform ?? (process.platform as Platform);
const homeOf = (o: PortableOptions): string => o.home ?? homedir();

/** This fleet's projects folder, normalised, or null when none is set. */
export function projectsRoot(o: PortableOptions = {}): string | null {
  if (o.root !== undefined) {
    if (o.root === null || o.root.trim() === "") return null;
    return normalizePath(o.root, { platform: plat(o), home: homeOf(o) });
  }
  let fleetHome: string;
  try {
    fleetHome = o.fleetHome ?? getFleetHome({ home: o.home });
  } catch {
    return null;
  }
  const root = readFleetSettings(fleetHome)?.projects_root;
  if (root === undefined || root.trim() === "") return null;
  return normalizePath(root, { platform: plat(o), home: homeOf(o) });
}

/** Folder names differ only by case on Windows and macOS; they are the same folder there. */
const fold = (s: string, platform: Platform): string =>
  platform === "linux" ? s : s.toLowerCase();

/** `path` relative to `base` with forward slashes ("" when equal), or null when it is not inside. */
function inside(path: string, base: string, platform: Platform): string | null {
  const a = toForwardSlashes(path).replace(/\/+$/, "");
  const b = toForwardSlashes(base).replace(/\/+$/, "");
  if (b === "") return null;
  if (fold(a, platform) === fold(b, platform)) return "";
  if (fold(a, platform).startsWith(`${fold(b, platform)}/`))
    return a.slice(b.length + 1);
  return null;
}

/** The portable form of a folder on this machine. */
export function toPortable(path: string, o: PortableOptions = {}): string {
  const platform = plat(o);
  if (path.trim() === "") return "";
  const abs = normalizePath(path, { platform, home: homeOf(o) });
  const base = projectsRoot(o) ?? homeOf(o);
  const rest = inside(abs, base, platform);
  if (rest === null) return toForwardSlashes(abs);
  return rest === "" ? "~" : `~/${rest}`;
}

/**
 * This machine's own path for what a command was given. A `~` path means the projects folder
 * when one is set. A shell may already have turned `~` into the home folder, so a path under
 * the home folder that does not exist is also tried under the projects folder.
 */
export function fromPortable(input: string, o: PortableOptions = {}): string {
  const platform = plat(o);
  const home = homeOf(o);
  const exists = o.exists ?? existsSync;
  const text = input.trim();
  const root = projectsRoot(o);
  const tilde =
    text === "~" ||
    text.startsWith("~/") ||
    (platform === "win32" && text.startsWith("~\\"));
  if (root === null) return normalizePath(input, { platform, home });
  if (tilde) {
    const underRoot = normalizePath(input, { platform, home: root });
    const underHome = normalizePath(input, { platform, home });
    return exists(underRoot) || !exists(underHome) ? underRoot : underHome;
  }
  const abs = normalizePath(input, { platform, home });
  if (exists(abs)) return abs;
  const rest = inside(abs, home, platform);
  if (rest === null || rest === "") return abs;
  const underRoot = normalizePath(`~/${rest}`, { platform, home: root });
  return exists(underRoot) ? underRoot : abs;
}
