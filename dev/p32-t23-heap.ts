// Task P32.SS1.SH2.T23: how full the script heap of a trial's Linux window is. dev/script-heap.ts reads it on Windows; this
// finds the same counters (the 256 MiB limit, with the bytes and the blocks before it) through /proc, read only, and
// writes "<time in ms> <bytes>" lines. It runs inside the trial's container: bun heap.js <pid> <out file>
import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { HEAP_LIMIT } from "./script-heap.ts";

const [pid, out] = process.argv.slice(2) as [string, string];
const PART = 16 * 1024 * 1024;
const mem = openSync(`/proc/${pid}/mem`, "r");
const read = (at: number, d: Buffer) => {
  try {
    return readSync(mem, d, 0, d.length, at) === d.length;
  } catch {
    return false;
  }
};
const want = Buffer.alloc(8);
want.writeBigUInt64LE(BigInt(HEAP_LIMIT));

/** The bytes the counters say, when the limit at `i` has the shape of the runtime's. */
function bytesAt(d: Buffer, i: number): number | null {
  const word = (n: number) => d.readBigUInt64LE(i - n * 8);
  const size = Number(word(1));
  const count = Number(word(2));
  const code = [4, 5, 6].every((n) => word(n) > 0x10000n);
  return code && count > 0 && size > count && size <= HEAP_LIMIT + 4096
    ? size
    : null;
}

function find(): number[] {
  const hits: number[] = [];
  for (const line of readFileSync(`/proc/${pid}/maps`, "utf8").split("\n")) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) rw.. \S+ \S+ 0\b/.exec(line);
    if (!m) continue;
    const from = Number.parseInt(m[1] as string, 16);
    const to = Number.parseInt(m[2] as string, 16);
    for (let at = from; at < to; at += PART) {
      const d = Buffer.alloc(Math.min(PART, to - at));
      if (!read(at, d)) continue;
      for (let i = d.indexOf(want); i >= 0; i = d.indexOf(want, i + 1))
        if (i % 8 === 0 && i >= 56 && bytesAt(d, i) !== null) hits.push(at + i);
    }
  }
  return hits;
}

const seen = new Map<number, { size: number; moved: number }>();
let searched = 0;
for (;;) {
  try {
    if (Date.now() - searched > 10_000) {
      searched = Date.now();
      for (const at of find())
        if (!seen.has(at)) seen.set(at, { size: -1, moved: 0 });
    }
    const live: number[] = [];
    const d = Buffer.alloc(64);
    for (const [at, was] of seen) {
      const size = read(at - 56, d) ? bytesAt(d, 56) : null;
      if (size === null) {
        seen.delete(at);
        continue;
      }
      if (was.size >= 0 && size !== was.size) was.moved = Date.now();
      was.size = size;
      if (Date.now() - was.moved < 5000) live.push(size);
    }
    if (live.length)
      appendFileSync(out, `${Date.now()} ${Math.max(...live)}\n`);
    readFileSync(`/proc/${pid}/stat`);
  } catch {
    break;
  }
  await Bun.sleep(200);
}
closeSync(mem);
