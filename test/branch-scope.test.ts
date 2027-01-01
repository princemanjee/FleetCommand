// P32.SS1.SH2.T7: a done report warns when the branch holds more than its Task: files outside the Task's
// `Files:` line and other Tasks' branches merged in. An order recorded in one line allows a merged branch.
// Every case runs on a made-up repository in a temporary folder.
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
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { doneScopeWarnings, recordOrder } from "../src/branch-scope.ts";
import { commission } from "../src/commission.ts";
import { commitDecisions } from "../src/decision-files.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import { addItem, findItem, type Plan, readPlan } from "../src/plan-store.ts";
import { runReportQuery } from "../src/report-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-scope-")));
process.env.FLEET_HOME = join(base, "home");
// The tests are the supervisor's and the owner's, whoever runs them: no agent's variables.
delete process.env.FLEET_COMMANDER_TASK;
delete process.env.HC_TERMINAL_ID;
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(cwd: string, file: string, message: string, text = file) {
  mkdirSync(join(cwd, file, ".."), { recursive: true });
  writeFileSync(join(cwd, file), `${text}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message);
}

let n = 0;
/** A repository with Tasks T1 and T2, each with its `Files:` line and its isolated copy. */
async function sample(files = "Files: src/one.ts, docs/") {
  const repo = join(base, `r${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@x.invalid");
  commit(repo, "README.md", "r");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  for (const [id, desc] of [
    ["T1", files],
    ["T2", "Files: src/two.ts"],
  ] as const)
    await addItem(repo, {
      level: "task",
      id,
      parent: "S1",
      title: id,
      desc: `Build it.\n${desc}`,
    });
  const one = getBerth(repo, "T1").berth.path;
  const two = getBerth(repo, "T2").berth.path;
  return { repo, one, two };
}

async function order(repo: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runReportQuery("order", [...args, "--repo", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: repo,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("files outside the Task's list", () => {
  test("a branch that changes one file outside its list is told that file", async () => {
    const { repo, one } = await sample();
    commit(one, "src/one.ts", "T1: work");
    commit(one, "docs/a.md", "T1: docs");
    commit(one, "src/extra.ts", "T1: more");
    const w = await doneScopeWarnings(one);
    expect(w.length).toBe(1);
    expect(w[0]).toContain("src/extra.ts");
    expect(w[0]).not.toContain("src/one.ts");
    expect(w[0]).not.toContain("docs/a.md");
    const kept = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === "branch.scope",
    );
    expect(kept.length).toBe(1);
    expect(kept[0]?.data?.files).toEqual(["src/extra.ts"]);
  });

  test("a branch within its list is told nothing", async () => {
    const { one } = await sample();
    commit(one, "src/one.ts", "T1: work");
    expect(await doneScopeWarnings(one)).toEqual([]);
  });

  test("a Task with no Files line is told its files were not compared", async () => {
    const { one } = await sample("No list here.");
    commit(one, "src/one.ts", "T1: work");
    const w = await doneScopeWarnings(one);
    expect(w.join("\n")).toContain("no Files line");
  });

  test("outside a Task's isolated copy nothing is said", async () => {
    const { repo } = await sample();
    expect(await doneScopeWarnings(repo)).toEqual([]);
  });
});

/** `fleetctl <words>` run in `cwd`. */
function fleetctl(cwd: string, ...words: string[]) {
  const r = spawnSync(
    process.execPath,
    [join(import.meta.dir, "..", "src", "cli.ts"), ...words],
    { cwd, encoding: "utf8", env: { ...process.env, HERDR_ENV: "" } },
  );
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("the command line", () => {
  test("the done report names the file outside the list, and blocks nothing", async () => {
    const { one } = await sample(
      "Try it: (1) Run `grep -qw src/extra.ts src/extra.ts`.\nFiles: src/one.ts",
    );
    commit(one, "src/extra.ts", "T1: more");
    expect(fleetctl(one, "proof", "run").code).toBe(0);
    const r = fleetctl(
      one,
      "report",
      "done",
      "built it",
      "--proof",
      ".fleet/proof/T1.json",
    );
    expect(r.err).not.toContain("fleetctl report: T1");
    expect(r.code).toBe(0);
    expect(r.out).toContain("reported done");
    expect(r.err).toContain(
      "fleetctl report: warning: T1's branch changes 1 file outside its Files line: src/extra.ts",
    );
  });

  test("a report that is not done is not compared", async () => {
    const { one } = await sample();
    commit(one, "src/extra.ts", "T1: more");
    const r = fleetctl(one, "report", "working", "on it");
    expect(r.code).toBe(0);
    expect(r.err).not.toContain("src/extra.ts");
  });

  test("`report order` from a Task's isolated copy is refused", async () => {
    const { repo, one, two } = await sample();
    const words = ["report", "order", "T1", "T2", "merge T2 first"];
    for (const r of [
      fleetctl(one, ...words),
      fleetctl(two, ...words),
      // Naming the main folder does not get round it.
      fleetctl(one, ...words, "--repo", repo),
    ]) {
      expect(r.code).toBe(1);
      expect(r.err).toContain("the supervisor records it");
    }
    expect(
      readLedger(ledgerPath(repo)).records.filter(
        (x) => x.kind === "branch.order",
      ),
    ).toEqual([]);
  });

  test("`report order` records the order", async () => {
    const { repo } = await sample();
    const r = fleetctl(repo, "report", "order", "T1", "T2", "merge T2 first");
    expect(r.code).toBe(0);
    expect(r.out).toContain("recorded");
    const kept = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === "branch.order",
    );
    expect(kept?.data).toEqual({
      task: "T1",
      branch: "T2",
      line: "merge T2 first",
    });
  });
});

describe("another Task's branch merged in", () => {
  async function merged(how: "--no-ff" | "--ff") {
    const s = await sample();
    commit(s.two, "src/two.ts", "T2: work");
    if (how === "--no-ff") commit(s.one, "src/one.ts", "T1: work");
    git(s.one, "merge", how, "--no-edit", "fleet/cmd/T2");
    return s;
  }

  for (const how of ["--no-ff", "--ff"] as const)
    test(`is named with its files (${how})`, async () => {
      const { one } = await merged(how);
      const text = (await doneScopeWarnings(one)).join("\n");
      expect(text).toContain("T2");
      expect(text).toContain("src/two.ts");
      expect(text).toContain("fleetctl report order T1 T2");
    });

  test("is allowed, with its files, once an order is recorded", async () => {
    const { repo, one } = await merged("--no-ff");
    const r = await order(repo, "T1", "T2", "merge T2 first");
    expect(r.code).toBe(0);
    expect(await doneScopeWarnings(one)).toEqual([]);
  });

  test("an order leaves this Task's own stray file in the warning", async () => {
    const { repo, one } = await merged("--ff");
    commit(one, "src/extra.ts", "T1: more");
    await order(repo, "T1", "T2", "merge T2 first");
    const text = (await doneScopeWarnings(one)).join("\n");
    expect(text).toContain("src/extra.ts");
    expect(text).not.toContain("src/two.ts");
  });

  test("a third branch that also took the merged one in is not named", async () => {
    const { repo, one, two } = await sample();
    commit(two, "src/two.ts", "T2: work");
    git(one, "merge", "--ff", "--no-edit", "fleet/cmd/T2");
    await addItem(repo, {
      level: "task",
      id: "T3",
      parent: "S1",
      title: "T3",
      desc: "Files: src/three.ts",
    });
    const three = getBerth(repo, "T3").berth.path;
    git(three, "merge", "--ff", "--no-edit", "fleet/cmd/T2");
    commit(three, "src/three.ts", "T3: work");
    const text = (await doneScopeWarnings(one)).join("\n");
    expect(text).toContain("fleetctl report order T1 T2");
    expect(text).not.toContain("T3");
  });

  test("a branch that took this one in is not one merged into it", async () => {
    const { one, two } = await sample();
    commit(one, "src/one.ts", "T1: work");
    git(two, "merge", "--ff", "--no-edit", "fleet/cmd/T1");
    commit(two, "src/two.ts", "T2: work");
    expect(await doneScopeWarnings(one)).toEqual([]);
  });

  // A subject that names no Task, or a word before the colon that is none, is its branch's commit.
  for (const how of ["--no-ff", "--ff"] as const)
    for (const subject of ["more work", "fix: a typo"])
      test(`a commit that names no Task is judged by its branch (${how}, "${subject}")`, async () => {
        const { one, two } = await sample();
        commit(two, "src/two.ts", subject);
        if (how === "--no-ff") commit(one, "src/one.ts", "T1: work");
        git(one, "merge", how, "--no-edit", "fleet/cmd/T2");
        const text = (await doneScopeWarnings(one)).join("\n");
        expect(text).toContain("fleetctl report order T1 T2");
      });

  test("an order without its words is refused", async () => {
    const { repo } = await sample();
    const r = await order(repo, "T1", "T2", "  ");
    expect(r.code).toBe(1);
  });

  test("an order for a Task the plan does not hold is refused", async () => {
    const { repo } = await sample();
    const r = await order(repo, "T9", "T2", "merge T2 first");
    expect(r.code).toBe(1);
    expect(r.err).toContain("T9");
  });
});

describe("who records an order (P32.SS1.SH2.T13)", () => {
  const labels = (role: string) => ({
    callerLabels: async () => ({ "fleet.role": role, "fleet.task": "T1" }),
  });

  test("an agent of a Task is refused wherever it stands", async () => {
    const { repo } = await sample();
    // From the main repository, told by the variable a dispatch sets.
    const r = spawnSync(
      process.execPath,
      [
        join(import.meta.dir, "..", "src", "cli.ts"),
        ...["report", "order", "T1", "T2", "merge T2 first"],
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, HERDR_ENV: "", FLEET_COMMANDER_TASK: "T1" },
      },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the supervisor records it");
    // And by its terminal's labels: a Commander and a Fighter.
    for (const role of ["commander", "fighter"])
      await expect(
        recordOrder(repo, "T1", "T2", "x", repo, labels(role)),
      ).rejects.toThrow("the supervisor records it");
    expect(findItem(readPlan(repo) as Plan, "T1").detail).toBeUndefined();
  });

  test("a Captain and the First Mate record one", async () => {
    const { repo } = await sample();
    await recordOrder(repo, "T1", "T2", "x", repo, labels("captain"));
    await recordOrder(repo, "T1", "T3", "y", repo, labels("first-mate"));
    expect(
      findItem(readPlan(repo) as Plan, "T1").detail?.branch_orders,
    ).toEqual(["T2 x", "T3 y"]);
  });
});

describe("an order on every machine (P32.SS1.SH2.T13)", () => {
  /** `run` with the plan shared through git, as on a real machine. */
  async function shared(run: () => Promise<void>) {
    const saved = process.env.FLEETCTL_NO_SHARED_PLAN;
    delete process.env.FLEETCTL_NO_SHARED_PLAN;
    try {
      await run();
    } finally {
      if (saved !== undefined) process.env.FLEETCTL_NO_SHARED_PLAN = saved;
    }
  }
  const push = (dir: string) => {
    expect(commitDecisions(dir)).toMatchObject({ committed: true });
    const r = spawnSync("git", ["push", "-q", "origin", "main"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_TRACE: "1" },
    });
    expect(r.status).toBe(0);
    // The push starts no upkeep in the origin, which would go on after it returns.
    expect(r.stderr).not.toMatch(/start_command:.*(maintenance|gc --auto)/);
  };

  test("one recorded on one machine counts on another", () =>
    shared(async () => {
      const { repo: pc } = await sample();
      const origin = join(base, `origin${n}.git`);
      git(base, "init", "-q", "--bare", "-b", "main", origin);
      // No repack after a push: git runs it detached, and it removes loose objects while the clone below
      // copies them ("failed to copy file", P32.SS1.SH2.T31).
      git(origin, "config", "receive.autogc", "false");
      git(pc, "remote", "add", "origin", origin);
      push(pc);
      const mac = join(base, `mac${n}`);
      // As the fleet's checkouts keep them: Windows' own line ending change would leave the plan changed.
      git(base, "clone", "-q", "-c", "core.autocrlf=false", origin, mac);
      git(mac, "config", "user.name", "t");
      git(mac, "config", "user.email", "t@x.invalid");
      commission(mac);
      // The Mac's Task merged T2's branch, and is warned of it.
      const two = getBerth(mac, "T2").berth.path;
      const one = getBerth(mac, "T1").berth.path;
      commit(two, "src/two.ts", "T2: work");
      git(one, "merge", "--ff", "--no-edit", "fleet/cmd/T2");
      expect((await doneScopeWarnings(one)).join("\n")).toContain("T2");
      // The order is recorded on the PC and comes to the Mac with the plan.
      expect((await order(pc, "T1", "T2", "merge T2 first")).code).toBe(0);
      push(pc);
      git(mac, "pull", "-q", "--no-rebase", "origin", "main");
      expect(await doneScopeWarnings(one)).toEqual([]);
    }));

  test("two machines' orders for one Task are both kept", async () => {
    const { repo } = await sample();
    const start = readPlan(repo) as Plan;
    const withOrders = (...orders: string[]): Plan => ({
      ...start,
      items: start.items.map((i) =>
        i.id === "T1" ? { ...i, detail: { branch_orders: orders } } : i,
      ),
    });
    const r = mergePlans(start, withOrders("T2 a"), withOrders("T3 b"), {
      machine: "pc",
      now: "2026-12-31T12:00:00.000Z",
    });
    expect(findItem(r.plan, "T1").detail?.branch_orders as string[]).toEqual([
      "T2 a",
      "T3 b",
    ]);
  });
});

describe("an order's usage", () => {
  test("an order with too few words is refused", async () => {
    const { repo } = await sample();
    const r = await order(repo, "T1", "T2");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: fleetctl report order");
  });
});
