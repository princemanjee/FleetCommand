// P17.SS3.SH1.T2: doctor's stray CPU check reads the top CPU processes on every connected
// Sector with no active Task and flags ones burning CPU, on Linux, macOS and Windows.
import { describe, expect, test } from "bun:test";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  activeTaskMachines,
  DEFAULT_STRAY_CPU_PERCENT,
  diffPsSnapshots,
  flaggedProcesses,
  linuxCpuProbeScript,
  parseCpuTime,
  parseLinuxCpuOutput,
  parseProcStat,
  parsePsSnapshot,
  parseWindowsCpuLines,
  strayCpuFlagLine,
  strayCpuLines,
  windowsCpuProbeScript,
  type CpuProcess,
} from "../src/stray-cpu.ts";
import { windowsShellArgv } from "../src/windows-path.ts";

/** One `/proc/<pid>/stat` line with the fields the probe reads. */
function statLine(pid: number, name: string, utime: number, stime = 0): string {
  return `${pid} (${name}) S 0 1 1 0 -1 4194560 0 0 0 0 ${utime} ${stime}`;
}

interface Machine {
  name: string;
  os?: string;
  state?: string;
  temporary?: boolean;
}

interface ExecReply {
  code?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
}

interface FakeCoreOptions {
  machines: Machine[];
  terminals?: Partial<Terminal>[];
  onProbe: (machine: Machine, argv: string[]) => ExecReply;
}

function fakeCore(o: FakeCoreOptions) {
  const execs: { on: string; argv: string[] }[] = [];
  const request = async (method: string, params?: unknown) => {
    if (method === "machine.list")
      return {
        machines: o.machines.map((m) => ({
          name: m.name,
          state: m.state ?? "connected",
          target: `user@${m.name}`,
          ...(m.temporary === true ? { temporary: true } : {}),
        })),
      };
    if (method === "terminal.list")
      return { hidden_finished: 0, machines: [], terminals: o.terminals ?? [] };
    const p = params as { on: string; argv: string[] };
    execs.push({ on: p.on, argv: p.argv });
    const m = o.machines.find((x) => x.name === p.on) as Machine;
    let reply: ExecReply;
    if (p.argv[1] === "--version")
      reply = { stdout: "0.10.3 (aaaaaaa 2026-12-18)" };
    else if (p.argv[1] === "sector")
      reply = { stdout: JSON.stringify({ name: m.name, os: m.os }) };
    else reply = o.onProbe(m, p.argv);
    if (reply.timedOut === true)
      return {
        code: null,
        stdout: "",
        stderr: "",
        timed_out: true,
        ms: 1,
      };
    return {
      code: reply.code ?? 0,
      signal: null,
      ms: 1,
      stdout: Buffer.from(reply.stdout ?? "").toString("base64"),
      stderr: Buffer.from(reply.stderr ?? "").toString("base64"),
      timed_out: false,
      truncated: false,
    };
  };
  const session = { request, close: () => {} } as unknown as HcSession;
  return { execs, client: createHcClient(session) };
}

function busyLinuxOutput(pid = 4242, name = "spinner"): string {
  return [
    statLine(pid, name, 100, 0),
    statLine(1, "init", 10, 5),
    "E1 1000.00",
    statLine(pid, name, 151, 0),
    statLine(1, "init", 10, 5),
    statLine(9999, "newborn", 80, 0),
    "E2 1000.50",
  ].join("\n");
}

describe("reading processes on each platform", () => {
  test("parseCpuTime reads ps TIME forms on macOS", () => {
    expect(parseCpuTime("0:00.50")).toBeCloseTo(0.5, 5);
    expect(parseCpuTime("533:28.70")).toBeCloseTo(533 * 60 + 28.7, 5);
    expect(parseCpuTime("1-02:03:04.50")).toBeCloseTo(
      86_400 + 2 * 3600 + 3 * 60 + 4.5,
      5,
    );
    expect(parseCpuTime("bad")).toBeNull();
    expect(parseCpuTime("")).toBeNull();
  });

  test("parseProcStat reads the CPU ticks and the name with spaces", () => {
    expect(parseProcStat(statLine(42, "Web Content (x)", 12, 4))).toEqual({
      pid: 42,
      name: "Web Content (x)",
      ticks: 16,
    });
    expect(parseProcStat("not a stat line")).toBeUndefined();
  });

  test("Linux: a busy loop is the top process and measured as a percent of one core", () => {
    const procs = parseLinuxCpuOutput(busyLinuxOutput());
    expect(procs).toEqual([{ pid: 4242, name: "spinner", cpuPercent: 102 }]);
  });

  test("Linux: the probe script takes two /proc snapshots around a pause", () => {
    const script = linuxCpuProbeScript(250);
    expect(script).toContain("cat /proc/[0-9]*/stat");
    expect(script).toContain("/proc/uptime");
    expect(script).toContain("sleep 0.250");
  });

  test("macOS: two ps snapshots give the CPU delta of a process", () => {
    const first = [
      "  77   0:00.00 /usr/local/bin/busy-loop",
      " 483  17:08.63 /System/Library/CoreServices/fseventsd",
      " 501   0:00.10 /bin/gone",
    ].join("\n");
    const second = [
      "  77   0:00.50 /usr/local/bin/busy-loop",
      " 483  17:08.73 /System/Library/CoreServices/fseventsd",
      " 502   0:00.00 /bin/new",
    ].join("\n");
    expect(parsePsSnapshot(first).get(77)).toEqual({
      cpuSeconds: 0,
      name: "/usr/local/bin/busy-loop",
    });
    expect(diffPsSnapshots(first, second, 0.5)).toEqual([
      { pid: 77, name: "busy-loop", cpuPercent: 100 },
      { pid: 483, name: "fseventsd", cpuPercent: 20 },
    ]);
  });

  test("Windows: the probe prints pid, percent and name per sample and they parse", () => {
    const script = windowsCpuProbeScript(250);
    expect(script).toContain("Get-Process");
    expect(script).toContain("Start-Sleep -Milliseconds 250");
    expect(script).toContain("InvariantCulture");
    expect(windowsShellArgv(script).slice(0, 2)).toEqual([
      "powershell",
      "-NoProfile",
    ]);
    const lines = [
      "\ufeff100\t1.5\tIdle",
      "4242\t97.5\tbusy loop",
      "77\t40.0\tmysqld.exe",
      "",
      "garbage line",
    ].join("\r\n");
    expect(parseWindowsCpuLines(lines)).toEqual([
      { pid: 4242, name: "busy loop", cpuPercent: 97.5 },
      { pid: 77, name: "mysqld.exe", cpuPercent: 40 },
      { pid: 100, name: "Idle", cpuPercent: 1.5 },
    ]);
    expect(parseWindowsCpuLines("\ufeff100\t1.5\tIdle")).toEqual([
      { pid: 100, name: "Idle", cpuPercent: 1.5 },
    ]);
    expect(parseWindowsCpuLines("100 1.5 Idle")).toEqual([]);
  });

  test("only processes at or above the threshold are flagged", () => {
    const procs: CpuProcess[] = [
      { pid: 1, name: "below", cpuPercent: DEFAULT_STRAY_CPU_PERCENT - 0.1 },
      { pid: 2, name: "at", cpuPercent: DEFAULT_STRAY_CPU_PERCENT },
      { pid: 3, name: "above", cpuPercent: 190.5 },
    ];
    expect(flaggedProcesses(procs).map((p) => p.pid)).toEqual([3, 2]);
    expect(flaggedProcesses(procs, 20).map((p) => p.pid)).toEqual([3, 2, 1]);
  });

  test("FleetCommand's own programs are not strays", () => {
    const procs: CpuProcess[] = [
      { pid: 1, name: "herdr-app", cpuPercent: 102 },
      { pid: 2, name: "HERDR-CORE.EXE", cpuPercent: 100 },
      { pid: 3, name: "fleetctl", cpuPercent: 190 },
      { pid: 5, name: "fleetctl-windows-x64", cpuPercent: 150 },
      {
        pid: 6,
        name: "/Applications/Herdr.app/Contents/MacOS/Herdr",
        cpuPercent: 140,
      },
      { pid: 4, name: "busy-loop", cpuPercent: 100 },
    ];
    expect(flaggedProcesses(procs).map((p) => p.pid)).toEqual([4]);
  });

  test("the doctor line names the Sector and each busy process, capped at five", () => {
    const procs: CpuProcess[] = Array.from({ length: 6 }, (_, i) => ({
      pid: 100 + i,
      name: `loop${i}`,
      cpuPercent: 100 - i,
    }));
    const line = strayCpuFlagLine("fc-ubuntu", procs);
    expect(line).toEqual({
      name: "stray CPU (fc-ubuntu)",
      ok: false,
      line: "sector fc-ubuntu: stray CPU with no active Task: loop0 (pid 100) at 100.0%, loop1 (pid 101) at 99.0%, loop2 (pid 102) at 98.0%, loop3 (pid 103) at 97.0%, loop4 (pid 104) at 96.0% and 1 more",
    });
  });
});

describe("which Sectors have an active Task", () => {
  const terminal = (over: Partial<Terminal> & { address: string }): Terminal =>
    ({
      argv: [],
      cols: 80,
      created_ms: 0,
      cwd: "/",
      labels: {},
      state: "live",
      ...over,
    }) as Terminal;

  test("a live terminal with a fleet.task label marks its machine active", () => {
    const set = activeTaskMachines([
      terminal({
        address: "rog/t7",
        labels: { "fleet.task": "P17.SS3.SH1.T2" },
      }),
      terminal({
        address: "rog/t8",
        labels: { "fleet.task": "P17.SS3.SH1.T2" },
        state: "finished",
      }),
      terminal({
        address: "t9",
        labels: { "fleet.task": "P1" },
      }),
      terminal({
        address: "prince-desktop/t3",
        labels: { "fleet.class": "codex" },
      }),
    ]);
    expect([...set]).toEqual(["rog"]);
  });
});

describe("stray CPU doctor lines", () => {
  test("flags a busy loop on an idle Linux Sector", async () => {
    const c = fakeCore({
      machines: [{ name: "fc-ubuntu", os: "Linux" }],
      onProbe: () => ({ stdout: busyLinuxOutput() }),
    });
    const lines = await strayCpuLines(c.client, { env: {}, sampleMs: 500 });
    expect(lines).toEqual([
      {
        name: "stray CPU (fc-ubuntu)",
        ok: false,
        line: "sector fc-ubuntu: stray CPU with no active Task: spinner (pid 4242) at 102.0%",
      },
    ]);
    expect(
      c.execs.some((e) => e.on === "fc-ubuntu" && e.argv[0] === "sh"),
    ).toBe(true);
  });

  test("does not flag a Sector with an active Task, but flags an idle one beside it", async () => {
    const c = fakeCore({
      machines: [
        { name: "fc-ubuntu", os: "Linux" },
        { name: "fc-debian", os: "Linux" },
      ],
      terminals: [
        {
          address: "fc-ubuntu/t7",
          labels: { "fleet.task": "P17.SS3.SH1.T2" },
          state: "live",
        },
      ],
      onProbe: (m) => ({
        stdout: busyLinuxOutput(m.name === "fc-ubuntu" ? 1111 : 2222, "loop"),
      }),
    });
    const lines = await strayCpuLines(c.client, { env: {}, sampleMs: 500 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.name).toBe("stray CPU (fc-debian)");
    expect(lines[0]?.line).toContain("sector fc-debian:");
    expect(lines[0]?.line).toContain("loop (pid 2222) at 102.0%");
    expect(c.execs.some((e) => e.on === "fc-ubuntu")).toBe(false);
    expect(c.execs.some((e) => e.on === "fc-debian")).toBe(true);
  });

  test("flags a busy loop on a Windows Sector with PowerShell", async () => {
    const c = fakeCore({
      machines: [{ name: "rog", os: "Windows" }],
      onProbe: () => ({
        stdout: "4242\t98.4\tbusy-loop\r\n100\t2.0\tIdle\r\n",
      }),
    });
    const lines = await strayCpuLines(c.client, { env: {}, sampleMs: 500 });
    expect(lines).toEqual([
      {
        name: "stray CPU (rog)",
        ok: false,
        line: "sector rog: stray CPU with no active Task: busy-loop (pid 4242) at 98.4%",
      },
    ]);
    const probe = c.execs.find((e) => e.argv[0] === "powershell");
    expect(probe?.on).toBe("rog");
    expect(probe?.argv.at(-1)).toContain("Get-Process");
  });

  test("flags a busy loop on a macOS Sector from two ps readings", async () => {
    let psCalls = 0;
    const c = fakeCore({
      machines: [{ name: "prince-desktop", os: "macOS" }],
      onProbe: (m, argv) => {
        if (m.name !== "prince-desktop" || argv[0] !== "ps")
          return { code: 1, stderr: "unexpected probe" };
        psCalls++;
        return {
          stdout:
            psCalls === 1
              ? "  77   0:00.00 /usr/local/bin/busy-loop\n 483 17:08.63 /usr/libexec/fseventsd\n"
              : "  77   0:00.50 /usr/local/bin/busy-loop\n 483 17:08.73 /usr/libexec/fseventsd\n",
        };
      },
    });
    const times = [1000, 1000, 1500, 1500];
    let at = 0;
    const slept: number[] = [];
    const lines = await strayCpuLines(c.client, {
      env: {},
      sampleMs: 500,
      now: () => times[at++] as number,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(lines).toEqual([
      {
        name: "stray CPU (prince-desktop)",
        ok: false,
        line: "sector prince-desktop: stray CPU with no active Task: busy-loop (pid 77) at 100.0%",
      },
    ]);
    expect(psCalls).toBe(2);
    expect(slept).toEqual([500]);
  });

  test("an idle Sector with no busy process gives no line", async () => {
    const c = fakeCore({
      machines: [{ name: "fc-ubuntu", os: "Linux" }],
      onProbe: () => ({
        stdout: [
          statLine(211, "herdr-app", 100),
          "E1 1000.00",
          statLine(211, "herdr-app", 105),
          "E2 1000.50",
        ].join("\n"),
      }),
    });
    expect(await strayCpuLines(c.client, { env: {}, sampleMs: 500 })).toEqual(
      [],
    );
  });

  test("a connected Sector whose CPU cannot be read says so and stays information", async () => {
    const c = fakeCore({
      machines: [{ name: "fc-ubuntu", os: "Linux" }],
      onProbe: () => ({ code: 127, stderr: "sh: 1: probe failed\n" }),
    });
    const lines = await strayCpuLines(c.client, { env: {} });
    expect(lines).toEqual([
      {
        name: "stray CPU (fc-ubuntu)",
        ok: false,
        line: "sector fc-ubuntu: stray CPU not checked, it exited 127: sh: 1: probe failed",
      },
    ]);
  });

  test("unreachable and temporary Sectors are not probed", async () => {
    const c = fakeCore({
      machines: [
        { name: "gone", os: "Linux", state: "unreachable" },
        { name: "sandbox", os: "Linux", temporary: true },
      ],
      onProbe: () => ({ stdout: busyLinuxOutput() }),
    });
    expect(await strayCpuLines(c.client, { env: {} })).toEqual([]);
    expect(c.execs).toEqual([]);
  });
});
