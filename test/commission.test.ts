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
import { main } from "../src/cli.ts";
import { CommissionError, commission } from "../src/commission.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-commission-")));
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
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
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

function plainFolder(): string {
  const dir = join(base, `plain${n++}`);
  mkdirSync(dir);
  return dir;
}

describe("commission", () => {
  test("creates the silo, keeps git status empty, and a second run changes nothing", () => {
    const repo = sampleRepo();
    expect(commission(repo).changes.length).toBeGreaterThan(0);
    for (const f of ["ops.toml", "palace/pointer.toml"])
      expect(existsSync(join(repo, ".fleet", f))).toBe(true);
    for (const d of ["ships", "spacedock", "ledger", "palace"])
      expect(existsSync(join(repo, ".fleet", d))).toBe(true);
    expect(readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")).toContain(
      "schema_version = 1",
    );
    expect(git(repo, "status", "--porcelain")).toBe("");

    const exclude = join(repo, ".git", "info", "exclude");
    const bytes = readFileSync(exclude);
    const ops = readFileSync(join(repo, ".fleet", "ops.toml"));
    expect(commission(repo).changes).toEqual([]);
    expect(readFileSync(exclude).equals(bytes)).toBe(true);
    expect(readFileSync(join(repo, ".fleet", "ops.toml")).equals(ops)).toBe(
      true,
    );
    const text = readFileSync(exclude, "utf8");
    expect(text.split("\n").filter((l) => l === "/.fleet/")).toHaveLength(1);
    expect(text).not.toContain("\r");
  }, 15000);

  test("a subfolder commissions the repository root", () => {
    const repo = sampleRepo();
    mkdirSync(join(repo, "sub"));
    expect(commission(join(repo, "sub")).root).toBe(repo);
    expect(existsSync(join(repo, ".fleet", "ops.toml"))).toBe(true);
    expect(existsSync(join(repo, "sub", ".fleet"))).toBe(false);
  }, 15000);

  test("appends to an exclude file with no trailing newline", () => {
    const repo = sampleRepo();
    const exclude = join(repo, ".git", "info", "exclude");
    writeFileSync(exclude, "*.log");
    commission(repo);
    expect(readFileSync(exclude, "utf8")).toBe("*.log\n/.fleet/\n");
  }, 15000);

  test("works in a linked worktree using the shared exclude file", () => {
    const repo = sampleRepo();
    const wt = join(base, `wt${n++}`);
    git(repo, "worktree", "add", "-q", "-b", "side", wt);
    commission(wt);
    expect(existsSync(join(wt, ".fleet", "ops.toml"))).toBe(true);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(
      readFileSync(join(repo, ".git", "info", "exclude"), "utf8"),
    ).toContain("/.fleet/");
    expect(commission(wt).changes).toEqual([]);
  }, 15000);

  test("refuses a folder outside any git repository", () => {
    expect(() => commission(plainFolder())).toThrow(CommissionError);
  });

  test("refuses a missing path", () => {
    expect(() => commission(join(base, "nope"))).toThrow(CommissionError);
  });
});

describe("fleetctl commission command", () => {
  test("reports created items, then no changes", () => {
    const repo = sampleRepo();
    const out: string[] = [];
    expect(main(["commission", repo], (l) => out.push(l))).toBe(0);
    expect(out.length).toBeGreaterThan(0);
    const again: string[] = [];
    expect(main(["commission", repo], (l) => again.push(l))).toBe(0);
    expect(again).toHaveLength(1);
    expect(again[0]).toContain("no changes");
  }, 15000);

  test("exits non-zero with a message outside a repository", () => {
    const errs: string[] = [];
    const code = main(
      ["commission", plainFolder()],
      () => {},
      (l) => errs.push(l),
    );
    expect(code).toBe(1);
    expect(errs[0]).toContain("not inside a git repository");
  });
});
