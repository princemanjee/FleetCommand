// Reading git refs straight from disk, so a check that only needs "what commit is this branch
// at" starts no git process (P8.SS1.SH1.T19: on Windows every process start costs a console
// and memory; the long-lived watcher reads refs about every minute for every Ship).
// Handles loose refs, `packed-refs`, symbolic refs and linked worktrees (`.git` file, `commondir`).
// A repository this cannot read with certainty (the reftable backend, an unreadable file) answers
// `null`, and the caller asks git instead. Standard library plus the one TOML module (for the
// charter's `[spacedock] base_branch`).
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseToml } from "./toml.ts";

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

interface GitDirs {
  /** This worktree's git directory (holds HEAD). */
  gitDir: string;
  /** The shared git directory (holds refs/ and packed-refs). */
  commonDir: string;
}

function readTrim(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
}

/** The git directories of a working tree, or null when they cannot be told. */
export function gitDirsOf(root: string): GitDirs | null {
  const dot = join(root, ".git");
  let gitDir: string;
  try {
    if (statSync(dot).isDirectory()) gitDir = dot;
    else {
      const text = readTrim(dot);
      const m = text === undefined ? null : /^gitdir:\s*(.+)$/.exec(text);
      if (m === null) return null;
      gitDir = resolve(root, m[1] as string);
    }
  } catch {
    return null;
  }
  const common = readTrim(join(gitDir, "commondir"));
  const commonDir =
    common === undefined || common === ""
      ? gitDir
      : isAbsolute(common)
        ? common
        : resolve(gitDir, common);
  // The reftable backend keeps no ref files; only git can read it.
  if (existsSync(join(commonDir, "reftable"))) return null;
  return { gitDir, commonDir };
}

/** `packed-refs` as a map, or null when it cannot be read; absent file is an empty map. */
function readPacked(commonDir: string): Map<string, string> | null {
  const file = join(commonDir, "packed-refs");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : null;
  }
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line === "" || line.startsWith("#") || line.startsWith("^")) continue;
    const sp = line.indexOf(" ");
    if (sp > 0) out.set(line.slice(sp + 1), line.slice(0, sp));
  }
  return out;
}

function refFile(d: GitDirs, ref: string): string {
  // HEAD (and other per-worktree pseudo refs) live in the worktree's git dir.
  return /^[A-Z_]+$/.test(ref) ? join(d.gitDir, ref) : join(d.commonDir, ref);
}

/**
 * The object a full ref name (`refs/heads/main`, `HEAD`) points at, following symbolic refs.
 * `undefined`: the ref does not exist. `null`: cannot tell here, ask git.
 */
export function readRefQuick(
  root: string,
  ref: string,
): string | undefined | null {
  const d = gitDirsOf(root);
  if (d === null) return null;
  let name = ref;
  for (let hops = 0; hops < 6; hops += 1) {
    const text = readTrim(refFile(d, name));
    if (text !== undefined) {
      if (SHA.test(text)) return text;
      const m = /^ref:\s*(\S+)$/.exec(text);
      if (m === null) return null;
      name = m[1] as string;
      continue;
    }
    if (existsSync(refFile(d, name))) return null; // there but unreadable
    const packed = readPacked(d.commonDir);
    if (packed === null) return null;
    return packed.get(name);
  }
  return null;
}

/** The ref a symbolic ref names (`refs/remotes/origin/HEAD` gives `refs/remotes/origin/main`). */
export function symbolicRefQuick(
  root: string,
  name: string,
): string | undefined | null {
  const d = gitDirsOf(root);
  if (d === null) return null;
  const text = readTrim(refFile(d, name));
  if (text === undefined)
    return existsSync(refFile(d, name)) ? null : undefined;
  const m = /^ref:\s*(\S+)$/.exec(text);
  return m === null ? undefined : (m[1] as string);
}

/** A charter's `[spacedock] base_branch` that cannot be used; the message says why. */
export class BaseBranchError extends Error {}

/**
 * Whether `name` is a plain branch name git accepts (the rules of `git check-ref-format --branch`,
 * less the `@{-n}` forms): no spaces or control characters, no `..`, `~^:?*[\`, `@{` or `//`,
 * not starting with `-` or `/`, not ending in `/`, `.` or `.lock`, and not a full `refs/` name.
 */
export function isBranchName(name: string): boolean {
  if (name === "" || name === "@") return false;
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f) return false; // spaces and control characters
  }
  if (/[~^:?*[\\]/.test(name)) return false;
  if (name.includes("..") || name.includes("@{") || name.includes("//"))
    return false;
  if (name.startsWith("-") || name.startsWith("/") || name.startsWith("refs/"))
    return false;
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock"))
    return false;
  return !name.split("/").some((part) => part.startsWith("."));
}

/**
 * The branch the charter names as this spacedock's base (`[spacedock] base_branch` in the main
 * worktree's `.fleet/ops.toml`), or undefined when there is no charter or it names none. Berths
 * start from it and Ship merge lands on it instead of the branch `origin/HEAD` names (P10.SS1.SH1.T8).
 * Throws `BaseBranchError` when the charter is not valid TOML or the value is not a branch name,
 * so a broken charter never quietly falls back to the wrong branch.
 */
export function charterBaseBranch(root: string): string | undefined {
  const d = gitDirsOf(root);
  const main =
    d !== null && basename(d.commonDir) === ".git"
      ? dirname(d.commonDir)
      : root;
  const file = join(main, ".fleet", "ops.toml");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  let data: Record<string, unknown>;
  try {
    data = parseToml(text);
  } catch (e) {
    throw new BaseBranchError(
      `.fleet/ops.toml is not valid TOML, so its [spacedock] base_branch cannot be read: ${(e as Error).message}`,
    );
  }
  const sd = data.spacedock;
  if (typeof sd !== "object" || sd === null || Array.isArray(sd))
    return undefined;
  const v = (sd as Record<string, unknown>).base_branch;
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !isBranchName(v.trim()))
    throw new BaseBranchError(
      `.fleet/ops.toml: spacedock.base_branch must be a branch name, got ${JSON.stringify(v)}`,
    );
  return v.trim();
}

/**
 * The default branch the way `defaultBase` in berth.ts tells it (`main`, or `origin/main` when
 * only the remote has it), read from disk. `null`: cannot tell here, ask git.
 */
export function defaultBaseQuick(root: string): string | null {
  let configured: string | undefined;
  try {
    configured = charterBaseBranch(root);
  } catch {
    return null; // git's path reports the charter's fault
  }
  if (configured !== undefined) {
    const local = readRefQuick(root, `refs/heads/${configured}`);
    if (local === null) return null;
    if (local !== undefined) return configured;
    const remote = readRefQuick(root, `refs/remotes/origin/${configured}`);
    return typeof remote === "string" ? `origin/${configured}` : null;
  }
  const sym = symbolicRefQuick(root, "refs/remotes/origin/HEAD");
  if (sym === null) return null;
  let name: string | undefined;
  if (sym?.startsWith("refs/remotes/origin/"))
    name = sym.slice("refs/remotes/origin/".length);
  if (name === undefined)
    for (const n of ["main", "master"]) {
      const r = readRefQuick(root, `refs/heads/${n}`);
      if (r === null) return null;
      if (r !== undefined) {
        name = n;
        break;
      }
    }
  if (name === undefined) {
    const cur = symbolicRefQuick(root, "HEAD");
    if (cur === null) return null;
    if (cur?.startsWith("refs/heads/")) name = cur.slice("refs/heads/".length);
  }
  if (name === undefined) return null;
  const local = readRefQuick(root, `refs/heads/${name}`);
  if (local === null) return null;
  if (local !== undefined) return name;
  const remote = readRefQuick(root, `refs/remotes/origin/${name}`);
  return typeof remote === "string" ? `origin/${name}` : null;
}

/** The commit a branch name (`main`, `origin/main`, `fleet/ship/x`) is at; same answers as readRefQuick. */
export function branchCommitQuick(
  root: string,
  branch: string,
): string | undefined | null {
  const local = readRefQuick(root, `refs/heads/${branch}`);
  if (local !== undefined) return local;
  return branch.startsWith("origin/")
    ? readRefQuick(root, `refs/remotes/${branch}`)
    : undefined;
}
