// Never lose work (plan task P8.SS1.SH1.T67). Two Commanders once ran two hours with every
// change uncommitted in their berths, so:
//   - `fleetctl report` pushes the berth's `fleet/cmd/<task>` branch to origin, quietly; a
//     failed push is a warning and never blocks the report;
//   - the watcher pushes every `fleet/cmd/*` branch that moved, and sends a Commander whose
//     berth has held uncommitted changes for over 30 minutes an inbox line to commit.
// Nothing here writes a file of its own: the state is git's (the remote-tracking refs say what
// origin already has) and the watcher's memory, so nothing lands on C: or in the profile.
// Standard library only.
import { statSync } from "node:fs";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX, listBerths } from "./berth.ts";
import { readFleetSettings } from "./fleet-home.ts";
import { runGitFree } from "./git-run.ts";
import { sendInbox } from "./inbox.ts";
import {
  publicPushProblem,
  repoVisibility,
  type Visibility,
} from "./repo-visibility.ts";

/** Ledger kinds: a push of a Task branch, and a commit the watcher made for an idle Commander (P22.SS3.SH1.T1). */
export const PUSH_EVENT = "berth.push";
export const AUTOCOMMIT_EVENT = "berth.autocommit";
/** The default idle time before the watcher commits a Commander's leftover work (fleet setting `autocommit_after_minutes`). */
export const DEFAULT_AUTOCOMMIT_MINUTES = 30;

/** The idle time before an autocommit, in ms, from the fleet settings; `null` when the setting turns it off (0). */
export function autocommitAfterMs(fleetHome: string): number | null {
  const m =
    readFleetSettings(fleetHome)?.autocommit_after_minutes ??
    DEFAULT_AUTOCOMMIT_MINUTES;
  return m <= 0 ? null : m * 60_000;
}

/** How long one push may take before it is given up as a warning. */
export const PUSH_TIMEOUT_MS = 60_000;
/** How often the watcher pushes moved branches and checks berths for uncommitted work. */
export const BERTH_PUSH_EVERY_MS = 5 * 60_000;
/** How long a berth may hold uncommitted changes before its Commander is told to commit. */
export const UNCOMMITTED_WARN_MS = 30 * 60_000;

async function git(
  cwd: string,
  args: string[],
  timeout?: number,
): Promise<{ code: number; out: string; err: string }> {
  const r = await runGitFree(cwd, args, timeout, {
    // A push never waits on a prompt: no password asked, ssh in batch mode unless the
    // repository or the caller already chose how ssh runs.
    GIT_TERMINAL_PROMPT: "0",
  });
  return r.timedOut
    ? {
        ...r,
        err: `timed out after ${Math.round((timeout ?? 0) / 1000)} s`,
      }
    : r;
}

/** True when the repository at `cwd` has a remote named origin. */
export async function hasOrigin(cwd: string): Promise<boolean> {
  return (await git(cwd, ["remote", "get-url", "origin"])).code === 0;
}

/** `-c core.sshCommand=...` in batch mode, unless ssh is already configured. */
async function sshArgs(cwd: string): Promise<string[]> {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return [];
  if ((await git(cwd, ["config", "--get", "core.sshCommand"])).code === 0)
    return [];
  return ["-c", "core.sshCommand=ssh -o BatchMode=yes"];
}

export type PushResult =
  | { pushed: string[] }
  | { skipped: "no origin" | "nothing to push" }
  | { error: string };

/** Push the given local branches to the same names on origin, in one push. */
export async function pushBranches(
  cwd: string,
  branches: string[],
  timeoutMs: number = PUSH_TIMEOUT_MS,
): Promise<PushResult> {
  if (!(await hasOrigin(cwd))) return { skipped: "no origin" };
  if (branches.length === 0) return { skipped: "nothing to push" };
  // Never the owner's plan or decisions to a public origin (task P8.SS1.SH1.T91).
  const refused = publicPushProblem(
    cwd,
    branches.map((b) => `refs/heads/${b}`),
  );
  if (refused !== undefined) return { error: refused };
  const refspecs = branches.map((b) => `refs/heads/${b}:refs/heads/${b}`);
  const r = await git(
    cwd,
    [
      ...(await sshArgs(cwd)),
      "push",
      "--quiet",
      "--porcelain",
      "origin",
      ...refspecs,
    ],
    timeoutMs,
  );
  if (r.code !== 0) {
    const why = r.err.split(/\r?\n/).filter((l) => l.trim() !== "");
    return { error: why.slice(-2).join("; ") || `git push exited ${r.code}` };
  }
  return { pushed: branches };
}

/** The branches a de-register run holds back from any push fleetctl makes by itself, and why. */
async function heldFromPush(
  root: string,
  branches: string[],
  visibility?: (root: string) => Visibility,
): Promise<Map<string, string>> {
  // Loaded here: src/dereg-stop.ts itself pushes with this file.
  const { notForPush } = await import("./dereg-stop.ts");
  return notForPush(root, branches, visibility);
}

/** Per watched spacedock (its tracker): the held branches its log has named already. */
const saidHeld = new WeakMap<DirtyTracker, Set<string>>();

/** The branch a berth has checked out, or undefined when HEAD is detached or unreadable. */
async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.code === 0 && r.out !== "" ? r.out : undefined;
}

/**
 * The push `fleetctl report` runs from a berth: its own `fleet/cmd/<task>` branch, only when
 * the branch is checked out and origin exists. Returns a warning line when the push failed.
 */
export async function pushBerthOnReport(
  berthTop: string,
  task: string,
  timeoutMs: number = PUSH_TIMEOUT_MS,
): Promise<{ warning?: string; pushed?: string }> {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  if ((await currentBranch(berthTop)) !== branch) return {};
  const held = (await heldFromPush(berthTop, [branch])).get(branch);
  if (held !== undefined)
    return { warning: `${branch} is not pushed: ${held}` };
  const r = await pushBranches(berthTop, [branch], timeoutMs);
  if ("error" in r)
    return { warning: `could not push ${branch} to origin: ${r.error}` };
  return "pushed" in r ? { pushed: branch } : {};
}

/** Every local `fleet/cmd/*` branch whose tip differs from origin's copy as git last saw it. */
export async function movedBerthBranches(root: string): Promise<string[]> {
  const r = await git(root, [
    "for-each-ref",
    "--format=%(refname:short)%00%(objectname)",
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
  ]);
  if (r.code !== 0 || r.out === "") return [];
  const remote = new Map<string, string>();
  const rr = await git(root, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)",
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ]);
  if (rr.code === 0)
    for (const line of rr.out.split("\n")) {
      const [ref, sha] = line.split("\0");
      if (ref && sha)
        remote.set(ref.replace(/^refs\/remotes\/origin\//, ""), sha);
    }
  const moved: string[] = [];
  for (const line of r.out.split("\n")) {
    const [name, sha] = line.split("\0");
    if (name && sha && remote.get(name) !== sha) moved.push(name);
  }
  return moved;
}

/** Changed paths of a worktree (`git status --porcelain`); undefined when git cannot say. */
async function changedPaths(cwd: string): Promise<string[] | undefined> {
  const r = await git(cwd, [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
  ]);
  if (r.code !== 0) return undefined;
  const parts = r.out.split("\0").filter((p) => p !== "");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] as string;
    paths.push(entry.slice(3));
    // A rename or copy carries its source as the next part.
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return paths;
}

/**
 * Since when a berth has held uncommitted changes: the oldest change time of the changed
 * files still on disk, or `seenSince` (when the watcher first saw it dirty) when that is
 * earlier or no changed file is left to read.
 */
function dirtySince(cwd: string, paths: string[], seenSince: number): number {
  let oldest = seenSince;
  for (const p of paths) {
    try {
      const t = statSync(join(cwd, p)).mtimeMs;
      if (t < oldest) oldest = t;
    } catch {
      // deleted: no time to read
    }
  }
  return oldest;
}

/** Per berth path: when the watcher first saw it dirty, and when it last told its Commander. */
export type DirtyTracker = Map<string, { seen: number; warned?: number }>;

export interface BerthPushPassOptions {
  now?: number;
  warnMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
  /**
   * Idle time before the watcher commits a berth's leftover work; null or unset leaves today's nudge as the only
   * response. Needs `idleMs`: with no way to tell whether the agent is working, nothing is committed.
   */
  autocommitAfterMs?: number | null;
  /**
   * How long a Task's Commander has been idle, in ms: 0 when it is working, null when it has no live terminal
   * (the time the berth has been dirty counts instead), undefined when that cannot be known.
   */
  idleMs?: (task: string) => Promise<number | null | undefined>;
  /** Writes one ledger record (berth.push, berth.autocommit); a failure is logged, never thrown. */
  record?: (kind: string, data: Record<string, unknown>) => Promise<void>;
  /** The repository's visibility; default `repoVisibility`. */
  visibility?: (root: string) => Visibility;
}

export interface BerthPushPassResult {
  pushed: string[];
  warned: string[];
  committed: string[];
}

/**
 * Commit everything a berth holds as "WIP: <task> autocommit", through its own commit hook (never `--no-verify`).
 * Refused on any branch but the Task's own, on main, and in a public repository. A failed commit leaves the index as
 * it was and returns why.
 */
export async function autocommitBerth(
  berthPath: string,
  task: string,
  visibility: (root: string) => Visibility = repoVisibility,
): Promise<
  { sha: string; files: string[]; branch: string } | { error: string }
> {
  const branch = await currentBranch(berthPath);
  if (branch === undefined) return { error: "HEAD is detached" };
  if (branch === "main" || branch === "master")
    return { error: `on ${branch}, never committed` };
  if (branch !== `${BERTH_BRANCH_PREFIX}${task}`)
    return { error: `on ${branch}, not its Task branch` };
  if (visibility(berthPath) === "public")
    return { error: "the repository is public" };
  const add = await git(berthPath, ["add", "-A"]);
  if (add.code !== 0) return { error: `git add: ${add.err}` };
  const staged = await git(berthPath, [
    "diff",
    "--cached",
    "--name-only",
    "-z",
  ]);
  const files = staged.out.split("\0").filter((f) => f !== "");
  if (files.length === 0) {
    await git(berthPath, ["reset", "-q"]);
    return { error: "nothing to commit" };
  }
  const c = await git(
    berthPath,
    ["commit", "-q", "-m", `WIP: ${task} autocommit`],
    PUSH_TIMEOUT_MS,
  );
  if (c.code !== 0) {
    await git(berthPath, ["reset", "-q"]);
    const why = `${c.err}\n${c.out}`.split(/\r?\n/).filter((l) => l.trim());
    return { error: why.slice(-2).join("; ") || `git commit exited ${c.code}` };
  }
  const { out: sha } = await git(berthPath, ["rev-parse", "HEAD"]);
  return { sha, files, branch };
}

/** The tip of a local branch, or "" when git cannot say. */
export async function branchSha(cwd: string, branch: string): Promise<string> {
  const ref = `refs/heads/${branch}`;
  return (await git(cwd, ["rev-parse", "--verify", "--quiet", ref])).out;
}

/** The line a Commander is sent when its berth has held uncommitted work too long. */
export function commitNudge(minutes: number): string {
  return `Your berth has had uncommitted changes for ${minutes} minutes. Commit them on your branch now (a WIP commit is fine); every fleetctl report then pushes the branch to origin.`;
}

/**
 * One watcher pass over a spacedock: push every moved `fleet/cmd/*` branch to origin, and send
 * each Commander whose berth has held uncommitted changes for over `warnMs` an inbox line to
 * commit, at most once per `warnMs` while it stays dirty. Never throws.
 */
export async function berthPushPass(
  root: string,
  tracker: DirtyTracker,
  o: BerthPushPassOptions = {},
): Promise<BerthPushPassResult> {
  const now = o.now ?? Date.now();
  const warnMs = o.warnMs ?? UNCOMMITTED_WARN_MS;
  const result: BerthPushPassResult = { pushed: [], warned: [], committed: [] };
  const record = async (kind: string, data: Record<string, unknown>) => {
    try {
      await o.record?.(kind, data);
    } catch (e) {
      o.log?.(`${kind}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const recordPushes = async (branches: string[], by: string) => {
    for (const branch of branches)
      await record(PUSH_EVENT, {
        task: branch.slice(BERTH_BRANCH_PREFIX.length),
        branch,
        sha: await branchSha(root, branch),
        by,
      });
  };
  const said = saidHeld.get(tracker) ?? new Set<string>();
  saidHeld.set(tracker, said);
  /** `branches` without the held ones, each of which the log names once. */
  const free = async (branches: string[]): Promise<string[]> => {
    const held = await heldFromPush(root, branches, o.visibility);
    for (const branch of branches) {
      const why = held.get(branch);
      if (why === undefined) said.delete(branch);
      else if (!said.has(branch)) {
        said.add(branch);
        o.log?.(`${branch} is not pushed: ${why}`);
      }
    }
    return branches.filter((b) => !held.has(b));
  };
  try {
    const moved = await free(await movedBerthBranches(root));
    if (moved.length > 0) {
      const r = await pushBranches(root, moved, o.timeoutMs);
      if ("pushed" in r) {
        result.pushed = r.pushed;
        await recordPushes(r.pushed, "watcher");
      } else if ("error" in r)
        o.log?.(`push ${moved.join(", ")} to origin: ${r.error}`);
    }
  } catch (e) {
    o.log?.(`push: ${e instanceof Error ? e.message : String(e)}`);
  }
  let berths: ReturnType<typeof listBerths> = [];
  try {
    berths = listBerths(root);
  } catch (e) {
    o.log?.(`berths: ${e instanceof Error ? e.message : String(e)}`);
  }
  const live = new Set<string>();
  for (const b of berths) {
    if (b.state !== "in-use") continue;
    live.add(b.path);
    const paths = await changedPaths(b.path);
    if (paths === undefined) continue;
    if (paths.length === 0) {
      tracker.delete(b.path);
      continue;
    }
    const entry = tracker.get(b.path) ?? { seen: now };
    tracker.set(b.path, entry);
    const since = dirtySince(b.path, paths, entry.seen);
    const afterMs = o.autocommitAfterMs;
    let commitFailed = false;
    let idle: number | null | undefined;
    try {
      idle = await o.idleMs?.(b.task);
    } catch {
      idle = undefined;
    }
    if (afterMs != null && idle !== undefined) {
      // A working agent, or one idle for less than the setting, is left alone: no commit and no nudge.
      const quiet = idle === null ? now - since : idle;
      if (quiet < afterMs) continue;
      // A refused or failed commit is tried again only once the nudge interval has passed.
      if (entry.warned !== undefined && now - entry.warned < warnMs) continue;
      const c = await autocommitBerth(b.path, b.task, o.visibility);
      if ("sha" in c) {
        result.committed.push(b.task);
        tracker.delete(b.path);
        await record(AUTOCOMMIT_EVENT, {
          task: b.task,
          files: c.files,
          sha: c.sha,
        });
        const p = await pushBranches(root, await free([c.branch]), o.timeoutMs);
        if ("pushed" in p) {
          result.pushed.push(c.branch);
          await recordPushes([c.branch], "autocommit");
        } else if ("error" in p)
          o.log?.(`push ${c.branch} to origin: ${p.error}`);
        continue;
      }
      commitFailed = true;
      o.log?.(`autocommit ${b.task}: ${c.error}`);
    }
    // A closed agent (no live terminal) reads no inbox, so it is never nagged (task P30.SS1.SH1.T20).
    if (idle === null) continue;
    if (!commitFailed && now - since < warnMs) continue;
    if (entry.warned !== undefined && now - entry.warned < warnMs) continue;
    try {
      await sendInbox(
        root,
        b.task,
        commitNudge(Math.floor((now - since) / 60_000)),
        { from: "watcher" },
      );
      entry.warned = now;
      result.warned.push(b.task);
    } catch (e) {
      o.log?.(
        `commit nudge ${b.task}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  for (const k of tracker.keys()) if (!live.has(k)) tracker.delete(k);
  return result;
}
