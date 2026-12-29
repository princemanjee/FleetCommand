// A merge stopped after the default branch moved is finished by the next press (task P30.SS2.SH5.T15).
// The stop is real: a post-merge hook in the made-up project holds the merge right after the branch moved,
// and the test ends the whole process tree of that fleetctl run.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { dropStaleIndexLock } from "../src/merge-guard.ts";
import {
  acceptItem,
  addItem,
  findItem,
  rejectItem,
  requirePlan,
} from "../src/plan-store.ts";
import { mergeBerth } from "../src/ship-merge.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-halfmerge-")));
const home = join(base, "home");
process.env.FLEET_HOME = home;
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
/** A made-up project with Task t1; `work` makes the commit on its branch, then the owner accepts it. */
async function project(
  o: { policy?: string; work?: boolean; accept?: boolean } = {},
): Promise<string> {
  const { work = true, accept = true } = o;
  const repo = join(base, `r${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  if (o.policy !== undefined)
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `${readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")}\n[merge]\npolicy = "${o.policy}"\n`,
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
  const { berth } = getBerth(repo, "t1", { ship: "s1" });
  if (work) {
    writeFileSync(join(berth.path, "one.txt"), "1\n");
    git(berth.path, "add", "one.txt");
    git(berth.path, "commit", "-q", "-m", "work t1");
  }
  if (accept)
    await acceptItem(repo, "t1", "accepted for the test", {
      planNow: () => new Date(Date.now() + 3_600_000),
    });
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
const status = (repo: string) => findItem(requirePlan(repo), "t1").status;

/**
 * Run `fleetctl ship merge t1` as its own process and end it (the whole process tree) right after the default
 * branch moved: a post-merge hook of the project says the branch moved and then waits.
 */
async function stopAfterBranchMoved(repo: string): Promise<void> {
  const marker = join(repo, "moved.marker");
  const log = join(repo, "run.log");
  const hook = join(repo, ".git", "hooks", "post-merge");
  writeFileSync(hook, `#!/bin/sh\necho moved > "moved.marker"\nsleep 600\n`, {
    mode: 0o755,
  });
  const child = spawn(
    process.execPath,
    [
      join(import.meta.dir, "..", "src", "cli.ts"),
      "ship",
      "merge",
      "t1",
      "--repo",
      repo,
    ],
    {
      stdio: ["ignore", openSync(log, "w"), openSync(log, "a")],
      windowsHide: true,
      detached: process.platform !== "win32",
      cwd: repo,
      // The owner's press: not from inside an agent's copy.
      env: {
        ...process.env,
        FLEET_HOME: home,
        FLEET_COMMANDER_TASK: undefined,
        AI_AGENT: undefined,
      },
    },
  );
  const pid = child.pid as number;
  const until = Date.now() + 90_000;
  while (!existsSync(marker) && Date.now() < until)
    await new Promise((r) => setTimeout(r, 100));
  expect(
    existsSync(marker)
      ? "moved"
      : `no marker; the run said: ${readFileSync(log, "utf8")}`,
  ).toBe("moved");
  if (process.platform === "win32")
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
      windowsHide: true,
    });
  else process.kill(-pid, "SIGKILL");
  await new Promise((r) => child.once("exit", r));
  rmSync(hook, { force: true });
}

describe("a merge really stopped after the branch moved", () => {
  test("fast-forward: the next press marks the Task done, records one merge, removes the trial copy", async () => {
    const repo = await project();
    await stopAfterBranchMoved(repo);
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "fleet/cmd/t1"),
    );
    const trial = leaveTrialCopy(repo);
    expect(status(repo)).not.toBe("done");
    expect(merges(repo)).toBe(0);

    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(status(repo)).toBe("done");
    expect(merges(repo)).toBe(1);
    expect(existsSync(trial)).toBe(false);

    await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(merges(repo)).toBe(1);
  });

  test("squash: one commit, not two", async () => {
    const repo = await project({ policy: "squash" });
    const before = Number(git(repo, "rev-list", "--count", "main"));
    await stopAfterBranchMoved(repo);
    const head = git(repo, "rev-parse", "main");
    expect(Number(git(repo, "rev-list", "--count", "main"))).toBe(before + 1);
    const trial = leaveTrialCopy(repo);

    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(git(repo, "rev-parse", "main")).toBe(head);
    expect(Number(git(repo, "rev-list", "--count", "main"))).toBe(before + 1);
    expect(status(repo)).toBe("done");
    expect(merges(repo)).toBe(1);
    expect(existsSync(trial)).toBe(false);
  });
});

describe("a branch that holds nothing of its own is not finished", () => {
  test("a fresh branch, not accepted, is not marked done", async () => {
    const repo = await project({ work: false, accept: false });
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1); // as before: the Task is not accepted
    expect(status(repo)).not.toBe("done");
    expect(merges(repo)).toBe(0);
  });

  test("a fresh branch the owner accepted is not marked done and records nothing", async () => {
    const repo = await project({ work: false });
    await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(status(repo)).not.toBe("done");
    expect(merges(repo)).toBe(0);
  });

  test("a second round after a landing is not finished, and its old record does not hide the missing one", async () => {
    const repo = await project();
    expect((await cli(["ship", "merge", "t1", "--repo", repo])).code).toBe(0);
    expect(status(repo)).toBe("done");
    expect(merges(repo)).toBe(1);

    // The Task is sent back: no accept, a branch tip that main already holds.
    await rejectItem(repo, "t1");
    expect(status(repo)).not.toBe("done");
    await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(status(repo)).not.toBe("done");
    expect(merges(repo)).toBe(1);

    // New work in round two, accepted, main moved to it and stopped: the old record is not this round's.
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    writeFileSync(join(berth.path, "two.txt"), "2\n");
    git(berth.path, "add", "two.txt");
    git(berth.path, "commit", "-q", "-m", "round two");
    await acceptItem(repo, "t1", "accepted round two", {
      planNow: () => new Date(Date.now() + 7_200_000),
    });
    git(repo, "merge", "--ff-only", "-q", "fleet/cmd/t1");
    await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(status(repo)).toBe("done");
    expect(merges(repo)).toBe(2);
  });
});

describe("the checkout a stopped fast-forward left", () => {
  test("a changed checkout is touched in no way, and a warning names it", async () => {
    const repo = await project();
    git(repo, "merge", "--ff-only", "-q", "fleet/cmd/t1");
    writeFileSync(join(repo, "a.txt"), "changed by hand\n");
    const r = await mergeBerth(repo, "t1");
    expect(r.outcome).toBe("up-to-date");
    expect(r.warnings.join("\n").replace(/\\/g, "/")).toContain(
      repo.replace(/\\/g, "/"),
    );
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("changed by hand\n");
    expect(status(repo)).toBe("done");
  });
});

describe("an index.lock is removed only when its maker is gone", () => {
  async function lockedRepo(): Promise<{ repo: string; lock: string }> {
    const repo = await project({ work: false, accept: false });
    const lock = join(repo, ".git", "index.lock");
    writeFileSync(lock, "");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, old, old);
    return { repo, lock };
  }

  test("git runs: the lock stays", async () => {
    const { repo, lock } = await lockedRepo();
    expect(dropStaleIndexLock(repo, { gitRunning: () => true })).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  test("no git runs: the lock goes", async () => {
    const { repo, lock } = await lockedRepo();
    expect(dropStaleIndexLock(repo, { gitRunning: () => false })).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  test("it cannot be told: the lock stays", async () => {
    const { repo, lock } = await lockedRepo();
    expect(dropStaleIndexLock(repo, { gitRunning: () => undefined })).toBe(
      false,
    );
    expect(existsSync(lock)).toBe(true);
  });

  test("a lock younger than two minutes stays even when no git runs", async () => {
    const { repo, lock } = await lockedRepo();
    const now = Date.now();
    utimesSync(lock, new Date(now - 30_000), new Date(now - 30_000));
    expect(
      dropStaleIndexLock(repo, { gitRunning: () => false, now: () => now }),
    ).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });
});
