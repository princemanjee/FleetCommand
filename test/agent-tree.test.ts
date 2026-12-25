// Task P30.SS2.SH5.T5 (ticket W5): closing an agent ends everything it started, and nothing else.
// The rules run against a made-up machine; one test runs a real tree of programs on this machine
// (the same on Windows, macOS and Linux) and ends it the way a closed agent's tree is ended.
// bun test test/agent-tree.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgent } from "../src/adapters.ts";
import {
  endTree,
  localTreeHost,
  parseProcessList,
  remoteTreeHost,
  seeTree,
  stopTerminal,
  type TreeHost,
} from "../src/agent-tree.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { processAlive, processEnd } from "../src/proc.ts";

const modDir = join(import.meta.dir, "..", "mods", "fleet-view");

setDefaultTimeout(60_000);

interface Row {
  ppid: number;
  started: string;
}

/** A made-up machine: its processes, and what was ended on it. */
function machine(rows: Record<number, Row>, o: { stale?: boolean } = {}) {
  const table = new Map(Object.entries(rows).map(([k, v]) => [Number(k), v]));
  const ended: number[] = [];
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
    end: async (pids) => {
      for (const pid of pids) {
        ended.push(pid);
        table.delete(pid);
      }
    },
  };
  return { host, table, ended };
}

const fast = { waitMs: 0 };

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
    const ended = await endTree(m.host, seen, fast);
    expect(ended).toEqual([102]);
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
    expect(await endTree(m.host, seen, fast)).toEqual([]);
    expect(m.ended).toEqual([]);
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
    const ended = await endTree(m.host, seen, fast);
    expect(ended.sort()).toEqual([101, 150, 151]);
  });

  test("looks again, so a process that outlived the first ending, and what it started meanwhile, go too", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
    });
    const seen = (await seeTree(m.host, 100)) ?? [];
    const end = m.host.end;
    let first = true;
    m.host.end = async (pids) => {
      // The first time 101 is not ended, and it starts one more.
      await end(first ? pids.filter((x) => x !== 101) : pids);
      if (first) m.table.set(160, { ppid: 101, started: "g" });
      first = false;
    };
    await endTree(m.host, seen, fast);
    expect([...m.table.keys()]).toEqual([]);
    expect(m.ended.sort()).toEqual([100, 101, 160]);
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
    expect(await endTree(m.host, seen, fast)).toEqual([103]);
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
    expect((await endTree(m.host, seen, fast)).sort()).toEqual([100, 101]);
    expect([...m.table.keys()].sort()).toEqual([900, 901]);
  });

  test("stops when the machine cannot be looked at", async () => {
    const m = machine({ 100: { ppid: 1, started: "b" } });
    const seen = (await seeTree(m.host, 100)) ?? [];
    m.host.parents = async () => undefined;
    expect(await endTree(m.host, seen, fast)).toEqual([]);
    expect(m.ended).toEqual([]);
  });
});

describe("another machine's processes", () => {
  test("a ps listing and a Windows listing are read alike", () => {
    const ps = [
      "  100     1 S    Fri Dec 25 10:00:01 2026",
      "  101   100 S+   Fri Dec 25 10:00:02 2026",
      "  102   101 Z    Fri Dec 25 10:00:03 2026",
      "garbage",
    ].join("\n");
    expect([...parseProcessList(ps, false)]).toEqual([
      [100, { ppid: 1, started: "Fri Dec 25 10:00:01 2026" }],
      [101, { ppid: 100, started: "Fri Dec 25 10:00:02 2026" }],
    ]);
    const win = "4 0 133800000000000000\r\n100 4 133800000010000000\r\n\r\n";
    expect([...parseProcessList(win, true)]).toEqual([
      [4, { ppid: 0, started: "133800000000000000" }],
      [100, { ppid: 4, started: "133800000010000000" }],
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
    return { client, calls };
  }

  test("a Mac is asked with ps and told with kill, on that machine", async () => {
    const f = far(
      [
        "100 1 S Fri Dec 25 10:00:01 2026",
        "101 100 S Fri Dec 25 10:00:02 2026",
        "200 1 S Fri Dec 25 10:00:02 2026",
      ].join("\n"),
    );
    const host = remoteTreeHost(f.client, "mac", false);
    const seen = (await seeTree(host, 100)) ?? [];
    expect(seen.map((s) => s.pid)).toEqual([100, 101]);
    await endTree(host, seen, { passes: 1 });
    expect(f.calls.every((c) => c.on === "mac")).toBe(true);
    expect(f.calls.at(-1)?.argv).toEqual(["kill", "-9", "100", "101"]);
  });

  test("a Windows machine is told to end each process alone, never with /T", async () => {
    const f = far("4 0 1000\n100 4 2000\n101 100 2100\n900 100 500\n");
    const host = remoteTreeHost(f.client, "rog", true);
    const seen = (await seeTree(host, 100)) ?? [];
    await endTree(host, seen, { passes: 1 });
    expect(f.calls.at(-1)?.argv).toEqual([
      "taskkill",
      "/F",
      "/PID",
      "100",
      "/PID",
      "101",
    ]);
  });
});

describe("stopping a terminal", () => {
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

  function core(t: Terminal, onKill: () => void = () => {}) {
    const did: string[] = [];
    const client = {
      call: (async (method: string) => {
        did.push(method);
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

  test("notes the tree first, ends the terminal, then ends what is left", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      101: { ppid: 100, started: "c" },
      102: { ppid: 101, started: "d" },
      200: { ppid: 1, started: "b" },
    });
    // The core ends the program and its shell; the test run stays.
    const c = core(term(), () => {
      m.table.delete(100);
      m.table.delete(101);
    });
    const after = await stopTerminal(c.client, "t1", {
      host: () => m.host,
      end: fast,
    });
    expect(after.state).toBe("finished");
    expect(c.did).toEqual(["terminal.get", "terminal.kill"]);
    expect(m.ended).toEqual([102]);
    expect([...m.table.keys()]).toEqual([200]);
  });

  test("closeAgent does the same and removes the terminal", async () => {
    const m = machine({
      100: { ppid: 1, started: "b" },
      102: { ppid: 100, started: "d" },
    });
    const c = core(term(), () => m.table.delete(100));
    await closeAgent(c.client, "t1", { host: () => m.host, end: fast });
    expect(c.did).toEqual(["terminal.get", "terminal.kill", "terminal.rm"]);
    expect(m.ended).toEqual([102]);
  });

  test("a finished terminal, or one with no program number, ends no process", async () => {
    for (const t of [term({ state: "finished" }), term({ pid: null })]) {
      const m = machine({ 100: { ppid: 1, started: "b" } });
      const c = core(t);
      await stopTerminal(c.client, "t1", { host: () => m.host, end: fast });
      expect(m.ended).toEqual([]);
      expect(c.did).toContain("terminal.kill");
    }
  });

  test("the terminal is ended even when its machine cannot be looked at", async () => {
    const c = core(term());
    const after = await stopTerminal(c.client, "t1", {
      host: () => {
        throw new Error("no such machine");
      },
    });
    expect(after.state).toBe("finished");
  });

  test("in the tests no real machine is looked at, whatever number a made-up terminal says", async () => {
    // test/preload.ts: without a host of its own, closing reaches no machine at all.
    const c = core(term({ pid: process.pid }));
    await closeAgent(c.client, "t1");
    expect(processAlive(process.pid)).toBe(true);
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
  async function until(what: () => boolean, ms = 20_000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (what()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return what();
  }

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

    // What the core does: the program itself is ended. The rest of its tree is still running.
    processEnd(agent.pid as number, { alone: true });
    expect(await until(() => !processAlive(agent.pid as number))).toBe(true);
    // (On Windows the runtime takes its ordinary children with it; the one started apart stays.)
    const left = pidsIn(mine).filter(processAlive);
    expect(left.length).toBeGreaterThanOrEqual(1);

    const ended = await endTree(host, seen);
    expect(left.every((x) => ended.includes(x))).toBe(true);
    expect(ended.every((x) => noted.has(x))).toBe(true);
    expect(await until(() => pidsIn(mine).every((x) => !processAlive(x)))).toBe(
      true,
    );
    // The neighbour's four, and this test run itself, are untouched.
    expect(pidsIn(other).filter(processAlive).length).toBe(4);
    expect(neighbour.exitCode).toBeNull();
  });
});

describe("FleetView's Stop (source)", () => {
  const src = (f: string) => readFileSync(join(modDir, f), "utf8");

  test("no control ends a terminal alone: every one goes through stopTree", () => {
    for (const f of [
      "actions.js",
      "agentsview.js",
      "palette.js",
      "workspace.js",
    ])
      expect(src(f)).not.toContain('"terminal.kill"');
    const lib = src("lib.js");
    expect(lib.split('"terminal.kill"').length - 1).toBe(1);
    const fn = lib.slice(
      lib.indexOf("export function stopTree(address)"),
      lib.indexOf("export function stopTreeSaid("),
    );
    expect(fn).toContain('["agent", "stop", addr]');
    // An older fleetctl has no `agent stop`: the terminal is then ended the old way.
    expect(fn).toContain('run("terminal.kill", { terminal: addr })');
  });

  test("an agent with no terminal named is never called stopped", () => {
    // Seen in the window on 25 Dec: "terminal.kill failed" under a toast that said "Stopped".
    const lib = src("lib.js");
    const fn = lib.slice(
      lib.indexOf("export function stopTree(address)"),
      lib.indexOf("export function stopTreeSaid("),
    );
    const refusal = fn.indexOf('addr.startsWith("live:")');
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(fn.indexOf('["agent", "stop", addr]'));
    expect(fn).toContain("nothing was stopped");
    // The Stop buttons that show no message of their own still say a failure.
    expect(src("workspace.js")).toContain("stopTreeSaid(live.address, name)");
    expect(src("agentsview.js")).toContain(
      "stopTreeSaid(live.address, a.name)",
    );
  });

  test("a check can press Stop in the real window", () => {
    expect(src("palette.js")).toContain("/^agent-stop[:=]([^/]+)\\/(.+)$/");
  });
});
