// Task P32.SS1.SH2.T16: a branch holding another branch that was merged into main by itself has two merge bases
// with main, and a diff from either one lists what came in with the other. Everything that lists a branch's
// files by where it left main is asked here for the branch's own work alone. Real git in throwaway repositories.
// The same command on macOS and Windows: bun test ./test/fork-point.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { berthDiff } from "../src/berth-diff.ts";
import { activeTasks } from "../src/clashes.ts";
import { commission } from "../src/commission.ts";
import { branchChanges, quietLoopRun } from "../src/empty-done.ts";
import { onlySharedSince } from "../src/fleet-sync.ts";
import { nothingLeft } from "../src/land-branch.ts";
import { configTampering } from "../src/merge-guard.ts";
import { mergedProof } from "../src/merged-proof.ts";
import { changedTestFiles } from "../src/new-tests-everywhere.ts";
import type { Plan } from "../src/plan-store.ts";
import { prove } from "../src/proof.ts";
import { changedFiles as windowFiles } from "../src/window-check-pick.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-fork-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const BRANCH = "fleet/cmd/T1";

function run(cwd: string, args: string[]) {
  return spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
}

function git(cwd: string, ...args: string[]): string {
  const r = run(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

type Files = Record<string, string | null>;

function commit(repo: string, files: Files): void {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) rmSync(join(repo, f));
    else {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      writeFileSync(join(repo, f), text);
    }
  }
  git(repo, "add", "-A", "--", ...Object.keys(files));
  git(repo, "commit", "-q", "-m", "work");
}

let n = 0;
function init(files: Files = {}): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, { "README.md": "r\n", ...files });
  return repo;
}

const testOf = (name: string) =>
  `import { expect, test } from "bun:test";\nimport { v } from "./${name}.ts";\ntest("v", () => expect(v).toBe(1));\n`;

/**
 * The branch commits `own`, takes main's later work (`mine`), and holds a branch (`other`) that main then merged by
 * itself. main and the branch have two merge bases.
 */
function twoBases(own: Files, start: Files = {}): string {
  const repo = init(start);
  git(repo, "checkout", "-q", "-b", BRANCH);
  commit(repo, own);
  git(repo, "checkout", "-q", "-b", "other", "main");
  commit(repo, {
    "tsconfig.json": "{}\n",
    "b.ts": "export const v = 1;\n",
    "b.test.ts": testOf("b"),
  });
  git(repo, "checkout", "-q", "main");
  commit(repo, {
    "biome.json": "{}\n",
    "a.ts": "export const v = 1;\n",
    "a.test.ts": testOf("a"),
  });
  const before = git(repo, "rev-parse", "main");
  git(repo, "checkout", "-q", BRANCH);
  git(repo, "merge", "-q", "--no-edit", before);
  git(repo, "merge", "-q", "--no-edit", "other");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "--no-edit", "other");
  expect(
    git(repo, "merge-base", "--all", "main", BRANCH).split("\n"),
  ).toHaveLength(2);
  return repo;
}

describe("a branch with two merge bases", () => {
  test("the merge guard names no file that came in with main, and still names the branch's own", () => {
    expect(
      configTampering(twoBases({ "own.txt": "o\n" }), "main", BRANCH, ""),
    ).toEqual([]);
    expect(
      configTampering(twoBases({ Makefile: "all:\n" }), "main", BRANCH, ""),
    ).toEqual(["adds Makefile"]);
  });

  test("the merge guard counts a file the merge brings into main, though the fork does not show it", () => {
    // One side deletes the file and main changes it. The branch keeps the change; main puts the first text back.
    // git settles the two merge bases with that first text, so merging the branch brings its change into main.
    const repo = init({ "tsconfig.json": "{}\n" });
    git(repo, "checkout", "-q", "-b", "other");
    commit(repo, { "tsconfig.json": null });
    git(repo, "checkout", "-q", "main");
    commit(repo, { "tsconfig.json": '{"strict":false}\n' });
    const changed = git(repo, "rev-parse", "main");
    /** Merge `from` into what is checked out, keeping the file with `text`. */
    const settle = (from: string, text: string) => {
      expect(run(repo, ["merge", "-q", from]).status).not.toBe(0);
      writeFileSync(join(repo, "tsconfig.json"), text);
      git(repo, "add", "tsconfig.json");
      git(repo, "commit", "-q", "--no-edit");
    };
    git(repo, "checkout", "-q", "-b", BRANCH);
    settle("other", '{"strict":false}\n');
    git(repo, "checkout", "-q", "main");
    expect(git(repo, "rev-parse", "HEAD")).toBe(changed);
    settle("other", "{}\n");
    const tree = git(repo, "merge-tree", "--write-tree", "main", BRANCH);
    expect(git(repo, "diff", "--name-only", "main", tree)).toBe(
      "tsconfig.json",
    );
    expect(configTampering(repo, "main", BRANCH, "")).toEqual([
      "changes tsconfig.json",
    ]);
  });

  test("the clash check lists only the branch's own files", async () => {
    const repo = twoBases({ "own.txt": "o\n" });
    const plan = {
      items: [{ id: "T1", level: "task", status: "doing", desc: "" }],
    } as unknown as Plan;
    expect((await activeTasks(repo, plan)).map((t) => t.files)).toEqual([
      ["own.txt"],
    ]);
  });

  test("a done report counts only the branch's own files", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    git(repo, "checkout", "-q", BRANCH);
    expect(branchChanges(repo, repo)?.files).toEqual(["own.txt"]);
  });

  test("the review diff shows only the branch's own files", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    commission(repo);
    expect(berthDiff(repo, "T1").files.map((f) => f.path)).toEqual(["own.txt"]);
  });

  test("a test of what came in with main is no proof of the branch's work", async () => {
    const repo = twoBases({ "own.txt": "o\n" });
    const ran = await prove(
      "T1",
      repo,
      git(repo, "rev-parse", BRANCH),
      git(repo, "rev-parse", "main"),
      [
        { command: "bun test ./a.test.ts" },
        { command: "bun test ./b.test.ts" },
      ],
    );
    expect(ran.map((c) => [c.exit, c.shows])).toEqual([
      [0, undefined],
      [0, undefined],
    ]);
  });

  test("a squash of the branch that main changed afterwards is still seen", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    commit(repo, { "own.txt": "o\n" });
    commit(repo, { "own.txt": "changed on main\n" });
    const p = mergedProof(repo, "T1");
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("may be a squash");
  });

  test("a branch that took its own work back is not merged for what came in with main", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    git(repo, "checkout", "-q", BRANCH);
    commit(repo, { "own.txt": null });
    git(repo, "checkout", "-q", "main");
    const p = mergedProof(repo, "T1", { since: Date.parse("2020-01-01") });
    expect(p).toMatchObject({ merged: false });
  });

  test("the window check picks pages from the branch's own files", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    git(repo, "checkout", "-q", BRANCH);
    expect(windowFiles(repo)).toEqual(["own.txt"]);
  });

  test("the tests run on every machine are the branch's own", () => {
    const repo = twoBases({ "own.test.ts": "\n" });
    git(repo, "checkout", "-q", BRANCH);
    expect(changedTestFiles(repo)).toEqual(["own.test.ts"]);
  });

  test("sync sees that one side changed only the shared plan and decision files", () => {
    const shared = twoBases({ ".fleet-plan/plan.json": "{}\n" });
    expect(onlySharedSince(shared, "main", BRANCH)).toBe(true);
    const code = twoBases({ "own.txt": "o\n" });
    expect(onlySharedSince(code, "main", BRANCH)).toBe(false);
  });

  test("a branch that took its own work back has nothing left to land", () => {
    const repo = twoBases({ "own.txt": "o\n" });
    expect(nothingLeft(repo, "main", BRANCH)).toBe(false);
    git(repo, "checkout", "-q", BRANCH);
    commit(repo, { "own.txt": null });
    expect(nothingLeft(repo, "main", BRANCH)).toBe(true);
  });

  test("a quiet loop run that changed nothing is seen as quiet", () => {
    const records = [{ kind: "loop.run", data: { task: "T1" } }] as never;
    const repo = twoBases({ "own.txt": "o\n" });
    const quiet = () => quietLoopRun(repo, "T1", records, "quiet: nothing");
    expect(quiet()).toBe(false);
    git(repo, "checkout", "-q", BRANCH);
    commit(repo, { "own.txt": null });
    expect(quiet()).toBe(true);
  });

  test("merge bases that conflict: the file they conflict in reads as changed, main's other files do not", () => {
    const repo = init({ "tsconfig.json": "{}\n" });
    git(repo, "checkout", "-q", "-b", BRANCH);
    commit(repo, { "own.txt": "o\n" });
    git(repo, "checkout", "-q", "-b", "other", "main");
    commit(repo, { "tsconfig.json": '{"a":1}\n', "biome.json": "{}\n" });
    git(repo, "checkout", "-q", "main");
    commit(repo, { "tsconfig.json": '{"b":1}\n', Makefile: "all:\n" });
    const before = git(repo, "rev-parse", "main");
    /** Merge `other` into `into`, settling the conflict the same way each time. */
    const settle = (into: string) => {
      git(repo, "checkout", "-q", into);
      expect(run(repo, ["merge", "-q", "--no-ff", "other"]).status).not.toBe(0);
      writeFileSync(join(repo, "tsconfig.json"), '{"a":1,"b":1}\n');
      git(repo, "add", "tsconfig.json");
      git(repo, "commit", "-q", "--no-edit");
    };
    git(repo, "checkout", "-q", BRANCH);
    git(repo, "merge", "-q", "--no-edit", before);
    settle(BRANCH);
    settle("main");
    const bases = git(repo, "merge-base", "--all", "main", BRANCH).split("\n");
    expect(bases).toHaveLength(2);
    expect(run(repo, ["merge-tree", "--write-tree", ...bases]).status).toBe(1);
    expect(configTampering(repo, "main", BRANCH, "")).toEqual([
      "changes tsconfig.json",
    ]);
    git(repo, "checkout", "-q", BRANCH);
    expect(branchChanges(repo, repo)?.files).toEqual([
      "own.txt",
      "tsconfig.json",
    ]);
  });
});
