// `fleetctl berth diff <task>`: what a Task's berth holds against the default branch, for the
// review screen (docs/verb-map.md, `worktree diff`). It reads only: nothing is fetched, staged,
// committed or checked out. The shape is the one the screens read:
//   { task, branch, target, source, machine, path, pruned, merged, scope, base, ahead, behind,
//     dirty, files: [{ path, status, additions, deletions, truncated, diff }] }
// Standard library only.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import {
  BERTH_BRANCH_PREFIX,
  type BerthOptions,
  BerthError,
  checkTaskName,
  defaultBase,
  listBerths,
} from "./berth.ts";
import { joinPath, type Platform } from "./paths.ts";
import { findRepoRoot } from "./plan-store.ts";

/** A file's diff is cut after this many lines (`truncated: true`); `--file` lifts the cut. */
export const DIFF_LINE_LIMIT = 2000;
/** An untracked file larger than this is listed without its text. */
export const UNTRACKED_BYTE_LIMIT = 256 * 1024;
/** Past this many files the rest are listed without their diff (`truncated: true`). */
export const DIFF_FILE_LIMIT = 300;

export type DiffScope = "all" | "uncommitted";
export type DiffStatus = "added" | "modified" | "deleted" | "untracked";

export interface DiffFile {
  path: string;
  status: DiffStatus;
  additions: number;
  deletions: number;
  /** True when `diff` is cut short or left out because the file is very large. */
  truncated: boolean;
  /** The unified diff from its first hunk on; empty for a binary file. */
  diff: string;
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

function git(cwd: string, args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "core.longpaths=true", "-c", "core.quotepath=false", ...args],
    { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
  );
  if (r.error)
    throw new BerthError(`git could not be started: ${r.error.message}`);
  if (r.status !== 0)
    throw new BerthError(
      `git ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout || "no output").trim()}`,
    );
  return r.stdout;
}

const STATUS: Record<string, DiffStatus> = {
  A: "added",
  D: "deleted",
};

/** A patch from its first hunk on, cut after `limit` lines. */
function hunks(patch: string, limit: number): { diff: string; cut: boolean } {
  const at = patch.search(/^@@/m);
  if (at === -1) return { diff: "", cut: false };
  const lines = patch
    .slice(at)
    .replace(/\r?\n$/, "")
    .split("\n");
  if (lines.length <= limit) return { diff: lines.join("\n"), cut: false };
  return { diff: lines.slice(0, limit).join("\n"), cut: true };
}

/** The text of an untracked file as one all-added hunk. */
function untrackedFile(dir: string, path: string, limit: number): DiffFile {
  const file: DiffFile = {
    path,
    status: "untracked",
    additions: 0,
    deletions: 0,
    truncated: false,
    diff: "",
  };
  const full = joinPath({ platform: process.platform as Platform }, dir, path);
  let text: string;
  try {
    if (!statSync(full).isFile()) return file;
    if (statSync(full).size > UNTRACKED_BYTE_LIMIT)
      return { ...file, truncated: true };
    text = readFileSync(full, "utf8");
  } catch {
    return file;
  }
  if (text === "" || text.includes("\0")) return file;
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const shown = lines.slice(0, limit);
  return {
    ...file,
    additions: lines.length,
    truncated: lines.length > limit,
    diff: [`@@ -0,0 +1,${lines.length} @@`, ...shown.map((l) => `+${l}`)].join(
      "\n",
    ),
  };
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
  const target = defaultBase(root);
  const base = git(dir, ["merge-base", target, tip]).trim();
  const [behind, ahead] = git(dir, [
    "rev-list",
    "--left-right",
    "--count",
    `${target}...${tip}`,
  ])
    .trim()
    .split(/\s+/)
    .map(Number) as [number, number];
  const status = live
    ? git(dir, ["status", "--porcelain", "-z"]).split("\0").filter(Boolean)
    : [];

  // What is compared: the whole branch with its uncommitted work, or the uncommitted work alone.
  // A berth that is gone has no working tree, so its branch tip stands in for it.
  const from = scope === "uncommitted" ? "HEAD" : base;
  const range = live ? [from] : [from, tip];
  const only = o.file === undefined ? [] : ["--", o.file];
  const files: DiffFile[] = [];
  const limit =
    o.file === undefined ? DIFF_LINE_LIMIT : Number.MAX_SAFE_INTEGER;
  if (live || scope === "all") {
    const counts = new Map<string, [number, number]>();
    for (const row of git(dir, [
      "diff",
      "--numstat",
      "--no-renames",
      "-z",
      ...range,
      ...only,
    ])
      .split("\0")
      .filter(Boolean)) {
      const [a, d, ...name] = row.split("\t");
      counts.set(name.join("\t"), [Number(a) || 0, Number(d) || 0]);
    }
    const names = git(dir, [
      "diff",
      "--name-status",
      "--no-renames",
      "-z",
      ...range,
      ...only,
    ])
      .split("\0")
      .filter(Boolean);
    for (let i = 0; i + 1 < names.length; i += 2) {
      const path = names[i + 1] as string;
      const [additions, deletions] = counts.get(path) ?? [0, 0];
      const file: DiffFile = {
        path,
        status: STATUS[(names[i] as string)[0] as string] ?? "modified",
        additions,
        deletions,
        truncated: false,
        diff: "",
      };
      if (files.length >= DIFF_FILE_LIMIT) file.truncated = true;
      else {
        const h = hunks(
          git(dir, [
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-renames",
            ...range,
            "--",
            path,
          ]),
          limit,
        );
        file.diff = h.diff;
        file.truncated = h.cut;
      }
      files.push(file);
    }
  }
  if (live) {
    const others = git(dir, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      ...only,
    ])
      .split("\0")
      .filter(Boolean);
    for (const path of others)
      files.push(
        files.length >= DIFF_FILE_LIMIT
          ? {
              path,
              status: "untracked",
              additions: 0,
              deletions: 0,
              truncated: true,
              diff: "",
            }
          : untrackedFile(dir, path, limit),
      );
  }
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
    base: git(dir, ["rev-parse", "--short", base]).trim(),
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
  return git(dir, [
    "log",
    "--reverse",
    "--format=%h%x09%s",
    `${d.target}..${tip}`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((l): ReviewCommit => {
      const [hash = "", ...rest] = l.split("\t");
      return { hash, subject: rest.join("\t") };
    });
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
