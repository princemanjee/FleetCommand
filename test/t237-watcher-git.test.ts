// Task P10.SS1.SH1.T237: the watcher's review pass (`settleReviews`, src/review-close.ts) asked git where the default
// branch points (`symbolic-ref`, then `rev-parse --verify` for main and origin's main) for every Task in review, on
// every pass. Those refs are now read from disk (src/git-refs.ts), with git asked only when the disk cannot say.
// Whether a Task's branch is merged is the proof of task P30.SS1.SH1.T67/T89 (src/merged-proof.ts), which asks git
// itself on purpose; it is not covered here.
// bun test test/t237-watcher-git.test.ts

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitStartCount } from "../src/git-run.ts";
import { defaultTips } from "../src/review-close.ts";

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

function commit(dir: string, file: string): string {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", file);
  return git(dir, "rev-parse", "HEAD");
}

describe("the watcher's review pass", () => {
  test("the default branch's tips are read from disk: no git, and a moved main is seen", () => {
    const dir = join(base, "repo");
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    git(dir, "config", "user.email", "t@example.invalid");
    git(dir, "config", "user.name", "t");
    const first = commit(dir, "a.txt");

    const before = gitStartCount();
    expect(defaultTips(dir)).toEqual([first]);
    expect(gitStartCount() - before).toBe(0);

    // A packed ref is read too.
    git(dir, "pack-refs", "--all");
    const mid = gitStartCount();
    expect(defaultTips(dir)).toEqual([first]);
    expect(gitStartCount() - mid).toBe(0);

    // main moves: the next pass sees it at once.
    const second = commit(dir, "b.txt");
    expect(defaultTips(dir)).toEqual([second]);
  });

  test("origin's HEAD names the default branch, read from disk", () => {
    const dir = join(base, "repo");
    const tip = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", "refs/remotes/origin/trunk", tip);
    git(
      dir,
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/trunk",
    );
    const before = gitStartCount();
    expect(defaultTips(dir)).toEqual([tip]);
    expect(gitStartCount() - before).toBe(0);
  });
});
