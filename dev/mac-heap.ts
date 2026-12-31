// How much a hidden proof window holds, on a Mac (task P30.SS2.SH2.T9). The script heap's own counters (script-heap.ts) can
// be read on Windows only: a Mac lets no other program read a window's memory. `vmmap` tells every byte the window's
// program has allocated, so this number is the script heap and the window's own drawing together: never less than the
// script heap. What a page adds or gives back shows in it in full.
import type { HeapReader } from "./script-heap.ts";

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
/** Between two looks: each one holds the window still for a moment. */
const EVERY_MS = 3000;

/** The bytes allocated in all malloc zones, from `vmmap --summary`; NaN when the text has none. */
export function allocatedIn(text: string): number {
  const zones = text.slice(text.lastIndexOf("MALLOC ZONE"));
  const total = /^TOTAL\s+(.+)$/m.exec(zones)?.[1]?.split(/\s+/);
  // VIRTUAL, RESIDENT, DIRTY, SWAPPED, COUNT, ALLOCATED, ...
  const m = /^([\d.]+)([KMG]?)$/.exec(total?.[5] ?? "");
  return m ? Number(m[1]) * (UNITS[m[2] ?? ""] ?? 1) : Number.NaN;
}

/** One look: the bytes, or NaN and why. */
export async function macHeapOnce(
  pid: number,
): Promise<{ bytes: number; why: string }> {
  const p = Bun.spawn(["vmmap", "--summary", String(pid)], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const [text, err] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  const bytes = allocatedIn(text);
  return {
    bytes,
    why: Number.isNaN(bytes)
      ? err.split("\n")[0] || "vmmap gave no number"
      : "",
  };
}

/**
 * The newest look, one every `everyMs`. vmmap runs beside the caller, never in its way: a proof's own program is also the
 * store its window reads.
 */
export function openMacHeap(pid: number, everyMs = EVERY_MS): HeapReader {
  let last = Number.NaN;
  let why = "not looked yet";
  let open = true;
  void (async () => {
    while (open) {
      ({ bytes: last, why } = await macHeapOnce(pid));
      await Bun.sleep(everyMs);
    }
  })();
  return {
    bytes: () => last,
    why: () => why,
    close: () => {
      open = false;
    },
  };
}
