// Task P30.SS1.SH1.T13: work that must finish whatever view started it (the owner-inputs backup, its copies) runs as work
// of the long-lived view that lends its timer (lendTimer): queued, and started by that view's own timer (lib.freeTask).
// In the Mac's proof window work started from a closing dialog never ran, whatever owner it was given, and the next
// answer waited on it for ever.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
const lib: any = await import(
  pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
  ).href
);

describe("freeTask", () => {
  it("is queued and started by the lending view's own timer, and gives the work's answer", async () => {
    let pump: ((cx: unknown) => void) | null = null;
    const spawned: unknown[] = [];
    const cx = {
      timer: {
        after: () => {},
        every: (_ms: number, f: (cx: unknown) => void) => {
          pump = f;
        },
      },
      spawn: (f: () => Promise<unknown>, opts?: unknown) => {
        spawned.push(opts);
        void f();
      },
    };
    lib.lendTimer(cx, () => true);
    let ran = false;
    const got = lib.freeTask(async () => {
      ran = true;
      return 7;
    });
    // Nothing runs from the caller: only the lender's timer starts it.
    expect(ran).toBe(false);
    expect(pump).not.toBeNull();
    (pump as unknown as (cx: unknown) => void)(cx);
    expect(await got).toBe(7);
    expect(spawned).toEqual([{ owner: null }]);
    const bad = lib.freeTask(async () => {
      throw new Error("no");
    });
    (pump as unknown as (cx: unknown) => void)(cx);
    await expect(bad).rejects.toThrow("no");
  });

  it("with no timer lent (or its view gone) the work runs as it is", async () => {
    lib.lendTimer({ timer: { after: () => {} } }, () => false);
    expect(await lib.freeTask(async () => "here")).toBe("here");
  });
});
