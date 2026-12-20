// Read-only git helpers for the JSON commands (`fleetctl git status|files|diff|show|log`) and for
// the tiered diffs `berth diff` shows. Nothing here fetches, stages, commits or checks out: every
// git call is a read. Standard library only, plus the berth and spacedock registries.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  BERTH_BRANCH_PREFIX,
  type Berth,
  type BerthOptions,
  checkTaskName,
  listBerths,
} from "./berth.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { findRepoRoot } from "./plan-store.ts";

export class GitJsonError extends Error {}

/** A changed line count at or below this is loaded automatically (patch inline when few files). */
export const AUTO_LINE_LIMIT = 500;
/** Above this many changed lines a file is only named (`too_large`), never loaded by default. */
export const TOO_LARGE_LINE_LIMIT = 20_000;
/** Patches are inlined only when the whole diff has at most this many files. */
export const INLINE_FILE_LIMIT = 10;
/** Past this many files the rest are still named but never carry a patch. */
export const DIFF_FILE_LIMIT = 300;
/** An untracked file read for line count is refused above this size (marked `too_large`). */
const UNTRACKED_READ_LIMIT = 32 * 1024 * 1024;

export type DiffScope = "all" | "uncommitted";
export type DiffStatus = "added" | "modified" | "deleted" | "untracked";
export type LoadMode = "auto" | "on_demand" | "too_large" | "binary";

export interface TieredFileDiff {
  path: string;
  status: DiffStatus;
  additions: number;
  deletions: number;
  /** True when `diff` is cut short or left out so an older viewer still knows there is more. */
  truncated: boolean;
  /** The unified diff from its first hunk on; empty when not inlined or binary. */
  diff: string;
  /** How this file loads: auto, on_demand, too_large or binary. */
  loadMode: LoadMode;
}

/** Run a read-only git command in `cwd`; throws `GitJsonError` on a non-zero exit. */
export function runGit(cwd: string, args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "core.longpaths=true", "-c", "core.quotepath=false", ...args],
    { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
  );
  if (r.error)
    throw new GitJsonError(`git could not be started: ${r.error.message}`);
  if (r.status !== 0)
    throw new GitJsonError(
      `git ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout || "no output").trim()}`,
    );
  return r.stdout;
}

/** Whether `git` exited 0 for a read whose answer is a yes or no (`show-ref --verify`). */
export function gitSucceeds(cwd: string, args: string[]): boolean {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return r.status === 0;
}

const STATUS: Record<string, DiffStatus> = {
  A: "added",
  D: "deleted",
};

/** The load mode a file's changed-line count and binary flag give it. */
export function loadModeOf(
  additions: number,
  deletions: number,
  binary: boolean,
): LoadMode {
  if (binary) return "binary";
  const changed = additions + deletions;
  if (changed > TOO_LARGE_LINE_LIMIT) return "too_large";
  if (changed > AUTO_LINE_LIMIT) return "on_demand";
  return "auto";
}

/** A patch from its first hunk on, uncut (the old fixed 2,000-line cut is retired). */
export function patchFromFirstHunk(patch: string): string {
  const at = patch.search(/^@@/m);
  if (at === -1) return "";
  return patch.slice(at).replace(/\r?\n$/, "");
}

export interface GitCommit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  email: string;
  date: string;
  body: string;
}

/** Commits on the task branch that `target` does not hold, oldest first (berth review's list). */
export function commitsBetween(
  dir: string,
  target: string,
  tip: string,
): { hash: string; subject: string }[] {
  return runGit(dir, [
    "log",
    "--reverse",
    "--format=%h%x09%s",
    `${target}..${tip}`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((l): { hash: string; subject: string } => {
      const [hash = "", ...rest] = l.split("\t");
      return { hash, subject: rest.join("\t") };
    });
}

/** Recent commits on the branch, newest first, optionally only those touching `file`. */
export function logCommits(
  dir: string,
  target: string,
  tip: string,
  opts: { file?: string; limit?: number } = {},
): GitCommit[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 1000));
  const args = [
    "log",
    "-n",
    String(limit),
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%b%x1e",
    `${target}..${tip}`,
  ];
  if (opts.file !== undefined) args.push("--", opts.file);
  const out = runGit(dir, args);
  return out
    .split("\x1e")
    .map((rec) => rec.replace(/^\r?\n/, ""))
    .filter((rec) => rec.trim() !== "")
    .map((rec): GitCommit => {
      const [
        hash = "",
        short = "",
        subject = "",
        author = "",
        email = "",
        date = "",
        ...body
      ] = rec.split("\x1f");
      return {
        hash: hash.trim(),
        short: short.trim(),
        subject,
        author,
        email,
        date: date.trim(),
        body: body.join("\x1f").trim(),
      };
    });
}

export interface GitCommitShow {
  hash: string;
  short: string;
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  files: {
    path: string;
    additions: number;
    deletions: number;
    binary: boolean;
  }[];
}

/** One commit's message and changed files (`git show --numstat`). */
export function showCommit(dir: string, ref: string): GitCommitShow {
  const meta = runGit(dir, [
    "log",
    "-1",
    "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b",
    ref,
  ]);
  const [
    hash = "",
    short = "",
    author = "",
    email = "",
    date = "",
    subject = "",
    ...body
  ] = meta.split("\x1f");
  const num = runGit(dir, [
    "show",
    "--numstat",
    "--format=",
    "--no-renames",
    "-z",
    ref,
  ]);
  const files: GitCommitShow["files"] = [];
  for (const row of num.split("\0").filter(Boolean)) {
    const [a = "", d = "", ...name] = row.split("\t");
    const binary = a === "-" || d === "-";
    files.push({
      path: name.join("\t"),
      additions: binary ? 0 : Number(a) || 0,
      deletions: binary ? 0 : Number(d) || 0,
      binary,
    });
  }
  return {
    hash: hash.trim(),
    short: short.trim(),
    author,
    email,
    date: date.trim(),
    subject,
    body: body.join("\x1f").trim(),
    files,
  };
}

export interface ShowFile {
  path: string;
  ref: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

/** A file's content at a commit (`<ref>:<path>`), capped at `byteLimit`. */
export function showFileAt(
  dir: string,
  ref: string,
  path: string,
  byteLimit = 1024 * 1024,
): ShowFile {
  const spec = `${ref}:${path}`;
  const type = spawnSync(
    "git",
    ["-c", "core.longpaths=true", "cat-file", "-t", spec],
    { cwd: dir, encoding: "utf8", windowsHide: true },
  );
  if (type.status !== 0 || type.stdout.trim() !== "blob")
    throw new GitJsonError(`${path} is not in ${ref}`);
  const buf = spawnSync(
    "git",
    [
      "-c",
      "core.longpaths=true",
      "-c",
      "core.quotepath=false",
      "cat-file",
      "-p",
      spec,
    ],
    { cwd: dir, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
  );
  if (buf.status !== 0)
    throw new GitJsonError(
      `git cat-file failed: ${buf.stderr?.toString("utf8").trim() || "no output"}`,
    );
  const bytes = buf.stdout ?? Buffer.alloc(0);
  const size = bytes.length;
  const binary = bytes.includes(0);
  if (binary)
    return { path, ref, size, binary: true, truncated: false, content: "" };
  const truncated = size > byteLimit;
  return {
    path,
    ref,
    size,
    binary: false,
    truncated,
    content: bytes.subarray(0, byteLimit).toString("utf8"),
  };
}

function untrackedDiff(
  dir: string,
  path: string,
  opts: { requested: boolean; inline: boolean; listed: boolean },
): TieredFileDiff {
  const file: TieredFileDiff = {
    path,
    status: "untracked",
    additions: 0,
    deletions: 0,
    truncated: false,
    diff: "",
    loadMode: "auto",
  };
  const full = resolve(dir, path);
  let size: number;
  try {
    const st = statSync(full);
    if (!st.isFile()) return file;
    size = st.size;
  } catch {
    return file;
  }
  if (size > UNTRACKED_READ_LIMIT)
    return { ...file, loadMode: "too_large", truncated: true };
  let bytes: Buffer;
  try {
    bytes = readFileSync(full);
  } catch {
    return file;
  }
  if (bytes.includes(0)) return { ...file, loadMode: "binary" };
  const text = bytes.toString("utf8");
  if (text === "") return file;
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const additions = lines.length;
  const loadMode = loadModeOf(additions, 0, false);
  const wantPatch =
    opts.listed && (opts.requested || (opts.inline && loadMode === "auto"));
  if (!wantPatch) return { ...file, additions, loadMode, truncated: true };
  return {
    ...file,
    additions,
    loadMode,
    truncated: false,
    diff: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join(
      "\n",
    ),
  };
}

export interface CollectDiffOptions {
  dir: string;
  /** Arguments for `git diff` naming the range (e.g. `[base]` or `["HEAD"]`). */
  range: string[];
  /** Only this path (then its whole patch is returned, however large). */
  file?: string;
  /** Whether the berth has a working tree (untracked files included). */
  live: boolean;
  fileLimit?: number;
}

/**
 * The changed files of a berth (or branch) with tiered diff loading: `loadMode` says how each
 * file is loaded, and patches are inlined only for files at or under 500 changed lines when the
 * diff has at most 10 files. An explicit `file` always gets its patch. Read-only.
 */
export function collectDiff(o: CollectDiffOptions): TieredFileDiff[] {
  const { dir, range } = o;
  const only = o.file === undefined ? [] : ["--", o.file];
  const fileLimit = o.fileLimit ?? DIFF_FILE_LIMIT;
  const counts = new Map<
    string,
    { additions: number; deletions: number; binary: boolean }
  >();
  for (const row of runGit(dir, [
    "diff",
    "--numstat",
    "--no-renames",
    "-z",
    ...range,
    ...only,
  ])
    .split("\0")
    .filter(Boolean)) {
    const [a = "", d = "", ...name] = row.split("\t");
    const binary = a === "-" || d === "-";
    counts.set(name.join("\t"), {
      additions: binary ? 0 : Number(a) || 0,
      deletions: binary ? 0 : Number(d) || 0,
      binary,
    });
  }
  const names = runGit(dir, [
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    ...range,
    ...only,
  ])
    .split("\0")
    .filter(Boolean);
  const tracked: {
    path: string;
    status: DiffStatus;
    additions: number;
    deletions: number;
    binary: boolean;
  }[] = [];
  for (let i = 0; i + 1 < names.length; i += 2) {
    const path = names[i + 1] as string;
    const c = counts.get(path) ?? { additions: 0, deletions: 0, binary: false };
    tracked.push({
      path,
      status: STATUS[(names[i] as string)[0] as string] ?? "modified",
      ...c,
    });
  }
  const others = o.live
    ? runGit(dir, ["ls-files", "--others", "--exclude-standard", "-z", ...only])
        .split("\0")
        .filter(Boolean)
    : [];
  const inline = tracked.length + others.length <= INLINE_FILE_LIMIT;
  const requested = o.file !== undefined;
  const files: TieredFileDiff[] = [];
  for (const t of tracked) {
    const loadMode = loadModeOf(t.additions, t.deletions, t.binary);
    const listed = files.length < fileLimit;
    const wantPatch =
      listed && !t.binary && (requested || (inline && loadMode === "auto"));
    const diff = wantPatch
      ? patchFromFirstHunk(
          runGit(dir, [
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-renames",
            ...range,
            "--",
            t.path,
          ]),
        )
      : "";
    files.push({
      path: t.path,
      status: t.status,
      additions: t.additions,
      deletions: t.deletions,
      truncated: listed ? !t.binary && !wantPatch : true,
      diff,
      loadMode,
    });
  }
  for (const path of others) {
    const listed = files.length < fileLimit;
    files.push(
      untrackedDiff(dir, path, {
        requested,
        inline: inline && listed,
        listed,
      }),
    );
  }
  return files;
}

export interface TaskTarget {
  task: string;
  /** The repository holding the berth (its spacedock root). */
  root: string;
  /** Where git runs: the berth folder, or the repository when the berth is gone. */
  dir: string;
  /** The task branch (`fleet/cmd/<task>`). */
  branch: string;
  /** True when the berth folder is present. */
  live: boolean;
  /** The berth, when the registry lists one. */
  berth?: Berth;
  /** The berth folder, or "" when the berth is gone. */
  path: string;
}

export interface ResolveTargetOptions extends BerthOptions {
  /** A repository to look in; without it the current repository and the registered spacedocks are searched. */
  repo?: string;
  /** Folder the command runs in. */
  cwd?: string;
}

/**
 * Find the berth for `task` for the read-only git and fs commands. A live berth is found through
 * the spacedock registry, so `--fleet <sector>` answers for a berth on that machine from any folder.
 * A berth that is gone is read from its branch in the repository that holds it.
 */
export function resolveTaskTarget(
  task: string,
  o: ResolveTargetOptions = {},
): TaskTarget {
  checkTaskName(task);
  const platform =
    o.platform ?? (process.platform as "win32" | "darwin" | "linux");
  const home = o.home;
  const roots: string[] = [];
  const add = (r: string | undefined) => {
    if (r === undefined) return;
    if (!roots.some((x) => x.toLowerCase() === r.toLowerCase())) roots.push(r);
  };
  if (o.repo !== undefined) {
    add(findRepoRoot(o.repo, { platform, home }));
  } else {
    try {
      add(findRepoRoot(o.cwd ?? ".", { platform, home }));
    } catch {
      // not inside a repository: the registered spacedocks follow
    }
    for (const s of listSpacedocks(home === undefined ? {} : { home }))
      if (s.exists) add(s.path);
  }
  const own = `${BERTH_BRANCH_PREFIX}${task}`;
  const missing: { root: string; berth: Berth }[] = [];
  for (const root of roots) {
    let berth: Berth | undefined;
    try {
      berth = listBerths(root, { platform, home }).find(
        (b) => b.task.toLowerCase() === task.toLowerCase(),
      );
    } catch {
      // A registered folder that cannot be read as a repository is skipped.
      continue;
    }
    if (berth !== undefined && berth.state !== "missing")
      return {
        task: berth.task,
        root,
        dir: berth.path,
        branch: berth.branch ?? own,
        live: true,
        berth,
        path: berth.path,
      };
    if (berth !== undefined) missing.push({ root, berth });
  }
  for (const root of roots) {
    if (
      gitSucceeds(root, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${own}`,
      ])
    ) {
      const berth = missing.find((m) => m.root === root)?.berth;
      return {
        task: berth?.task ?? task,
        root,
        dir: root,
        branch: own,
        live: false,
        ...(berth === undefined ? {} : { berth }),
        path: "",
      };
    }
  }
  throw new GitJsonError(
    `There is no berth or branch for ${task} on this machine yet; fleetctl berth get ${task} gives it one`,
  );
}

/** Check a path stays inside the berth root (no absolute escape, no `..` above the root). */
export function safePathIn(root: string, rel: string): string {
  const base = resolve(root);
  const full = resolve(base, rel === "" ? "." : rel);
  const back =
    full === base || full.startsWith(base.endsWith(sep) ? base : base + sep);
  if (!back)
    throw new GitJsonError(`path ${JSON.stringify(rel)} is outside the berth`);
  return full;
}

/** Real path of an existing file inside `root`, refusing a symlink that points outside. */
export function safeRealFile(root: string, rel: string): string {
  const full = safePathIn(root, rel);
  let real: string;
  let baseReal: string;
  try {
    real = realpathSync(full);
    baseReal = realpathSync(root);
  } catch {
    throw new GitJsonError(`no such file in the berth: ${rel}`);
  }
  if (
    real !== baseReal &&
    !real.startsWith(baseReal.endsWith(sep) ? baseReal : baseReal + sep)
  )
    throw new GitJsonError(
      `path ${JSON.stringify(rel)} leaves the berth through a link`,
    );
  return real;
}

/** A path's type for `fs`: file, directory, symlink or other. */
export function kindOf(path: string): "file" | "dir" | "symlink" | "other" {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return "symlink";
    if (st.isDirectory()) return "dir";
    if (st.isFile()) return "file";
    return "other";
  } catch {
    return "other";
  }
}
