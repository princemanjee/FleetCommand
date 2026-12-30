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
import { processTreeEnd, type TreeSystem } from "../src/proc.ts";
import {
  descendantsOf,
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

// Windows keeps the number of a parent that has ended and gives that number out again (task P30.SS1.SH1.T129).
describe("a parent's number given out again", () => {
  // Made-up numbers, far above any the system gives a process, so nothing here can reach a real one.
  const ROOT = 4_000_000_001;
  const CHILD = ROOT + 1;
  const GRANDCHILD = ROOT + 2;
  const LATE = ROOT + 6;
  // A program older than the root that still names the root's number as its parent, and its child.
  const OLDER = ROOT + 100;
  const OLDERS_CHILD = ROOT + 101;
  const table = () =>
    new Map([
      [ROOT, 1],
      [CHILD, ROOT],
      [GRANDCHILD, CHILD],
      [OLDER, ROOT],
      [OLDERS_CHILD, OLDER],
    ]);
  const starts = new Map([
    [ROOT, 50n],
    [CHILD, 60n],
    [GRANDCHILD, 60n],
    [OLDER, 10n],
    [OLDERS_CHILD, 70n],
  ]);
  const startedOf = (pid: number) => starts.get(pid);
  const tree = [ROOT, CHILD, GRANDCHILD];

  test("a program older than the parent it names is not its child", () => {
    expect(isDescendant(table(), OLDER, ROOT, startedOf)).toBe(false);
    expect(isDescendant(table(), OLDERS_CHILD, ROOT, startedOf)).toBe(false);
    expect(isDescendant(table(), OLDERS_CHILD, OLDER, startedOf)).toBe(true);
    expect(descendantsOf(table(), ROOT, startedOf)).toEqual(tree);
  });

  /** A made-up machine: `end` takes a process off it, only while it is the one that started at `started`. */
  const machine = () => {
    const parents = table();
    const now = new Map(starts);
    const ended: number[] = [];
    const system: TreeSystem = {
      parents: () => new Map(parents),
      startedOf: (pid) => now.get(pid),
      end: (pid, started) => {
        if (now.get(pid) !== started) return;
        ended.push(pid);
        parents.delete(pid);
        now.delete(pid);
      },
    };
    return { parents, now, ended, system };
  };

  test("ending the tree leaves the older program and what it started", () => {
    const m = machine();
    processTreeEnd(ROOT, { system: m.system });
    expect(m.ended).toEqual(tree);
  });

  test("a number of the tree given out again mid-way is left alone, with what its new holder starts", () => {
    const m = machine();
    const end = m.system.end;
    m.system.end = (pid, started) => {
      end(pid, started);
      if (pid !== GRANDCHILD) return;
      // CHILD has ended and another program has its number, with a child of its own.
      m.parents.set(CHILD, 1).set(LATE, CHILD);
      m.now.set(CHILD, 80n).set(LATE, 90n);
    };
    processTreeEnd(ROOT, { system: m.system });
    expect(m.ended).toEqual(tree);
  });

  // Task P30.SS2.SH5.T18: a short program of the tree got the number an older program names as its
  // parent, and ended before its start was read.
  const SHORT = ROOT + 200;

  test("a program is held against the nearest ancestor whose start is known", () => {
    const t = table().set(SHORT, ROOT).set(OLDER, SHORT).set(LATE, SHORT);
    const read = (pid: number) => (pid === LATE ? 90n : starts.get(pid));
    expect(isDescendant(t, OLDER, ROOT, read)).toBe(false);
    expect(isDescendant(t, OLDERS_CHILD, ROOT, read)).toBe(false);
    // Started after the root, so it still counts.
    expect(isDescendant(t, LATE, ROOT, read)).toBe(true);
    expect(descendantsOf(t, ROOT, read)).toEqual([...tree, SHORT, LATE]);
  });

  test("ending a tree follows no number whose start could not be read", () => {
    const m = machine();
    // LATE is newer than the root: only the number that could not be read stands between them.
    m.parents.set(SHORT, ROOT).set(OLDER, SHORT).set(LATE, SHORT);
    m.now.set(LATE, 90n);
    processTreeEnd(ROOT, { system: m.system });
    expect(m.ended).toEqual(tree);
  });

  test("a root that has ended is followed only from the start its caller recorded", () => {
    const gone = () => {
      const m = machine();
      m.parents.delete(ROOT);
      m.now.delete(ROOT);
      return m;
    };
    const unknown = gone();
    processTreeEnd(ROOT, { system: unknown.system });
    expect(unknown.ended).toEqual([]);
    const recorded = gone();
    processTreeEnd(ROOT, { system: recorded.system, started: 50n });
    expect(recorded.ended).toEqual([CHILD, GRANDCHILD]);
  });

  test("a root whose number another program has by now is left alone, with what that one started", () => {
    const m = machine();
    m.now.set(ROOT, 55n);
    processTreeEnd(ROOT, { system: m.system, started: 50n });
    expect(m.ended).toEqual([]);
  });

  test("where no start can be told (macOS, Linux) the parent numbers are followed", () => {
    const m = machine();
    const ended: number[] = [];
    processTreeEnd(ROOT, {
      system: {
        parents: m.system.parents,
        startedOf: () => undefined,
        startsTold: false,
        end: (pid) => {
          ended.push(pid);
          m.parents.delete(pid);
        },
      },
    });
    expect(ended).toEqual([...tree, OLDER, OLDERS_CHILD]);
  });

  test("each program is told to the caller before it is ended", () => {
    const m = machine();
    const said: unknown[] = [];
    processTreeEnd(ROOT, {
      system: {
        ...m.system,
        parents: (names) => {
          names?.set(ROOT, "bun.exe").set(CHILD, "git.exe");
          return m.system.parents();
        },
      },
      ending: (pid, started, name) =>
        said.push([pid, started, name, m.ended.includes(pid)]),
    });
    expect(said).toEqual([
      [ROOT, 50n, "bun.exe", false],
      [CHILD, 60n, "git.exe", false],
      [GRANDCHILD, 60n, undefined, false],
    ]);
  });
});
