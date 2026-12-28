// Commander berths (plan task P2.SS2.SH3.T2): git worktrees for Commanders, one per Task, at
// `.fleet/spacedock/cmd-<task>/` on `fleet/cmd/<task>` branches. A berth is started from its
// Ship's branch when that Ship has been launched, from the newest commit of the default branch
// (origin's or the local one) otherwise, and is kept for reuse when returned. The charter may
// move berths outside the repository.
// Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  addActiveCommander,
  removeActiveCommander,
  SHIP_BRANCH_PREFIX,
} from "./bridge-log.ts";
import { SILO_DIR } from "./commission.ts";
import { gitPathQuick, topLevelQuick, worktreesQuick } from "./git-disk.ts";
import { BaseBranchError, charterBaseBranch } from "./git-refs.ts";
import { runGitHidden } from "./git-run.ts";
import {
  isAbsolutePath,
  isReservedWindowsName,
  joinPath,
  normalizePath,
  type Platform,
  toForwardSlashes,
  toLongPath,
} from "./paths.ts";
import { deniedMessage, folderKind } from "./plan-store.ts";

export const BERTH_PREFIX = "cmd-";
export const BERTH_BRANCH_PREFIX = "fleet/cmd/";
export { SHIP_BRANCH_PREFIX };
export const BERTH_LOCATION_KEY = "[berth] location";
const MARKER = "fleet-berth";

export class BerthError extends Error {}

export interface BerthOptions {
  platform?: Platform;
  home?: string;
}

export type BerthState = "in-use" | "free" | "missing";

export interface Berth {
  task: string;
  /** Native path of the berth folder. */
  path: string;
  /** Checked-out branch, or null when HEAD is detached. */
  branch: string | null;
  head: string;
  state: BerthState;
}

export interface GetResult {
  berth: Berth;
  /** What this call did. */
  action: "created" | "reused" | "held";
  /** The ref the berth branch was started from (or moved up to); undefined when a branch with work was kept. */
  base?: string;
  /** Set when a Ship was named but is not launched, so the default branch was used; holds `baseNote` too. */
  note?: string;
  /** One line when the berth may not stand on the newest commit: origin was not reached, or commits are missing. */
  baseNote?: string;
}

export interface ReturnResult {
  berth: Berth;
  action: "returned" | "already-free" | "discarded";
  /** How a discarded berth was removed. */
  removal?: "git" | "fallback";
}

interface Ctx {
  platform: Platform;
  home: string;
  /** Main working tree (the Planetary Surface), native path. */
  root: string;
}

function ctxOptions(c: Ctx) {
  return { platform: c.platform, home: c.home };
}

// ---------------------------------------------------------------------------
// git

interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

/** Run git; `core.longpaths` is passed on every call because berths nest deeper than the repository. */
function runGit(cwd: string, args: string[]): GitResult {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error) return { ok: false, out: "", err: String(r.error.message) };
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}

function git(cwd: string, args: string[]): string {
  const r = runGit(cwd, args);
  if (!r.ok)
    throw new BerthError(
      `git ${args.slice(0, 2).join(" ")} failed: ${r.err || r.out || "no output"}`,
    );
  return r.out;
}

export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
}

function worktreesOf(c: Ctx, cwd: string): Worktree[] {
  // Read from disk (no git process); git is asked only when the disk cannot say.
  const quick = worktreesQuick(cwd);
  if (quick !== null)
    return quick.map((w) => ({
      ...w,
      path: normalizePath(w.path, ctxOptions(c)),
    }));
  const text = git(cwd, ["worktree", "list", "--porcelain"]);
  const out: Worktree[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    let path = "";
    let head = "";
    let branch: string | null = null;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) path = line.slice(9);
      else if (line.startsWith("HEAD ")) head = line.slice(5);
      else if (line.startsWith("branch "))
        branch = line.slice(7).replace(/^refs\/heads\//, "");
    }
    if (path !== "")
      out.push({ path: normalizePath(path, ctxOptions(c)), head, branch });
  }
  return out;
}

/** Every worktree of the repository reachable from `cwd`, in git's order (the main worktree first). */
export function listWorktrees(
  cwd: string,
  opts: BerthOptions = {},
): Worktree[] {
  const c: Ctx = {
    platform: opts.platform ?? (process.platform as Platform),
    home: opts.home ?? homedir(),
    root: cwd,
  };
  return worktreesOf(c, cwd);
}

function branchExists(root: string, branch: string): boolean {
  return runGit(root, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]).ok;
}

function refExists(root: string, ref: string): boolean {
  return runGit(root, ["show-ref", "--verify", "--quiet", ref]).ok;
}

/** Where the spacedock's base branch comes from: the charter's `[spacedock] base_branch`, or git. */
export interface BaseBranch {
  /** The branch to start berths from and land Ship merges on (`main`, or `origin/main` when only the remote has it). */
  branch: string;
  /** `charter` when `[spacedock] base_branch` names it; `default` when it is the repository's default branch. */
  from: "charter" | "default";
}

/** The charter's base branch when it names one, else undefined; a charter fault is a BerthError. */
function configuredBase(root: string): string | undefined {
  try {
    return charterBaseBranch(root);
  } catch (e) {
    if (e instanceof BaseBranchError) throw new BerthError(e.message);
    throw e;
  }
}

/**
 * The base branch and where it comes from. The charter's `[spacedock] base_branch` wins over the
 * branch `origin/HEAD` names (P10.SS1.SH1.T8: a fork whose hub runs from a branch other than
 * upstream's default); a named branch that does not exist is an error, never a quiet fallback.
 */
export function describeBase(root: string): BaseBranch {
  const configured = configuredBase(root);
  if (configured !== undefined) {
    if (branchExists(root, configured))
      return { branch: configured, from: "charter" };
    if (refExists(root, `refs/remotes/origin/${configured}`))
      return { branch: `origin/${configured}`, from: "charter" };
    throw new BerthError(
      `the charter's [spacedock] base_branch ${configured} does not exist (no local branch and no origin/${configured})`,
    );
  }
  return { branch: repoDefaultBase(root), from: "default" };
}

/**
 * The base branch's name and the ref to start a berth from: the charter's `[spacedock]
 * base_branch` when set, else the default branch.
 */
export function defaultBase(root: string): string {
  return describeBase(root).branch;
}

/** How long a start waits for origin before it goes on with what is here. */
const START_FETCH_MS = 20_000;

/** Whether `ref`'s commit is in `other`'s history. */
function isIn(root: string, ref: string, other: string): boolean {
  return runGit(root, ["merge-base", "--is-ancestor", ref, other]).ok;
}

/** "3 commits": how many commits `ref` has that `other` lacks. */
function lacking(root: string, ref: string, other: string): string {
  const n = runGit(root, ["rev-list", "--count", `${other}..${ref}`]).out;
  return `${n} commit${n === "1" ? "" : "s"}`;
}

/**
 * The newest commit of the base branch known here, as a ref (task P30.SS1.SH1.T110): `origin/main` when the local
 * branch is behind it, the local branch when it holds commits origin does not have. Only the machine that lands work
 * moves the local branch, so work is compared with this one. Origin is not asked; `defaultBase` stays the branch to
 * land on.
 */
export function newestBase(root: string): string {
  const local = defaultBase(root);
  const remote = `origin/${local}`;
  return refExists(root, `refs/remotes/${remote}`) &&
    isIn(root, `refs/heads/${local}`, `refs/remotes/${remote}`) &&
    !isIn(root, `refs/remotes/${remote}`, `refs/heads/${local}`)
    ? remote
    : local;
}

/**
 * Bring `refs/remotes/origin/<name>` up to date; no local branch moves. Returns why origin could not be read, or
 * undefined when it was, or when the repository has no origin.
 */
export function fetchBase(
  root: string,
  name: string,
  limitMs: number,
): string | undefined {
  if (!runGit(root, ["remote", "get-url", "origin"]).ok) return undefined;
  const fetch = () =>
    runGitHidden(
      root,
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--refmap=", // the remote's own refspecs could name local branches
        "origin",
        `+refs/heads/${name}:refs/remotes/origin/${name}`,
      ],
      limitMs,
      { GIT_TERMINAL_PROMPT: "0" },
    );
  let r = fetch();
  // Two starts at once: the other one was writing the same ref.
  if (r.code !== 0 && /cannot lock ref/i.test(r.err)) r = fetch();
  if (r.code === 0) return undefined;
  if (r.timedOut) return `no answer in ${Math.round(limitMs / 1000)} seconds`;
  const line = r.err.split(/\r?\n/).find((l) => l.trim() !== "");
  return (line ?? `git exited ${r.code}`)
    .trim()
    .replace(/(:\/\/)[^@/\s'"]+@/g, "$1***@");
}

/** Where a berth starts on the base branch, after asking origin, and the line to say when it may not be the newest. */
function startBase(
  root: string,
  limitMs: number,
): { base: string; note?: string } {
  const name = defaultBase(root).replace(/^origin\//, "");
  const away = fetchBase(root, name, limitMs);
  const base = newestBase(root);
  if (away !== undefined) {
    const at = runGit(root, ["rev-parse", "--short=8", base]).out;
    return {
      base,
      note: `origin could not be reached (${away}); started from ${base} as it is here, commit ${at}, which may not be the newest`,
    };
  }
  const remote = `refs/remotes/origin/${name}`;
  if (
    base === name &&
    refExists(root, remote) &&
    !isIn(root, remote, `refs/heads/${name}`)
  )
    return {
      base,
      note: `the local ${name} holds commits origin does not have, so the copy starts from it; it lacks ${lacking(root, remote, base)} of origin/${name}`,
    };
  return { base };
}

/** The repository's default branch (what `origin/HEAD` names, else main, master or HEAD's branch). */
function repoDefaultBase(root: string): string {
  let name: string | undefined;
  const head = runGit(root, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ]);
  if (head.ok && head.out.startsWith("refs/remotes/origin/"))
    name = head.out.slice("refs/remotes/origin/".length);
  if (name === undefined)
    name = ["main", "master"].find((n) => branchExists(root, n));
  if (name === undefined) {
    const cur = runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (cur.ok && cur.out !== "") name = cur.out;
  }
  if (name === undefined)
    throw new BerthError("cannot tell which branch is the default branch");
  if (branchExists(root, name)) return name;
  if (refExists(root, `refs/remotes/origin/${name}`)) return `origin/${name}`;
  throw new BerthError(`the default branch ${name} does not exist`);
}

// ---------------------------------------------------------------------------
// charter: only the berth-location key is read here

function unquote(raw: string): string | undefined {
  const basic = /^"((?:[^"\\]|\\.)*)"/.exec(raw);
  if (basic) {
    let bad = false;
    const s = (basic[1] as string).replace(/\\(.)/g, (_m, ch: string) => {
      if (ch === "\\" || ch === '"') return ch;
      if (ch === "n") return "\n";
      if (ch === "t") return "\t";
      bad = true;
      return ch;
    });
    return bad ? undefined : s;
  }
  const literal = /^'([^']*)'/.exec(raw);
  return literal ? (literal[1] as string) : undefined;
}

/**
 * Read the berth location from the text of `ops.toml`: the string key `location` in the
 * `[berth]` table. Absent or empty means "no override" (undefined). Nothing else in the
 * charter is read or checked here; `fleetctl charter check` owns the schema.
 */
export function parseBerthLocation(opsToml: string): string | undefined {
  let inBerth = false;
  for (const line of opsToml.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("[")) {
      inBerth = /^\[\s*berth\s*\]/.test(t);
      continue;
    }
    if (!inBerth) continue;
    const m = /^location\s*=\s*(.*)$/.exec(t);
    if (!m) continue;
    const value = unquote((m[1] as string).trim());
    if (value === undefined)
      throw new BerthError(
        `${SILO_DIR}/ops.toml: ${BERTH_LOCATION_KEY} must be a quoted string (use forward slashes)`,
      );
    return value.trim() === "" ? undefined : value;
  }
  return undefined;
}

/**
 * The berth folder: always `<repository>/.fleet/spacedock`, inside the repository and git-ignored
 * through `/.fleet/` (task P10.SS1.SH1.T67). A berth never goes to a profile or app-data folder,
 * not even for a repository that sits inside another repository.
 */
export function defaultBerthDir(
  _root: string,
  silo: string,
  p: { platform: Platform; home?: string },
): string {
  return joinPath(p, silo, "spacedock");
}

/** Whether `dir` is `root` or a folder inside it. */
function insideRepo(root: string, dir: string, platform: Platform): boolean {
  const r = toForwardSlashes(root).replace(/\/+$/, "");
  const d = toForwardSlashes(dir).replace(/\/+$/, "");
  const [x, y] =
    platform === "linux" ? [r, d] : [r.toLowerCase(), d.toLowerCase()];
  return y === x || y.startsWith(`${x}/`);
}

/**
 * Folder that holds this repository's berths per its charter, without creating it. A charter
 * that is missing or cannot be read takes the default `.fleet/spacedock`; the berth
 * commands report that through `parseBerthLocation` themselves.
 */
export function berthRootOf(
  root: string,
  platform: Platform,
  home?: string,
): string {
  const p = { platform, home };
  const silo = joinPath(p, root, SILO_DIR);
  let dir = defaultBerthDir(root, silo, p);
  try {
    if (existsSync(silo) && statSync(silo).isDirectory()) {
      const ops = joinPath(p, silo, "ops.toml");
      if (existsSync(ops)) {
        const configured = parseBerthLocation(readFileSync(ops, "utf8"));
        if (configured !== undefined) {
          const n = normalizePath(configured, p);
          const cand = isAbsolutePath(n, p) ? n : joinPath(p, root, n);
          if (insideRepo(root, cand, platform)) dir = cand;
        }
      }
    }
  } catch {
    dir = defaultBerthDir(root, silo, p);
  }
  try {
    if (existsSync(dir)) return realpathSync(dir);
  } catch {
    // an unresolvable folder (a cycle of links); use the path as computed
  }
  return dir;
}

/** Folder that holds this repository's berths, created. A charter that miswrites its location is an error here. */
function berthRoot(c: Ctx): string {
  const silo = joinPath(ctxOptions(c), c.root, SILO_DIR);
  if (!existsSync(silo) || !statSync(silo).isDirectory())
    throw new BerthError(
      `${c.root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
  const ops = joinPath(ctxOptions(c), silo, "ops.toml");
  const configured = existsSync(ops)
    ? parseBerthLocation(readFileSync(ops, "utf8"))
    : undefined;
  let dir: string;
  if (configured === undefined)
    dir = defaultBerthDir(c.root, silo, ctxOptions(c));
  else {
    const n = normalizePath(configured, ctxOptions(c));
    dir = isAbsolutePath(n, ctxOptions(c))
      ? n
      : joinPath(ctxOptions(c), c.root, n);
    if (!insideRepo(c.root, dir, c.platform))
      throw new BerthError(
        `${SILO_DIR}/ops.toml: ${BERTH_LOCATION_KEY} ${dir} is outside the repository ${c.root}; berths live inside their repository (use .fleet/spacedock)`,
      );
  }
  try {
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  } catch (e) {
    throw new BerthError(
      `cannot make the berth folder ${dir}: ${(e as Error).message}`,
    );
  }
}

// ---------------------------------------------------------------------------
// berth identity and state

function samePath(platform: Platform, a: string, b: string): boolean {
  const x = toForwardSlashes(a).replace(/\/+$/, "");
  const y = toForwardSlashes(b).replace(/\/+$/, "");
  return platform === "linux" ? x === y : x.toLowerCase() === y.toLowerCase();
}

function baseName(p: string): string {
  const parts = toForwardSlashes(p).split("/");
  return parts[parts.length - 1] as string;
}

function parentOf(p: string): string {
  const parts = toForwardSlashes(p).replace(/\/+$/, "").split("/");
  parts.pop();
  return parts.join("/");
}

/**
 * The task of a worktree that is a berth under `berthRoot` (a `cmd-<task>` folder directly
 * in it), or null when it is not one.
 */
export function berthTaskOfWorktree(
  worktreePath: string,
  berthRoot: string,
  platform: Platform,
): string | null {
  const name = baseName(worktreePath);
  if (!name.startsWith(BERTH_PREFIX) || name.length === BERTH_PREFIX.length)
    return null;
  if (!samePath(platform, parentOf(worktreePath), berthRoot)) return null;
  return name.slice(BERTH_PREFIX.length);
}

function markerFile(c: Ctx, berthPath: string): string {
  const raw =
    gitPathQuick(berthPath, MARKER) ??
    git(berthPath, ["rev-parse", "--git-path", MARKER]);
  return isAbsolutePath(raw, ctxOptions(c))
    ? normalizePath(raw, ctxOptions(c))
    : joinPath(ctxOptions(c), berthPath, raw);
}

function readState(c: Ctx, berthPath: string): BerthState {
  if (!existsSync(berthPath)) return "missing";
  const file = markerFile(c, berthPath);
  if (!existsSync(file)) return "in-use"; // a berth made outside fleetctl is never taken over
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { state?: string };
    return parsed.state === "free" ? "free" : "in-use";
  } catch {
    return "in-use";
  }
}

function writeState(
  c: Ctx,
  berthPath: string,
  state: "free" | "in-use",
  task: string,
): void {
  writeFileSync(
    markerFile(c, berthPath),
    `${JSON.stringify({ state, task })}\n`,
  );
}

function context(repo: string, opts: BerthOptions): Ctx {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const p = { platform, home };
  const start = normalizePath(repo, p);
  const kind = folderKind(start);
  if (kind !== "folder")
    throw new BerthError(
      kind === "missing"
        ? `not a folder: ${repo}`
        : deniedMessage(repo, kind, platform),
    );
  const quickTop = topLevelQuick(start);
  const top =
    quickTop !== null
      ? { ok: true, out: quickTop, err: "" }
      : runGit(start, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || top.out === "")
    throw new BerthError(`not inside a git repository: ${repo}`);
  const c: Ctx = { platform, home, root: normalizePath(top.out, p) };
  // The first entry is always the main working tree, even when asked from inside a berth.
  const main = worktreesOf(c, c.root)[0];
  if (main === undefined) throw new BerthError("git reported no working tree");
  c.root = main.path;
  return c;
}

function berthsOf(c: Ctx, rootDir: string): Berth[] {
  const out: Berth[] = [];
  for (const w of worktreesOf(c, c.root)) {
    const task = berthTaskOfWorktree(w.path, rootDir, c.platform);
    if (task === null) continue;
    out.push({
      task,
      path: w.path,
      branch: w.branch,
      head: w.head,
      state: readState(c, w.path),
    });
  }
  return out.sort((a, b) => a.task.localeCompare(b.task));
}

function findBerth(c: Ctx, berths: Berth[], task: string): Berth | undefined {
  return berths.find((b) =>
    c.platform === "linux"
      ? b.task === task
      : b.task.toLowerCase() === task.toLowerCase(),
  );
}

export function checkTaskName(
  task: string,
  platform: Platform = process.platform as Platform,
): void {
  const ok =
    /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/.test(task) &&
    !task.toLowerCase().endsWith(".lock") &&
    task.length <= 64 &&
    !isReservedWindowsName(task, platform);
  if (!ok)
    throw new BerthError(
      `invalid task name "${task}": use letters, digits, "-", "_" and "." (up to 64 characters)`,
    );
}

/** True when the worktree has no uncommitted changes of any kind git status would show. */
export function isClean(path: string): boolean {
  const r = runGit(path, ["status", "--porcelain"]);
  if (!r.ok) throw new BerthError(`cannot read the state of ${path}: ${r.err}`);
  return r.out === "";
}

/** Fresh view of one berth after a change. */
function refresh(c: Ctx, rootDir: string, task: string): Berth {
  const b = findBerth(c, berthsOf(c, rootDir), task);
  if (b === undefined) throw new BerthError(`berth for ${task} not found`);
  return b;
}

// ---------------------------------------------------------------------------
// remove with the Windows long-path fallback (docs/spikes/berth-policy.md)

/**
 * Remove a berth's worktree. On Windows `git worktree remove` can fail with "Filename too
 * long" when the berth holds dependencies; the fallback deletes the folder with long-path
 * names and prunes git's record of it.
 */
export function removeWorktree(
  c: { platform: Platform; home?: string; root: string },
  path: string,
): "git" | "fallback" {
  const p = { platform: c.platform, home: c.home };
  const first = runGit(c.root, ["worktree", "remove", "--force", path]);
  if (first.ok && !existsSync(path)) return "git";
  rmSync(toLongPath(path, p, true), {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 100,
  });
  if (existsSync(path))
    throw new BerthError(`could not remove ${path}: ${first.err}`);
  git(c.root, ["worktree", "prune"]);
  return "fallback";
}

// ---------------------------------------------------------------------------
// the three operations

/** All berths of the repository containing `repo`, in task order. */
export function listBerths(repo: string, opts: BerthOptions = {}): Berth[] {
  const c = context(repo, opts);
  return berthsOf(c, berthRoot(c));
}

export interface GetOptions extends BerthOptions {
  /** The Ship's sprint id; its branch is `fleet/ship/sprint-<id>`. */
  ship?: string;
  /** Where a new branch starts, in place of the Ship's or the default branch (a fork: the source's last pushed commit). */
  base?: string;
  /** How long to wait for origin, in ms (default 20 s). */
  fetchMs?: number;
}

/**
 * Create a berth for `task`, reuse a returned one, or report the one already held. A task of
 * a launched Ship is listed as an active Commander in the Ship's bridge log.
 */
export function getBerth(
  repo: string,
  task: string,
  opts: GetOptions = {},
): GetResult {
  const r = takeBerth(repo, task, opts);
  if (opts.ship !== undefined) {
    try {
      const c = context(repo, opts);
      const l = addActiveCommander(c.root, opts.ship, task, ctxOptions(c));
      if (l.mirrorError !== undefined)
        r.note = `${r.note === undefined ? "" : `${r.note}; `}the bridge log mirror was not written: ${l.mirrorError}`;
    } catch (e) {
      r.note = `${r.note === undefined ? "" : `${r.note}; `}the bridge log was not updated: ${(e as Error).message}`;
    }
  }
  return r;
}

function takeBerth(repo: string, task: string, opts: GetOptions): GetResult {
  checkTaskName(task);
  if (opts.ship !== undefined) checkTaskName(opts.ship);
  const c = context(repo, opts);
  const rootDir = berthRoot(c);
  git(c.root, ["worktree", "prune"]);
  const berths = berthsOf(c, rootDir);
  const existing = findBerth(c, berths, task);
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;

  if (existing !== undefined && existing.state === "in-use")
    return { berth: existing, action: "held" };

  // Where the branch starts: the Ship's branch when launched, else the newest commit of the default branch.
  let base: string | undefined;
  let note: string | undefined;
  let baseNote: string | undefined;
  const fetchMs = opts.fetchMs ?? START_FETCH_MS;
  const shipLaunched =
    opts.ship !== undefined &&
    branchExists(c.root, `${SHIP_BRANCH_PREFIX}${opts.ship}`);
  const old = branchExists(c.root, branch);
  if (!old) {
    if (opts.base !== undefined) base = opts.base;
    else if (shipLaunched) base = `${SHIP_BRANCH_PREFIX}${opts.ship}`;
    else if (opts.ship !== undefined)
      note = `Ship ${opts.ship} is not launched; started from the default branch`;
    if (base === undefined) {
      const start = startBase(c.root, fetchMs);
      base = start.base;
      baseNote = start.note;
    }
  } else if (opts.base === undefined && !shipLaunched) {
    // The task's branch from an earlier start: with nothing built on it, it moves up; work on it stays as it is.
    const start = startBase(c.root, fetchMs);
    const own = `refs/heads/${branch}`;
    baseNote = start.note;
    if (isIn(c.root, own, start.base)) base = start.base;
    else if (!isIn(c.root, start.base, own)) {
      const behind = `${branch} holds work from an earlier start and was kept; it lacks ${lacking(c.root, start.base, own)} of ${start.base}`;
      baseNote = baseNote === undefined ? behind : `${baseNote}; ${behind}`;
    }
  }
  if (baseNote !== undefined)
    note = note === undefined ? baseNote : `${note}; ${baseNote}`;
  // `--no-track`: started from origin/main, a plain push or pull in the berth would otherwise aim at main.
  const create = old ? "-B" : "-b";
  const checkout = (path: string): void => {
    if (base === undefined) git(path, ["checkout", branch]);
    else git(path, ["checkout", "--no-track", create, branch, base]);
  };
  const result = (action: GetResult["action"]): GetResult => ({
    berth: refresh(c, rootDir, task),
    action,
    base,
    note,
    ...(baseNote === undefined ? {} : { baseNote }),
  });

  const target = joinPath(ctxOptions(c), rootDir, `${BERTH_PREFIX}${task}`);

  if (existing !== undefined) {
    // A berth returned by this same task: re-attach its branch where it stands.
    if (!isClean(existing.path))
      throw new BerthError(
        `returned berth ${existing.path} has leftover changes; clean it or run berth return ${task} --discard --force`,
      );
    checkout(existing.path);
    writeState(c, existing.path, "in-use", task);
    return result("reused");
  }

  // Another task's returned berth keeps its installed dependencies: rename it and reuse it.
  const spare = berths.find((b) => b.state === "free" && isClean(b.path));
  if (spare !== undefined && !existsSync(target)) {
    git(c.root, ["worktree", "move", spare.path, target]);
    checkout(target);
    writeState(c, target, "in-use", task);
    return result("reused");
  }

  if (existsSync(target))
    throw new BerthError(`${target} exists but is not a berth known to git`);
  if (base === undefined) git(c.root, ["worktree", "add", target, branch]);
  else
    git(c.root, [
      "worktree",
      "add",
      "--no-track",
      create,
      branch,
      target,
      base,
    ]);
  writeState(c, target, "in-use", task);
  return result("created");
}

export interface ReturnOptions extends BerthOptions {
  /** Throw away uncommitted changes instead of refusing. */
  force?: boolean;
  /** Remove the berth instead of keeping it for reuse. */
  discard?: boolean;
}

/**
 * Free a berth. Its branch and commits stay; the working files are cleaned (ignored files such
 * as installed dependencies are kept) so the next task can reuse it. Refuses a berth with
 * uncommitted changes unless `force` is set.
 */
export function returnBerth(
  repo: string,
  task: string,
  opts: ReturnOptions = {},
): ReturnResult {
  const r = freeBerth(repo, task, opts);
  // The Commander has left: take it off its Ship's active list.
  try {
    const c = context(repo, opts);
    removeActiveCommander(c.root, task, ctxOptions(c));
  } catch {
    // the berth is already returned; a log that cannot be updated shows in `ship ls`
  }
  return r;
}

function freeBerth(
  repo: string,
  task: string,
  opts: ReturnOptions,
): ReturnResult {
  checkTaskName(task);
  const c = context(repo, opts);
  const rootDir = berthRoot(c);
  const berth = findBerth(c, berthsOf(c, rootDir), task);
  if (berth === undefined) throw new BerthError(`no berth for task ${task}`);

  if (berth.state === "missing") {
    git(c.root, ["worktree", "prune"]);
    return { berth, action: "discarded", removal: "git" };
  }
  if (berth.state === "free" && !opts.discard)
    return { berth, action: "already-free" };

  if (!opts.force && !isClean(berth.path))
    throw new BerthError(
      `berth ${berth.path} has uncommitted changes; commit them, or use --force to throw them away`,
    );

  if (opts.discard) {
    const removal = removeWorktree(c, berth.path);
    return { berth, action: "discarded", removal };
  }
  if (opts.force) git(berth.path, ["reset", "--hard"]);
  git(berth.path, ["checkout", "--detach"]);
  git(berth.path, ["clean", "-fd"]);
  writeState(c, berth.path, "free", task);
  return { berth: refresh(c, rootDir, task), action: "returned" };
}

// ---------------------------------------------------------------------------
// what a berth holds that removing it would lose (used by teardown)

export interface BerthWork {
  berth: Berth;
  /** `git status --porcelain` lines: changes that are not committed (ignored files are not listed). */
  uncommitted: string[];
  /**
   * Commits that no other local or remote-tracking branch holds, as `<short hash> <subject>`.
   * `branch` is the branch they are on, or null when they are on a detached HEAD, where
   * removing the berth would lose them (a branch is kept when a berth is removed).
   */
  unmerged: { branch: string | null; commits: string[] }[];
}

function uniqueCommits(root: string, tip: string, exclude?: string): string[] {
  const args = ["log", "--format=%h %s", tip, "--not"];
  if (exclude !== undefined) args.push(`--exclude=${exclude}`);
  args.push("--branches", "--remotes");
  const r = runGit(root, args);
  if (!r.ok)
    throw new BerthError(`cannot list the commits of ${tip}: ${r.err}`);
  return r.out === "" ? [] : r.out.split(/\r?\n/);
}

/**
 * What the berth for `task` holds that is not safe elsewhere: uncommitted changes, and commits
 * on no other branch (on its berth branch, on the branch it has checked out, or on a detached
 * HEAD). Null when the task has no berth. Reads only.
 */
export function inspectBerth(
  repo: string,
  task: string,
  opts: BerthOptions = {},
): BerthWork | null {
  checkTaskName(task);
  const c = context(repo, opts);
  const berth = findBerth(c, berthsOf(c, berthRoot(c)), task);
  if (berth === undefined) return null;
  const uncommitted: string[] = [];
  const unmerged: BerthWork["unmerged"] = [];
  if (berth.state !== "missing") {
    const st = runGit(berth.path, ["status", "--porcelain"]);
    if (!st.ok)
      throw new BerthError(`cannot read the state of ${berth.path}: ${st.err}`);
    if (st.out !== "") uncommitted.push(...st.out.split(/\r?\n/));
  }
  const branches = new Set<string>();
  const own = `${BERTH_BRANCH_PREFIX}${berth.task}`;
  if (branchExists(c.root, own)) branches.add(own);
  if (berth.branch !== null && berth.state !== "missing")
    branches.add(berth.branch);
  for (const branch of branches) {
    const commits = uniqueCommits(c.root, branch, branch);
    if (commits.length > 0) unmerged.push({ branch, commits });
  }
  if (berth.branch === null && berth.state !== "missing") {
    const commits = uniqueCommits(berth.path, "HEAD");
    if (commits.length > 0) unmerged.push({ branch: null, commits });
  }
  return { berth, uncommitted, unmerged };
}

/**
 * `returnBerth`, tried again for a few seconds when it fails: a program that was just closed
 * can hold its folder on Windows. A berth that an earlier attempt removed after all (its
 * folder was only locked a moment) counts as done and is reported with `gone: true`.
 * Throws the last error once the attempts are used up.
 */
export async function returnBerthWithRetry(
  repo: string,
  task: string,
  opts: ReturnOptions = {},
  retry: {
    attempts?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<ReturnResult | { action: "discarded"; gone: true }> {
  const attempts = retry.attempts ?? 5;
  const sleep =
    retry.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return returnBerth(repo, task, opts);
    } catch (e) {
      if (
        attempt > 1 &&
        e instanceof BerthError &&
        e.message.startsWith("no berth for task")
      )
        return { action: "discarded", gone: true };
      if (attempt >= attempts) throw e;
      await sleep(1000);
    }
  }
}

// ---------------------------------------------------------------------------
// berths outside their repository (task P10.SS1.SH1.T67)

/** A berth worktree (a `cmd-<task>` folder on a `fleet/cmd/` branch) that sits outside its repository. */
export interface StrayBerth {
  task: string;
  path: string;
  branch: string;
  /** Where `relocateBerths` puts it: `<repository>/.fleet/spacedock/cmd-<task>`. */
  target: string;
}

/** The berths of the repository that sit outside it, in git's order. */
export function findStrayBerths(
  cwd: string,
  opts: BerthOptions = {},
): StrayBerth[] {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const list = listWorktrees(cwd, { platform, home });
  const main = list[0];
  if (main === undefined) return [];
  const root = main.path;
  const dir = defaultBerthDir(
    root,
    joinPath({ platform, home }, root, SILO_DIR),
    {
      platform,
      home,
    },
  );
  const out: StrayBerth[] = [];
  for (const w of list.slice(1)) {
    const name = baseName(w.path);
    if (!name.startsWith(BERTH_PREFIX) || name.length === BERTH_PREFIX.length)
      continue;
    if (w.branch === null || !w.branch.startsWith("fleet/cmd/")) continue;
    if (insideRepo(root, w.path, platform)) continue;
    out.push({
      task: name.slice(BERTH_PREFIX.length),
      path: w.path,
      branch: w.branch,
      target: joinPath({ platform, home }, dir, name),
    });
  }
  return out;
}

export interface RelocateResult {
  moved: StrayBerth[];
  /** Berths that could not move (a live terminal holds the folder, a lock, a taken target), with git's reason. */
  failed: { berth: StrayBerth; reason: string }[];
}

/**
 * Move every berth that sits outside its repository into `<repository>/.fleet/spacedock` with
 * `git worktree move`, which keeps the branch and the work. One that cannot move (a live
 * terminal holds its folder) is left where it is and reported; run again once it is closed.
 */
export function relocateBerths(
  cwd: string,
  opts: BerthOptions = {},
): RelocateResult {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const strays = findStrayBerths(cwd, { platform, home });
  const result: RelocateResult = { moved: [], failed: [] };
  const root = listWorktrees(cwd, { platform, home })[0]?.path ?? cwd;
  for (const b of strays) {
    if (existsSync(b.target)) {
      result.failed.push({ berth: b, reason: `${b.target} already exists` });
      continue;
    }
    try {
      mkdirSync(dirnameOf(b.target), { recursive: true });
    } catch (e) {
      result.failed.push({ berth: b, reason: (e as Error).message });
      continue;
    }
    const r = runGit(root, ["worktree", "move", b.path, b.target]);
    if (r.ok) result.moved.push(b);
    else
      result.failed.push({
        berth: b,
        reason: r.err || "git worktree move failed",
      });
  }
  return result;
}

function dirnameOf(p: string): string {
  return parentOf(p);
}
