// Plan task P22.SS1.SH1.T1: fleetctl git and fs JSON helpers, and tiered diffs.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";

setDefaultTimeout(60000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-git-json-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
let taskN = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  return dir;
}

/** A fresh task id so the registry search cannot match another test's berth. */
function nextTask(): string {
  taskN += 1;
  return `GJF${process.pid % 10000}X${taskN}`;
}

async function run(
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function json(args: string[]): Promise<Record<string, unknown>> {
  const r = await run(args);
  if (r.code !== 0) throw new Error(`fleetctl ${args.join(" ")}: ${r.err}`);
  return JSON.parse(r.out) as Record<string, unknown>;
}

function berthPath(repo: string, task: string): string {
  const r = spawnSync(
    process.execPath,
    ["src/cli.ts", "berth", "ls", "--repo", repo, "--json"],
    { cwd: join(import.meta.dir, ".."), encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`berth ls: ${r.stderr}`);
  const found = (
    JSON.parse(r.stdout) as Array<{ task: string; path: string }>
  ).find((b) => b.task === task);
  if (!found) throw new Error(`no berth ${task}`);
  return found.path;
}

function snapshot(repo: string, berth: string): string {
  return [
    git(repo, "status", "--porcelain"),
    git(repo, "for-each-ref"),
    git(berth, "status", "--porcelain"),
    git(berth, "rev-parse", "HEAD"),
    readdirSync(berth).sort().join(","),
  ].join("\n--\n");
}

describe("fleetctl git JSON commands", () => {
  test("status, files, diff, show and log read a berth and change nothing", async () => {
    const repo = sampleRepo();
    const task = nextTask();
    spawnSync(
      process.execPath,
      ["src/cli.ts", "berth", "get", task, "--repo", repo],
      {
        cwd: join(import.meta.dir, ".."),
      },
    );
    const berth = berthPath(repo, task);
    writeFileSync(join(berth, "b.txt"), "one\ntwo\n");
    git(berth, "add", "b.txt");
    git(berth, "commit", "-q", "-m", "add b");
    writeFileSync(join(berth, "a.txt"), "a\nmore\n");
    writeFileSync(join(berth, "new.txt"), "n1\nn2\n");

    const before = snapshot(repo, berth);

    // status --task finds the berth through the spacedock registry even without --repo.
    const status = await json(["git", "status", "--task", task, "--json"]);
    expect(status).toMatchObject({
      task,
      branch: `fleet/cmd/${task}`,
      target: "main",
      dirty: 2,
    });
    const sfiles = status.files as Array<Record<string, unknown>>;
    expect(
      sfiles.map((f) => [f.path, f.status, f.additions, f.loadMode]),
    ).toEqual([
      ["a.txt", "modified", 1, "auto"],
      ["new.txt", "untracked", 2, "auto"],
    ]);

    const files = await json([
      "git",
      "files",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    const all = files.files as Array<Record<string, unknown>>;
    expect(all.map((f) => f.path)).toEqual(["a.txt", "b.txt", "new.txt"]);
    expect(all.every((f) => f.loadMode === "auto")).toBe(true);
    expect(all.every((f) => !("diff" in f))).toBe(true);

    const diff = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    expect(diff.branch).toBe(`fleet/cmd/${task}`);
    const dfiles = diff.files as Array<Record<string, unknown>>;
    expect(dfiles.map((f) => f.path)).toEqual(["a.txt", "b.txt", "new.txt"]);
    for (const f of dfiles) {
      expect(Object.keys(f)).toEqual([
        "path",
        "status",
        "additions",
        "deletions",
        "truncated",
        "diff",
        "loadMode",
      ]);
      expect(f.loadMode).toBe("auto");
      expect(f.truncated).toBe(false);
      expect(String(f.diff)).toContain("@@");
    }

    const scope = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--scope",
      "uncommitted",
      "--json",
    ]);
    expect(
      (scope.files as Array<Record<string, unknown>>).map((f) => f.path),
    ).toEqual(["a.txt", "new.txt"]);

    const shown = await json([
      "git",
      "show",
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "a.txt",
      "--json",
    ]);
    expect(shown).toMatchObject({
      path: "a.txt",
      binary: false,
      truncated: false,
    });
    // `show` reads the ref (default HEAD), so the committed content is shown, not the working copy.
    expect(shown.content).toBe("a\n");

    const commit = await json([
      "git",
      "log",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    const commits = commit.commits as Array<Record<string, unknown>>;
    expect(commits.length).toBe(1);
    expect(commits[0]).toMatchObject({ subject: "add b", author: "t" });
    const filtered = await json([
      "git",
      "log",
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "a.txt",
      "--json",
    ]);
    expect((filtered.commits as unknown[]).length).toBe(0);

    const showCommit = await json([
      "git",
      "show",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    expect(showCommit).toMatchObject({ subject: "add b" });
    expect(
      (showCommit.files as Array<Record<string, unknown>>).map((f) => f.path),
    ).toEqual(["b.txt"]);

    expect(snapshot(repo, berth)).toBe(before);
  });

  test("a 30,000-line file is too_large and the rest of the diff still comes back", async () => {
    const repo = sampleRepo();
    const task = nextTask();
    spawnSync(
      process.execPath,
      ["src/cli.ts", "berth", "get", task, "--repo", repo],
      {
        cwd: join(import.meta.dir, ".."),
      },
    );
    const berth = berthPath(repo, task);
    writeFileSync(join(berth, "small.txt"), "small\n");
    writeFileSync(join(berth, "huge.txt"), "line\n".repeat(30_000));
    writeFileSync(join(berth, "bin.dat"), Buffer.from([1, 0, 2, 3]));

    const diff = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    const files = diff.files as Array<Record<string, unknown>>;
    const byPath = new Map(files.map((f) => [f.path, f]));
    expect(byPath.get("huge.txt")).toMatchObject({
      loadMode: "too_large",
      truncated: true,
      diff: "",
      additions: 30_000,
    });
    expect(byPath.get("bin.dat")).toMatchObject({
      loadMode: "binary",
      diff: "",
    });
    expect(byPath.get("small.txt")).toMatchObject({
      loadMode: "auto",
      truncated: false,
    });
    expect(String(byPath.get("small.txt")?.diff)).toContain("+small");

    // berth diff keeps the same tier and fields.
    const bd = await json(["berth", "diff", task, "--repo", repo, "--json"]);
    const bmap = new Map(
      (bd.files as Array<Record<string, unknown>>).map((f) => [f.path, f]),
    );
    expect(bmap.get("huge.txt")).toMatchObject({
      loadMode: "too_large",
      diff: "",
    });
    expect(bmap.get("small.txt")).toMatchObject({ loadMode: "auto" });
  });

  test("on_demand over 500 lines, and over 10 files none are inlined", async () => {
    const repo = sampleRepo();
    const task = nextTask();
    spawnSync(
      process.execPath,
      ["src/cli.ts", "berth", "get", task, "--repo", repo],
      {
        cwd: join(import.meta.dir, ".."),
      },
    );
    const berth = berthPath(repo, task);
    writeFileSync(join(berth, "medium.txt"), "m\n".repeat(600));
    const medium = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    const m = (medium.files as Array<Record<string, unknown>>)[0] as Record<
      string,
      unknown
    >;
    expect(m).toMatchObject({
      loadMode: "on_demand",
      truncated: true,
      diff: "",
    });
    // An explicit --file request returns the whole patch however large.
    const asked = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "medium.txt",
      "--json",
    ]);
    const one = (asked.files as Array<Record<string, unknown>>)[0] as Record<
      string,
      unknown
    >;
    expect(one.loadMode).toBe("on_demand");
    expect(String(one.diff)).toContain("+m");
    rmSync(join(berth, "medium.txt"));

    // 12 small files: auto modes, but no patches inline.
    for (let i = 0; i < 12; i++)
      writeFileSync(
        join(berth, `f${String(i).padStart(2, "0")}.txt`),
        `x${i}\n`,
      );
    const many = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--json",
    ]);
    const mf = many.files as Array<Record<string, unknown>>;
    expect(mf.length).toBe(12);
    for (const f of mf) {
      expect(f.loadMode).toBe("auto");
      expect(f.diff).toBe("");
      expect(f.truncated).toBe(true);
    }
    const oneOfMany = await json([
      "git",
      "diff",
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "f05.txt",
      "--json",
    ]);
    expect(
      String((oneOfMany.files as Array<Record<string, unknown>>)[0]?.diff),
    ).toContain("+x5");
  });
});

describe("fleetctl fs JSON commands", () => {
  test("tree, read and stat read a berth folder, stay inside it, and change nothing", async () => {
    const repo = sampleRepo();
    const task = nextTask();
    spawnSync(
      process.execPath,
      ["src/cli.ts", "berth", "get", task, "--repo", repo],
      {
        cwd: join(import.meta.dir, ".."),
      },
    );
    const berth = berthPath(repo, task);
    mkdirSync(join(berth, "sub"));
    writeFileSync(join(berth, "sub", "x.txt"), "hello\n");
    writeFileSync(join(berth, "bin.dat"), Buffer.from([1, 0, 2]));
    const before = snapshot(repo, berth);

    const tree = await json(["fs", "tree", "--task", task, "--json"]);
    expect(tree).toMatchObject({
      task,
      root: berth,
      path: "",
      truncated: false,
    });
    const entries = tree.entries as Array<Record<string, unknown>>;
    expect(entries.map((e) => [e.path, e.type])).toEqual([
      ["a.txt", "file"],
      ["bin.dat", "file"],
      ["sub", "dir"],
      ["sub/x.txt", "file"],
    ]);
    expect(entries.find((e) => e.path === "sub/x.txt")?.size).toBe(6);

    const sub = await json([
      "fs",
      "tree",
      "--task",
      task,
      "--path",
      "sub",
      "--json",
    ]);
    expect(
      (sub.entries as Array<Record<string, unknown>>).map((e) => e.path),
    ).toEqual(["sub/x.txt"]);

    const read = await json([
      "fs",
      "read",
      "--task",
      task,
      "--path",
      "sub/x.txt",
      "--json",
    ]);
    expect(read).toMatchObject({
      path: "sub/x.txt",
      size: 6,
      binary: false,
      truncated: false,
      content: "hello\n",
    });

    const bin = await json([
      "fs",
      "read",
      "--task",
      task,
      "--path",
      "bin.dat",
      "--json",
    ]);
    expect(bin).toMatchObject({ binary: true, content: "" });

    const st = await json([
      "fs",
      "stat",
      "--task",
      task,
      "--path",
      "sub/x.txt",
      "--json",
    ]);
    expect(st).toMatchObject({ path: "sub/x.txt", type: "file", size: 6 });
    expect(typeof st.mtime).toBe("string");
    expect(typeof st.mode).toBe("number");

    const escaped = await run([
      "fs",
      "read",
      "--task",
      task,
      "--path",
      "../outside",
      "--json",
    ]);
    expect(escaped.code).toBe(1);
    expect(escaped.err).toContain("outside the berth");
    const missing = await run([
      "fs",
      "read",
      "--task",
      task,
      "--path",
      "nope",
      "--json",
    ]);
    expect(missing.code).toBe(1);

    expect(snapshot(repo, berth)).toBe(before);
    expect(existsSync(join(berth, "sub", "x.txt"))).toBe(true);
  });
});
