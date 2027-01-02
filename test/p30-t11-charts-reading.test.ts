// Task P30.SS2.SH1.T11: the Dashboard's charts (Activity, Tokens, Throughput) now and then stayed on "Reading…" for good. A small
// window with its own clock: a view is drawn only when it is told to, and its work and timers end with it, as Herdr's do.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await load("lib.js");
const dash = await load("dashboard.js");
const pace = await load("drawpace.js");

const START = Date.parse("2026-12-29T12:00:00Z");
let now = START;
const turn = () => new Promise((r) => setImmediate(r));
const settle = async () => {
  for (let i = 0; i < 4; i++) await turn();
};

/**
 * `lose(n, kind)`: whether the n-th step handed to the runtime (a timer, a sleep, a spawned body) never comes.
 * `loseFrameRedraw`: the redraw of the page asked for right after its frame was made does nothing.
 */
function newWindow(
  lose: (n: number, kind: string) => boolean = () => false,
  { loseFrameRedraw = false, strict = false } = {},
) {
  let frameAsked = false;
  let redrawLost = false;
  const held = new Map<unknown, Any>();
  let timers: { at: number; no: number; f: () => void }[] = [];
  let steps = 0;
  let alive = true;
  let draws = 0;
  const drawnAt: number[] = [];
  const later = (ms: number, kind: string, f: () => void) => {
    const no = ++steps;
    if (alive && !lose(no, kind)) timers.push({ at: now + ms, no, f });
  };
  const add = (render: (cx: Any) => unknown) => {
    const o: Any = { dirty: true, tree: null, render };
    /** As in the app: a `cx` serves its own call (a spawned body: until it ends), and then throws. */
    o.call = (fn: (cx: Any) => unknown, lasting = false) => {
      let over = false;
      const own = () => {
        if (strict && over && !lasting)
          throw new Error(
            "cx is no longer valid: it was captured during an earlier call and used later",
          );
      };
      const cx: Any = {
        notify: (e?: unknown) => {
          own();
          if (!e && loseFrameRedraw && frameAsked && !redrawLost) {
            redrawLost = true;
            return;
          }
          if (alive) (e ? held.get(e) : o).dirty = true;
        },
        sleep: (ms: number) => {
          own();
          return new Promise<void>((r) => later(ms, "sleep", () => r()));
        },
        spawn: (f: Any) => {
          own();
          if (alive && !lose(++steps, "spawn"))
            void o.call(f)?.catch?.(() => {});
        },
        timer: {
          after: (ms: number, f: Any) => {
            own();
            later(ms, "timer", () => o.call(f));
          },
          every: () => {
            own();
            return { cancel: () => {} };
          },
        },
        new: (Class: Any, props: unknown) => {
          own();
          // The first copy made is the frame's: frames are asked first.
          if (Class === pace.Copy) frameAsked = true;
          const view = new Class();
          const c = add((cx) => view.render(cx));
          c.call((cx: Any) => view.init?.(props, cx));
          const entity = { entity: true };
          held.set(entity, c);
          return entity;
        },
      };
      const out: Any = fn(cx);
      if (typeof out?.then !== "function") {
        over = true;
        return out;
      }
      return out.finally(() => {
        over = true;
      });
    };
    return o;
  };
  const ws = { contentW: () => 1400 };
  const page = add((cx) => dash.dashboardView(ws, { accent: "#36c" }, cx));
  const walk = (x: unknown, text: string[] | null): void => {
    if (typeof x === "string" || typeof x === "number") text?.push(String(x));
    else if (Array.isArray(x)) for (const y of x) walk(y, text);
    else if (x && held.has(x)) {
      const o = held.get(x);
      if (!text && o.dirty) {
        o.dirty = false;
        o.tree = o.call(o.render);
      }
      walk(o.tree, text);
    } else {
      const ops = ((x as Any)?.__ops ?? []) as [string, unknown[]][];
      if (text && ops.some(([n, a]) => n === "h" && a[0] === 0)) return;
      for (const [n, a] of ops)
        if (n === "child" || n === "children") walk(a[0], text);
    }
  };
  const frame = () => {
    if (page.dirty) {
      page.dirty = false;
      draws++;
      drawnAt.push((now - START) / 1000);
      page.tree = page.call(page.render);
    }
    walk(page.tree, null);
  };
  return {
    steps: () => steps,
    draws: () => draws,
    drawnAt: () => drawnAt,
    /** For a failure's message: what the page last said it waits for, and when it was drawn. */
    why: () =>
      `dashWait ${JSON.stringify((ws as Any).dashWait)}; drawn at (s): ${drawnAt.join(", ")}`,
    ws,
    /** For a test's own calls into the page, outside a draw. */
    cx: page.call((cx: Any) => cx, true),
    /** Something changed in the window: its page is drawn. */
    wake: () => {
      page.dirty = true;
    },
    said: () => {
      const text: string[] = [];
      walk(page.tree, text);
      return text;
    },
    /** Its view is dropped: nothing it began comes back. */
    drop: () => {
      alive = false;
      timers = [];
    },
    /** `ms` of the clock, or until `until` holds. */
    async run(ms: number, until: () => boolean = () => false) {
      const end = now + ms;
      for (;;) {
        frame();
        await settle();
        if (until()) return;
        timers.sort((a, b) => a.at - b.at || a.no - b.no);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = Math.max(now, t.at);
        setSystemTime(new Date(now));
        t.f();
        await settle();
      }
      now = end;
      setSystemTime(new Date(now));
    },
  };
}
const reading = (w: Any) =>
  w.said().filter((x: string) => /^Reading/.test(x)) as string[];

let restore = () => {};
function fresh() {
  now = START;
  setSystemTime(new Date(now));
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.resetReads();
  dash.forgetDash();
  sharedStore.set("mp.view", { kind: "dashboard" });
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live", error: null });
  const v = lib.liveValues();
  v.set("spacedocks", "mac.Orchard.listing", {
    name: "Orchard",
    path: "/work/orchard",
  });
  for (const [id, status] of [
    ["T1", "doing"],
    ["T2", "todo"],
  ])
    v.set("tasks", `mac.Orchard.${id}`, {
      id,
      level: "task",
      title: `Job ${id}`,
      status,
    });
}
beforeEach(() => {
  restore = keepModState();
  setRecordElements(true);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
});
afterEach(() => {
  dash.forgetDash();
  pace.flushNotes();
  setRecordElements(false);
  lib.setLivePending(false);
  forgetLive(lib, sharedStore);
  lib.resetReads();
  resetSharedStore();
  setSystemTime();
  restore();
});

/** What the charts, the projects and the tiles with a read of their own say while they are not read. */
const waits = (w: Any) =>
  reading(w).filter((x) => /charts|projects|landed|^Reading…/.test(x));
/** More steps than the page takes to open; past them nothing is lost. */
const STEPS = 100;

test("whichever one step of its start is lost, the charts come, with no value changed", async () => {
  // Twice: the first time a window reads, its steps come in another order.
  for (let round = 0; round < 2; round++)
    for (let k = 0; k <= STEPS; k++) {
      fresh();
      const w = newWindow((n) => n === k);
      await w.run(40_000);
      expect([k, waits(w)]).toEqual([k, []]);
      expect(w.said()).toContain("Tasks throughput");
    }
});

// P39.SS2.SH2.T8, on the real fleet: the redraw asked again used the `cx` of an earlier call, which throws there, and
// the Dashboard did not draw at all. `strict`: this window's `cx` serves its own call only.
test("the first open uses no `cx` kept from an earlier call: nothing throws and the charts come", async () => {
  fresh();
  const w = newWindow(undefined, { strict: true });
  await w.run(900);
  expect(waits(w), w.why()).toEqual([]);
  expect(w.said()).toContain("Tasks throughput");
});

// P39.SS2.SH2.T8, seen in a window on the Mac at the first open: the frame was asked, the page's redraw after it was
// asked for too and never came, and the page said "Reading the charts…" until its next retry, 7 s later.
test("the redraw after the page's frame is asked is lost: the page is whole at once, not at a retry", async () => {
  fresh();
  const w = newWindow(undefined, { loseFrameRedraw: true, strict: true });
  await w.run(900);
  expect(waits(w), w.why()).toEqual([]);
  expect(w.said()).toContain("Tasks throughput");
});

test("the page is made anew at any step of its read (a layout switch): the charts come in the new one", async () => {
  for (let k = 1; k <= STEPS; k++) {
    fresh();
    const old = newWindow();
    await old.run(40_000, () => old.steps() >= k);
    old.drop();
    const w = newWindow();
    await w.run(40_000);
    expect([k, waits(w)]).toEqual([k, []]);
  }
});

test("working the charts out is begun again after a run that was cut off", async () => {
  fresh();
  const was = dash.seriesCount();
  const lost = { notify: () => {}, spawn: () => {}, timer: { after() {} } };
  expect(dash.seriesNow(lost)).toBeNull();
  now += 30_000;
  setSystemTime(new Date(now));
  const good: Any = {
    notify: () => {},
    sleep: () => Promise.resolve(),
    spawn: (fn: Any) => void fn(good),
    timer: { after: (ms: number, fn: Any) => ms < 100 && fn(good) },
  };
  dash.seriesNow(good);
  await settle();
  expect(dash.seriesCount()).toBe(was + 1);
});

const HOUR = 3_600_000;

/** A window where all is read: the token use, the failure log and the machines are there. */
function allRead() {
  fresh();
  (globalThis as Any).__fvDashUsage.days = {};
  // A file run before may leave a failed read of this machine, which the page says is "not read yet".
  (globalThis as Any).__fvFm.sync = {};
  // And a spend read that never ran, marked by the real clock: by this one it is on for days, and "reading spend" stays.
  for (const k of ["__fvSpend", "__fvSpendHist"])
    (globalThis as Any)[k].loading = 0;
  const v = lib.liveValues();
  v.set("spend", "mac._.waste", {
    ok: true,
    json: { total: 0, count: 0, entries: [], file: null, note: "none" },
  });
  v.set("fleet", "mac._.machine", { os: "darwin", reachable: true });
  v.set("fleet", "rog._.machine", { os: "linux", reachable: false }); // offline all the while
}
/** A page that waits is drawn again after 1, 2, 4 … 128 s from when it began to: the last time at 255 s. */
const ASKED_OUT = 300_000;
/** What says that something still waits: a tile may say "not read yet", and no "reading". */
const unread = (w: Any) =>
  w.said().filter((x: string) => /reading|not read yet/i.test(x)) as string[];

test("once nothing waits the page is not drawn again, for hours", async () => {
  allRead();
  const w = newWindow();
  await w.run(ASKED_OUT);
  expect(unread(w), w.why()).toEqual([]);
  const had = w.draws();
  await w.run(3 * HOUR);
  expect(w.draws() - had, w.why()).toBe(0);
});

// P32.SS1.SH2.T37: the test above counted from 60 s and failed once with 3 draws.
test('a tile that waits and says no "reading" is drawn at 63, 127 and 255 s, and then no more', async () => {
  allRead();
  // The count of decisions never comes in, so what needs the owner stays unread.
  const set = sharedStore.set;
  sharedStore.set = (k, x) =>
    k === "mp.decisions" ? sharedStore : set.call(sharedStore, k, x);
  try {
    const w = newWindow();
    await w.run(60_000);
    expect(w.said().filter((x) => /reading/i.test(x))).toEqual([]);
    expect(unread(w), w.why()).not.toEqual([]);
    const had = w.draws();
    await w.run(3 * HOUR);
    // More than one draw can fall at each of these times.
    const later = new Set(w.drawnAt().slice(had).map(Math.floor));
    expect([...later], w.why()).toEqual([63, 127, 255]);
  } finally {
    sharedStore.set = set;
  }
});

test("a machine offline for hours, and a tile that is never answered: a few draws, then none", async () => {
  fresh();
  lib.liveValues().set("spacedocks", "rog.Orchard.listing", {
    name: "Orchard",
    path: "/work/orchard",
  });
  lib
    .liveValues()
    .set("fleet", "rog._.machine", { os: "linux", reachable: false });
  (globalThis as Any).__fvDashUsage.days = null;
  lib
    .liveValues()
    .set("spend", "mac._.usage", { rev: "a", parts: 2, chars: 9 }); // its parts never come
  const w = newWindow();
  await w.run(600_000);
  expect(w.said()).toContain("reading the token use…");
  const had = w.draws();
  expect(had).toBeLessThan(60);
  await w.run(3 * HOUR);
  expect(w.draws() - had).toBe(0);
  // Values that change draw the page; they do not begin the asking again.
  for (let i = 0; i < 20; i++) {
    w.wake();
    await w.run(60_000);
  }
  // A draw that is asked for reads some tiles again, and each says so when it is done; no draw comes of itself after that.
  const after = w.draws();
  expect(after - had).toBeLessThanOrEqual(20 * 3);
  await w.run(3 * HOUR);
  expect(w.draws() - after).toBe(0);
});

test("a tile that is never answered does not use up the draws of one that waits later", async () => {
  fresh();
  const usage = (globalThis as Any).__fvDashUsage;
  const days = usage.days;
  usage.days = null;
  lib
    .liveValues()
    .set("spend", "mac._.usage", { rev: "a", parts: 2, chars: 9 }); // its parts never come
  const w = newWindow();
  await w.run(600_000);
  expect(w.said()).toContain("reading the token use…");
  const spent = w.draws();
  await w.run(HOUR);
  expect(w.draws()).toBe(spent);
  // Later that tile has its answer and another waits: the page asks again by itself for the other.
  dash.tilesWait(w.ws, [{}, { wait: true }], w.cx);
  const at = w.draws();
  await w.run(600_000);
  expect(w.draws() - at).toBeGreaterThan(4);
  const then = w.draws();
  await w.run(HOUR);
  expect(w.draws()).toBe(then); // and ends
  usage.days = days;
});

test("the store away for hours: the page stops asking, and is whole when the store is back", async () => {
  fresh();
  lib.setLivePending(true);
  const w = newWindow();
  await w.run(600_000);
  expect(waits(w).length).toBeGreaterThan(0);
  const had = w.draws();
  await w.run(3 * HOUR);
  expect(w.draws() - had).toBe(0);
  lib.setLivePending(false);
  w.wake();
  await w.run(60_000);
  expect(waits(w)).toEqual([]);
});

// ---- found by P30.SS2.SH2.T8 in a window on the ROG
/** Two machines with an agent that works on each, heard from `at`. */
function crews(at = now) {
  const v = lib.liveValues();
  const when = new Date(at).toISOString();
  v.set("spacedocks", "rog.Orchard.listing", {
    name: "Orchard",
    path: "/work/orchard",
  });
  for (const [m, id] of [
    ["mac", "T1"],
    ["rog", "T2"],
  ]) {
    v.set("fleet", `${m}._.machine`, {
      os: "linux",
      reachable: true,
      watcher: { lastPassAt: when },
    });
    v.set("agents", `${m}.Orchard.${id}`, {
      task: id,
      name: `cmd-${id}`,
      kind: "commander",
      state: "working",
      at: when,
      live: { status: "working", at: when },
    });
  }
}
const running = (w: Any) =>
  w.said().find((x: string) => /\d+ working · \d+ waiting/.test(x)) ?? "";

test("the store away: the agents counted last stay, with their time, and are counted anew when it is back", async () => {
  fresh();
  crews();
  const w = newWindow();
  await w.run(20_000);
  expect(running(w)).toContain("2 working · 0 waiting");
  lib.setLiveState({ phase: "down", error: "no answer" });
  for (let i = 0; i < 12; i++) {
    w.wake();
    await w.run(10_000);
    expect([i, running(w)]).toEqual([
      i,
      expect.stringContaining("2 working · 0 waiting"),
    ]);
  }
  expect(running(w)).toContain("as of ");
  // Back, and the machines have not said anything new yet; then one of the two agents has ended.
  lib.setLiveState({ phase: "live", error: null });
  w.wake();
  await w.run(5_000);
  expect(running(w)).toContain("2 working · 0 waiting");
  crews();
  const v = lib.liveValues();
  v.set("agents", "rog.Orchard.T2", {
    task: "T2",
    name: "cmd-T2",
    kind: "commander",
    state: "done",
    at: new Date(now).toISOString(),
  });
  w.wake();
  await w.run(5_000);
  expect(running(w)).toContain("1 working · 0 waiting");
  expect(running(w)).not.toContain("as of ");
});

/** Six agents of the ROG, one for each thing an agent does, and one that works here; `only`: which of them the store still has. */
function allSorts(only = ["W1", "W2", "I1", "F1", "Q1", "S1"]) {
  crews();
  const v = lib.liveValues();
  const at = new Date(now).toISOString();
  v.set("agents", "rog.Orchard.T2", null);
  const all: [string, string, string, boolean][] = [
    ["W1", "doing", "working", false],
    ["W2", "doing", "working", false],
    ["I1", "doing", "idle", false],
    ["F1", "review", "idle", false],
    ["Q1", "doing", "blocked", false],
    ["S1", "doing", "", true],
  ];
  for (const [id, status, live, asleep] of all) {
    v.set("tasks", `rog.Orchard.${id}`, {
      id,
      level: "task",
      title: `Far job ${id}`,
      status,
    });
    if (!only.includes(id)) {
      v.set("agents", `rog.Orchard.${id}`, null);
      continue;
    }
    v.set("agents", `rog.Orchard.${id}`, {
      task: id,
      name: `cmd-${id}`,
      kind: "commander",
      state: "working",
      at,
      ...(asleep
        ? { asleep: true, sleptAt: at }
        : { live: { status: live, at } }),
    });
  }
}
/** The rows of the Dashboard's Working list, as "name: text", and the number on its tab. */
const workingNow = () =>
  dash
    .dashboardRows()
    .working.map((r: Any) => `${r.name}: ${r.text}`)
    .sort();
const tab = (w: Any, name: string) => {
  const said = w.said() as string[];
  return said[said.indexOf(name) + 1];
};

test("the store away: every count of the Agents card and the Working list stay as they were last", async () => {
  fresh();
  allSorts();
  const w = newWindow();
  await w.run(20_000);
  const before = running(w);
  expect(before).toBe(
    "3 working · 1 waiting for orders · 1 asks a question · 1 finished · 1 asleep",
  );
  expect(workingNow().length).toBe(3);
  expect(tab(w, "Working")).toBe("3");
  lib.setLiveState({ phase: "down", error: "no answer" });
  for (let i = 0; i < 12; i++) {
    w.wake();
    await w.run(10_000);
    expect([i, running(w).replace(/^as of [\d:]+ · /, "")]).toEqual([
      i,
      before,
    ]);
    expect([i, tab(w, "Working")]).toEqual([i, "3"]);
  }
  const names = workingNow().map((x: string) => x.split(":")[0]);
  expect(names).toEqual(["cmd-T1", "cmd-W1", "cmd-W2"]);
  // One nobody can see now says of when it is.
  expect(workingNow()[1]).toMatch(/Far job W1 · as of \d/);
  // Back, with something new from the ROG: what is so now, nothing twice and nothing kept.
  lib.setLiveState({ phase: "live", error: null });
  allSorts(["W1", "I1"]);
  w.wake();
  await w.run(5_000);
  expect(running(w)).toBe(
    "2 working · 1 waiting for orders · 0 finished · 0 asleep",
  );
  expect(tab(w, "Working")).toBe("2");
  expect(workingNow().join()).not.toContain("as of");
});

test("the store away before the Dashboard was opened: the counts are those of the last look at the crew", async () => {
  fresh();
  allSorts();
  lib.liveProjectsNow();
  lib.crewBrief(); // as the window looks every second, whatever page is open
  now += 5_000;
  setSystemTime(new Date(now));
  lib.setLiveState({ phase: "down", error: "no answer" });
  now += 90_000;
  setSystemTime(new Date(now));
  const w = newWindow();
  await w.run(20_000);
  expect(running(w)).toContain("3 working · 1 waiting for orders · 1 asks");
  expect(tab(w, "Working")).toBe("3");
});

test("a side read slower than its time is not begun over and over, and only the newest writes", async () => {
  fresh();
  const w = newWindow();
  await w.run(30_000);
  const wrote: number[] = [];
  const TAKES = 25_000;
  let runs = 0;
  dash.sideRead("test-slow", w.cx, async (cx: Any, newest: () => boolean) => {
    const n = ++runs;
    // The first is the slowest: it ends after the one begun in its place.
    await cx.sleep(n === 1 ? 4 * TAKES : TAKES);
    if (newest()) wrote.push(n);
  });
  for (let i = 0; i < 40; i++) {
    w.wake();
    await w.run(5_000);
  }
  expect(runs).toBeLessThanOrEqual(3); // given up after 10 s and 20 s; the third has 40 s
  expect(wrote).toEqual([runs]);
});

const usageReport = () => ({
  ok: true,
  json: {
    days: [
      {
        day: new Date(now).toLocaleDateString("sv-SE"),
        agents: { claude: { input: 1200, output: 34 } },
      },
    ],
  },
});
const stuck = (w: Any) =>
  w.said().filter((x: string) => /reading the (token use|failure log)/.test(x));

test("token use and failure log that no machine has reported are not said to be read for good", async () => {
  fresh();
  (globalThis as Any).__fvDashUsage.days = null;
  const w = newWindow();
  await w.run(600_000);
  expect(stuck(w)).toEqual([]);
  // The store goes away and comes back.
  lib.setLiveState({ phase: "down", error: "no answer" });
  w.wake();
  await w.run(40_000);
  lib.setLiveState({ phase: "live", error: null });
  w.wake();
  await w.run(120_000);
  expect(stuck(w)).toEqual([]);
});

test("a token report that comes in is on the tile at the draw its coming asks for", async () => {
  fresh();
  const U = (globalThis as Any).__fvDashUsage;
  Object.assign(U, { days: null, at: 0, busy: 0, sel: null });
  const w = newWindow();
  await w.run(600_000);
  w.wake(); // a draw just before it: the slow tiles have asked a moment ago
  await w.run(1_000);
  lib.liveValues().set("spend", "mac._.usage", usageReport());
  w.wake();
  await w.run(5_000);
  expect(U.days).not.toBeNull();
  U.days = null;
});

test("machines whose names differ only in their number are told apart", () => {
  const names = ["box-1", "box-2", "box-9.local"].map((m) =>
    lib.machineShort(m, "linux", []),
  );
  expect(names).toEqual(["box-1", "box-2", "box-9"]);
  expect(lib.machineShort("anna-laptop.local", "linux", [])).toBe("anna");
});
