// `fleetctl berth diff <task>`: what a Task's berth holds against the default branch, for the
// review screen (docs/verb-map.md, `worktree diff`). It reads only: nothing is fetched, staged,
// committed or checked out. The shape is the one the screens read:
//   { task, branch, target, source, machine, path, pruned, merged, scope, base, ahead, behind,
//     dirty, files: [{ path, status, additions, deletions, truncated, diff, loadMode }] }
// The diff itself comes from ./git-json.ts: each file carries its tier (`loadMode`) and patches
// are inlined only for auto files when there are 10 files or fewer; `truncated` stays set for
// older FleetView copies (plan task P22.SS1.SH1.T1). Standard library only.
import { spawnSync } from "node:child_process";
import {
  BERTH_BRANCH_PREFIX,
  BerthError,
  type BerthOptions,
  checkTaskName,
  listBerths,
  newestBase,
} from "./berth.ts";
import { forkPoint } from "./fork-point.ts";
import {
  collectDiff,
  commitsBetween,
  DIFF_FILE_LIMIT,
  runGit,
  type TieredFileDiff,
} from "./git-json.ts";
import { findRepoRoot } from "./plan-store.ts";

export { DIFF_FILE_LIMIT };
export type { LoadMode, TieredFileDiff } from "./git-json.ts";

export type DiffScope = "all" | "uncommitted";
export type DiffStatus = "added" | "modified" | "deleted" | "untracked";

export interface DiffFile extends TieredFileDiff {
  /** True when `diff` is cut short or left out because the file is very large. */
  truncated: boolean;
}

export interface BerthDiff {
  task: string;
  branch: string;
  /** The default branch the berth branch is compared with. */
  target: string;
  /** Always empty: a berth belongs to the spacedock's own repository, not a named source. */
  source: string;
  /** Always empty: a berth is on this machine. */
  machine: string;
  /** The berth folder; empty when it is gone. */
  path: string;
  /** True when the berth folder is gone and only the branch is left. */
  pruned: boolean;
  /** True when the target already holds every commit of the branch. */
  merged: boolean;
  scope: DiffScope;
  /** The commit the branch left the target at (short hash). */
  base: string;
  ahead: number;
  behind: number;
  /** How many uncommitted changes the berth holds. */
  dirty: number;
  files: DiffFile[];
}

export interface BerthDiffOptions extends BerthOptions {
  scope?: DiffScope;
  /** Only this file (a path inside the repository), with its whole diff. */
  file?: string;
}

/** The berth of `task` in the repository holding `repo`, against the default branch. Reads only. */
export function berthDiff(
  repo: string,
  task: string,
  o: BerthDiffOptions = {},
): BerthDiff {
  checkTaskName(task);
  const scope: DiffScope = o.scope ?? "all";
  const root = findRepoRoot(repo, { platform: o.platform, home: o.home });
  const berth = listBerths(root, o).find(
    (b) => b.task.toLowerCase() === task.toLowerCase(),
  );
  const live = berth !== undefined && berth.state !== "missing";
  const own = `${BERTH_BRANCH_PREFIX}${berth?.task ?? task}`;
  const branch = (live ? berth.branch : null) ?? own;
  // A berth that is gone leaves its branch; with neither there is nothing to show.
  const dir = live ? berth.path : root;
  const tip = live ? "HEAD" : `refs/heads/${own}`;
  if (
    !live &&
    spawnSync("git", ["show-ref", "--verify", "--quiet", tip], {
      cwd: root,
      windowsHide: true,
    }).status !== 0
  )
    throw new BerthError(
      `There is no branch for ${task} yet (no berth and no branch ${own}), so there is nothing to review; fleetctl dispatch ${task} gives it one`,
    );
  const target = newestBase(root);
  const base = runGit(dir, ["merge-base", target, tip]).trim();
  const [behind, ahead] = runGit(dir, [
    "rev-list",
    "--left-right",
    "--count",
    `${target}...${tip}`,
  ])
    .trim()
    .split(/\s+/)
    .map(Number) as [number, number];
  const status = live
    ? runGit(dir, ["status", "--porcelain", "-z"]).split("\0").filter(Boolean)
    : [];

  // What is compared: the whole branch with its uncommitted work, or the uncommitted work alone.
  // A berth that is gone has no working tree, so its branch tip stands in for it.
  // With two merge bases, `base` names one of them; the diff starts from both together.
  const from =
    scope === "uncommitted" ? "HEAD" : (forkPoint(dir, target, tip) ?? base);
  const range = live ? [from] : [from, tip];
  const files: DiffFile[] =
    live || scope === "all"
      ? collectDiff({
          dir,
          range,
          file: o.file,
          live,
          fileLimit: DIFF_FILE_LIMIT,
        })
      : [];
  return {
    task: berth?.task ?? task,
    branch,
    target,
    source: "",
    machine: "",
    path: live ? berth.path : "",
    pruned: !live,
    merged: ahead === 0,
    scope,
    base: runGit(dir, ["rev-parse", "--short", base]).trim(),
    ahead,
    behind,
    dirty: status.length,
    files,
  };
}

export interface ReviewCommit {
  hash: string;
  subject: string;
}

/** The commits the task branch holds that the default branch does not, oldest first. Reads only. */
export function berthCommits(repo: string, d: BerthDiff): ReviewCommit[] {
  const dir = d.pruned ? repo : d.path;
  const tip = d.pruned ? `refs/heads/${d.branch}` : "HEAD";
  return commitsBetween(dir, d.target, tip);
}

/** The plain-words review of a task's branch: its commits, then its changes against the default branch. */
export function reviewText(d: BerthDiff, commits: ReviewCommit[]): string[] {
  if (d.ahead === 0 && d.files.length === 0)
    return [
      `Nothing to review: ${d.task} has no commits and no changes against ${d.target} yet.`,
    ];
  const out = [
    `${d.task}: ${d.branch} against ${d.target} (${d.base}), ${d.ahead} ahead, ${d.behind} behind, ${d.dirty} uncommitted`,
    "",
    `Commits (${commits.length}):`,
    ...(commits.length === 0
      ? ["  none yet; only uncommitted changes"]
      : commits.map((c) => `  ${c.hash} ${c.subject}`)),
    "",
    `Changes (${d.files.length} file${d.files.length === 1 ? "" : "s"}):`,
  ];
  for (const f of d.files) {
    out.push(`${f.status}\t+${f.additions}\t-${f.deletions}\t${f.path}`);
    if (f.diff !== "") out.push(...f.diff.split("\n"));
    if (f.truncated) out.push("(cut short; use --file to see all of it)");
  }
  return out;
}
