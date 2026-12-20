// `fleetctl fs tree|read|stat --task <id> [--path <p>] --json` (plan task P22.SS1.SH1.T1).
// Read-only views of a Task's berth folder, with size caps, for the Code views. A path is always
// kept inside the berth; a symlink that leaves it is refused. `--task` finds the berth through
// the spacedock registry, so `--fleet <sector>` answers for another machine from any folder.
import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { BerthError } from "./berth.ts";
import {
  GitJsonError,
  kindOf,
  resolveTaskTarget,
  safePathIn,
  safeRealFile,
} from "./git-json.ts";
import { BaseBranchError } from "./git-refs.ts";
import { PlanError } from "./plan-store.ts";

export const FS_JSON_USAGE = `Usage: fleetctl fs tree|read|stat --task <id> [--path <p>] [--repo <path>] [--json]`;
export const FS_TREE_LIMIT = 5000;
export const FS_TREE_MAX_DEPTH = 24;
export const FS_READ_LIMIT = 1024 * 1024;

export const FS_JSON_VERBS = ["tree", "read", "stat"] as const;
export type FsJsonVerb = (typeof FS_JSON_VERBS)[number];

export function isFsJsonVerb(v: string | undefined): v is FsJsonVerb {
  return v !== undefined && (FS_JSON_VERBS as readonly string[]).includes(v);
}

export interface FsEntry {
  /** Path relative to the berth, with forward slashes. */
  path: string;
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  size?: number;
}

export interface FsTree {
  task: string;
  /** The berth folder. */
  root: string;
  /** The folder this listing starts from, relative to the berth ("" for the berth itself). */
  path: string;
  entries: FsEntry[];
  truncated: boolean;
}

export interface FsRead {
  task: string;
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

export interface FsStat {
  task: string;
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
  mtime: string;
  mode: number;
  /** For a symlink, where it points. */
  linkTarget?: string;
}

function relOf(root: string, full: string): string {
  return relative(root, full).split(/[\\/]/).join("/");
}

/** List a berth folder (at `rel`) recursively, capped at FS_TREE_LIMIT entries. */
export function fsTree(task: string, root: string, rel: string): FsTree {
  const start = safePathIn(root, rel);
  const st = lstatSync(start);
  if (!st.isDirectory())
    throw new GitJsonError(
      `${JSON.stringify(rel || ".")} is not a folder in the berth`,
    );
  const entries: FsEntry[] = [];
  let truncated = false;
  // Folders are read level by level, so the cap cuts the deepest levels first and every top-level folder is
  // listed even when a huge one (node_modules) fills the rest; the result is then put in folder-by-folder order.
  const queue: { dir: string; depth: number }[] = [{ dir: start, depth: 0 }];
  for (let at = 0; at < queue.length && !truncated; at++) {
    const { dir, depth } = queue[at] as { dir: string; depth: number };
    if (depth > FS_TREE_MAX_DEPTH) {
      truncated = true;
      break;
    }
    let names: string[];
    try {
      names = readdirSorted(dir);
    } catch {
      truncated = true;
      break;
    }
    for (const name of names) {
      // A berth's `.git` is a pointer file, not code; a tree view never lists it.
      if (name === ".git") continue;
      if (entries.length >= FS_TREE_LIMIT) {
        truncated = true;
        break;
      }
      const full = join(dir, name);
      const kind = kindOf(full);
      if (kind === "other") continue;
      const relPath = relOf(root, full);
      if (kind === "symlink") {
        entries.push({ path: relPath, name, type: "symlink" });
        continue;
      }
      if (kind === "dir") {
        entries.push({ path: relPath, name, type: "dir" });
        queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      let size: number | undefined;
      try {
        size = lstatSync(full).size;
      } catch {
        size = undefined;
      }
      entries.push({
        path: relPath,
        name,
        type: "file",
        ...(size === undefined ? {} : { size }),
      });
    }
  }
  entries.sort((a, b) => {
    const pa = a.path.split("/");
    const pb = b.path.split("/");
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      const c = compareNames(pa[i] as string, pb[i] as string);
      if (c !== 0) return c;
    }
    return pa.length - pb.length;
  });
  return { task, root, path: rel, entries, truncated };
}

function compareNames(a: string, b: string): number {
  return a.toLowerCase() === b.toLowerCase()
    ? a < b
      ? -1
      : a > b
        ? 1
        : 0
    : a.toLowerCase() < b.toLowerCase()
      ? -1
      : 1;
}

function readdirSorted(dir: string): string[] {
  return [...readdirSync(dir)].sort(compareNames);
}

/** Read a file in a berth, up to FS_READ_LIMIT bytes; binary files return no content. */
export function fsRead(task: string, root: string, rel: string): FsRead {
  const full = safePathIn(root, rel);
  if (full === root)
    throw new GitJsonError("--path names a file, not the berth folder");
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(full);
  } catch {
    throw new GitJsonError(`no such file in the berth: ${rel}`);
  }
  if (st.isDirectory())
    throw new GitJsonError(`${JSON.stringify(rel)} is a folder, not a file`);
  if (!st.isFile())
    throw new GitJsonError(`${JSON.stringify(rel)} is not a regular file`);
  safeRealFile(root, rel);
  const size = st.size;
  const take = Math.min(size, FS_READ_LIMIT);
  const buf = Buffer.alloc(take);
  let fd: number | undefined;
  try {
    fd = openSync(full, constants.O_RDONLY);
    let off = 0;
    while (off < take) {
      const n = readSync(fd, buf, off, take - off, off);
      if (n <= 0) break;
      off += n;
    }
  } catch (e) {
    throw new GitJsonError(`could not read ${rel}: ${(e as Error).message}`);
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {}
  }
  const binary = buf.includes(0);
  if (binary)
    return {
      task,
      path: rel,
      size,
      binary: true,
      truncated: false,
      content: "",
    };
  return {
    task,
    path: rel,
    size,
    binary: false,
    truncated: size > FS_READ_LIMIT,
    content: buf.toString("utf8"),
  };
}

/** Stat a path inside a berth. */
export function fsStat(task: string, root: string, rel: string): FsStat {
  const full = safePathIn(root, rel);
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(full);
  } catch {
    throw new GitJsonError(`no such path in the berth: ${rel || "."}`);
  }
  const type: FsStat["type"] = st.isSymbolicLink()
    ? "symlink"
    : st.isDirectory()
      ? "dir"
      : st.isFile()
        ? "file"
        : "other";
  let linkTarget: string | undefined;
  if (type === "symlink") {
    try {
      linkTarget = readlinkSync(full);
    } catch {
      linkTarget = undefined;
    }
  }
  return {
    task,
    path: rel,
    type,
    size: st.size,
    mtime: new Date(st.mtimeMs).toISOString(),
    mode: st.mode,
    ...(linkTarget === undefined ? {} : { linkTarget }),
  };
}

interface Parsed {
  task?: string;
  repo?: string;
  path: string;
  json: boolean;
}

class UsageError extends Error {}

function parseFsArgs(args: string[]): Parsed {
  const p: Parsed = { path: "", json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") {
      p.json = true;
      continue;
    }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq === -1 ? a : a.slice(0, eq);
    if (flag !== "--task" && flag !== "--repo" && flag !== "--path")
      throw new UsageError(`unknown option ${a}`);
    const v = eq === -1 ? args[++i] : a.slice(eq + 1);
    if (v === undefined || (eq === -1 && v.startsWith("--")))
      throw new UsageError(`${flag} needs a value`);
    if (flag === "--task") p.task = v;
    else if (flag === "--repo") p.repo = v;
    else p.path = v;
  }
  if (p.task === undefined || p.task === "")
    throw new UsageError("--task <id> is required");
  return p;
}

type Io = {
  out: (line: string) => void;
  err: (line: string) => void;
  home: string;
};

/** Run `fleetctl fs tree|read|stat ...` and return the exit code. */
export async function runFsJsonCommand(
  args: string[],
  io: Io,
): Promise<number> {
  const [verb, ...rest] = args;
  try {
    if (!isFsJsonVerb(verb)) throw new UsageError(FS_JSON_USAGE);
    const p = parseFsArgs(rest);
    const target = resolveTaskTarget(p.task as string, {
      repo: p.repo,
      cwd: process.cwd(),
      home: io.home,
    });
    if (!target.live)
      throw new GitJsonError(
        `the berth for ${target.task} is gone; only its branch ${target.branch} is left`,
      );
    const root = target.dir;
    if (verb === "tree") {
      const tree = fsTree(target.task, root, p.path);
      if (p.json) io.out(JSON.stringify(tree));
      else {
        io.out(
          tree.path === ""
            ? `${target.task}: ${root}`
            : `${target.task}: ${tree.path}`,
        );
        for (const e of tree.entries)
          io.out(
            `${e.type === "dir" ? "d" : e.type === "symlink" ? "l" : "-"}\t${e.path}${e.size === undefined ? "" : `\t${e.size}`}`,
          );
        if (tree.truncated) io.out("(cut short)");
      }
      return 0;
    }
    if (verb === "read") {
      const r = fsRead(target.task, root, p.path);
      if (p.json) io.out(JSON.stringify(r));
      else if (r.binary) io.out(`${r.path}: binary (${r.size} bytes)`);
      else io.out(r.content);
      return 0;
    }
    const s = fsStat(target.task, root, p.path);
    if (p.json) io.out(JSON.stringify(s));
    else io.out(`${s.type}\t${s.size}\t${s.mtime}\t${s.path || "."}`);
    return 0;
  } catch (e) {
    if (
      e instanceof UsageError ||
      e instanceof GitJsonError ||
      e instanceof BerthError ||
      e instanceof PlanError ||
      e instanceof BaseBranchError
    ) {
      for (const l of e.message.split("\n")) io.err(`fleetctl fs: ${l}`);
      return 1;
    }
    throw e;
  }
}
