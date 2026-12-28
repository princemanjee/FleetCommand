// How full a Herdr window's script heap is (task P30.SS1.SH1.T94). Herdr runs every mod of a window in one QuickJS
// runtime with a 256 MiB ceiling, and herdr-app 0.1.21 can crash when an allocation fails there (herdr-app issue 1162).
// Herdr shows the number nowhere, so this reads it from the process: the runtime's own counters (blocks, bytes, limit),
// found by the limit's value. It opens the process for query and read only and never writes. Windows only.
// An update gives the window a new runtime and can leave the old one's counters in memory, so only counters that move
// are read; when none has, there is no number (task P30.SS1.SH1.T100).
import { dlopen, FFIType, ptr } from "bun:ffi";

export const HEAP_LIMIT = 256 * 1024 * 1024;
const MIB = 1024 * 1024;

export interface HeapReader {
  /** Bytes the script heap holds now; NaN when it cannot tell, or once the process has ended. */
  bytes: () => number;
  /** Why the last `bytes` gave NaN; empty when it gave a number. */
  why: () => string;
  close: () => void;
}

export interface HeapMemory {
  /** Where the limit of each runtime's counters sits, as far as a search of the whole process finds them. */
  find: () => bigint[];
  /** Fills `into` from `at` on; false when that cannot be read. */
  read: (at: bigint, into: Buffer) => boolean;
}

/** Counters that have not moved for this long are not read: nothing tells them from a runtime that was let go. */
export const STILL_MS = 5000;
/** How often the process is searched again for a new runtime: sooner while there is no number. */
export const RESCAN_MS = 1000;
const RESCAN_LIVE_MS = 5000;

/** The number to read, from all the counters in `mem`. Call `bytes` again and again: the first sight of one tells nothing. */
export function liveCounters(
  mem: HeapMemory,
  now: () => number = Date.now,
): Pick<HeapReader, "bytes" | "why"> {
  type Seen = { count?: bigint; size?: bigint; moved: number };
  let seen = new Map<bigint, Seen>();
  let searched = Number.NEGATIVE_INFINITY;
  let why = "";
  const d = Buffer.alloc(64);
  const search = () => {
    searched = now();
    seen = new Map(
      mem.find().map((at) => [at, seen.get(at) ?? { moved: -Infinity }]),
    );
  };
  const sample = () => {
    const live: number[] = [];
    let found = 0;
    for (const [at, was] of seen) {
      // The whole shape is checked again: the memory of a runtime that was let go gets other uses.
      if (!mem.read(at - 56n, d) || findCounters(d)[0] !== 56) continue;
      found++;
      const count = d.readBigUInt64LE(40);
      const size = d.readBigUInt64LE(48);
      if (was.count !== undefined && (count !== was.count || size !== was.size))
        was.moved = now();
      was.count = count;
      was.size = size;
      if (now() - was.moved <= STILL_MS) live.push(Number(size));
    }
    return { live, found };
  };
  return {
    bytes: () => {
      let s = sample();
      const due = s.live.length ? RESCAN_LIVE_MS : RESCAN_MS;
      if (now() - searched >= due) {
        search();
        s = sample();
      }
      why = s.live.length
        ? ""
        : s.found
          ? `cannot tell which counters are live: none of ${s.found} has moved`
          : "no counters found";
      // Two runtimes live side by side while Herdr starts the mods again: each has a ceiling of its own, so the fullest counts.
      return s.live.length ? Math.max(...s.live) : Number.NaN;
    },
    why: () => why,
  };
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
  return {
    ...liveCounters({ find, read }),
    close: () => void k.CloseHandle(h),
  };
}

export const mib = (n: number) => `${(n / MIB).toFixed(1)} MiB`;

if (import.meta.main) {
  // bun dev/script-heap.ts <pid of herdr-app> [seconds]
  const heap = openHeap(Number(process.argv[2]));
  const until = Date.now() + Number(process.argv[3] ?? 0) * 1000;
  // A number needs a counter to move, so it waits for one even when no seconds are asked for.
  const first = Date.now() + STILL_MS;
  let max = 0;
  let last = Number.NaN;
  do {
    last = heap.bytes();
    if (last > max) max = last;
    await Bun.sleep(20);
  } while (Date.now() < until || (max === 0 && Date.now() < first));
  console.log(
    Number.isNaN(last)
      ? `script heap unknown: ${heap.why()}${max ? `; at most ${mib(max)} before` : ""}`
      : `script heap ${mib(last)}, at most ${mib(max)}, limit ${mib(HEAP_LIMIT)}`,
  );
  heap.close();
  if (Number.isNaN(last)) process.exit(1);
}
