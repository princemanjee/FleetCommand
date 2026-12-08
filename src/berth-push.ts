// Never lose work (plan task P8.SS1.SH1.T67). Two Commanders once ran two hours with every
// change uncommitted in their berths, so:
//   - `fleetctl report` pushes the berth's `fleet/cmd/<task>` branch to origin, quietly; a
//     failed push is a warning and never blocks the report;
//   - the watcher pushes every `fleet/cmd/*` branch that moved, and sends a Commander whose
//     berth has held uncommitted changes for over 30 minutes an inbox line to commit.
// Nothing here writes a file of its own: the state is git's (the remote-tracking refs say what
// origin already has) and the watcher's memory, so nothing lands on C: or in the profile.
// Standard library only.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX, listBerths } from "./berth.ts";
import { sendInbox } from "./inbox.ts";
import { publicPushProblem } from "./repo-visibility.ts";

/** How long one push may take before it is given up as a warning. */
export const PUSH_TIMEOUT_MS = 60_000;
/** How often the watcher pushes moved branches and checks berths for uncommitted work. */
export const BERTH_PUSH_EVERY_MS = 5 * 60_000;
/** How long a berth may hold uncommitted changes before its Commander is told to commit. */
export const UNCOMMITTED_WARN_MS = 30 * 60_000;

function git(
  cwd: string,
  args: string[],
  timeout?: number,
): { code: number; out: string; err: string } {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    ...(timeout === undefined ? {} : { timeout }),
    env: {
      ...process.env,
      // A push never waits on a prompt: no password asked, ssh in batch mode unless the
      // repository or the caller already chose how ssh runs.
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    code: r.error ? 127 : (r.status ?? 1),
    out: (r.stdout ?? "").trim(),
    err:
      timedOut === "ETIMEDOUT"
        ? `timed out after ${Math.round((timeout ?? 0) / 1000)} s`
        : (r.stderr ?? "").trim() || (r.error?.message ?? ""),
  };
}

/** True when the repository at `cwd` has a remote named origin. */
export function hasOrigin(cwd: string): boolean {
  return git(cwd, ["remote", "get-url", "origin"]).code === 0;
}

/** `-c core.sshCommand=...` in batch mode, unless ssh is already configured. */
function sshArgs(cwd: string): string[] {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return [];
  if (git(cwd, ["config", "--get", "core.sshCommand"]).code === 0) return [];
  return ["-c", "core.sshCommand=ssh -o BatchMode=yes"];
}

export type PushResult =
  | { pushed: string[] }
  | { skipped: "no origin" | "nothing to push" }
  | { error: string };

/** Push the given local branches to the same names on origin, in one push. */
export function pushBranches(
  cwd: string,
  branches: string[],
  timeoutMs: number = PUSH_TIMEOUT_MS,
): PushResult {
  if (!hasOrigin(cwd)) return { skipped: "no origin" };
  if (branches.length === 0) return { skipped: "nothing to push" };
  // Never the owner's plan or decisions to a public origin (task P8.SS1.SH1.T91).
  const refused = publicPushProblem(
    cwd,
    branches.map((b) => `refs/heads/${b}`),
  );
  if (refused !== undefined) return { error: refused };
  const refspecs = branches.map((b) => `refs/heads/${b}:refs/heads/${b}`);
  const r = git(
    cwd,
    [...sshArgs(cwd), "push", "--quiet", "--porcelain", "origin", ...refspecs],
    timeoutMs,
  );
  if (r.code !== 0) {
    const why = r.err.split(/\r?\n/).filter((l) => l.trim() !== "");
    return { error: why.slice(-2).join("; ") || `git push exited ${r.code}` };
  }
  return { pushed: branches };
}

/** The branch a berth has checked out, or undefined when HEAD is detached or unreadable. */
function currentBranch(cwd: string): string | undefined {
  const r = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.code === 0 && r.out !== "" ? r.out : undefined;
}

/**
 * The push `fleetctl report` runs from a berth: its own `fleet/cmd/<task>` branch, only when
 * the branch is checked out and origin exists. Returns a warning line when the push failed.
 */
export function pushBerthOnReport(
  berthTop: string,
  task: string,
  timeoutMs: number = PUSH_TIMEOUT_MS,
): { warning?: string; pushed?: string } {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  if (currentBranch(berthTop) !== branch) return {};
  const r = pushBranches(berthTop, [branch], timeoutMs);
  if ("error" in r)
    return { warning: `could not push ${branch} to origin: ${r.error}` };
  return "pushed" in r ? { pushed: branch } : {};
}

/** Every local `fleet/cmd/*` branch whose tip differs from origin's copy as git last saw it. */
export function movedBerthBranches(root: string): string[] {
  const r = git(root, [
    "for-each-ref",
    "--format=%(refname:short)%00%(objectname)",
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
  ]);
  if (r.code !== 0 || r.out === "") return [];
  const remote = new Map<string, string>();
  const rr = git(root, [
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
function changedPaths(cwd: string): string[] | undefined {
  const r = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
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
}

export interface BerthPushPassResult {
  pushed: string[];
  warned: string[];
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
  const result: BerthPushPassResult = { pushed: [], warned: [] };
  try {
    const moved = movedBerthBranches(root);
    if (moved.length > 0) {
      const r = pushBranches(root, moved, o.timeoutMs);
      if ("pushed" in r) result.pushed = r.pushed;
      else if ("error" in r)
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
    const paths = changedPaths(b.path);
    if (paths === undefined) continue;
    if (paths.length === 0) {
      tracker.delete(b.path);
      continue;
    }
    const entry = tracker.get(b.path) ?? { seen: now };
    tracker.set(b.path, entry);
    const since = dirtySince(b.path, paths, entry.seen);
    if (now - since < warnMs) continue;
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
