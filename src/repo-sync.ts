// Repo sync (task P22.SS3.SH1.T2, ticket 27): a repo listed in the ops settings as `[[repo_sync]]`
// (`repo`, `branch`) follows its main through the lander. A run commits the repo's changes on a
// sync branch (`fleet/sync/<name>`, built in the object database so the repo's own checkout and
// index are not touched), then puts `reposync:<name>` on the land queue. The queue lands it in
// `landSyncRepo`: the merge guard (config tampering, then the repo's check on the merged tree), a
// fast-forward of the listed branch, and a plain push. Nothing here pushes to main any other way,
// and nothing force-pushes. A change the guard refuses stays on its sync branch, the queue entry
// stops as `stuck` with the reason, and `fleetctl reposync run` exits 1 and says why. Every run is
// recorded in the ledger as `reposync.run`.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { type Charter, loadCharter, type RepoSyncDef } from "./charter.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { configTampering, runRepoCheck } from "./merge-guard.ts";
import type { Platform } from "./paths.ts";
import { publicPushProblem } from "./repo-visibility.ts";
import { takeOrigin } from "./ship-merge.ts";

export const REPOSYNC_RUN_EVENT = "reposync.run";
/** A land queue entry for a listed repo is named `reposync:<name>`. */
export const REPOSYNC_PREFIX = "reposync:";
/** The branch a listed repo's changes are committed on. */
export const SYNC_BRANCH_PREFIX = "fleet/sync/";

export class RepoSyncError extends Error {}

export interface RepoSyncOptions {
  platform?: Platform;
  home?: string;
  now?: () => Date;
}

function popts(o: RepoSyncOptions): { platform: Platform; home?: string } {
  return {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
}

function git(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): { status: number; out: string; err: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env,
  });
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? "").replace(/\r?\n$/, ""),
    err: (r.stderr ?? "").trim(),
  };
}

/** The listed repo's short name: its folder name, lower case, safe in a branch and a queue entry. */
export function syncName(repo: string): string {
  const n = basename(resolve(repo))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return n === "" ? "repo" : n;
}

export function syncTask(repo: string): string {
  return `${REPOSYNC_PREFIX}${syncName(repo)}`;
}

export function isSyncTask(task: string): boolean {
  return task.startsWith(REPOSYNC_PREFIX);
}

export function syncBranchOf(repo: string): string {
  return `${SYNC_BRANCH_PREFIX}${syncName(repo)}`;
}

/** The `[[repo_sync]]` entries of the charter at `root`; none where the charter does not load. */
export function listRepoSync(
  root: string,
  o: RepoSyncOptions = {},
): RepoSyncDef[] {
  try {
    return loadCharter(root, popts(o)).charter.repo_sync;
  } catch {
    return [];
  }
}

/** The entry a queue task (`reposync:<name>`) stands for. */
export function entryOfTask(
  charter: Charter,
  task: string,
): RepoSyncDef | undefined {
  return charter.repo_sync.find((e) => syncTask(e.repo) === task);
}

function opsFile(root: string, o: RepoSyncOptions): string {
  try {
    return loadCharter(root, popts(o)).file;
  } catch (e) {
    throw new RepoSyncError(
      `this repository has no charter to list a repo in: ${(e as Error).message}`,
    );
  }
}

function isRepo(dir: string): boolean {
  return (
    existsSync(dir) &&
    statSync(dir).isDirectory() &&
    git(dir, ["rev-parse", "--is-inside-work-tree"]).out === "true"
  );
}

/** Add a `[[repo_sync]]` table to the charter's ops.toml. Resolves with the file written. */
export function addRepoSync(
  root: string,
  repo: string,
  branch: string | undefined,
  o: RepoSyncOptions = {},
): { file: string; entry: RepoSyncDef } {
  const dir = resolve(repo);
  if (!isRepo(dir)) throw new RepoSyncError(`${dir} is not a git repository`);
  const top = git(dir, ["rev-parse", "--show-toplevel"]).out;
  const folder = top === "" ? dir : resolve(top);
  const use =
    branch ?? (git(folder, ["symbolic-ref", "--short", "HEAD"]).out || "main");
  if (git(folder, ["rev-parse", "--verify", `refs/heads/${use}`]).status !== 0)
    throw new RepoSyncError(`${folder} has no branch ${use}`);
  const file = opsFile(root, o);
  if (listRepoSync(root, o).some((e) => resolve(e.repo) === folder))
    throw new RepoSyncError(`${folder} is already listed`);
  if (listRepoSync(root, o).some((e) => syncName(e.repo) === syncName(folder)))
    throw new RepoSyncError(
      `another listed repo is also called ${syncName(folder)}; rename one folder`,
    );
  const text = readFileSync(file, "utf8");
  const block = `[[repo_sync]]\nrepo = ${JSON.stringify(folder)}\nbranch = ${JSON.stringify(use)}\n`;
  writeFileSync(
    file,
    `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${text === "" ? "" : "\n"}${block}`,
  );
  return { file, entry: { repo: folder, branch: use } };
}

/** Remove a listed repo's `[[repo_sync]]` table. Resolves with the file written. */
export function removeRepoSync(
  root: string,
  repo: string,
  o: RepoSyncOptions = {},
): { file: string; entry: RepoSyncDef } {
  const file = opsFile(root, o);
  const want = resolve(repo);
  const found = listRepoSync(root, o).find(
    (e) => resolve(e.repo) === want || syncName(e.repo) === repo,
  );
  if (found === undefined) throw new RepoSyncError(`${repo} is not listed`);
  const lines = readFileSync(file, "utf8").split("\n");
  const out: string[] = [];
  let i = 0;
  let removed = false;
  while (i < lines.length) {
    if ((lines[i] as string).trim() === "[[repo_sync]]") {
      let j = i + 1;
      while (j < lines.length && !/^\s*\[/.test(lines[j] as string)) j++;
      const body = lines.slice(i, j).join("\n");
      if (
        !removed &&
        body.includes(JSON.stringify(found.repo)) &&
        body.includes(JSON.stringify(found.branch))
      ) {
        removed = true;
        i = j;
        while (out.length > 0 && out[out.length - 1]?.trim() === "") out.pop();
        if (j < lines.length) out.push("");
        continue;
      }
    }
    out.push(lines[i] as string);
    i++;
  }
  if (!removed)
    throw new RepoSyncError(
      `${found.repo}'s [[repo_sync]] table could not be found to remove; edit ${file} by hand`,
    );
  writeFileSync(file, out.join("\n"));
  return { file, entry: found };
}

export type CommitOutcome =
  | { kind: "nothing"; reason: string }
  | { kind: "committed"; commit: string; files: string[]; base: string };

function commitEnvFor(dir: string): NodeJS.ProcessEnv | undefined {
  return git(dir, ["var", "GIT_COMMITTER_IDENT"]).status === 0 &&
    git(dir, ["var", "GIT_AUTHOR_IDENT"]).status === 0
    ? undefined
    : {
        GIT_AUTHOR_NAME: "fleetctl",
        GIT_AUTHOR_EMAIL: "fleetctl@localhost",
        GIT_COMMITTER_NAME: "fleetctl",
        GIT_COMMITTER_EMAIL: "fleetctl@localhost",
      };
}

/**
 * Commit the listed repo's changes (tracked, untracked, deleted; not ignored) on its sync branch,
 * on top of the listed branch's tip. The repo's checkout, index and HEAD are not touched: the
 * tree is built in a temporary index. The sync branch is reset to that one commit each run, so a
 * refused change is committed afresh next time. The branch is never pushed.
 */
export function commitSyncBranch(entry: RepoSyncDef): CommitOutcome {
  const dir = entry.repo;
  if (!isRepo(dir))
    throw new RepoSyncError(`${dir} is not a git repository here`);
  const base = git(dir, [
    "rev-parse",
    "--verify",
    `refs/heads/${entry.branch}^{commit}`,
  ]);
  if (base.status !== 0)
    throw new RepoSyncError(`${dir} has no branch ${entry.branch}`);
  const tree = snapshotTree(dir, base.out);
  const baseTree = git(dir, ["rev-parse", `${base.out}^{tree}`]).out;
  if (tree === baseTree)
    return { kind: "nothing", reason: "no changes to commit" };
  const files = git(dir, [
    "diff",
    "--name-only",
    "--no-renames",
    base.out,
    tree,
  ])
    .out.split(/\r?\n/)
    .filter((l) => l !== "");
  const c = git(
    dir,
    [
      "commit-tree",
      tree,
      "-p",
      base.out,
      "-m",
      `reposync: ${syncName(dir)} (${files.length} file${files.length === 1 ? "" : "s"})`,
    ],
    commitEnvFor(dir),
  );
  if (c.status !== 0) throw new RepoSyncError(`commit-tree: ${c.err}`);
  const up = git(dir, [
    "update-ref",
    "-m",
    "reposync: commit",
    `refs/heads/${syncBranchOf(dir)}`,
    c.out,
  ]);
  if (up.status !== 0) throw new RepoSyncError(`update-ref: ${up.err}`);
  return { kind: "committed", commit: c.out, files, base: base.out };
}

/**
 * The tree of the repo's working copy as it would be committed on top of `baseCommit` (tracked,
 * untracked and deleted files; not ignored ones), built in a temporary index so the repo's own
 * index and files are not touched.
 */
function snapshotTree(dir: string, baseCommit: string): string {
  const idx = git(dir, ["rev-parse", "--git-path", "index.reposync"]).out;
  const indexFile = resolve(dir, idx);
  const env = { GIT_INDEX_FILE: indexFile };
  rmSync(indexFile, { force: true });
  try {
    const rt = git(dir, ["read-tree", baseCommit], env);
    if (rt.status !== 0) throw new RepoSyncError(`read-tree: ${rt.err}`);
    const add = git(dir, ["add", "-A"], env);
    if (add.status !== 0) throw new RepoSyncError(`git add: ${add.err}`);
    const tree = git(dir, ["write-tree"], env);
    if (tree.status !== 0) throw new RepoSyncError(`write-tree: ${tree.err}`);
    return tree.out;
  } finally {
    rmSync(indexFile, { force: true });
  }
}

export type SyncLanding =
  | { kind: "landed"; commit: string }
  | { kind: "stuck"; step: string; reason: string };

export interface LandSyncDeps {
  /** Runs a program to completion; never rejects (the land queue's `run`). */
  run: (
    cmd: string,
    args: string[],
    o: { cwd: string; timeoutMs?: number; env?: Record<string, string> },
  ) => Promise<{ code: number; output: string }>;
  /** Pushes a branch to origin without force (the land queue's `landingPush`). */
  push: (
    repo: string,
    branch: string,
  ) => Promise<{ code: number; output: string }>;
  done: (step: string, detail: string, ok?: boolean) => Promise<void>;
  has: (step: string) => boolean;
  warnings: string[];
  /** Overrides for tests: the repo's check. */
  check?: typeof runRepoCheck;
  platform?: Platform;
  home?: string;
}

/** The listed repo's working copy must hold exactly what the sync commit holds, so moving it loses nothing. */
function matchesCommit(
  dir: string,
  sync: string,
  base: string,
): string | undefined {
  const now = snapshotTree(dir, base);
  const want = git(dir, ["rev-parse", `${sync}^{tree}`]).out;
  if (now !== want)
    return "the repo changed again since its changes were committed; run fleetctl reposync run again";
  return undefined;
}

/**
 * Land the sync branch of `entry` on its listed branch: guards, fast-forward, push. Called by the
 * land queue for a `reposync:<name>` entry. Each step is recorded by `deps.done`.
 */
export async function landSyncRepo(
  entry: RepoSyncDef,
  deps: LandSyncDeps,
): Promise<SyncLanding> {
  const dir = entry.repo;
  const branch = entry.branch;
  const syncRef = `refs/heads/${syncBranchOf(dir)}`;
  const stuck = async (step: string, reason: string): Promise<SyncLanding> => {
    await deps.done(step, reason, false);
    return { kind: "stuck", step, reason };
  };
  if (!isRepo(dir))
    return stuck("merge", `${dir} is not a git repository here`);
  if (!deps.has("merge")) {
    const sync = git(dir, ["rev-parse", "--verify", `${syncRef}^{commit}`]);
    const old = git(dir, [
      "rev-parse",
      "--verify",
      `refs/heads/${branch}^{commit}`,
    ]);
    if (old.status !== 0)
      return stuck("merge", `${dir} has no branch ${branch}`);
    if (sync.status !== 0) {
      await deps.done("merge", "no sync branch to land: nothing to do");
      return { kind: "landed", commit: old.out };
    }
    if (
      git(dir, ["merge-base", "--is-ancestor", sync.out, old.out]).status === 0
    ) {
      await deps.done("merge", `already in ${branch}`);
      return { kind: "landed", commit: old.out };
    }
    // The sync branch is built on the listed branch's tip; if that moved, the commit is stale.
    if (
      git(dir, ["merge-base", "--is-ancestor", old.out, sync.out]).status !== 0
    )
      return stuck(
        "merge",
        `${branch} moved on since the changes were committed; run fleetctl reposync run again`,
      );
    // Guard 1: the config files a change must not touch without being named (nothing is named here).
    const found = configTampering(dir, old.out, sync.out, "");
    if (found.length > 0)
      return stuck(
        "merge",
        `refused by the merge guard: the change touches ${found.join(", ")}; make that change by hand, or take it out of the repo and run fleetctl reposync run again`,
      );
    // Guard 2: the repo's own check on the tree that would be main.
    const check = await (deps.check ?? runRepoCheck)(
      dir,
      sync.out,
      `reposync-${syncName(dir)}`,
      undefined,
      { home: deps.home },
    );
    if (check.ran && !check.ok)
      return stuck(
        "merge",
        `refused by the merge guard: the check failed at "${check.step}": ${check.output.split(/\r?\n/).slice(-8).join(" | ")}`,
      );
    const where = checkedOutAt(dir, branch);
    if (where !== undefined) {
      const same = matchesCommit(where, sync.out, old.out);
      if (same !== undefined) return stuck("merge", same);
      // The working copy's changes are in the sync commit; put the copy back to its tip, then the
      // fast-forward brings them in as the commit.
      const adds = git(where, [
        "diff",
        "--name-only",
        "--diff-filter=A",
        "--no-renames",
        old.out,
        sync.out,
      ])
        .out.split(/\r?\n/)
        .filter((l) => l !== "");
      const reset = git(where, ["reset", "--hard", "--quiet", "HEAD"]);
      if (reset.status !== 0)
        return stuck("merge", `could not reset ${where}: ${reset.err}`);
      for (const f of adds) rmSync(resolve(where, f), { force: true });
      const ff = git(where, ["merge", "--ff-only", "--quiet", sync.out]);
      if (ff.status !== 0)
        return stuck(
          "merge",
          `could not move ${where} to the sync commit: ${ff.err || ff.out}; the changes are on ${syncBranchOf(dir)}`,
        );
    } else {
      const up = git(dir, [
        "update-ref",
        "-m",
        "reposync: land",
        `refs/heads/${branch}`,
        sync.out,
        old.out,
      ]);
      if (up.status !== 0)
        return stuck("merge", `${branch} changed while landing: ${up.err}`);
    }
    await deps.done(
      "merge",
      `merged into ${branch} (${sync.out.slice(0, 12)})`,
    );
  }

  if (!deps.has("push")) {
    const remote = git(dir, ["remote", "get-url", "origin"]);
    if (remote.status !== 0)
      await deps.done("push", "not pushed: no origin remote");
    else {
      const refused = publicPushProblem(dir, [`refs/heads/${branch}`]);
      if (refused !== undefined) return stuck("push", refused);
      const t = takeOrigin(dir, branch);
      if (t.outcome === "conflict")
        return stuck(
          "push",
          `${branch} and origin's ${branch} conflict in ${t.files.join(", ")}; merge them by hand`,
        );
      const p = await deps.push(dir, branch);
      if (p.code !== 0)
        return stuck("push", `git push origin ${branch} failed: ${p.output}`);
      await deps.done("push", `pushed ${branch} to origin`);
    }
  }
  const head = git(dir, ["rev-parse", `refs/heads/${branch}`]).out;
  return { kind: "landed", commit: head };
}

function checkedOutAt(root: string, branch: string): string | undefined {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  let dir: string | undefined;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) dir = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return undefined;
}

export interface RepoSyncRun {
  repo: string;
  branch: string;
  outcome: "nothing" | "landed" | "refused" | "waiting" | "error";
  commit?: string;
  files?: number;
  reason?: string;
}

/** Record one `reposync.run` in the ledger of the spacedock at `root`; never throws. */
export async function recordRun(
  root: string,
  run: RepoSyncRun,
  o: RepoSyncOptions = {},
): Promise<void> {
  try {
    await appendEvent(
      root,
      { kind: REPOSYNC_RUN_EVENT, actor: "fleetctl", data: { ...run } },
      popts(o),
    );
  } catch {
    // a record, not a step
  }
}

export interface LastRun {
  repo: string;
  branch: string;
  last?: { at: string; outcome: string; reason?: string; commit?: string };
}

/** The listed repos and the last `reposync.run` recorded for each. */
export function repoSyncStatus(
  root: string,
  o: RepoSyncOptions = {},
): LastRun[] {
  const entries = listRepoSync(root, o);
  let records: ReturnType<typeof readLedger>["records"] = [];
  try {
    records = readLedger(ledgerPath(root, popts(o))).records;
  } catch {
    records = [];
  }
  return entries.map((e) => {
    let last: LastRun["last"];
    for (const r of records) {
      if (r.kind !== REPOSYNC_RUN_EVENT) continue;
      const d = (r.data ?? {}) as Record<string, unknown>;
      if (d.repo !== e.repo) continue;
      last = {
        at: r.ts,
        outcome: String(d.outcome ?? "?"),
        ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
        ...(typeof d.commit === "string" ? { commit: d.commit } : {}),
      };
    }
    return { repo: e.repo, branch: e.branch, ...(last ? { last } : {}) };
  });
}
