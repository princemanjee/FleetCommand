// Task P30.SS2.SH2.T8, supervisor's message 18: a second look at P30.SS2.SH1.T11's commits after d6e34bc2 (the Dashboard's one
// wait rule, lib.js), tests only, to break them. The window below is T11's own (test/p30-t11-charts-reading.test.ts): a view is
// drawn only when told to, its work and timers end with it, and any one step handed to the runtime can be lost.
// These tests are written against T11's code (origin/fleet/cmd/P30.SS2.SH1.T11); each one that fails there is a find.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { logLine } from "../src/livestore-keys.ts";
import { eventsForScreen } from "../src/screen-helpers.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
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

/** `lose(n, kind)`: whether the n-th step handed to the runtime (a timer, a sleep, a spawned body) never comes. */
function newWindow(lose: (n: number, kind: string) => boolean = () => false) {
  const held = new Map<unknown, Any>();
  let timers: { at: number; no: number; f: () => void }[] = [];
  let steps = 0;
  let alive = true;
  let draws = 0;
  const later = (ms: number, kind: string, f: () => void) => {
    const no = ++steps;
    if (alive && !lose(no, kind)) timers.push({ at: now + ms, no, f });
  };
  const add = (render: (cx: Any) => unknown) => {
    const o: Any = { dirty: true, tree: null, render };
    o.cx = {
      notify: (e?: unknown) => {
        if (alive) (e ? held.get(e) : o).dirty = true;
      },
      sleep: (ms: number) =>
        new Promise<void>((r) => later(ms, "sleep", () => r())),
      spawn: (fn: Any) => {
        if (alive && !lose(++steps, "spawn"))
          void Promise.resolve(fn(o.cx)).catch(() => {});
      },
      timer: {
        after: (ms: number, fn: Any) => later(ms, "timer", () => fn(o.cx)),
        every: () => ({ cancel: () => {} }),
      },
      new: (Class: Any, props: unknown) => {
        const view = new Class();
        const c = add((cx) => view.render(cx));
        view.init?.(props, c.cx);
        const entity = { entity: true };
        held.set(entity, c);
        return entity;
      },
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
        o.tree = o.render(o.cx);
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
      page.tree = page.render(page.cx);
    }
    walk(page.tree, null);
  };
  return {
    steps: () => steps,
    draws: () => draws,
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

// waitAgain draws the page again after 1, 2, 4 … 128 s and then never, and begins counting anew only once nothing waits. The
// store away for some minutes uses all eight while the page waits; when it is back, one step lost of the reads that follow
// has nothing left to draw the page again, and the charts stay on "Reading" though no step is lost after it.
test("the store away for five minutes, then one step lost after it is back: the charts still come", async () => {
  const stuck: number[] = [];
  for (let k = 1; k <= 40; k++) {
    fresh();
    lib.setLivePending(true);
    let from = Number.POSITIVE_INFINITY;
    const w = newWindow((n) => n === from + k);
    await w.run(300_000);
    lib.setLivePending(false);
    from = w.steps();
    w.wake(); // the store's values come in: the page is drawn once
    await w.run(3 * 3_600_000); // three hours: for good, not late
    if (waits(w).length) stuck.push(k);
  }
  expect(stuck).toEqual([]);
});

// The same with no step lost: control, so a failure above is the lost step's.
test("control: the store away for five minutes, nothing lost: the charts come", async () => {
  fresh();
  lib.setLivePending(true);
  const w = newWindow();
  await w.run(300_000);
  lib.setLivePending(false);
  w.wake();
  await w.run(120_000);
  expect(waits(w)).toEqual([]);
});

// lib.js wholeRead joins the last whole read of a local ledger (LEDGER_BASE) and the live copy's part (its newest CHAT_LINES
// lines) where the part's lines are newer than the read's last. While the project is in view its ledger is not read whole
// again, so once more than CHAT_LINES lines came meanwhile, those between the read's end and the part's first are in neither:
// eventsRead (the Map's agents that ended) gets a list with a hole in it and says it is whole.
test("a project in view while 500 lines come: what eventsRead gives has no hole in it", async () => {
  fresh();
  const slug = "local:Harbour";
  const T0 = START - 3_600_000;
  const ledger: Record<string, unknown>[] = [];
  const add = (i: number) => {
    const r = {
      v: 1,
      id: `r${i}`,
      ts: new Date(T0 + i * 1000).toISOString(),
      kind: "message.say",
      actor: "first-mate",
      data: { from: "first-mate", to: "admiral", text: `line ${i}` },
    };
    ledger.push(r);
    return r;
  };
  for (let i = 0; i < 10; i++) add(i);
  setReadTextFileHandler(async (path) => {
    if (/events\.jsonl$/.test(path)) throw new Error("larger than 1 MiB");
    return null;
  });
  setExecHandler(async (_c, args = []) => {
    const a = args.map(String);
    const i = a.indexOf("events");
    if (i < 0) return { code: 1, stdout: "", stderr: "no" };
    const limit = Number(a[a.indexOf("--limit") + 1]);
    const older = a.includes("--older-days")
      ? Number(a[a.indexOf("--older-days") + 1])
      : 0;
    return {
      code: 0,
      stdout: JSON.stringify(eventsForScreen(ledger as never, limit, older)),
      stderr: "",
    };
  });
  try {
    lib.cacheSpacedocks([
      { slug, name: "Harbour", fleet: "local", path: "/work/harbour" },
    ]);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLivePages({
      ready: () => true,
      baseReady: () => true,
      opening: () => false,
      chatReady: () => true,
      chatRead: () => true,
    });
    // Not in view: its ledger is read whole.
    sharedStore.set("mp.project", "local:Other");
    expect((await lib.loadEvents(slug)).length).toBe(10);
    // In view; 500 lines come, and the live copy keeps its newest 400.
    sharedStore.set("mp.project", slug);
    const v = lib.liveValues();
    for (let i = 10; i < 510; i++) {
      const r = add(i);
      if (i >= 110) v.set("log", `mac.Harbour.${r.id}`, logLine(r as never));
    }
    await lib.loadEvents(slug);
    const got = lib.eventsRead(slug);
    if (got !== null) {
      // Whatever it holds, no line is missing between its first and its last.
      const n = got.map((e: Any) => Number(String(e.id).slice(1)));
      const holes = n.filter(
        (x: number, k: number) => k > 0 && x !== n[k - 1] + 1,
      );
      expect(holes).toEqual([]);
    }
  } finally {
    for (let i = 110; i < 510; i++)
      lib.liveValues().set("log", `mac.Harbour.r${i}`, undefined);
    lib.setLivePages(null);
    lib.clearSpacedockCache();
    resetReadTextFileHandler();
  }
});
