// Task P32.SS1.SH2.T66: every test of a Python test file (test_*.py) a branch adds or changes is run by name with
// Python's own unittest, with the work and on the default branch without it, as the Bun tests are.
//   bun test test/p32-python-new-tests.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import type { Proof } from "../src/proof.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { ReportError, report } from "../src/report.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-pytests-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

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

function write(dir: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
}

/** A build Task held to the rules, whose branch adds `files` to a default branch that holds `onMain`. */
async function built(
  files: Record<string, string>,
  onMain: Record<string, string> = {},
) {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write(repo, { "README.md": "r\n", ...onMain });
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
  await appendEvent(
    repo,
    { kind: "ship.dispatch", data: { task: "T1", proof_rules: 1 } },
    { mirrorDir: null },
  );
  write(berth, { "check.txt": "all ok\n", ...files });
  git(berth, "add", "check.txt", ...Object.keys(files));
  git(berth, "commit", "-qm", "work");
  return { repo, berth };
}

async function proofAndDone(berth: string) {
  const out: string[] = [];
  const err: string[] = [];
  await runProofCommand(["run"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: berth,
    env: {},
    callerLabels: async () => ({
      "fleet.role": "commander",
      "fleet.task": "T9",
    }),
  });
  expect(err.join("\n")).toBe("");
  const recorded = (
    JSON.parse(readFileSync(join(berth, FILE), "utf8")) as Proof
  ).new_tests;
  let refused = "";
  try {
    await report(
      { state: "done", line: "finished", proof: FILE },
      {
        cwd: berth,
        mirrorDir: null,
        push: false,
        transcripts: null,
        heredocScan: null,
        pane: null,
        fleetHome: join(base, "home"),
      },
    );
  } catch (e) {
    if (!(e instanceof ReportError)) throw e;
    refused = e.message;
  }
  return { recorded, refused, out: out.join("\n") };
}

const DOUBLE = "def double(n):\n    return n * 2\n";
const GOOD = `    def test_two_doubles(self):
        self.assertEqual(double(2), 4)
`;
const HOLLOW = `    def test_true_is_true(self):
        self.assertTrue(True)
`;
const pyTest = (...bodies: string[]) => `import unittest
from double import double


class DoubleTest(unittest.TestCase):
${bodies.join("\n")}`;

describe("a new Python test", () => {
  test("that fails without the work lets done through", async () => {
    // Beside its module in a folder of its own, as tools/test_menu_credits.py is.
    const s = await built({
      "tools/double.py": DOUBLE,
      "tools/test_double.py": pyTest(GOOD),
    });
    const r = await proofAndDone(s.berth);
    expect(r.recorded).toEqual([
      {
        file: "tools/test_double.py",
        name: "DoubleTest.test_two_doubles",
        main: "failed",
      },
    ]);
    expect(r.refused).toBe("");
  });

  test("that passes without the work is refused by name", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": pyTest(GOOD, HOLLOW),
    });
    const r = await proofAndDone(s.berth);
    expect(r.recorded?.map((t) => [t.name, t.main, t.nothing])).toEqual([
      ["DoubleTest.test_true_is_true", "passed", "not-failed"],
      ["DoubleTest.test_two_doubles", "failed", undefined],
    ]);
    expect(r.refused).toContain("test_true_is_true");
    expect(r.refused).not.toContain("test_two_doubles");
  });

  test("added second to an old file is seen", async () => {
    const s = await built(
      { "test_double.py": pyTest(GOOD, HOLLOW), "other.py": "X = 1\n" },
      { "double.py": DOUBLE, "test_double.py": pyTest(GOOD) },
    );
    const r = await proofAndDone(s.berth);
    expect(r.recorded?.map((t) => t.name)).toEqual([
      "DoubleTest.test_true_is_true",
    ]);
    expect(r.refused).toContain("test_true_is_true");
  });

  test("that passes there but fails once the changed code does nothing is allowed", async () => {
    const s = await built(
      {
        "double.py": `${DOUBLE}\ndef triple(n):\n    return n * 3\n`,
        "test_double.py": `import unittest
import double


class DoubleTest(unittest.TestCase):
    def test_thrice(self):
        self.assertEqual(double.triple(2), 6)

    def test_still_doubles(self):
        self.assertEqual(double.double(2), 4)
`,
      },
      { "double.py": DOUBLE },
    );
    const r = await proofAndDone(s.berth);
    expect(r.recorded?.map((t) => [t.name, t.main, t.nothing])).toEqual([
      ["DoubleTest.test_still_doubles", "passed", "failed"],
      ["DoubleTest.test_thrice", "failed", undefined],
    ]);
    expect(r.refused).toBe("");
  });

  test("that is skipped is recorded as skipped and does not pass unseen", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": pyTest(
        GOOD,
        `    @unittest.skip("no")\n${HOLLOW.replace("true_is_true", "never")}`,
      ),
    });
    const r = await proofAndDone(s.berth);
    expect(r.recorded?.map((t) => t.main)).toEqual(["skipped", "failed"]);
    expect(r.refused).toContain("test_never");
  });

  test("in a file Python cannot load is refused with its reason", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": `import no_such_package\n${pyTest(GOOD)}`,
    });
    const r = await proofAndDone(s.berth);
    expect(r.recorded).toEqual([
      expect.objectContaining({ file: "test_double.py", main: "not-run" }),
    ]);
    expect(r.refused).toContain("test_double.py");
    expect(r.refused).toContain("no_such_package");
    expect(r.out).toContain("no_such_package");
  });

  test("written for pytest, which unittest does not run, is refused", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": "def test_x():\n    assert True\n",
    });
    const r = await proofAndDone(s.berth);
    expect(r.refused).toContain("unittest finds no test in it");
  });

  test("that is a plain function beside a TestCase is refused by name", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": `${pyTest(GOOD)}\n\ndef test_loose():\n    assert True\n`,
    });
    const r = await proofAndDone(s.berth);
    expect(r.refused).toContain("test_loose");
    expect(r.refused).not.toContain("test_two_doubles");
  });

  test("whose class cannot be set up with the work is refused", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": pyTest(
        `    @classmethod\n    def setUpClass(cls):\n        raise RuntimeError("no server")\n`,
        GOOD,
      ),
    });
    const r = await proofAndDone(s.berth);
    expect(r.recorded?.map((t) => t.main)).toEqual(["not-run"]);
    expect(r.refused).toContain("no server");
  });

  test("is refused on a machine with no Python, and says so", async () => {
    const s = await built({
      "double.py": DOUBLE,
      "test_double.py": pyTest(GOOD),
    });
    // Programs of these names that do not work stand in front of the real ones.
    const none = join(base, "nopython");
    mkdirSync(none);
    for (const name of ["python3", "python", "py"]) {
      writeFileSync(join(none, name), "#!/bin/sh\nexit 127\n");
      chmodSync(join(none, name), 0o755);
    }
    const path = process.env.PATH;
    process.env.PATH = `${none}${delimiter}${path}`;
    try {
      const r = await proofAndDone(s.berth);
      expect(r.recorded?.map((t) => t.main)).toEqual(["not-run"]);
      expect(r.refused).toContain("there is no Python 3 on this machine");
    } finally {
      process.env.PATH = path;
    }
  });
});
