// The process-tree helpers (src/process-tree.ts) the phase 3 gate's PowerShell watch and the
// test preload's leftover-process check share: the parent of every process, and whether a
// process descends from a root. The same command in PowerShell and zsh:
// bun test test/process-tree.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDescendant, sampleParents } from "../src/process-tree.ts";

describe("process tree", () => {
  test("a process descends from the root only through its parents", () => {
    const parents = new Map([
      [10, 1],
      [20, 10],
      [30, 20],
      [40, 1],
      [50, 50],
    ]);
    expect(isDescendant(parents, 30, 10)).toBe(true);
    expect(isDescendant(parents, 10, 10)).toBe(true);
    expect(isDescendant(parents, 40, 10)).toBe(false);
    expect(isDescendant(parents, 50, 10)).toBe(false);
    expect(isDescendant(parents, 99, 10)).toBe(false);
  });

  test("the parent table of this machine knows this process and its parent", () => {
    const parents = sampleParents();
    if (parents === undefined) return; // a system that cannot tell
    expect(parents.get(process.pid)).toBe(process.ppid);
    expect(isDescendant(parents, process.pid, process.pid)).toBe(true);
  });

  test("the test preload imports no dev gate", () => {
    const text = readFileSync(join(import.meta.dir, "preload.ts"), "utf8");
    expect(text).not.toMatch(/from\s+["'][^"']*dev-gate[^"']*["']/);
  });
});
