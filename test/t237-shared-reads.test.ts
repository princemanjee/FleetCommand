// Task P10.SS1.SH1.T237: every FleetView window started its own `fleetctl stats --json`, `sector here` and `spacedock ls`,
// so opening two more windows meant twice the programs. Those reads are now shared by every window on one machine
// through one file in the fleet home (mods/fleet-view/sharedreads.js). Each window here is its own createSharedReads
// over one file, written with the app's compare-and-swap write; the last part runs the real lib.js against the mock app.
// bun test test/t237-shared-reads.test.ts

import { beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  memoryFiles,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const SR: Mod = await import(
  pathToFileURL(joinPath(p, modDir, "sharedreads.js")).href
);

/** One file in memory with the app's write: replaced only when it still reads what the writer read. */
function file() {
  let text: string | null = null;
  return {
    read: async () => text,
    write: async (next: string, expected: string | null) => {
      if (text !== expected) throw new Error("changed since it was read");
      text = next;
    },
  };
}

describe("answers shared by every window on one machine", () => {
  test("which reads are shared, and for how long", () => {
    expect(SR.sharedTtl(["stats", "--json", "--path", "x"])).toBe(10000);
    expect(SR.sharedTtl(["--fleet", "mac", "stats", "--json"])).toBe(10000);
    expect(SR.sharedTtl(["sector", "here", "--json"])).toBe(60000);
    expect(SR.sharedTtl(["spacedock", "ls", "--json"])).toBe(4000);
    expect(SR.sharedTtl(["task", "list"])).toBe(0);
    expect(SR.sharedTtl(["answer", "x"])).toBe(0);
  });

  test("five windows reading stats every 2 s for a minute start one program per 10 s", async () => {
    let now = 1_000_000;
    const f = file();
    const windows = Array.from({ length: 5 }, () =>
      SR.createSharedReads({ ...f, now: () => now }),
    );
    let starts = 0;
    const run = async () => {
      starts++;
      return { ok: true, out: `{"cpu":${starts}}`, json: { cpu: starts } };
    };
    for (let s = 0; s < 60; s += 2) {
      for (const w of windows) await w.get("stats", 10000, run);
      now += 2000;
    }
    expect(starts).toBe(6);
  });

  test("a read of the shared file that never returns: the window runs its own read and leaves the file alone for 60 s", async () => {
    let now = 1_000_000;
    let reads = 0;
    const late: ((text: string) => void)[] = [];
    const w = SR.createSharedReads({
      read: () => {
        reads++;
        return new Promise((r) => late.push(r));
      },
      write: async () => {
        throw new Error("nothing is written while the file does not answer");
      },
      now: () => now,
      after: (ms: number, fn: () => void) => {
        expect(ms).toBe(3000);
        setTimeout(fn, 1);
        return true;
      },
    });
    const own = async () => ({ ok: true, json: "own" });
    const got = () =>
      Promise.race([
        w.get("stats", 10000, own),
        new Promise((r) => setTimeout(() => r("never settled"), 500)),
      ]);
    expect(await got()).toEqual({ ok: true, json: "own" });
    expect(reads).toBe(1);
    // A late answer is ignored, and nothing waits for the file again.
    late[0]?.('{"stats":{"at":1,"started":1,"r":{"ok":true,"json":"late"}}}');
    now += 59_000;
    expect(await got()).toEqual({ ok: true, json: "own" });
    await w.changed();
    expect(reads).toBe(1);
    now += 2000;
    expect(await got()).toEqual({ ok: true, json: "own" });
    expect(reads).toBe(2);
  });

  test("with a timer that never fires, the next call on the file gives up a read older than 3 s", async () => {
    let now = 1_000_000;
    const w = SR.createSharedReads({
      read: () => new Promise(() => {}),
      write: async () => {},
      now: () => now,
      after: () => true, // the window's lent timer after a look switch: taken, never run
    });
    const own = async () => ({ ok: true, json: "own" });
    const within = (p: Promise<unknown>) =>
      Promise.race([
        p,
        new Promise((r) => setTimeout(() => r("never settled"), 500)),
      ]);
    const first = w.get("stats", 10000, own);
    await new Promise((r) => setTimeout(r, 5));
    now += 3000;
    expect(await within(w.get("stats", 10000, own))).toEqual({
      ok: true,
      json: "own",
    });
    expect(await within(first)).toEqual({ ok: true, json: "own" });
  });

  test("a write of the shared file that never returns does not hold the answer", async () => {
    const w = SR.createSharedReads({
      read: async () => null,
      write: () => new Promise(() => {}),
      after: (_ms: number, fn: () => void) => {
        setTimeout(fn, 1);
        return true;
      },
    });
    const r = await Promise.race([
      w.get("stats", 10000, async () => ({ ok: true, json: "own" })),
      new Promise((done) => setTimeout(() => done("never settled"), 500)),
    ]);
    expect(r).toEqual({ ok: true, json: "own" });
  });

  test("two windows asking at once start one program: the second uses the last answer", async () => {
    let now = 5_000_000;
    const f = file();
    const a = SR.createSharedReads({ ...f, now: () => now });
    const b = SR.createSharedReads({ ...f, now: () => now });
    let starts = 0;
    const run = async () => ({ ok: true, out: String(++starts) });
    await a.get("k", 4000, run);
    now += 5000; // too old now
    let release = () => {};
    const slow = () =>
      new Promise<{ ok: boolean; out: string }>((go) => {
        starts++;
        release = () => go({ ok: true, out: "new" });
      });
    const first = a.get("k", 4000, slow);
    await new Promise((r) => setTimeout(r, 5));
    const second = await b.get("k", 4000, run);
    expect(second.out).toBe("1"); // the last answer while window a reads
    release();
    expect((await first).out).toBe("new");
    expect(starts).toBe(2);
    expect((await b.get("k", 4000, run)).out).toBe("new");
  });

  test("a change from any window: no window uses an answer read before it", async () => {
    let now = 9_000_000;
    const f = file();
    const a = SR.createSharedReads({ ...f, now: () => now });
    const b = SR.createSharedReads({ ...f, now: () => now });
    let starts = 0;
    const run = async () => ({ ok: true, out: String(++starts) });
    await a.get("spacedock ls", 4000, run);
    now += 10;
    await b.changed();
    now += 10;
    expect((await a.get("spacedock ls", 4000, run)).out).toBe("2");
    expect(starts).toBe(2);
  });

  test("an event drops older answers in that window, as its own cache does", async () => {
    let now = 20_000_000;
    const f = file();
    const a = SR.createSharedReads({ ...f, now: () => now });
    let starts = 0;
    const run = async () => ({ ok: true, out: String(++starts) });
    await a.get("k", 60000, run);
    now += 3000;
    a.drop(1500);
    await a.get("k", 60000, run);
    expect(starts).toBe(2);
  });

  test("a failed read is not shared: the next window tries again", async () => {
    let now = 30_000_000;
    const f = file();
    const a = SR.createSharedReads({ ...f, now: () => now });
    let starts = 0;
    const run = async () => ({ ok: ++starts > 1, out: "" });
    await a.get("k", 4000, run);
    now += 10;
    await a.get("k", 4000, run);
    expect(starts).toBe(2);
  });
});

describe("FleetView's reads go through the shared answers", () => {
  let lib: Mod;
  const calls: string[][] = [];
  beforeEach(async () => {
    lib ??= await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    resetSharedStore();
    lib.resetReads();
    calls.length = 0;
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      if (args.includes("stats"))
        return {
          code: 0,
          stdout: JSON.stringify({ cpu: { usagePercent: 7, cores: 4 } }),
          stderr: "",
        };
      return { code: 0, stdout: "[]", stderr: "" };
    });
  });

  test("another window's fresh answer starts no program here", async () => {
    // Window 1 reads another machine's figures.
    const r1 = await lib.hp(["stats"], { fleet: "mac", json: true }, 14000);
    expect(r1.ok).toBe(true);
    expect(calls.filter((a) => a.includes("stats"))).toHaveLength(1);
    // Window 2 (its own cache empty; only the file is shared) reads the same a moment later.
    (globalThis as Mod).__fvReads.cache.clear();
    const r2 = await lib.hp(["stats"], { fleet: "mac", json: true }, 14000);
    expect(r2.json.cpu.usagePercent).toBe(7);
    expect(calls.filter((a) => a.includes("stats"))).toHaveLength(1);
    expect(
      [...memoryFiles.keys()].some((k) => k.endsWith("screen-reads.json")),
    ).toBe(true);
  });

  test("this machine's own figures: read once however often the windows ask", async () => {
    for (let i = 0; i < 4; i++) {
      const r = await lib.loadLocalStats();
      expect(r.ok).toBe(true);
    }
    expect(calls.filter((a) => a.includes("stats"))).toHaveLength(1);
  });
});
