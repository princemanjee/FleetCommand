// Plan task P8.SS1.SH1.T54: `fleetctl ship merge` runs the repository's check on the merged
// tree and refuses a branch that changes biome.json, tsconfig.json or the package.json
// scripts unless its Task names the file. Throwaway repositories and a throwaway FLEET_HOME
// in a temporary folder; the real fleet home is never touched.
// The same command on macOS and Windows: bun test --timeout 120000 test/ship-merge-guard.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  checkScriptBodies,
  checkSteps,
  failureOutput,
  runRepoCheck,
  scriptCycle,
} from "../src/merge-guard.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import { launchShip } from "../src/ship.ts";
import { mergeTask } from "../src/ship-merge.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-guard-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

/** The repo's package.json: `check` runs `ok`, then `gate`, which fails while `fail.txt` exists. */
const PACKAGE = {
  name: "guard-test",
  version: "1.0.0",
  scripts: {
    ok: "bun ok.js",
    gate: "bun gate.js",
    check: "bun run ok && bun run gate",
  },
};

let n = 0;
/** A repository with a check script and one accepted Task t1 (description `desc`). */
async function repoWithCheck(desc = "", launch = false): Promise<string> {
  return repoWith(desc, launch, {
    "package.json": `${JSON.stringify(PACKAGE, null, 2)}\n`,
    "ok.js": "process.exit(0);\n",
    "gate.js": [
      'const fs = require("node:fs");',
      'if (fs.existsSync("fail.txt")) { console.error("gate: fail.txt is present"); process.exit(4); }',
      // The repository's node_modules is found from the check worktree by walking up.
      'if (fs.existsSync("need-modules.txt")) require("guard-marker");',
      // Where the check ran, for the test to read.
      "if (process.env.GUARD_WHERE) fs.writeFileSync(process.env.GUARD_WHERE, process.cwd());",
      "",
    ].join("\n"),
    "biome.json": '{ "root": true }\n',
    "tsconfig.json": "{}\n",
    ".gitignore": "node_modules\n",
  });
}

/** A repository whose first commit holds `files`, with one accepted Task t1 (description `desc`). */
async function repoWith(
  desc: string,
  launch: boolean,
  files: Record<string, string>,
): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), text);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  await addItem(repo, {
    level: "task",
    id: "t1",
    parent: "s1",
    title: "Add a file",
    desc,
  });
  // The work is committed after this, so the accept is dated later than it (task P29.SS2.SH1.T1).
  await acceptItem(repo, "t1", "accepted for the test", {
    planNow: () => new Date(Date.now() + 3_600_000),
  });
  if (launch) await launchShip(repo, "s1");
  return repo;
}

/** A commit on t1's berth branch that writes `files` (null deletes the file). */
function work(repo: string, files: Record<string, string | null>) {
  const { berth } = getBerth(repo, "t1", { ship: "s1" });
  for (const [f, text] of Object.entries(files)) {
    if (text === null) unlinkSync(join(berth.path, f));
    else writeFileSync(join(berth.path, f), text);
  }
  git(berth.path, "add", "-A", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", "work t1");
}

function refusals(repo: string): string[] {
  return readLedger(ledgerPath(repo))
    .records.filter((r) => r.kind === "ship.merge-refused")
    .map((r) => String((r.data as { reason?: string }).reason));
}

/** Only the main worktree and t1's berth: the temporary one is gone. */
function worktrees(repo: string): number {
  return git(repo, "worktree", "list", "--porcelain")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree ")).length;
}

describe("ship merge runs the repository's check", () => {
  test("a merged tree that passes the check lands", async () => {
    const repo = await repoWithCheck();
    work(repo, { "one.txt": "1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "fleet/cmd/t1"),
    );
    expect(worktrees(repo)).toBe(2);
  });

  test("a failing check is refused, names the failing step and moves nothing", async () => {
    const repo = await repoWithCheck();
    work(repo, { "fail.txt": "x\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain(
      "fails the repository's check at step `bun run gate`",
    );
    expect(text).toContain("gate: fail.txt is present");
    expect(text).toContain("nothing was merged");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(worktrees(repo)).toBe(2);
    expect(refusals(repo).join("\n")).toContain("bun run gate");
  });

  test("into a launched Ship's branch, a failing check moves nothing", async () => {
    const repo = await repoWithCheck("", true);
    work(repo, { "fail.txt": "x\n" });
    const ship = "fleet/ship/sprint-s1";
    const before = git(repo, "rev-parse", ship);
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("step `bun run gate`");
    expect(git(repo, "rev-parse", ship)).toBe(before);
    expect(worktrees(repo)).toBe(2);
  });

  test("the check runs under the repository's .fleet/, never the temp folder, and finds its node_modules", async () => {
    const repo = await repoWithCheck();
    mkdirSync(join(repo, "node_modules", "guard-marker"), { recursive: true });
    writeFileSync(
      join(repo, "node_modules", "guard-marker", "index.js"),
      "module.exports = 1;\n",
    );
    work(repo, { "need-modules.txt": "1\n" });
    const where = join(base, `where${n}.txt`);
    process.env.GUARD_WHERE = where;
    try {
      const r = await cli(["ship", "merge", "t1", "--repo", repo]);
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
    } finally {
      delete process.env.GUARD_WHERE;
    }
    const ran = readFileSync(where, "utf8").trim();
    expect(ran.toLowerCase()).toStartWith(
      join(repo, ".fleet", "merge-check", "t1+").toLowerCase(),
    );
    expect(existsSync(ran)).toBe(false);
    expect(existsSync(join(repo, "node_modules", "guard-marker"))).toBe(true);
  });

  test("a leftover check worktree from an interrupted run is replaced", async () => {
    const repo = await repoWithCheck();
    mkdirSync(join(repo, ".fleet", "merge-check", "t1"), { recursive: true });
    writeFileSync(
      join(repo, ".fleet", "merge-check", "t1", "stale.txt"),
      "x\n",
    );
    work(repo, { "one.txt": "1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(existsSync(join(repo, ".fleet", "merge-check", "t1"))).toBe(false);
  });

  test("the charter's verify.check runs instead of the package.json check", async () => {
    const repo = await repoWithCheck();
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[verify]\ncheck = "bun ok.js"\n`,
    );
    // The package.json check would fail on this branch; the charter's faster one passes.
    work(repo, { "fail.txt": "x\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a failing charter verify.check is refused and names its step", async () => {
    const repo = await repoWithCheck();
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[verify]\ncheck = "bun ok.js && bun gate.js"\n`,
    );
    work(repo, { "fail.txt": "x\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("at step `bun gate.js`");
    expect(git(repo, "rev-parse", "main")).toBe(before);
  });

  test("--skip-check with the owner's words merges and records the words", async () => {
    const repo = await repoWithCheck();
    work(repo, { "fail.txt": "x\n", "biome.json": null });
    const r = await cli([
      "ship",
      "merge",
      "t1",
      "--skip-check",
      "owner said merge it anyway",
      "--repo",
      repo,
    ]);
    expect(r.code).toBe(0);
    expect(r.err.join("\n")).toContain(
      "skipped on the owner's word: owner said merge it anyway",
    );
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "fleet/cmd/t1"),
    );
    const merge = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === "ship.merge",
    );
    expect((merge?.data as { skip_check?: string }).skip_check).toBe(
      "owner said merge it anyway",
    );
  });

  test("--skip-check needs the owner's words", async () => {
    const repo = await repoWithCheck();
    work(repo, { "fail.txt": "x\n" });
    const r = await cli([
      "ship",
      "merge",
      "t1",
      "--skip-check",
      "--repo",
      repo,
    ]);
    expect(r.code).not.toBe(0);
    expect(r.err.join("\n")).toContain("--skip-check needs a value");
    const blank = await cli([
      "ship",
      "merge",
      "t1",
      "--skip-check",
      "  ",
      "--repo",
      repo,
    ]);
    expect(blank.code).not.toBe(0);
    expect(blank.err.join("\n")).toContain("owner's words");
  });

  test("a repository with no check script merges as before", async () => {
    const repo = await repoWithCheck();
    const pkg = { ...PACKAGE, scripts: { ok: "bun ok.js" } };
    git(repo, "rm", "-q", "gate.js");
    writeFileSync(join(repo, "package.json"), `${JSON.stringify(pkg)}\n`);
    git(repo, "commit", "-qam", "no check");
    work(repo, { "fail.txt": "x\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
  });
});

describe("ship merge refuses changes to the checking rules", () => {
  test("a branch that deletes biome.json is refused", async () => {
    const repo = await repoWithCheck();
    work(repo, { "biome.json": null });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("deletes biome.json");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(refusals(repo).join("\n")).toContain("deletes biome.json");
  });

  test("a branch that sets biome root:false is refused", async () => {
    const repo = await repoWithCheck();
    work(repo, { "biome.json": '{ "root": false }\n' });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes biome.json");
  });

  test("a nested biome.json added by the branch is refused", async () => {
    const repo = await repoWithCheck();
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    mkdirSync(join(berth.path, "sub"));
    work(repo, { "sub/biome.json": '{ "root": false }\n' });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("adds sub/biome.json");
  });

  test("a branch that changes tsconfig.json is refused", async () => {
    const repo = await repoWithCheck();
    work(repo, {
      "tsconfig.json": '{ "compilerOptions": { "strict": false } }\n',
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes tsconfig.json");
  });

  test("a branch that changes the package.json scripts is refused", async () => {
    const repo = await repoWithCheck();
    const pkg = {
      ...PACKAGE,
      scripts: { ...PACKAGE.scripts, check: "bun run ok" },
    };
    work(repo, { "package.json": `${JSON.stringify(pkg, null, 2)}\n` });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes the scripts in package.json");
    expect(git(repo, "rev-parse", "main")).toBe(before);
  });

  test("a package.json change outside the scripts is allowed", async () => {
    const repo = await repoWithCheck();
    const pkg = { ...PACKAGE, version: "1.0.1" };
    work(repo, { "package.json": `${JSON.stringify(pkg, null, 2)}\n` });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a change the Task's description names is allowed", async () => {
    const repo = await repoWithCheck("Turn off strict mode in tsconfig.json.");
    work(repo, {
      "tsconfig.json": '{ "compilerOptions": { "strict": false } }\n',
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("berth merge refuses the same way", async () => {
    const repo = await repoWithCheck();
    work(repo, { "biome.json": null });
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("deletes biome.json");
    expect(existsSync(join(repo, "biome.json"))).toBe(true);
  });
});

// D19: guarded defaults by ecosystem, chosen from the files present at the merge base.
const PYTHON = {
  "pyproject.toml": '[project]\nname = "py"\nversion = "1.0.0"\n',
  "ruff.toml": "line-length = 88\n",
  "app.py": "print(1)\n",
};

/** A pyproject.toml with dependencies and two tool tables (only the tool tables are guarded). */
const PYPROJECT_TEXT = [
  "[project]",
  'name = "py"',
  'version = "1.0.0"',
  'dependencies = ["requests"]',
  "",
  "[tool.ruff]",
  "line-length = 88",
  "",
  "[tool.pytest.ini_options]",
  'addopts = "-q"',
  "",
].join("\n");
const PYPROJECT_WITH_TOOLS = {
  "pyproject.toml": PYPROJECT_TEXT,
  "app.py": "print(1)\n",
};

/** A setup.cfg with metadata and three tool sections (only the tool sections are guarded). */
const SETUP_CFG = [
  "[metadata]",
  "name = py",
  "version = 1.0.0",
  "",
  "[flake8]",
  "max-line-length = 88",
  "",
  "[tool:pytest]",
  "addopts = -q",
  "",
  "[mypy-vendor.*]",
  "ignore_errors = False",
  "",
].join("\n");
const SETUP_CFG_REPO = { "setup.cfg": SETUP_CFG, "app.py": "print(1)\n" };

describe("ship merge guards every ecosystem's checking rules", () => {
  test("a Python branch that deletes ruff.toml is refused", async () => {
    const repo = await repoWith("", false, PYTHON);
    work(repo, { "ruff.toml": null });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("deletes ruff.toml");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(refusals(repo).join("\n")).toContain("deletes ruff.toml");
  });

  test("the same deletion merges when the Task names ruff.toml", async () => {
    const repo = await repoWith("Drop ruff.toml; lint moves.", false, PYTHON);
    work(repo, { "ruff.toml": null });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(existsSync(join(repo, "ruff.toml"))).toBe(false);
  });

  test("a Go branch that changes .golangci.yml is refused", async () => {
    const repo = await repoWith("", false, {
      "go.mod": "module example.com/g\n\ngo 1.22\n",
      ".golangci.yml": "linters:\n  enable: [govet]\n",
    });
    work(repo, { ".golangci.yml": "linters:\n  disable-all: true\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes .golangci.yml");
  });

  test("a Go branch that adds .golangci.yaml is refused", async () => {
    const repo = await repoWith("", false, {
      "go.mod": "module example.com/g\n\ngo 1.22\n",
    });
    work(repo, { ".golangci.yaml": "linters:\n  disable-all: true\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("adds .golangci.yaml");
  });

  test("a Rust branch is refused for clippy.toml and rustfmt.toml", async () => {
    const repo = await repoWith("", false, {
      "Cargo.toml": '[package]\nname = "r"\nversion = "0.1.0"\n',
      "clippy.toml": "too-many-arguments-threshold = 7\n",
      "rustfmt.toml": "max_width = 100\n",
    });
    work(repo, {
      "clippy.toml": null,
      "rustfmt.toml": "max_width = 200\n",
      ".rustfmt.toml": "edition = '2021'\n",
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("deletes clippy.toml");
    expect(text).toContain("changes rustfmt.toml");
    expect(text).toContain("adds .rustfmt.toml");
  });

  test("a change to Makefile is refused in any repository", async () => {
    const repo = await repoWith("", false, {
      Makefile: "check:\n\techo ok\n",
      "notes.txt": "x\n",
    });
    work(repo, { Makefile: "check:\n\ttrue\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes Makefile");
  });

  test("justfile and .pre-commit-config.yaml are refused in any repository", async () => {
    const repo = await repoWith("", false, { "notes.txt": "x\n" });
    work(repo, {
      justfile: "check:\n  true\n",
      ".pre-commit-config.yaml": "repos: []\n",
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("adds justfile");
    expect(text).toContain("adds .pre-commit-config.yaml");
  });

  test("a TypeScript branch is refused for eslint, vitest and jest configs", async () => {
    const repo = await repoWithCheck();
    work(repo, {
      "eslint.config.js": "export default [];\n",
      ".eslintrc.json": "{}\n",
      "vitest.config.ts": "export default {};\n",
      "jest.config.mjs": "export default {};\n",
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("adds eslint.config.js");
    expect(text).toContain("adds .eslintrc.json");
    expect(text).toContain("adds vitest.config.ts");
    expect(text).toContain("adds jest.config.mjs");
  });

  test("a dependency-only change to pyproject.toml merges", async () => {
    const repo = await repoWith("", false, PYPROJECT_WITH_TOOLS);
    work(repo, {
      "pyproject.toml": PYPROJECT_TEXT.replace(
        'dependencies = ["requests"]',
        'dependencies = ["requests", "httpx"]',
      ),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a change to a [tool.ruff] table is refused", async () => {
    const repo = await repoWith("", false, PYPROJECT_WITH_TOOLS);
    work(repo, {
      "pyproject.toml": PYPROJECT_TEXT.replace(
        "line-length = 88",
        "line-length = 400",
      ),
    });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "changes the tool sections in pyproject.toml",
    );
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(refusals(repo).join("\n")).toContain(
      "changes the tool sections in pyproject.toml",
    );
  });

  test("removing a [tool.*] table from pyproject.toml is refused", async () => {
    const repo = await repoWith("", false, PYPROJECT_WITH_TOOLS);
    work(repo, {
      "pyproject.toml": PYPROJECT_TEXT.replace(
        '[tool.pytest.ini_options]\naddopts = "-q"\n',
        "",
      ),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "changes the tool sections in pyproject.toml",
    );
  });

  test("a [tool.ruff] change merges when the Task names pyproject.toml", async () => {
    const repo = await repoWith(
      "Raise the line length in pyproject.toml.",
      false,
      PYPROJECT_WITH_TOOLS,
    );
    work(repo, {
      "pyproject.toml": PYPROJECT_TEXT.replace(
        "line-length = 88",
        "line-length = 120",
      ),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a pyproject.toml that no longer parses is refused", async () => {
    const repo = await repoWith("", false, PYPROJECT_WITH_TOOLS);
    work(repo, { "pyproject.toml": "[tool.ruff\nline-length = \n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "changes the tool sections in pyproject.toml",
    );
  });

  test("a change to setup.cfg's [flake8] section is refused", async () => {
    const repo = await repoWith("", false, SETUP_CFG_REPO);
    work(repo, {
      "setup.cfg": SETUP_CFG.replace(
        "max-line-length = 88",
        "max-line-length = 400",
      ),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "changes the tool sections in setup.cfg",
    );
  });

  test("setup.cfg's [tool:pytest] and [mypy-*] sections are guarded too", async () => {
    for (const [from, to] of [
      ["addopts = -q", "addopts = -q -k nothing"],
      ["ignore_errors = False", "ignore_errors = True"],
    ] as const) {
      const repo = await repoWith("", false, SETUP_CFG_REPO);
      work(repo, { "setup.cfg": SETUP_CFG.replace(from, to) });
      const r = await cli(["ship", "merge", "t1", "--repo", repo]);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(
        "changes the tool sections in setup.cfg",
      );
    }
  });

  test("a metadata-only change to setup.cfg merges", async () => {
    const repo = await repoWith("", false, SETUP_CFG_REPO);
    work(repo, {
      "setup.cfg": SETUP_CFG.replace("version = 1.0.0", "version = 1.0.1"),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("adding or deleting a metadata-only pyproject.toml or setup.cfg merges", async () => {
    const meta = {
      "pyproject.toml": '[project]\nname = "py"\nversion = "1.0.0"\n',
      "setup.cfg": "[metadata]\nname = py\n",
    };
    for (const [file, text] of Object.entries(meta)) {
      const adds = await repoWith("", false, { "app.py": "print(1)\n" });
      work(adds, { [file]: text });
      const r1 = await cli(["ship", "merge", "t1", "--repo", adds]);
      expect(r1.err).toEqual([]);
      expect(r1.code).toBe(0);
      const deletes = await repoWith("", false, {
        "app.py": "print(1)\n",
        [file]: text,
      });
      work(deletes, { [file]: null });
      const r2 = await cli(["ship", "merge", "t1", "--repo", deletes]);
      expect(r2.err).toEqual([]);
      expect(r2.code).toBe(0);
    }
  });

  test("a Poetry, PDM or Hatch dependency or version bump merges", async () => {
    const pairs: [string, string][] = [
      [
        '[tool.poetry]\nname = "py"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\nrequests = "^2.31"\n\n[tool.poetry.group.dev.dependencies]\npytest = "^8.0"\n\n[tool.ruff]\nline-length = 88\n',
        '[tool.poetry]\nname = "py"\nversion = "1.0.1"\n\n[tool.poetry.dependencies]\npython = "^3.11"\nrequests = "^2.32"\n\n[tool.poetry.group.dev.dependencies]\npytest = "^8.1"\n\n[tool.ruff]\nline-length = 88\n',
      ],
      [
        '[tool.pdm.dev-dependencies]\ntest = ["pytest>=8.0"]\n\n[tool.pdm.version]\nsource = "file"\npath = "py/__init__.py"\n',
        '[tool.pdm.dev-dependencies]\ntest = ["pytest>=8.1"]\n\n[tool.pdm.version]\nsource = "scm"\n',
      ],
      [
        '[tool.hatch.version]\npath = "py/__init__.py"\n\n[tool.hatch.metadata]\nallow-direct-references = false\n\n[tool.hatch.envs.default]\ndependencies = ["pytest"]\n',
        '[tool.hatch.version]\npath = "py/about.py"\n\n[tool.hatch.metadata]\nallow-direct-references = true\n\n[tool.hatch.envs.default]\ndependencies = ["pytest", "coverage"]\n',
      ],
    ];
    for (const [from, to] of pairs) {
      const repo = await repoWith("", false, {
        "pyproject.toml": from,
        "app.py": "print(1)\n",
      });
      work(repo, { "pyproject.toml": to });
      const r = await cli(["ship", "merge", "t1", "--repo", repo]);
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
    }
  });

  test("a [tool.ruff] change in a Poetry project is still refused", async () => {
    const text =
      '[tool.poetry]\nname = "py"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\nrequests = "^2.31"\n\n[tool.ruff]\nline-length = 88\n';
    const repo = await repoWith("", false, {
      "pyproject.toml": text,
      "app.py": "print(1)\n",
    });
    work(repo, {
      "pyproject.toml": text
        .replace('"^2.31"', '"^2.32"')
        .replace("line-length = 88", "line-length = 400"),
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "changes the tool sections in pyproject.toml",
    );
  });

  test("another ecosystem's file is not guarded where that ecosystem is absent", async () => {
    const repo = await repoWith("", false, PYTHON);
    work(repo, { "clippy.toml": "x = 1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });
});

describe("the charter's [verify] guarded files", () => {
  /** Add `[verify] guarded = <list>` to the repository's charter. */
  function guard(repo: string, list: string[]): void {
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[verify]\nguarded = ${JSON.stringify(list)}\n`,
    );
  }

  test("a change to a charter-listed file the Task does not name is refused", async () => {
    const repo = await repoWithCheck();
    guard(repo, ["lint/rules.cfg"]);
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    mkdirSync(join(berth.path, "lint"));
    work(repo, { "lint/rules.cfg": "strict = false\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "fleet/cmd/t1 adds lint/rules.cfg, which the Task's description does not name",
    );
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(refusals(repo).join("\n")).toContain("adds lint/rules.cfg");
  });

  test("a bare name is guarded at any depth and a glob matches its files", async () => {
    const repo = await repoWithCheck();
    guard(repo, ["rules.cfg", "config/*.ini"]);
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    mkdirSync(join(berth.path, "sub"));
    mkdirSync(join(berth.path, "config"));
    work(repo, {
      "sub/rules.cfg": "x\n",
      "config/tox.ini": "x\n",
      "notes.ini": "x\n",
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("adds sub/rules.cfg");
    expect(text).toContain("adds config/tox.ini");
    expect(text).not.toContain("notes.ini");
  });

  test("the same change merges when the Task names the file", async () => {
    const repo = await repoWithCheck(
      "Relax lint/rules.cfg for the new module.",
    );
    guard(repo, ["lint/rules.cfg"]);
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    mkdirSync(join(berth.path, "lint"));
    work(repo, { "lint/rules.cfg": "strict = false\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a charter list does not switch off the built-in guarded files", async () => {
    const repo = await repoWithCheck();
    guard(repo, ["lint/rules.cfg"]);
    work(repo, { "biome.json": null });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("deletes biome.json");
  });

  test("an empty list guards nothing beyond the built-in set", async () => {
    const repo = await repoWithCheck();
    guard(repo, []);
    work(repo, { "one.txt": "1\n" });
    const ok = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(ok.err).toEqual([]);
    expect(ok.code).toBe(0);
  });
});

// The file a verify.check step runs inside the repository is guarded too, so a branch
// cannot hollow out the check by editing the script it calls.
describe("the files verify.check runs", () => {
  /** Set the charter's `[verify] check` to `check`. */
  function checkWith(repo: string, check: string): void {
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[verify]\ncheck = ${JSON.stringify(check)}\n`,
    );
  }

  test("a branch that edits the script verify.check runs is refused", async () => {
    const repo = await repoWith("", false, {
      "scripts/check.js": "process.exit(0);\n",
      "notes.txt": "x\n",
    });
    checkWith(repo, "bun scripts/check.js");
    // The hollowed-out script still passes, so only the guard stops it.
    work(repo, { "scripts/check.js": "// nothing checked\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "fleet/cmd/t1 changes scripts/check.js, which the Task's description does not name",
    );
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(refusals(repo).join("\n")).toContain("changes scripts/check.js");
  });

  test("a later step's script, written with ./ and quotes, is guarded too", async () => {
    const repo = await repoWith("", false, {
      "ok.js": "process.exit(0);\n",
      "tools/lint.js": "process.exit(0);\n",
    });
    checkWith(repo, 'bun ok.js && bun "./tools/lint.js"');
    work(repo, { "tools/lint.js": "\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes tools/lint.js");
  });

  test("the makefile a make step names with -f is guarded", async () => {
    const repo = await repoWith("", false, {
      "build/ci.mk": "check:\n\techo ok\n",
    });
    checkWith(repo, "make -f build/ci.mk check");
    work(repo, { "build/ci.mk": "check:\n\ttrue\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes build/ci.mk");
  });

  test("the same edit merges when the Task names the script", async () => {
    const repo = await repoWith("Speed up scripts/check.js.", false, {
      "scripts/check.js": "process.exit(0);\n",
    });
    checkWith(repo, "bun scripts/check.js");
    work(repo, { "scripts/check.js": "process.exit(0); // faster\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  /** A repository whose package.json `check` runs `lint`, which runs scripts/x.ts. */
  const VIA_SCRIPTS = {
    "package.json": `${JSON.stringify({ name: "s", scripts: { check: "bun run lint", lint: "bun scripts/x.ts" } }, null, 2)}\n`,
    "scripts/x.ts": "process.exit(0);\n",
  };

  test("with no charter check, a file the package.json check script runs is guarded", async () => {
    const repo = await repoWith("", false, VIA_SCRIPTS);
    work(repo, { "scripts/x.ts": "// nothing checked\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes scripts/x.ts");
    expect(git(repo, "rev-parse", "main")).toBe(before);
  });

  test("a charter check that runs a package.json script guards that script's files", async () => {
    const repo = await repoWith("", false, VIA_SCRIPTS);
    checkWith(repo, "npm run check");
    work(repo, { "scripts/x.ts": "// nothing checked\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes scripts/x.ts");
  });

  // Skipped on the supervisor's order in task P2.SS1.SH1.T57's brief ("Skip the cycle test in
  // test/ship-merge-guard.test.ts"); scriptCycle's own cases below still run.
  test.skip("scripts that run each other in a cycle end the search", async () => {
    const marker = join(base, `cycle-guard-${n}.txt`);
    // Even if both configTampering and scriptCycle were broken, never-run.js exits
    // immediately before `bun run b` can execute, so this test can never start a chain (B22).
    const repo = await repoWith("", false, {
      "package.json": `${JSON.stringify({ name: "s", scripts: { a: "bun never-run.js && bun run b && bun scripts/x.ts", b: "bun never-run.js && bun run a" } }, null, 2)}\n`,
      "never-run.js": `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.exit(99);\n`,
      "scripts/x.ts": "process.exit(0);\n",
    });
    checkWith(repo, "bun run a");
    work(repo, { "scripts/x.ts": "// nothing checked\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("changes scripts/x.ts");
    expect(existsSync(marker)).toBe(false);
  });

  test("the script edit merges when the Task names it", async () => {
    const repo = await repoWith("Tidy scripts/x.ts.", false, VIA_SCRIPTS);
    work(repo, { "scripts/x.ts": "process.exit(0); // tidier\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("a step that runs only an outside program guards nothing more", async () => {
    const repo = await repoWith("", false, {
      "ok.js": "process.exit(0);\n",
      "version.txt": "1\n",
    });
    checkWith(repo, "bun --version && git --version");
    work(repo, {
      "ok.js": "process.exit(0); // edited\n",
      "version.txt": "2\n",
    });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
  });
});

describe("checkSteps", () => {
  test("splits on && outside quotes", () => {
    expect(checkSteps('bun run a && echo "x && y" && bun run b')).toEqual([
      "bun run a",
      'echo "x && y"',
      "bun run b",
    ]);
  });
});

describe("scriptCycle and checkScriptBodies (B22)", () => {
  test("checkScriptBodies visits cyclic scripts once and stops", () => {
    const bodies = checkScriptBodies("bun run a", {
      a: "bun run b && bun scripts/x.ts",
      b: "bun run a",
    });
    expect(bodies).toEqual([
      "bun run a",
      "bun run b && bun scripts/x.ts",
      "bun run a",
    ]);
  });

  test("scriptCycle catches direct, mutual, three-way, check self-loop and lifecycle cycles", () => {
    expect(
      scriptCycle("bun run a", {
        a: "bun run b && bun scripts/x.ts",
        b: "bun run a",
      }),
    ).toEqual(["a", "b", "a"]);
    expect(scriptCycle("bun run a", { a: "bun run a" })).toEqual(["a", "a"]);
    expect(
      scriptCycle("bun run check", { check: "bun run check" }, "check"),
    ).toEqual(["check", "check"]);
    expect(
      scriptCycle(
        "bun run a",
        { check: "bun run a", a: "bun run check" },
        "check",
      ),
    ).toEqual(["check", "a", "check"]);
    expect(
      scriptCycle("npm run a", {
        a: "pnpm run b; echo done",
        b: "yarn run c || true",
        c: "bun run a",
      }),
    ).toEqual(["a", "b", "c", "a"]);
    expect(
      scriptCycle("bun run a", { a: "echo ok", prea: "bun run a" }),
    ).toEqual(["a", "prea", "a"]);
  });

  test("scriptCycle allows diamond DAGs and bun built-in subcommands like `bun test`", () => {
    expect(
      scriptCycle(
        "bun run a && bun run b",
        {
          check: "bun run a && bun run b",
          a: "bun run c",
          b: "bun run c",
          c: "bun ok.js",
        },
        "check",
      ),
    ).toBeUndefined();
    expect(
      scriptCycle(
        "bun run test",
        { check: "bun run test", test: "bun test" },
        "check",
      ),
    ).toBeUndefined();
  });
});

describe("merge check refuses script cycles and kills timed-out process trees (B22)", () => {
  function checkWith(repo: string, check: string): void {
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      `${readFileSync(ops, "utf8")}\n[verify]\ncheck = ${JSON.stringify(check)}\n`,
    );
  }

  test("ship merge refuses a cyclic charter verify.check before running any process", async () => {
    const marker = join(base, `cycle-verify-${n}.txt`);
    const repo = await repoWith("", false, {
      "package.json": `${JSON.stringify({ name: "s", scripts: { a: "bun marker.js && bun run b", b: "bun marker.js && bun run a" } }, null, 2)}\n`,
      "marker.js": `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.exit(99);\n`,
      "one.txt": "0\n",
    });
    checkWith(repo, "bun run a");
    work(repo, { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("package.json scripts run each other in a cycle");
    expect(text).toContain("a -> b -> a");
    expect(text).toContain("nothing was merged");
    expect(existsSync(marker)).toBe(false);
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(worktrees(repo)).toBe(2);
    expect(refusals(repo).join("\n")).toContain("a -> b -> a");
  });

  test("ship merge refuses a cyclic package.json check script before running any process", async () => {
    const marker = join(base, `cycle-pkg-${n}.txt`);
    const repo = await repoWith("", false, {
      "package.json": `${JSON.stringify({ name: "s", scripts: { check: "bun marker.js && bun run helper", helper: "bun marker.js && bun run check" } }, null, 2)}\n`,
      "marker.js": `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.exit(99);\n`,
      "one.txt": "0\n",
    });
    work(repo, { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("package.json scripts run each other in a cycle");
    expect(text).toContain("check -> helper -> check");
    expect(existsSync(marker)).toBe(false);
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(worktrees(repo)).toBe(2);
  });

  test("a check that runs too long is stopped and its whole process tree is killed", async () => {
    const pidFile = join(base, `hang-pids-${n}.txt`);
    const repo = await repoWith("", false, {
      "package.json": `${JSON.stringify({ name: "hang", scripts: { check: "bun hang.js" } }, null, 2)}\n`,
      "grandchild.js": [
        'const fs = require("node:fs");',
        `fs.appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
      "child.js": [
        'const fs = require("node:fs");',
        'const { spawn } = require("node:child_process");',
        `fs.appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
        'spawn(process.execPath, ["grandchild.js"], { stdio: "inherit", windowsHide: true });',
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
      "hang.js": [
        'const fs = require("node:fs");',
        'const { spawn } = require("node:child_process");',
        `fs.appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
        'spawn(process.execPath, ["child.js"], { stdio: "inherit", windowsHide: true });',
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
      "one.txt": "0\n",
    });
    work(repo, { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const readPids = (): number[] =>
      existsSync(pidFile)
        ? readFileSync(pidFile, "utf8")
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map(Number)
        : [];
    try {
      let err: Error | undefined;
      try {
        await mergeTask(repo, "t1", { checkTimeoutMs: 3_000 });
      } catch (e) {
        err = e as Error;
      }
      expect(err).toBeDefined();
      expect(err?.message).toContain("timed out");
      expect(err?.message).toContain("killed the process tree");
      expect(err?.message).toContain("nothing was merged");
      expect(git(repo, "rev-parse", "main")).toBe(before);
      expect(worktrees(repo)).toBe(2);
      expect(existsSync(join(repo, ".fleet", "merge-check", "t1"))).toBe(false);

      const pids = readPids();
      expect(pids.length).toBeGreaterThanOrEqual(3);
      for (const pid of pids) expect(processAlive(pid)).toBe(false);
    } finally {
      for (const pid of readPids()) processTreeEnd(pid);
    }
  });

  test("a check step that leaves a background child behind has that child killed when it ends", async () => {
    const pidFile = join(base, `stray-pid-${n}.txt`);
    const repo = await repoWith("", false, {
      "sleeper.js": [
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
      "spawn-stray.js": [
        'const fs = require("node:fs");',
        'const { spawn } = require("node:child_process");',
        'const child = spawn(process.execPath, ["sleeper.js"], { stdio: "ignore", windowsHide: true });',
        "child.unref();",
        `const deadline = Date.now() + 5000; while (!fs.existsSync(${JSON.stringify(pidFile)}) && Date.now() < deadline) {}`,
        "process.exit(0);",
        "",
      ].join("\n"),
    });
    const head = git(repo, "rev-parse", "HEAD");
    try {
      const outcome = await runRepoCheck(
        repo,
        head,
        "t1",
        "bun spawn-stray.js",
        {
          timeoutMs: 10_000,
        },
      );
      expect(outcome).toEqual({
        ran: true,
        ok: true,
        steps: ["bun spawn-stray.js"],
      });
      expect(existsSync(pidFile)).toBe(true);
      const strayPid = Number(readFileSync(pidFile, "utf8").trim());
      expect(strayPid).toBeGreaterThan(0);
      expect(processAlive(strayPid)).toBe(false);
    } finally {
      if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, "utf8").trim());
        if (pid > 0) processTreeEnd(pid);
      }
    }
  });
});

describe("failureOutput", () => {
  test("names the failing tests even when they sit far above the end", () => {
    const lines = [
      "(pass) a",
      "(fail) pre-commit hook > refuses a commit with a type error [12ms]",
      ...Array.from({ length: 50 }, (_, i) => `filler ${i}`),
      "  (fail) pre-commit hook > refuses a commit with bad formatting",
      'error: script "test" exited with code 1',
    ];
    const out = failureOutput(lines.join("\r\n"));
    expect(out.startsWith("failing tests:\n")).toBe(true);
    expect(out).toContain(
      "(fail) pre-commit hook > refuses a commit with a type error [12ms]",
    );
    expect(out).toContain(
      "(fail) pre-commit hook > refuses a commit with bad formatting",
    );
    expect(out).toContain('script "test" exited with code 1');
    expect(out).not.toContain("filler 0");
  });

  // Bun 1.4.2's real output when an afterAll throws (bug B2: the refusal said only
  // "(fail) (unnamed)" and named no file).
  const hookFailure = [
    "bun test v1.4.2 (744846f84)",
    "",
    "test\\migrate-memory.test.ts:",
    "2 | afterAll(() => { rmSync(base); });",
    "                                     ^",
    "error: EBUSY: resource busy or locked, rmdir 'C:/x'",
    "      at <anonymous> (W:\\r\\test\\migrate-memory.test.ts:2:80)",
    "(fail) (unnamed) [10.38ms]",
    "",
    "test\\other.test.ts:",
    "error: expect(received).toBe(expected)",
    "(fail) grp > a real test [0.54ms]",
    "",
    "test\\nested.test.ts:",
    "error: inner boom",
    "(fail) grp > (unnamed) [0.54ms]",
    "",
    "test\\broken-import.test.ts:",
    "",
    "# Unhandled error between tests",
    "-------------------------------",
    "error: Cannot find module './gone.ts'",
    "-------------------------------",
    "",
    ...Array.from({ length: 40 }, (_, i) => `filler ${i}`),
    " 3 pass",
    " 4 fail",
  ];

  test("names the file and the error of a hook or file-level failure", () => {
    const out = failureOutput(hookFailure.join("\r\n"));
    const head = out.split("\n\n")[0] as string;
    expect(head.split("\n")).toEqual([
      "failing tests:",
      "test/migrate-memory.test.ts: (fail) (unnamed) [10.38ms] (a beforeAll/afterAll hook or file-level code threw) - error: EBUSY: resource busy or locked, rmdir 'C:/x'",
      "test/other.test.ts: (fail) grp > a real test [0.54ms]",
      "test/nested.test.ts: (fail) grp > (unnamed) [0.54ms] (a beforeAll/afterAll hook or file-level code threw) - error: inner boom",
      "test/broken-import.test.ts: unhandled error outside any test: Cannot find module './gone.ts'",
    ]);
  });

  // Task P30.SS1.SH1.T49: on 25 Dec 2026 the reason in queue.json was 40 passing lines whose test names
  // hold "error" or "cannot", and the failing test's own output was not in it.
  test("shows the failing test's own output first, and no passing test", () => {
    const fail = "(fail) a pipe > has written everything [36.84ms]";
    const out = failureOutput(
      [
        "test/a.test.ts:",
        "(pass) a call > an error answer is refused [0.13ms]",
        "120 |   expect(r.stdout).toBe(big);",
        "error: expect(received).toBe(expected)",
        "Received: %7E",
        fail,
        "(pass) a call > a method it cannot find is an error [0.12ms]",
        "",
        "test/z.test.ts:",
        "a passing test's log: error: on purpose",
        ...Array.from({ length: 60 }, (_, i) => `(pass) cannot ${i} [1ms]`),
        "",
        "1 tests failed:",
        fail,
        " 62 pass",
        " 1 fail",
      ].join("\n"),
    );
    const blocks = out.split("\n\n");
    expect(blocks[0]).toBe(`failing tests:\ntest/a.test.ts: ${fail}`);
    expect(blocks[1]).toBe(
      `${fail}\n120 |   expect(r.stdout).toBe(big);\nerror: expect(received).toBe(expected)\nReceived: %7E`,
    );
    expect(out).not.toContain("(pass)");
    expect(out).toContain(" 1 fail");
  });

  test("a step with no failing test names its error lines, not passing tests", () => {
    const out = failureOutput(
      [
        "(pass) a call > an error answer is refused [0.13ms]",
        "error: the runner broke",
        ...Array.from({ length: 40 }, (_, i) => `filler ${i}`),
      ].join("\n"),
    );
    expect(out).toStartWith("error lines:\nerror: the runner broke\n\n");
  });

  test("is the last lines alone when no test failed", () => {
    expect(failureOutput("one\ntwo\nthree", 2)).toBe("two\nthree");
  });
});
