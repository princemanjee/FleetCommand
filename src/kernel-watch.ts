// Windows kernel handle and pool growth (plan task P8.SS1.SH1.T24). Once a minute the watcher
// reads the System process's handle count and the paged and nonpaged pool sizes through two
// Win32 calls (NtQuerySystemInformation and GetPerformanceInfo, over bun:ffi), so no
// PowerShell starts. Each sample is appended to `<fleet home>/watcher/kernel-samples.jsonl`
// (trimmed to a small rolling window). When the System handle count has grown by more than
// HANDLE_GROWTH_WAKE over the last hour, one wake goes to the First Mate naming the processes
// that started in that hour. It restarts and closes nothing. Off Windows it does nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { joinPath, type Platform } from "./paths.ts";
import { enqueueWake, type WakeQueuePaths } from "./wake-queue.ts";
import { refuseRealWrite } from "./test-guard.ts";

const PLAT = { platform: process.platform as Platform };

export const HANDLE_GROWTH_WAKE = 20_000;
export const GROWTH_WINDOW_MS = 3_600_000;
/** Samples older than this are dropped from the log (a little over the growth window). */
export const KEEP_MS = 2 * 3_600_000;

export interface ProcessInfo {
  pid: number;
  name: string;
  /** Epoch milliseconds the process was created. */
  startedMs: number;
  handles: number;
}

export interface KernelSnapshot {
  systemHandles: number;
  pagedPoolBytes: number;
  nonpagedPoolBytes: number;
  processes: ProcessInfo[];
}

export interface KernelSample {
  ts: string;
  handles: number;
  pagedBytes: number;
  nonpagedBytes: number;
}

export function kernelSamplesPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "watcher", "kernel-samples.jsonl");
}

/** Read the snapshot through the Win32 calls; undefined off Windows or on any failure. */
export function readKernelSnapshot(): KernelSnapshot | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only on Windows.
    const { dlopen, FFIType, ptr } =
      require("bun:ffi") as typeof import("bun:ffi");
    const nt = dlopen("ntdll.dll", {
      NtQuerySystemInformation: {
        args: [FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
    });
    let size = 1 << 20;
    let buf = new Uint8Array(size);
    const ret = new Uint32Array(1);
    for (let i = 0; i < 6; i++) {
      // SystemProcessInformation = 5
      const st = nt.symbols.NtQuerySystemInformation(
        5,
        ptr(buf),
        size,
        ptr(ret),
      );
      if (st === 0) break;
      if (st !== (0xc0000004 | 0)) return undefined; // not STATUS_INFO_LENGTH_MISMATCH
      size = Math.max((ret[0] ?? size) + (1 << 16), size * 2);
      buf = new Uint8Array(size);
      if (i === 5) return undefined;
    }
    const v = new DataView(buf.buffer);
    const dec = new TextDecoder("utf-16le");
    const processes: ProcessInfo[] = [];
    let off = 0;
    for (;;) {
      const nameLen = v.getUint16(off + 56, true);
      const namePtr = Number(v.getBigUint64(off + 64, true));
      let name = "";
      if (nameLen > 0 && namePtr > 0) {
        // ImageName points inside the same buffer.
        const base = Number(ptr(buf));
        const rel = namePtr - base;
        if (rel >= 0 && rel + nameLen <= buf.length)
          name = dec.decode(buf.subarray(rel, rel + nameLen));
      }
      const createTime = v.getBigInt64(off + 32, true); // 100 ns since 1601
      processes.push({
        pid: Number(v.getBigUint64(off + 80, true)),
        name,
        startedMs: Number(createTime / 10_000n) - 11_644_473_600_000,
        handles: v.getUint32(off + 96, true),
      });
      const next = v.getUint32(off, true);
      if (next === 0) break;
      off += next;
    }
    const sys = processes.find((p) => p.pid === 4);
    if (sys === undefined) return undefined;

    const k = dlopen("kernel32.dll", {
      K32GetPerformanceInfo: {
        args: [FFIType.ptr, FFIType.u32],
        returns: FFIType.i32,
      },
    });
    const pi = new Uint8Array(104);
    if (k.symbols.K32GetPerformanceInfo(ptr(pi), 104) === 0) return undefined;
    const pv = new DataView(pi.buffer);
    const page = Number(pv.getBigUint64(80, true));
    return {
      systemHandles: sys.handles,
      pagedPoolBytes: Number(pv.getBigUint64(64, true)) * page,
      nonpagedPoolBytes: Number(pv.getBigUint64(72, true)) * page,
      processes,
    };
  } catch {
    return undefined;
  }
}

function readSamples(file: string): KernelSample[] {
  try {
    const out: KernelSample[] = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const s = JSON.parse(line) as KernelSample;
        if (typeof s.ts === "string" && typeof s.handles === "number")
          out.push(s);
      } catch {
        // a torn line is skipped
      }
    }
    return out;
  } catch {
    return [];
  }
}

const MB = (n: number): string => `${(n / 1048576).toFixed(0)} MB`;

/** The names the fleet runs, counted among processes that started in the window. */
const FLEET_PROCESS =
  /^(git|cmd|bun|node|herdr-core|hc|herdr-app|fleetctl|claude|ssh|conhost|powershell|pwsh)(\.exe)?$/i;

export function fleetStartedSince(
  processes: ProcessInfo[],
  sinceMs: number,
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const p of processes) {
    if (p.startedMs < sinceMs || !FLEET_PROCESS.test(p.name)) continue;
    const n = p.name.toLowerCase().replace(/\.exe$/, "");
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

export interface KernelTickOptions {
  fleetHome: string;
  wakes: WakeQueuePaths;
  now?: number;
  /** Test seam; default reads the real kernel. */
  snapshot?: KernelSnapshot | undefined;
  log?: (line: string) => void;
}

/** One minute's step: record a sample and wake the First Mate on growth. Returns true when it woke. */
export function kernelTick(o: KernelTickOptions): boolean {
  const snap = "snapshot" in o ? o.snapshot : readKernelSnapshot();
  if (snap === undefined) return false;
  const now = o.now ?? Date.now();
  const file = kernelSamplesPath(o.fleetHome);
  mkdirSync(joinPath(PLAT, o.fleetHome, "watcher"), { recursive: true });
  const sample: KernelSample = {
    ts: new Date(now).toISOString(),
    handles: snap.systemHandles,
    pagedBytes: snap.pagedPoolBytes,
    nonpagedBytes: snap.nonpagedPoolBytes,
  };
  const prior = readSamples(file).filter(
    (s) => now - Date.parse(s.ts) <= KEEP_MS,
  );
  const next = [...prior, sample];
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${next.map((s) => JSON.stringify(s)).join("\n")}\n`);

  // Compare with the oldest sample still inside the window.
  const base = next.find((s) => now - Date.parse(s.ts) <= GROWTH_WINDOW_MS);
  if (base === undefined || base === sample) return false;
  const grew = sample.handles - base.handles;
  if (grew <= HANDLE_GROWTH_WAKE) return false;
  const started = fleetStartedSince(snap.processes, now - GROWTH_WINDOW_MS);
  const names =
    started.length === 0
      ? "none"
      : started.map((p) => `${p.name} x${p.count}`).join(", ");
  const line = `Windows System handles grew by ${grew} in the last hour (${base.handles} to ${sample.handles}; paged pool ${MB(sample.pagedBytes)}, nonpaged ${MB(sample.nonpagedBytes)}). Fleet processes started in that hour: ${names}. Nothing was closed or restarted.`;
  // One wake per hour: the id carries the hour, so a repeat in the same hour is absorbed.
  const queued = enqueueWake(o.wakes, {
    id: `kernel-handles-${Math.floor(now / GROWTH_WINDOW_MS)}`,
    ts: sample.ts,
    spacedock: "fleet",
    state: "blocked",
    line,
    reason: "kernel-handle-growth",
  });
  if (queued) o.log?.(`kernel handles: ${line}`);
  return queued;
}
