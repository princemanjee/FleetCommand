// Task P30.SS1.SH1.T49: on 25 Dec 2026 no landing went through on the Mac for an hour. The merge check
// found its packages in the main folder, which stood on an older branch without two packages main had
// added, so typecheck failed for every branch and catch-up workers were sent to branches with nothing
// wrong. The check now installs the merged tree's own lockfile, and a step that fails on plain main too
// names main and sends no worker. Throwaway repositories; the package is a folder in the repository, so
// nothing is downloaded. The same command on macOS and Windows: bun test test/land-own-packages.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  enqueueLanding,
  type LandOptions,
  readLandQueue,
  runLandQueue,
} from "../src/land.ts";
import { installStep } from "../src/merge-guard.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ownpkg-")));
process.env.FLEET_HOME = join(base, "home");
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const saved = Object.keys(IDENTITY).map((k) => [k, process.env[k]] as const);
Object.assign(process.env, IDENTITY);
afterAll(() => {
  for (const [k, v] of saved)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(base, { recursive: true, force: true });
});

function run(cwd: string, cmd: string, ...args: string[]): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
const git = (cwd: string, ...args: string[]) => run(cwd, "git", ...args);

function put(dir: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
}

const pkg = (dependencies: Record<string, string>) =>
  `${JSON.stringify({ name: "app", scripts: { check: "bun gate.js" }, dependencies }, null, 2)}\n`;
const dep = (name: string, text: string) => ({
  [`packages/${name}/package.json`]: `${JSON.stringify({ name, version: "1.0.0", main: "index.js" })}\n`,
  [`packages/${name}/index.js`]: `module.exports = ${JSON.stringify(text)};\n`,
});

let n = 0;
/**
 * A repository whose main has added the package `added`, while its main folder stands on the branch
 * `older`, from before that, with only an old `kept` installed. T1's branch adds one file.
 */
async function repo(): Promise<string> {
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  // Files are compared byte for byte, and Git for Windows writes CRLF unless autocrlf is off.
  git(dir, "config", "core.autocrlf", "false");
  put(dir, {
    ".gitignore": "node_modules/\n.fleet/\n",
    "package.json": pkg({}),
    "gate.js": "process.exit(0);\n",
  });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "branch", "older");
  put(dir, {
    ...dep("added", "added"),
    ...dep("kept", "new"),
    "package.json": pkg({
      added: "file:./packages/added",
      kept: "file:./packages/kept",
    }),
    "gate.js": [
      'if (require("added") !== "added") throw new Error("no added");',
      'if (require("kept") !== "new") throw new Error("the main folder\'s kept");',
      'const fs = require("node:fs");',
      'if (fs.existsSync("broken.txt") && fs.readFileSync("broken.txt", "utf8") !== "mended\\n") { console.error("broken.txt is there"); process.exit(3); }',
      "",
    ].join("\n"),
  });
  run(dir, process.execPath, "install");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "main adds packages");
  git(dir, "checkout", "-q", "older");
  rmSync(join(dir, "node_modules"), { recursive: true, force: true });
  put(dir, { "node_modules/kept/index.js": 'module.exports = "old";\n' });
  commission(dir);
  put(dir, {
    ".fleet/ops.toml":
      'schema_version = 1\n[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\n',
    ".fleet/ledger/plan.json": `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  });
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(dir, { level: "task", id: "T1", parent: "S1", title: "T1" });
  commitOn(dir, "fleet/cmd/T1", { "one.js": "1;\n" });
  return dir;
}

/** A commit writing `files` on `branch`, made from main when it is new. The main folder stays. */
function commitOn(dir: string, branch: string, files: Record<string, string>) {
  const wt = join(base, `wt${n++}`);
  const there = git(dir, "branch", "--list", branch) !== "";
  git(
    dir,
    "worktree",
    "add",
    "-q",
    ...(there ? [wt, branch] : ["-b", branch, wt, "main"]),
  );
  put(wt, files);
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", `work on ${branch}`);
  git(dir, "worktree", "remove", "--force", wt);
}

async function land(dir: string) {
  const workers: string[] = [];
  const o: LandOptions = {
    teardown: async () => "nothing to close",
    dispatchCatchup: async (_root, task) => {
      workers.push(task);
      return "a stand-in worker";
    },
  };
  // Accepted on its last commit: a landing takes nothing newer (task P29.SS2.SH1.T1).
  await acceptItem(dir, "T1", "good work");
  await enqueueLanding(dir, "T1", o);
  return { r: await runLandQueue(dir, o), workers };
}

describe("the merge check has the merged tree's own packages", () => {
  test("a branch lands while the main folder stands on an older branch without main's package", async () => {
    const dir = await repo();
    const status = git(dir, "status", "--porcelain");
    const { r, workers } = await land(dir);
    expect(r.stuck).toEqual([]);
    expect(r.catchingUp).toEqual([]);
    expect(r.landed).toEqual(["T1"]);
    expect(workers).toEqual([]);
    expect(git(dir, "show", "main:one.js")).toBe("1;");
    // The main folder is as it was: its branch, its files and its packages.
    expect(git(dir, "branch", "--show-current")).toBe("older");
    expect(git(dir, "status", "--porcelain")).toBe(status);
    expect(readdirSync(join(dir, "node_modules"))).toEqual(["kept"]);
    expect(
      readFileSync(join(dir, "node_modules", "kept", "index.js"), "utf8"),
    ).toContain("old");
    expect(existsSync(join(dir, "bun.lock"))).toBe(false);
    expect(readdirSync(join(dir, ".fleet", "merge-check"))).toEqual([]);
  });

  test("a branch whose lockfile does not match its package.json is refused at the install, and gets its worker", async () => {
    const dir = await repo();
    commitOn(dir, "fleet/cmd/T1", {
      ...dep("third", "third"),
      "package.json": pkg({
        added: "file:./packages/added",
        kept: "file:./packages/kept",
        third: "file:./packages/third",
      }),
    });
    const { r, workers } = await land(dir);
    expect(r.catchingUp[0]?.reason).toContain(
      "fails the repository's check at step `bun install --frozen-lockfile`",
    );
    expect(workers).toEqual(["T1"]);
  });

  test("each package manager's lockfile names its frozen install; no lockfile, no install", () => {
    const step = (...files: string[]) => installStep(files);
    const bun = "bun install --frozen-lockfile";
    expect(step("package.json", "bun.lock")).toBe(bun);
    expect(step("package.json", "bun.lockb")).toBe(bun);
    expect(step("package.json", "pnpm-lock.yaml")).toBe(
      "pnpm install --frozen-lockfile",
    );
    expect(step("package.json", "package-lock.json")).toBe("npm ci");
    expect(step("package.json", "yarn.lock")).toBe(
      "yarn install --frozen-lockfile",
    );
    expect(
      installStep(["package.json", "yarn.lock"], () => "\n__metadata:\n"),
    ).toBe("yarn install --immutable");
    expect(step("package.json")).toBeUndefined();
    expect(step("bun.lock")).toBeUndefined();
  });
});

describe("a check that fails on plain main too", () => {
  test("names main, sends no worker and moves nothing", async () => {
    const dir = await repo();
    commitOn(dir, "main", { "broken.txt": "x\n" });
    const before = git(dir, "rev-parse", "main");
    const { r, workers } = await land(dir);
    expect(workers).toEqual([]);
    expect(r.catchingUp).toEqual([]);
    const reason = r.stuck[0]?.reason ?? "";
    expect(reason).toStartWith("main itself (");
    expect(reason).toContain("main or this machine is at fault");
    expect(reason).toContain("`bun gate.js` (exit 3)");
    expect(reason).toContain("broken.txt is there");
    expect(reason).toContain("no catch-up worker was sent");
    expect(reason).toContain("fleetctl land retry T1");
    const [entry] = readLandQueue(dir);
    expect(entry?.state).toBe("stuck");
    expect(entry?.catchups).toBe(0);
    expect(git(dir, "rev-parse", "main")).toBe(before);
  });

  test("a failure that is the branch's own still gets its worker", async () => {
    const dir = await repo();
    commitOn(dir, "fleet/cmd/T1", { "broken.txt": "x\n" });
    const { r, workers } = await land(dir);
    expect(r.stuck).toEqual([]);
    expect(r.catchingUp[0]?.reason).toContain("the merged tree fails");
    expect(workers).toEqual(["T1"]);
  });

  test("a branch that mends main lands", async () => {
    const dir = await repo();
    commitOn(dir, "main", { "broken.txt": "x\n" });
    git(dir, "branch", "-f", "fleet/cmd/T1", "main");
    commitOn(dir, "fleet/cmd/T1", { "broken.txt": "mended\n" });
    const { r, workers } = await land(dir);
    expect(r.landed).toEqual(["T1"]);
    expect(workers).toEqual([]);
  });

  test("a machine that cannot run the check at all is named, and no worker is sent", async () => {
    const dir = await repo();
    const lock = join(base, "suite.lock");
    // The machine's test lock, held by a live process for longer than the landing waits. Not this
    // process or its parent: a suite's own children never wait on it (task P10.SS1.SH1.T238).
    const other = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 60000)"],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
    writeFileSync(lock, JSON.stringify({ pid: other.pid, cwd: "elsewhere" }));
    const env = {
      FLEET_TEST_LOCK: lock,
      FLEET_TEST_LOCK_WAIT_MINUTES: "0.001",
      FLEET_TEST_RUNS: "1",
    };
    const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      const { r, workers } = await land(dir);
      expect(r.stuck[0]?.reason).toStartWith(
        "this machine could not run the repository's check",
      );
      expect(workers).toEqual([]);
    } finally {
      other.kill();
      for (const [k, v] of before)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
});
