// Plan task 105: fleetctl ship merge. Throwaway repositories in a temporary folder.
// The same command on macOS and Windows: bun test --timeout 120000 test/ship-merge.test.ts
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
import { readBridgeLog } from "../src/bridge-log.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { failedTestFiles, onlyTheFiles } from "../src/merge-guard.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-merge-")));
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

/** Make a commit on the task's berth branch that writes `files`. */
function work(repo: string, task: string, files: Record<string, string>) {
  const { berth } = getBerth(repo, task, { ship: "s1" });
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(berth.path, f), text);
  git(berth.path, "add", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", `work ${task}`);
}

describe("ship merge", () => {
  test("lands two clean branches and refuses a conflicting one", async () => {
    const repo = join(base, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a\n");
    writeFileSync(join(repo, "b.txt"), "b\n");
    git(repo, "add", "a.txt", "b.txt");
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
    for (const t of ["t1", "t2", "t3"])
      await addItem(repo, { level: "task", id: t, parent: "s1", title: t });
    await launchShip(repo, "s1");

    work(repo, "t1", { "one.txt": "1\n", "a.txt": "a1\n" });
    work(repo, "t2", { "two.txt": "2\n" });
    work(repo, "t3", { "a.txt": "a3\n" });

    const r1 = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r1.code).toBe(0);
    const r2 = await cli(["ship", "merge", "t2", "--repo", repo]);
    expect(r2.code).toBe(0);
    const ship = "fleet/ship/sprint-s1";
    const files = git(repo, "ls-tree", "-r", "--name-only", ship).split(
      /\r?\n/,
    );
    expect(files).toContain("one.txt");
    expect(files).toContain("two.txt");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");

    const before = git(repo, "rev-parse", ship);
    const r3 = await cli(["ship", "merge", "t3", "--repo", repo]);
    expect(r3.code).toBe(1);
    expect(r3.err.join("\n")).toContain("a.txt");
    expect(git(repo, "rev-parse", ship)).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");

    // a second run changes nothing
    const again = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(again.code).toBe(0);
    expect(git(repo, "rev-parse", ship)).toBe(before);

    expect(readBridgeLog(repo, "s1")?.merged_tasks).toEqual(["t1", "t2"]);
    const kinds = readLedger(ledgerPath(repo)).records.map((r) => r.kind);
    expect(kinds.filter((k) => k === "ship.merge").length).toBe(2);
    expect(kinds).toContain("ship.merge-refused");
    const co = readBridgeLog(repo, "s1")?.commanding_officer;
    const inbox = listInbox(repo, co?.task ?? "sprint-s1")
      .map((m) => m.line)
      .join("\n");
    expect(inbox).toContain("a.txt");
    expect(readFileSync(ledgerPath(repo), "utf8")).toContain("ship.merge");
  });
});

// Ticket 26 (working slice): a task whose sprint was never launched merges into the default
// branch, under the repo's merge rule, and the owner's copy of that branch moves with it.
let unlaunched = 0;
/** A repo with one Task t1; the owner has accepted it unless `accepted` is false. */
async function repoWithTask(policy?: string, accepted = true): Promise<string> {
  const repo = join(base, `plain${unlaunched++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  if (policy !== undefined)
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `${readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")}\n[merge]\npolicy = "${policy}"\n`,
    );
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
    title: "Add the one file",
  });
  // Merging into the default branch needs the owner's acceptance (ticket 13).
  // The work is committed after this, so the accept is dated later than it (task P29.SS2.SH1.T1).
  if (accepted)
    await acceptItem(repo, "t1", "accepted for the test", {
      planNow: () => new Date(Date.now() + 3_600_000),
    });
  return repo;
}

/** A checked-out file's text with Windows line endings read as LF (git may convert them). */
function lf(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

/** A commit straight on main, as the owner would make one. */
function onMain(repo: string, file: string, text: string): void {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main ${file}`);
}

describe("ship merge of a task whose sprint is not launched", () => {
  test("fast-forwards main, the checked-out copy included, and keeps the task branch", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain("merged t1 into main");
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "fleet/cmd/t1"),
    );
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
    expect(git(repo, "status", "--porcelain")).toBe("");
    // Again: nothing to do.
    const again = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(again.code).toBe(0);
    expect(again.out.join("\n")).toContain("already part of main");
  });

  test("with fast-forward, a main that moved on is refused and nothing changes", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    onMain(repo, "other.txt", "o\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("moved on");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("with merge-commit, a main that moved on gets a merge commit", async () => {
    const repo = await repoWithTask("merge-commit");
    work(repo, "t1", { "one.txt": "1\n" });
    onMain(repo, "other.txt", "o\n");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(
      git(repo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(3);
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
    expect(lf(join(repo, "other.txt"))).toBe("o\n");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("with squash, the task lands as one commit named after it", async () => {
    const repo = await repoWithTask("squash");
    work(repo, "t1", { "one.txt": "1\n" });
    onMain(repo, "other.txt", "o\n");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(
      git(repo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(2);
    expect(git(repo, "log", "-1", "--format=%s", "main")).toBe(
      "t1: Add the one file",
    );
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
  });

  test("a conflict is refused, names the file and changes nothing", async () => {
    const repo = await repoWithTask("merge-commit");
    work(repo, "t1", { "a.txt": "from the task\n" });
    onMain(repo, "a.txt", "from main\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("a.txt");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("uncommitted changes in the owner's copy are refused and kept", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(repo, "a.txt"), "edited, not committed\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("not committed");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe(
      "edited, not committed\n",
    );
  });

  test("a pull-request merge rule is refused with the command to use", async () => {
    const repo = await repoWithTask("pull-request");
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("pull-request");
  });
});

describe("ship merge into the default branch needs the owner's acceptance", () => {
  test("an unaccepted task is refused, says how to accept, and nothing moves", async () => {
    const repo = await repoWithTask(undefined, false);
    work(repo, "t1", { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("fleetctl task accept t1");
    expect(git(repo, "rev-parse", "main")).toBe(before);
  });

  test("once accepted, the same task merges", async () => {
    const repo = await repoWithTask(undefined, false);
    work(repo, "t1", { "one.txt": "1\n" });
    await acceptItem(repo, "t1", "looks right");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "fleet/cmd/t1"),
    );
  });
});

describe("ship merge into the default branch, guarding the owner's copy", () => {
  test("a main that is being rebased is refused and nothing moves", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    // A rebase of main that stops on a conflict leaves main mid-rebase (HEAD detached).
    git(repo, "checkout", "-q", "-b", "side");
    onMain(repo, "a.txt", "side\n");
    git(repo, "checkout", "-q", "main");
    onMain(repo, "a.txt", "main\n");
    const before = git(repo, "rev-parse", "main");
    spawnSync("git", ["rebase", "side"], { cwd: repo, encoding: "utf8" });
    try {
      const r = await cli(["ship", "merge", "t1", "--repo", repo]);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain("being rebased");
      expect(git(repo, "rev-parse", "main")).toBe(before);
    } finally {
      git(repo, "rebase", "--abort");
    }
  });

  test("an untracked file the merge does not touch does not stop it", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(repo, "notes.txt"), "mine\n");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
    expect(lf(join(repo, "notes.txt"))).toBe("mine\n");
  });
});

describe("an accepted, merged task becomes done (ticket 14)", () => {
  const statusOf = (repo: string) => findItem(requirePlan(repo), "t1").status;

  test("after the merge the task is done", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    expect(statusOf(repo)).not.toBe("done");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(statusOf(repo)).toBe("done");
    const list = await cli(["task", "list", "--root", repo]);
    expect(list.out.join("\n")).toContain("done");
  });

  test("a refused merge leaves the task as it was", async () => {
    const repo = await repoWithTask("fast-forward");
    work(repo, "t1", { "one.txt": "1\n" });
    onMain(repo, "other.txt", "x\n");
    const before = statusOf(repo);
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(statusOf(repo)).toBe(before);
  });

  test("a conflicting merge leaves the task as it was", async () => {
    const repo = await repoWithTask("merge-commit");
    work(repo, "t1", { "a.txt": "theirs\n" });
    onMain(repo, "a.txt", "mine\n");
    const before = statusOf(repo);
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(statusOf(repo)).toBe(before);
  });

  test("an unaccepted task is refused and not done", async () => {
    const repo = await repoWithTask(undefined, false);
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(statusOf(repo)).not.toBe("done");
  });
});

// Task P2.SS1.SH1.T61: CHANGELOG.md merges with the union driver (`.gitattributes`), so two
// branches that each add a line under Unreleased land with no conflict and keep both lines.
describe("ship merge of changelog lines", () => {
  test("two branches that each add an Unreleased line both land, both lines kept", async () => {
    const repo = join(base, "changelog");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
    // The repository's own rule, not a copy of it, so the test fails if the rule is removed.
    writeFileSync(
      join(repo, ".gitattributes"),
      readFileSync(new URL("../.gitattributes", import.meta.url), "utf8"),
    );
    const changelog = (lines: string[]) =>
      `# Changelog\n\n## Unreleased\n\n${lines.map((l) => `- ${l}\n`).join("")}\n## 0.1\n`;
    writeFileSync(join(repo, "CHANGELOG.md"), changelog(["base"]));
    git(repo, "add", ".gitattributes", "CHANGELOG.md");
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
    for (const t of ["t1", "t2"])
      await addItem(repo, { level: "task", id: t, parent: "s1", title: t });
    await launchShip(repo, "s1");

    // Both edit the same spot, right under the Unreleased heading.
    work(repo, "t1", { "CHANGELOG.md": changelog(["t1 line", "base"]) });
    work(repo, "t2", { "CHANGELOG.md": changelog(["t2 line", "base"]) });

    const r1 = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r1.err).toEqual([]);
    expect(r1.code).toBe(0);
    const r2 = await cli(["ship", "merge", "t2", "--repo", repo]);
    expect(r2.err).toEqual([]);
    expect(r2.code).toBe(0);

    const text = git(repo, "show", "fleet/ship/sprint-s1:CHANGELOG.md");
    expect(text).toContain("- t1 line");
    expect(text).toContain("- t2 line");
    expect(text).toContain("- base");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});

// Task P31.SS1.SH1.T32: the target branch is tried with the failed test files alone, only where the output
// accounts for every failure.
describe("reading the failed test files of a failed check", () => {
  const bun = (fails: number, body: string) =>
    `bun test v1.4.2\n\n${body}\n 3 pass\n ${fails} fail\nRan 4 tests across 2 files.\n`;
  const one = "test/a.test.ts:\n(fail) a holds [1.20ms]\n";

  test("one `bun test` run, with its list at the end", () => {
    expect(
      failedTestFiles(`${bun(1, one)}\n1 tests failed:\n(fail) a holds\n`),
    ).toEqual(["test/a.test.ts"]);
  });

  test("the runner's groups: a file that passed after is not one that failed", () => {
    const out = [
      "=== group 1 of 2: 1 files ===",
      bun(1, "test\\c.test.ts:\n(fail) c [2ms]"),
      "=== group 2 of 2: 1 files ===",
      bun(1, one),
      "NOTE: ./test/c.test.ts failed first and passed after (c): it ran again",
      "FAILED: ./test/a.test.ts failed again, run alone (a holds)",
      "FAILED: group 2 of 2 (1 files: ./test/a.test.ts) failed (exit code 1, 1 failing tests)",
    ].join("\n");
    expect(failedTestFiles(out)).toEqual(["test/a.test.ts"]);
  });

  test("unreadable: no totals, a failure with no file or name, or a failure of no file", () => {
    for (const out of [
      "error: lint found 3 problems",
      "test/a.test.ts:\n(fail) a holds [1ms]\n",
      bun(1, "(fail) a holds [1ms]"),
      bun(1, "test/a.test.ts:\n(fail) (unnamed) [1ms]"),
      bun(2, one),
      `${bun(1, one)}FAILED: group 2 of 2 (1 files: ./test/b.test.ts) ran past its time limit and was ended`,
      `${bun(1, one)}FAILED: group 2 of 2 (1 files: ./test/b.test.ts) failed (exit code 1, 0 failing tests)`,
    ])
      expect(failedTestFiles(out)).toBeUndefined();
  });

  test("only a test run that takes file names is narrowed, to the files the target branch has", async () => {
    const repo = await repoWithTask();
    mkdirSync(join(repo, "test"));
    writeFileSync(join(repo, "test", "a.test.ts"), "\n");
    writeFileSync(
      join(repo, "package.json"),
      `${JSON.stringify({ scripts: { check: "bun run lint && bun run test", lint: "biome lint .", test: "bun scripts/test-all.ts", two: "bun test && bun e2e.ts" } })}\n`,
    );
    git(repo, "add", "package.json", "test/a.test.ts");
    git(repo, "commit", "-q", "-m", "check");
    const files = ["test/a.test.ts", "test/new.test.ts"];
    const narrow = (step: string, check?: string, f = files) =>
      onlyTheFiles(repo, "main", check, step, f);
    expect(narrow("bun run test")).toEqual({
      script: "bun run lint && bun run test ./test/a.test.ts",
      step: "bun run test ./test/a.test.ts",
      files: ["test/a.test.ts"],
    });
    expect(
      narrow("bun test --timeout 5000", "bun test --timeout 5000"),
    ).toEqual(expect.objectContaining({ files: ["test/a.test.ts"] }));
    expect(narrow("bun run lint")).toBeUndefined();
    expect(narrow("bun run two", "bun run two")).toBeUndefined();
    expect(narrow("bun test test/unit", "bun test test/unit")).toBeUndefined();
    expect(narrow("bun run test", undefined, files.slice(1))).toBeUndefined();
  });
});

// Task P31.SS1.SH1.T44: a test that fails only after another one passes when the target branch runs it alone, so the
// whole step runs there before the Task's branch is blamed.
describe("a test that fails only in the whole step", () => {
  // Bun does not run files in name order, so each of the two fails only when the other ran first.
  const SECOND_FAILS = `import { expect, test } from "bun:test";\ntest("runs first", () => { const g = globalThis as { ran?: boolean }; const ran = g.ran; g.ran = true; expect(ran).toBeUndefined(); });\n`;
  const HARMLESS = `import { test } from "bun:test";\ntest("holds", () => {});\n`;

  async function checked(tests: Record<string, string>) {
    const repo = await repoWithTask();
    mkdirSync(join(repo, "test"));
    onMain(
      repo,
      "package.json",
      `${JSON.stringify({ scripts: { check: "bun run test", test: "bun test" } })}\n`,
    );
    for (const [f, text] of Object.entries(tests)) onMain(repo, f, text);
    return repo;
  }

  const merge = async (repo: string) => {
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    return r.err.join("\n");
  };

  test("when the target branch has it too, the target branch is at fault", async () => {
    const repo = await checked({
      "test/a.test.ts": SECOND_FAILS,
      "test/b.test.ts": SECOND_FAILS,
    });
    work(repo, "t1", { "one.txt": "1\n" });
    const err = await merge(repo);
    expect(err).toContain("main itself");
    expect(err).toContain("pass there alone");
    expect(err).toContain("not the branch");
  });

  test("when only the branch has it, the branch is at fault", async () => {
    const repo = await checked({
      "test/a.test.ts": HARMLESS,
      "test/b.test.ts": HARMLESS,
    });
    mkdirSync(join(getBerth(repo, "t1", { ship: "s1" }).berth.path, "test"), {
      recursive: true,
    });
    work(repo, "t1", {
      "test/a.test.ts": SECOND_FAILS,
      "test/b.test.ts": SECOND_FAILS,
    });
    const err = await merge(repo);
    expect(err).toContain("the merged tree fails");
    expect(err).not.toContain("main itself");
  });
});
