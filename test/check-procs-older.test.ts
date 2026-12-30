// Task P30.SS2.SH5.T18: the merge check's watch (src/check-procs.ts) never lists or ends a program
// older than the check, and keeps a log of what it lists and ends. Every process here is made up,
// with a number far above any a system gives, so nothing real can be reached or ended.
// The same command in PowerShell and zsh: bun test test/check-procs-older.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckSystem,
  cancelChecks,
  endDeadChecks,
  watchCheck,
} from "../src/check-procs.ts";

const base = mkdtempSync(join(tmpdir(), "fc-older-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const STEP = 4_000_000_001;
const TOOL = STEP + 1; // a real child of the step
const SHORT = STEP + 2; // a short program of the step
const WINDOW = STEP + 3; // a window older than the check, whose parent number SHORT got
const CORE = STEP + 4; // started by the window
const LATE = STEP + 5;

interface Program {
  parent: number;
  started: string;
  name: string;
  /** In the process list, but ended before its start could be read. */
  unread?: boolean;
}

/** A made-up Windows machine. */
function machine() {
  const programs = new Map<number, Program>([
    [STEP, { parent: 1, started: "500", name: "bun.exe" }],
    [TOOL, { parent: STEP, started: "510", name: "git.exe" }],
    [SHORT, { parent: STEP, started: "520", name: "where.exe" }],
    [WINDOW, { parent: SHORT, started: "100", name: "window.exe" }],
    [CORE, { parent: WINDOW, started: "110", name: "core.exe" }],
  ]);
  const ended: number[] = [];
  const started = (pid: number) => {
    const p = programs.get(pid);
    return p === undefined || p.unread ? undefined : p.started;
  };
  const system: CheckSystem = {
    parents: (names) => {
      for (const [pid, p] of programs) names?.set(pid, p.name);
      return new Map([...programs].map(([pid, p]) => [pid, p.parent]));
    },
    started,
    name: (pid) => programs.get(pid)?.name,
    end: (pid, at) => {
      if (at === undefined || started(pid) !== String(at)) return;
      ended.push(pid);
      programs.delete(pid);
    },
  };
  const change = (pid: number, to: Partial<Program>) =>
    Object.assign(programs.get(pid) as Program, to);
  return { programs, ended, system, change };
}

let n = 0;
/** A repository folder of its own, with the name of a check's folder in it. */
function place() {
  const root = join(base, `r${++n}`);
  const home = join(root, ".fleet", "merge-check");
  mkdirSync(home, { recursive: true });
  const dir = join(home, "t1+abc");
  const log = join(root, ".fleet", "merge-check-ended.log");
  return {
    root,
    dir,
    log,
    listed: () =>
      (
        JSON.parse(readFileSync(`${dir}.procs.json`, "utf8")) as {
          procs: { pid: number }[];
        }
      ).procs.map((p) => p.pid),
    /** The log's lines in fields, without the time each was written. */
    lines: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trimEnd()
            .split("\n")
            .map((l) => l.split("\t").slice(1))
        : [],
  };
}

describe("the merge check's watch and programs older than it (P30.SS2.SH5.T18)", () => {
  test("an older program under a number that could not be read is not listed or ended; real children are", () => {
    const m = machine();
    m.change(SHORT, { unread: true });
    const at = place();
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    watch.look();
    expect(at.listed()).toEqual([STEP, TOOL]);
    watch.endStrays();
    expect(m.ended).toEqual([STEP, TOOL]);
    watch.close();
    expect(m.ended).toEqual([STEP, TOOL]);
  });

  test("a listed program's recorded start counts, though it ends while the watch looks", () => {
    const m = machine();
    const at = place();
    let reads = 0;
    const watch = watchCheck(at.dir, "t1", {
      ...m.system,
      started: (pid) => {
        // SHORT is listed, is found running once more, and has ended at the next read.
        if (pid === SHORT && ++reads > 2) return undefined;
        return m.system.started(pid);
      },
    });
    watch.step(SHORT);
    watch.look();
    expect(at.listed()).toEqual([SHORT]);
    watch.close();
    expect(m.ended).toEqual([]);
  });

  test("a window opened during the check, under a number that could not be read, is not listed or ended", () => {
    const m = machine();
    m.change(SHORT, { unread: true });
    // Newer than the step, so only the number that could not be read tells it apart.
    m.change(WINDOW, { started: "600" });
    m.change(CORE, { started: "610" });
    // A real grandchild, under a number that can be read.
    m.programs.set(LATE, { parent: TOOL, started: "530", name: "late.exe" });
    const at = place();
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    watch.look();
    expect(at.listed()).toEqual([STEP, TOOL, LATE]);
    // The number can be read at the next look: it is the step's own, and is listed then.
    m.change(SHORT, { unread: false });
    m.change(WINDOW, { parent: 1 });
    watch.look();
    expect(at.listed()).toEqual([STEP, TOOL, LATE, SHORT]);
    watch.close();
    expect(m.ended.sort()).toEqual([STEP, TOOL, SHORT, LATE]);
  });

  test("a step that has ended: what it started is ended, the older program is not", () => {
    const m = machine();
    const at = place();
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    m.programs.delete(STEP);
    m.change(WINDOW, { parent: STEP });
    watch.endStep(STEP);
    expect(m.ended).toEqual([TOOL, SHORT]);
    watch.close();
    expect(m.ended).toEqual([TOOL, SHORT]);
  });

  test("every program listed or ended is in a log that stays after the check", () => {
    const m = machine();
    const at = place();
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    watch.look();
    // Started after the last look, so only the ending finds it.
    m.programs.set(LATE, { parent: TOOL, started: "530", name: "late.exe" });
    watch.endStrays();
    watch.close();
    expect(existsSync(`${at.dir}.procs.json`)).toBe(false);
    const under = `under ${STEP} bun.exe`;
    expect(at.lines()).toEqual([
      ["t1", "listed", `${STEP}`, "bun.exe", "500", "a step of the check"],
      ["t1", "listed", `${TOOL}`, "git.exe", "510", under],
      ["t1", "listed", `${SHORT}`, "where.exe", "520", under],
      ["t1", "ending", `${STEP}`, "bun.exe", "500", "a step ended; listed"],
      ["t1", "ending", `${TOOL}`, "git.exe", "510", `a step ended; ${under}`],
      [
        "t1",
        "ending",
        `${SHORT}`,
        "where.exe",
        "520",
        `a step ended; ${under}`,
      ],
      ["t1", "ending", `${LATE}`, "late.exe", "530", `a step ended; ${under}`],
    ]);
  });

  test("a stopped check's leftovers and a cancel are in the log too", () => {
    const m = machine();
    const at = place();
    const write = () =>
      writeFileSync(
        `${at.dir}.procs.json`,
        JSON.stringify({
          task: "t1",
          runner: { pid: LATE, started: "400" },
          procs: [{ pid: TOOL, started: "510" }],
        }),
      );
    write();
    endDeadChecks(at.root, "t1", m.system);
    expect(m.ended).toEqual([TOOL]);
    m.programs.set(LATE, { parent: 1, started: "400", name: "bun.exe" });
    m.programs.set(TOOL, { parent: 1, started: "510", name: "git.exe" });
    write();
    expect(cancelChecks(at.root, "t1", m.system)).toBe(true);
    expect(m.ended).toEqual([TOOL, TOOL]);
    expect(at.lines().map((l) => l.at(-1))).toEqual([
      "left by a check that was stopped; listed",
      "the check was cancelled; listed",
    ]);
  });

  test("a Windows start time is written as a time as well", () => {
    const m = machine();
    const at = place();
    m.change(STEP, { started: "134115295200000000" });
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    watch.close();
    expect(at.lines()[0]?.[4]).toBe(
      "134115295200000000 (2025-12-30T00:52:00.000Z)",
    );
  });

  test("the log stays small: a full one is set aside, and one before it is kept", () => {
    const m = machine();
    const at = place();
    writeFileSync(at.log, "x".repeat(1024 * 1024));
    const watch = watchCheck(at.dir, "t1", m.system);
    watch.step(STEP);
    watch.close();
    expect(statSync(`${at.log}.old`).size).toBe(1024 * 1024);
    // One listed; it and its two children ended.
    expect(at.lines().length).toBe(4);
  });
});
