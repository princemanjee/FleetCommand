// Task P30.SS2.SH5.T5 (ticket W5): closing an agent ends everything it started, and nothing else.
// The rules run against a made-up machine; one test runs a real tree of programs on this machine
// (the same on Windows, macOS and Linux) and ends it the way a closed agent's tree is ended.
// bun test test/agent-tree.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { closeAgent } from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { stopRefusal } from "../src/agent-guard.ts";
import {
  endTree,
  holdGuard,
  JOB_AFTER_MS,
  kinFamily,
  leftJobs,
  localTreeHost,
  parseNames,
  parseProcessList,
  REMOTE_ASK,
  REMOTE_FORCE,
  REMOTE_HOLD,
  REMOTE_RELEASE,
  REMOTE_WATCH,
  remoteTreeHost,
  type Seen,
  seeTree,
  spareOf,
  staleFamily,
  stopLine,
  stoppedClean,
  stopTerminal,
  type TreeHost,
} from "../src/agent-tree.ts";
import { processJobs, processStarted } from "../src/check-procs.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { processAlive, processEnd } from "../src/proc.ts";
import { endStuck, lookAtStuck, type StuckLook } from "../src/stuck.ts";
import { notedIn, noteProcess, stillRuns } from "./same-process.ts";

const modDir = join(import.meta.dir, "..", "mods", "fleet-view");

setDefaultTimeout(60_000);

interface Row {
  ppid: number;
  started: string;
  name?: string;
}

/**
 * A made-up machine: its processes, and what was asked and forced to end on it. `polite`: its
 * programs end when asked; otherwise only when forced. `deaf`: these end on neither.
 */
function machine(
  rows: Record<number, Row>,
  o: {
    stale?: boolean;
    polite?: boolean;
    deaf?: number[];
    log?: string[];
  } = {},
) {
  const table = new Map(Object.entries(rows).map(([k, v]) => [Number(k), v]));
  const asked: number[] = [];
  const forced: number[] = [];
  const host: TreeHost = {
    parentsGoStale: o.stale === true,
    parents: async () => new Map([...table].map(([pid, r]) => [pid, r.ppid])),
    started: async (pids) =>
      new Map(
        pids.flatMap((pid) => {
          const r = table.get(pid);
          return r === undefined ? [] : [[pid, r.started] as const];
        }),
      ),
    end: async (pids, force) => {
      o.log?.push(`${force ? "force" : "ask"} ${pids.join(",")}`);
      for (const pid of pids) {
        (force ? forced : asked).push(pid);
        if (o.deaf?.includes(pid)) continue;
        if (force || o.polite === true) table.delete(pid);
      }
    },
    names: async (pids) =>
      new Map(
        pids.flatMap((pid) => {
          const n = table.get(pid)?.name;
          return n === undefined ? [] : [[pid, n] as const];
        }),
      ),
  };
  return { host, table, asked, forced };
}

/** No waiting: what is asked and does not end at once is forced. */
const fast = { waitMs: 0, graceMs: 0 };

describe("the tree under a terminal's program", () => {
  test("is the program and all it started, and none of its neighbours", async () => {
    const m = machine({
      1: { ppid: 0, started: "a" },
      50: { ppid: 1, started: "a" }, // the core
      100: { ppid: 50, started: "b" }, // the agent
      101: { ppid: 100, started: "c" }, // its shell
      102: { ppid: 101, started: "d" }, // the test run
      200: { ppid: 50, started: "b" }, // another agent
      201: { ppid: 200, started: "c" }, // its test run
    });
    const seen = await seeTree(m.host, 100);
    expect(seen?.map((s) => s.pid).sort()).toEqual([100, 101, 102]);
  });

  test("is not looked for when there is no such process, or the number is no program's", async () => {
    const m = machine({ 1: { ppid: 0, started: "a" } });
    expect(await seeTree(m.host, 999)).toBeUndefined();
    expect(await seeTree(m.host, 1)).toBeUndefined();
    expect(await seeTree(m.host, 0)).toBeUndefined();
    expect(await seeTree(m.host, Number.NaN)).toBeUndefined();
  });
});

describe("ending what is left of a noted tree", () => {
  test("ends the ones still running, even when their parent is gone, and leaves the rest of the machine", async () => {
    const m = machine({
      1: { ppid: 0, started: "a" },
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
      102: { ppid: 101, started: "d" },
      200: { ppid: 1, started: "b" },
      201: { ppid: 200, started: "c" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    // The terminal is ended: its program and the shell go, the test run is handed to pid 1.
    m.table.delete(100);
    m.table.delete(101);
    m.table.set(102, { ppid: 1, started: "d" });
    const r = await endTree(m.host, seen, fast);
    expect(r).toEqual({ ended: [102], left: [], looked: true });
    expect([...m.table.keys()].sort((a, b) => a - b)).toEqual([1, 200, 201]);
  });

  test("leaves a number alone that the system has given to another program", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    m.table.delete(100);
    // 101 ended by itself, and an unrelated program now has its number, with children of its own.
    m.table.set(101, { ppid: 1, started: "later" });
    m.table.set(300, { ppid: 101, started: "later" });
    expect(await endTree(m.host, seen, fast)).toEqual({
      ended: [],
      left: [],
      looked: true,
    });
    expect([...m.asked, ...m.forced]).toEqual([]);
  });

  test("ends what a noted process started after the tree was noted", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    m.table.delete(100);
    m.table.set(150, { ppid: 101, started: "e" });
    m.table.set(151, { ppid: 150, started: "f" });
    const r = await endTree(m.host, seen, fast);
    expect(r.ended.sort()).toEqual([101, 150, 151]);
    expect(r.left).toEqual([]);
  });

  test("looks again, so a process that outlived the first ending, and what it started meanwhile, go too", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    const end = m.host.end;
    let first = true;
    m.host.end = async (pids, force) => {
      if (!force) return end(pids, force);
      // The first time 101 is not ended, and it starts one more.
      await end(first ? pids.filter((x) => x !== 101) : pids, force);
      if (first) m.table.set(160, { ppid: 101, started: "g" });
      first = false;
    };
    const r = await endTree(m.host, seen, fast);
    expect([...m.table.keys()]).toEqual([]);
    expect(r.ended.sort()).toEqual([100, 101, 160]);
  });

  test("never ends the program doing the closing or what it runs under", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" }, // the agent
      101: { ppid: 100, started: "c" }, // its shell
      102: { ppid: 101, started: "d" }, // fleetctl, closing its own agent
      103: { ppid: 101, started: "d" }, // a test run beside it
    });
    m.host.spare = () => new Set([102, 101, 100, 1]);
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, fast);
    expect(r.ended).toEqual([103]);
    // The spared ones run on and are not called left over: they are not this stop's to end.
    expect(r.left).toEqual([]);
    expect(m.forced).toEqual([103]);
  });

  test("the spared ones are this program and everything it runs under", () => {
    // src/agent-tree.ts `spareOf`: walks up by the parents given, and ends on a loop.
    const parents = new Map([
      [500, 400],
      [400, 300],
      [300, 1],
      [1, 1],
      [600, 400], // a brother: not spared
    ]);
    expect([...spareOf(parents, 500)].sort((a, b) => a - b)).toEqual([
      1, 300, 400, 500,
    ]);
    // A number with no parent listed is spared alone.
    expect([...spareOf(new Map(), 77)]).toEqual([77]);
    // On the real machine: this test run and the program that started it.
    const host = localTreeHost();
    const mine = host.spare?.(new Map([[process.pid, process.ppid]]));
    expect(mine?.has(process.pid)).toBe(true);
    expect(mine?.has(process.ppid)).toBe(true);
  });

  test("Windows: a process is no child of a parent that started after it", async () => {
    const m = machine(
      {
        100: { ppid: 4, started: "2000" }, // the agent
        101: { ppid: 100, started: "2100" }, // its own
        // Names 100 as its parent, but started before it: its real parent had that number once.
        900: { ppid: 100, started: "1000" },
        901: { ppid: 900, started: "1100" },
      },
      { stale: true },
    );
    const seen = (await seeTree(m.host, 100)) ?? [];
    expect(seen.map((s) => s.pid).sort()).toEqual([100, 101]);
    expect((await endTree(m.host, seen, fast)).ended.sort()).toEqual([
      100, 101,
    ]);
    expect([...m.table.keys()].sort()).toEqual([900, 901]);
  });

  test("Windows: what a program started in the instant before it was ended is found by its parent's number", async () => {
    const m = machine({ 100: { ppid: 4, started: "2000" } }, { stale: true });
    m.host.now = () => "3000";
    const end = m.host.end;
    let once = true;
    m.host.end = async (pids, force, seen) => {
      if (force && once) {
        once = false;
        // Started after the look and before the ending: the program's own.
        m.table.set(105, { ppid: 100, started: "2900" });
        // Started after the moment the program was last known to run: it may be the child of
        // a later program that got the number, so it is left alone.
        m.table.set(106, { ppid: 100, started: "3500" });
      }
      return end(pids, force, seen);
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, fast);
    expect(r.ended.sort()).toEqual([100, 105]);
    expect(r.left).toEqual([]);
    expect([...m.table.keys()]).toEqual([106]);
  });

  test("Windows: the children of a later program that got an ended one's number are left alone", async () => {
    const m = machine({ 100: { ppid: 4, started: "2000" } }, { stale: true });
    m.host.now = () => "3000";
    const end = m.host.end;
    m.host.end = async (pids, force, seen) => {
      await end(pids, force, seen);
      if (!force) return;
      // The number goes to another program at once, and that one has a child.
      m.table.set(100, { ppid: 4, started: "2950" });
      m.table.set(107, { ppid: 100, started: "2960" });
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, fast);
    expect(r).toEqual({ ended: [100], left: [], looked: true });
    expect(m.forced).toEqual([100]);
    expect([...m.table.keys()].sort()).toEqual([100, 107]);
  });

  test("a machine that gives no present moment finds no child by an ended parent's number", async () => {
    const m = machine({ 100: { ppid: 4, started: "2000" } }, { stale: true });
    const end = m.host.end;
    m.host.end = async (pids, force, seen) => {
      if (force) m.table.set(105, { ppid: 100, started: "2900" });
      return end(pids, force, seen);
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    await endTree(m.host, seen, fast);
    expect(m.forced).toEqual([100]);
  });

  test("nothing is called ended on one look: only two looks in a row that find nothing end it", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    // A made-up grouping (a job, a process group): it gives up one more process, late, on the
    // look after the one that found nothing.
    let empties = 0;
    let late = true;
    m.host.family = () => ({
      more: async (tree) => {
        if (tree.length > 0) return [];
        if (++empties === 1 && late) {
          late = false;
          m.table.set(555, { ppid: 1, started: "z", name: "bun" });
          empties = 0;
          return [{ pid: 555, started: "z" }];
        }
        return [];
      },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, fast);
    // The late one was found on the look after everything seemed gone, and was ended too.
    expect(m.forced).toEqual([100, 101, 555]);
    expect(r).toEqual({ ended: [100, 101, 555], left: [], looked: true });
    // Two looks in a row found nothing before that was said.
    expect(empties).toBe(2);
  });

  test("a process held still first is told only after a look finds no more of them", async () => {
    const log: string[] = [];
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        101: { ppid: 100, started: "c" },
      },
      { log },
    );
    let born = false;
    m.host.freeze = async (seen) => {
      const pids = seen.map((p) => p.pid);
      log.push(`hold ${pids.join(",")}`);
      // Started in the instant before its parent was held still.
      if (!born) {
        born = true;
        m.table.set(102, { ppid: 101, started: "d" });
      }
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, { ...fast, passes: 1 });
    expect(log.slice(0, 3)).toEqual([
      "hold 100,101",
      "hold 102",
      "ask 100,101,102",
    ]);
    expect(r.left).toEqual([]);
    expect(r.ended.sort()).toEqual([100, 101, 102]);
  });

  test("the grace: one that does not end when asked is forced only after it, one that ends is not waited for", async () => {
    const at: { ask?: number; force?: number } = {};
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const end = m.host.end;
    m.host.end = async (pids, force, seen) => {
      at[force ? "force" : "ask"] ??= Date.now();
      return end(pids, force, seen);
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, { waitMs: 20, graceMs: 400 });
    expect(m.asked.sort()).toEqual([100, 101]);
    // Forced, but not before the 400 ms were over (a timer may fire a millisecond early).
    expect((at.force as number) - (at.ask as number)).toBeGreaterThanOrEqual(
      395,
    );
    expect(r.ended.sort()).toEqual([100, 101]);

    const polite = machine(
      { 100: { ppid: 1, started: "b" } },
      { polite: true },
    );
    const from = Date.now();
    await endTree(polite.host, (await seeTree(polite.host, 100)) ?? [], {
      waitMs: 20,
      graceMs: 30_000,
    });
    expect(Date.now() - from).toBeLessThan(5000);
    expect(polite.forced).toEqual([]);
  });

  test("the whole ending has a limit: past it nothing more is forced, and what still runs is named", async () => {
    const m = machine(
      { 100: { ppid: 1, started: "b", name: "node" } },
      { deaf: [100] },
    );
    const parents = m.host.parents;
    // A machine that takes its time for every look.
    m.host.parents = async () => {
      await new Promise((r) => setTimeout(r, 60));
      return parents();
    };
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, {
      waitMs: 0,
      graceMs: 0,
      passes: 50,
      budgetMs: 100,
    });
    // Forced once at least, and not fifty times.
    expect(m.forced.length).toBeGreaterThanOrEqual(1);
    expect(m.forced.length).toBeLessThan(5);
    expect(r.looked).toBe(true);
    expect(r.left).toEqual([{ pid: 100, started: "b", name: "node" }]);
  });

  test("when the machine cannot be looked at, nothing is ended and nothing is called ended", async () => {
    const m = machine({ 100: { ppid: 1, started: "b" } });
    const seen = (await seeTree(m.host, 100)) ?? [];
    m.host.parents = async () => undefined;
    expect(await endTree(m.host, seen, fast)).toEqual({
      ended: [],
      left: [],
      looked: false,
    });
    expect([...m.asked, ...m.forced]).toEqual([]);
  });

  test("a program is asked first, and one that ends when asked is never forced", async () => {
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        101: { ppid: 100, started: "c" },
      },
      { polite: true },
    );
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, { waitMs: 0, graceMs: 1000 });
    expect(m.asked.sort()).toEqual([100, 101]);
    expect(m.forced).toEqual([]);
    expect(r.ended.sort()).toEqual([100, 101]);
  });

  test("a program that finishes its work within the few seconds given is not forced", async () => {
    // A `git commit` that was asked to end: it finishes writing and goes by itself two looks later.
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c", name: "git" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    const parents = m.host.parents;
    let looks = 0;
    m.host.parents = async () => {
      if (++looks === 3) {
        m.table.delete(100);
        m.table.delete(101);
      }
      return parents();
    };
    const r = await endTree(m.host, seen, { waitMs: 1, graceMs: 5000 });
    expect(m.forced).toEqual([]);
    expect(r).toEqual({ ended: [100, 101], left: [], looked: true });
  });

  test("a program that still runs after the forcing is named, and never counted as ended", async () => {
    const m = machine(
      {
        100: { ppid: 1, started: "b", name: "claude" },
        101: { ppid: 100, started: "c", name: "bun" },
        102: { ppid: 100, started: "c", name: "node" },
      },
      { deaf: [102] },
    );
    const seen = (await seeTree(m.host, 100)) ?? [];
    const r = await endTree(m.host, seen, { ...fast, passes: 2 });
    expect(r.ended.sort()).toEqual([100, 101]);
    expect(r.left).toEqual([{ pid: 102, started: "c", name: "node" }]);
    expect(r.looked).toBe(true);
    // It was forced on each pass, and looked at after each.
    expect(m.forced.filter((p) => p === 102).length).toBe(2);
  });
});

describe("another machine's processes", () => {
  test("a ps listing and a Windows listing are read alike, each program with its name", () => {
    const ps = [
      "  100     1 S    Fri Dec 25 10:00:01 2026 /usr/local/bin/claude",
      "  101   100 S+   Fri Dec 25 10:00:02 2026 bun",
      "  102   101 Z    Fri Dec 25 10:00:03 2026 (bun)",
      "  103   101 S    Fri Dec 25 10:00:04 2026",
      "garbage",
    ].join("\n");
    expect([...parseProcessList(ps, false)]).toEqual([
      [100, { ppid: 1, started: "Fri Dec 25 10:00:01 2026", name: "claude" }],
      [101, { ppid: 100, started: "Fri Dec 25 10:00:02 2026", name: "bun" }],
      [103, { ppid: 101, started: "Fri Dec 25 10:00:04 2026" }],
    ]);
    const win =
      "4 0 133800000000000000 System\r\n100 4 133800000010000000 bun.exe\r\n101 4 133800000010000001\r\n\r\n";
    expect([...parseProcessList(win, true)]).toEqual([
      [4, { ppid: 0, started: "133800000000000000", name: "System" }],
      [100, { ppid: 4, started: "133800000010000000", name: "bun.exe" }],
      [101, { ppid: 4, started: "133800000010000001" }],
    ]);
    expect([...parseNames("  100 /opt/bin/node\n  101 sh\nx\n")]).toEqual([
      [100, "node"],
      [101, "sh"],
    ]);
  });

  function far(listing: string) {
    const calls: Array<{ argv: string[]; on: unknown }> = [];
    const client = {
      call: (async (method: string, params: { argv: string[]; on: string }) => {
        expect(method).toBe("machine.exec");
        calls.push({ argv: params.argv, on: params.on });
        return {
          code: 0,
          stdout: Buffer.from(
            params.argv[0] === "ps" || params.argv[0] === "powershell"
              ? listing
              : "",
          ).toString("base64"),
          stderr: "",
        };
      }) as never,
    };
    const told = () =>
      calls
        .map((c) => c.argv)
        .filter((a) => a[0] === "kill" || a[0] === "taskkill" || a[0] === "sh");
    return { client, calls, told };
  }

  test("a Mac is asked with ps, then told to end and after that forced, on that machine, each by number and start", async () => {
    const f = far(
      [
        "100 1 S Fri Dec 25 10:00:01 2026 claude",
        "101 100 S Fri Dec 25 10:00:02 2026 bun",
        "200 1 S Fri Dec 25 10:00:02 2026 bun",
      ].join("\n"),
    );
    const host = remoteTreeHost(f.client, "mac", false);
    const seen = (await seeTree(host, 100)) ?? [];
    expect(seen.map((s) => s.pid)).toEqual([100, 101]);
    // This made-up machine never ends anything, so both are named as still running.
    const r = await endTree(host, seen, { ...fast, passes: 1 });
    expect(f.calls.every((c) => c.on === "mac")).toBe(true);
    // Held still first, so none starts another while the rest is told; asked, then let go again.
    const both = [
      "100 Fri Dec 25 10:00:01 2026",
      "101 Fri Dec 25 10:00:02 2026",
    ];
    const hold = ["sh", "-c", REMOTE_HOLD, "60", REMOTE_WATCH, ...both];
    const release = ["sh", "-c", REMOTE_RELEASE, "2", ...both];
    expect(f.told()).toEqual([
      hold,
      ["sh", "-c", REMOTE_ASK, "sh", ...both],
      release,
      hold,
      ["sh", "-c", REMOTE_FORCE, "sh", ...both],
      release,
    ]);
    expect(r.left.map((p) => `${p.name} ${p.pid}`)).toEqual([
      "claude 100",
      "bun 101",
    ]);
    // The listing asks for the group, the session and the terminal of every process too.
    expect(f.calls[0]?.argv).toEqual([
      "ps",
      "-axo",
      "pid=,ppid=,pgid=,sess=,tty=,stat=,lstart=,comm=",
    ]);
  });

  test("a listing with group, session and terminal is read, as a Mac and a Linux machine print it", () => {
    const mac =
      "53136 53132 53136      0 ttys004  Ss   Fri Dec 25 13:50:43 2026     /bin/zsh\n  478     1   478      0 ??       Ss   Thu Dec 17 08:48:50 2026     /usr/libexec/logd\n";
    expect([...parseProcessList(mac, false)]).toEqual([
      [
        53136,
        {
          ppid: 53132,
          started: "Fri Dec 25 13:50:43 2026",
          name: "zsh",
          pgid: 53136,
          sid: 0,
          tty: "ttys004",
        },
      ],
      [
        478,
        {
          ppid: 1,
          started: "Thu Dec 17 08:48:50 2026",
          name: "logd",
          pgid: 478,
          sid: 0,
          tty: "??",
        },
      ],
    ]);
    const linux =
      " 4242  4000  4242  4242 pts/3 Ss Fri Dec 25 13:50:43 2026 bash\n";
    expect(parseProcessList(linux, false).get(4242)).toMatchObject({
      pgid: 4242,
      sid: 4242,
      tty: "pts/3",
    });
  });

  describe("a child whose parent is gone (macOS and Linux)", () => {
    const at = "Fri Dec 25 10:00:0";
    type L = Parameters<typeof kinFamily>[0] extends () => Promise<infer M>
      ? NonNullable<M>
      : never;
    const row = (
      ppid: number,
      started: string,
      pgid: number,
      sid: number,
      tty: string,
    ) => ({ ppid, started: `${at}${started}`, pgid, sid, tty });
    function listings(...lists: Record<number, ReturnType<typeof row>>[]) {
      let i = 0;
      let now = new Map() as L;
      const list = async () => {
        now = new Map(
          Object.entries(lists[Math.min(i++, lists.length - 1)] ?? {}).map(
            ([k, v]) => [Number(k), v],
          ),
        ) as L;
        return now;
      };
      const started = async (pids: number[]) =>
        new Map(
          pids.flatMap((pid) => {
            const p = now.get(pid);
            return p === undefined ? [] : [[pid, p.started] as const];
          }),
        );
      return kinFamily(list, started);
    }
    const tree = (...pids: number[]) =>
      pids.map((pid) => ({ pid, started: "x" }));

    test("is found by the process group one of the tree's own processes leads", async () => {
      const before = {
        100: row(1, "1", 100, 0, "ttys004"), // the agent: leads its group
        101: row(100, "2", 100, 0, "ttys004"),
        300: row(1, "1", 300, 0, "??"), // nothing of the agent's
      };
      const f = listings(before, {
        // 101 was ended; in that instant it had started 102, which now hangs on pid 1.
        100: before[100],
        102: row(1, "5", 100, 0, "ttys004"),
        300: before[300],
        // Started meanwhile, in a group of its own that no process of the tree leads.
        301: row(1, "5", 301, 0, "??"),
      });
      expect(await f.more(tree(100, 101), false)).toEqual([]);
      expect(await f.more(tree(100), false)).toEqual([
        { pid: 102, started: `${at}5` },
      ]);
    });

    test("never takes up the rest of a group the tree only sits in", async () => {
      // A stuck command (201) under its agent (100): the group is the agent's, not the command's.
      const before = {
        100: row(1, "1", 100, 100, "pts/3"),
        201: row(100, "2", 100, 100, "pts/3"),
      };
      const f = listings(before, {
        ...before,
        // The agent starts its next command meanwhile: same group, same session, same terminal.
        202: row(100, "6", 100, 100, "pts/3"),
      });
      expect(await f.more(tree(201), false)).toEqual([]);
      expect(await f.more(tree(201), false)).toEqual([]);
    });

    test("is found by the session the tree's first process leads (Linux)", async () => {
      const before = { 100: row(1, "1", 100, 100, "pts/3") };
      const f = listings(before, {
        ...before,
        // Started apart, in a group of its own, by a child that is gone already.
        150: row(1, "4", 150, 100, "pts/3"),
        // Another session.
        400: row(1, "4", 400, 400, "pts/9"),
      });
      await f.more(tree(100), true);
      expect((await f.more(tree(100), false)).map((p) => p.pid)).toEqual([150]);
    });

    test("is found by the terminal only while that terminal stands (macOS)", async () => {
      const before = { 100: row(1, "1", 100, 0, "ttys004") };
      const after = {
        ...before,
        150: row(1, "4", 150, 0, "ttys004"),
        // No terminal at all is no terminal in common.
        151: row(1, "4", 151, 0, "??"),
      };
      const standing = listings(before, after);
      await standing.more(tree(100), true);
      expect((await standing.more(tree(100), true)).map((p) => p.pid)).toEqual([
        150,
      ]);
      // Once the terminal is ended, its name may be another terminal's: nothing is taken by it.
      const ended = listings(before, after);
      await ended.more(tree(100), true);
      expect(await ended.more(tree(100), false)).toEqual([]);
    });

    test("leaves alone what was running before the ending began", async () => {
      // A server the agent cut loose long ago: same group, parent gone, running all along.
      const all = {
        100: row(1, "1", 100, 100, "pts/3"),
        90: row(1, "0", 100, 100, "pts/3"),
      };
      const f = listings(all, all);
      await f.more(tree(100), true);
      expect(await f.more(tree(100), true)).toEqual([]);
    });
  });

  test("a Windows machine that is only listed: a child of an ended process of the tree is found by its parent's number", async () => {
    type W = Parameters<typeof staleFamily>[0] extends () => Promise<infer M>
      ? NonNullable<M>
      : never;
    const lists = [
      { 100: { ppid: 4, started: "2000" }, 300: { ppid: 4, started: "1000" } },
      {
        // 100 is ended. 105 names it and started after it; 106 names it but started before it.
        105: { ppid: 100, started: "2900" },
        106: { ppid: 100, started: "1500" },
        300: { ppid: 4, started: "1000" },
        // A child of a program that still runs is found under it, not here.
        301: { ppid: 300, started: "2950" },
      },
    ];
    let i = 0;
    const f = staleFamily(
      async () =>
        new Map(
          Object.entries(lists[Math.min(i++, 1)] ?? {}).map(([k, v]) => [
            Number(k),
            v,
          ]),
        ) as W,
    );
    expect(await f.more([{ pid: 100, started: "2000" }], false)).toEqual([]);
    expect(await f.more([], false)).toEqual([{ pid: 105, started: "2900" }]);
  });

  test("a Windows machine is told to end each process alone, never with /T", async () => {
    const f = far(
      "4 0 1000 System\n100 4 2000 bun.exe\n101 100 2100 node.exe\n900 100 500 other.exe\n",
    );
    const host = remoteTreeHost(f.client, "rog", true);
    const seen = (await seeTree(host, 100)) ?? [];
    await endTree(host, seen, { ...fast, passes: 1 });
    expect(f.told()).toEqual([
      ["taskkill", "/PID", "100", "/PID", "101"],
      ["taskkill", "/F", "/PID", "100", "/PID", "101"],
    ]);
  });
});

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: ["claude"],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    pid: 100,
    ...over,
  } as Terminal;
}

describe("stopping a terminal", () => {
  function core(
    t: Terminal,
    onKill: () => void = () => {},
    log: string[] = [],
  ) {
    const did: string[] = [];
    const client = {
      call: (async (method: string) => {
        did.push(method);
        log.push(method);
        if (method === "terminal.get") return t;
        if (method === "terminal.kill") {
          onKill();
          return { ...t, state: "finished" };
        }
        if (method === "terminal.rm") return { removed: t.address };
        return {};
      }) as never,
    };
    return { client, did };
  }

  test("notes the tree, asks what the program started, ends the terminal, forces what is left, and looks again", async () => {
    const log: string[] = [];
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        101: { ppid: 100, started: "c" },
        102: { ppid: 101, started: "d" },
        200: { ppid: 1, started: "b" },
      },
      { log },
    );
    // The core ends the program and its shell; the test run stays.
    const c = core(
      term(),
      () => {
        m.table.delete(100);
        m.table.delete(101);
      },
      log,
    );
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: fast,
    });
    // The terminal's own program is not asked: the terminal's ending is its turn.
    expect(log).toEqual([
      "terminal.get",
      "ask 101,102",
      "terminal.kill",
      "force 102",
    ]);
    expect(s.terminal.state).toBe("finished");
    expect(s).toMatchObject({ checked: true, left: [] });
    expect(stoppedClean(s)).toBe(true);
    expect(stopLine("stopped", "t1", s)).toBe("stopped t1");
    expect([...m.table.keys()]).toEqual([200]);
  });

  test("a git commit under the agent is given its few seconds before the terminal is ended", async () => {
    const log: string[] = [];
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        101: { ppid: 100, started: "c", name: "git" },
      },
      { log },
    );
    // The commit finishes two looks after it was asked.
    const parents = m.host.parents;
    let looks = 0;
    m.host.parents = async () => {
      if (++looks === 4) m.table.delete(101);
      return parents();
    };
    const c = core(term(), () => m.table.delete(100), log);
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: { waitMs: 1, graceMs: 5000 },
    });
    expect(log).toEqual(["terminal.get", "ask 101", "terminal.kill"]);
    expect(m.forced).toEqual([]);
    expect(stoppedClean(s)).toBe(true);
  });

  test("the terminal is not ended before the grace is over while what it started still runs", async () => {
    const log: string[] = [];
    const at: { ask?: number; kill?: number } = {};
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        101: { ppid: 100, started: "c", name: "git" },
      },
      { log },
    );
    const end = m.host.end;
    m.host.end = async (pids, force, seen) => {
      if (!force) at.ask ??= Date.now();
      return end(pids, force, seen);
    };
    const c = core(
      term(),
      () => {
        at.kill = Date.now();
        m.table.delete(100);
      },
      log,
    );
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: { waitMs: 20, graceMs: 400 },
    });
    expect((at.kill as number) - (at.ask as number)).toBeGreaterThanOrEqual(
      395,
    );
    // It did not end by itself, so it is forced once the terminal is ended.
    expect(log).toEqual([
      "terminal.get",
      "ask 101",
      "terminal.kill",
      "force 101",
    ]);
    expect(stoppedClean(s)).toBe(true);
  });

  test("a program that still runs is named, and the stop is not called stopped", async () => {
    const m = machine(
      {
        100: { ppid: 1, started: "b" },
        102: { ppid: 100, started: "d", name: "node" },
      },
      { deaf: [102] },
    );
    const c = core(term(), () => m.table.delete(100));
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: { ...fast, passes: 2 },
    });
    expect(s.checked).toBe(true);
    expect(s.left).toEqual([{ pid: 102, started: "d", name: "node" }]);
    expect(stoppedClean(s)).toBe(false);
    expect(stopLine("stopped", "t1", s)).toBe(
      "t1 is not stopped: its terminal is ended, but 1 of its programs still run: node (102)",
    );
  });

  test("closeAgent does the same, removes the terminal and hands back what the look found", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      102: { ppid: 100, started: "d" },
    });
    const c = core(term(), () => m.table.delete(100));
    const s = await closeAgent(c.client, "t1", {
      host: () => m.host,
      end: fast,
    });
    expect(c.did).toEqual(["terminal.get", "terminal.kill", "terminal.rm"]);
    expect(m.forced).toEqual([102]);
    expect(stopLine("closed", "t1", s)).toBe("closed t1");
  });

  test("a finished terminal ends no process and has nothing to check", async () => {
    const m = machine({ 100: { ppid: 1, started: "b" } });
    const c = core(term({ state: "finished" }));
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: fast,
    });
    expect([...m.asked, ...m.forced]).toEqual([]);
    expect(c.did).toContain("terminal.kill");
    expect(stoppedClean(s)).toBe(true);
    expect(s.checked).toBe(true);
  });

  test("a running terminal whose programs cannot be read is ended, and said to be unchecked", async () => {
    const broken = [
      {
        t: term({ pid: null }),
        host: () => machine({ 100: { ppid: 1, started: "b" } }).host,
      },
      {
        t: term(),
        host: () => {
          throw new Error("no such machine");
        },
      },
      { t: term(), host: () => undefined },
      // The program is gone from the listing before it could be noted.
      { t: term(), host: () => machine({}).host },
    ];
    for (const b of broken) {
      const c = core(b.t);
      const s = await stopTerminal(c.client, "t1", { host: b.host, end: fast });
      expect(s.terminal.state).toBe("finished");
      expect(s.checked).toBe(false);
      expect(stopLine("stopped", "t1", s)).toBe(
        "t1: its terminal is ended, but its machine's programs could not be read, so what it started may still run",
      );
    }
  });

  test("the machine cannot be read after the ending: unchecked, not stopped", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const c = core(term(), () => {
      m.table.delete(100);
      m.host.parents = async () => undefined;
    });
    const s = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: fast,
    });
    expect(s.checked).toBe(false);
    expect(stopLine("stopped", "t1", s)).not.toMatch(/^stopped/);
  });

  test("in the tests no real machine is looked at, whatever number a made-up terminal says", async () => {
    // test/preload.ts puts a stand-in in place of the real machine: without a host of its own, a
    // stop reads no process list and ends no process, even for the number of this very test run.
    const c = core(term({ pid: process.pid }));
    const closed = await closeAgent(c.client, "t1");
    expect(processAlive(process.pid)).toBe(true);
    expect(closed.checked).toBe(false);
    // The parent of this run, which the real machine would list with this run under it.
    const s = await stopTerminal(
      core(term({ pid: process.ppid })).client,
      "t1",
    );
    expect(s).toMatchObject({ checked: false, left: [] });
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(process.ppid)).toBe(true);
    // And what an agent left running is not read either.
    expect(
      await leftJobs(core(term()).client, term({ pid: process.ppid })),
    ).toBeUndefined();
  });
});

describe("who may stop which terminal (fleetctl agent stop)", () => {
  const known: Record<string, Terminal> = {
    t5: term({ address: "t5", labels: { "fleet.role": "commander" } }),
    t6: term({ address: "t6", labels: { "fleet.role": "commander" } }),
    t7: term({
      address: "t7",
      labels: { "fleet.role": "fighter" },
      parent: "t5",
    }),
    t8: term({
      address: "t8",
      labels: { "fleet.role": "fighter" },
      parent: "t6",
    }),
    t2: term({ address: "t2", labels: { "fleet.role": "watcher" } }),
    t3: term({ address: "t3", labels: { "fleet.role": "first-mate" } }),
    t4: term({ address: "t4", labels: { "fleet.role": "orchestrator" } }),
    t9: term({ address: "t9", labels: {} }), // the owner's own
  };
  const callerOf = async (id: string) => {
    const t = known[id];
    if (t === undefined) throw new Error("not_found");
    return t;
  };
  const ask = (target: string, env: Record<string, string | undefined>) =>
    stopRefusal(known[target] as Terminal, env, callerOf);

  test("the watcher's and the supervisor's terminals are never stopped this way, whoever asks", async () => {
    expect(await ask("t2", {})).toContain("the watcher's terminal");
    expect(await ask("t3", {})).toContain("the supervisor's terminal");
    expect(await ask("t3", { HC_TERMINAL_ID: "t9" })).toContain("supervisor");
  });

  test("no terminal stops itself", async () => {
    expect(await ask("t9", { HC_TERMINAL_ID: "t9" })).toContain(
      "does not stop itself",
    );
    expect(await ask("t5", { HC_TERMINAL_ID: "t5" })).toContain(
      "does not stop itself",
    );
  });

  test("an agent stops only the helpers it started itself", async () => {
    const me = { HC_TERMINAL_ID: "t5" };
    expect(await ask("t7", me)).toBeNull();
    // Another agent, another agent's helper, the owner's terminal: refused.
    for (const other of ["t6", "t8", "t9"])
      expect(await ask(other, me)).toContain(
        "stops only the helpers it started",
      );
    // A helper stops nothing, not even the agent that started it.
    expect(await ask("t5", { HC_TERMINAL_ID: "t7" })).toContain("fighter");
  });

  test("the owner, and the window, may stop any agent", async () => {
    for (const env of [{}, { HC_TERMINAL_ID: "t9" }])
      for (const target of ["t5", "t7"])
        expect(await ask(target, env)).toBeNull();
  });

  test("an agent whose own terminal cannot be read stops nothing", async () => {
    expect(
      await ask("t7", {
        HC_TERMINAL_ID: "t404",
        FLEET_COMMANDER_TASK: "P1.SS1.SH1.T1",
      }),
    ).toContain("cannot be read");
    // Not in a terminal at all (the window, a script of the owner's): not an agent.
    expect(
      await ask("t7", { FLEET_COMMANDER_TASK: "P1.SS1.SH1.T1" }),
    ).toBeNull();
  });

  function session(terminals: Record<string, Terminal>) {
    const did: string[] = [];
    const s = {
      request: async (method: string, params: { terminal?: string }) => {
        did.push(method);
        if (method === "hello")
          return { generation: 1, core: {}, features: [], methods: [] };
        const t = terminals[params?.terminal ?? ""];
        if (t === undefined) throw new Error("not_found");
        if (method === "terminal.kill") return { ...t, state: "finished" };
        return t;
      },
      close: () => {},
    } as unknown as HcSession;
    return { s, did };
  }
  async function run(args: string[], env: Record<string, string>) {
    const out: string[] = [];
    const err: string[] = [];
    const { s, did } = session(known);
    const code = await runAgentCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => s,
      env,
    });
    return { code, out, err, did };
  }

  test("the command refuses before it ends anything", async () => {
    const r = await run(["stop", "t2"], {});
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("refused: t2 is the watcher's terminal");
    expect(r.did).not.toContain("terminal.kill");
    const own = await run(["stop", "t6"], { HC_TERMINAL_ID: "t5" });
    expect(own.code).toBe(1);
    expect(own.did).not.toContain("terminal.kill");
  });

  test("the Orchestrator's terminal is never stopped this way either", async () => {
    expect(await ask("t4", {})).toContain("the Orchestrator's terminal");
    expect(await ask("t4", { HC_TERMINAL_ID: "t9" })).toContain(
      "fleetctl orchestrator stop",
    );
  });

  test("fleetctl agent close refuses the same terminals, before it ends or removes anything", async () => {
    for (const [target, why] of [
      ["t2", "the watcher's terminal"],
      ["t3", "the supervisor's terminal"],
      ["t4", "the Orchestrator's terminal"],
    ] as const) {
      const r = await run(["close", target], {});
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(`refused: ${target} is ${why}`);
      expect(r.did).not.toContain("terminal.kill");
      expect(r.did).not.toContain("terminal.rm");
    }
    // From inside an agent: another agent's terminal, another agent's helper, its own.
    for (const target of ["t6", "t8", "t9"]) {
      const r = await run(["close", target], { HC_TERMINAL_ID: "t5" });
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(
        "an agent closes only the helpers it started itself",
      );
      expect(r.did).not.toContain("terminal.kill");
    }
    const own = await run(["close", "t5"], { HC_TERMINAL_ID: "t5" });
    expect(own.err.join("\n")).toContain("does not close itself");
    expect(own.did).not.toContain("terminal.kill");
    // Its own helper, and anything from the owner's terminal, is closed.
    const helper = await run(["close", "t7"], { HC_TERMINAL_ID: "t5" });
    expect(helper.did).toContain("terminal.kill");
    const owner = await run(["close", "t6"], { HC_TERMINAL_ID: "t9" });
    expect(owner.did).toContain("terminal.kill");
  });

  test("the command says stopped only for a stop that was checked", async () => {
    // Here no machine is looked at (test/preload.ts), so a running terminal's stop is unchecked.
    const r = await run(["stop", "t5", "--json"], {});
    expect(r.did).toContain("terminal.kill");
    expect(r.code).toBe(1);
    const said = JSON.parse(r.out[0] as string);
    expect(said).toMatchObject({
      address: "t5",
      state: "finished",
      checked: false,
      left: [],
    });
    expect(said.line).toContain("could not be read");
    const plain = await run(["stop", "t5"], {});
    expect(plain.out[0]).not.toMatch(/^stopped/);
    const close = await run(["close", "t5"], {});
    expect(close.code).toBe(1);
    expect(close.out[0]).not.toMatch(/^closed/);
  });
});

describe("what an agent left running on purpose", () => {
  const SEC = 1000;
  function withTimes(rows: Record<number, Row>) {
    const m = machine(rows);
    m.host.ms = (started) => Number(started);
    return m;
  }

  test("is what started well after the agent's own program: its helpers from the start are not", async () => {
    const m = withTimes({
      100: { ppid: 1, started: "0", name: "claude" },
      101: { ppid: 100, started: String(5 * SEC), name: "node" }, // a helper from the start
      102: { ppid: 100, started: String(JOB_AFTER_MS + SEC), name: "bun" }, // a dev server
      103: { ppid: 102, started: String(JOB_AFTER_MS + 2 * SEC), name: "node" },
      104: {
        ppid: 102,
        started: String(JOB_AFTER_MS + 2 * SEC),
        name: "conhost.exe",
      },
      200: { ppid: 1, started: String(90 * SEC), name: "bun" }, // another agent's
    });
    const jobs = await leftJobs({ call: (async () => ({})) as never }, term(), {
      host: () => m.host,
    });
    expect(jobs?.map((j) => `${j.name} ${j.pid}`)).toEqual([
      "bun 102",
      "node 103",
    ]);
    expect([...m.asked, ...m.forced]).toEqual([]);
  });

  test("is none for an agent that started nothing, and unknown when the machine cannot be read", async () => {
    const client = { call: (async () => ({})) as never };
    const m = withTimes({ 100: { ppid: 1, started: "0" } });
    expect(await leftJobs(client, term(), { host: () => m.host })).toEqual([]);
    expect(
      await leftJobs(client, term(), { host: () => undefined }),
    ).toBeUndefined();
    expect(
      await leftJobs(client, term({ state: "finished" }), {
        host: () => m.host,
      }),
    ).toBeUndefined();
    m.host.parents = async () => undefined;
    expect(
      await leftJobs(client, term(), { host: () => m.host }),
    ).toBeUndefined();
  });
});

describe("on this machine, with real programs", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-tree-"));
  const started: number[] = [];
  afterAll(() => {
    for (const pid of started) processEnd(pid, { alone: true });
    rmSync(dir, { recursive: true, force: true });
  });

  const fixture = join(import.meta.dir, "fixtures", "process-tree.mjs");
  const pidsIn = (file: string): number[] => {
    try {
      return readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
    } catch {
      return [];
    }
  };
  /** Those of a tree that still run, each as itself (test/same-process.ts). Every one of them must have noted itself. */
  const runningIn = (file: string): number[] => {
    const noted = notedIn(readFileSync(`${file}.noted`, "utf8"));
    const known = new Set(noted.map((p) => p.pid));
    expect(pidsIn(file).filter((x) => !known.has(x))).toEqual([]);
    return noted.filter(stillRuns).map((p) => p.pid);
  };
  async function until(what: () => boolean, ms = 20_000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (what()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return what();
  }
  /**
   * Those of `pids` that still run as the process that was noted. A number alone does not say
   * it: Windows gives a freed number to another program soon. On 26 Dec, about one run in four,
   * `processAlive` (which asks `tasklist` by number) found one number running that the ending,
   * which compares start times, had seen gone. Not proven which program had taken the number.
   */
  const sameStill = async (
    host: TreeHost,
    seen: Seen[],
    pids: number[],
  ): Promise<number[]> => {
    const now = await host.started(pids);
    return pids.filter((pid) => {
      const was = seen.find((s) => s.pid === pid)?.started;
      return now.has(pid) && (was === undefined || now.get(pid) === was);
    });
  };

  test("a closed agent's whole tree ends, a program started apart included, and a neighbour's tree goes on", async () => {
    const mine = join(dir, "mine.txt");
    const other = join(dir, "other.txt");
    // Two trees of four: a program, its child, its grandchild, and one started apart.
    const agent = spawn(process.execPath, [fixture, "2", mine], {
      stdio: "ignore",
      windowsHide: true,
    });
    const neighbour = spawn(process.execPath, [fixture, "2", other], {
      stdio: "ignore",
      windowsHide: true,
    });
    expect(await until(() => pidsIn(mine).length === 4)).toBe(true);
    expect(await until(() => pidsIn(other).length === 4)).toBe(true);
    started.push(...pidsIn(mine), ...pidsIn(other));

    const host = localTreeHost();
    const seen = (await seeTree(host, agent.pid as number)) ?? [];
    // All four, and on Windows the console host each one was given; none of the neighbour's.
    const noted = new Set(seen.map((s) => s.pid));
    expect(pidsIn(mine).every((x) => noted.has(x))).toBe(true);
    expect(pidsIn(other).some((x) => noted.has(x))).toBe(false);
    expect(noted.has(process.pid)).toBe(false);
    // Each of them has a name on this machine, for the message that says what still runs.
    const names = await host.names?.(pidsIn(mine));
    expect(names?.size).toBe(4);

    // What the core does: the program itself is ended. The rest of its tree is still running.
    const itself = noteProcess(agent.pid as number);
    processEnd(agent.pid as number, { alone: true });
    expect(await until(() => !stillRuns(itself))).toBe(true);
    // (On Windows the runtime takes its ordinary children with it, up to 60 ms later; the one started apart stays.
    // Without this wait a child that is just ending counts as one that `endTree` had to end.)
    await new Promise((r) => setTimeout(r, 500));
    const left = runningIn(mine);
    expect(left.length).toBeGreaterThanOrEqual(1);

    const r = await endTree(host, seen, { graceMs: 1000 });
    // The look after the ending saw every one of them gone.
    expect(r.looked).toBe(true);
    expect(r.left).toEqual([]);
    expect(left.every((x) => r.ended.includes(x))).toBe(true);
    expect(r.ended.every((x) => noted.has(x))).toBe(true);
    expect(await sameStill(host, seen, pidsIn(mine))).toEqual([]);
    // The neighbour's four, and this test run itself, are untouched.
    expect(pidsIn(other).filter(processAlive).length).toBe(4);
    expect(neighbour.exitCode).toBeNull();
  });

  const onWindows = process.platform === "win32";

  test.skipIf(!onWindows)(
    "Windows: a process is ended alone, without a program started for it, and only while it is the one noted",
    async () => {
      const file = join(dir, "alone.txt");
      const top = spawn(process.execPath, [fixture, "2", file], {
        stdio: "ignore",
        windowsHide: true,
      });
      expect(await until(() => pidsIn(file).length === 4)).toBe(true);
      started.push(...pidsIn(file));
      const pid = top.pid as number;
      const host = localTreeHost();
      const seen = (await seeTree(host, pid)) ?? [];
      const noted = seen.find((p) => p.pid === pid) as {
        pid: number;
        started: string;
      };

      // Asked: Windows has no way to ask a program without a window, so nothing is sent.
      await host.end([pid], false, [noted]);
      // The number with another start is another program: left alone.
      await host.end([pid], true, [
        { pid, started: String(BigInt(noted.started) + 1n) },
      ]);
      await new Promise((r) => setTimeout(r, 400));
      expect(processAlive(pid)).toBe(true);

      // The one noted: ended at once, and alone. With `/T` every program naming it as its
      // parent would go with it; the one it started apart goes on.
      const itself = noteProcess(pid);
      const from = Date.now();
      await host.end([pid], true, [noted]);
      expect(Date.now() - from).toBeLessThan(500);
      expect(await until(() => !stillRuns(itself))).toBe(true);
      await new Promise((r) => setTimeout(r, 500));
      expect(runningIn(file).length).toBeGreaterThanOrEqual(1);

      // And the rest of the tree is still found and ended from what was noted.
      const r = await endTree(host, seen, { graceMs: 0 });
      expect(r.left).toEqual([]);
      expect(await sameStill(host, seen, pidsIn(file))).toEqual([]);
    },
  );

  // The review's case (25 Dec): a tree that starts a program every 100 ms, each of which starts
  // one more apart from itself. A child born in the instant its parent ends hangs on nothing
  // that was noted; a walk by parents alone left five and six of them running.
  async function everyTree(
    name: string,
    hostOf: () => TreeHost,
    grace: number,
  ): Promise<void> {
    const file = join(dir, `${name}.txt`);
    // Like a terminal's program, it leads its own group where the system has groups.
    const top = spawn(process.execPath, [fixture, "every", file], {
      stdio: "ignore",
      windowsHide: true,
      detached: !onWindows,
    });
    started.push(top.pid as number);
    expect(await until(() => pidsIn(file).length >= 6)).toBe(true);
    const host = hostOf();
    const seen = (await seeTree(host, top.pid as number)) ?? [];
    const from = Date.now();
    const r = await endTree(host, seen, { graceMs: grace });
    const took = Date.now() - from;
    // Whatever was started in the last instant has had its time to show and to write its number.
    await new Promise((r2) => setTimeout(r2, 1500));
    const alive = runningIn(file);
    // Only what still runs is ended at the end: a number of one that is gone may be another program's by then.
    started.push(...alive);
    expect(r.looked).toBe(true);
    expect(r.left).toEqual([]);
    expect(alive).toEqual([]);
    expect(took).toBeLessThan(10_000);
  }

  test("a tree that starts a program every 100 ms, each starting one more apart, is ended with every one of them", async () => {
    await everyTree("every", localTreeHost, 500);
    // And with no time given at all between the first look and the ending.
    await everyTree("every-at-once", localTreeHost, 0);
  });

  /** The state letters `ps` gives for these (`T`: held still); none for one that is gone. */
  const states = (pids: number[]): string[] =>
    (
      spawnSync("ps", ["-o", "stat=", "-p", pids.join(",")], {
        encoding: "utf8",
      }).stdout ?? ""
    )
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

  test.skipIf(onWindows)(
    "a stop that is killed half-way does not leave the programs held still",
    async () => {
      const file = join(dir, "half.txt");
      const top = spawn(process.execPath, [fixture, "2", file], {
        stdio: "ignore",
        detached: true,
      });
      expect(await until(() => pidsIn(file).length === 4)).toBe(true);
      const pids = pidsIn(file);
      started.push(...pids);
      // A stop that gets as far as holding the tree still, and is ended there.
      const stopper = spawn(
        process.execPath,
        [
          join(import.meta.dir, "fixtures", "stop-half-way.ts"),
          String(top.pid),
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      let said = "";
      stopper.stdout?.on("data", (d) => {
        said += String(d);
      });
      expect(await until(() => said.includes("held"))).toBe(true);
      expect(states(pids).filter((s) => s.startsWith("T")).length).toBe(4);
      stopper.kill("SIGKILL");
      // What watches over them sees the stop gone and lets them go again.
      expect(
        await until(
          () => states(pids).filter((s) => s.startsWith("T")).length === 0,
          5000,
        ),
      ).toBe(true);
      expect(runningIn(file).length).toBe(4);
      // And the next stop ends them as usual.
      const host = localTreeHost();
      const r = await endTree(
        host,
        (await seeTree(host, top.pid as number)) ?? [],
        {
          graceMs: 0,
        },
      );
      expect(r.left).toEqual([]);
      expect(runningIn(file)).toEqual([]);
    },
  );

  /** A program that idles, started apart, and its number. */
  const idler = (): number => {
    const p = spawn("sleep", ["300"], { stdio: "ignore", detached: true });
    p.unref();
    started.push(p.pid as number);
    return p.pid as number;
  };
  const isHeld = (pid: number) => states([pid])[0]?.startsWith("T") === true;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test.skipIf(onWindows)(
    "the watcher holds on while the stop works, and ends by itself, never by its number",
    async () => {
      const pid = idler();
      const sent: Array<[number, unknown]> = [];
      const kill = process.kill;
      process.kill = ((p: number, signal?: string | number) => {
        sent.push([p, signal]);
        return kill.call(process, p, signal);
      }) as typeof process.kill;
      try {
        const guard = holdGuard([pid]);
        kill.call(process, pid, "SIGSTOP");
        await wait(1000);
        expect(isHeld(pid)).toBe(true);
        expect(states([guard?.pid as number]).length).toBe(1);
        // Told: the watcher goes and lets nothing go (what was told is no longer its business).
        guard?.over(true);
        expect(
          await until(() => states([guard?.pid as number]).length === 0, 5000),
        ).toBe(true);
        expect(isHeld(pid)).toBe(true);
        // Not told: it lets them go at once.
        const second = holdGuard([pid]);
        second?.over(false);
        expect(await until(() => !isHeld(pid), 5000)).toBe(true);

        // A whole stop sends its signals to the programs of the tree and to no other number.
        const host = localTreeHost();
        const r = await endTree(host, (await seeTree(host, pid)) ?? [], {
          graceMs: 200,
        });
        expect(r.left).toEqual([]);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.filter(([p]) => p !== pid)).toEqual([]);
      } finally {
        process.kill = kill;
      }
    },
  );

  test.skipIf(onWindows)(
    "a number that is another program's by the time of the ending is left alone",
    async () => {
      const pid = idler();
      const host = localTreeHost();
      const other = [{ pid, started: "Thu Jan 1 00:00:01 1970" }];
      await host.end([pid], false, other);
      await host.end([pid], true, other);
      await wait(200);
      expect(states([pid]).length).toBe(1);
      const now = (await host.started([pid])).get(pid) as string;
      await host.end([pid], true, [{ pid, started: now }]);
      expect(await until(() => states([pid]).length === 0, 5000)).toBe(true);
    },
  );

  /**
   * This machine reached the way another one is. Each command runs for real, and after it what
   * is left of it is ended the way herdr-core does (seen with private cores): its process group,
   * and on Linux every program that still carries the command's environment. The real core is
   * tried by `bun dev/p30-w5-tree-probe.ts long`. `watchers`: what the holding commands printed.
   */
  function core() {
    const watchers: number[] = [];
    const ran: string[] = [];
    const mark = `T8_COMMAND=${process.pid}-${Math.random()}`;
    const marked = (): number[] =>
      process.platform !== "linux"
        ? []
        : readdirSync("/proc")
            .filter((n) => /^\d+$/.test(n))
            .filter((n) => {
              try {
                return readFileSync(`/proc/${n}/environ`, "utf8").includes(
                  mark,
                );
              } catch {
                return false;
              }
            })
            .map(Number);
    const client = {
      call: (async (
        _: string,
        q: { argv: string[]; env?: Record<string, string> },
      ) => {
        const p = spawn(q.argv[0] as string, q.argv.slice(1), {
          stdio: ["ignore", "pipe", "ignore"],
          detached: true,
          env: {
            ...process.env,
            ...q.env,
            T8_COMMAND: mark.slice("T8_COMMAND=".length),
          },
        });
        const out: Buffer[] = [];
        p.stdout.on("data", (d) => out.push(d));
        const code = await new Promise((r) => p.on("exit", r));
        try {
          process.kill(-(p.pid as number), "SIGKILL");
        } catch {
          // none of it is left
        }
        for (const pid of marked()) processEnd(pid, { alone: true });
        await wait(20);
        const text = Buffer.concat(out).toString("utf8");
        ran.push(q.argv[2] ?? "");
        if (q.argv[2] === REMOTE_HOLD)
          watchers.push(...text.split("\n").filter(Boolean).map(parseFloat));
        return { code, stdout: Buffer.from(text).toString("base64") };
      }) as never,
    };
    return { client, watchers, ran };
  }

  test.skipIf(onWindows)(
    "another machine: a stop ends the tree and its own watchers, and leaves a neighbour alone",
    async () => {
      const c = core();
      const file = join(dir, "far.txt");
      const top = spawn(process.execPath, [fixture, "2", file], {
        stdio: "ignore",
        detached: true,
      });
      expect(await until(() => pidsIn(file).length === 4)).toBe(true);
      started.push(...pidsIn(file));
      const neighbour = idler();
      const host = remoteTreeHost(c.client, "far", false);
      const seen = (await seeTree(host, top.pid as number)) ?? [];
      expect(seen.length).toBe(4);
      const r = await endTree(host, seen, { graceMs: 1000 });
      expect(r.left).toEqual([]);
      expect(states(pidsIn(file)).filter((s) => !s.startsWith("Z"))).toEqual(
        [],
      );
      expect(c.watchers.length).toBeGreaterThan(0);
      expect(await until(() => states(c.watchers).length === 0, 3000)).toBe(
        true,
      );
      expect(states([neighbour])[0]?.startsWith("S")).toBe(true);
    },
  );

  test.skipIf(onWindows)(
    "another machine: the watcher outlives the core's ending of the command, and lets go when nobody says the stop still works",
    async () => {
      const c = core();
      const pid = idler();
      const host = remoteTreeHost(c.client, "far", false, {
        holdS: 3,
        renewMs: 60_000,
      });
      await host.freeze?.((await seeTree(host, pid)) ?? []);
      expect(c.watchers.length).toBe(1);
      expect(isHeld(pid)).toBe(true);
      expect(states(c.watchers).length).toBe(1);
      expect(await until(() => !isHeld(pid), 10_000)).toBe(true);
      expect(states([pid]).length).toBe(1);
      expect(await until(() => states(c.watchers).length === 0, 3000)).toBe(
        true,
      );
      await host.release?.(false);
    },
  );

  test.skipIf(onWindows)(
    "another machine: a stop that takes longer than the watcher waits keeps the tree held until it is over",
    async () => {
      const c = core();
      const pid = idler();
      const host = remoteTreeHost(c.client, "far", false, {
        holdS: 3,
        renewMs: 500,
      });
      await host.freeze?.((await seeTree(host, pid)) ?? []);
      for (let i = 0; i < 14; i++) {
        await wait(500);
        expect(isHeld(pid)).toBe(true);
      }
      await host.release?.(false);
      expect(isHeld(pid)).toBe(false);
      expect(await until(() => states(c.watchers).length === 0, 3000)).toBe(
        true,
      );
      // And nothing goes on being said after it.
      const n = c.ran.length;
      await wait(1200);
      expect(c.ran.length).toBe(n);
    },
  );

  test.skipIf(onWindows)(
    "another machine: a number that became another program's is neither held, asked, forced nor let go",
    async () => {
      const c = core();
      const pid = idler();
      const host = remoteTreeHost(c.client, "far", false);
      const other = [{ pid, started: "Fri Dec 25 10:00:01 2026" }];
      await host.freeze?.(other);
      expect(isHeld(pid)).toBe(false);
      await host.end([pid], false, other);
      await host.end([pid], true, other);
      expect(states([pid]).length).toBe(1);
      process.kill(pid, "SIGSTOP");
      await host.release?.(true);
      expect(isHeld(pid)).toBe(true);
      expect(await until(() => states(c.watchers).length === 0, 3000)).toBe(
        true,
      );
    },
  );

  test("the watching is over once they are told; when the telling failed they are let go", async () => {
    const m = machine({ 100: { ppid: 1, started: "b" } });
    const log: string[] = [];
    m.host.freeze = async () => {
      log.push("hold");
    };
    m.host.release = (told) => {
      log.push(told ? "told" : "let go");
    };
    await endTree(m.host, (await seeTree(m.host, 100)) ?? [], fast);
    expect(log).toEqual(["hold", "told", "hold", "told"]);
    const bad = machine({ 100: { ppid: 1, started: "b" } });
    const kept: string[] = [];
    bad.host.freeze = async () => {
      kept.push("hold");
    };
    bad.host.release = (told) => {
      kept.push(told ? "told" : "let go");
    };
    bad.host.end = async () => {
      throw new Error("could not tell them");
    };
    await endTree(bad.host, (await seeTree(bad.host, 100)) ?? [], fast).catch(
      () => {},
    );
    expect(kept).toEqual(["hold", "let go"]);
  });

  test.skipIf(!onWindows)(
    "Windows: the job objects alone hold such a tree together",
    async () => {
      // Without the present moment, a child is not found by an ended parent's number: what
      // finds it here is the job its parent was put in before anything was ended.
      const jobsOnly = (): TreeHost => {
        const { now: _now, ...host } = localTreeHost();
        return host;
      };
      for (let round = 0; round < 3; round++)
        await everyTree(`every-jobs-${round}`, jobsOnly, 0);
    },
  );

  test.skipIf(!onWindows)(
    "Windows: a process in a job is found after its parent ended, and closing the job ends nothing",
    async () => {
      const file = join(dir, "job.txt");
      const top = spawn(process.execPath, [fixture, "every", file], {
        stdio: "ignore",
        windowsHide: true,
      });
      const pid = top.pid as number;
      started.push(pid);
      expect(await until(() => processStarted(pid) !== undefined)).toBe(true);
      const jobs = processJobs() as NonNullable<ReturnType<typeof processJobs>>;
      // Another program's number (a start that is not this one's) is not put in.
      expect(jobs.add(pid, "1")).toBe(false);
      expect(jobs.add(pid, processStarted(pid) as string)).toBe(true);
      expect(jobs.members()).toContain(pid);
      // It starts programs from here on; then it is ended, and they name a parent that is gone.
      // Windows ends the ones not started apart together with it, so one started apart must be there.
      const apart = () =>
        pidsIn(`${file}.apart`).filter((x) => jobs.members().includes(x));
      expect(await until(() => apart().length >= 1)).toBe(true);
      const itself = noteProcess(pid);
      processEnd(pid, { alone: true });
      expect(await until(() => !stillRuns(itself))).toBe(true);
      await new Promise((r) => setTimeout(r, 500));
      const orphans = jobs.members();
      started.push(...orphans);
      expect(orphans).not.toContain(pid);
      expect(orphans.length).toBeGreaterThanOrEqual(1);
      expect(orphans.every(processAlive)).toBe(true);
      jobs.close();
      await new Promise((r) => setTimeout(r, 300));
      expect(orphans.every(processAlive)).toBe(true);
    },
  );

  test("a stuck agent's commands are ended by the same function: the agent stays, a neighbour's tree goes on", async () => {
    // Task P10.SS1.SH1.T239's `endStuck`, on Windows too (its own tests need a POSIX shell).
    const mine = join(dir, "stuck-mine.txt");
    const other = join(dir, "stuck-other.txt");
    const agent = spawn(process.execPath, [fixture, "2", mine], {
      stdio: "ignore",
      windowsHide: true,
    });
    const neighbour = spawn(process.execPath, [fixture, "2", other], {
      stdio: "ignore",
      windowsHide: true,
    });
    expect(await until(() => pidsIn(mine).length === 4)).toBe(true);
    expect(await until(() => pidsIn(other).length === 4)).toBe(true);
    started.push(...pidsIn(mine), ...pidsIn(other));

    const look = lookAtStuck({
      pid: agent.pid as number,
      screen: "",
      berth: dir,
      since: 0,
      now: Date.now(),
    });
    // What hangs under the agent: its child and grandchild (the one started apart hangs on nothing).
    const under = (look?.all ?? []).map((p) => p.pid);
    const kids = pidsIn(mine).filter((x) => under.includes(x));
    expect(kids.length).toBeGreaterThanOrEqual(2);
    expect(under).not.toContain(agent.pid as number);

    // A number alone does not say who runs: a freed one is given to another program (see `sameStill`).
    const host = localTreeHost();
    const pids = [agent.pid as number, ...kids, ...pidsIn(other)];
    const before = await host.started(pids);
    expect(pids.filter((x) => !before.has(x))).toEqual([]);

    const returned: unknown = await endStuck(look as StuckLook, {
      graceMs: 500,
    });
    // One look for all: the agent and the neighbour, seen running in it, show that it could be read.
    const after = await host.started(pids);
    const same = (x: number) => after.has(x) && after.get(x) === before.get(x);
    const left = kids.filter(same);
    const names = left.length === 0 ? undefined : await host.names?.(left);
    expect(
      left.map(
        (x) =>
          `${names?.get(x) ?? "no name"} (${x}) still runs: started ${before.get(x)} before, ${after.get(x)} after; endStuck returned ${JSON.stringify(returned)}`,
      ),
    ).toEqual([]);
    // The agent's own program is not a command of it, and the neighbour is no part of it.
    expect(same(agent.pid as number)).toBe(true);
    expect(pidsIn(other).filter(same).length).toBe(4);
    expect(neighbour.exitCode).toBeNull();
  }, 180_000);
});

describe("FleetView's Stop", () => {
  const src = (f: string) => readFileSync(join(modDir, f), "utf8");
  const stopFn = () => {
    const lib = src("lib.js");
    return lib.slice(
      lib.indexOf("export function stopTree(address)"),
      lib.indexOf("export function stopTreeSaid("),
    );
  };

  test("no control ends a terminal alone: every one goes through stopTree", () => {
    for (const f of [
      "actions.js",
      "agentsview.js",
      "palette.js",
      "workspace.js",
    ])
      expect(src(f)).not.toContain('"terminal.kill"');
    expect(src("lib.js").split('"terminal.kill"').length - 1).toBe(1);
    const fn = stopFn();
    expect(fn).toContain('["agent", "stop", addr, "--json"]');
    // Only a fleetctl from before `agent stop` leaves the old way, and that is said, never "Stopped".
    expect(fn).toContain(
      'run("terminal.kill", { terminal: addr }); return OLD;',
    );
    expect(fn).toContain("too old to end and check what it started");
  });

  test("an agent with no terminal named is never called stopped", () => {
    // Seen in the window on 25 Dec: "terminal.kill failed" under a toast that said "Stopped".
    const fn = stopFn();
    const refusal = fn.indexOf('addr.startsWith("live:")');
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(
      fn.indexOf('["agent", "stop", addr, "--json"]'),
    );
    expect(fn).toContain("nothing was stopped");
    // The Stop buttons that show no message of their own still say a failure.
    expect(src("workspace.js")).toContain(
      "stopTreeSaid(live.address, name, p)",
    );
    expect(src("agentsview.js")).toContain(
      "stopTreeSaid(live.address, a.name, p)",
    );
  });

  test("a check can press Stop in the real window", () => {
    expect(src("palette.js")).toContain("/^agent-stop[:=]([^/]+)\\/(.+)$/");
  });

  test("it says Stopped only for what fleetctl looked at and found ended", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
    const lib: any = await import(pathToFileURL(join(modDir, "lib.js")).href);
    const answer = (j: object, ok = true) => ({
      ok,
      out: JSON.stringify(j),
      json: ok ? j : null,
      err: ok ? "" : "exit code 1",
    });
    const clean = { address: "t1", state: "finished", checked: true, left: [] };
    expect(lib.stopTreeOutcome(answer(clean), "t1")).toBeNull();
    // A program still runs: fleetctl exits 1 and names it.
    const line =
      "t1 is not stopped: its terminal is ended, but 1 of its programs still run: node (102)";
    expect(
      lib.stopTreeOutcome(
        answer({ ...clean, left: [{ pid: 102, name: "node" }], line }, false),
        "t1",
      ),
    ).toBe(line);
    // Not looked at: never null.
    expect(
      lib.stopTreeOutcome(
        answer({ ...clean, checked: false, line: "could not be read" }, false),
        "t1",
      ),
    ).toBe("could not be read");
    expect(
      lib.stopTreeOutcome(answer({ ...clean, state: "live" }), "t1"),
    ).not.toBeNull();
    // After its time limit nothing is known, and that is what is said.
    const late = lib.stopTreeOutcome(
      { ok: false, out: "", json: null, err: "took longer than 40 s" },
      "t1",
      40,
    );
    expect(late).toContain("No answer within 40 s");
    expect(late).toContain("not known");
    // A refusal, and an answer with nothing in it.
    expect(
      lib.stopTreeOutcome(
        {
          ok: false,
          out: "",
          json: null,
          err: "refused: t2 is the watcher's terminal",
        },
        "t2",
      ),
    ).toContain("refused");
    expect(
      lib.stopTreeOutcome({ ok: true, out: "", json: null, err: "" }, "t1"),
    ).toContain("not known");
  });

  test("an agent stopped from here leaves the Agents list at once; a roster member stays", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
    const lib: any = await import(pathToFileURL(join(modDir, "lib.js")).href);
    const p = {
      slug: "local:W5Test",
      name: "W5Test",
      agents: [
        { name: "builder-one", commander: true, task: "P1.SS1.SH1.T1" },
        { name: "builder-two", commander: true, task: "P1.SS1.SH1.T2" },
        // As the live values give one that was sent out, with no rank said (seen in the window).
        { name: "builder-three", launched: "fleetcommand", task: "T3" },
        { name: "helper" }, // on the roster, with its own Start button
      ],
    };
    const names = () =>
      lib.withoutStopped(p).map((a: { name: string }) => a.name);
    expect(names()).toEqual([
      "builder-one",
      "builder-two",
      "builder-three",
      "helper",
    ]);
    lib.agentStopped(p, "builder-one", "t1");
    lib.agentStopped(p, "builder-three", "t4");
    lib.agentStopped(p, "helper", "t3");
    expect(names()).toEqual(["builder-two", "helper"]);
    // The same list of projects comes back as the same object until something changes.
    const all = [p, { slug: "local:Other", agents: [{ name: "x" }] }];
    const first = lib.projectsWithoutStopped(all);
    expect(first[0].agents.length).toBe(2);
    expect(first[1]).toBe(all[1]);
    expect(lib.projectsWithoutStopped(all)).toBe(first);
    // Every Stop that names its project marks the agent; a failed stop marks none.
    const said = src("lib.js");
    expect(said).toContain("else if (p) agentStopped(p, name, address);");
    expect(said).toContain(
      "if (!err) agentStopped(project, name, live.address);",
    );
  });

  test("a running agent has one word for its state, main's (a terminal that has said nothing is starting, as in fleetctl agent ls); Stopping while a stop runs", async () => {
    // Every page reads main's one word (stateText, task P30.SS1.SH1.T63); it says Stopping while a stop runs.
    expect(src("agentsview.js")).toContain("stateText(p, a, live)");
    expect(src("workspace.js")).toContain("stateText(p, a, live)");
    expect(src("toolbar.js")).toContain("stateText(p, a, la)");
    const said = src("lib.js");
    expect(said).toContain(
      'if (p && a?.name && agentStopping(p, a.name)) return "Stopping…";',
    );
    expect(said).toMatch(
      /export function stopTreeSaid\(address, name, p = null\) \{\s*markStopping\(p, name, true\);/,
    );
    expect(said).toContain("markStopping(project, name, true);");
    expect(src("workspace.js").split("stoppingButton(t)").length - 1).toBe(2);
  });

  test("a confirmed stop is said in the Agents page's own line, not in a notice over the chat box", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript.
    const lib: any = await import(pathToFileURL(join(modDir, "lib.js")).href);
    const p = { slug: "local:W5Note", name: "W5Note", agents: [] };
    expect(lib.stopNote(p)).toBe("");
    lib.agentStopped(p, "builder-one", "t1");
    expect(lib.stopNote(p)).toBe(
      "Stopped builder-one: its program and all it started have ended",
    );
    lib.agentStopped(p, "builder-two", "t2");
    expect(lib.stopNote(p)).toContain("Stopped builder-one, builder-two:");
    // Gone when its time is over, and never on another project's page.
    expect(lib.stopNote(p, Date.now() + lib.STOP_NOTE_MS + 1)).toBe("");
    expect(lib.stopNote({ slug: "local:Other" })).toBe("");
    expect(src("agentsview.js")).toContain("stopNote(p)");
    // No Stop in these files says "Stopped" in a notice of its own any more.
    for (const f of ["workspace.js", "actions.js", "palette.js"])
      expect(src(f)).not.toContain("toast(`Stopped ${name}`");
  });
});

describe("one function for every tree that is ended", () => {
  test("a stuck command's tree is ended by the same function, never with taskkill /T", () => {
    // Task P10.SS1.SH1.T239's `endStuck`: on Windows `processTreeEnd` runs `taskkill /T`, which
    // follows parent numbers and would take the children of a program that got a reused number.
    const stuck = readFileSync(
      join(import.meta.dir, "..", "src", "stuck.ts"),
      "utf8",
    );
    expect(stuck).not.toContain("processTreeEnd");
    const fn = stuck.slice(stuck.indexOf("export async function endStuck("));
    expect(fn.slice(0, fn.indexOf("\n}\n"))).toContain("await endTree(");
    expect(fn.slice(0, fn.indexOf("\n}\n"))).toContain(
      "await seeTree(host, p.pid)",
    );
  });
});
