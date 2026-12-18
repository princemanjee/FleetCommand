// Stray CPU check (task P17.SS3.SH1.T2): `fleetctl doctor` reads the top CPU processes on
// each connected Sector that has no active Task and flags processes burning CPU. A Sector has
// an active Task when a live terminal there carries a `fleet.task` label (herdr-core lists
// connected machines' terminals as `machine/t7`). Read only: nothing is stopped or changed.
import { setTimeout as delay } from "node:timers/promises";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Terminal } from "./herdr/types.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { windowsShellArgv } from "./windows-path.ts";

/** A process is flagged when it uses at least this much CPU (one fully used core = 100%). */
export const DEFAULT_STRAY_CPU_PERCENT = 80;

/**
 * FleetCommand's own programs run on every Sector; they are not strays. Matching is
 * case-insensitive and ignores a `.exe` suffix (Windows reports `herdr-app`, macOS and Linux
 * report the binary name from the process path or `/proc`).
 */
export const FLEET_PROCESS_NAMES = [
  "herdr-app",
  "herdr-core",
  "herdr",
  "fleetctl",
];

/** How many top CPU processes are read per Sector. */
export const TOP_CPU_LIMIT = 10;

/**
 * How long the CPU sample lasts, in milliseconds. Two seconds averages out brief spikes from
 * window drawing and command startup, so only a process burning CPU through the sample is
 * flagged while a busy loop still measures about 100% of a core.
 */
export const DEFAULT_CPU_SAMPLE_MS = 2000;

/** The longest a CPU probe command may run on a Sector, in seconds. */
export const CPU_PROBE_TIMEOUT_SECONDS = 30;

export interface CpuProcess {
  pid: number;
  name: string;
  /** CPU used over the sample, as a percentage of one core (may exceed 100). */
  cpuPercent: number;
}

export interface StrayCpuLine {
  name: string;
  ok: boolean;
  line: string;
}

export interface StrayCpuOptions {
  env?: Record<string, string | undefined>;
  /** Minimum CPU percent to flag; default {{DEFAULT_STRAY_CPU_PERCENT}}. */
  thresholdPercent?: number;
  /** Sample window in milliseconds; default {{DEFAULT_CPU_SAMPLE_MS}}. */
  sampleMs?: number;
  /** Seconds a probe command may run; default {{CPU_PROBE_TIMEOUT_SECONDS}}. */
  timeout?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** The short name shown for a process: the last path part, as ps gives full paths on macOS. */
export function processDisplayName(raw: string): string {
  const text = raw.trim();
  const base = text
    .split(/[\\/]/)
    .filter((p) => p !== "")
    .pop();
  return base !== undefined && base !== "" ? base : text;
}

/** Parse a ps TIME value: `MM:SS.cc`, `HH:MM:SS.cc`, or `DD-HH:MM:SS.cc`; seconds as a number. */
export function parseCpuTime(text: string): number | null {
  let rest = text.trim();
  if (rest === "") return null;
  let days = 0;
  const dash = rest.indexOf("-");
  if (dash >= 0) {
    const d = rest.slice(0, dash);
    if (!/^\d+$/.test(d)) return null;
    days = Number(d);
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(":");
  if (parts.length === 0 || parts.length > 3) return null;
  const multipliers = [1, 60, 3600];
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[parts.length - 1 - i] as string;
    if (!/^\d+(?:\.\d+)?$/.test(p)) return null;
    total += Number(p) * (multipliers[i] as number);
  }
  if (!Number.isFinite(total)) return null;
  return total + days * 86_400;
}

/** Parse one `ps -Ao pid=,time=,comm=` output into pid -> CPU seconds and program name. */
export function parsePsSnapshot(
  text: string,
): Map<number, { cpuSeconds: number; name: string }> {
  const out = new Map<number, { cpuSeconds: number; name: string }>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m === null) continue;
    const pid = Number(m[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const cpuSeconds = parseCpuTime(m[2] as string);
    if (cpuSeconds === null) continue;
    const name = (m[3] as string).trim();
    if (name === "") continue;
    out.set(pid, { cpuSeconds, name });
  }
  return out;
}

function sortTop(procs: CpuProcess[], limit = TOP_CPU_LIMIT): CpuProcess[] {
  return [...procs]
    .sort((a, b) => b.cpuPercent - a.cpuPercent || a.pid - b.pid)
    .slice(0, limit);
}

/** Compare two macOS `ps` snapshots and return the top CPU processes by their CPU delta. */
export function diffPsSnapshots(
  first: string,
  second: string,
  elapsedSeconds: number,
  limit = TOP_CPU_LIMIT,
): CpuProcess[] {
  if (!(elapsedSeconds > 0) || !Number.isFinite(elapsedSeconds)) return [];
  const before = parsePsSnapshot(first);
  const after = parsePsSnapshot(second);
  const out: CpuProcess[] = [];
  for (const [pid, later] of after) {
    const earlier = before.get(pid);
    if (earlier === undefined) continue;
    const delta = later.cpuSeconds - earlier.cpuSeconds;
    if (!(delta > 0)) continue;
    const cpuPercent = round1((delta / elapsedSeconds) * 100);
    if (cpuPercent <= 0) continue;
    out.push({
      pid,
      name: processDisplayName(later.name),
      cpuPercent,
    });
  }
  return sortTop(out, limit);
}

/** One `/proc/<pid>/stat` line: pid, comm between the parentheses, and CPU ticks. */
export function parseProcStat(
  line: string,
): { pid: number; name: string; ticks: number } | undefined {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open <= 0 || close <= open) return undefined;
  const pid = Number(line.slice(0, open).trim());
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const name = line.slice(open + 1, close);
  const fields = line
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  // After the command name, fields[0] is state (field 3): utime is field 14 (index 11), stime 15 (12).
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return undefined;
  return { pid, name, ticks: utime + stime };
}

/** The shell line Linux Sectors run: two /proc snapshots a sample window apart, marked E1/E2. */
export function linuxCpuProbeScript(sampleMs = DEFAULT_CPU_SAMPLE_MS): string {
  const seconds = Math.max(0.05, sampleMs / 1000).toFixed(3);
  return [
    "cat /proc/[0-9]*/stat",
    'read up rest < /proc/uptime; echo "E1 $up"',
    `sleep ${seconds}`,
    "cat /proc/[0-9]*/stat",
    'read up rest < /proc/uptime; echo "E2 $up"',
  ].join("; ");
}

/**
 * Parse the Linux probe output into the top CPU processes. CPU% = (ticks delta / 100) /
 * (uptime delta) * 100 = ticks delta / uptime delta, since /proc CPU ticks are 100 per second.
 */
export function parseLinuxCpuOutput(
  text: string,
  limit = TOP_CPU_LIMIT,
): CpuProcess[] {
  const before = new Map<number, { name: string; ticks: number }>();
  const after = new Map<number, { name: string; ticks: number }>();
  let snapshot = 1;
  let t1: number | undefined;
  let t2: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const mark = /^E([12])\s+(\d+(?:\.\d+)?)$/.exec(line);
    if (mark !== null) {
      if (mark[1] === "1") {
        t1 = Number(mark[2]);
        snapshot = 2;
      } else {
        t2 = Number(mark[2]);
        snapshot = 3;
      }
      continue;
    }
    const stat = parseProcStat(line);
    if (stat === undefined) continue;
    if (snapshot === 1) before.set(stat.pid, stat);
    else if (snapshot === 2) after.set(stat.pid, stat);
  }
  if (t1 === undefined || t2 === undefined) return [];
  const elapsed = t2 - t1;
  if (!(elapsed > 0)) return [];
  const out: CpuProcess[] = [];
  for (const [pid, later] of after) {
    const earlier = before.get(pid);
    if (earlier === undefined) continue;
    const ticks = later.ticks - earlier.ticks;
    if (!(ticks > 0)) continue;
    const cpuPercent = round1(ticks / elapsed);
    if (cpuPercent <= 0) continue;
    out.push({
      pid,
      name: processDisplayName(later.name),
      cpuPercent,
    });
  }
  return sortTop(out, limit);
}

/** The PowerShell script Windows Sectors run: two Get-Process samples and a CPU% per process. */
export function windowsCpuProbeScript(
  sampleMs = DEFAULT_CPU_SAMPLE_MS,
): string {
  const wait = Math.max(50, Math.round(sampleMs));
  return [
    "$sw = [System.Diagnostics.Stopwatch]::StartNew();",
    "$prev = @{};",
    "foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {",
    "  $c = 0.0;",
    "  try { $v = $p.CPU; if ($null -ne $v) { $c = [double]$v } } catch { $c = 0.0 };",
    "  $prev[[int]$p.Id] = $c",
    "};",
    `Start-Sleep -Milliseconds ${wait};`,
    "$elapsed = $sw.Elapsed.TotalSeconds;",
    "$rows = @();",
    "foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {",
    "  $key = 0;",
    "  try { $key = [int]$p.Id } catch { continue };",
    "  if ($key -eq $PID) { continue };",
    "  if (-not $prev.ContainsKey($key)) { continue };",
    "  $c = 0.0;",
    "  try { $v = $p.CPU; if ($null -ne $v) { $c = [double]$v } } catch { $c = 0.0 };",
    "  $d = $c - [double]$prev[$key];",
    "  if ($d -le 0) { continue };",
    "  $pct = if ($elapsed -gt 0) { [math]::Round(($d / $elapsed) * 100, 1) } else { 0.0 };",
    "  if ($pct -le 0) { continue };",
    "  $n = '';",
    "  try { $n = [string]$p.ProcessName } catch { $n = '' };",
    "  $rows += [pscustomobject]@{ pid = $key; cpu = $pct; name = $n }",
    "};",
    `$top = @($rows | Sort-Object cpu -Descending | Select-Object -First ${TOP_CPU_LIMIT});`,
    "foreach ($r in $top) {",
    "  $cpu = ([double]$r.cpu).ToString([System.Globalization.CultureInfo]::InvariantCulture);",
    '  [Console]::Out.WriteLine([string]$r.pid + "`t" + $cpu + "`t" + [string]$r.name)',
    "}",
  ].join(" ");
}

/** Parse the Windows probe's `pid<TAB>cpu<TAB>name` lines. */
export function parseWindowsCpuLines(
  text: string,
  limit = TOP_CPU_LIMIT,
): CpuProcess[] {
  const out: CpuProcess[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    const parts = raw.split("\t");
    if (parts.length < 3) continue;
    const pid = Number((parts[0] as string).trim());
    const cpuPercent = Number((parts[1] as string).trim());
    const name = parts.slice(2).join("\t").trim();
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!Number.isFinite(cpuPercent) || cpuPercent <= 0) continue;
    if (name === "") continue;
    out.push({
      pid,
      name: processDisplayName(name),
      cpuPercent: round1(cpuPercent),
    });
  }
  return sortTop(out, limit);
}

/** The machines that have an active Task: a live terminal carrying a `fleet.task` label. */
export function activeTaskMachines(
  terminals: readonly Terminal[],
): Set<string> {
  const active = new Set<string>();
  for (const t of terminals) {
    if (t.state === "finished") continue;
    const task = t.labels?.["fleet.task"];
    if (typeof task !== "string" || task.trim() === "") continue;
    const address = String(t.address ?? "");
    const slash = address.indexOf("/");
    if (slash > 0) active.add(address.slice(0, slash));
  }
  return active;
}

/** Whether a process is one of FleetCommand's own background programs. */
export function isFleetProcess(name: string): boolean {
  const base = processDisplayName(name)
    .toLowerCase()
    .replace(/\.exe$/, "");
  return FLEET_PROCESS_NAMES.includes(base) || base.startsWith("fleetctl-");
}

/** The processes at or above the threshold, busiest first; FleetCommand's own are left out. */
export function flaggedProcesses(
  procs: readonly CpuProcess[],
  thresholdPercent = DEFAULT_STRAY_CPU_PERCENT,
): CpuProcess[] {
  return [...procs]
    .filter((p) => p.cpuPercent >= thresholdPercent && !isFleetProcess(p.name))
    .sort((a, b) => b.cpuPercent - a.cpuPercent || a.pid - b.pid);
}

function formatPercent(n: number): string {
  return n.toFixed(1);
}

/** The doctor line for one Sector with stray CPU processes. */
export function strayCpuFlagLine(
  sector: string,
  flagged: readonly CpuProcess[],
  maxShown = 5,
): StrayCpuLine {
  const shown = flagged
    .slice(0, maxShown)
    .map((p) => `${p.name} (pid ${p.pid}) at ${formatPercent(p.cpuPercent)}%`);
  const more =
    flagged.length > maxShown ? ` and ${flagged.length - maxShown} more` : "";
  return {
    name: `stray CPU (${sector})`,
    ok: false,
    line: `sector ${sector}: stray CPU with no active Task: ${shown.join(", ")}${more}`,
  };
}

async function sectorPlatform(
  client: HcClient,
  machine: string,
  env: Record<string, string | undefined>,
): Promise<"linux" | "darwin" | "win32"> {
  const program = await fleetctlOn(client, machine, remoteProgram(env));
  const r = await execOnSector(client, [program, "sector", "here", "--json"], {
    on: machine,
    timeout: CPU_PROBE_TIMEOUT_SECONDS,
  });
  if (r.timedOut) throw new Error("fleetctl sector here timed out");
  if (r.code !== 0)
    throw new Error(`fleetctl sector here exited ${r.code ?? "abnormally"}`);
  const text = Buffer.from(r.stdout).toString("utf8").trim();
  let parsed: { os?: unknown };
  try {
    parsed = JSON.parse(text) as { os?: unknown };
  } catch {
    throw new Error(
      "fleetctl sector here gave no answer the CPU check can read",
    );
  }
  const os = typeof parsed.os === "string" ? parsed.os.toLowerCase() : "";
  if (os === "linux") return "linux";
  if (os === "darwin" || os === "macos") return "darwin";
  if (os === "win32" || os === "windows") return "win32";
  throw new Error(
    `fleetctl sector here names an unknown OS (${String(parsed.os ?? "")})`,
  );
}

function firstLine(text: string): string {
  return text.split(/\r?\n/)[0]?.trim() ?? "";
}

/** Read the top CPU processes on one Sector, measured over the sample window. */
export async function sampleSectorCpu(
  client: HcClient,
  machine: string,
  platform: "linux" | "darwin" | "win32",
  o: StrayCpuOptions = {},
): Promise<CpuProcess[]> {
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => delay(ms));
  const sampleMs = o.sampleMs ?? DEFAULT_CPU_SAMPLE_MS;
  const timeout = o.timeout ?? CPU_PROBE_TIMEOUT_SECONDS;
  const run = async (argv: string[]): Promise<string> => {
    const r = await execOnSector(client, argv, { on: machine, timeout });
    if (r.timedOut) throw new Error(`it timed out after ${timeout} s`);
    if (r.code !== 0) {
      const err = firstLine(Buffer.from(r.stderr).toString("utf8"));
      throw new Error(
        err === ""
          ? `it exited ${r.code ?? "abnormally"}`
          : `it exited ${r.code ?? "abnormally"}: ${err}`,
      );
    }
    return Buffer.from(r.stdout).toString("utf8");
  };

  if (platform === "linux") {
    return parseLinuxCpuOutput(
      await run(["sh", "-c", linuxCpuProbeScript(sampleMs)]),
    );
  }
  if (platform === "win32") {
    return parseWindowsCpuLines(
      await run(windowsShellArgv(windowsCpuProbeScript(sampleMs))),
    );
  }
  // macOS: two ps readings with a pause between; ps TIME has centisecond precision there.
  const s1 = now();
  const first = await run(["ps", "-Ao", "pid=,time=,comm="]);
  const e1 = now();
  await sleep(sampleMs);
  const s2 = now();
  const second = await run(["ps", "-Ao", "pid=,time=,comm="]);
  const e2 = now();
  const elapsed = (s2 + e2 - (s1 + e1)) / 2000;
  return diffPsSnapshots(first, second, elapsed);
}

/**
 * Doctor's stray CPU lines: one line per Sector with a process burning CPU and no active
 * Task, and one line per connected idle Sector whose CPU could not be read. Sectors with an
 * active Task are not checked and not flagged.
 */
export async function strayCpuLines(
  client: HcClient,
  o: StrayCpuOptions = {},
): Promise<StrayCpuLine[]> {
  const env = o.env ?? process.env;
  const threshold = o.thresholdPercent ?? DEFAULT_STRAY_CPU_PERCENT;
  const { machines } = await listSectors(client);
  const { terminals } = await client.call("terminal.list", {});
  const active = activeTaskMachines(terminals);
  const groups = await Promise.all(
    machines.map(async (m): Promise<StrayCpuLine[]> => {
      if (m.temporary === true) return [];
      if (String(m.state) === "through") return [];
      if (m.state !== "connected") return [];
      if (active.has(m.name)) return [];
      try {
        const platform = await sectorPlatform(client, m.name, env);
        const procs = await sampleSectorCpu(client, m.name, platform, o);
        const hot = flaggedProcesses(procs, threshold);
        if (hot.length === 0) return [];
        return [strayCpuFlagLine(m.name, hot)];
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        return [
          {
            name: `stray CPU (${m.name})`,
            ok: false,
            line: `sector ${m.name}: stray CPU not checked, ${why}`,
          },
        ];
      }
    }),
  );
  return groups.flat();
}
