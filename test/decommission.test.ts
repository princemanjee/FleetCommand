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
import { EXCLUDE_ENTRY, commission } from "../src/commission.ts";
import { DecommissionError, decommission } from "../src/decommission.ts";
import {
  getFleetHome,
  readSpacedockRegistry,
  spacedockMirrorDir,
} from "../src/fleet-home.ts";
import { LEDGER_FILE, appendEvent } from "../src/ledger.ts";
import { main } from "../src/cli.ts";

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
  test("removes berths, the silo, the exclude entry, the registry entry and the mirror", async () => {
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
    expect(res.removed.join("\n")).toContain("removed .fleet/");
    expect(res.removed.join("\n")).toContain(
      "removed the exclude entry /.fleet/",
    );
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock from the fleet home registry",
    );
    expect(res.removed.join("\n")).toContain(
      "removed the spacedock mirror from the fleet home",
    );

    expect(existsSync(join(repo, ".fleet"))).toBe(false);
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
    ).not.toContain(EXCLUDE_ENTRY);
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
    expect(existsSync(join(repo, ".fleet"))).toBe(false);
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
    expect(res.removed.length).toBeGreaterThan(0);
    expect(existsSync(join(repo, ".fleet"))).toBe(false);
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

describe("decommission command", () => {
  test("prints one line per thing removed and exits zero", async () => {
    const repo = sampleRepo();
    commission(repo);
    getBerth(repo, "t37");
    const out: string[] = [];
    expect(main(["decommission", repo], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("removed berth cmd-t37");
    expect(out.join("\n")).toContain("removed .fleet/");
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
