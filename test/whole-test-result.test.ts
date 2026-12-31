// A build branch is accepted only with a clean whole test on its exact commit (task P31.SS1.SH1.T28). Throwaway
// repositories and FLEET_HOME; the whole test is the real scripts/test-all.ts, run in the throwaway repository.
// The same command on macOS and Windows: bun test test/whole-test-result.test.ts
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
import { join, resolve } from "node:path";
import { commission } from "../src/commission.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";
import {
  outcomeOf,
  recordOwnerWord,
  WHOLE_TEST_KEY,
  wholeTestGate,
} from "../src/whole-test-result.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-whole-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TEST_ALL = resolve(import.meta.dir, "..", "scripts", "test-all.ts");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(repo: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "c");
  return git(repo, "rev-parse", "HEAD");
}

const PASS = `import { test } from "bun:test";\ntest("ok", () => {});\n`;
const RED = (name: string) =>
  `import { expect, test } from "bun:test";\ntest("${name}", () => expect(1).toBe(2));\n`;

let n = 0;
/** A repository whose default branch tests with test-all, and Task T1's branch checked out with one commit. */
async function repo(
  o: { main?: Record<string, string>; script?: string } = {},
): Promise<string> {
  const root = join(base, `repo${n++}`);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  commit(root, {
    "package.json": JSON.stringify({
      scripts: { test: o.script ?? `bun ${TEST_ALL}` },
    }),
    ".gitignore": ".fleet/\n.silo/\n",
    "a.test.ts": PASS,
    ...o.main,
  });
  commission(root);
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "commissioned");
  await runPlanCommand("plan", ["init", "--root", root], {
    out: () => {},
    err: () => {},
  });
  await addItem(root, { level: "epic", id: "P1", title: "E" });
  await addItem(root, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(root, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(root, { level: "task", id: "T1", parent: "S1", title: "T" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "plan");
  git(root, "checkout", "-q", "-b", "fleet/cmd/T1");
  commit(root, { "work.ts": "export const x = 1;\n" });
  return root;
}

/** The whole test, as `bun run test` runs it, or with file names. */
function wholeTest(root: string, ...files: string[]): number {
  const env = { ...process.env };
  delete env.FLEET_TEST_LOCK_HELD;
  env.FLEET_TEST_LOCK = join(base, "lock");
  const r = spawnSync(process.execPath, [TEST_ALL, ...files], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  return r.status ?? -1;
}

const refusal = (root: string) => wholeTestGate(root, "T1").refused;

describe("the whole-test gate", () => {
  test("refuses without a whole test, passes after one, refuses again on a new commit", async () => {
    const root = await repo();
    expect(refusal(root)).toContain("no clean whole test");
    expect(refusal(root)).toContain("bun run test");
    expect(wholeTest(root, "a.test.ts")).toBe(0);
    expect(refusal(root)).toContain("no clean whole test");
    expect(wholeTest(root)).toBe(0);
    expect(refusal(root)).toBeUndefined();
    commit(root, { "work.ts": "export const x = 2;\n" });
    expect(refusal(root)).toContain("no clean whole test");
  });

  test("a run with uncommitted work counts for nothing", async () => {
    const root = await repo();
    writeFileSync(join(root, "work.ts"), "export const x = 3;\n");
    expect(wholeTest(root)).toBe(0);
    git(root, "checkout", "-q", "work.ts");
    expect(refusal(root)).toContain("no clean whole test");
  });

  test("a red run is refused with its failing tests named", async () => {
    const root = await repo();
    commit(root, { "b.test.ts": RED("breaks here") });
    expect(wholeTest(root)).toBe(1);
    expect(refusal(root)).toContain("b.test.ts > breaks here");
    // Refused before it started (task P32.SS1.SH2.T3): the record says so, and nothing on main excuses it.
    expect(refusal(root)).toContain("the whole test did not start");
  });

  test("failures the default branch has too, on this machine, are named and do not refuse", async () => {
    // The new fault is one that only the whole test finds: the source changes, its test does not.
    const root = await repo({
      main: {
        "old.test.ts": RED("old fault"),
        "lib.ts": "export const one = 1;\n",
        "b.test.ts": `import { expect, test } from "bun:test";\nimport { one } from "./lib.ts";\ntest("new fault", () => expect(one).toBe(1));\n`,
      },
    });
    expect(wholeTest(root)).toBe(1);
    expect(refusal(root)).toContain("old.test.ts > old fault");
    git(root, "checkout", "-q", "main");
    expect(wholeTest(root)).toBe(1);
    git(root, "checkout", "-q", "fleet/cmd/T1");
    const g = wholeTestGate(root, "T1");
    expect(g.refused).toBeUndefined();
    expect(g.lines.join(" ")).toContain("old.test.ts > old fault");
    commit(root, { "lib.ts": "export const one = 2;\n" });
    expect(wholeTest(root)).toBe(1);
    expect(refusal(root)).toContain("b.test.ts > new fault");
    expect(refusal(root)).toContain(
      "Not counted, failing on the default branch",
    );
  });

  test("a record another machine put on the Task counts", async () => {
    const root = await repo();
    expect(wholeTest(root)).toBe(0);
    const detail = findItem(requirePlan(root), "T1").detail;
    expect(typeof detail?.[WHOLE_TEST_KEY]).toBe("string");
    rmSync(join(root, ".fleet", "whole-test-results"), { recursive: true });
    expect(refusal(root)).toBeUndefined();
  });

  test("the owner's word passes that commit only", async () => {
    const root = await repo();
    await recordOwnerWord(root, "T1", "land it");
    expect(refusal(root)).toBeUndefined();
    commit(root, { "work.ts": "export const x = 4;\n" });
    expect(refusal(root)).toContain("no clean whole test");
  });

  test("a notes-only branch and a repository without test-all are not asked", async () => {
    const other = await repo({ script: "bun test" });
    expect(refusal(other)).toBeUndefined();
    const notes = await repo();
    git(notes, "checkout", "-q", "main");
    git(notes, "branch", "-q", "-D", "fleet/cmd/T1");
    git(notes, "checkout", "-q", "-b", "fleet/cmd/T1");
    commit(notes, { "notes.md": "x\n" });
    expect(refusal(notes)).toBeUndefined();
  });

  test("task accept refuses, goes through after the command, and refuses again after a commit", async () => {
    const root = await repo();
    const accept = async () => {
      const said: string[] = [];
      const code = await runTaskAccept(
        ["T1", "good", "--proof-override", "no proof in this test"],
        {
          out: (l) => said.push(l),
          err: (l) => said.push(l),
          cwd: root,
          env: { CLAUDECODE: "1" },
          land: false,
          callerRole: async () => undefined,
        },
      );
      return { code, said: said.join("\n") };
    };
    const first = await accept();
    expect(first.code).toBe(1);
    expect(first.said).toContain("not accepted");
    expect(first.said).toContain("bun run test");
    expect(wholeTest(root)).toBe(0);
    expect((await accept()).code).toBe(0);
    commit(root, { "work.ts": "export const x = 5;\n" });
    const third = await accept();
    expect(third.code).toBe(1);
    expect(third.said).toContain("no clean whole test");
  });

  test("land retry refuses and names the command", async () => {
    const root = await repo();
    const err: string[] = [];
    const code = await runLandCommand(["retry", "T1", "--root", root], {
      out: () => {},
      err: (l) => err.push(l),
      callerRole: async () => undefined,
      env: {},
      cwd: root,
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("bun run test");
  });
});

describe("outcomeOf", () => {
  const group = { exitCode: 1 };

  test("a file that passed when run again is no failure; a crash and a time limit are", () => {
    expect(
      outcomeOf(
        [
          {
            ...group,
            exitCode: 0,
            failures: [{ file: "./a.test.ts", tests: ["x"] }],
          },
        ],
        [],
      ),
    ).toEqual({ failures: [], unnamed: [] });
    expect(
      outcomeOf([{ ...group, crashedFiles: ["./a.test.ts"] }], []).failures,
    ).toEqual(["a.test.ts > crashed Bun"]);
    expect(outcomeOf([{ ...group, timedOut: true }], []).unnamed).toHaveLength(
      1,
    );
  });
});
