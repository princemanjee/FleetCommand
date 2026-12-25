// Task P30.SS1.SH1.T64: on a slow or loaded PC the store's answers come 15 s late. The window's link holds through that,
// however many answers one poll needs, and no page says "none" for what was not read.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const store: Any = await import(mod("livestore.js"));
const copy: Any = await import(mod("localcopy.js"));
const read: Any = await import(mod("livestore-read.js"));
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

/** The store, each of whose answers to a request comes `late` ms (of `clock`) after it. */
function lateStore(
  s: FakeStore,
  clock: ReturnType<typeof fast>,
  late: () => number,
) {
  return async () => {
    const inner = s.connect();
    return {
      read: inner.read,
      close: inner.close,
      write: async (text: string) => {
        if (/^(PING|PUB)/.test(text)) {
          const ms = late();
          if (Number.isFinite(ms))
            void clock.sleep(ms).then(() => inner.write(text));
        } else await inner.write(text);
      },
    };
  };
}

function client(late: () => number) {
  const s = new FakeStore();
  for (let i = 0; i < 30; i++) s.put("tasks", `mac.Alpha.T${i}`, { id: i });
  const clock = fast(200);
  const values = new store.LiveValues();
  const phases: string[] = [];
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: lateStore(s, clock, late),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors: new Map(),
    pageBatch: 3,
    sleep: clock.sleep,
    now: clock.now,
    onState: (st: Any) => phases.push(st.phase),
  });
  return { c, values, phases, clock };
}
const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];

describe("answers that come 15 s late", () => {
  test("a poll of a dozen of them ends well, though it takes three minutes", async () => {
    const { c, values, phases, clock } = client(() => 15_000);
    const from = clock.now();
    const r = await c.pollOne(reads);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(clock.now() - from).toBeGreaterThan(store.POLL_LIMIT_MS);
    expect(values.keys("tasks").length).toBe(30);
    expect(phases).not.toContain("down");
  });

  test("a store that stops answering part way is still found out within about a minute", async () => {
    let n = 0;
    const { c, clock } = client(() => (++n > 3 ? Infinity : 0));
    const from = clock.now();
    expect((await c.pollOne(reads)).ok).toBe(false);
    expect(clock.now() - from).toBeLessThan(75_000);
    expect(c.state().phase).toBe("down");
  });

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
