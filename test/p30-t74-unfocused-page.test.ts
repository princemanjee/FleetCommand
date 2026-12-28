// Task P30.SS1.SH1.T74: a page shows what came into the window's copy also while another program has the focus: the owner reads
// the window while he types elsewhere. Without it the value was in memory in 0.3 s and on the page up to 30 s later.
import { afterEach, describe, expect, test } from "bun:test";
import {
  resetSharedStore,
  resetWindowState,
  setExecHandler,
  setWindowState,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
// @ts-expect-error plain JS module of the FleetView mod
const lib: Any = await import("../mods/fleet-view/lib.js");

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A screen as Herdr runs one, its loop's own waits `speed` times as fast; `end` stops its loop. */
function screen(
  reload: () => unknown,
  shown: (() => boolean) | null = null,
  speed = 1,
) {
  let over = false;
  const cx = {
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      void f(cx);
      return { is_done: () => true };
    },
    sleep: (ms: number) =>
      over ? new Promise(() => undefined) : wait(ms / speed),
    notify: () => undefined,
    timer: {
      every: () => ({ cancel() {} }),
      after: () => ({ cancel() {} }),
    },
  };
  lib.watchData(cx, reload, 4000, "t74", shown);
  ends.push(() => {
    over = true;
    lib.copyChanged(); // the loop comes to its wait, and stays there
  });
}
const ends: (() => void)[] = [];
afterEach(async () => {
  for (const f of ends.splice(0)) f();
  await wait(5);
  resetWindowState();
  resetSharedStore();
  setExecHandler(null as Any);
});
const unfocused = () => setWindowState({ active: false } as Any);

describe("a window without the focus", () => {
  test("a page is read again when the copy changed", async () => {
    unfocused();
    let reads = 0;
    screen(() => ++reads, null, 20);
    const first = reads;
    lib.copyChanged();
    await wait(150);
    expect(reads).toBe(first + 1);
  });

  test("a screen that is not on show reads nothing", async () => {
    unfocused();
    let reads = 0;
    screen(
      () => ++reads,
      () => false,
      20,
    );
    for (let i = 0; i < 5; i++) {
      lib.copyChanged();
      await wait(30);
    }
    expect(reads).toBe(0);
  });

  test("another layout on show: nothing is read", async () => {
    unfocused();
    sharedStore.set("layout", "someone-elses");
    let reads = 0;
    screen(() => ++reads, null, 20);
    const first = reads;
    lib.copyChanged();
    await wait(150);
    expect(reads).toBe(first);
  });

  test("a burst of changes is at most one read a second", async () => {
    unfocused();
    const at: number[] = [];
    screen(() => at.push(Date.now()));
    at.length = 0;
    for (const end = Date.now() + 3200; Date.now() < end; await wait(20))
      lib.copyChanged();
    expect(at.length).toBeGreaterThanOrEqual(2);
    expect(at.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < at.length; i++)
      expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThan(1000);
  });

  test("no program is started for it: the answers the window has are kept", async () => {
    let ran: string[] = [];
    setExecHandler((async (_c: string, args: string[] = []) => {
      ran.push(args.join(" "));
      return { code: 0, stdout: "[]", stderr: "" };
    }) as Any);
    const read = () => lib.hp(["bug", "list"]); // a read whose answer is kept for some seconds
    unfocused();
    let reads = 0;
    screen(
      () => {
        reads++;
        return read();
      },
      null,
      20,
    );
    await wait(1600); // older than what a change lets go of in a window with the focus (dropReads)
    expect(ran).toContain("bug list");
    ran = []; // what a screen reads as it opens is done
    reads = 0;
    for (let i = 0; i < 4; i++) {
      lib.copyChanged();
      await wait(100);
    }
    expect(reads).toBeGreaterThan(2);
    expect(ran).toEqual([]);
  });
});
