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
import { doneScopeWarnings } from "../src/branch-scope.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { runReportQuery } from "../src/report-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-scope-")));
process.env.FLEET_HOME = join(base, "home");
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

  test("an order without its words is refused", async () => {
    const { repo } = await sample();
    const r = await order(repo, "T1", "T2");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: fleetctl report order");
  });
});
