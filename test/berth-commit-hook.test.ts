// Task P10.SS1.SH1.T146: the berth's commit-msg hook. A real repository with a real linked
// worktree (a berth); the hook is installed and real `git commit` runs are refused or accepted.
// The primary checkout keeps its own hooks; the repository's own hooks still run in the berth.
//   bun test test/berth-commit-hook.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installCommitHook,
  taskSaysNoTrailers,
} from "../src/berth-commit-hook.ts";
import { parseCharter } from "../src/charter.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-commithook-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** A repository with one commit and a berth (linked worktree) on its own branch. */
function repoWithBerth(name: string, ownHooks = false) {
  const repo = join(base, name);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "commit.gpgsign", "false");
  if (ownHooks) {
    // The repository's own hooks folder, tracked, as FleetCommand's .githooks is.
    mkdirSync(join(repo, ".githooks"), { recursive: true });
    writeFileSync(
      join(repo, ".githooks", "commit-msg"),
      "#!/bin/sh\ngrep -q 'FORBIDDEN' \"$1\" && { echo 'own hook: FORBIDDEN' >&2; exit 1; }\nexit 0\n",
      { mode: 0o755 },
    );
    writeFileSync(
      join(repo, ".githooks", "pre-commit"),
      '#!/bin/sh\necho ran > "$(git rev-parse --git-dir)/own-pre-commit-ran"\nexit 0\n',
      { mode: 0o755 },
    );
    git(repo, "config", "core.hooksPath", ".githooks");
  }
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "Start");
  const berth = join(repo, ".fleet", "spacedock", "cmd-P1.T1");
  git(repo, "worktree", "add", "-q", "-b", "fleet/cmd/P1.T1", berth);
  return { repo, berth };
}

let n = 0;
function commit(cwd: string, message: string) {
  n++;
  writeFileSync(join(cwd, `f${n}.txt`), `${n}\n`);
  git(cwd, "add", ".");
  const file = join(base, `msg${n}.txt`);
  writeFileSync(file, message);
  return git(cwd, "commit", "-q", "-F", file);
}

describe("the berth's commit-msg hook, with real git commits", () => {
  test("default: Co-Authored-By is refused; other trailers and plain messages pass", () => {
    const { repo, berth } = repoWithBerth("default");
    const r = installCommitHook({ berth, noTrailers: false });
    expect(r).not.toBeNull();
    const refused = commit(
      berth,
      "Add a thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n",
    );
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("Commit refused");
    expect(refused.out).toContain("Co-Authored-By");
    expect(commit(berth, "Add a thing\n\nIt works.\n").code).toBe(0);
    expect(
      commit(berth, "Add another\n\nClaude-Session: https://claude.ai/code/x\n")
        .code,
    ).toBe(0);
    // The primary checkout is untouched: there the same message commits.
    expect(
      commit(repo, "Main\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n")
        .code,
    ).toBe(0);
  });

  test("no trailers: Claude-Session, Signed-off-by and a Key: value block are refused", () => {
    const { berth } = repoWithBerth("none");
    installCommitHook({ berth, noTrailers: true });
    const s = commit(
      berth,
      "Add a thing\n\nBody.\n\nClaude-Session: https://claude.ai/code/session_1\n",
    );
    expect(s.code).not.toBe(0);
    expect(s.out).toContain("Claude-Session");
    expect(s.out).toContain("no trailers");
    expect(commit(berth, "A\n\nSigned-off-by: X <x@y.z>\n").code).not.toBe(0);
    expect(
      commit(berth, "A\n\nbody\n\nIssue: 12\nSee-also: 13\n").code,
    ).not.toBe(0);
    expect(
      commit(berth, "A\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n")
        .code,
    ).not.toBe(0);
    expect(commit(berth, "Fix: a subject with a colon\n\nBody.\n").code).toBe(
      0,
    );
    expect(
      commit(berth, "A\n\nbody\n\n# Signed-off-by: in a comment\n").code,
    ).toBe(0);
  });

  test("the repository's own hooks still run in the berth, and the primary checkout keeps them", () => {
    const { repo, berth } = repoWithBerth("own", true);
    installCommitHook({ berth, noTrailers: true });
    // Ours refuses first.
    expect(commit(berth, "A\n\nClaude-Session: x\n").code).not.toBe(0);
    // The repository's own commit-msg is called after ours.
    const own = commit(berth, "A FORBIDDEN word\n");
    expect(own.code).not.toBe(0);
    expect(own.out).toContain("own hook: FORBIDDEN");
    // The repository's own pre-commit is forwarded.
    expect(commit(berth, "Fine\n").code).toBe(0);
    const gitDir = git(berth, "rev-parse", "--absolute-git-dir").out.trim();
    expect(gitDir).toContain("worktrees");
    expect(existsSync(join(gitDir, "own-pre-commit-ran"))).toBe(true);
    // The primary checkout still uses .githooks only.
    expect(git(repo, "config", "core.hooksPath").out.trim()).toBe(".githooks");
    expect(commit(repo, "Main\n\nClaude-Session: x\n").code).toBe(0);
  });

  test("installing twice keeps the first original and changes the setting", () => {
    const { berth } = repoWithBerth("twice", true);
    const a = installCommitHook({ berth, noTrailers: false });
    const b = installCommitHook({ berth, noTrailers: true });
    expect(b?.original).toBe(a?.original as string);
    expect(commit(berth, "A\n\nClaude-Session: x\n").code).not.toBe(0);
    expect(commit(berth, "A FORBIDDEN word\n").code).not.toBe(0);
  });

  test("the primary checkout and a non-git folder are never changed", () => {
    const { repo } = repoWithBerth("primary");
    expect(installCommitHook({ berth: repo, noTrailers: true })).toBeNull();
    expect(git(repo, "config", "--get", "core.hooksPath").code).not.toBe(0);
    const plain = join(base, "plain");
    mkdirSync(plain, { recursive: true });
    expect(installCommitHook({ berth: plain, noTrailers: true })).toBeNull();
  });
});

describe("what says no trailers", () => {
  test("the Task's description", () => {
    expect(
      taskSaysNoTrailers(
        "Tests with real hook calls. Docs. No trailers, no push.",
      ),
    ).toBe(true);
    expect(taskSaysNoTrailers("no commit trailers")).toBe(true);
    expect(taskSaysNoTrailers("Refuse trailers in commits")).toBe(false);
  });

  test("the charter's [commit] trailers", () => {
    const off = parseCharter(
      "schema_version = 1\n[commit]\ntrailers = false\n",
    );
    expect(off.commit).toEqual({ trailers: false });
    expect(parseCharter("schema_version = 1\n").commit).toBeUndefined();
    expect(() =>
      parseCharter('schema_version = 1\n[commit]\ntrailers = "no"\n'),
    ).toThrow("commit.trailers");
    expect(() =>
      parseCharter("schema_version = 1\n[commit]\nother = 1\n"),
    ).toThrow("unknown key");
  });
});
