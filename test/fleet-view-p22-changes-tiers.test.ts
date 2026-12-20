// Plan task P22.SS1.SH1.T2: the Changes tab loads auto files at once, on-demand files on a click, names
// too-large and binary files, and adds a file tree and file view of the berth. The same in PowerShell and zsh.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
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

  it("the tree shows folders first, and a folder's children only while it is open", () => {
    const entries = [
      { path: "README.md", name: "README.md", type: "file" },
      { path: "src", name: "src", type: "dir" },
      { path: "src/b.ts", name: "b.ts", type: "file" },
      { path: "src/a", name: "a", type: "dir" },
      { path: "src/a/deep.ts", name: "deep.ts", type: "file" },
      { path: "src-extra", name: "src-extra", type: "dir" },
    ];
    const names = (open: string[]) =>
      review
        .treeRows(entries, new Set(open))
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
      .treeRows(entries, new Set(["", "src", "src/a"]))
      .find((r: { e: { path: string } }) => r.e.path === "src/a/deep.ts");
    expect(deep.depth).toBe(2);
  });
});
