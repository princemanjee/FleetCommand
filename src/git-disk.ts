// What `git rev-parse --show-toplevel`, `git worktree list --porcelain` and `git rev-parse
// --git-path` answer, read straight from disk so the screens start no git process for them
// (P8.SS1.SH1.T21: one FleetView refresh started ~70 git processes; on Windows each costs a
// console and memory). Every function answers `null` when it cannot tell with certainty (a bare
// repository, an unreadable file, the reftable backend) and the caller then asks git.
// Standard library only.
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gitDirsOf, readRefQuick } from "./git-refs.ts";

function readTrim(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The top level of the working tree containing `dir`, or null (not in one, or cannot tell). */
export function topLevelQuick(dir: string): string | null {
  let cur = resolve(dir);
  for (;;) {
    const dot = join(cur, ".git");
    if (existsSync(dot)) {
      try {
        if (!statSync(dot).isDirectory() && gitDirsOf(cur) === null)
          return null;
        return realpathSync.native(cur);
      } catch {
        return null;
      }
    }
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

export interface QuickWorktree {
  path: string;
  head: string;
  branch: string | null;
}

/** Every worktree of the repository at or under `dir`, main worktree first; null: ask git. */
export function worktreesQuick(dir: string): QuickWorktree[] | null {
  const top = topLevelQuick(dir);
  if (top === null) return null;
  const d = gitDirsOf(top);
  if (d === null || basename(d.commonDir).toLowerCase() !== ".git") return null;
  const mainRoot = dirname(d.commonDir);
  const out: QuickWorktree[] = [];
  const one = (path: string, headFile: string): boolean => {
    const text = readTrim(headFile);
    if (text === undefined) return false;
    const m = /^ref:\s*(\S+)$/.exec(text);
    if (m !== null) {
      const ref = m[1] as string;
      const sha = readRefQuick(mainRoot, ref);
      if (typeof sha !== "string") return false;
      out.push({
        path,
        head: sha,
        branch: ref.startsWith("refs/heads/")
          ? ref.slice("refs/heads/".length)
          : null,
      });
      return true;
    }
    if (!SHA.test(text)) return false;
    out.push({ path, head: text, branch: null });
    return true;
  };
  if (!one(mainRoot, join(d.commonDir, "HEAD"))) return null;
  const wtDir = join(d.commonDir, "worktrees");
  if (existsSync(wtDir)) {
    let ids: string[];
    try {
      ids = readdirSync(wtDir);
    } catch {
      return null;
    }
    for (const id of ids.sort()) {
      const gd = readTrim(join(wtDir, id, "gitdir"));
      if (gd === undefined || gd === "") return null;
      if (!one(dirname(gd), join(wtDir, id, "HEAD"))) return null;
    }
  }
  return out;
}

/**
 * Where git keeps `name` for the worktree at `dir` (`git rev-parse --git-path <name>`), for names
 * that are private to a worktree (not under refs/ or in the shared files); null: ask git.
 */
export function gitPathQuick(dir: string, name: string): string | null {
  const d = gitDirsOf(dir);
  return d === null ? null : join(d.gitDir, name);
}
