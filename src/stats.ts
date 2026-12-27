// Sector statistics (plan task 70): processor, memory and disk of this machine through
// portable Node calls, with no PowerShell or WMI. Only macOS needs a program, vm_stat, for its free memory.
import { execFile } from "node:child_process";
import { statfsSync } from "node:fs";
import {
  arch,
  cpus,
  freemem,
  hostname,
  loadavg,
  platform,
  release,
  totalmem,
  uptime,
} from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export interface SectorStats {
  host: string;
  platform: string;
  release: string;
  arch: string;
  uptimeSeconds: number;
  cpu: {
    model: string;
    cores: number;
    /** Busy share of all cores over the sample window, 0 to 100. */
    usagePercent: number;
    /** 1, 5 and 15 minute load; always 0 on Windows, which has no load average. */
    loadAverage: [number, number, number];
  };
  memory: {
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usedPercent: number;
  };
  disk: {
    path: string;
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usedPercent: number;
  } | null;
}

function cpuTimes(): { busy: number; total: number } {
  let busy = 0;
  let total = 0;
  for (const c of cpus()) {
    const t = c.times;
    const all = t.user + t.nice + t.sys + t.idle + t.irq;
    total += all;
    busy += all - t.idle;
  }
  return { busy, total };
}

const pct = (a: number, b: number) =>
  b <= 0 ? 0 : Math.round((a / b) * 1000) / 10;

/** Free + inactive + speculative pages of a `vm_stat` answer in bytes, as `freeGbHere` in src/director.ts counts them. */
export function vmStatFree(out: string): number | undefined {
  const size = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 16384);
  const pages = (name: string) =>
    Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
  const free = pages("free") + pages("inactive") + pages("speculative");
  return free > 0 ? free * size : undefined;
}

const readVmStat = async () =>
  (await promisify(execFile)("vm_stat", { timeout: 10_000 })).stdout;

/**
 * Memory this machine can still give, in bytes. On macOS freemem() counts only the pages nothing uses, which is near
 * zero on a healthy Mac, so vm_stat is read there (about 3 ms; the watcher samples every 15 s). On Linux freemem() is
 * MemAvailable already.
 */
export async function availableMemory(
  os: NodeJS.Platform = platform(),
  vmStat: () => Promise<string> = readVmStat,
): Promise<number> {
  if (os !== "darwin") return freemem();
  const out = await vmStat().catch(() => "");
  return vmStatFree(out) ?? freemem();
}

/** This machine's processor, memory and disk as its watcher puts them in the live store: percentages, bytes and when. */
export interface MachineStats {
  cpu: number;
  memory: number;
  disk?: number;
  memUsed: number;
  memTotal: number;
  diskUsed?: number;
  diskTotal?: number;
  cores: number;
  uptime: number;
  at: string;
}

/**
 * The last sample of this machine's figures, taken again in the background once it is `everyMs` old; undefined until the
 * first is in. The watcher's pass asks it each time and never waits (task P30.SS1.SH1.T13, message 28).
 */
export function statsSampler(
  path: string,
  o: {
    everyMs?: number;
    now?: () => number;
    collect?: typeof collectStats;
  } = {},
): () => MachineStats | undefined {
  const now = o.now ?? Date.now;
  let last: MachineStats | undefined;
  let asked = Number.NEGATIVE_INFINITY;
  let busy = false;
  return () => {
    if (!busy && now() - asked >= (o.everyMs ?? 15_000)) {
      busy = true;
      asked = now();
      (o.collect ?? collectStats)({ path, sampleMs: 500 })
        .then((s) => {
          last = {
            cpu: s.cpu.usagePercent,
            memory: s.memory.usedPercent,
            memUsed: s.memory.usedBytes,
            memTotal: s.memory.totalBytes,
            ...(s.disk === null
              ? {}
              : {
                  disk: s.disk.usedPercent,
                  diskUsed: s.disk.usedBytes,
                  diskTotal: s.disk.totalBytes,
                }),
            cores: s.cpu.cores,
            uptime: s.uptimeSeconds,
            at: new Date(now()).toISOString(),
          };
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }
    return last;
  };
}

/** Statistics for this machine. `path` picks the disk (default: the current folder's). */
export async function collectStats(
  opts: {
    path?: string;
    sampleMs?: number;
    freeMemory?: () => Promise<number>;
  } = {},
): Promise<SectorStats> {
  const before = cpuTimes();
  await sleep(opts.sampleMs ?? 100);
  const after = cpuTimes();
  const list = cpus();
  const totalMem = totalmem();
  const freeMem = await (opts.freeMemory ?? availableMemory)();
  const path = opts.path ?? process.cwd();
  let disk: SectorStats["disk"] = null;
  try {
    const s = statfsSync(path);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    disk = {
      path,
      totalBytes: total,
      freeBytes: free,
      usedBytes: total - free,
      usedPercent: pct(total - free, total),
    };
  } catch {
    // A filesystem that cannot be measured leaves the disk empty.
  }
  const l = loadavg();
  return {
    host: hostname(),
    platform: platform(),
    release: release(),
    arch: arch(),
    uptimeSeconds: Math.round(uptime()),
    cpu: {
      model: list[0]?.model ?? "unknown",
      cores: list.length,
      usagePercent: pct(after.busy - before.busy, after.total - before.total),
      loadAverage: [l[0] ?? 0, l[1] ?? 0, l[2] ?? 0],
    },
    memory: {
      totalBytes: totalMem,
      freeBytes: freeMem,
      usedBytes: totalMem - freeMem,
      usedPercent: pct(totalMem - freeMem, totalMem),
    },
    disk,
  };
}
