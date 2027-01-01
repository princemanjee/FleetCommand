import { afterAll, describe, expect, test } from "bun:test";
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
import { commission, EXCLUDE_ENTRY } from "../src/commission.ts";
import { DecommissionError, decommission } from "../src/decommission.ts";
import {
  getFleetHome,
  readSpacedockRegistry,
  spacedockMirrorDir,
} from "../src/fleet-home.ts";
import { appendEvent, LEDGER_FILE } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-decomm-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};
delete gitEnv.GIT_CONFIG_KEY_0;
delete gitEnv.GIT_CONFIG_VALUE_0;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.error || r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr ?? r.error?.message}`);
  return r.stdout;
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

function commitIn(dir: string, file: string, content: string): void {
  writeFileSync(join(dir, file), content);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", file);
}

function registryEntries(): { name: string; path: string }[] {
  return readSpacedockRegistry(getFleetHome());
}

function registered(repo: string): boolean {
  const target = repo.toLowerCase();
  return registryEntries().some(
    (e) =>
      e.path.toLowerCase() === target ||
      e.path.toLowerCase() === realpathSync(repo).toLowerCase(),
  );
}

describe("decommission", () => {
  test("removes berths, the registry entry and the mirror, and keeps the silo", async () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    const r = await appendEvent(repo, { kind: "ship.report", data: { i: 1 } });
    expect(r.mirrored).toBe(true);
    const mirrorDir = spacedockMirrorDir(repo);
    expect(existsSync(join(mirrorDir, LEDGER_FILE))).toBe(true);
    expect(registered(repo)).toBe(true);

    const res = decommission(repo);
    expect(res.removed.join("\n")).toContain("removed berth cmd-t37");
    expect(res.removed.join("\n")).not.toContain("removed .fleet/");
    expect(res.removed.join("\n")).not.toContain("exclude entry");
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock from the fleet home registry",
    );
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock mirror from the fleet home",
    );

    expect(existsSync(join(repo, ".fleet", "ledger", LEDGER_FILE))).toBe(true);
    expect(existsSync(b.path)).toBe(false);
    // The worktree record is gone; the branch the Commander worked on stays.
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(
      "cmd-t37",
    );
    expect(
      git(repo, "show-ref", "--verify", "--quiet", "refs/heads/fleet/cmd/t37"),
    ).toBe("");
    expect(
      readFileSync(join(repo, ".git", "info", "exclude"), "utf8"),
    ).toContain(EXCLUDE_ENTRY);
    expect(registered(repo)).toBe(false);
    expect(existsSync(mirrorDir)).toBe(false);
    // Nothing outside the spacedock was touched.
    expect(existsSync(join(repo, "a.txt"))).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("refuses a berth with uncommitted changes and removes nothing", () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    writeFileSync(join(b.path, "wip.txt"), "wip\n");
    expect(() => decommission(repo)).toThrow(DecommissionError);
    try {
      decommission(repo);
    } catch (e) {
      expect((e as Error).message).toContain("uncommitted changes");
    }
    expect(existsSync(join(repo, ".fleet"))).toBe(true);
    expect(existsSync(b.path)).toBe(true);
    expect(registered(repo)).toBe(true);
    expect(
      readFileSync(join(repo, ".git", "info", "exclude"), "utf8"),
    ).toContain(EXCLUDE_ENTRY);

    // --force takes it, and the working file goes with the berth.
    const out: string[] = [];
    expect(main(["decommission", repo, "--force"], (l) => out.push(l))).toBe(0);
    expect(registered(repo)).toBe(false);
    expect(existsSync(b.path)).toBe(false);
  }, 30000);

  test("refuses unmerged commits and goes through once they are merged", () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    commitIn(b.path, "work.txt", "work\n");
    expect(() => decommission(repo)).toThrow(DecommissionError);
    try {
      decommission(repo);
    } catch (e) {
      expect((e as Error).message).toContain("unmerged commit");
      expect((e as Error).message).toContain("fleet/cmd/t37");
    }
    expect(existsSync(join(repo, ".fleet"))).toBe(true);

    // Land the work on the default branch and the berth may go without force.
    git(repo, "merge", "-q", "--no-edit", "fleet/cmd/t37");
    const res = decommission(repo);
    expect(res.removed.join("\n")).toContain("removed berth cmd-t37");
    expect(existsSync(b.path)).toBe(false);
  }, 30000);

  test("decommissions what is left after a git clean took the silo", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await appendEvent(repo, { kind: "ship.report", data: { i: 1 } });
    expect(r.mirrored).toBe(true);
    git(repo, "clean", "-fdx");
    expect(existsSync(join(repo, ".fleet"))).toBe(false);

    const res = decommission(repo);
    expect(res.removed.join("\n")).toContain(
      "removed the exclude entry /.fleet/",
    );
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock from the fleet home registry",
    );
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock mirror from the fleet home",
    );
    expect(res.removed.join("\n")).not.toContain("removed .fleet/");
    expect(registered(repo)).toBe(false);
    expect(existsSync(spacedockMirrorDir(repo))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("a refusal and --force agree about the berths: the branch stays either way", () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    commitIn(b.path, "work.txt", "work\n");
    expect(() => decommission(repo, { force: true })).not.toThrow();
    expect(
      git(repo, "show-ref", "--verify", "--quiet", "refs/heads/fleet/cmd/t37"),
    ).toBe("");
    expect(git(repo, "log", "--oneline", "-1", "fleet/cmd/t37")).toContain(
      "work.txt",
    );
  }, 30000);

  test("refuses a folder outside any git repository", () => {
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    expect(() => decommission(dir)).toThrow(DecommissionError);
    try {
      decommission(dir);
    } catch (e) {
      expect((e as Error).message).toContain("not inside a git repository");
    }
  });
});

function run(...args: string[]): string {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  expect(err).toEqual([]);
  expect(code).toBe(0);
  return out.join("\n");
}

/** A commissioned repository with one plan item, then decommissioned. */
async function decommissionedWithPlan(...flags: string[]): Promise<string> {
  const repo = sampleRepo();
  commission(repo);
  expect(await main(["plan", "init", "--root", repo], () => {})).toBe(0);
  const add = ["--level", "epic", "--title", "Kept planet"];
  expect(await main(["plan", "add", "--root", repo, ...add], () => {})).toBe(0);
  run("decommission", repo, ...flags);
  return repo;
}

describe("decommission and the plan", () => {
  test("keeps the plan, out of git, and takes the project off the list", async () => {
    const repo = await decommissionedWithPlan();
    expect(existsSync(join(repo, ".fleet", "ledger", "plan.json"))).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(run("spacedock", "ls")).not.toContain(repo);
  }, 30000);

  test("commission again brings the plan item back", async () => {
    const repo = await decommissionedWithPlan();
    run("commission", repo);
    const out: string[] = [];
    await main(["plan", "list", "--root", repo], (l) => out.push(l));
    expect(out.join("\n")).toContain("Kept planet");
  }, 30000);

  test("--remove-plan removes .fleet/ and the exclude entry", async () => {
    const repo = await decommissionedWithPlan("--remove-plan");
    expect(existsSync(join(repo, ".fleet"))).toBe(false);
    expect(
      readFileSync(join(repo, ".git", "info", "exclude"), "utf8"),
    ).not.toContain(EXCLUDE_ENTRY);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("a kept .fleet/ in the main worktree stays out of git when a linked one is pointed at", () => {
    const repo = sampleRepo();
    commission(repo);
    const linked = join(base, `linked${n++}`);
    git(repo, "worktree", "add", "-q", "--detach", linked);
    run("decommission", linked, "--remove-plan");
    expect(existsSync(join(repo, ".fleet"))).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);
});

describe("decommission command", () => {
  test("prints one line per thing removed and exits zero", async () => {
    const repo = sampleRepo();
    commission(repo);
    getBerth(repo, "t37");
    const out: string[] = [];
    expect(main(["decommission", repo], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("removed berth cmd-t37");
    expect(out.join("\n")).not.toContain("removed .fleet/");
  }, 30000);

  test("a refusal exits non-zero with the reasons on stderr", () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    writeFileSync(join(b.path, "wip.txt"), "wip\n");
    const errs: string[] = [];
    expect(
      main(
        ["decommission", repo],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs.join("\n")).toContain("uncommitted changes");
    expect(errs.join("\n")).toContain("--force");
  }, 30000);

  test("unknown options are a usage error", () => {
    const repo = sampleRepo();
    const errs: string[] = [];
    expect(
      main(
        ["decommission", repo, "--nope"],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs.join("\n")).toContain("Usage: fleetctl decommission");
  });
});
