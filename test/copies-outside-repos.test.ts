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
import { dirname, join } from "node:path";
import { berthRootOf, getBerth } from "../src/berth.ts";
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

  test.skipIf(!!process.env.CI)(
    "a temp folder that is itself inside a repository fails",
    () => {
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
    },
  );
});

describe("a repository inside another repository", () => {
  test("its berths are made outside the parent repository", () => {
    const parent = join(base, "parent");
    initRepo(parent);
    writeFileSync(join(parent, "CLAUDE.md"), "parent contract\n");
    const inner = join(parent, "projects", "inner");
    initRepo(inner);
    commission(inner);
    const dir = berthRootOf(inner, process.platform as "win32");
    expect(norm(dir).startsWith(`${norm(fleetHome)}/berths/`)).toBe(true);
    const { berth } = getBerth(inner, "t1");
    expect(existsSync(berth.path)).toBe(true);
    expect(norm(berth.path).startsWith(`${norm(parent)}/`)).toBe(false);
    // No folder above the berth belongs to a repository other than the berth itself.
    expect(enclosingRepo(dirname(berth.path))).toBeNull();
    expect(
      existsSync(
        join(parent, "projects", "inner", ".fleet", "spacedock", "cmd-t1"),
      ),
    ).toBe(false);
  });

  test("a repository that is not inside another keeps its berths under .fleet/spacedock", () => {
    const solo = join(base, "solo");
    initRepo(solo);
    commission(solo);
    const dir = berthRootOf(solo, process.platform as "win32");
    expect(norm(dir)).toBe(norm(join(solo, ".fleet", "spacedock")));
  });
});
