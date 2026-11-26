// P8.SS1.SH1.T19: refs are read from disk with no git process, and agree with git itself.
// bun test test/git-refs.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRefQuick, symbolicRefQuick } from "../src/git-refs.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-refs-")));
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

const repo = join(base, "r");
git(base, "init", "-q", "-b", "main", "r");
git(repo, "config", "user.email", "t@example.com");
git(repo, "config", "user.name", "t");
writeFileSync(join(repo, "a.txt"), "a");
git(repo, "add", ".");
git(repo, "commit", "-q", "-m", "one");
git(repo, "branch", "loose-one");
git(repo, "branch", "packed-one");
git(repo, "branch", "feat/nested/x");
git(repo, "pack-refs", "--all");
writeFileSync(join(repo, "a.txt"), "b");
git(repo, "commit", "-q", "-am", "two");
git(repo, "branch", "loose-two");

describe("readRefQuick", () => {
  test("agrees with git for loose, packed and nested branch refs", () => {
    for (const b of [
      "main",
      "loose-one",
      "packed-one",
      "feat/nested/x",
      "loose-two",
    ])
      expect(readRefQuick(repo, `refs/heads/${b}`)).toBe(
        git(repo, "rev-parse", `refs/heads/${b}`),
      );
  });
  test("HEAD follows the symbolic ref", () => {
    expect(readRefQuick(repo, "HEAD")).toBe(git(repo, "rev-parse", "HEAD"));
  });
  test("a missing ref is undefined, not an error", () => {
    expect(readRefQuick(repo, "refs/heads/nope")).toBeUndefined();
  });
  test("a linked worktree reads the shared refs and its own HEAD", () => {
    const wt = join(base, "wt");
    git(repo, "worktree", "add", "-q", "-b", "wt-branch", wt);
    expect(readRefQuick(wt, "refs/heads/loose-two")).toBe(
      git(repo, "rev-parse", "loose-two"),
    );
    expect(readRefQuick(wt, "HEAD")).toBe(git(wt, "rev-parse", "HEAD"));
  });
  test("a folder that is not a repository answers null (ask git)", () => {
    expect(readRefQuick(base, "refs/heads/main")).toBeNull();
  });
});

describe("symbolicRefQuick", () => {
  test("reads origin/HEAD and HEAD", () => {
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(
      repo,
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    );
    expect(symbolicRefQuick(repo, "refs/remotes/origin/HEAD")).toBe(
      "refs/remotes/origin/main",
    );
    expect(symbolicRefQuick(repo, "HEAD")).toBe("refs/heads/main");
    expect(symbolicRefQuick(repo, "refs/remotes/origin/NOPE")).toBeUndefined();
  });
});
