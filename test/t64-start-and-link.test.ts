// Task P30.SS1.SH1.T64, the second review: few and short draws while the first data comes in, every page's age said from the
// first draw, the saved plan at once, a short status text, and a link that says it is silent and finds a store that moved.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { BROKEN_RED, brokenViews } from "../dev/broken-view.ts";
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
const chat: Any = await import(mod("chat.js"));
const artifacts: Any = await import(mod("artifacts.js"));
const dashboard: Any = await import(mod("dashboard.js"));
const status: Any = await import(mod("status.js"));
const planview: Any = await import(mod("planview.js"));
const edit: Any = await import(mod("planeditview.js"));
const planlast: Any = await import(mod("planlast.js"));
const pace: Any = await import(mod("drawpace.js"));
const start: Any = await import(mod("livestart.js"));
const cache: Any = await import(mod("pagecache.js"));
const views: Any = await import(mod("views.js"));
const sidebar: Any = await import(mod("sidebar.js"));

const png = (w: number, h: number, red: (x: number, y: number) => boolean) => {
  const raw = Buffer.alloc((w * 3 + 1) * h, 250);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++)
      if (red(x, y)) raw.set(BROKEN_RED, y * (w * 3 + 1) + 1 + x * 3);
  }
  const part = (type: string, data: Buffer) => {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(data.length);
    return Buffer.concat([n, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.alloc(8),
    part("IHDR", head),
    part("IDAT", deflateSync(raw)),
    part("IEND", Buffer.alloc(0)),
  ]);
};
test("the proof finds the broken view's line in any part of a picture, and takes no thin or short line for it", () => {
  const at = (x0: number, w: number, y0: number, h: number) =>
    brokenViews(
      png(200, 60, (x, y) => x >= x0 && x < x0 + w && y >= y0 && y < y0 + h),
    );
  expect(at(0, 200, 0, 2)).toEqual([{ x: 0, y: 0, w: 200 }]);
  expect(at(120, 80, 40, 2)).toEqual([{ x: 120, y: 40, w: 80 }]);
  expect(at(0, 200, 10, 1)).toEqual([]);
  expect(at(10, 20, 10, 4)).toEqual([]);
});

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(10);
  return ok();
};
const HOME = "/t64/fleet";
const JOIN = { machine: "pc", host: "127.0.0.1", wsPort: 65001 };

// A fleetctl that does not answer while a test runs; what still waits for it is let go after the test.
const waiting: ((r: Any) => void)[] = [];
const noAnswer = () => new Promise((r) => waiting.push(r));
let restore = () => {};
beforeEach(() => {
  start.forgetHomeForTest(); // the module keeps the home fleetctl said, also from the test file before this one
  restore = mock.keepModState();
  mock.sharedStore.set("fv.copyHome", HOME);
});
afterEach(async () => {
  for (const f of waiting.splice(0)) f({ code: 1, stdout: "", stderr: "" });
  await wait(0);
  (globalThis as Any).__fvFill?.fill?.stop();
  lib.claimJob("livestore"); // ends the start's loops
  // A start on its way ends over its stand-ins: without them it looks for the default home, which is this machine's own.
  await wait(30);
  lib.setLivePending(false);
  mock.setRecordElements(false);
  mock.resetReadTextFileHandler();
  mock.resetWebSocketConnect();
  forgetLive(lib, mock.sharedStore);
  start.forgetHomeForTest();
  restore();
});

/** The start with a fleetctl that never answers; every write of a shared value that came of it, in order. */
function open(cache: Promise<string | null> = Promise.resolve(null)) {
  const writes: [string, Any][] = [];
  const set = mock.sharedStore.set;
  mock.sharedStore.set = (k: string, v: Any) => {
    writes.push([k, v]);
    return set.call(mock.sharedStore, k, v);
  };
  mock.setReadTextFileHandler((p: string) =>
    p === `${HOME}/live-store/join.json`
      ? Promise.resolve(JSON.stringify(JOIN))
      : cache,
  );
  mock.setExecHandler(noAnswer);
  lib.setLiveState({}); // as in a window that just opened
  const cx: Any = {
    spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
    timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
    notify: () => {},
  };
  start.startLiveStore(cx);
  return {
    writes,
    end: () => {
      mock.sharedStore.set = set;
    },
  };
}

describe("the start", () => {
  test("says the store is being read in every write, never an unknown phase", async () => {
    mock.sharedStore.set("mp.live", { phase: "live", asOf: 1 });
    const s = open();
    const links = () => s.writes.filter(([k]) => k === "mp.live");
    await until(() => links().length > 2);
    s.end();
    const said = links().map(([, v]) => v);
    expect(said.length).toBeGreaterThan(1);
    expect(said.every((v) => typeof v.phase === "string")).toBe(true);
    expect(said[0]).toMatchObject({ phase: "loading", asOf: null });
    expect(lib.liveState().phase).toMatch(/loading|connecting/);
  });

  test("while a slow disk still reads the page's copy, the link is already said to be loading", async () => {
    const s = open(new Promise(() => {}));
    await wait(100);
    s.end();
    expect(lib.liveState().phase).toBe("loading");
  });

  test("keeps its notes for the next redraw: none of them draws the window by itself", async () => {
    const s = open();
    await wait(600);
    s.end();
    // A note goes out in the same turn as the redraw's own write, so between two notes of one kind there is a redraw.
    let since = true;
    for (const [k] of s.writes) {
      if (k === "mp.live") since = true;
      else if (k === "mp.copyTrace") {
        expect(since).toBe(true);
        since = false;
      }
    }
    const redraws = s.writes.filter(([k]) => k === "mp.live").length;
    expect(redraws).toBeLessThanOrEqual(5); // 600 ms at 250 ms apart, the start's own write and the first
  });
});

describe("the fleet home", () => {
  test("is the remembered one for a save while fleetctl has not said it", async () => {
    mock.setExecHandler(noAnswer);
    const got = await Promise.race([
      start.savedHome(),
      wait(500).then(() => "waited for fleetctl"),
    ]);
    expect(got).toBe(HOME);
  });
  test("is the remembered one when fleetctl fails", async () => {
    mock.setExecHandler(async () => ({ code: 1, stdout: "", stderr: "slow" }));
    expect(await start.liveHome()).toBe(HOME);
  });
});

describe("redraws", () => {
  test("are further apart when draws are slow, and as before when they are not", () => {
    pace.DRAWS.recent = { ms: 0, at: 0 };
    pace.drawTook(8);
    expect(pace.drawPace()).toBe(pace.PACE_MS);
    pace.drawTook(40);
    expect(pace.drawPace()).toBe(1000);
    pace.drawTook(400);
    expect(pace.drawPace()).toBe(pace.PACE_MAX_MS);
    pace.drawTook(8, Date.now() + 60_000);
    expect(pace.drawPace()).toBe(pace.PACE_MS);
  });
  test("wait for a view that was cut off, a second at most", () => {
    let t = 0;
    let busy = true;
    let went = 0;
    const timers: { at: number; f: () => void }[] = [];
    const r = copy.createRedraw({
      now: () => t,
      after: (ms: number, f: () => void) => timers.push({ at: t + ms, f }),
      every: 250,
      busy: () => busy,
      go: () => went++,
    });
    const to = (end: number) => {
      for (; t <= end; t += 10)
        for (const x of timers.splice(0))
          if (x.at <= t) x.f();
          else timers.push(x);
    };
    r.request();
    to(500);
    expect(went).toBe(0);
    busy = false;
    to(600);
    expect(went).toBe(1);
    busy = true;
    r.request();
    to(2200);
    expect(went).toBe(2);
  });
});

test("the fill's own time limit counts from the last answer: the first read is still the one that ends", async () => {
  let heard = 0;
  let reads = 0;
  let end = () => {};
  const fill = copy.createFill({
    values: new store.LiveValues(),
    now: Date.now,
    sleep: wait,
    sources: [
      {
        name: "store",
        everyMs: 60_000,
        downMs: 20,
        limitMs: 200,
        heardAt: () => heard,
        read: () => {
          reads++;
          return new Promise<boolean>((r) => {
            end = () => r(true);
          });
        },
      },
    ],
  });
  fill.start();
  for (let i = 0; i < 12; i++) {
    await wait(50);
    heard = Date.now();
  }
  expect(fill.state().store).toMatchObject({ phase: "reading", error: null });
  expect(reads).toBe(1);
  end();
  await wait(20);
  expect(fill.state().store).toMatchObject({ phase: "ok", reads: 1 });
  fill.stop();
});

describe("what a page says of values that are not in, or old", () => {
  const art = () => (globalThis as Any).__fvArt;
  test("Plans says there are none only once they were read", () => {
    lib.setLiveState({ phase: "off", error: null });
    Object.assign(art(), { at: 1, list: [], unread: false });
    expect(artifacts.plansNone()).toBe(true);
    art().unread = true;
    expect(artifacts.plansNone()).toBe(false);
    Object.assign(art(), { unread: false, at: 0 });
    expect(artifacts.plansNone()).toBe(false);
    art().at = 1;
    lib.setLivePending(true);
    expect(artifacts.plansNone()).toBe(false);
  });

  test("the chat says the time of the copy it draws from, and nothing before that is known", () => {
    const old = (asOf: string | null) =>
      chat.Chat.prototype.oldAs.call({ asOf });
    lib.setLiveWho({ here: "pc" });
    lib.setLivePages({ ready: () => true, baseReady: () => true });
    lib.setLiveState({ phase: "loading", error: null });
    lib.setLiveOwn(null);
    const at = new Date();
    at.setHours(9, 15, 0, 0);
    lib.liveValues().asOf = null;
    expect(old(null)).toBe("");
    lib.liveValues().asOf = at.getTime();
    expect(old(null)).toContain("09:15");
    lib.setLiveState({ phase: "live", error: null });
    expect(old(null)).toBe("");
    expect(old(at.toISOString())).toContain("09:15");
    lib.liveValues().asOf = null;
  });

  test("the Dashboard's charts stay while new token numbers are worked in", async () => {
    const cx: Any = {
      spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
      timer: { after: (ms: number, f: Any) => setTimeout(() => f(cx), ms) },
      notify: () => {},
    };
    dashboard.seriesNow(cx);
    expect(await until(() => dashboard.seriesNow(cx)?.days?.length > 0)).toBe(
      true,
    );
    dashboard.usageIn([{ days: [] }], null);
    expect(dashboard.seriesNow(cx)?.days?.length).toBeGreaterThan(0);
  });
});

const words = (el: Any): string =>
  typeof el === "string"
    ? el
    : (el?.__ops ?? [])
        .filter(([n]: Any) => n === "child" || n === "children")
        .flatMap(([, a]: Any) => a.flat())
        .map(words)
        .join(" ");

describe("a short draw", () => {
  const G = globalThis as Any;
  let opened: number;
  beforeEach(() => {
    opened = G.__fvOpenedAt;
  });
  afterEach(() => {
    G.__fvOpenedAt = opened;
  });
  test("is what a window that has just opened makes, and one whose draw was cut off, each time for longer", () => {
    const now = 1_000_000_000;
    expect(pace.lightLeft({}, now, now - 1000)).toBe(pace.LIGHT_OPEN_MS - 1000);
    const v: Any = {};
    const left = (at: number) => pace.lightLeft(v, at, 0);
    expect(left(now)).toBe(0);
    pace.wasCut(v, now);
    expect(left(now)).toBe(pace.LIGHT_MS);
    // A short draw that is cut off too keeps it short, and no longer than that.
    pace.wasCut(v, now + 1000);
    expect(left(now + 1000)).toBe(pace.LIGHT_MS);
    // The next full draw is cut off as well: twice as long until another is tried.
    const next = now + 1000 + pace.LIGHT_MS;
    expect(left(next)).toBe(0);
    pace.wasCut(v, next);
    expect(left(next)).toBe(2 * pace.LIGHT_MS);
  });
  test("is told to the part, and all of it is drawn when that time is over", () => {
    G.__fvOpenedAt = Date.now();
    const timers: { ms: number; f: (c: Any) => void }[] = [];
    let asked = 0;
    const cx: Any = {
      timer: { after: (ms: number, f: Any) => timers.push({ ms, f }) },
      notify: () => asked++,
    };
    const v = new views.default();
    v.roleName = "header";
    const light: boolean[] = [];
    v.part = {
      render() {
        light.push(this.shortDraw);
      },
    };
    v.render(cx);
    v.render(cx);
    const full = timers.filter((x) => x.ms > 5000);
    expect(full).toHaveLength(1);
    G.__fvOpenedAt = 0;
    full[0]?.f(cx);
    expect(asked).toBe(1);
    v.render(cx);
    expect(light).toEqual([true, true, false]);
  });
  test("of a plan of 2,400 items has fewer rows and cards, and even a full draw has not all of them", async () => {
    mock.setRecordElements(true);
    const planItems: Any[] = Array.from({ length: 200 }, (_, i) => ({
      id: `P${i + 1}`,
      level: "epic",
      parent: null,
      title: `Planet no ${i + 1}.`,
      status: "backlog",
    }));
    for (let i = 0; i < 2200; i++)
      planItems.push({
        id: `P1.SS1.SH1.T${i + 1}`,
        level: "task",
        parent: "P1",
        title: `Card no ${i + 1}.`,
        status: "backlog",
      });
    const p: Any = { slug: "local:Big", name: "Big", path: "/b", planItems };
    const host: Any = {};
    const cx: Any = {
      notify() {},
      timer: { after() {} },
      spawn: (f: Any) => f(cx),
    };
    mock.setExecHandler(noAnswer);
    lib.setLiveState({ phase: "off", error: null });
    planview.planTab(host, {}, p, cx);
    for (let i = 0; i < 500 && !host.planStates["local:Big"].model; i++)
      await new Promise((r) => setTimeout(r, 2));
    host.planStates["local:Big"].open = new Set();
    const count = (light: boolean) => {
      host.shortDraw = light;
      const text = words(planview.planTab(host, {}, p, cx));
      return [
        text.match(/Planet no /g)?.length,
        text.match(/Card no /g)?.length,
      ];
    };
    expect(count(true)).toEqual([planview.TREE_LIGHT, planview.CARDS_LIGHT]);
    expect(count(false)).toEqual([edit.ROWS, planview.CARDS]);
  });
  test("that counts the machines does not work out every page's values for it", () => {
    const v = lib.liveValues();
    const entries = v.entries;
    let walked = 0;
    try {
      lib.setLiveWho({ here: "pc", home: null });
      lib.setLivePages({
        ready: () => true,
        baseReady: () => true,
        opening: () => false,
      });
      v.set("fleet", "pc._.machine", { reachable: true });
      v.set("spacedocks", "pc.Alpha.summary", { tasks: [], agents: {} });
      v.entries = (b: string) => {
        walked++;
        return entries.call(v, b);
      };
      expect(lib.liveMachinesNow().map((m: Any) => m.name)).toEqual(["pc"]);
      expect(walked).toBe(0);
    } finally {
      v.entries = entries;
      forgetLive(lib, mock.sharedStore);
    }
  });
  test("of the icon rail reads the app's key list once, not once for each icon", () => {
    const before = mock.herdrReads.keys;
    const side = Object.create(sidebar.Sidebar.prototype);
    side.activityBar({ chrome: "#000000" }, { kind: "dashboard" });
    expect(mock.herdrReads.keys - before).toBe(1);
  });
  test("of the chat that ends leaves its newest line in view, and a page of earlier lines where it is", () => {
    const went: number[] = [];
    const c = Object.create(chat.Chat.prototype);
    c.scroll = { scroll_to_item: (i: number) => went.push(i) };
    const list = Array.from({ length: 40 }, (_, i) => i);
    for (const light of [true, true, false, false]) {
      c.shortDraw = light;
      c.stayNewest(list);
    }
    expect(went).toEqual([40]); // the mark after the last line
    c.back = 40;
    for (const light of [true, false]) {
      c.shortDraw = light;
      c.stayNewest(list);
    }
    expect(went).toEqual([40]); // the mark after the last line
  });
  test("of the chat has its newest lines, and Earlier goes on from them", () => {
    const list = Array.from({ length: 200 }, (_, i) => i);
    const page = chat.chatPage(list, 0, chat.PAGE_LIGHT);
    expect(page.lines.at(-1)).toBe(199);
    expect(page.lines).toHaveLength(chat.PAGE_LIGHT);
    expect(chat.chatPage(list, page.lines.length).lines.at(-1)).toBe(
      page.lines[0] - 1,
    );
  });
});

describe("the Plan tab's last rows", () => {
  const rows = Array.from({ length: 70 }, (_, i) => ({
    item: { id: `P${i}`, level: "epic", title: `Planet ${i}`, status: "todo" },
    depth: 0,
    counts: { done: 1, total: 4, percent: 25 },
    hasKids: true,
    open: false,
  }));
  const keep = (slug: string) => {
    planlast.keepPlan(slug, {
      summary: "70 Planets",
      rows,
      names: { epic: "Planet" },
      at: Date.now(),
    });
    pace.flushNotes();
  };
  test("are kept for the project's every spelling, and for no other", () => {
    keep("local:Alpha");
    expect(planlast.planLast("Alpha").rows).toHaveLength(planlast.PLAN_ROWS);
    expect(planlast.planLast("local:Alpha").more).toBe(70 - planlast.PLAN_ROWS);
    expect(planlast.planLast("mac:Alpha")).toBeNull();
    expect(planlast.planLast("Beta")).toBeNull();
  });
  test("stand in the tab while its plan is still being built, and no longer", async () => {
    const p: Any = { slug: "local:Alpha", name: "Alpha", planItems: [] };
    keep("local:Alpha");
    mock.setRecordElements(true);
    const cx: Any = { spawn: () => {}, notify: () => {} };
    lib.setLiveState({ phase: "off", error: null });
    expect(words(planview.planTab({}, {}, p, cx))).toContain("Planet 3");
    const other = { ...p, slug: "local:Beta", name: "Beta" };
    expect(words(planview.planTab({}, {}, other, cx))).toContain(
      "Reading the plan…",
    );
  });
  test("are drawn with their time before anything of the store is read", () => {
    keep("local:Alpha");
    mock.setRecordElements(true);
    const el = planview.planLastView({}, "Alpha");
    const text = words(el);
    expect(text).toContain("Planet 3");
    expect(text).toContain("as of ");
    expect(text).toContain("20 more rows");
    expect(planview.planLastView({}, "Beta")).toBeNull();
  });
});

describe("the link", () => {
  const JOINED = { machine: "pc", host: "old", wsPort: 1 };
  const client = (o: Any) =>
    store.createLiveClient({
      join: JOINED,
      password: async () => ({ ok: true, value: "x" }),
      values: new store.LiveValues(),
      cursors: new Map(),
      sleep: wait,
      ...o,
    });
  const seeded = () => {
    const s = new FakeStore();
    s.put("tasks", "mac.Alpha.T1", { id: 1 });
    return s;
  };
  const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];
  const deaf = async () => ({
    read: () => new Promise(() => {}),
    write: async () => {},
    close: () => {},
  });

  test("the status bar's words stay short however long the reason; the rest is in its tip", () => {
    const error = `The live store at ${"x".repeat(80)} cannot be reached; asking again shortly.`;
    for (const phase of ["down", "live", "loading"]) {
      const e = status.liveEntry(
        { phase, error, asOf: 1, keys: 9 },
        () => "09:15",
      );
      expect(e.text).toBe("Live store not answering, last values as of 09:15");
      expect(e.tip).toContain(error);
    }
  });

  test("a store that sends nothing is told while the poll still waits, and told no more once it speaks", async () => {
    const said: boolean[] = [];
    const c = client({
      connect: deaf,
      quietMs: 100,
      answerMs: 200,
      onState: (s: Any) => said.push(s.quiet),
    });
    const poll = c.pollOne(reads);
    expect(await until(() => c.state().quiet, 190)).toBe(true);
    expect(c.state()).toMatchObject({ polling: true, error: null });
    expect(status.liveEntry(c.state(), () => "").text).toContain(
      "not answering",
    );
    expect((await poll).ok).toBe(false);
    expect(store.QUIET_MS).toBeLessThanOrEqual(16_000);
    const back = client({
      connect: async () => seeded().connect(),
      quietMs: 1,
    });
    await back.pollOne(reads);
    expect(back.state()).toMatchObject({ phase: "live", quiet: false });
  });

  test("silent or down, a page says so over its last values, though the link is not given up", () => {
    const say = (o: Any) =>
      read.downNote(
        { joined: true, held: true, asOf: 1, ...o },
        () => "as of 09:15",
      );
    for (const phase of ["live", "loading"])
      expect(say({ phase, quiet: true })).toMatchObject({
        kind: "last",
        text: expect.stringContaining("as of 09:15"),
      });
    expect(say({ phase: "live" })).toBeNull();
    expect(say({ phase: "loading" }).kind).toBe("reading");
  });

  test("a store that moved is found: its address is read again after a failed connection", async () => {
    const asked: string[] = [];
    const c = client({
      connect: async (url: string) => {
        asked.push(url);
        if (url !== "ws://new:2") throw new Error("connection refused");
        return seeded().connect();
      },
      rejoin: async () => ({ machine: "pc", host: "new", wsPort: 2 }),
    });
    expect((await c.pollOne(reads)).ok).toBe(false);
    expect((await c.pollOne(reads)).ok).toBe(true);
    expect(asked).toEqual(["ws://old:1", "ws://new:2"]);
    expect(c.state().host).toBe("new:2");
  });

  test("a save the disk holds up holds up no poll, and the next one leaves its save out until it ends", async () => {
    let t = 0;
    let end = () => {};
    const asked: Any[] = [];
    const run = cache.createSaves({ now: () => t, sleep: async () => {} });
    const done = (x?: Any) => {
      asked.push(x);
      if (x) return Promise.resolve();
      return new Promise<void>((r) => {
        end = r;
      });
    };
    expect(await run(done)).toBe(false);
    expect(await run(done)).toBe(false);
    expect(asked).toEqual([undefined, { save: false }]);
    end();
    await wait(1);
    await run(done);
    t = cache.SAVE_LOST_MS;
    await run(done); // the one before it is taken for lost
    expect(asked.slice(2)).toEqual([undefined, undefined]);
  });
  test("an idle window looks whether the store is there, without a poll", async () => {
    let how: () => Promise<Any> = async () => seeded().connect();
    const c = client({
      connect: () => how(),
      probeEveryMs: 0,
      probeWaitMs: 50,
    });
    await c.pollOne(reads);
    await wait(5);
    expect(await c.probe()).toBe(true);
    expect(c.state()).toMatchObject({ polls: 1, quiet: false });
    how = deaf;
    expect(await c.probe()).toBe(false);
    expect(c.state()).toMatchObject({ phase: "live", quiet: true });
    how = async () => {
      throw new Error("connection refused");
    };
    expect(await c.probe()).toBe(false);
    // Back while the window still says it is silent: that asks for a poll, which ends it.
    how = async () => seeded().connect();
    expect(await c.probe()).toBe(false);
    await c.pollOne(reads);
    await wait(5);
    expect(await c.probe()).toBe(true);
    expect(store.PROBE_EVERY_MS + store.PROBE_WAIT_MS).toBeLessThan(30_000);
  });
});
