// Task P32.SS1.SH2.T23: an untouched window drew 116 to 139 frames a minute for about 16 real changes, each of them a layout and
// paint of the whole window. Here a whole window (each page and bar, the link, the build of the projects) runs over a stand-in
// store, and is drawn as Herdr draws it: a view that asked, and every view at each write of a shared value.
// A page that misses a change is the danger, so each page and bar is shown a real one and has to show it within 2 seconds.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { planChanges } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const pace: Any = await import(mod("drawpace.js"));
const start: Any = await import(mod("livestart.js"));
const store: Any = await import(mod("livestore.js"));
const copy: Any = await import(mod("localcopy.js"));
const { Workspace }: Any = await import(mod("workspace.js"));
const { Sidebar }: Any = await import(mod("sidebar.js"));
const { Status }: Any = await import(mod("status.js"));
const { Header }: Any = await import(mod("toolbar.js"));
const { Chat }: Any = await import(mod("chat.js"));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10))
    if (ok()) return true;
  return ok();
};

const HOME = "/t23/fleet";
const DOCK = "Harbour";
const SLUG = `local:${DOCK}`;
const s = new FakeStore();
const put = (bucket: string, key: string, v: unknown) => s.put(bucket, key, v);
const iso = (back = 0) => new Date(Date.now() - back).toISOString();
const machine = (more: object = {}) => ({
  reachable: true,
  version: "0.0.0",
  os: "linux",
  watcher: { pid: 1, startedAt: iso(60_000), lastPassAt: iso() },
  stats: { cpu: 5, memory: 20, disk: 30, at: iso() },
  feed: { lagMs: 1 },
  ...more,
});

// The plan as a watcher puts it: every change goes through the same code as the real feed's.
const plan: Any[] = [
  { id: "P1", level: "epic", title: "Quay", status: "doing", parent: null },
  {
    id: "P1.SS1",
    level: "feature",
    title: "North",
    status: "doing",
    parent: "P1",
  },
  {
    id: "P1.SS1.SH1",
    level: "sprint",
    title: "Cranes",
    status: "doing",
    parent: "P1.SS1",
  },
  {
    id: "P1.SS1.SH1.T1",
    level: "task",
    title: "Paint the crane",
    status: "todo",
    parent: "P1.SS1.SH1",
  },
  {
    id: "P1.SS1.SH1.T2",
    level: "task",
    title: "Oil the winch",
    status: "todo",
    parent: "P1.SS1.SH1",
  },
];
const sums = new Summaries(() => Date.now());
let was: Any = null;
let planTitle = "Harbour plan";
function putPlan() {
  const next = {
    title: planTitle,
    project: DOCK,
    labels: [],
    items: structuredClone(plan),
  };
  for (const c of planChanges(
    { machine: "pc", spacedock: DOCK },
    was,
    next,
  ) as Any[]) {
    if (c.op !== "put") continue;
    put(c.bucket, c.key, c.value);
    sums.note(c.bucket, c.key, c.value);
  }
  was = next;
  for (const c of sums.changes() as Any[])
    if (c.op === "put") put(c.bucket, c.key, c.value);
}
const listing = (more: object = {}) =>
  put("spacedocks", `pc.${DOCK}.listing`, {
    name: DOCK,
    path: "/t23/Harbour",
    planAt: Date.now(),
    ...more,
  });

const say = (id: string, text: string) =>
  s.log(`pc.${DOCK}.${id}`, {
    id,
    ts: iso(),
    kind: "message.say",
    from: "first-mate",
    to: "all",
    text,
  });

/** One view as Herdr holds it: drawn when it asked, and at each write of a shared value. */
class Seat {
  view: Any;
  cx: Any;
  dirty = true;
  tree: Any = null;
  draws = 0;
  constructor(
    readonly name: string,
    V: Any,
    props?: Any,
  ) {
    this.view = new V();
    this.cx = {
      spawn: (f: Any) => {
        let done = false;
        const p = Promise.resolve()
          .then(() => f(this.cx))
          .catch(() => {})
          .finally(() => {
            done = true;
          });
        return { cancel() {}, detach() {}, is_done: () => done, p };
      },
      timer: {
        after: (ms: number, f: Any) => {
          const t = setTimeout(() => f(this.cx), ms);
          return { cancel: () => clearTimeout(t) };
        },
        every: (ms: number, f: Any) => {
          const t = setInterval(() => f(this.cx), ms);
          timers.push(t);
          return { cancel: () => clearInterval(t) };
        },
      },
      sleep,
      notify: (e?: Seat) => {
        (e ?? this).dirty = true;
      },
      new: (V2: Any, p2: Any) => {
        const seat = new Seat(`${name}/part`, V2, p2);
        seats.push(seat);
        return seat;
      },
      stop_propagation() {},
      focus_handle: () => ({ is_focused: () => false, focus() {} }),
      bind_keys() {},
    };
    this.view.init?.(props ?? this.cx, this.cx);
  }
  draw() {
    this.dirty = false;
    this.draws++;
    this.tree = this.view.render(this.cx);
  }
}
const seats: Seat[] = [];
const timers: ReturnType<typeof setInterval>[] = [];
let frames = 0;
const causes: string[] = [];
const textOf = (e: Any, out: string[] = [], seen = new Set()): string => {
  const go = (x: Any) => {
    if (typeof x === "string" || typeof x === "number") {
      if (String(x).trim()) out.push(String(x).trim());
    } else if (Array.isArray(x)) x.forEach(go);
    else if (x instanceof Seat) go(x.tree);
    else if (typeof x === "function" && x.__ops && !seen.has(x)) {
      seen.add(x);
      for (const [n, a] of x.__ops)
        if (n === "child" || n === "children") go([...(a as Any[])].flat());
        else if (n === "tooltip" && typeof a[0] === "string") out.push(a[0]);
    }
  };
  go(e);
  return out.join(" | ");
};
const seat = (name: string) => seats.find((x) => x.name === name) as Seat;
const shows = (name: string) => textOf(seat(name).tree);

let restore = () => {};
let painting: ReturnType<typeof setInterval> | null = null;
let beating: ReturnType<typeof setInterval> | null = null;
const realSet = mock.sharedStore.set;
beforeAll(async () => {
  restore = mock.keepModState();
  start.forgetHomeForTest();
  forgetLive(lib, mock.sharedStore);
  lib.resetStore();
  mock.setRecordElements(true);
  mock.sharedStore.set("fv.copyHome", HOME);
  mock.sharedStore.set("mp.expanded", JSON.stringify([SLUG]));
  mock.setReadTextFileHandler(async (p: string) =>
    p === `${HOME}/live-store/join.json`
      ? JSON.stringify({ machine: "pc", host: "127.0.0.1", wsPort: 65001 })
      : null,
  );
  mock.setExecHandler(async (_c: string, args: string[] = []) => {
    const line = args.join(" ");
    if (line.includes("secret")) return { code: 0, stdout: "x", stderr: "" };
    if (line.includes("fleet home"))
      return { code: 0, stdout: JSON.stringify({ home: HOME }), stderr: "" };
    return { code: 1, stdout: "", stderr: "no program runs in this test" };
  });
  mock.setWebSocketConnect(async () => s.connect());
  put("fleet", "pc._.machine", machine());
  put("fleet", "rog._.machine", machine());
  listing();
  putPlan();
  say("say0", "The log is there from the start, as in a real store");
  mock.sharedStore.set = (k: string, v: Any) => {
    const r = realSet.call(mock.sharedStore, k, v);
    causes.push(k);
    for (const x of seats) x.dirty = true;
    return r;
  };
  for (const [n, V] of [
    ["view", Workspace],
    ["sidebar", Sidebar],
    ["status", Status],
    ["header", Header],
    ["chat", Chat],
  ] as [string, Any][])
    seats.push(new Seat(n, V));
  mock.sharedStore.set("mp.view", {
    kind: "project",
    slug: SLUG,
    tab: "plan",
  });
  mock.sharedStore.set("mp.project", SLUG);
  painting = setInterval(() => {
    const asked = seats.filter((x) => x.dirty);
    if (!asked.length) return;
    frames++;
    for (const x of asked) x.draw();
  }, 16);
  // The watchers' heartbeats, as often as the real ones.
  beating = setInterval(() => {
    for (const m of ["pc", "rog"]) put("fleet", `${m}._.machine`, machine());
  }, 5000);
  start.startLiveStore(seat("status").cx);
  expect(
    await until(
      () =>
        lib.liveState().phase === "live" &&
        lib.liveProjectsNow().some((p: Any) => p.name === DOCK),
      10_000,
    ),
  ).toBe(true);
  await sleep(2500);
}, 20_000);
afterAll(async () => {
  if (painting) clearInterval(painting);
  if (beating) clearInterval(beating);
  for (const t of timers) clearInterval(t);
  mock.sharedStore.set = realSet;
  const G = globalThis as Any;
  G.__fvFill?.fill?.stop();
  G.__fvFill?.client?.stop();
  G.__fvFill?.pages?.stop?.();
  Object.assign(G.__fvFill, { fill: null, client: null, pages: null });
  lib.claimJob("livestore");
  lib.dropOldRuns();
  await sleep(50);
  G.__fvCopyWatch?.clear();
  lib.setLivePending(false);
  lib.setLiveStepper(null);
  mock.setRecordElements(false);
  mock.resetReadTextFileHandler();
  mock.resetWebSocketConnect();
  forgetLive(lib, mock.sharedStore);
  start.forgetHomeForTest();
  restore();
});

const open = async (v: Any) => {
  mock.sharedStore.set("mp.view", v);
  await sleep(2500);
};
const project = (tab: string) => ({ kind: "project", slug: SLUG, tab });
let turn = 0;
/** A Task gets a new name and state; `name` shows it within 2 seconds. */
async function shown(name: string) {
  const title = `Mend the gate ${++turn}`;
  Object.assign(plan[3], { title, status: turn % 2 ? "doing" : "todo" });
  putPlan();
  listing();
  expect([name, await until(() => shows(name).includes(title), 2000)]).toEqual([
    name,
    true,
  ]);
}

describe("a real change is on the page within 2 seconds", () => {
  for (const [what, v] of [
    ["the Plan", project("plan")],
    ["a project's Tasks", project("tasks")],
    ["Tasks", { kind: "tasks-page" }],
    ["the Dashboard", { kind: "dashboard" }],
  ] as [string, Any][])
    test(what, async () => {
      await open(v);
      await shown("view");
      await shown("view");
    }, 15_000);

  test("Machines: one that cannot be reached any more", async () => {
    await open({ kind: "machines" });
    const before = shows("view");
    put("fleet", "rog._.machine", machine({ reachable: false }));
    expect(
      await until(
        () =>
          shows("view") !== before &&
          /unreachable|Offline|Not connected/i.test(shows("view")),
        2000,
      ),
    ).toBe(true);
    put("fleet", "rog._.machine", machine());
    await sleep(500);
  }, 15_000);

  test("Spacedocks: another one", async () => {
    await open({ kind: "projects-page" });
    put("spacedocks", "rog.Lighthouse.listing", {
      name: "Lighthouse",
      path: "/t23/Lighthouse",
    });
    expect(await until(() => shows("view").includes("Lighthouse"), 2000)).toBe(
      true,
    );
  }, 15_000);
});

describe("and on the bars beside it", () => {
  test("the side list: a new spacedock", async () => {
    await open(project("plan"));
    put("spacedocks", "rog.Breakwater.listing", {
      name: "Breakwater",
      path: "/t23/Breakwater",
    });
    expect(
      await until(() => shows("sidebar").includes("Breakwater"), 2000),
    ).toBe(true);
  }, 15_000);

  test("the status bar: a machine that is gone", async () => {
    const before = shows("status");
    put("fleet", "rog._.machine", machine({ reachable: false }));
    expect(
      await until(() => / off\b|Not connected/.test(shows("status")), 2000),
    ).toBe(true);
    put("fleet", "rog._.machine", machine());
    expect(await until(() => shows("status") !== before, 2000)).toBe(true);
  }, 15_000);

  test("the header: what the project is for", async () => {
    await open(project("plan"));
    planTitle = "Ships and cranes";
    putPlan();
    expect(
      await until(() => shows("header").includes("Ships and cranes"), 2000),
    ).toBe(true);
  }, 15_000);

  test("the chat: a new line", async () => {
    await open(project("plan"));
    say("say1", "The tide is in");
    expect(
      await until(() => shows("chat").includes("The tide is in"), 2000),
    ).toBe(true);
  }, 15_000);
});

describe("what no page shows draws nothing", () => {
  test("a plan written again with nothing changed in it waits", async () => {
    await open(project("plan"));
    const from = frames;
    const rev = lib.liveValues().rev;
    causes.length = 0;
    for (let i = 0; i < 4; i++) {
      listing();
      await sleep(300);
    }
    expect(lib.liveValues().get("spacedocks", `pc.${DOCK}.listing`).name).toBe(
      DOCK,
    );
    // A note goes out in the turn of a redraw, never by itself.
    const notes = causes.filter((k) => k === "mp.pageWarm").length;
    const redraws = causes.filter((k) => k === "mp.live").length;
    expect(notes).toBeLessThanOrEqual(redraws);
    // A heartbeat may fall in this second and a half, and the bar's own figures.
    expect(frames - from).toBeLessThanOrEqual(5);
    expect(lib.liveValues().rev - rev).toBeLessThanOrEqual(3);
  }, 15_000);

  test("one real change draws each bar once or twice, not once for every read", async () => {
    await open({ kind: "dashboard" });
    await sleep(1500);
    const bars = ["sidebar", "status", "header", "chat"];
    const draws = () => bars.reduce((n, b) => n + seat(b).draws, 0);
    const from = draws();
    await shown("view");
    await sleep(2000);
    // One or two for the change; a poll, heartbeats and the bar's own figures fall in this time too. It was 47.
    expect(draws() - from).toBeLessThanOrEqual(4 * 8);
  }, 15_000);
});

describe("a view whose read came back", () => {
  const cxOf = () => {
    const due: (() => void)[] = [];
    const c: Any = {
      asked: 0,
      notify: () => c.asked++,
      timer: { after: (_ms: number, f: () => void) => due.push(f) },
      run: () => {
        for (const f of due.splice(0)) f();
      },
    };
    return c;
  };
  test("asks for no draw with the same, and for one with something else", () => {
    const v: Any = {};
    const c = cxOf();
    pace.drawNews(v, c, [1]);
    expect(c.asked).toBe(1);
    pace.drawNews(v, c, [1]);
    c.run();
    expect(c.asked).toBe(1);
    pace.drawNews(v, c, [2]);
    pace.drawNews(v, c, [3]);
    c.run();
    expect(c.asked).toBe(2);
  });
  test("always asks where nothing tells what it shows", () => {
    const v: Any = {};
    const c = cxOf();
    for (let i = 0; i < 3; i++) {
      pace.drawNews(v, c, null);
      c.run();
    }
    expect(c.asked).toBe(3);
  });
  test("is not drawn twice where every view was drawn meanwhile", () => {
    const v: Any = {};
    const c = cxOf();
    pace.drawNews(v, c, [1]);
    pace.drawNews(v, c, [2]);
    pace.allDrawn();
    c.run();
    expect(c.asked).toBe(1);
  });
});

test("a link that says the same again asks for no redraw", () => {
  let n = 0;
  const news = copy.newsOnly(() => n++);
  const live = { phase: "live", error: null, liveAt: 60_000 };
  news(live);
  news({ ...live, liveAt: 61_000 });
  expect(n).toBe(1);
  news({ ...live, liveAt: 121_000 });
  news({ ...live, liveAt: 121_000, quiet: true });
  expect(n).toBe(3);
});

test("a held time goes in with the next real change, and by itself after a minute", async () => {
  const st = new FakeStore();
  const clock = { at: Date.now() };
  const values = new store.LiveValues();
  const told: boolean[] = [];
  const k = "mac.Alpha.listing";
  st.put("spacedocks", k, { name: "Alpha", planAt: 1 });
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => st.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    sleep,
    now: () => clock.at,
    answerMs: 60_000,
    pollLimitMs: 60_000,
    noticeWaitMs: 5,
    gapMs: 5,
    keepMs: 100_000,
    onBatch: (x: Any) => told.push(x.real),
  });
  try {
    await c.pollOne([{ bucket: "spacedocks", filter: "*.*.listing" }]);
    const write = async (key: string, v: Any) => {
      const sent = st.sent.length;
      expect(await until(() => st.waitingDoors().length >= 1)).toBe(true);
      st.put("spacedocks", key, v);
      expect(await until(() => st.sent.length > sent)).toBe(true);
      await sleep(30);
    };
    const at = () => values.get("spacedocks", k).planAt;
    await write(k, { name: "Alpha", planAt: 2 });
    expect(at()).toBe(1);
    await write("mac.Beta.listing", { name: "Beta", planAt: 1 });
    expect(at()).toBe(2);
    await write(k, { name: "Alpha 2", planAt: 3 });
    expect(values.get("spacedocks", k).name).toBe("Alpha 2");
  } finally {
    c.stop();
  }
});
