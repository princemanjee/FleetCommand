import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BerthError,
  berthRootOf,
  findStrayBerths,
  getBerth,
  relocateBerths,
} from "../src/berth.ts";
import { findDoctorFindings } from "../src/doctor.ts";
import { commission } from "../src/commission.ts";
import {
  assertOutsideRepos,
  enclosingRepo,
  ScratchError,
  scratchDir,
} from "../src/scratch.ts";

setDefaultTimeout(60000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-outside-")));
const fleetHome = join(base, "fleet-home");
// The preload gives every test file its own fleet home; put it back afterwards, so the files
// run after this one in the same process never reach the real fleet.
const savedFleetHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (savedFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedFleetHome;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
}

const norm = (p: string) => p.split("\\").join("/").toLowerCase();

describe("scratch copies are outside every repository", () => {
  test("a scratch folder is made outside any repository", () => {
    const dir = scratchDir("fleetctl-scratch-");
    try {
      expect(enclosingRepo(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a scratch folder inside a repository is refused and not left behind", () => {
    const repo = join(base, "outer-scratch");
    initRepo(repo);
    expect(() => assertOutsideRepos(join(repo, "sub", "x"))).toThrow(
      ScratchError,
    );
    expect(() => scratchDir("x-", repo)).toThrow(ScratchError);
  });

  test("a temp folder that is itself inside a repository fails", () => {
    const repo = join(base, "outer-tmp");
    initRepo(repo);
    const saved = {
      TMPDIR: process.env.TMPDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
    };
    process.env.TMPDIR = process.env.TEMP = process.env.TMP = repo;
    try {
      expect(() => scratchDir("y-")).toThrow(ScratchError);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("berths live inside their own repository", () => {
  test("a repository inside another repository keeps its berths in its own .fleet/spacedock", () => {
    const parent = join(base, "parent");
    initRepo(parent);
    const inner = join(parent, "projects", "inner");
    initRepo(inner);
    commission(inner);
    const dir = berthRootOf(inner, process.platform as "win32");
    expect(norm(dir)).toBe(norm(join(inner, ".fleet", "spacedock")));
    const { berth } = getBerth(inner, "t1");
    expect(norm(berth.path)).toBe(norm(join(dir, "cmd-t1")));
    expect(norm(berth.path).startsWith(`${norm(fleetHome)}/`)).toBe(false);
  });

  test("a repository that is not inside another keeps its berths under .fleet/spacedock", () => {
    const solo = join(base, "solo");
    initRepo(solo);
    commission(solo);
    const dir = berthRootOf(solo, process.platform as "win32");
    expect(norm(dir)).toBe(norm(join(solo, ".fleet", "spacedock")));
  });

  test("a charter location outside the repository is refused", () => {
    const repo = join(base, "charter-out");
    initRepo(repo);
    commission(repo);
    const ops = join(repo, ".fleet", "ops.toml");
    const outside = join(base, "elsewhere").split("\\").join("/");
    writeFileSync(
      ops,
      `[berth]
location = "${outside}"
`,
    );
    expect(() => getBerth(repo, "t1")).toThrow(BerthError);
    expect(norm(berthRootOf(repo, process.platform as "win32"))).toBe(
      norm(join(repo, ".fleet", "spacedock")),
    );
  });

  test("a berth outside its repository is found, flagged by doctor and moved with its branch", () => {
    const repo = join(base, "stray-repo");
    initRepo(repo);
    commission(repo);
    const out = join(base, "app-data", "cmd-t9");
    mkdirSync(join(base, "app-data"), { recursive: true });
    git(repo, "worktree", "add", "-b", "fleet/cmd/t9", out);
    expect(findStrayBerths(repo).map((b) => b.task)).toEqual(["t9"]);
    const f = findDoctorFindings(repo, {
      platform: process.platform as "win32",
    });
    expect(f.some((x) => x.kind === "berths-outside-repo")).toBe(true);
    const r = relocateBerths(repo);
    expect(r.failed).toEqual([]);
    expect(r.moved.map((b) => b.task)).toEqual(["t9"]);
    expect(existsSync(out)).toBe(false);
    const target = join(repo, ".fleet", "spacedock", "cmd-t9");
    expect(existsSync(join(target, "a.txt"))).toBe(true);
    expect(git(target, "branch", "--show-current")).toBe("fleet/cmd/t9");
    expect(findStrayBerths(repo)).toEqual([]);
  });

  test("a berth that cannot move is reported and left", () => {
    const repo = join(base, "stray-locked");
    initRepo(repo);
    commission(repo);
    const out = join(base, "app-data", "cmd-t8");
    mkdirSync(join(base, "app-data"), { recursive: true });
    git(repo, "worktree", "add", "-b", "fleet/cmd/t8", out);
    git(repo, "worktree", "lock", out);
    const r = relocateBerths(repo);
    expect(r.moved).toEqual([]);
    expect(r.failed.map((x) => x.berth.task)).toEqual(["t8"]);
    expect(existsSync(out)).toBe(true);
  });
});
