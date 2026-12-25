// Task P10.SS1.SH1.T237: the watcher's review pass (`settleReviews`, src/review-close.ts) asked git, for every Task in
// review, where the default branch and the Task's branch point (`rev-parse --verify`, up to five starts) and whether one
// is in the other (`merge-base --is-ancestor`), again on every pass. Refs are now read from disk (src/git-refs.ts) and an
// ancestry answer for two commits is kept (it never changes), so a repeat pass over the same branches starts no git.
// bun test test/t237-watcher-git.test.ts

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitStartCount } from "../src/git-run.ts";
import { branchMerged } from "../src/review-close.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "t237-git-")));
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

describe("the watcher's review pass", () => {
  test("a repeat pass over unchanged branches starts no git; a moved branch is seen", () => {
    const dir = join(base, "repo");
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    git(dir, "config", "user.email", "t@example.invalid");
    git(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-q", "-m", "init");
    const ids = ["T1", "T2", "T3", "T4"];
    for (const id of ids) git(dir, "branch", `fleet/cmd/${id}`);
    // T4 gets a commit of its own: not merged.
    git(dir, "checkout", "-q", "fleet/cmd/T4");
    writeFileSync(join(dir, "b.txt"), "b\n");
    git(dir, "add", "b.txt");
    git(dir, "commit", "-q", "-m", "t4");
    git(dir, "checkout", "-q", "main");

    const pass = () => ids.map((id) => branchMerged(dir, id));
    const before = gitStartCount();
    expect(pass()).toEqual([true, true, true, false]);
    const first = gitStartCount() - before;
    // At most one ancestry question per branch and base, no ref reads.
    expect(first).toBeLessThanOrEqual(ids.length);
    const mid = gitStartCount();
    expect(pass()).toEqual([true, true, true, false]);
    expect(gitStartCount() - mid).toBe(0);

    // T4 lands on main: the next pass sees it.
    git(dir, "merge", "-q", "--ff-only", "fleet/cmd/T4");
    expect(pass()).toEqual([true, true, true, true]);
  });

  test("a branch that does not exist is not merged and starts no git", () => {
    const dir = join(base, "repo");
    const before = gitStartCount();
    expect(branchMerged(dir, "NOPE")).toBe(false);
    expect(gitStartCount() - before).toBe(0);
  });
});
