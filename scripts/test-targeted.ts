// `bun run test:targeted [test files...]`: run the tests for the work in this folder in seconds.
//
// Why: a worker met the plain-words rule for the docs only at the end of the ten-minute full check
// (task P10.SS1.SH1.T149). When any changed file is a document, the plain-words test
// (`bun run check:plain-words`) now runs here too, so the worker sees it at once.
// Changed files come from git (the branch against `main`, plus uncommitted and new files) unless
// `--changed <file>...` names them. Test files named on the command line run as well.
// `--everywhere` instead runs the branch's committed new and changed test files on every machine of the fleet, as a
// done report does (src/new-tests-everywhere.ts).
import { spawnSync } from "node:child_process";
import { forkPoint } from "../src/fork-point.ts";

/** The plain-words test: the same file `bun run check:plain-words` runs. */
export const PLAIN_WORDS_TEST = "test/agent-contract.test.ts";

/** True for a path the plain-words test can read: any Markdown document. */
export function isDoc(path: string): boolean {
  return path.replaceAll("\\", "/").toLowerCase().endsWith(".md");
}

/** The test files to run: the named ones, plus the plain-words test when any changed file is a document. */
export function targetedTests(named: string[], changed: string[]): string[] {
  const out = [...named];
  if (changed.some(isDoc) && !out.includes(PLAIN_WORDS_TEST)) {
    out.push(PLAIN_WORDS_TEST);
  }
  return out;
}

function git(root: string, args: string[]): string[] {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return [];
  return r.stdout.split(/\r?\n/).filter((l) => l.length > 0);
}

/** Files changed on this branch since it left `main`, plus uncommitted and new files. */
export function changedFiles(root = "."): string[] {
  // Two-dot from the fork: a fork made of two merge bases is on no branch, so `...` would look for a base again.
  const base = forkPoint(root, "main", "HEAD") ?? "main";
  return [
    ...new Set([
      ...git(root, ["diff", "--name-only", base, "HEAD"]),
      ...git(root, ["diff", "--name-only", "HEAD"]),
      ...git(root, ["ls-files", "--others", "--exclude-standard"]),
    ]),
  ];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes("--everywhere")) {
    const { newTestsEverywhere } = await import(
      "../src/new-tests-everywhere.ts"
    );
    const r = await newTestsEverywhere(".", { again: true });
    if (r === undefined) console.log("test:targeted: no new test file.");
    else {
      for (const f of r.files) console.log(f);
      console.log(`passed on: ${r.passed.join(", ") || "no machine"}`);
      if (r.refusal !== undefined) console.error(r.refusal);
      else for (const l of r.lines) console.log(l);
    }
    process.exit(r?.refusal === undefined ? 0 : 1);
  }
  const at = args.indexOf("--changed");
  const named = at === -1 ? args : args.slice(0, at);
  const changed = at === -1 ? changedFiles() : args.slice(at + 1);
  const files = targetedTests(named, changed);
  if (files.length === 0) {
    console.log("test:targeted: no test files named and no document changed.");
    process.exit(0);
  }
  if (files.includes(PLAIN_WORDS_TEST) && !named.includes(PLAIN_WORDS_TEST)) {
    console.log(
      `test:targeted: a document changed, so ${PLAIN_WORDS_TEST} runs too.`,
    );
  }
  const r = spawnSync(
    process.execPath,
    ["test", "--timeout", "120000", ...files],
    { stdio: "inherit" },
  );
  process.exit(r.status ?? 1);
}
