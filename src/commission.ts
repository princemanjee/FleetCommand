// `fleetctl commission [path]` (plan task P2.SS2.SH2.T1): create the `.fleet/` silo in a
// repository and register it in the repository's local exclude file. Repeatable: a second
// run changes nothing. The charter is mirrored into the fleet home so `fleetctl doctor
// --fix` can restore it (plan task 37). Standard library only.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { homeElsewhere } from "./clones.ts";
import {
  getFleetHome,
  readSpacedockRegistry,
  registerSpacedock,
  registryKey,
  repoName,
  spacedockMirrorDir,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type PathOptions,
  type Platform,
} from "./paths.ts";
import { enclosingRepo } from "./scratch.ts";
import { isInTempFolder, refuseRealWrite } from "./test-guard.ts";

export const SILO_DIR = ".fleet";
export const EXCLUDE_ENTRY = "/.fleet/";
export const SILO_FOLDERS = ["ships", "spacedock", "ledger", "palace"] as const;

/**
 * The charter holds only what is known at commission time, and the owner's standing order that
 * accepted work lands at once (task P2.SS1.SH1.T57, decision D29). `land` is an inline table, so a
 * top-level key added at the end later (`name = ...`) stays top-level.
 */
export const OPS_TOML = "schema_version = 1\nland = { auto = true }\n";

/** The palace folder holds only a pointer to Memory Alpha (decision D17). */
export const PALACE_POINTER = `schema_version = 1
# Memory Alpha is the one archive for this fleet. Nothing is stored here.
archive = "memory-alpha"
`;

export class CommissionError extends Error {}

export interface CommissionOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  /** The folders that count as temporary; default: the system's. For tests. */
  tempRoots?: string[];
  /** Commission a repository inside another repository anyway. For tests that work inside a checkout. */
  allowNested?: boolean;
}

export interface CommissionResult {
  /** Repository root, native path. */
  root: string;
  /** What this run did; empty when nothing changed. */
  changes: string[];
}

function git(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return undefined;
  return r.stdout.trim();
}

/** True when a line of an exclude file is the Fleet Command entry `/.fleet/` (or bare `.fleet`). */
export function isExcludeEntry(line: string): boolean {
  const t = line.trim();
  return t === EXCLUDE_ENTRY || t === SILO_DIR;
}

/** The repository's exclude file, native path, from git's own answer; null when git gave none. */
export function excludeFileOf(root: string, p: PathOptions): string | null {
  const raw = git(root, ["rev-parse", "--git-path", "info/exclude"]);
  if (raw === undefined || raw === "") return null;
  // A relative answer is relative to the folder git ran in; Windows drive paths count as absolute.
  return isAbsolutePath(raw, p)
    ? normalizePath(raw, p)
    : joinPath(p, root, raw);
}

/** Make sure the exclude entry is present; returns what it did. */
export function ensureExcludeEntry(
  root: string,
  p: PathOptions,
): "added" | "present" {
  const exclude = excludeFileOf(root, p);
  if (exclude === null)
    throw new CommissionError("git did not report an exclude file path");
  const existing = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (existing.split("\n").some(isExcludeEntry)) return "present";
  mkdirSync(joinPath(p, exclude, ".."), { recursive: true });
  const lead = existing === "" || existing.endsWith("\n") ? "" : "\n";
  writeFileSync(exclude, `${existing}${lead}${EXCLUDE_ENTRY}\n`);
  return "added";
}

/** Remove the Fleet Command entry from the exclude file, keeping every other line. */
export function removeExcludeEntry(
  root: string,
  p: PathOptions,
): "removed" | "absent" {
  const exclude = excludeFileOf(root, p);
  if (exclude === null)
    throw new CommissionError("git did not report an exclude file path");
  if (!existsSync(exclude)) return "absent";
  const lines = readFileSync(exclude, "utf8").split("\n");
  const kept = lines.filter((l) => !isExcludeEntry(l));
  if (kept.length === lines.length) return "absent";
  writeFileSync(exclude, kept.join("\n"));
  return "removed";
}

function ensureDir(dir: string, label: string, changes: string[]): void {
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory())
      throw new CommissionError(`${label} exists and is not a folder`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  changes.push(`created ${label}/`);
}

function ensureFile(
  file: string,
  label: string,
  content: string,
  changes: string[],
): void {
  if (existsSync(file)) return;
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, content);
  changes.push(`created ${label}`);
}

/**
 * True for a project in a temporary folder (or a test's scratch folder) seen from a fleet home that is not itself
 * temporary (task P30.SS2.SH5.T16). It asks nothing about HOME: a try-it script that set HOME to an empty folder kept
 * the real FLEET_HOME, and its made-up project got into the real fleet.
 */
export function isTemporaryProject(
  path: string,
  fleetHome: string,
  tempRoots?: string[],
): boolean {
  if (isInTempFolder(fleetHome, tempRoots)) return false;
  return (
    isInTempFolder(path, tempRoots) ||
    /[\\/]\.fleet[\\/]test-scratch[\\/]/.test(path)
  );
}

/** Takes temporary projects out of the registry (the folders stay); returns their entries. */
export function dropTemporaryProjects(
  fleetHome: string,
  tempRoots?: string[],
): { name: string; path: string }[] {
  const entries = readSpacedockRegistry(fleetHome);
  const out = entries.filter((e) =>
    isTemporaryProject(String(e.path), fleetHome, tempRoots),
  );
  if (out.length > 0)
    writeSpacedockRegistry(
      fleetHome,
      entries.filter((e) => !out.includes(e)),
    );
  return out;
}

export function commission(
  target: string,
  opts: CommissionOptions = {},
): CommissionResult {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const start = normalizePath(target, p);
  if (!existsSync(start) || !statSync(start).isDirectory())
    throw new CommissionError(`not a folder: ${target}`);

  const top = git(start, ["rev-parse", "--show-toplevel"]);
  if (top === undefined || top === "")
    throw new CommissionError(`not inside a git repository: ${target}`);
  const root = normalizePath(top, p);

  // A repository inside another repository would have its isolated copies under the parent,
  // where an agent loads the parent's contract. Copies never go to a profile folder instead
  // (task P10.SS1.SH1.T67), so a nested repository is refused: move it out. One already
  // commissioned stays repairable.
  const parentRepo = enclosingRepo(dirname(root));
  if (
    opts.allowNested !== true &&
    parentRepo !== null &&
    !existsSync(joinPath(p, root, SILO_DIR, "ops.toml"))
  )
    throw new CommissionError(
      `${root} sits inside the repository ${parentRepo}, whose contract an agent here would load; move it out to its own folder (not inside any repository) and commission it there`,
    );

  // A project is worked from its home, `<projects folder>/<name>`. A second copy is never
  // commissioned; one registered before this rule keeps working until `fleetctl consolidate`
  // moves it, so `doctor --fix` can still repair it.
  const existingOps = joinPath(p, root, SILO_DIR, "ops.toml");
  const named = existsSync(existingOps)
    ? /^\s*name\s*=\s*["']([^"']+)["']/m.exec(readFileSync(existingOps, "utf8"))
    : null;
  const projectName = named?.[1]?.trim() || repoName(root, platform);
  const fleetHome = getFleetHome({
    platform: process.platform as Platform,
    home: opts.home,
    env: opts.env,
    fleetHome: opts.fleetHome,
  });
  const rootKey = registryKey(root, p);
  const registered = readSpacedockRegistry(fleetHome).some(
    (e) => registryKey(String(e.path), p) === rootKey,
  );
  if (!registered) {
    const home = homeElsewhere(root, projectName, {
      platform,
      home: opts.home,
      fleetHome,
    });
    if (home !== null)
      throw new CommissionError(
        `${root} is a copy of ${projectName}, whose home is ${home}; commission the home instead (fleetctl commission ${home})`,
      );
  }

  const changes: string[] = [];
  const silo = joinPath(p, root, SILO_DIR);
  ensureDir(silo, SILO_DIR, changes);
  ensureFile(
    joinPath(p, silo, "ops.toml"),
    `${SILO_DIR}/ops.toml`,
    OPS_TOML,
    changes,
  );
  for (const f of SILO_FOLDERS)
    ensureDir(joinPath(p, silo, f), `${SILO_DIR}/${f}`, changes);
  ensureFile(
    joinPath(p, silo, "palace", "pointer.toml"),
    `${SILO_DIR}/palace/pointer.toml`,
    PALACE_POINTER,
    changes,
  );

  if (ensureExcludeEntry(root, p) === "added")
    changes.push(`added ${EXCLUDE_ENTRY} to the repository exclude file`);
  let name = repoName(root, platform);
  const opsFile = joinPath(p, silo, "ops.toml");
  const opsBytes = readFileSync(opsFile); // ensured above
  const m = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(opsBytes.toString("utf8"));
  if (m?.[1]) name = m[1].trim();
  const temporary =
    !registered && isTemporaryProject(root, fleetHome, opts.tempRoots);
  if (temporary) {
    changes.push(
      "not registered: a scratch repository under the temporary folder is never registered in the real fleet home (set FLEET_HOME to a temporary folder to register it)",
    );
    return { root, changes };
  }
  const reg = registerSpacedock({
    platform,
    home: opts.home,
    fleetHome: opts.fleetHome,
    env: opts.env,
    tempRoots: opts.tempRoots,
    spacedock: {
      name,
      path: root,
    },
  });
  if (reg.registered) {
    changes.push("registered spacedock in fleet home registry");
  }
  if (reg.scratch) {
    // A scratch repository in the real fleet would stay listed as missing once its folder is
    // gone; set FLEET_HOME to a throwaway folder to register it anyway.
    changes.push(
      "not registered: a scratch repository under the temporary folder is never registered in the real fleet home (set FLEET_HOME to register it)",
    );
    return { root, changes };
  }

  // The fleet home keeps a mirror of the charter; doctor --fix restores it from there when
  // git clean or a hand takes the file away. A charter edited after commission is kept
  // current by the next run.
  const mirrorCharter = joinPath(
    p,
    spacedockMirrorDir(root, {
      platform,
      home: opts.home,
      fleetHome: opts.fleetHome,
    }),
    "ops.toml",
  );
  if (
    !existsSync(mirrorCharter) ||
    !readFileSync(mirrorCharter).equals(opsBytes)
  ) {
    mkdirSync(joinPath(p, mirrorCharter, ".."), { recursive: true });
    refuseRealWrite(mirrorCharter, "the real fleet home");
    writeFileSync(mirrorCharter, opsBytes);
    changes.push("mirrored the charter to the fleet home");
  }

  return { root, changes };
}
