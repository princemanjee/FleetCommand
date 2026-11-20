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
import {
  type Berth,
  BerthError,
  getBerth,
  listBerths,
  parseBerthLocation,
  removeWorktree,
  returnBerth,
} from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { toForwardSlashes, toLongPath } from "../src/paths.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-berth-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A throwaway repository with one commit, a `.gitignore` for `node_modules/`, and a `.fleet` silo. */
function sampleRepo(opts: { commission?: boolean } = {}): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  if (opts.commission !== false) commission(dir);
  return dir;
}

function commitIn(dir: string, file: string, text: string): string {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `add ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

const norm = (p: string) => toForwardSlashes(p).toLowerCase();

/** What `git worktree list --porcelain` says, minus the main working tree. */
function gitWorktrees(repo: string) {
  const text = git(repo, "worktree", "list", "--porcelain");
  return text
    .split(/\r?\n\r?\n/)
    .slice(1)
    .map((block) => {
      const f = (key: string) =>
        block
          .split(/\r?\n/)
          .find((l) => l.startsWith(`${key} `))
          ?.slice(key.length + 1);
      return {
        path: norm(f("worktree") as string),
        head: f("HEAD") as string,
        branch: f("branch")?.replace("refs/heads/", "") ?? null,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

function agrees(repo: string, berths: Berth[]) {
  expect(
    berths
      .map((b) => ({ path: norm(b.path), head: b.head, branch: b.branch }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  ).toEqual(gitWorktrees(repo));
}

describe("berth get and return", () => {
  test("get creates a berth on its own branch, status stays empty, return frees it, ls agrees with git", () => {
    const repo = sampleRepo();
    const r = getBerth(repo, "t1");
    expect(r.action).toBe("created");
    expect(norm(r.berth.path)).toBe(
      norm(join(repo, ".fleet", "spacedock", "cmd-t1")),
    );
    expect(existsSync(join(r.berth.path, "a.txt"))).toBe(true);
    expect(r.berth.branch).toBe("fleet/cmd/t1");
    expect(r.berth.state).toBe("in-use");
    expect(git(repo, "status", "--porcelain")).toBe("");
    agrees(repo, listBerths(repo));

    const back = returnBerth(repo, "t1");
    expect(back.action).toBe("returned");
    expect(back.berth.state).toBe("free");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(existsSync(r.berth.path)).toBe(true); // kept for reuse
    agrees(repo, listBerths(repo));
    expect(listBerths(repo)[0]?.state).toBe("free");
  });

  test("a second get for a held task reports the same berth and changes nothing", () => {
    const repo = sampleRepo();
    const first = getBerth(repo, "t1");
    const again = getBerth(repo, "t1");
    expect(again.action).toBe("held");
    expect(again.berth.path).toBe(first.berth.path);
    expect(listBerths(repo)).toHaveLength(1);
  });

  test("starts from the Ship's branch when launched, else from the default branch", () => {
    const repo = sampleRepo();
    const defaultHead = git(repo, "rev-parse", "HEAD");
    git(repo, "branch", "fleet/ship/sprint-s1");
    git(
      repo,
      "worktree",
      "add",
      "-q",
      join(base, "shipwork"),
      "fleet/ship/sprint-s1",
    );
    const shipHead = commitIn(join(base, "shipwork"), "ship.txt", "s\n");
    expect(shipHead).not.toBe(defaultHead);

    const onShip = getBerth(repo, "t1", { ship: "s1" });
    expect(onShip.base).toBe("fleet/ship/sprint-s1");
    expect(onShip.berth.head).toBe(shipHead);
    expect(existsSync(join(onShip.berth.path, "ship.txt"))).toBe(true);

    const noShip = getBerth(repo, "t2", { ship: "s9" });
    expect(noShip.berth.head).toBe(defaultHead);
    expect(noShip.note).toContain("not launched");
    expect(getBerth(repo, "t3").berth.head).toBe(defaultHead);
    git(repo, "worktree", "remove", "--force", join(base, "shipwork"));
  });

  test("a returned berth is reused by the next task and keeps its installed dependencies", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    mkdirSync(join(t1.berth.path, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(t1.berth.path, "node_modules", "dep", "x.js"), "x\n");
    returnBerth(repo, "t1");

    const t2 = getBerth(repo, "t2");
    expect(t2.action).toBe("reused");
    expect(norm(t2.berth.path)).toBe(
      norm(join(repo, ".fleet", "spacedock", "cmd-t2")),
    );
    expect(t2.berth.branch).toBe("fleet/cmd/t2");
    expect(
      readFileSync(join(t2.berth.path, "node_modules", "dep", "x.js"), "utf8"),
    ).toBe("x\n");
    expect(existsSync(t1.berth.path)).toBe(false); // renamed, not copied
    expect(listBerths(repo)).toHaveLength(1);
    expect(git(repo, "status", "--porcelain")).toBe("");
    agrees(repo, listBerths(repo));
  });

  test("a task that comes back finds its branch and commits where it left them", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    const work = commitIn(t1.berth.path, "work.txt", "w\n");
    returnBerth(repo, "t1");
    const again = getBerth(repo, "t1");
    expect(again.action).toBe("reused");
    expect(again.berth.branch).toBe("fleet/cmd/t1");
    expect(again.berth.head).toBe(work);
    expect(git(repo, "rev-parse", "fleet/cmd/t1")).toBe(work);
  });

  test("return refuses uncommitted changes; --force throws them away but keeps commits", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    const work = commitIn(t1.berth.path, "work.txt", "w\n");
    writeFileSync(join(t1.berth.path, "a.txt"), "changed\n");
    writeFileSync(join(t1.berth.path, "new.txt"), "new\n");
    expect(() => returnBerth(repo, "t1")).toThrow(/uncommitted changes/);
    expect(listBerths(repo)[0]?.state).toBe("in-use");

    returnBerth(repo, "t1", { force: true });
    expect(git(t1.berth.path, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(t1.berth.path, "a.txt"), "utf8").trim()).toBe("a");
    expect(existsSync(join(t1.berth.path, "new.txt"))).toBe(false);
    expect(git(repo, "rev-parse", "fleet/cmd/t1")).toBe(work);
  });

  test("returning twice is harmless; an unknown task is an error", () => {
    const repo = sampleRepo();
    getBerth(repo, "t1");
    returnBerth(repo, "t1");
    expect(returnBerth(repo, "t1").action).toBe("already-free");
    expect(() => returnBerth(repo, "nope")).toThrow(BerthError);
  });

  test("--discard removes the berth even when it holds deep dependency folders, and keeps the branch", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    const work = commitIn(t1.berth.path, "work.txt", "w\n");
    const deep = join(
      t1.berth.path,
      "node_modules",
      ...Array(40).fill("deepfolder"),
    );
    expect(deep.length).toBeGreaterThan(260);
    const p = { platform: process.platform as "win32" | "darwin" | "linux" };
    mkdirSync(toLongPath(deep, p, true), { recursive: true });
    writeFileSync(toLongPath(join(deep, "f.js"), p, true), "x\n");

    const r = returnBerth(repo, "t1", { discard: true });
    expect(r.action).toBe("discarded");
    expect(existsSync(t1.berth.path)).toBe(false);
    expect(listBerths(repo)).toEqual([]);
    expect(gitWorktrees(repo)).toEqual([]);
    expect(git(repo, "rev-parse", "fleet/cmd/t1")).toBe(work);
  });

  test("removeWorktree falls back to deleting the folder when git will not", () => {
    const repo = sampleRepo();
    const stray = join(repo, ".fleet", "spacedock", "cmd-stray");
    mkdirSync(join(stray, "sub"), { recursive: true });
    writeFileSync(join(stray, "sub", "f.txt"), "x\n");
    const how = removeWorktree(
      {
        platform: process.platform as "win32" | "darwin" | "linux",
        root: repo,
      },
      stray,
    );
    expect(how).toBe("fallback");
    expect(existsSync(stray)).toBe(false);
  });

  test("a berth folder deleted by hand is pruned and can be made again", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    rmSync(t1.berth.path, { recursive: true, force: true });
    expect(listBerths(repo)[0]?.state).toBe("missing");
    expect(getBerth(repo, "t1").action).toBe("created");
  });

  test("works from inside a berth and from a subfolder of the repository", () => {
    const repo = sampleRepo();
    const t1 = getBerth(repo, "t1");
    expect(getBerth(t1.berth.path, "t2").action).toBe("created");
    mkdirSync(join(repo, "sub"));
    expect(listBerths(join(repo, "sub")).map((b) => b.task)).toEqual([
      "t1",
      "t2",
    ]);
  });
});

describe("berth location", () => {
  test("parseBerthLocation reads only [berth] location and tolerates its absence", () => {
    const B = "[berth]\n";
    expect(parseBerthLocation("")).toBeUndefined();
    expect(parseBerthLocation("schema_version = 1\n")).toBeUndefined();
    expect(parseBerthLocation(B + 'location = "/x/y"\n')).toBe("/x/y");
    expect(
      parseBerthLocation(
        "schema_version = 1\r\n[berth]\r\nlocation = '/x/y' # c\r\n[merge]\r\n",
      ),
    ).toBe("/x/y");
    expect(parseBerthLocation(`${B}location = "C:\\\\a\\\\b"`)).toBe(
      "C:\\a\\b",
    );
    expect(parseBerthLocation(B + 'location = ""')).toBeUndefined();
    expect(parseBerthLocation(B + "other = 1")).toBeUndefined();
    expect(
      parseBerthLocation('location = "/x"\n[other]\nlocation = "/y"'),
    ).toBeUndefined();
    expect(parseBerthLocation("[other]\nx = 1\n" + B + 'location = "/z"')).toBe(
      "/z",
    );
    expect(() => parseBerthLocation(B + "location = 5")).toThrow(BerthError);
    expect(() => parseBerthLocation(B + String.raw`location = "C:\a"`)).toThrow(
      BerthError,
    );
  });

  test("an absolute location outside the repository holds the berths and the surface stays clean", () => {
    const repo = sampleRepo();
    const outside = join(base, `outside${n++}`);
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `schema_version = 1\n[berth]\nlocation = "${toForwardSlashes(outside)}"\n`,
    );
    const r = getBerth(repo, "t1");
    expect(norm(r.berth.path)).toBe(
      norm(join(realpathSync(outside), "cmd-t1")),
    );
    expect(existsSync(join(repo, ".fleet", "spacedock", "cmd-t1"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
    agrees(repo, listBerths(repo));
    returnBerth(repo, "t1");
    expect(getBerth(repo, "t2").action).toBe("reused");
  });

  test("a relative location is taken from the repository root", () => {
    const repo = sampleRepo();
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      '[berth]\nlocation = ".fleet/elsewhere"\n',
    );
    const r = getBerth(repo, "t1");
    expect(norm(r.berth.path)).toBe(
      norm(join(repo, ".fleet", "elsewhere", "cmd-t1")),
    );
  });
});

describe("refusals", () => {
  test("bad task names", () => {
    const repo = sampleRepo();
    for (const bad of ["", "../x", "a/b", "a b", ".x", "x..y", "x.lock", "-x"])
      expect(() => getBerth(repo, bad)).toThrow(/invalid task name/);
  });

  test("a repository that is not commissioned, and a folder outside git", () => {
    expect(() => getBerth(sampleRepo({ commission: false }), "t1")).toThrow(
      /not commissioned/,
    );
    const plain = join(base, `plain${n++}`);
    mkdirSync(plain);
    expect(() => listBerths(plain)).toThrow(/not inside a git repository/);
  });

  test("a folder that is already where the berth would go is not overwritten", () => {
    const repo = sampleRepo();
    const target = join(repo, ".fleet", "spacedock", "cmd-t1");
    mkdirSync(target);
    expect(() => getBerth(repo, "t1")).toThrow(/not a berth known to git/);
  });

  test("an uncreatable [berth] location reports a clean BerthError instead of crashing", () => {
    const repo = sampleRepo();
    const blocker = join(base, `blocker${n++}`);
    writeFileSync(blocker, "not a folder\n");
    const bad = join(blocker, "berths");
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `schema_version = 1\n[berth]\nlocation = "${toForwardSlashes(bad)}"\n`,
    );
    expect(() => getBerth(repo, "T1")).toThrow(BerthError);
    expect(() => getBerth(repo, "T1")).toThrow(/cannot make the berth folder/);

    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      ["berth", "get", "T1", "--repo", repo],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err[0]).toStartWith(
      `fleetctl berth: cannot make the berth folder ${bad}:`,
    );

    const lsErr: string[] = [];
    expect(
      main(
        ["berth", "ls", "--repo", repo],
        () => {},
        (l) => lsErr.push(l),
      ),
    ).toBe(1);
    expect(lsErr[0]).toStartWith(
      `fleetctl berth: cannot make the berth folder ${bad}:`,
    );

    if (process.platform === "win32") {
      const missing = [..."ZYXWVUTSRQPONMLKJIHGFED"].find(
        (d) => !existsSync(`${d}:\\`),
      );
      if (missing !== undefined) {
        writeFileSync(
          join(repo, ".fleet", "ops.toml"),
          `schema_version = 1\n[berth]\nlocation = "${missing}:/nonexistent_drive_berth"\n`,
        );
        const winOut: string[] = [];
        const winErr: string[] = [];
        const winCode = main(
          ["berth", "get", "T1", "--repo", repo],
          (l) => winOut.push(l),
          (l) => winErr.push(l),
        );
        expect(winCode).toBe(1);
        expect(winOut).toEqual([]);
        expect(winErr[0]).toStartWith(
          `fleetctl berth: cannot make the berth folder ${missing}:\\nonexistent_drive_berth:`,
        );
      }
    }
  });
});

describe("fleetctl berth", () => {
  test("get, ls --json and return through the command line", () => {
    const repo = sampleRepo();
    const run = (...args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = main(
        ["berth", ...args, "--repo", repo],
        (l) => out.push(l),
        (l) => err.push(l),
      );
      return { code, out, err };
    };
    const got = run("get", "t1");
    expect(got.code).toBe(0);
    expect(got.out[0]).toContain("created berth t1");
    const ls = run("ls", "--json");
    agrees(repo, JSON.parse(ls.out[0] as string) as Berth[]);
    expect(run("return", "t1").out[0]).toContain("returned berth t1");
    expect(
      (JSON.parse(run("ls", "--json").out[0] as string) as Berth[])[0]?.state,
    ).toBe("free");
    expect(run("get").code).toBe(1);
    expect(run("get", "t1", "--bogus").code).toBe(1);
    expect(run("return", "zzz").err[0]).toContain("no berth for task zzz");
    expect(
      main(
        ["berth"],
        () => {},
        () => {},
      ),
    ).toBe(1);
  });

  test("the real command works as a separate process", () => {
    const repo = sampleRepo();
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, "berth", ...args, "--repo", repo], {
        encoding: "utf8",
      });
    const got = run("get", "t1", "--json");
    expect(got.status).toBe(0);
    const path = (JSON.parse(got.stdout) as { berth: Berth }).berth.path;
    expect(existsSync(path)).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(run("return", "t1").status).toBe(0);
    const ls = JSON.parse(run("ls", "--json").stdout) as Berth[];
    agrees(repo, ls);
    expect(ls[0]?.state).toBe("free");
  });
});
