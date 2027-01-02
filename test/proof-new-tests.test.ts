// Task P32.SS1.SH2.T53: every test a branch adds is run on the default branch without the work, and `report done` and
// `task accept` refuse while a new one passes there too.
//   bun test test/proof-new-tests.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import type { Proof } from "../src/proof.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { ReportError, report } from "../src/report.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-newtests-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const FILE = ".fleet/proof/T1.json";
const DESC = "Try it: (1) Run `cat check.txt && grep -qw ok check.txt`.";
let n = 0;

/** A repository with build Task T1 and its berth; `rules`: dispatched with the two newer rules. */
async function sample(rules = true, onMain: Record<string, string> = {}) {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  for (const [f, text] of Object.entries({ "README.md": "r\n", ...onMain }))
    writeFileSync(join(repo, f), text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: "T1",
    parent: "S1",
    title: "T",
    desc: DESC,
  });
  const berth = getBerth(repo, "T1").berth.path;
  if (rules)
    await appendEvent(
      repo,
      { kind: "ship.dispatch", data: { task: "T1", proof_rules: 1 } },
      { mirrorDir: null },
    );
  if (onMain["check.txt"] === undefined) {
    writeFileSync(join(berth, "check.txt"), "all ok\n");
    git(berth, "add", "check.txt");
    git(berth, "commit", "-qm", "check");
  }
  return { repo, berth };
}

async function proof(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
    callerLabels: async () => ({
      "fleet.role": "commander",
      "fleet.task": "T9",
    }),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const done = (cwd: string) =>
  report(
    { state: "done", line: "finished", proof: FILE },
    {
      cwd,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
    },
  );
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ReportError) return e.message;
    throw e;
  }
  throw new Error("not refused");
}

/** Accept T1, with step 1 tried by another agent on the head first. */
async function accept(s: { repo: string; berth: string }, ...flags: string[]) {
  await proof(
    ["tried", "T1", "--step", "1", "--result", "pass", "--on", "mac", "ok"],
    s.repo,
  );
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen", "working", ...flags], {
    out: () => {},
    err: (l) => err.push(l),
    cwd: s.repo,
    env: flags.includes("--owner-override") ? {} : { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, err: err.join("\n") };
}

const GOOD = "the double of two is four";
const HOLLOW = "a number is a number";
const DOUBLE = "export const double = (n: number) => n * 2;\n";

const testFile = (
  names: string[],
) => `import { describe, expect, test } from "bun:test";
import { double } from "./double.ts";
describe("double", () => {
${names
  .map((name) =>
    name === GOOD
      ? `  test("${name}", () => expect(double(2)).toBe(4));`
      : `  test("${name}", () => expect(typeof 2).toBe("number"));`,
  )
  .join("\n")}
});
`;

/** A Task whose branch adds `double` and a test file of it with the named tests. */
async function built(names: string[], rules = true) {
  const s = await sample(rules);
  writeFileSync(join(s.berth, "double.ts"), DOUBLE);
  writeFileSync(join(s.berth, "double.test.ts"), testFile(names));
  git(s.berth, "add", "double.ts", "double.test.ts");
  git(s.berth, "commit", "-qm", "double");
  return s;
}
const RUN = ["run", "--command", "bun test ./double.test.ts"];
const recorded = (berth: string) =>
  (JSON.parse(readFileSync(join(berth, FILE), "utf8")) as Proof).new_tests;

describe("a new test that passes without the work", () => {
  test("is recorded beside the good one, and report done refuses and names it alone", async () => {
    const s = await built([GOOD, HOLLOW]);
    const run = await proof(RUN, s.berth);
    expect(run.err).toBe("");
    expect(recorded(s.berth)).toEqual([
      { file: "double.test.ts", name: `double > ${GOOD}`, main: "failed" },
      {
        file: "double.test.ts",
        name: `double > ${HOLLOW}`,
        main: "passed",
        nothing: "not-failed",
      },
    ]);
    expect(run.out).toContain(HOLLOW);
    const said = await refusal(done(s.berth));
    expect(said).toContain(HOLLOW);
    expect(said).not.toContain(GOOD);
  });

  test("good tests alone are taken, and accepted", async () => {
    const s = await built([GOOD]);
    await proof(RUN, s.berth);
    expect(recorded(s.berth)?.map((t) => t.main)).toEqual(["failed"]);
    await done(s.berth);
    const r = await accept(s);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  test("one added after the done report is named by the accept, and --proof-override does not pass it", async () => {
    const s = await built([GOOD]);
    await proof(RUN, s.berth);
    await done(s.berth);
    writeFileSync(join(s.berth, "double.test.ts"), testFile([GOOD, HOLLOW]));
    git(s.berth, "commit", "-qam", "a hollow test");
    const r = await accept(s, "--proof-override", "fine by me");
    expect(r.code).toBe(1);
    expect(r.err).toContain(HOLLOW);
    expect((await accept(s, "--owner-override", "go")).code).toBe(0);
  });

  test("one that passes there but fails once the changed code does nothing is allowed, and recorded", async () => {
    const s = await sample(true, { "double.ts": DOUBLE });
    writeFileSync(
      join(s.berth, "double.ts"),
      `${DOUBLE}export const triple = (n: number) => n * 3;\n`,
    );
    writeFileSync(
      join(s.berth, "double.test.ts"),
      `import { expect, test } from "bun:test";\nimport * as m from "./double.ts";\ntest("three times two", () => expect(m.triple(2)).toBe(6));\ntest("double still doubles", () => expect(m.double(2)).toBe(4));\n`,
    );
    git(s.berth, "add", "double.ts", "double.test.ts");
    git(s.berth, "commit", "-qm", "triple");
    await proof(RUN, s.berth);
    expect(recorded(s.berth)).toEqual([
      { file: "double.test.ts", name: "three times two", main: "failed" },
      {
        file: "double.test.ts",
        name: "double still doubles",
        main: "passed",
        nothing: "failed",
      },
    ]);
    await done(s.berth);
    const r = await accept(s);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  test("a new test file that cannot be run test by test is refused and named", async () => {
    const s = await built([GOOD]);
    writeFileSync(
      join(s.berth, "test_double.py"),
      "def test_x():\n    assert True\n",
    );
    git(s.berth, "add", "test_double.py");
    git(s.berth, "commit", "-qm", "a python test");
    await proof(RUN, s.berth);
    expect(await refusal(done(s.berth))).toContain("test_double.py");
  });

  test("a Task dispatched without the rules is not refused", async () => {
    const s = await built([GOOD, HOLLOW], false);
    await proof(RUN, s.berth);
    expect(recorded(s.berth)).toBeUndefined();
    await done(s.berth);
    const r = await runTaskAccept(["T1", "seen"], {
      out: () => {},
      err: () => {},
      cwd: s.repo,
      env: { CLAUDECODE: "1" },
      land: false,
      callerRole: async () => undefined,
    });
    expect(r).toBe(0);
  });

  test("only the tests a branch adds to an old file are looked at", async () => {
    const old = `import { expect, test } from "bun:test";\ntest("was here", () => expect(1).toBe(1));\n`;
    const s = await sample(true, { "old.test.ts": old });
    writeFileSync(join(s.berth, "double.ts"), DOUBLE);
    writeFileSync(
      join(s.berth, "old.test.ts"),
      `${old}import { double } from "./double.ts";\ntest("${GOOD}", () => expect(double(2)).toBe(4));\n`,
    );
    git(s.berth, "add", "double.ts", "old.test.ts");
    git(s.berth, "commit", "-qm", "double");
    await proof(["run", "--command", "bun test ./old.test.ts"], s.berth);
    expect(recorded(s.berth)).toEqual([
      { file: "old.test.ts", name: GOOD, main: "failed" },
    ]);
  });

  test("a branch that changes only tests keeps its own rule", async () => {
    // The step's file is on the default branch, so the branch's own work is the test alone.
    const s = await sample(true, { "check.txt": "all ok\n" });
    writeFileSync(
      join(s.berth, "only.test.ts"),
      `import { expect, test } from "bun:test";\nimport { existsSync } from "node:fs";\ntest("check is there", () => expect(existsSync(import.meta.dir + "/check.txt")).toBe(true));\n`,
    );
    git(s.berth, "add", "only.test.ts");
    git(s.berth, "commit", "-qm", "a test");
    await proof(["run", "--command", "bun test ./only.test.ts"], s.berth);
    expect(recorded(s.berth)).toEqual([]);
  });
});
