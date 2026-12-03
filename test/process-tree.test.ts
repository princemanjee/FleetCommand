// The process-tree helpers (src/process-tree.ts) the phase 3 gate's PowerShell watch and the
// test preload's leftover-process check share: the parent of every process, and whether a
// process descends from a root. The same command in PowerShell and zsh:
// bun test test/process-tree.test.ts
import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isDescendant,
  sampleParents,
  sampleParentsProc,
} from "../src/process-tree.ts";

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

  test("Linux parents come from /proc, even when a command name holds spaces and parentheses", () => {
    const proc = mkdtempSync(join(tmpdir(), "fc-proc-"));
    try {
      const stat = (pid: number, line: string) => {
        mkdirSync(join(proc, String(pid)));
        writeFileSync(join(proc, String(pid), "stat"), line);
      };
      stat(1, "1 (init) S 0 1 1 0 -1");
      stat(42, "42 (a) b (c) S 1 42 42 0 -1");
      stat(77, "77 (bun) R 42 77 42 0 -1");
      mkdirSync(join(proc, "self"));
      mkdirSync(join(proc, "99")); // ended before its stat was read
      expect(sampleParentsProc(proc)).toEqual(
        new Map([
          [1, 0],
          [42, 1],
          [77, 42],
        ]),
      );
      expect(sampleParentsProc(join(proc, "missing"))).toBeUndefined();
    } finally {
      rmSync(proc, { recursive: true, force: true });
    }
  });

  test("the test preload imports no dev gate", () => {
    const text = readFileSync(join(import.meta.dir, "preload.ts"), "utf8");
    expect(text).not.toMatch(/from\s+["'][^"']*dev-gate[^"']*["']/);
  });
});
