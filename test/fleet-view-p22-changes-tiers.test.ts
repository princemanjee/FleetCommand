// Plan task P22.SS1.SH1.T2: the Changes tab loads auto files at once, on-demand files on a click, names
// too-large and binary files, and adds a file tree and file view of the berth. The same in PowerShell and zsh.
import { beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FS_TREE_LIMIT, fsTree } from "../src/fs-json.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Changes tab: tiered loading, file tree and file view (P22.SS1.SH1.T2)", () => {
  let lib: Mod;
  let review: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    lib = await load("lib.js");
    review = await load("review.js");
  });

  const sd = { name: "app", path: joinPath(p, "work", "app"), fleet: "local" };

  it("the owner's edit (P22.SS1.SH1.T3): fs write and git commit name the Task, the repo and --owner", () => {
    const w = lib.toFleetctlCalls(
      ["fs", "write"],
      { p: "local:app", as: "ty", tid: "P1.T2", path: "a.txt", owner: true },
      () => sd,
    );
    expect(lib.buildEngineArgs(w[0].positional, w[0].options)).toEqual([
      "fs",
      "write",
      "--path",
      "a.txt",
      "--owner",
      "--repo",
      sd.path,
      "--task",
      "P1.T2",
      "--json",
    ]);
    const c = lib.toFleetctlCalls(
      ["git", "commit"],
      {
        p: "local:app",
        as: "ty",
        tid: "P1.T2",
        file: "a.txt",
        message: "Fix a",
        owner: true,
      },
      () => sd,
    );
    expect(lib.buildEngineArgs(c[0].positional, c[0].options)).toEqual([
      "git",
      "commit",
      "--file",
      "a.txt",
      "--message",
      "Fix a",
      "--owner",
      "--repo",
      sd.path,
      "--task",
      "P1.T2",
      "--json",
    ]);
    expect(lib.isReadCall(["fs", "write"])).toBe(false);
    expect(lib.isReadCall(["git", "commit"])).toBe(false);
    expect(typeof review.trEdit).toBe("function");
    expect(typeof review.trCommit).toBe("function");
  });

  it("git diff for one file goes to `fleetctl git diff --task --file --json` with the spacedock's repo", () => {
    const calls = lib.toFleetctlCalls(
      ["git", "diff"],
      { p: "local:app", as: "ty", tid: "P1.T2", file: "src/a.ts" },
      () => sd,
    );
    expect(calls).toEqual([
      {
        positional: ["git", "diff"],
        options: { file: "src/a.ts", repo: sd.path, task: "P1.T2", json: true },
      },
    ]);
  });

  it("fs tree and fs read name the Task and the path the same way", () => {
    const tree = lib.toFleetctlCalls(
      ["fs", "tree"],
      { p: "local:app", as: "ty", tid: "7" },
      () => sd,
    );
    expect(tree[0].positional).toEqual(["fs", "tree"]);
    expect(tree[0].options).toEqual({ repo: sd.path, task: "7", json: true });
    const read = lib.toFleetctlCalls(
      ["fs", "read"],
      { p: "local:app", as: "ty", tid: "7", path: "README.md" },
      () => sd,
    );
    expect(read[0].options).toEqual({
      path: "README.md",
      repo: sd.path,
      task: "7",
      json: true,
    });
  });

  it("the engine has git and fs reads, and they are cached reads", () => {
    expect(lib.engineHas("git", "diff")).toBe(true);
    expect(lib.engineHas("fs", "tree")).toBe(true);
    expect(lib.isReadCall(["git", "diff"])).toBe(true);
    expect(lib.isReadCall(["fs", "read"])).toBe(true);
  });

  it("only an auto file with no patch yet is read at once; large, too-large and binary files are not", () => {
    const s = { xd: {} as Record<string, unknown> };
    const f = (loadMode: string, extra = {}) => ({
      path: `${loadMode}.txt`,
      status: "modified",
      diff: "",
      loadMode,
      ...extra,
    });
    expect(review.needsPatch(s, f("auto"))).toBe(true);
    expect(review.needsPatch(s, f("auto", { diff: "@@ -1 +1 @@" }))).toBe(
      false,
    );
    expect(review.needsPatch(s, f("auto", { status: "untracked" }))).toBe(
      false,
    );
    expect(review.needsPatch(s, f("on_demand"))).toBe(false);
    expect(review.needsPatch(s, f("too_large"))).toBe(false);
    expect(review.needsPatch(s, f("binary"))).toBe(false);
    s.xd["auto.txt"] = { done: true, diff: "" };
    expect(review.needsPatch(s, f("auto"))).toBe(false);
  });

  it("a huge folder does not push the later top-level folders out of the listing", () => {
    const root = mkdtempSync(join(tmpdir(), "fc-p22-tree-"));
    try {
      mkdirSync(join(root, "a"));
      for (let i = 0; i < FS_TREE_LIMIT + 50; i++)
        writeFileSync(join(root, "a", `f${i}.txt`), "");
      mkdirSync(join(root, "z"));
      writeFileSync(join(root, "z", "file.txt"), "x");
      const tree = fsTree("t", root, "");
      expect(tree.truncated).toBe(true);
      expect(tree.entries.length).toBeLessThanOrEqual(FS_TREE_LIMIT);
      const paths = tree.entries.map((e) => e.path);
      // the later folder is named, so the screen can offer it; opening it reads that folder alone
      expect(paths).toContain("z");
      expect(fsTree("t", root, "z").entries.map((e) => e.path)).toEqual([
        "z/file.txt",
      ]);
      // folder-by-folder order, as before: a folder is followed by what it holds
      expect(paths.indexOf("a")).toBeLessThan(paths.indexOf("a/f0.txt"));
      expect(paths.indexOf("a/f0.txt")).toBeLessThan(paths.indexOf("z"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the tree shows folders first, and a folder's children only while it is open", () => {
    const entries = [
      { path: "README.md", name: "README.md", type: "file" },
      { path: "src", name: "src", type: "dir" },
      { path: "src/b.ts", name: "b.ts", type: "file" },
      { path: "src/a", name: "a", type: "dir" },
      { path: "src/a/deep.ts", name: "deep.ts", type: "file" },
      { path: "src-extra", name: "src-extra", type: "dir" },
    ];
    const sorted = review.sortEntries(entries);
    const names = (open: string[]) =>
      review
        .treeRows(sorted, new Set(open))
        .map((r: { e: { path: string }; depth: number }) => r.e.path);
    expect(names([""])).toEqual(["src", "src-extra", "README.md"]);
    expect(names(["", "src"])).toEqual([
      "src",
      "src/a",
      "src/b.ts",
      "src-extra",
      "README.md",
    ]);
    expect(names(["", "src", "src/a"])).toContain("src/a/deep.ts");
    const deep = review
      .treeRows(sorted, new Set(["", "src", "src/a"]))
      .find((r: { e: { path: string } }) => r.e.path === "src/a/deep.ts");
    expect(deep.depth).toBe(2);
  });
});
