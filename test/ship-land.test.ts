// Plan task 63: fleetctl ship signoff|land in throwaway repositories. The same command on macOS and
// Windows: bun test --timeout 120000 test/ship-land.test.ts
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(dir: string, file: string, text: string, msg: string) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", msg);
}

let n = 0;
async function repoWithPlan(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  commit(dir, "a.txt", "a\n", "init");
  commit(dir, "b.txt", "b\n", "second");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  return dir;
}

async function repoWithShip(): Promise<string> {
  const dir = await repoWithPlan();
  await launchShip(dir, "s1");
  return dir;
}

/** Commit on the Ship's branch from a temporary worktree, then remove it. */
function shipCommit(dir: string, file: string, text: string) {
  const wt = join(base, `wt${n++}`);
  git(dir, "worktree", "add", "-q", wt, "fleet/ship/sprint-s1");
  commit(wt, file, text, `ship ${file}`);
  git(dir, "worktree", "remove", "--force", wt);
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

describe("ship land", () => {
  test("refuses without a recorded sign-off", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "c.txt", "c\n");
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("sign-off");
    expect(git(dir, "rev-parse", "main")).not.toBe(
      git(dir, "rev-parse", "fleet/ship/sprint-s1"),
    );
  });

  test("fast-forwards with an unrelated uncommitted edit kept as it was", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "c.txt", "c\n");
    writeFileSync(join(dir, "a.txt"), "edited\n");
    const before = git(dir, "status", "--porcelain");
    expect(
      (await cli(["ship", "signoff", "s1", "go ahead", "--repo", dir])).code,
    ).toBe(0);
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(git(dir, "rev-parse", "main")).toBe(
      git(dir, "rev-parse", "fleet/ship/sprint-s1"),
    );
    expect(git(dir, "status", "--porcelain")).toBe(before);
    expect(
      readLedger(ledgerPath(dir)).records.some((x) => x.kind === "ship.land"),
    ).toBe(true);
    // A second run changes nothing.
    expect((await cli(["ship", "land", "s1", "--repo", dir])).code).toBe(0);
  });

  test("refuses and changes nothing when the edit is to a file the Ship changed", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "a.txt", "ship\n");
    writeFileSync(join(dir, "a.txt"), "mine\n");
    const main0 = git(dir, "rev-parse", "main");
    const before = git(dir, "status", "--porcelain");
    await cli(["ship", "signoff", "s1", "ok", "--repo", dir]);
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("a.txt");
    expect(git(dir, "rev-parse", "main")).toBe(main0);
    expect(git(dir, "status", "--porcelain")).toBe(before);
  });

  test("merges a moved default branch into the Ship first, with no checkout", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "c.txt", "c\n");
    commit(dir, "d.txt", "d\n", "default moved");
    await cli(["ship", "signoff", "s1", "ok", "--repo", dir]);
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.code).toBe(0);
    expect(git(dir, "rev-parse", "main")).toBe(
      git(dir, "rev-parse", "fleet/ship/sprint-s1"),
    );
    expect(
      git(dir, "rev-list", "--parents", "-n1", "main").split(" ").length,
    ).toBe(3);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  test("moves the branch alone when it is not checked out", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "c.txt", "c\n");
    git(dir, "checkout", "-q", "-b", "other");
    await cli(["ship", "signoff", "s1", "ok", "--repo", dir]);
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.code).toBe(0);
    expect(git(dir, "rev-parse", "main")).toBe(
      git(dir, "rev-parse", "fleet/ship/sprint-s1"),
    );
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("other");
  });

  test("a conflict with the moved default branch changes nothing", async () => {
    const dir = await repoWithShip();
    shipCommit(dir, "a.txt", "ship\n");
    commit(dir, "a.txt", "default\n", "default edits a");
    const ship0 = git(dir, "rev-parse", "fleet/ship/sprint-s1");
    await cli(["ship", "signoff", "s1", "ok", "--repo", dir]);
    const r = await cli(["ship", "land", "s1", "--repo", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("a.txt");
    expect(git(dir, "rev-parse", "fleet/ship/sprint-s1")).toBe(ship0);
  });

  test("signoff and land on an unlaunched Ship report a clean error like ship show", async () => {
    const dir = await repoWithPlan();
    for (const id of ["x", "s1"]) {
      const show = await cli(["ship", "show", id, "--repo", dir]);
      expect(show.code).toBe(1);
      expect(show.err).toEqual([`fleetctl ship: Ship ${id} is not launched`]);

      const signoff = await cli([
        "ship",
        "signoff",
        id,
        "go ahead",
        "--repo",
        dir,
      ]);
      expect(signoff.code).toBe(1);
      expect(signoff.out).toEqual([]);
      expect(signoff.err).toEqual([
        `fleetctl ship: Ship ${id} is not launched`,
      ]);

      const land = await cli(["ship", "land", id, "--repo", dir]);
      expect(land.code).toBe(1);
      expect(land.out).toEqual([]);
      expect(land.err).toEqual([`fleetctl ship: Ship ${id} is not launched`]);
    }
  });
});
