// Task P30.SS1.SH1.T13: work that must finish whatever view started it (the owner-inputs backup, its copies) runs as a
// task of no view (lib.freeTask), on the spawner a long-lived view lends (lendTimer). A dialog that closes mid-write
// ended the write in the Mac's proof window, and the next answer waited on it for ever.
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
  it("runs through the lent spawner with no owner, and gives the work's answer", async () => {
    const seen: unknown[] = [];
    const ticks: unknown[] = [];
    const cx = {
      // The work waits one tick of a timer of no view before it starts.
      timer: {
        after: (_ms: number, f: () => void, opts?: unknown) => {
          ticks.push(opts);
          f();
        },
      },
      spawn: (f: () => Promise<unknown>, opts?: unknown) => {
        seen.push(opts);
        void f();
      },
    };
    lib.lendTimer(cx, () => true);
    expect(await lib.freeTask(async () => 7)).toBe(7);
    expect(seen).toEqual([{ owner: null }]);
    expect(ticks).toEqual([{ owner: null }]);
    await expect(
      lib.freeTask(async () => {
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
  });

  it("with no spawner lent (or its view gone) the work runs as it is", async () => {
    lib.lendTimer({ timer: { after: () => {} } }, () => false);
    expect(await lib.freeTask(async () => "here")).toBe("here");
  });
});
