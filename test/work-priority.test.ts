// Task P30.SS1.SH1.T71 (the supervisor's order of 25 Dec): the fleet's work runs below normal
// priority, behind the owner's own programs. Every process here is the test's own.
// The same command on macOS and Windows: bun test test/work-priority.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { getPriority, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { launchAgent } from "../src/adapters.ts";
import { realRun } from "../src/land.ts";
import { runRepoCheck } from "../src/merge-guard.ts";
import { processTreeEnd } from "../src/proc.ts";
import {
  lowerPriority,
  lowerTreePriority,
  WORK_PRIORITY,
  WORK_PRIORITY_ENV,
  workPriorityOff,
} from "../src/work-priority.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-priority-")));
const started: ChildProcess[] = [];
afterAll(() => {
  for (const c of started) if (c.pid !== undefined) processTreeEnd(c.pid);
  rmSync(base, { recursive: true, force: true });
});

/** The setting on, whatever the test run's own environment says (test/preload.ts turns it off). */
const on = { env: {} };
const NORMAL = 0;

/**
 * A program that starts a child at once, says both process numbers, and starts one more child
 * for each line it is sent, saying that one's number too.
 */
const PARENT = `
const { spawn } = require("node:child_process");
const child = () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
console.log(JSON.stringify({ self: process.pid, first: child().pid }));
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => console.log(JSON.stringify({ later: child().pid })));
setTimeout(() => {}, 60000);
`;

function parent(): {
  child: ChildProcess;
  next: () => Promise<Record<string, number>>;
} {
  const file = join(base, `parent${started.length}.cjs`);
  writeFileSync(file, PARENT);
  const child = spawn(process.execPath, [file], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, [WORK_PRIORITY_ENV]: "" },
  });
  started.push(child);
  let text = "";
  const waiting: ((v: Record<string, number>) => void)[] = [];
  const lines: Record<string, number>[] = [];
  child.stdout?.on("data", (d) => {
    text += String(d);
    for (;;) {
      const at = text.indexOf("\n");
      if (at < 0) break;
      const v = JSON.parse(text.slice(0, at)) as Record<string, number>;
      text = text.slice(at + 1);
      const w = waiting.shift();
      if (w) w(v);
      else lines.push(v);
    }
  });
  return {
    child,
    next: () =>
      new Promise((r) => {
        const v = lines.shift();
        if (v) r(v);
        else waiting.push(r);
      }),
  };
}

/**
 * Whether this machine lets the test see a process at normal priority first. The PC's agents
 * already run below normal (set by hand on 25 Dec), and what they start inherits it. Windows lets
 * a process be put back to normal; the Mac and Linux let nobody but root raise one, so there a
 * test started from a lowered agent can only see that the tree ends below normal.
 */
function backToNormal(pids: number[]): boolean {
  try {
    for (const pid of pids) setPriority(pid, NORMAL);
    return pids.every((pid) => getPriority(pid) === NORMAL);
  } catch {
    return false;
  }
}

/**
 * Run `fn` with this test's own process at normal priority where the system allows it (Windows),
 * so what it starts begins at normal and only the code under test can have lowered it; the
 * priority it had is put back after. Says whether it ran at normal.
 */
async function fromNormal(fn: () => Promise<void>): Promise<boolean> {
  const was = getPriority();
  const normal = was === NORMAL || backToNormal([process.pid]);
  try {
    await fn();
  } finally {
    if (getPriority() !== was) setPriority(process.pid, was);
  }
  return normal;
}

describe("below normal priority", () => {
  test("the number is 10: BELOW_NORMAL_PRIORITY_CLASS on Windows, nice 10 elsewhere", () => {
    expect(WORK_PRIORITY).toBe(10);
  });

  test("a process is lowered, never raised, and one that cannot be reached is passed by", () => {
    const at = new Map<number, number>([
      [1, 0],
      [2, 10],
      [3, 19],
      [4, -5],
    ]);
    const set: [number, number][] = [];
    const deps = {
      env: {},
      get: (pid: number) => {
        const v = at.get(pid);
        if (v === undefined) throw new Error("no such process");
        return v;
      },
      set: (pid: number, p: number) => {
        set.push([pid, p]);
        at.set(pid, p);
      },
    };
    expect(lowerPriority(1, deps)).toBe(true);
    expect(lowerPriority(2, deps)).toBe(true);
    expect(lowerPriority(3, deps)).toBe(true);
    expect(lowerPriority(4, deps)).toBe(true);
    // Only the two that ran higher were touched; the one at 19 stays at 19.
    expect(set).toEqual([
      [1, 10],
      [4, 10],
    ]);
    expect(at.get(3)).toBe(19);
    expect(lowerPriority(99, deps)).toBe(false);
    for (const bad of [undefined, null, 0, -1, 1.5])
      expect(lowerPriority(bad, deps)).toBe(false);
    // A process of another account: refused by the system, and no error from here.
    expect(
      lowerPriority(1, {
        env: {},
        get: () => 0,
        set: () => {
          throw new Error("EACCES");
        },
      }),
    ).toBe(false);
  });

  test("a started program is lowered with everything it has started; an unrelated process is left", () => {
    const parents = new Map([
      [10, 1],
      [11, 10],
      [12, 11],
      [20, 1],
    ]);
    const set: number[] = [];
    const done = lowerTreePriority(10, {
      env: {},
      get: () => 0,
      set: (pid) => {
        set.push(pid);
      },
      parents: () => parents,
    });
    // The root first, so what it starts meanwhile is already low.
    expect(set[0]).toBe(10);
    expect([...set].sort()).toEqual([10, 11, 12]);
    expect([...done].sort()).toEqual([10, 11, 12]);
    // Where the process list cannot be read, the root alone.
    expect(
      lowerTreePriority(10, {
        env: {},
        get: () => 0,
        set: () => {},
        parents: () => undefined,
      }),
    ).toEqual([10]);
  });

  test("FLEET_WORK_PRIORITY=normal leaves everything as it is started", () => {
    expect(workPriorityOff({})).toBe(false);
    expect(workPriorityOff({ [WORK_PRIORITY_ENV]: "normal" })).toBe(true);
    expect(workPriorityOff({ [WORK_PRIORITY_ENV]: " Normal " })).toBe(true);
    const set: number[] = [];
    const deps = {
      env: { [WORK_PRIORITY_ENV]: "normal" },
      get: () => 0,
      set: (pid: number) => {
        set.push(pid);
      },
      parents: () => new Map([[11, 10]]),
    };
    expect(lowerPriority(10, deps)).toBe(false);
    expect(lowerTreePriority(10, deps)).toEqual([]);
    expect(set).toEqual([]);
  });
});

describe("on this machine, with real processes", () => {
  test("a running program and the child it already has go below normal, and a child it starts afterwards inherits it", async () => {
    const p = parent();
    const { self, first } = await p.next();
    expect(self).toBe(p.child.pid as number);
    const sawNormal = backToNormal([self as number, first as number]);
    if (sawNormal) {
      expect(getPriority(self as number)).toBe(NORMAL);
      expect(getPriority(first as number)).toBe(NORMAL);
    }
    const done = lowerTreePriority(self, on);
    expect([...done].sort()).toEqual([self, first].sort() as number[]);
    expect(getPriority(self as number)).toBe(WORK_PRIORITY);
    expect(getPriority(first as number)).toBe(WORK_PRIORITY);
    // Started after the lowering: nobody sets it, it inherits.
    p.child.stdin?.write("one more\n");
    const { later } = await p.next();
    expect(getPriority(later as number)).toBe(WORK_PRIORITY);
    // This test's own process was not touched.
    expect(done).not.toContain(process.pid);
    if (!sawNormal)
      console.log(
        "note: this test run is itself below normal and the system lets nobody raise a process, so the tree was already low before it was lowered",
      );
  }, 30_000);

  test("a landing check's step runs below normal, and so does what the step starts", async () => {
    const dir = join(base, "repo");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], { cwd: dir });
      if (r.exitCode !== 0) throw new Error(String(r.stderr));
    };
    Bun.spawnSync(["git", "init", "-q", "-b", "main", dir]);
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    const seen = join(base, "step.json");
    writeFileSync(
      join(dir, "says.ts"),
      `const os = require("node:os");
const inner = Bun.spawnSync([process.execPath, "-e", "console.log(require('node:os').getPriority())"]);
require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ step: os.getPriority(), started: Number(String(inner.stdout).trim()) }));
`,
    );
    writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const head = String(
      Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout,
    ).trim();
    const before = { ...process.env };
    process.env[WORK_PRIORITY_ENV] = "";
    process.env.FLEET_TEST_LOCK = "off";
    try {
      await fromNormal(async () => {
        const r = await runRepoCheck(dir, head, "t1", "bun says.ts");
        expect(r).toMatchObject({ ran: true, ok: true });
      });
    } finally {
      for (const k of [WORK_PRIORITY_ENV, "FLEET_TEST_LOCK"])
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
    }
    const got = JSON.parse(await Bun.file(seen).text()) as {
      step: number;
      started: number;
    };
    expect(got).toEqual({ step: WORK_PRIORITY, started: WORK_PRIORITY });
  }, 60_000);

  test("a landing's own step (a build, a step after landing) runs below normal", async () => {
    const before = process.env[WORK_PRIORITY_ENV];
    process.env[WORK_PRIORITY_ENV] = "";
    try {
      await fromNormal(async () => {
        const r = await realRun(
          process.execPath,
          [
            "-e",
            "setTimeout(() => console.log('priority ' + require('node:os').getPriority()), 300)",
          ],
          { cwd: base },
        );
        expect(r.code).toBe(0);
        expect(r.output).toContain(`priority ${WORK_PRIORITY}`);
      });
    } finally {
      if (before === undefined) delete process.env[WORK_PRIORITY_ENV];
      else process.env[WORK_PRIORITY_ENV] = before;
    }
  }, 30_000);
});

describe("where fleetctl starts an agent", () => {
  const cls = {
    name: "stand-in",
    program: "stand-in",
    args: [],
  } as unknown as Parameters<typeof launchAgent>[1];

  /** A terminal core that starts nothing: the program is "running" as process 4242, idle at once. */
  function core(pid: number | null) {
    return {
      call: async (method: string) => {
        if (method === "terminal.run" || method === "agent.run")
          return { address: "t1", terminal: { address: "t1", pid } };
        if (method === "terminal.get")
          return {
            address: "t1",
            pid,
            state: "running",
            status: { state: "idle" },
            labels: {},
          };
        return {};
      },
    } as unknown as Parameters<typeof launchAgent>[0];
  }

  test("an agent's program is put below normal, with what it has started", async () => {
    const lowered: number[] = [];
    await launchAgent(
      core(4242),
      cls,
      { labels: { "fleet.role": "commander" } },
      {
        which: () => "/bin/stand-in",
        lowerPriority: (pid) => {
          lowered.push(pid);
        },
      },
    );
    // When it was first seen, and once more when it was ready.
    expect(lowered).toEqual([4242, 4242]);
  });

  test("the First Mate stays normal", async () => {
    const lowered: number[] = [];
    await launchAgent(
      core(4242),
      cls,
      { labels: { "fleet.role": "first-mate" } },
      {
        which: () => "/bin/stand-in",
        lowerPriority: (pid) => {
          lowered.push(pid);
        },
      },
    );
    expect(lowered).toEqual([]);
  });

  test("a terminal with no process number yet is no error", async () => {
    const lowered: number[] = [];
    await launchAgent(
      core(null),
      cls,
      {},
      {
        which: () => "/bin/stand-in",
        lowerPriority: (pid) => {
          lowered.push(pid);
        },
      },
    );
    expect(lowered).toEqual([]);
  });
});
