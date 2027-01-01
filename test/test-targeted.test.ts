import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedFiles,
  isDoc,
  PLAIN_WORDS_TEST,
  targetedTests,
} from "../scripts/test-targeted.ts";

test("any Markdown path is a document, on either slash", () => {
  expect(isDoc("docs/development.md")).toBe(true);
  expect(isDoc("docs\\agents\\domain.md")).toBe(true);
  expect(isDoc("AGENTS.md")).toBe(true);
  expect(isDoc("src/cli.ts")).toBe(false);
});

test("a changed document adds the plain-words test", () => {
  expect(targetedTests(["test/a.test.ts"], ["docs/development.md"])).toEqual([
    "test/a.test.ts",
    PLAIN_WORDS_TEST,
  ]);
});

test("no changed document leaves the list alone", () => {
  expect(targetedTests(["test/a.test.ts"], ["src/cli.ts"])).toEqual([
    "test/a.test.ts",
  ]);
  expect(targetedTests([], [])).toEqual([]);
});

test("the plain-words test is not added twice", () => {
  expect(targetedTests([PLAIN_WORDS_TEST], ["GLOSSARY.md"])).toEqual([
    PLAIN_WORDS_TEST,
  ]);
});

test("the plain-words test is the file `check:plain-words` runs", async () => {
  const pkg = await Bun.file("package.json").json();
  expect(pkg.scripts["check:plain-words"]).toBe(`bun test ${PLAIN_WORDS_TEST}`);
  expect(pkg.scripts["test:targeted"]).toBe("bun scripts/test-targeted.ts");
});

const repos: string[] = [];
afterAll(() => {
  for (const r of repos) rmSync(r, { recursive: true, force: true });
});

// Task P32.SS1.SH2.T19: the branch holds main's later work and a branch main then merged by itself, so git has two
// merge bases, and a diff from either one lists what came in with the other.
test("the changed files are the branch's own when it has two merge bases with main", () => {
  const repo = mkdtempSync(join(tmpdir(), "targeted-"));
  repos.push(repo);
  const git = (...args: string[]) => {
    const r = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
      { cwd: repo, encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file: string) => {
    writeFileSync(join(repo, file), `${file}\n`);
    git("add", file);
    git("commit", "-qm", file);
  };
  git("init", "-q", "-b", "main");
  commit("README");
  git("checkout", "-qb", "work");
  commit("own.txt");
  git("checkout", "-qb", "other", "main");
  commit("other.txt");
  git("checkout", "-q", "main");
  commit("main.txt");
  git("checkout", "-q", "work");
  git("merge", "-q", "--no-edit", "main");
  git("merge", "-q", "--no-edit", "other");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-edit", "other");
  git("checkout", "-q", "work");
  expect(git("merge-base", "--all", "main", "work").split("\n")).toHaveLength(
    2,
  );
  expect(changedFiles(repo)).toEqual(["own.txt"]);
}, 30_000);
