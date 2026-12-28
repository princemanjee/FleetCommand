// Task P30.SS1.SH1.T100: after an update a window can hold the counters of the old script runtime beside those of the
// new one. dev/script-heap.ts takes the ones that move, and gives no number when it cannot tell. Made-up memory, no window.
import { describe, expect, test } from "bun:test";
import {
  HEAP_LIMIT,
  liveCounters,
  RESCAN_MS,
  STILL_MS,
} from "../dev/script-heap.ts";

const MIB = 1024 * 1024;

/** A process with runtimes at made-up addresses, and a clock. */
function fake() {
  const blocks = new Map<bigint, Buffer>();
  let time = 0;
  let scans = 0;
  const set = (at: bigint, mib: number, count = 1000) => {
    const d = Buffer.alloc(64);
    for (const i of [8, 16, 24]) d.writeBigUInt64LE(0x7ff600001000n, i);
    d.writeBigUInt64LE(BigInt(count), 40);
    d.writeBigUInt64LE(BigInt(mib * MIB), 48);
    d.writeBigUInt64LE(BigInt(HEAP_LIMIT), 56);
    blocks.set(at, d);
  };
  const heap = liveCounters(
    {
      find: () => {
        scans++;
        return [...blocks.keys()];
      },
      read: (at, into) => blocks.get(at + 56n)?.copy(into) === 64,
    },
    () => time,
  );
  return {
    set,
    heap,
    drop: (at: bigint) => blocks.delete(at),
    pass: (ms: number) => {
      time += ms;
    },
    scans: () => scans,
  };
}

describe("which counters are read", () => {
  test("gives no number until a counter has moved", () => {
    const f = fake();
    f.set(100n, 150);
    expect(f.heap.bytes()).toBeNaN();
    expect(f.heap.why()).toContain("cannot tell");
    f.pass(20);
    f.set(100n, 151);
    expect(f.heap.bytes()).toBe(151 * MIB);
    expect(f.heap.why()).toBe("");
  });

  test("takes the one that moves, not the fuller one that stands still", () => {
    const f = fake();
    f.set(100n, 150); // left over from the old runtime
    f.set(200n, 26);
    f.heap.bytes();
    f.pass(20);
    f.set(200n, 27);
    expect(f.heap.bytes()).toBe(27 * MIB);
  });

  test("a move in the block count alone counts", () => {
    const f = fake();
    f.set(100n, 26, 1000);
    f.heap.bytes();
    f.set(100n, 26, 1001);
    expect(f.heap.bytes()).toBe(26 * MIB);
  });

  test("of two runtimes that both move, the fullest counts", () => {
    const f = fake();
    f.set(100n, 150);
    f.set(200n, 26);
    f.heap.bytes();
    f.set(100n, 149);
    f.set(200n, 27);
    expect(f.heap.bytes()).toBe(149 * MIB);
  });

  test("after an update it leaves the old runtime and finds the new one", () => {
    const f = fake();
    f.set(100n, 150);
    f.heap.bytes();
    f.set(100n, 151);
    expect(f.heap.bytes()).toBe(151 * MIB);
    // The update: the old counters stay in memory as they were, the new ones are somewhere else.
    f.set(200n, 26);
    f.pass(STILL_MS + 1);
    expect(f.heap.bytes()).toBeNaN();
    f.pass(RESCAN_MS);
    f.heap.bytes();
    f.set(200n, 27);
    expect(f.heap.bytes()).toBe(27 * MIB);
  });

  test("finds a new runtime while the old one still moves", () => {
    const f = fake();
    f.set(100n, 20);
    f.heap.bytes();
    f.set(200n, 90);
    for (let i = 0; i < 20; i++) {
      f.pass(STILL_MS / 2);
      f.set(100n, 20, 1000 + i);
      f.set(200n, 90, 1000 + i);
      f.heap.bytes();
    }
    expect(f.heap.bytes()).toBe(90 * MIB);
  });

  test("does not search the process at every reading", () => {
    const f = fake();
    f.set(100n, 26);
    for (let i = 0; i < 50; i++) {
      f.pass(20);
      f.heap.bytes();
    }
    expect(f.scans()).toBeLessThanOrEqual(2);
  });

  test("says so when there are no counters at all", () => {
    const f = fake();
    expect(f.heap.bytes()).toBeNaN();
    expect(f.heap.why()).toContain("no counters");
    f.set(100n, 26);
    f.pass(RESCAN_MS);
    f.heap.bytes();
    f.drop(100n);
    expect(f.heap.bytes()).toBeNaN();
    expect(f.heap.why()).toContain("no counters");
  });
});
