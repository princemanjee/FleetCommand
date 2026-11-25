// Duplicate clones of a registered spacedock (plan task P9.SS1.SH2.T6). A spacedock is the one
// registered folder of a project on this machine; any other clone of the same remote found
// nearby is a stray. This module only finds and reports: it never moves or deletes a clone,
// and removing one needs the owner's word each time. Linked worktrees (berths) have a `.git`
// file, not a folder, so they are never taken for clones. Every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { listSpacedocks } from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";

/** Folders the scan never goes into. */
const SKIP = new Set(["node_modules", ".git", ".fleet", "dist", "target"]);
/** How far below a scan root the scan looks for clones. */
export const CLONE_SCAN_DEPTH = 3;
/** Extra folders to scan, separated by the platform's path delimiter. */
export const CLONE_ROOTS_ENV = "FLEET_CLONE_ROOTS";

/** A remote URL in one comparable form: `host/owner/repo`, lower case, no `.git`, no scheme. */
export function normalizeRemote(url: string): string {
  let u = url.trim();
  if (u === "") return "";
  u = u.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "");
  u = u.replace(/^([^/:]+):(?!\d+\/)/, "$1/");
  u = u.replace(/\/+$/, "").replace(/\.git$/i, "");
  return u.toLowerCase();
}

/** The normalized `origin` remote of the clone at `dir`; "" when it has none or git fails. */
export function remoteOf(dir: string): string {
  const r = spawnSync("git", ["config", "--get", "remote.origin.url"], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
  });
  return r.status === 0 ? normalizeRemote(r.stdout) : "";
}

function isCloneRoot(dir: string, p: { platform: Platform }): boolean {
  try {
    return statSync(joinPath(p, dir, ".git")).isDirectory();
  } catch {
    return false;
  }
}

function key(path: string, platform: Platform): string {
  const n = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? n.toLowerCase() : n;
}

export interface FindClonesOptions {
  platform?: Platform;
  home?: string;
  /** Folders to scan; default: the registered folder's parent plus FLEET_CLONE_ROOTS. */
  roots?: string[];
  env?: Record<string, string | undefined>;
}

/**
 * Every other clone of the same remote as the clone at `registered`, outside it: its strays.
 * Empty when the registered folder has no remote to compare by.
 */
export function findStrayClones(
  registered: string,
  o: FindClonesOptions = {},
): string[] {
  const platform = o.platform ?? (process.platform as Platform);
  const p = { platform, home: o.home };
  const reg = normalizePath(registered, p);
  const remote = remoteOf(reg);
  if (remote === "") return [];
  const env = o.env ?? process.env;
  const extra = (env[CLONE_ROOTS_ENV] ?? "")
    .split(platform === "win32" ? ";" : ":")
    .filter((s) => s.trim() !== "");
  const roots = (
    o.roots ?? [
      joinPath(p, reg, ".."),
      ...extra.map((e) => normalizePath(e, p)),
    ]
  ).filter((r) => existsSync(r));
  const regKey = key(reg, platform);
  const seen = new Set<string>();
  const strays: string[] = [];
  const walk = (dir: string, depth: number): void => {
    const k = key(dir, platform);
    if (seen.has(k)) return;
    seen.add(k);
    if (k !== regKey && !k.startsWith(`${regKey}/`) && isCloneRoot(dir, p)) {
      if (remoteOf(dir) === remote) strays.push(dir);
    }
    if (depth >= CLONE_SCAN_DEPTH || k === regKey) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (SKIP.has(n) || n.startsWith(".")) continue;
      const child = joinPath(p, dir, n);
      try {
        if (statSync(child).isDirectory()) walk(child, depth + 1);
      } catch {
        // unreadable: not a clone we can report
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return strays;
}

/** The report line for one stray clone. */
export function strayLine(
  name: string,
  stray: string,
  registered: string,
): string {
  return `stray clone of ${name}: ${stray} (the registered copy is ${registered}; nothing was removed, and removing a clone needs the owner's word)`;
}

/** The main checkout folder of the repository containing `dir` (a berth gives its spacedock); null outside a repository. */
export function mainCheckoutOf(
  dir: string,
  o: { platform?: Platform; home?: string } = {},
): string | null {
  const platform = o.platform ?? (process.platform as Platform);
  const r = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: dir, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  if (common === "") return null;
  return normalizePath(joinPath({ platform, home: o.home }, common, ".."), {
    platform,
    home: o.home,
  });
}

export interface RegisteredCopy {
  name: string;
  path: string;
}

/**
 * The registered spacedock that `checkout` is a clone of without being it: same remote, other
 * folder. Null when the checkout is the registered one, has no remote, or matches nothing.
 */
export function registeredCopyElsewhere(
  checkout: string,
  o: FindClonesOptions & { fleetHome?: string } = {},
): RegisteredCopy | null {
  const platform = o.platform ?? (process.platform as Platform);
  const main = mainCheckoutOf(checkout, o);
  if (main === null) return null;
  const remote = remoteOf(main);
  if (remote === "") return null;
  const list = listSpacedocks({
    platform,
    home: o.home,
    env: o.env,
    fleetHome: o.fleetHome,
  });
  if (list.some((s) => key(s.path, platform) === key(main, platform)))
    return null;
  const match = list.find((s) => s.exists && remoteOf(s.path) === remote);
  return match === undefined ? null : { name: match.name, path: match.path };
}
