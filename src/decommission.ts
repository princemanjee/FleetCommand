// `fleetctl decommission [path] [--force] [--remove-plan]` (plan task 37): take a spacedock out
// of service. It removes the berths (worktrees and their git records, with the Windows long-path
// fallback), the spacedock's entry in the fleet home registry and its mirror folder, and nothing
// else: the repository, its files and its branches stay as they are. The `.fleet/` silo (plan,
// ledger, chat file, retros) stays too, with its exclude entry so git never sees it; both go
// only with `--remove-plan`. It refuses to remove anything while a berth holds uncommitted
// changes or commits not merged into the default branch, unless `--force` is given. It works
// after a `git clean` already took the `.fleet/` folder. Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  BERTH_BRANCH_PREFIX,
  berthRootOf,
  berthTaskOfWorktree,
  defaultBase,
  isClean,
  listWorktrees,
  removeWorktree,
} from "./berth.ts";
import { EXCLUDE_ENTRY, removeExcludeEntry, SILO_DIR } from "./commission.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  isInTempFolder,
  readSpacedockRegistry,
  registryKey,
  spacedockMirrorDir,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";

export class DecommissionError extends Error {}

export interface DecommissionOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  /** Remove berths that still hold uncommitted or unmerged work. */
  force?: boolean;
  /** Also delete `.fleet/` (plan, ledger, chat file, retros) and its exclude entry. */
  removePlan?: boolean;
  /** Folders counted as temporary by `spacedock rm --force` (default: the system's). */
  tempRoots?: string[];
}

export interface DecommissionResult {
  /** The spacedock that was decommissioned (the worktree the user pointed at), native path. */
  root: string;
  /** One line for each thing removed. */
  removed: string[];
}

interface GitOut {
  ok: boolean;
  out: string;
  err: string;
}

function git(cwd: string, args: string[]): GitOut {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error) return { ok: false, out: "", err: r.error.message };
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}

/** The worktree the user pointed at, and the main worktree the spacedock's data is keyed by. */
function rootsOf(
  target: string,
  platform: Platform,
  home?: string,
): { root: string; mainRoot: string } {
  const p = { platform, home };
  const start = normalizePath(target, p);
  if (!existsSync(start) || !statSync(start).isDirectory())
    throw new DecommissionError(`not a folder: ${target}`);
  const r = git(start, ["rev-parse", "--show-toplevel"]);
  if (!r.ok || r.out === "")
    throw new DecommissionError(`not inside a git repository: ${target}`);
  const root = normalizePath(r.out, p);
  // The worktree listing is only needed to find the main worktree; without it, the top level stands.
  let main: { path: string } | undefined;
  try {
    main = listWorktrees(root, { platform, home })[0];
  } catch {
    main = undefined;
  }
  return { root, mainRoot: main !== undefined ? main.path : root };
}

/** One berth of the spacedock, with the state that decides whether it may be removed. */
interface BerthToGo {
  task: string;
  path: string;
  /** The folder is gone (a `git clean` already took it); only git's record remains. */
  folderGone: boolean;
  /** Uncommitted changes in the working tree, when the folder still exists. */
  dirty: boolean;
  /** Commits on the berth branch that the default branch does not have. */
  unmerged: number;
}

function branchRefExists(root: string, ref: string): boolean {
  return git(root, ["show-ref", "--verify", "--quiet", ref]).ok;
}

function countUnmerged(root: string, baseRef: string, branch: string): number {
  const r = git(root, ["rev-list", "--count", `${baseRef}..${branch}`]);
  if (!r.ok)
    throw new DecommissionError(
      `git rev-list failed for ${branch}: ${r.err || "no output"}`,
    );
  const n = Number(r.out);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** The berths of the spacedock and what each one still holds, in task order. */
function berthsToGo(mainRoot: string, o: DecommissionOptions): BerthToGo[] {
  const platform = o.platform ?? (process.platform as Platform);
  const worktrees = listWorktrees(mainRoot, { platform, home: o.home });
  const berthRoot = berthRootOf(mainRoot, platform, o.home);
  const out: BerthToGo[] = [];
  let baseRef: string | null = null;
  for (const w of worktrees) {
    const task = berthTaskOfWorktree(w.path, berthRoot, platform);
    if (task === null) continue;
    const folderGone = !existsSync(w.path);
    const branch = `${BERTH_BRANCH_PREFIX}${task}`;
    let unmerged = 0;
    if (branchRefExists(mainRoot, `refs/heads/${branch}`)) {
      if (baseRef === null) baseRef = defaultBase(mainRoot);
      unmerged = countUnmerged(mainRoot, baseRef, branch);
    }
    out.push({
      task,
      path: w.path,
      folderGone,
      dirty: !folderGone && !isClean(w.path),
      unmerged,
    });
  }
  return out.sort((a, b) => a.task.localeCompare(b.task));
}

/** A path with its nearest existing ancestor resolved, so a deleted folder still compares equal. */
function resolveLoose(path: string, platform: Platform): string {
  const rest: string[] = [];
  let cur = path;
  for (;;) {
    try {
      const real = realpathSync(cur);
      return rest.reduceRight(
        (a, part) => joinPath({ platform }, a, part),
        real,
      );
    } catch {
      const up = dirname(cur);
      if (up === cur) return path;
      rest.push(basename(cur));
      cur = up;
    }
  }
}

/**
 * Remove the registry entry and the mirror folder of a registered spacedock whose folder is
 * gone (deleted or moved). `target` is the registered path or the name. Returns null when the
 * registry knows no such spacedock.
 */
export function removeMissingSpacedock(
  target: string,
  o: DecommissionOptions = {},
): DecommissionResult | null {
  const platform = o.platform ?? (process.platform as Platform);
  const p = { platform, home: o.home };
  const homeDir = getFleetHome({
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
  });
  assertRegistryReadable(homeDir);
  const entries = readSpacedockRegistry(homeDir);
  const isMissing = (path: string): boolean => {
    try {
      return !(existsSync(path) && statSync(path).isDirectory());
    } catch {
      return true;
    }
  };
  const t = normalizePath(target, p);
  const want = [t, resolveLoose(t, platform)];
  let hits = entries.filter((e) => {
    const n = normalizePath(e.path, p);
    return want.includes(n) || want.includes(resolveLoose(n, platform));
  });
  if (hits.length === 0)
    hits = entries.filter(
      (e) => e.name === target && isMissing(normalizePath(e.path, p)),
    );
  if (hits.length > 1)
    throw new DecommissionError(
      [
        `${target} is ambiguous: name one by its path`,
        ...hits.map((e) => `  ${e.path}`),
      ].join("\n"),
    );
  const hit = hits[0];
  if (hit === undefined) return null;
  const path = normalizePath(hit.path, p);
  // --force also takes a registration whose folder is a temporary folder (a test's or a proof's)
  // and still exists; the folder itself is never touched.
  const tempForced =
    o.force === true && isInTempFolder(path, o.tempRoots) && !isMissing(path);
  if (!isMissing(path) && !tempForced)
    throw new DecommissionError(
      `${path} exists: use fleetctl decommission ${path}${
        o.force === true
          ? " (--force only takes a folder in the temporary folder)"
          : ""
      }`,
    );
  const removed: string[] = [];
  writeSpacedockRegistry(
    homeDir,
    entries.filter((e) => e !== hit),
  );
  removed.push("removed the spacedock from the fleet home registry");
  const mirrorDir = spacedockMirrorDir(path, {
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
  });
  if (existsSync(mirrorDir)) {
    rmSync(mirrorDir, { recursive: true, force: true });
    removed.push("removed the spacedock mirror from the fleet home");
  }
  return { root: path, removed };
}

/**
 * Remove a spacedock. Refuses, removing nothing, while a berth holds uncommitted changes or
 * commits not merged into the default branch, unless `force` is set.
 */
export function decommission(
  target: string,
  o: DecommissionOptions = {},
): DecommissionResult {
  const platform = o.platform ?? (process.platform as Platform);
  const force = o.force === true;
  const p = { platform, home: o.home };
  // Before a berth or the silo goes.
  assertRegistryReadable(
    getFleetHome({ platform, home: o.home, fleetHome: o.fleetHome }),
  );
  // A registered spacedock whose folder is gone is removed from the registry alone.
  if (!existsSync(normalizePath(target, p))) {
    const gone = removeMissingSpacedock(target, o);
    if (gone !== null) return gone;
  }
  const { root, mainRoot } = rootsOf(target, platform, o.home);

  // Check every berth first; a refusal removes nothing.
  const berths = berthsToGo(mainRoot, o);
  const problems: string[] = [];
  for (const b of berths) {
    if (b.dirty) problems.push(`berth cmd-${b.task} has uncommitted changes`);
    if (b.unmerged > 0)
      problems.push(
        `berth cmd-${b.task} has ${b.unmerged} unmerged commit${
          b.unmerged === 1 ? "" : "s"
        } on ${BERTH_BRANCH_PREFIX}${b.task}`,
      );
  }
  if (problems.length > 0 && !force)
    throw new DecommissionError(
      [
        ...problems,
        "commit or merge the work, or use --force to remove it anyway",
      ].join("\n"),
    );

  const removed: string[] = [];

  // The berths: the worktree removal keeps its Windows long-path fallback; the records of
  // folders that are already gone are pruned.
  for (const b of berths) {
    if (!b.folderGone) {
      removeWorktree({ platform, home: o.home, root: mainRoot }, b.path);
      removed.push(`removed berth cmd-${b.task}`);
    } else {
      removed.push(`removed the record of berth cmd-${b.task}`);
    }
  }
  if (berths.some((b) => b.folderGone)) {
    const r = git(mainRoot, ["worktree", "prune"]);
    if (!r.ok)
      throw new DecommissionError(
        `git worktree prune failed: ${r.err || "no output"}`,
      );
  }

  // The silo holds the plan, ledger, chat file and retros: it goes only when asked by name.
  const silo = joinPath(p, root, SILO_DIR);
  if (o.removePlan === true && existsSync(silo)) {
    rmSync(silo, { recursive: true, force: true });
    removed.push(`removed ${SILO_DIR}/`);
  }

  // The exclude entry; every other line of the exclude file stays. The file is shared by all
  // worktrees, so the entry stays while a silo it hides from git is still there.
  const siloKept = [root, mainRoot].some((r) =>
    existsSync(joinPath(p, r, SILO_DIR)),
  );
  if (!siloKept && removeExcludeEntry(root, p) === "removed")
    removed.push(`removed the exclude entry ${EXCLUDE_ENTRY}`);

  // The registry entry and the mirror folder in the fleet home.
  const homeDir = getFleetHome({
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
  });
  const entries = readSpacedockRegistry(homeDir);
  const canonical = new Set([
    normalizePath(root, p),
    normalizePath(mainRoot, p),
  ]);
  // Every entry for the folder goes, whichever symlink or real path it was written by.
  const keys = new Set([registryKey(root, p), registryKey(mainRoot, p)]);
  const kept = entries.filter(
    (e) =>
      !canonical.has(normalizePath(e.path, p)) &&
      !keys.has(registryKey(String(e.path), p)),
  );
  if (kept.length !== entries.length) {
    writeSpacedockRegistry(homeDir, kept);
    removed.push("removed the spacedock from the fleet home registry");
  }
  const mirrorDir = spacedockMirrorDir(mainRoot, {
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
  });
  if (existsSync(mirrorDir)) {
    rmSync(mirrorDir, { recursive: true, force: true });
    removed.push("removed the spacedock mirror from the fleet home");
  }

  return { root, removed };
}

// ---------------------------------------------------------------------------
// Command line

export const DECOMMISSION_USAGE =
  "Usage: fleetctl decommission [path] [--force] [--remove-plan]";

export interface DecommissionCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
}

/** Run one `decommission` invocation; returns the exit code. */
export function runDecommissionCommand(
  args: string[],
  o: DecommissionCommandOptions,
): number {
  const force = args.includes("--force");
  const removePlan = args.includes("--remove-plan");
  const rest = args.filter((a) => a !== "--force" && a !== "--remove-plan");
  const unknown = rest.find((a) => a.startsWith("--"));
  if (unknown !== undefined || rest.length > 1) {
    o.err(DECOMMISSION_USAGE);
    return 1;
  }
  try {
    const r = decommission(rest[0] ?? ".", {
      platform: o.platform,
      home: o.home,
      force,
      removePlan,
    });
    if (r.removed.length === 0) o.out(`nothing to remove: ${r.root}`);
    else for (const line of r.removed) o.out(line);
    return 0;
  } catch (e) {
    if (e instanceof DecommissionError) {
      for (const l of e.message.split("\n"))
        o.err(`fleetctl decommission: ${l}`);
      return 1;
    }
    throw e;
  }
}
