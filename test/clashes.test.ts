// Task P30.SS1.SH1.T92: a Task that clashes with one ahead of it is neither merged nor started. Real git in
// throwaway repositories; terminals, workers and the core are stand-ins. The same command on macOS and Windows:
// bun test test/clashes.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeStandinFleet } from "../scripts/director-standin.ts";
import { findShipClass } from "../src/adapters.ts";
import {
  bestOrder,
  CLASH_OVERRIDE_EVENT,
  compareBranches,
  openBranches,
  sameFiles,
  taskFiles,
  withFilesLine,
} from "../src/clashes.ts";
import { runClashesCommand } from "../src/clashes-cli.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { type LandOptions, readLandQueue } from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-clashes-")));
const IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const saved = Object.fromEntries(
  [...Object.keys(IDENTITY), "FLEET_HOME"].map((k) => [k, process.env[k]]),
);
Object.assign(process.env, IDENTITY, { FLEET_HOME: join(base, "home") });
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
type Files = Record<string, string>;

function write(dir: string, files: Files) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
}

/** A commit on `fleet/cmd/<task>`; `mergeMain` takes main in first, `files` settling what clashes. */
function commitOn(dir: string, task: string, files: Files, mergeMain = false) {
  const branch = `fleet/cmd/${task}`;
  const wt = join(base, `wt${n++}`);
  const known =
    spawnSync("git", ["rev-parse", "--verify", `refs/heads/${branch}`], {
      cwd: dir,
    }).status === 0;
  git(
    dir,
    "worktree",
    "add",
    "-q",
    ...(known ? [wt, branch] : ["-b", branch, wt, "main"]),
  );
  if (mergeMain) spawnSync("git", ["merge", "-q", "main"], { cwd: wt });
  write(wt, files);
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", `work on ${task}`);
  git(dir, "worktree", "remove", "--force", wt);
}

function commitOnMain(dir: string, files: Files) {
  write(dir, files);
  git(dir, "add", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", "main moves on");
}

/** A commissioned repository with one Task per entry of `tasks`, each with a branch changing those files. */
async function repo(
  tasks: Record<string, Files | undefined>,
  auto = true,
): Promise<string> {
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    "shared.txt": "base\n",
    "other.txt": "base\n",
    "log.md": "# Log\n",
    ".gitattributes": "log.md merge=union\n",
    ".gitignore": ".fleet/\n",
  });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    `schema_version = 1\n\n[merge]\npolicy = "merge-commit"\n\n[land]\nauto = ${auto}\npush = false\n`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  // Accepted build work, so the plan gate of a new project holds nothing.
  await addItem(dir, { level: "task", id: "T0", parent: "S1", title: "Old" });
  await acceptItem(dir, "T0", "works");
  await setItem(dir, "T0", { status: "done" });
  for (const [id, files] of Object.entries(tasks)) {
    await addItem(dir, { level: "task", id, parent: "S1", title: id });
    if (files !== undefined) commitOn(dir, id, files);
  }
  return dir;
}

const stubs = (extra: LandOptions = {}): LandOptions => ({
  teardown: async () => "closed 1 terminal(s)",
  dispatchCatchup: async () => "a stand-in worker",
  onSectors: async () => [],
  icon: false,
  ...extra,
});

async function accept(dir: string, args: string[], land = stubs()) {
  const lines: string[] = [];
  const code = await runPlanCommand("task", ["accept", ...args], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    cwd: dir,
    env: {},
    callerRole: async () => undefined,
    land,
  });
  return { code, text: lines.join("\n") };
}

const events = (dir: string, kind: string) =>
  readLedger(ledgerPath(dir)).records.filter((r) => r.kind === kind);
const accepted = (dir: string, id: string) =>
  findItem(requirePlan(dir), id).accepted !== undefined;

describe("comparing branches", () => {
  test("names the files of every pair and of main, and writes nothing into the repository", async () => {
    const dir = await repo({
      A: { "shared.txt": "a\n", "log.md": "# Log\na\n" },
      B: { "shared.txt": "b\n", "log.md": "# Log\nb\n" },
      C: { "other.txt": "c\n" },
      D: { "new.txt": "d\n", "log.md": "# Log\nd\n" },
    });
    commitOnMain(dir, { "other.txt": "main\n" });
    const objects = () =>
      readdirSync(join(dir, ".git", "objects"), { recursive: true }).length;
    const before = objects();
    const open = await openBranches(dir);
    const got = await compareBranches(dir, open.main, [...open.branches]);
    expect([...got.main]).toEqual([["C", ["other.txt"]]]);
    // log.md is joined by its merge rule, so it is no clash.
    expect(got.pairs).toEqual([{ a: "A", b: "B", files: ["shared.txt"] }]);
    expect(got.problems).toEqual([]);
    expect(objects()).toBe(before);
  });

  test("a branch behind main is not blamed on one that has main in it", async () => {
    const dir = await repo({ OLD: { "other.txt": "old\n" }, NEW: undefined });
    commitOnMain(dir, { "other.txt": "main\n" });
    commitOn(dir, "NEW", { "new.txt": "new\n" });
    const open = await openBranches(dir);
    const got = await compareBranches(dir, open.main, [...open.branches]);
    expect([...got.main.keys()]).toEqual(["OLD"]);
    expect(got.pairs).toEqual([]);
  });

  test("a file one branch renamed and another changed is a clash", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const text = (last: string) => `${[...lines, last].join("\n")}\n`;
    const dir = await repo({ MOVED: undefined, EDITED: undefined });
    commitOnMain(dir, { "long.txt": text("base") });
    commitOn(dir, "EDITED", { "long.txt": text("edited") });
    const wt = join(base, `wt${n++}`);
    git(dir, "worktree", "add", "-q", "-b", "fleet/cmd/MOVED", wt, "main");
    git(wt, "mv", "long.txt", "moved.txt");
    write(wt, { "moved.txt": text("moved") });
    git(wt, "commit", "-qam", "moved");
    const open = await openBranches(dir);
    const got = await compareBranches(dir, open.main, [...open.branches]);
    expect(got.pairs).toHaveLength(1);
    expect(got.pairs[0]?.files).toEqual(["moved.txt"]);
  });

  test("a branch git cannot compare is named and does not stop the others", async () => {
    const dir = await repo({
      A: { "shared.txt": "a\n" },
      B: { "shared.txt": "b\n" },
    });
    const tree = git(dir, "write-tree");
    const alone = git(dir, "commit-tree", tree, "-m", "no common start");
    git(dir, "update-ref", "refs/heads/fleet/cmd/Z", alone);
    const open = await openBranches(dir);
    const got = await compareBranches(dir, open.main, [...open.branches]);
    expect(got.pairs).toEqual([{ a: "A", b: "B", files: ["shared.txt"] }]);
    expect(got.problems.map((p) => p.b)).toContain("Z");
  });

  test("the order starts with the most branches that merge untouched", () => {
    const pairs = [
      { a: "A", b: "B", files: ["x"] },
      { a: "A", b: "C", files: ["x"] },
      { a: "A", b: "D", files: ["x"] },
      { a: "C", b: "D", files: ["y"] },
    ];
    const order = bestOrder(["A", "B", "C", "D", "M"], new Set(["M"]), pairs);
    expect(order).toEqual([
      { task: "B", after: [], main: false },
      { task: "C", after: [], main: false },
      { task: "A", after: ["B", "C"], main: false },
      { task: "D", after: ["C", "A"], main: false },
      { task: "M", after: [], main: true },
    ]);
  });
});

describe("a merge is queued only when nothing ahead clashes", () => {
  for (const auto of [true, false])
    test(`the second of two accepted is refused, then accepted once up to date (land auto = ${auto})`, async () => {
      const dir = await repo(
        { T1: { "shared.txt": "one\n" }, T2: { "shared.txt": "two\n" } },
        auto,
      );
      // T1 stays in the merge line: its merge does not end this time.
      const stop = stubs({
        merge: async () => {
          throw new Error("the disk is full");
        },
      });
      expect((await accept(dir, ["T1", "good"], stop)).code).toBe(0);
      const second = await accept(dir, ["T2", "good"]);
      expect(second.code).toBe(1);
      expect(second.text).toContain("T1");
      expect(second.text).toContain("shared.txt");
      expect(second.text).toContain("Wait for T1 to land");
      expect(accepted(dir, "T2")).toBe(false);
      expect(readLandQueue(dir).map((e) => e.task)).toEqual(auto ? ["T1"] : []);

      git(
        dir,
        "merge",
        "-q",
        "--no-ff",
        "-m",
        "Merge fleet/cmd/T1 into main",
        "fleet/cmd/T1",
      );
      const third = await accept(dir, ["T2", "good"]);
      expect(third.code).toBe(1);
      expect(third.text).toContain("clashes with main in shared.txt (T1)");
      commitOn(dir, "T2", { "shared.txt": "one\ntwo\n" }, true);
      const last = await accept(dir, ["T2", "good"]);
      expect(last.text).toContain("accepted T2");
      expect(last.code).toBe(0);
    });

  test("a written reason passes it and is kept; an empty one does not", async () => {
    const dir = await repo({ T1: { "shared.txt": "one\n" } });
    commitOnMain(dir, { "shared.txt": "main\n" });
    const empty = await accept(dir, ["T1", "good", "--despite-clash", " "]);
    expect(empty.code).toBe(1);
    expect(events(dir, CLASH_OVERRIDE_EVENT)).toEqual([]);
    const r = await accept(dir, [
      "T1",
      "good",
      "--despite-clash",
      "the catch-up worker joins them",
    ]);
    expect(r.text).toContain("accepted T1");
    expect(readLandQueue(dir)[0]?.state).toBe("catching-up");
    expect(events(dir, CLASH_OVERRIDE_EVENT).map((e) => e.data)).toMatchObject([
      {
        task: "T1",
        command: "task accept",
        reason: "the catch-up worker joins them",
      },
    ]);
  });

  test("land retry is refused the same way, and passes with a reason", async () => {
    const dir = await repo({ T1: { "shared.txt": "one\n" } });
    const stop = stubs({
      merge: async () => {
        throw new Error("the disk is full");
      },
    });
    await accept(dir, ["T1", "good"], stop);
    commitOnMain(dir, { "shared.txt": "main\n" });
    const retry = async (...more: string[]) => {
      const lines: string[] = [];
      const code = await runLandCommand(
        ["retry", "T1", "--root", dir, ...more],
        {
          out: (l) => lines.push(l),
          err: (l) => lines.push(l),
          cwd: dir,
          env: {},
          callerRole: async () => undefined,
          land: stubs(),
        },
      );
      return { code, text: lines.join("\n") };
    };
    const no = await retry();
    expect(no.code).toBe(1);
    expect(no.text).toContain("clashes with main in shared.txt");
    expect(readLandQueue(dir)[0]?.state).toBe("stuck");
    const yes = await retry("--despite-clash", "a worker joins them");
    expect(yes.text).toContain("catch-up worker");
    expect(events(dir, CLASH_OVERRIDE_EVENT)[0]?.data).toMatchObject({
      command: "land retry",
      reason: "a worker joins them",
    });
  });
});

describe("the files a Task will change", () => {
  test("the Files line is read, set and replaced", () => {
    expect(taskFiles("Do it.")).toBeUndefined();
    expect(taskFiles("Do it.\nFiles: none")).toEqual([]);
    expect(taskFiles("Do it.\nFiles: `src/a.ts`, docs/")).toEqual([
      "src/a.ts",
      "docs/",
    ]);
    const once = withFilesLine("Do it.", "src/a.ts");
    expect(once).toBe("Do it.\nFiles: src/a.ts");
    expect(withFilesLine(once, "docs/")).toBe("Do it.\nFiles: docs/");
  });

  test("the list ends at its full stop; dots inside names stay", () => {
    for (const [line, files] of [
      [
        "src/plan-home.ts, test/, docs/development.md.",
        ["src/plan-home.ts", "test/", "docs/development.md"],
      ],
      [
        "docs/, CHANGELOG.md. The agent counts are T63's; the plan pages T60's, and T62's.",
        ["docs/", "CHANGELOG.md"],
      ],
      ["`src/a.ts`. More words, with a comma. And more.", ["src/a.ts"]],
      [
        ".gitignore, src/a.b.ts, .github/x.yml",
        [".gitignore", "src/a.b.ts", ".github/x.yml"],
      ],
      ["src/a.b.ts, .gitignore.", ["src/a.b.ts", ".gitignore"]],
      ["none. It only reads.", []],
    ] as [string, string[]][])
      expect(taskFiles(`Do it.\nFiles: ${line}\nTry it: 1. run.`)).toEqual(
        files,
      );
  });

  test("a folder covers what is in it, a name that only starts the same does not", () => {
    for (const [a, b, same] of [
      ["src/land.ts", "src/land.ts", true],
      ["src", "src/land.ts", true],
      ["src/", "src/a/b.ts", true],
      ["src/land", "src/land.ts", false],
      ["src/land.ts", "src/land.tsx", false],
      ["src/*.ts", "src/land.ts", true],
      ["src/*.ts", "docs/a.md", false],
      ["src/**", "src/a/b.ts", true],
      ["src", "src/*.ts", true],
    ] as const) {
      expect([a, b, sameFiles(a, b)]).toEqual([a, b, same]);
      expect([b, a, sameFiles(b, a)]).toEqual([b, a, same]);
    }
  });

  test("plan set --files writes the line", async () => {
    const dir = await repo({ T1: undefined });
    const code = await runPlanCommand(
      "plan",
      ["set", "T1", "--files", "src/a.ts, docs/", "--root", dir],
      { out: () => {}, err: () => {} },
    );
    expect(code).toBe(0);
    expect(taskFiles(findItem(requirePlan(dir), "T1").desc)).toEqual([
      "src/a.ts",
      "docs/",
    ]);
  });
});

describe("a start is refused when an unmerged Task changes the same files", () => {
  async function start(
    dir: string,
    task: string,
    more: { clashReason?: string; kind?: "build" | "scout" } = {},
  ): Promise<string> {
    const e = await dispatchTask(
      {
        call: async () => {
          throw new Error("past the gate");
        },
      },
      {
        task,
        repo: dir,
        shipClass: findShipClass("claude-code"),
        kind: "build",
        ...more,
      },
      { sitrep: async () => ({ skipped: "a test", quiet: true }) as never },
    ).catch((x) => x);
    return `${e.kind}: ${e.message}`;
  }

  test("by its list or by what its branch changed; a reason starts it", async () => {
    const dir = await repo({
      RUN: undefined,
      DONE: { "src/finished.ts": "x\n", "log.md": "# Log\nx\n" },
      LISTED: undefined,
      BRANCH: undefined,
      FREE: undefined,
      NONE: undefined,
    });
    await setItem(dir, "RUN", { status: "doing", desc: "Files: src/run.ts" });
    await setItem(dir, "DONE", { status: "review" });
    await setItem(dir, "LISTED", { desc: "Files: src/run.ts, a.ts" });
    await setItem(dir, "BRANCH", { desc: "Files: src/finished.ts" });
    await setItem(dir, "FREE", { desc: "Files: docs/, log.md" });

    const listed = await start(dir, "LISTED");
    expect(listed).toStartWith("clash: ");
    expect(listed).toContain("RUN (doing) changes src/run.ts");
    expect(await start(dir, "BRANCH")).toContain(
      "DONE (review) changes src/finished.ts",
    );
    expect(await start(dir, "FREE")).toContain("past the gate");
    // Without a list nothing can be compared: a start by hand goes on, with a word about it.
    expect(await start(dir, "NONE")).toContain("past the gate");
    expect(await start(dir, "LISTED", { kind: "scout" })).toContain(
      "past the gate",
    );

    expect(await start(dir, "LISTED", { clashReason: " " })).toContain(
      "clash: ",
    );
    expect(events(dir, CLASH_OVERRIDE_EVENT)).toEqual([]);
    expect(
      await start(dir, "LISTED", { clashReason: "RUN only reads it now" }),
    ).toContain("past the gate");
    expect(events(dir, CLASH_OVERRIDE_EVENT)[0]?.data).toMatchObject({
      task: "LISTED",
      command: "dispatch",
      reason: "RUN only reads it now",
    });
  });

  test("the Director starts neither a Task with no list nor two that change one file", async () => {
    const fleet = await makeStandinFleet({ tasks: 4 });
    try {
      const set = (id: string, desc: string) =>
        setItem(fleet.repo, id, { desc, priority: "normal" });
      await set("T1", "Files: src/a.ts");
      await set("T2", "Files: src/a.ts");
      await set("T3", "No list here.");
      await set("T4", "Files: src/b.ts");
      const r = await fleet.pass();
      expect(r.started.map((s) => s.task.id)).toEqual(["T1", "T4"]);
      const why = new Map(r.skips.map((s) => [s.task.id, s.why]));
      expect(why.get("T2")).toContain("T1");
      expect(why.get("T2")).toContain("src/a.ts");
      expect(why.get("T3")).toContain("fleetctl plan set T3 --files");
      // On the next pass T1 runs, and is still in T2's way.
      await setItem(fleet.repo, "T1", { status: "doing" });
      const again = await fleet.pass();
      expect(again.started).toEqual([]);
      expect(again.skips.find((s) => s.task.id === "T2")?.why).toContain(
        "T1 (doing) changes src/a.ts",
      );
    } finally {
      fleet.cleanup();
    }
  });
});

describe("fleetctl clashes", () => {
  async function run(dir: string, ...args: string[]) {
    const lines: string[] = [];
    const code = await runClashesCommand(["--root", dir, ...args], {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
    });
    return { code, text: lines.join("\n") };
  }

  test("prints every clash and the order", async () => {
    const dir = await repo({
      A: { "shared.txt": "a\n", "other.txt": "a\n" },
      B: { "shared.txt": "b\n" },
      C: { "other.txt": "c\n" },
    });
    const r = await run(dir);
    expect(r.code).toBe(0);
    expect(r.text).toContain("A x B: shared.txt");
    expect(r.text).toContain("A x C: other.txt");
    expect(r.text).toMatch(/1\. B .*\n.*2\. C .*\n.*3\. A .*after B, C/);
    const j = JSON.parse((await run(dir, "--json")).text);
    expect(j.pairs).toHaveLength(2);
    expect(j.order.map((o: { task: string }) => o.task)).toEqual([
      "B",
      "C",
      "A",
    ]);
  });

  test("all pairs of 20 branches come in under 10 seconds", async () => {
    const dir = await repo(
      Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`B${i + 1}`, undefined]),
      ),
    );
    // All 20 commits in one git process: a worktree for each takes most of this file's time.
    const made = spawnSync("git", ["fast-import", "--quiet"], {
      cwd: dir,
      input: Array.from({ length: 20 }, (_, i) => {
        const text = `${i + 1}\n`;
        return `commit refs/heads/fleet/cmd/B${i + 1}\ncommitter t <t@x.invalid> 1767225600 +0000\ndata 4\nwork\nfrom refs/heads/main^0\nM 100644 inline shared.txt\ndata ${text.length}\n${text}\n`;
      }).join(""),
    });
    expect(made.status).toBe(0);
    const from = performance.now();
    const j = JSON.parse((await run(dir, "--json")).text);
    expect(performance.now() - from).toBeLessThan(10_000);
    expect(j.pairs).toHaveLength(190);
  });

  test("says so when there is nothing to compare", async () => {
    const dir = await repo({ A: undefined });
    expect((await run(dir)).text).toContain("no open task branch");
    expect(readFileSync(join(dir, "shared.txt"), "utf8")).toBe("base\n");
  });
});
