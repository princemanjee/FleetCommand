// Task P30.SS1.SH1.T64, messages 15 and 16: after a switch of the look (each one starts the window's read again) a page stayed
// on "Reading this page". Every way out of the start ends the wait, a start that takes over keeps what was read, one whose
// question is never answered is made again, and a page that waits longer than 10 s says why and offers "Try again".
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
const cache: Any = await import(mod("pagecache.js"));
const { Workspace }: Any = await import(mod("workspace.js"));
const status: Any = await import(mod("status.js"));
const { Sidebar }: Any = await import(mod("sidebar.js"));

const HOME = "/t64look/fleet";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(10);
  return ok();
};
const never = () => new Promise<Any>(() => {});
const cx: Any = {
  spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
  timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
  notify: () => {},
};
const fill = () => (globalThis as Any).__fvFill;
let restore = () => {};
let joined: Any = null;
let homes = 0; // how often fleetctl was asked for the fleet home
let home: () => Promise<Any> = never;
beforeEach(() => {
  start.forgetHomeForTest(); // the module keeps the home fleetctl said, also from the test file before this one
  restore = mock.keepModState();
  forgetLive(lib, mock.sharedStore); // a window that knows of no store, whatever test file ran before
  joined = { machine: "pc", host: "127.0.0.1", wsPort: 65001 };
  homes = 0;
  home = never;
  mock.setReadTextFileHandler(async (p: string) =>
    p.endsWith("/live-store/join.json") && joined
      ? JSON.stringify(joined)
      : null,
  );
  mock.setExecHandler((_c: string, args: string[] = []) => {
    if (!args.join(" ").includes("fleet home")) return never();
    homes++;
    return home();
  });
  lib.setLiveState({});
  mock.sharedStore.set("mp.view", { kind: "tasks-page" });
});
afterEach(async () => {
  fill()?.fill?.stop();
  fill().pages = null;
  lib.claimJob("livestore"); // ends the start's loops
  // A start on its way ends over its stand-ins: without them it looks for the default home, which is this machine's own.
  await wait(30);
  lib.setLivePending(false);
  lib.setLiveStepper(null);
  lib.dropOldRuns(); // what is never answered here holds no program's place in the next test file
  mock.resetReadTextFileHandler();
  mock.resetWebSocketConnect();
  forgetLive(lib, mock.sharedStore);
  start.forgetHomeForTest();
  await wait(0);
  restore();
});
const remembered = () => mock.sharedStore.set("fv.copyHome", HOME);

describe("every way out of the start ends the wait", () => {
  test("its question for the fleet home is never answered: the next start asks again", async () => {
    mock.sharedStore.delete("fv.copyHome");
    start.startLiveStore(cx); // no home remembered: it waits for fleetctl
    expect(await until(() => homes === 1)).toBe(true);
    home = async () => ({
      code: 0,
      stdout: JSON.stringify({ home: HOME }),
      stderr: "",
    });
    lib.viewBegins("sidebar");
    lib.viewBegins("lcars-top"); // the look was switched
    start.startLiveStore(cx);
    expect(await until(() => !lib.liveWaiting())).toBe(true);
    expect(homes).toBe(2);
  });
  test("this machine joined a store", async () => {
    remembered();
    start.startLiveStore(cx);
    expect(lib.liveWaiting()).toBe(true);
    expect(await until(() => !lib.liveWaiting())).toBe(true);
  });
  test("it joined none", async () => {
    remembered();
    joined = null;
    home = async () => ({
      code: 0,
      stdout: JSON.stringify({ home: HOME }),
      stderr: "",
    });
    start.startLiveStore(cx);
    expect(await until(() => !lib.liveWaiting())).toBe(true);
    expect(lib.liveState().phase).toBe("off");
  });
  test("a newer start took over, once and twice within a second", async () => {
    remembered();
    for (const starts of [2, 3]) {
      for (let i = 0; i < starts; i++) {
        if (i) await wait(200);
        start.startLiveStore(cx, { why: "open" });
      }
      expect(await until(() => !lib.liveWaiting())).toBe(true);
      expect(await until(() => Boolean(fill().fill))).toBe(true);
    }
  });
  test("an older start that ends does not end the wait of the newer one", async () => {
    remembered();
    let answer = (_: Any) => {};
    mock.setReadTextFileHandler(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    start.startLiveStore(cx);
    const first = answer;
    start.startLiveStore(cx);
    first(null); // the older one goes on, and out
    await wait(50);
    expect(lib.liveWaiting()).toBe(true);
  });
  test("it hangs: it is made again by itself, and the wait ends even when none comes through", async () => {
    remembered();
    let reads = 0;
    mock.setReadTextFileHandler(() => {
      reads++;
      return never();
    });
    start.startLiveStore(cx, { lateMs: 60 });
    expect(await until(() => !lib.liveWaiting())).toBe(true);
    expect(reads).toBe(3);
  });
});

describe("a screen made anew by a switch of the look", () => {
  const G = globalThis as Any;
  const PROJECT = { slug: "local:one", name: "one", agents: [], tasks: [] };
  const still: Any = {
    ...cx,
    spawn: () => ({ is_done: () => false }), // its own read has not come through
    timer: { after: () => {}, every: () => ({ cancel() {} }) },
    focus_handle: () => ({}),
    bind_keys: () => {},
  };
  afterEach(() => {
    G.__fvLists.projects = undefined;
    G.__fvLists.machines = undefined;
    G.__fvLists.local = undefined;
    lib.setLivePages(null);
  });
  test("lists what the window last listed", () => {
    lib.keepLists({ projects: [PROJECT], machines: [{ name: "pc" }] });
    const side = new Sidebar();
    side.init(still);
    expect(side.projects).toEqual([PROJECT]);
    expect(side.listsRead).toBe(true);
    const bar = new status.Status();
    bar.init(still);
    expect(bar.projects).toEqual([PROJECT]);
    expect(bar.machines).toEqual([{ name: "pc" }]);
  });
  test("a read made while values are still coming in is kept only when it lists no less", () => {
    const two = [PROJECT, { ...PROJECT, slug: "far:two" }];
    lib.keepLists({ projects: [PROJECT] });
    lib.keepLists({ projects: two }, false);
    expect(lib.keptLists().projects).toEqual(two);
    lib.keepLists({ projects: [PROJECT] }, false);
    expect(lib.keptLists().projects).toEqual(two);
    lib.keepLists({ projects: [PROJECT] }); // one was removed
    expect(lib.keptLists().projects).toEqual([PROJECT]);
  });
  test("the bar keeps this computer's last figures, and asks again when an answer never comes", async () => {
    let asked = 0;
    mock.setExecHandler((_c: string, args: string[] = []) => {
      if (args.join(" ").includes("fleet home")) return home();
      if (!args.join(" ").includes("stats")) return never();
      asked++;
      const stdout = JSON.stringify({
        cpu: { usagePercent: 7 },
        memory: { usedBytes: 1, totalBytes: 2 },
        disk: { usedBytes: 1, totalBytes: 4 },
      });
      return Promise.resolve({ code: 0, stdout, stderr: "" });
    });
    home = async () => ({ code: 0, stdout: HOME, stderr: "" });
    lib.liveValues().set("fleet", "pc._.machine", { reachable: true });
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live", liveAt: Date.now() });
    lib.setLivePages({ ready: () => true });
    const first = new status.Status();
    first.init(still);
    first.busy = 0;
    first.localAt = 0;
    first.probeLocal(cx);
    expect(await until(() => first.s?.cpu === 7)).toBe(true);
    const next = new status.Status();
    next.init(still); // what it asks is lost
    expect(next.s).toMatchObject({ cpu: 7, ramTotal: 2 });
    expect(next.local.cpu).toEqual([7]);
    asked = 0;
    next.s = null;
    const now = Date.now;
    try {
      Date.now = () => now() + 5000;
      next.probeLocal(cx); // still waited for
      await wait(20);
      expect(asked).toBe(0);
      Date.now = () => now() + 40_000;
      next.probeLocal(cx);
      expect(await until(() => next.s?.cpu === 7)).toBe(true);
    } finally {
      Date.now = now;
    }
  });
  test("a first window has nothing to list yet, and does not say it read it", () => {
    const side = new Sidebar();
    side.init(still);
    expect(side.projects).toEqual([]);
    expect(side.listsRead).toBe(false);
  });
  test("reads again when its first read does not come through, once", () => {
    for (const done of [false, true]) {
      const timers: Any[] = [];
      let reads = 0;
      const at = {
        ...still,
        timer: {
          ...still.timer,
          after: (ms: number, f: Any) => timers.push([ms, f]),
        },
      };
      lib.watchData(at, () => {
        reads++;
        return { is_done: () => done };
      });
      expect(reads).toBe(1);
      const again = timers.filter(([ms]) => ms === lib.FIRST_AGAIN_MS);
      expect(again).toHaveLength(1);
      again[0][1](at);
      expect(reads).toBe(done ? 1 : 2);
    }
  });
});

describe("a question that gets no answer", () => {
  test("is asked again, and the start goes on with the answer", async () => {
    remembered();
    const asks = new Set<string>(); // the first question for each file is lost, the page's saved copy's too
    mock.setReadTextFileHandler((p: string) => {
      if (!asks.has(p)) {
        asks.add(p);
        return never();
      }
      return Promise.resolve(
        p.endsWith("/live-store/join.json") ? JSON.stringify(joined) : null,
      );
    });
    start.startLiveStore(cx, { askMs: 50 });
    expect(await until(() => !lib.liveWaiting())).toBe(true);
    expect(lib.liveHere()).toBe("pc");
  });
});

describe("a machine whose store is not known, or that joined none", () => {
  const bar = () => {
    const s = Object.create(status.Status.prototype);
    Object.assign(s, {
      projects: [],
      projectsFromCopy: false,
      machines: [],
      machinesRead: true,
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    const items: Any[] = s.items(new Proxy({}, { get: () => "#888888" }));
    const text = (id: string) => items.find((x) => x.id === id)?.text;
    return [text("fleet"), text("wait")];
  };
  test("the bar counts from its own records, and does not say reading for good", async () => {
    remembered();
    joined = null;
    mock.setReadTextFileHandler(never); // nothing says whether it joined
    start.startLiveStore(cx, { pendingMs: 100 });
    // While the counts are read the bar says so once: no second "reading" cell beside it (task P30.SS2.SH4.T5).
    expect(bar()).toEqual(["agents: reading…", undefined]);
    expect(await until(() => !lib.liveWaiting(), 1000)).toBe(true);
    expect(bar()).toEqual([
      "0 working · 0 waiting for orders · 0 finished · 0 asleep",
      "0 waiting for orders",
    ]);
    expect(start.PENDING_MAX_MS).toBeLessThanOrEqual(10_000);
  });
  test("the first fleet read, refused while that is not known, is made again within seconds", async () => {
    let reads = 0;
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      if (args.length) reads++;
      return {
        code: 0,
        stdout: JSON.stringify({ groups: [], terminals: [] }),
        stderr: "",
      };
    });
    (globalThis as Any).__fvStoreReset();
    lib.resetReads();
    lib.setLivePending(true);
    expect(await lib.fleetData()).toBeNull();
    expect(reads).toBe(0);
    lib.setLivePending(false);
    const now = Date.now;
    Date.now = () => now() + lib.REFUSED_RETRY_MS;
    try {
      expect((await lib.fleetData())?.groups).toHaveLength(1);
      expect(reads).toBeGreaterThan(0);
    } finally {
      Date.now = now;
      (globalThis as Any).__fvStoreReset();
      lib.resetReads();
    }
  });
});

describe("a start that takes over", () => {
  test("keeps the pages that were read", async () => {
    remembered();
    const v = lib.liveValues();
    v.set("fleet", "pc._.machine", { reachable: true });
    v.complete = true;
    lib.setLiveWho({ here: "pc" });
    lib.setLiveState({ phase: "live" });
    start.startLiveStore(cx);
    await fill().pages.plan().done({ save: false });
    expect(fill().pages.ready()).toBe(true);
    const before = fill().pages;
    start.startLiveStore(cx);
    expect(fill().pages).not.toBe(before);
    expect(fill().pages.ready()).toBe(true);
  });
  test("a load that had not ended is made again", async () => {
    let reads = 0;
    const o = {
      values: lib.liveValues(),
      cursors: new Map(),
      view: () => ({ kind: "tasks-page" }),
      project: () => null,
      meta: () => ({}),
      readFile: () => {
        reads++;
        return never();
      },
      writeFile: never,
      commit: never,
      sleep: never,
    };
    const a = cache.createPages(o);
    a.open();
    await wait(1);
    expect(reads).toBe(1);
    a.stop();
    const b = cache.createPages({ ...o, was: a.known() });
    expect(b.opening()).toBe(false);
    b.open();
    await wait(1);
    expect(reads).toBe(2);
    b.stop();
  });
  test("builds the projects again when it cut a build off", async () => {
    const v = lib.liveValues();
    v.set("fleet", "pc._.machine", { reachable: true });
    for (let i = 0; i < 4; i++)
      v.set("spacedocks", `pc.P${i}.listing`, {
        name: `P${i}`,
        path: `/p${i}`,
      });
    v.complete = true;
    lib.setLiveWho({ here: "pc" });
    lib.setLiveState({ phase: "live" });
    const now = Date.now;
    let t = now();
    lib.setLiveStepper({ sleep: never });
    Date.now = () => {
      t += 30; // every step fills its slice
      return t;
    };
    try {
      lib.runProjectsBuild(never); // cut off at its first pause
      lib.setLiveStepper({ sleep: async () => {} });
      expect(lib.projectsBuildWanted()).toBe(true);
      expect(await lib.runProjectsBuild(async () => {})).toBe(true);
      expect(lib.liveProjectsNow()).toHaveLength(4);
    } finally {
      Date.now = now;
    }
  });
});

describe("a page that waits longer than 10 s", () => {
  test("says why, and Try again starts the read again", () => {
    const ws = Object.create(Workspace.prototype);
    ws.waitFrom = Date.now() - lib.WAIT_SAID_MS + 1000;
    expect(ws.waitedLong()).toBe(false);
    ws.waitFrom = Date.now() - lib.WAIT_SAID_MS;
    expect(ws.waitedLong()).toBe(true);
    lib.setLivePending(true);
    expect(lib.pageWaitWhy()).toContain("still finding out");
    lib.setLivePending(false);
    lib.setLiveState({ phase: "down", error: "The live store is away." });
    expect(lib.pageWaitWhy()).toBe("The live store is away.");
    let again = 0;
    lib.setLiveRetry(() => again++);
    lib.liveRetry();
    expect(again).toBe(1);
    lib.setLiveRetry(null);
  });
});
