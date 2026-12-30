// Task P30.SS2.SH2.T7: after a layout switch the calls the new views begin in its first moments never answered, and the timers
// begun beside them never fired. So those calls wait CALL_HOLD_MS, and a link whose own timers are lost is begun anew by others.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forgetLive } from "./fake-live-store.ts";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href;
const lib: Any = await import(mod("lib.js"));
const start: Any = await import(mod("livestart.js"));
const { Status }: Any = await import(mod("status.js"));
const G = globalThis as Any;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(10);
  return ok();
};
const never = () => new Promise<Any>(() => {});

let restore = () => {};
let timersFire = true;
let sockets = 0;
const cx: Any = {
  spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
  timer: {
    after: (ms: number, f: () => void) =>
      setTimeout(() => {
        if (timersFire) f();
      }, ms),
    every: () => ({ cancel() {} }),
  },
  notify: () => {},
};
const realNow = Date.now;

beforeEach(() => {
  restore = mock.keepModState();
  forgetLive(lib, mock.sharedStore);
  start.forgetHomeForTest();
  timersFire = true;
  sockets = 0;
});
afterEach(async () => {
  Date.now = realNow;
  G.__fvFill?.fill?.stop();
  G.__fvFill?.client?.stop();
  // Its listener on the live values too: left on, a later file's log line had it replace the project list with the
  // empty one of the live values, and that file failed only when run after this one (P30.SS2.SH1.T14).
  G.__fvFill?.pages?.stop?.();
  Object.assign(G.__fvFill, { fill: null, client: null, pages: null });
  lib.claimJob("livestore"); // ends the start's loops
  await wait(30);
  lib.setLivePending(false);
  lib.setLiveStepper(null);
  lib.dropOldRuns();
  mock.resetReadTextFileHandler();
  mock.resetWebSocketConnect();
  forgetLive(lib, mock.sharedStore);
  start.forgetHomeForTest();
  await wait(0);
  restore();
});

describe("calls begun as new views begin", () => {
  let asked: number[] = [];
  beforeEach(() => {
    G.__fvPartsBegun.clear();
    asked = [];
    mock.setReadTextFileHandler(async () => {
      asked.push(Date.now());
      return "text";
    });
  });
  test("the first views of a window wait for nothing", async () => {
    lib.viewBegins("status");
    void lib.readTextFile("/t7/a");
    expect(asked.length).toBe(1);
  });
  test("every switch is seen, in whatever order the views begin", async () => {
    const both = [
      "lights",
      "sidebar",
      "header",
      "view",
      "tabs",
      "chat",
      "status",
    ];
    const turned = (list: string[], n: number) => [
      ...list.slice(n),
      ...list.slice(0, n),
    ];
    for (let n = 0; n <= both.length; n++) {
      const lcars = turned(["lcars-top", ...both], n);
      G.__fvPartsBegun.clear();
      for (const set of [both, lcars, turned(both, n % 7), lcars, both]) {
        const first = set === both && G.__fvPartsBegun.size === 0;
        G.__fvHold.until = 0; // the hold of the switch before is over
        for (const role of set) {
          lib.viewBegins(role);
          // Held from its first view on, so nothing any of them asks is lost.
          expect([n, role, Date.now() < G.__fvHold.until]).toEqual([
            n,
            role,
            !first,
          ]);
        }
      }
    }
  });
  test("a read begun at a switch starts after the hold, and is answered", async () => {
    lib.viewBegins("status");
    const at = Date.now();
    lib.viewBegins("status"); // the other layout's
    const read = lib.readTextFile("/t7/a");
    await wait(200);
    expect(asked).toEqual([]);
    expect(await read).toBe("text");
    expect((asked[0] as number) - at).toBeGreaterThanOrEqual(
      lib.CALL_HOLD_MS - 5,
    );
  });
  test("a second switch within the hold begins it again", async () => {
    lib.viewBegins("status");
    lib.viewBegins("status");
    const read = lib.readTextFile("/t7/a");
    await wait(200);
    const at = Date.now();
    lib.viewBegins("status");
    await read;
    expect((asked[0] as number) - at).toBeGreaterThanOrEqual(
      lib.CALL_HOLD_MS - 5,
    );
  });
  test("its timer lost: the next call after the time starts them all", async () => {
    lib.viewBegins("status");
    const real = globalThis.setTimeout;
    G.setTimeout = () => {
      throw new Error("`setTimeout` is not available in the shell");
    };
    try {
      lib.viewBegins("status");
    } finally {
      G.setTimeout = real;
    }
    const first = lib.readTextFile("/t7/a");
    await wait(lib.CALL_HOLD_MS + 20);
    expect(asked).toEqual([]);
    await lib.readTextFile("/t7/b");
    expect(await first).toBe("text");
  });
  test("the new status bar's timer ends the hold", async () => {
    lib.viewBegins("status");
    const real = globalThis.setTimeout;
    G.setTimeout = () => {
      throw new Error("`setTimeout` is not available in the shell");
    };
    try {
      lib.viewBegins("status");
    } finally {
      G.setTimeout = real;
    }
    lib.lendHoldTimer(cx);
    expect(await lib.readTextFile("/t7/a")).toBe("text");
  });
});

describe("a link that stands still", () => {
  /** A joined store whose socket opens and never says a word. */
  const joined = async () => {
    mock.sharedStore.set("fv.copyHome", "/t7/fleet");
    mock.setExecHandler((_c: string, args: string[] = []) =>
      args.includes("secret")
        ? Promise.resolve({ code: 0, stdout: "made-up", stderr: "" })
        : never(),
    );
    mock.setReadTextFileHandler(async (p: string) =>
      p.endsWith("/live-store/join.json")
        ? JSON.stringify({ machine: "pc", host: "127.0.0.1", wsPort: 65001 })
        : null,
    );
    mock.setWebSocketConnect(async () => {
      sockets++;
      return { read: never, write: async () => {}, close: async () => {} };
    });
    start.startLiveStore(cx);
    expect(await until(() => sockets === 1)).toBe(true);
  };
  const later = (ms: number) => {
    Date.now = () => realNow() + ms;
  };

  test("a socket that never answers and timers that never fire: the bar's draw begins it anew", async () => {
    await joined();
    timersFire = false;
    await wait(150); // the timers already set are gone
    const bar = new Status();
    bar.cx = cx;
    bar.watchLink(); // as its draw does: too early, nothing is begun
    await wait(20);
    expect(G.__fvFill.restarts).toBe(0);
    later(61_000);
    timersFire = true; // a new start's own timers do fire
    bar.watchLink();
    expect(await until(() => sockets === 2)).toBe(true);
    expect(G.__fvFill.restarts).toBe(1);
  });
  test("the store's connection waits for the hold too", async () => {
    G.__fvPartsBegun.clear();
    lib.viewBegins("status");
    lib.viewBegins("status");
    const over = Date.now() + lib.CALL_HOLD_MS - 5;
    await joined();
    expect(Date.now()).toBeGreaterThanOrEqual(over);
  });
  test("a poll silent past its limit counts though the start's loop turns", async () => {
    await joined();
    later(39_000);
    G.__fvFill.beat = Date.now();
    expect(start.linkOverdue()).toBe(false);
    later(41_000);
    G.__fvFill.beat = Date.now();
    expect(start.linkOverdue()).toBe(true);
  });
  test("a start that another took over from is not begun again", async () => {
    await joined();
    lib.claimJob("livestore");
    later(120_000);
    expect(start.linkOverdue()).toBe(false);
  });
});
