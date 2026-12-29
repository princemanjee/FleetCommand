// A merge stopped after the default branch moved is finished by the next press (task P30.SS2.SH5.T15).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-halfmerge-")));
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

let n = 0;
async function repoWithWork(policy?: string): Promise<string> {
  const repo = join(base, `r${n++}`);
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
    title: "Add the file",
  });
  await acceptItem(repo, "t1", "accepted for the test", {
    planNow: () => new Date(Date.now() + 3_600_000),
  });
  const { berth } = getBerth(repo, "t1", { ship: "s1" });
  writeFileSync(join(berth.path, "one.txt"), "1\n");
  git(berth.path, "add", "one.txt");
  git(berth.path, "commit", "-q", "-m", "work t1");
  return repo;
}

/** A trial copy folder as a stopped check leaves it. */
function leaveTrialCopy(repo: string): string {
  const dir = join(repo, ".fleet", "merge-check", "t1+abc123");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "left.txt"), "x\n");
  return dir;
}

const merges = (repo: string) =>
  readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === "ship.merge" && r.data?.task === "t1",
  ).length;

describe("a merge stopped halfway", () => {
  test("fast-forward: the next press marks the Task done, records one merge, removes the trial copy", async () => {
    const repo = await repoWithWork();
    git(repo, "merge", "--ff-only", "-q", "fleet/cmd/t1"); // the branch moved, then the stop
    const trial = leaveTrialCopy(repo);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
    expect(merges(repo)).toBe(0);

    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(findItem(requirePlan(repo), "t1").status).toBe("done");
    expect(merges(repo)).toBe(1);
    expect(existsSync(trial)).toBe(false);

    await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(merges(repo)).toBe(1);
  });

  test("squash: one commit, not two", async () => {
    const repo = await repoWithWork("squash");
    git(repo, "merge", "--squash", "-q", "fleet/cmd/t1");
    git(repo, "commit", "-q", "-m", "t1: Add the file");
    const head = git(repo, "rev-parse", "main");
    const trial = leaveTrialCopy(repo);

    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(git(repo, "rev-parse", "main")).toBe(head);
    expect(git(repo, "rev-list", "--count", "main")).toBe("2");
    expect(findItem(requirePlan(repo), "t1").status).toBe("done");
    expect(merges(repo)).toBe(1);
    expect(existsSync(trial)).toBe(false);
  });
});
