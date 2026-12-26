// How full a Herdr window's script heap is (task P30.SS1.SH1.T94). Herdr runs every mod of a window in one QuickJS
// runtime with a 256 MiB ceiling, and herdr-app 0.1.21 can crash when an allocation fails there (herdr-app issue 1162).
// Herdr shows the number nowhere, so this reads it from the process: the runtime's own counters (blocks, bytes, limit),
// found by the limit's value. It opens the process for query and read only and never writes. Windows only.
import { dlopen, FFIType, ptr } from "bun:ffi";

export const HEAP_LIMIT = 256 * 1024 * 1024;
const MIB = 1024 * 1024;

export interface HeapReader {
  /** Bytes the script heap holds now; NaN once the process has ended. */
  bytes: () => number;
  close: () => void;
}

/** Where the runtime's limit sits in `d`: after its functions, the block count and the byte count. */
export function findCounters(d: Buffer): number[] {
  const want = Buffer.alloc(8);
  want.writeBigUInt64LE(BigInt(HEAP_LIMIT));
  const out: number[] = [];
  for (let i = d.indexOf(want); i >= 0; i = d.indexOf(want, i + 1)) {
    if (i % 8 !== 0 || i < 56) continue;
    const word = (n: number) => d.readBigUInt64LE(i - n * 8);
    const size = Number(word(1));
    const count = Number(word(2));
    // Three allocator functions sit in front: addresses in loaded code.
    const code = [4, 5, 6].every((n) => word(n) >> 40n === 0x7fn);
    if (code && count > 0 && size > count && size <= HEAP_LIMIT + 4096)
      out.push(i);
  }
  return out;
}

export function openHeap(pid: number): HeapReader {
  if (process.platform !== "win32")
    throw new Error("the script heap is read on Windows only");
  const k = dlopen("kernel32.dll", {
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.u64,
    },
    CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    VirtualQueryEx: {
      args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.u64,
    },
    ReadProcessMemory: {
      args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
  }).symbols;
  const h = k.OpenProcess(0x0410, 0, pid); // query information, read memory
  if (!h) throw new Error(`cannot open process ${pid}`);
  const got = Buffer.alloc(8);
  const read = (at: bigint, d: Buffer) =>
    k.ReadProcessMemory(h, at, ptr(d), BigInt(d.length), ptr(got)) !== 0;
  const find = (): bigint[] => {
    const hits: bigint[] = [];
    const m = Buffer.alloc(48);
    let at = 0n;
    while (k.VirtualQueryEx(h, at, ptr(m), 48n)) {
      const base = m.readBigUInt64LE(0);
      const size = m.readBigUInt64LE(24);
      const prot = m.readUInt32LE(36);
      if (
        m.readUInt32LE(32) === 0x1000 &&
        m.readUInt32LE(40) === 0x20000 &&
        prot === 4
      )
        for (let o = 0n; o < size; o += BigInt(16 * MIB)) {
          const left = size - o;
          const d = Buffer.alloc(
            Number(left < BigInt(16 * MIB) ? left : BigInt(16 * MIB)),
          );
          if (read(base + o, d))
            for (const i of findCounters(d)) hits.push(base + o + BigInt(i));
        }
      at = base + size;
    }
    return hits;
  };
  let hits = find();
  const word = Buffer.alloc(24);
  return {
    // Two runtimes live side by side while Herdr starts the mods again: each has a ceiling of its own, so the fullest counts.
    bytes: () => {
      const all = () =>
        hits.flatMap((at) =>
          read(at - 16n, word) &&
          word.readBigUInt64LE(16) === BigInt(HEAP_LIMIT)
            ? [Number(word.readBigUInt64LE(8))]
            : [],
        );
      let v = all();
      if (v.length === 0) {
        hits = find();
        v = all();
      }
      return v.length ? Math.max(...v) : Number.NaN;
    },
    close: () => void k.CloseHandle(h),
  };
}

export const mib = (n: number) => `${(n / MIB).toFixed(1)} MiB`;

if (import.meta.main) {
  // bun dev/script-heap.ts <pid of herdr-app> [seconds]
  const heap = openHeap(Number(process.argv[2]));
  const until = Date.now() + Number(process.argv[3] ?? 0) * 1000;
  let max = 0;
  let last = 0;
  do {
    last = heap.bytes();
    if (last > max) max = last;
    await Bun.sleep(20);
  } while (Date.now() < until);
  console.log(
    `script heap ${mib(last)}, at most ${mib(max)}, limit ${mib(HEAP_LIMIT)}`,
  );
  heap.close();
}
