// Task P30.SS1.SH1.T64: on a slow or loaded PC the start waits for no program, a long read is not taken for a stalled one,
// and no page says "none" for what was not read. The link itself (livestore.js) is task P10.SS1.SH1.T227's.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const store: Any = await import(mod("livestore.js"));
const copy: Any = await import(mod("localcopy.js"));
const read: Any = await import(mod("livestore-read.js"));
const saved: Any = await import(mod("chatsaved.js"));
const lib: Any = await import(mod("lib.js"));
const artifacts: Any = await import(mod("artifacts.js"));

/** A clock `by` times as fast as the real one. */
function fast(by: number) {
  const from = Date.now();
  return {
    now: () => (Date.now() - from) * by,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms / by)),
  };
}

test("the mock puts the mod's state back past a value that is read-only", () => {
  const g = globalThis as Any;
  g.__fvT64 = {
    get fixed() {
      return 1;
    },
    n: 1,
  };
  try {
    const restore = mock.keepModState();
    g.__fvT64.n = 2;
    restore();
    expect(g.__fvT64.n).toBe(1);
  } finally {
    delete g.__fvT64;
  }
});

describe("a long read whose answers keep coming", () => {
  test("the fill and its watchdog count a read's time limit from its last answer", async () => {
    const clock = fast(50);
    let heard = 0;
    let end = () => {};
    const fill = copy.createFill({
      values: new store.LiveValues(),
      now: clock.now,
      sleep: clock.sleep,
      sources: [
        {
          name: "store",
          everyMs: 60_000,
          downMs: 1000,
          limitMs: 5000,
          heardAt: () => heard,
          read: () =>
            new Promise<boolean>((r) => {
              end = () => r(true);
            }),
        },
      ],
    });
    fill.start();
    for (let i = 0; i < 8; i++) {
      await clock.sleep(1500);
      heard = clock.now();
    }
    expect(fill.state().store.phase).toBe("reading");
    expect(fill.state().store.heardAt).toBe(heard);
    end();
    await clock.sleep(500);
    expect(fill.state().store.phase).toBe("ok");
    fill.stop();
    const long = {
      phase: "reading",
      startedAt: 0,
      endedAt: null,
      everyMs: 1000,
      limitMs: 500,
    };
    expect(copy.fillStuck({ s: { ...long, heardAt: 59_000 } }, 60_000)).toBe(
      false,
    );
    expect(copy.fillStuck({ s: { ...long, heardAt: 1000 } }, 60_000)).toBe(
      true,
    );
  });
});

describe("the start on a slow PC", () => {
  const HOME = "/t64/fleet";
  const JOIN = JSON.stringify({
    machine: "pc",
    host: "127.0.0.1",
    wsPort: 65001,
  });
  const start: Any = globalThis;
  let restore = () => {};
  beforeEach(() => {
    restore = mock.keepModState();
    mock.sharedStore.set("fv.copyHome", HOME);
    mock.setReadTextFileHandler(async (p: string) =>
      p === `${HOME}/live-store/join.json` ? JOIN : null,
    );
  });
  afterEach(() => {
    start.__fvFill?.fill?.stop();
    lib.claimJob("livestore"); // ends the start's loops
    mock.resetReadTextFileHandler();
    mock.resetWebSocketConnect();
    forgetLive(lib, mock.sharedStore);
    restore();
  });

  test("the store is asked while fleetctl has not said the fleet home yet", async () => {
    const asked: string[] = [];
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      const line = args.join(" ");
      asked.push(line);
      if (line.includes("secret get"))
        return { code: 0, stdout: "x\n", stderr: "" };
      return new Promise(() => {}); // fleetctl never answers anything else
    });
    const { startLiveStore }: Any = await import(mod("livestart.js"));
    const cx = {
      spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
      timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
      notify: () => {},
    };
    mock.sharedStore.set("mp.live", { phase: "live", asOf: 1 });
    startLiveStore(cx);
    expect(mock.sharedStore.get("mp.live")).toMatchObject({
      phase: "loading",
      asOf: 1,
    });
    for (let i = 0; i < 60 && mock.wsUrls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(asked.some((a) => a.includes("fleet home"))).toBe(true);
    expect(mock.wsUrls[0]).toBe("ws://127.0.0.1:65001");
  });
});

describe("a password that is slow to come", () => {
  /** What the client says after each of `n` polls whose password read gives `r`. */
  async function polls(r: Any, n: number) {
    const said: Any[] = [];
    const c = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: async () => {
        throw new Error("never asked without a password");
      },
      password: async () => r,
      values: new store.LiveValues(),
      cursors: new Map(),
      sleep: async () => {},
    });
    for (let i = 0; i < n; i++) {
      await c.pollOne([]);
      said.push([c.state().phase, c.state().error]);
    }
    return said;
  }

  test("a read that ran out of time is asked again, and is no missing password", async () => {
    const undo = mock.keepModState();
    mock.setExecHandler(async () => {
      throw new Error("fleetctl took longer than 30000 ms");
    });
    const r = await lib.readSecretValue("livestore-window", undefined, {
      urgent: true,
    });
    undo();
    expect(r).toMatchObject({ ok: false, missing: false, slow: true });
    const said = await polls(r, store.DOWN_AFTER);
    expect(said[0][0]).not.toBe("down");
    const [phase, error] = said.at(-1);
    expect(phase).toBe("down");
    expect(error).toContain("slow");
    expect(error).not.toContain("no live store password");
  });

  test("a password that is not there is said at once", async () => {
    const [[phase, error]] = await polls({ ok: false, missing: true }, 1);
    expect(phase).toBe("down");
    expect(error).toContain("no live store password");
  });
});

describe("the last values say how old they are", () => {
  test("while the store is being read, as while it is down", () => {
    const say = (phase: string, held = true) =>
      read.downNote(
        { joined: true, phase, held, asOf: 1 },
        () => "as of 09:15",
      );
    for (const phase of ["connecting", "loading"]) {
      expect(say(phase).kind).toBe("reading");
      expect(say(phase).text).toContain("as of 09:15");
      expect(say(phase, false)).toBeNull();
    }
    expect(say("live")).toBeNull();
    // A copy whose time is not known yet is no copy of 31 December 1969.
    expect(saved.asOfText(null)).toBe("as of earlier");
  });
});

describe("the Plans page before its plans are read", () => {
  const art = () => (globalThis as Any).__fvArt;
  const clear = () =>
    Object.assign(art(), {
      at: 0,
      busy: 0,
      list: [],
      sel: null,
      demo: false,
      unread: false,
    });
  let restore = () => {};
  beforeEach(() => {
    restore = mock.keepModState();
    clear();
  });
  afterEach(() => {
    lib.setLivePending(false);
    forgetLive(lib, mock.sharedStore);
    clear();
    restore();
  });

  test("nothing is listed before the window knows whether it has a copy", async () => {
    lib.setLivePending(true);
    let done = false;
    const p = artifacts.loadArtifacts().then(() => {
      done = true;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(done).toBe(false);
    lib.setLiveState({ phase: "off", error: null });
    lib.setLivePending(false);
    await p;
    expect(art().unread).toBe(false);
  });

  test("a copy that is not in yet leaves the page reading, and the plans it had stay", async () => {
    lib.setLiveWho({ here: "pc" });
    lib.setLiveState({ phase: "connecting", error: null });
    lib.setLivePages({ ready: () => false, baseReady: () => false });
    const kept = { key: "sd|x", title: "Alpha plan", h: {} };
    art().list = [kept];
    await artifacts.loadArtifacts(false, 100);
    expect(art().list).toEqual([kept]);
    expect(art().unread).toBe(true);
    art().list = [];
    expect(artifacts.plansNone()).toBe(false);
  });
});
