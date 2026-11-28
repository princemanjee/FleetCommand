// Duplicate clones of a registered spacedock (plan task P9.SS1.SH2.T6). A spacedock is the one
// registered folder of a project on this machine; any other clone of the same remote found
// nearby is a stray. This module only finds and reports: it never moves or deletes a clone,
// and removing one needs the owner's word each time. Linked worktrees (berths) have a `.git`
// file, not a folder, so they are never taken for clones. Every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { projectsRoot } from "./portable-path.ts";

/** Folders the scan never goes into. */
const SKIP = new Set(["node_modules", ".git", ".fleet", "dist", "target"]);
/** How far below a scan root the scan looks for clones. */
export const CLONE_SCAN_DEPTH = 3;
/** How far the wider roots (the registered folder's ancestors, the usual code folders) are scanned. */
export const WIDE_SCAN_DEPTH = 2;
/** The usual places a person keeps code, under the home folder. */
const CODE_FOLDERS = [
  "code",
  "Code",
  "GitHub",
  "Github",
  "Code/GitHub",
  "Code/Github",
  "Documents/GitHub",
  "Documents/Github",
  "source",
  "src",
  "dev",
  "projects",
  "repos",
];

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
  // A clone keeps its remotes in .git/config; reading it starts no program, which keeps a scan cheap.
  try {
    const configPath = joinPath(
      { platform: process.platform as Platform },
      dir,
      ".git",
      "config",
    );
    const text = readFileSync(configPath, "utf8");
    let inOrigin = false;
    for (const line of text.split(String.fromCharCode(10))) {
      const t = line.trim();
      if (t.startsWith("[")) inOrigin = /^\[remote\s+"origin"\]$/i.test(t);
      else if (inOrigin) {
        const m = /^url\s*=\s*(.+)$/i.exec(t);
        if (m !== null) return normalizeRemote(m[1] as string);
      }
    }
    return "";
  } catch {
    // not a plain clone folder: ask git
  }
  const r = spawnSync("git", ["config", "--get", "remote.origin.url"], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
  });
  return r.status === 0 ? normalizeRemote(r.stdout) : "";
}

/** True when `dir` is a standalone git clone root (linked worktrees have a `.git` file, never a folder). */
export function isCloneRoot(
  dir: string,
  p: { platform: Platform } = { platform: process.platform as Platform },
): boolean {
  try {
    return statSync(joinPath(p, dir, ".git")).isDirectory();
  } catch {
    return false;
  }
}

function key(path: string, platform: Platform): string {
  const n = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "linux" ? n : n.toLowerCase();
}

/** The folder's real name as the disk stores it (links followed, letter case fixed); the name given when it cannot be read. */
function realOf(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** True when `a` and `b` name the same folder on `platform` (case-folded on Windows/macOS, symlinks resolved). */
export function sameFolder(
  a: string,
  b: string,
  platform: Platform = process.platform as Platform,
): boolean {
  if (key(a, platform) === key(b, platform)) return true;
  return key(realOf(a), platform) === key(realOf(b), platform);
}

export interface FindClonesOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  /** Folders to scan; default: the registered folder's parent, projects folder, ancestors, code folders and FLEET_CLONE_ROOTS. */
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
  const home = o.home ?? homedir();
  const up = (d: string, n: number): string => {
    let x = d;
    for (let i = 0; i < n; i++) x = joinPath(p, x, "..");
    return x;
  };
  const projRoot = projectsRoot({
    platform,
    home: o.home,
    ...(o.fleetHome !== undefined ? { fleetHome: o.fleetHome } : {}),
  });
  // The registered folder's parent (and configured projects folder) go deepest; ancestors
  // (so a clone beside the projects folder is found) and the usual code folders get a shallow look.
  const deepRoots = [up(reg, 1), ...(projRoot !== null ? [projRoot] : [])];
  const wide = [
    up(reg, 2),
    up(reg, 3),
    ...CODE_FOLDERS.map((f) => joinPath(p, home, f)),
    ...extra.map((e) => normalizePath(e, p)),
  ];
  const plan: Array<[string, number]> =
    o.roots !== undefined
      ? o.roots.map((r): [string, number] => [r, CLONE_SCAN_DEPTH])
      : [
          ...deepRoots.map((r): [string, number] => [r, CLONE_SCAN_DEPTH]),
          ...wide.map((r): [string, number] => [r, WIDE_SCAN_DEPTH]),
        ];
  const regKey = key(reg, platform);
  const regReal = key(realOf(reg), platform);
  const seen = new Set<string>();
  const strays: string[] = [];
  const walk = (dir: string, depth: number, max: number): void => {
    const k = key(dir, platform);
    // The same folder reached by two spellings (a symlink, or a different letter case on a
    // case-insensitive disk such as the Mac's) is looked at once.
    const real = key(realOf(dir), platform);
    if (seen.has(real)) return;
    seen.add(real);
    const isReg =
      k === regKey ||
      k.startsWith(`${regKey}/`) ||
      real === regReal ||
      real.startsWith(`${regReal}/`);
    if (!isReg && isCloneRoot(dir, p)) {
      if (remoteOf(dir) === remote) strays.push(dir);
    }
    if (depth >= max || k === regKey || real === regReal) return;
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
        if (statSync(child).isDirectory()) walk(child, depth + 1, max);
      } catch {
        // unreadable: not a clone we can report
      }
    }
  };
  // The system temp folder holds throwaway folders, never a project's second home: skip it as an ancestor.
  const temp = key(tmpdir(), platform);
  const tempReal = key(realOf(tmpdir()), platform);
  for (const [r, max] of plan) {
    const rk = key(r, platform);
    const rr = key(realOf(r), platform);
    if (existsSync(r) && rk !== temp && rr !== tempReal) walk(r, 0, max);
  }
  return strays;
}

/**
 * The project's home, `<projects folder>/<name>`, when it is a clone of the same project as
 * `root` and is not `root` itself; null when no projects folder is set, `root` is the home, or
 * the home holds no clone of the project. A project is worked from its home, never from a copy.
 */
export function homeElsewhere(
  root: string,
  name: string,
  o: { platform?: Platform; home?: string; fleetHome?: string } = {},
): string | null {
  const platform = o.platform ?? (process.platform as Platform);
  const base = projectsRoot({
    platform,
    home: o.home,
    ...(o.fleetHome !== undefined ? { fleetHome: o.fleetHome } : {}),
  });
  if (base === null) return null;
  const home = joinPath({ platform }, base, name);
  if (key(home, platform) === key(root, platform)) return null;
  if (key(realOf(home), platform) === key(realOf(root), platform)) return null;
  if (!isCloneRoot(home, { platform })) return null;
  const remote = remoteOf(root);
  return remote !== "" && remoteOf(home) === remote ? home : null;
}

/** The report line for one stray clone; a stray at the project's home is named as the home. */
export function strayLine(
  name: string,
  stray: string,
  registered: string,
  home: string | null = null,
  platform: Platform = process.platform as Platform,
): string {
  if (home !== null && sameFolder(home, stray, platform))
    return `${stray} is the home of ${name}; the registered copy ${registered} is out of its home: run fleetctl consolidate to move it (nothing was removed)`;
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
  if (list.some((s) => sameFolder(s.path, main, platform))) return null;
  const match = list.find((s) => s.exists && remoteOf(s.path) === remote);
  return match === undefined ? null : { name: match.name, path: match.path };
}

// ---------------------------------------------------------------------------
// the cached stray list the screens read

export interface StrayCacheEntry {
  remote: string;
  strays: string[];
  at: string;
}

function strayCacheFile(o: FindClonesOptions & { fleetHome?: string }): string {
  return joinPath(
    { platform: process.platform as Platform },
    getFleetHome({
      platform: o.platform,
      home: o.home,
      env: o.env,
      fleetHome: o.fleetHome,
    }),
    "strays.json",
  );
}

/** What the last scan found, by spacedock path; empty when none ran. Reads one file, starts nothing. */
export function readStrayCache(
  o: FindClonesOptions & { fleetHome?: string } = {},
): Record<string, StrayCacheEntry> {
  try {
    const v = JSON.parse(readFileSync(strayCacheFile(o), "utf8"));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * Cached remote and live strays for one spacedock path. Matches paths case-insensitively on
 * Windows/macOS and drops stray folders that have since been removed from disk (starts no program).
 */
export function cachedStraysFor(
  cache: Record<string, StrayCacheEntry>,
  spacedockPath: string,
  platform: Platform = process.platform as Platform,
): { remote: string; strays: string[] } {
  const direct = cache[spacedockPath];
  const entry =
    direct ??
    Object.entries(cache).find(([p]) =>
      sameFolder(p, spacedockPath, platform),
    )?.[1];
  if (entry === undefined) return { remote: "", strays: [] };
  const p = { platform };
  const live = (Array.isArray(entry.strays) ? entry.strays : []).filter(
    (s) =>
      typeof s === "string" &&
      !sameFolder(s, spacedockPath, platform) &&
      isCloneRoot(s, p),
  );
  return {
    remote: typeof entry.remote === "string" ? entry.remote : "",
    strays: live,
  };
}

/** Remember one spacedock's scan result for the screens. */
export function recordStrays(
  root: string,
  remote: string,
  strays: string[],
  o: FindClonesOptions & { fleetHome?: string } = {},
): void {
  const all = readStrayCache(o);
  all[root] = { remote, strays, at: new Date().toISOString() };
  try {
    writeFileSync(
      strayCacheFile(o),
      `${JSON.stringify(all, null, 2)}
`,
    );
  } catch {
    // the cache only saves the screens a scan; without it they show no strays
  }
}

/** Scan every existing registered spacedock for stray clones and update the cache. Reads disk only (no git spawns for plain clones). */
export function scanAllSpacedockStrays(
  o: FindClonesOptions & { fleetHome?: string } = {},
): Array<{ name: string; path: string; remote: string; strays: string[] }> {
  const results: Array<{
    name: string;
    path: string;
    remote: string;
    strays: string[];
  }> = [];
  for (const s of listSpacedocks({
    platform: o.platform,
    home: o.home,
    env: o.env,
    fleetHome: o.fleetHome,
  })) {
    if (!s.exists) continue;
    const remote = remoteOf(s.path);
    const strays = remote === "" ? [] : findStrayClones(s.path, o);
    recordStrays(s.path, remote, strays, o);
    results.push({ name: s.name, path: s.path, remote, strays });
  }
  return results;
}
