// P8.SS1.SH1.T21: the repository top level, the worktree list and a worktree's private git path are
// read from disk with no git process, and agree with git itself.
// bun test test/git-disk.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  gitPathQuick,
  topLevelQuick,
  worktreesQuick,
} from "../src/git-disk.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-disk-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const slash = (p: string) => p.split("\\").join("/").toLowerCase();

const repo = join(base, "r");
git(base, "init", "-q", "-b", "main", "r");
git(repo, "config", "user.email", "t@example.com");
git(repo, "config", "user.name", "t");
writeFileSync(join(repo, "a.txt"), "a");
git(repo, "add", ".");
git(repo, "commit", "-q", "-m", "one");
const wt1 = join(base, "wt-one");
const wt2 = join(base, "wt two");
git(repo, "worktree", "add", "-q", "-b", "fleet/x/one", wt1);
git(repo, "worktree", "add", "-q", "--detach", wt2);
mkdirSync(join(repo, "sub", "deep"), { recursive: true });
git(repo, "pack-refs", "--all");

describe("topLevelQuick", () => {
  test("agrees with git from the root, a subfolder and a linked worktree", () => {
    for (const d of [repo, join(repo, "sub", "deep"), wt1, wt2]) {
      expect(slash(topLevelQuick(d) as string)).toBe(
        slash(git(d, "rev-parse", "--show-toplevel")),
      );
    }
  });
  test("answers null outside a repository", () => {
    expect(topLevelQuick(base)).toBeNull();
  });
});

describe("worktreesQuick", () => {
  test("lists the same worktrees as git, main first, with head and branch", () => {
    const text = git(repo, "worktree", "list", "--porcelain");
    const want: { path: string; head: string; branch: string | null }[] = [];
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
      if (path !== "") want.push({ path: slash(path), head, branch });
    }
    for (const from of [repo, wt1]) {
      const got = worktreesQuick(from) ?? [];
      expect(got[0]?.path && slash(got[0].path)).toBe(want[0]?.path);
      const norm = (l: typeof want) =>
        [...l]
          .map((w) => ({ ...w, path: slash(w.path) }))
          .sort((a, b) => a.path.localeCompare(b.path));
      expect(norm(got)).toEqual(norm(want));
    }
  });
});

describe("gitPathQuick", () => {
  test("a linked worktree's private path matches git --git-path", () => {
    for (const d of [repo, wt1, wt2]) {
      const want = git(d, "rev-parse", "--git-path", "fleet-berth");
      const abs = join(d, want);
      expect(slash(gitPathQuick(d, "fleet-berth") as string)).toBe(
        slash(want.match(/^([a-zA-Z]:|\/)/) ? want : abs),
      );
    }
  });
});
