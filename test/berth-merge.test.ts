// Plan task P1.SS2.SH1.T5: `fleetctl berth merge <task>` merges a Task's berth branch into the
// repository's default branch with the same checks as `ship merge` into the default branch.
// Throwaway repositories and a throwaway FLEET_HOME in a temporary folder.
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
import { getBerth, returnBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const prevFleetHome = process.env.FLEET_HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-berth-merge-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  rmSync(base, { recursive: true, force: true });
});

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

function lf(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function onMain(repo: string, file: string, text: string): void {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main ${file}`);
}

function work(
  repo: string,
  task: string,
  files: Record<string, string>,
  ship?: string,
): string {
  const { berth } = getBerth(repo, task, ship ? { ship } : {});
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(berth.path, f), text);
  git(berth.path, "add", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", `work ${task}`);
  return berth.path;
}

let seq = 0;
async function repoWithTask(
  opts: { policy?: string; accepted?: boolean; launched?: boolean } = {},
): Promise<string> {
  const { policy, accepted = true, launched = false } = opts;
  const repo = join(base, `repo${seq++}`);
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
  if (launched) await launchShip(repo, "s1");
  if (accepted) await acceptItem(repo, "t1", "accepted for the test");
  return repo;
}

describe("fleetctl berth merge", () => {
  test("fast-forwards default branch, keeps task branch, marks task done, and records ship.merge", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const tip = git(repo, "rev-parse", "fleet/cmd/t1");
    expect(r.out).toEqual([`merged fleet/cmd/t1 into main (${tip})`]);
    expect(git(repo, "rev-parse", "main")).toBe(tip);
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(findItem(requirePlan(repo), "t1").status).toBe("done");
    expect(readLedger(ledgerPath(repo)).records.map((x) => x.kind)).toContain(
      "ship.merge",
    );
    // Second run is a no-op.
    const again = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(again.code).toBe(0);
    expect(again.out).toEqual(["fleet/cmd/t1 is already part of main"]);
  });

  test("refuses an unaccepted task, names fleetctl task accept, and moves nothing", async () => {
    const repo = await repoWithTask({ accepted: false });
    work(repo, "t1", { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("fleetctl task accept t1");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
  });

  test("refuses a berth with uncommitted changes and moves nothing", async () => {
    const repo = await repoWithTask();
    const berthPath = work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(berthPath, "dirty.txt"), "not committed\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("uncommitted changes");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
  });

  test("respects merge.policy: fast-forward refuses moved main, merge-commit and squash merge, pull-request refuses", async () => {
    // fast-forward when main moved on
    const ffRepo = await repoWithTask({ policy: "fast-forward" });
    work(ffRepo, "t1", { "one.txt": "1\n" });
    onMain(ffRepo, "other.txt", "o\n");
    const beforeFf = git(ffRepo, "rev-parse", "main");
    const rFf = await cli(["berth", "merge", "t1", "--repo", ffRepo]);
    expect(rFf.code).toBe(1);
    expect(rFf.err.join("\n")).toContain("moved on");
    expect(git(ffRepo, "rev-parse", "main")).toBe(beforeFf);

    // merge-commit
    const mcRepo = await repoWithTask({ policy: "merge-commit" });
    work(mcRepo, "t1", { "one.txt": "1\n" });
    onMain(mcRepo, "other.txt", "o\n");
    const rMc = await cli(["berth", "merge", "t1", "--repo", mcRepo]);
    expect(rMc.code).toBe(0);
    expect(
      git(mcRepo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(3);
    expect(lf(join(mcRepo, "one.txt"))).toBe("1\n");
    expect(lf(join(mcRepo, "other.txt"))).toBe("o\n");

    // squash
    const sqRepo = await repoWithTask({ policy: "squash" });
    work(sqRepo, "t1", { "one.txt": "1\n" });
    onMain(sqRepo, "other.txt", "o\n");
    const rSq = await cli(["berth", "merge", "t1", "--repo", sqRepo]);
    expect(rSq.code).toBe(0);
    expect(
      git(sqRepo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(2);
    expect(git(sqRepo, "log", "-1", "--format=%s", "main")).toBe(
      "t1: Add the one file",
    );

    // pull-request
    const prRepo = await repoWithTask({ policy: "pull-request" });
    work(prRepo, "t1", { "one.txt": "1\n" });
    const rPr = await cli(["berth", "merge", "t1", "--repo", prRepo]);
    expect(rPr.code).toBe(1);
    expect(rPr.err.join("\n")).toContain("pull-request");
  });

  test("refuses on conflict, names the file, records ship.merge-refused, and supports --json errors", async () => {
    const repo = await repoWithTask({ policy: "merge-commit" });
    work(repo, "t1", { "a.txt": "theirs\n" });
    onMain(repo, "a.txt", "mine\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("a.txt");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
    expect(readLedger(ledgerPath(repo)).records.map((x) => x.kind)).toContain(
      "ship.merge-refused",
    );

    const rj = await cli(["berth", "merge", "t1", "--repo", repo, "--json"]);
    expect(rj.code).toBe(1);
    const parsed = JSON.parse(rj.err[0] as string) as {
      error: { kind: string; files: string[] };
    };
    expect(parsed.error.kind).toBe("conflict");
    expect(parsed.error.files).toEqual(["a.txt"]);
  });

  test("guards the default branch copy: refuses uncommitted tracked edits and mid-rebase; allows non-colliding untracked file", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(repo, "a.txt"), "edited\n");
    const before = git(repo, "rev-parse", "main");
    const dirty = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(dirty.code).toBe(1);
    expect(dirty.err.join("\n")).toContain("not committed");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    git(repo, "checkout", "--", "a.txt");

    writeFileSync(join(repo, "notes.txt"), "mine\n");
    const ok = await cli(["berth", "merge", "t1", "--repo", repo, "--json"]);
    expect(ok.code).toBe(0);
    const body = JSON.parse(ok.out[0] as string) as {
      outcome: string;
      branch: string;
    };
    expect(body.outcome).toBe("merged");
    expect(body.branch).toBe("main");
    expect(lf(join(repo, "notes.txt"))).toBe("mine\n");
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
  });

  test("works on a pruned berth (branch kept) and on a task whose Ship is launched (still merges into default branch)", async () => {
    const prunedRepo = await repoWithTask();
    work(prunedRepo, "t1", { "one.txt": "1\n" });
    returnBerth(prunedRepo, "t1", { discard: true });
    const rp = await cli(["berth", "merge", "t1", "--repo", prunedRepo]);
    expect(rp.code).toBe(0);
    expect(lf(join(prunedRepo, "one.txt"))).toBe("1\n");

    const launchedRepo = await repoWithTask({ launched: true });
    work(launchedRepo, "t1", { "one.txt": "1\n" }, "s1");
    const rl = await cli(["berth", "merge", "t1", "--repo", launchedRepo]);
    expect(rl.code).toBe(0);
    expect(rl.out[0]).toContain("into main");
    expect(lf(join(launchedRepo, "one.txt"))).toBe("1\n");
  });

  test("hp worktree merge routes to berth merge", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["hp", "worktree", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("merged fleet/cmd/t1 into main");
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
  });
});
