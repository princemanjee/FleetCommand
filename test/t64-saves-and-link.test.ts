// Task P30.SS1.SH1.T64, the review of 25 Dec: how old a restarted window's page says it is, what becomes of a save that was
// cut off, left out or failed, and how the window's link goes on over a switch of the look, an idle time and a slow disk.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";
import * as mock from "./herdr-mod-mock.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href;
const lib: Any = await import(mod("lib.js"));
const start: Any = await import(mod("livestart.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const { Workspace }: Any = await import(mod("workspace.js"));

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(10);
  return ok();
};
const never = () => new Promise<Any>(() => {});
const seeded = () => {
  const s = new FakeStore();
  for (const m of ["pc", "mac"])
    s.put("fleet", `${m}._.machine`, {
      reachable: true,
      watcher: { lastPassAt: new Date().toISOString() },
    });
  s.put("spacedocks", "mac.Alpha.listing", { name: "Alpha" });
  s.put("spacedocks", "mac.Alpha.summary", { open: [], recent: [] });
  s.put("tasks", "mac.Alpha.T1", { id: "T1", status: "todo" });
  return s;
};

/** A window over `files`, the caches kept on disk; its clock is an hour on at each read, so what every page shares is saved. */
function windowOn(s: FakeStore, files: Map<string, string>, over: Any = {}) {
  const values = new store.LiveValues();
  const cursors = new Map();
  const at = {
    view: { ...WHOLE_PAGE } as Any,
    project: "Alpha" as string | null,
  };
  const saved: string[] = [];
  let hours = 0;
  const pages = cache.createPages({
    values,
    cursors,
    view: () => at.view,
    project: () => (at.project ? { name: at.project, machine: "mac" } : null),
    meta: () => ({ here: "pc", home: "mac" }),
    readFile: async (page: string, name: string) =>
      files.get(`${page}/${name}`) ?? null,
    writeFile: async (name: string, text: string) => void files.set(name, text),
    commit: async (name: string, page: string) => {
      const index = files.get(name) as string;
      const { id, liveParts } = JSON.parse(index);
      files.set(`${page}/last.json`, index);
      for (let i = 0; i < liveParts; i++)
        files.set(
          `${page}/part.${id}.${i}.json`,
          files.get(`live-last.${id}.${i}.tmp`) as string,
        );
      saved.push(page);
    },
    now: () => Date.now() + hours * 3_600_000,
    sleep: wait,
    ...over,
  });
  const client = clientOf(s, values, cursors);
  return {
    values,
    at,
    pages,
    saved,
    async poll(how?: Any) {
      hours++;
      const plan = pages.plan();
      const r = await client.pollOne(plan.reads);
      expect(r.ok).toBe(true);
      await plan.done(how);
    },
  };
}
const beat = (s: FakeStore) =>
  s.put("fleet", "mac._.machine", { reachable: true, n: Math.random() });

describe("a restarted window says how old its page is", () => {
  test("by the page's last read, though nothing had moved on it since it was saved", async () => {
    const s = seeded();
    const files = new Map<string, string>();
    const a = windowOn(s, files);
    await a.pages.open();
    await a.poll();
    const first = a.values.asOf;
    await wait(20);
    beat(s);
    await a.poll();
    expect(a.values.asOf).toBeGreaterThan(first);
    // Only what every page shares was saved again.
    expect(a.saved.filter((p) => p === a.pages.current())).toHaveLength(1);
    const b = windowOn(s, files);
    await b.pages.open();
    expect(b.values.keys("tasks")).toEqual(["mac.Alpha.T1"]);
    expect(b.values.asOf).toBe(a.values.asOf);
  });

  test("by its own time where its last save failed, and a page not read lately says its older one", async () => {
    const s = seeded();
    const files = new Map<string, string>();
    const a = windowOn(s, files);
    await a.pages.open();
    await a.poll();
    const first = a.values.asOf;
    await wait(20);
    a.at.view = { kind: "dashboard" };
    beat(s);
    await a.poll();
    // The Tasks page was read at `first` and never since.
    const b = windowOn(s, files);
    await b.pages.open();
    expect(b.values.asOf).toBe(first);
  });
});

describe("a save", () => {
  const own = "project";
  /** A window whose save of the open page does `f` in place of the first commit. */
  const failing = async (f: () => Promise<void>) => {
    const s = seeded();
    const files = new Map<string, string>();
    const plain = windowOn(s, files);
    const tried: string[] = [];
    let first = true;
    const w = windowOn(s, files, {
      commit: async (_n: string, page: string) => {
        tried.push(page);
        if (page === w.pages.current() && first) {
          first = false;
          await f();
        }
      },
    });
    expect(plain.pages.current()).toContain(own.slice(0, 5));
    await w.pages.open();
    return {
      w,
      tried,
      mine: () => tried.filter((p) => p === w.pages.current()),
    };
  };

  test("cut off at its end is made again after the next read, though nothing moved", async () => {
    const { w, mine } = await failing(never);
    void w.poll();
    expect(await until(() => mine().length === 1)).toBe(true);
    await wait(10);
    await w.poll();
    expect(mine()).toHaveLength(2);
    await w.poll();
    expect(mine()).toHaveLength(2); // it ended: nothing is owed
  });

  test("that failed is made again after the next read, though nothing moved", async () => {
    const { w, mine } = await failing(async () => {
      throw new Error("the disk is full");
    });
    await w.poll();
    expect(mine()).toHaveLength(1);
    await w.poll();
    expect(mine()).toHaveLength(2);
    await w.poll();
    expect(mine()).toHaveLength(2);
  });

  test("left out while another runs is made after the next read, of a page and a chat that hold nothing too", async () => {
    const s = seeded();
    s.put("spacedocks", "mac.Empty.listing", { name: "Empty" });
    const w = windowOn(s, new Map());
    await w.pages.open();
    await w.poll(); // the shared part and Alpha are saved
    w.at.view = { kind: "project", slug: "mac:Empty", tab: "plan" };
    w.at.project = "Empty";
    const was = w.saved.length;
    await w.poll({ save: false });
    expect(w.saved).toHaveLength(was);
    await w.poll();
    const now = w.saved.slice(was);
    expect(now).toContain(w.pages.current());
    expect(now.some((p) => /^chat/.test(p))).toBe(true);
  });
});

describe("the start", () => {
  const HOME = "/t64link/fleet";
  const G = globalThis as Any;
  const cx: Any = {
    spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
    timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
    notify: () => {},
  };
  const steps = () => (G.__fvCopyTrace as string[]).join("\n");
  let restore = () => {};
  let s: FakeStore;
  let writes: () => Promise<Any>;
  beforeEach(() => {
    start.forgetHomeForTest(); // the module keeps the home fleetctl said, also from the test file before this one
    restore = mock.keepModState();
    s = seeded();
    writes = async () => {};
    mock.sharedStore.set("fv.copyHome", HOME);
    mock.sharedStore.set("mp.view", { ...WHOLE_PAGE });
    mock.setReadTextFileHandler(async (p: string) =>
      p === `${HOME}/live-store/join.json`
        ? JSON.stringify({ machine: "pc", host: "127.0.0.1", wsPort: 65001 })
        : null,
    );
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      const line = args.join(" ");
      if (line.includes("live-save")) await writes();
      const out = line.includes("secret get")
        ? "x"
        : line.includes("fleet home")
          ? JSON.stringify({ home: HOME })
          : "{}";
      return { code: 0, stdout: `${out}\n`, stderr: "" };
    });
    mock.setWebSocketConnect((async () => s.connect()) as Any);
    lib.setLiveState({});
  });
  afterEach(async () => {
    G.__fvFill?.fill?.stop();
    G.__fvFill.pages = null;
    lib.claimJob("livestore"); // ends the start's loops
    // A start on its way ends over its stand-ins: without them it looks for the default home, which is this machine's own.
    await wait(30);
    lib.setLivePending(false);
    lib.setLiveStepper(null);
    lib.setLiveRetry(null);
    lib.dropOldRuns();
    mock.setRecordElements(false);
    mock.resetReadTextFileHandler();
    mock.resetWebSocketConnect();
    forgetLive(lib, mock.sharedStore);
    start.forgetHomeForTest();
    await wait(0);
    restore();
  });
  const live = () => until(() => lib.liveState().phase === "live");

  test("after a switch of the look goes on with the link: live, its last answer known, and no machine is silent", async () => {
    start.startLiveStore(cx);
    expect(await live()).toBe(true);
    const at = lib.liveState().liveAt;
    // The store takes its time to answer the new views.
    mock.setWebSocketConnect(never as Any);
    const said: string[] = [];
    const set = lib.liveState().polls;
    start.startLiveStore(cx);
    for (let i = 0; i < 60; i++) {
      await wait(10);
      said.push(lib.liveState().phase);
    }
    expect(set).toBeGreaterThan(0);
    expect(new Set(said)).toEqual(new Set(["live"]));
    expect(lib.liveState().liveAt).toBe(at);
    expect(lib.liveState().polls).toBe(0); // the new link's own state, not the old one's
    expect(lib.silentSince("mac")).toBeUndefined();
    expect(mock.sharedStore.get("mp.live")).toMatchObject({ phase: "live" });
  });

  test("the first link of a window, and one started again because it hung, says it reads", async () => {
    mock.setWebSocketConnect(never as Any);
    start.startLiveStore(cx);
    expect(
      await until(() => /loading|connecting/.test(lib.liveState().phase ?? "")),
    ).toBe(true);
    mock.setWebSocketConnect((async () => s.connect()) as Any);
    start.startLiveStore(cx);
    expect(await live()).toBe(true);
    mock.setWebSocketConnect(never as Any);
    start.startLiveStore(cx, { why: "stalled" });
    expect(await until(() => lib.liveState().phase === "loading")).toBe(true);
  });

  test("an idle window finds out by itself that the store went, and that it is back", async () => {
    // A look at the store asks nothing; a poll signs in first.
    let looks = 0;
    mock.setWebSocketConnect((async () => {
      const c = s.connect();
      let asked = false;
      return {
        read: c.read,
        write: (x: string) => {
          asked = true;
          return c.write(x);
        },
        close: () => {
          if (!asked) looks++;
          c.close();
        },
      };
    }) as Any);
    start.startLiveStore(cx, { probeMs: 40 });
    expect(await live()).toBe(true);
    expect(await until(() => looks > 1)).toBe(true);
    // One that finds nothing has the store polled at once: nothing is clicked.
    mock.setWebSocketConnect((async () => {
      throw new Error("connection refused");
    }) as Any);
    expect(await until(() => Boolean(lib.liveState().error), 1000)).toBe(true);
  });

  test("what a link says that a newer start took over from is not heard", async () => {
    start.startLiveStore(cx);
    expect(await live()).toBe(true);
    let fail = (_: Error) => {};
    let asked = 0;
    mock.setWebSocketConnect((() => {
      asked++;
      return new Promise((_r, no) => {
        fail = no;
      });
    }) as Any);
    lib.livePollNow();
    expect(await until(() => asked === 1)).toBe(true);
    const old = fail;
    mock.setWebSocketConnect(never as Any);
    start.startLiveStore(cx);
    old(new Error("the old connection broke"));
    await wait(100);
    expect(lib.liveState()).toMatchObject({ phase: "live", error: null });
  });

  test("a disk that never ends a save holds up no later poll", async () => {
    writes = never;
    start.startLiveStore(cx);
    expect(await live()).toBe(true);
    const polls = lib.liveState().polls;
    lib.livePollNow();
    // The save is waited for 2 s, then the asked-for poll runs.
    expect(
      await until(() => {
        lib.livePollNow();
        return lib.liveState().polls > polls;
      }, 4000),
    ).toBe(true);
  });

  test("Try again on a page that waits too long starts the read again", async () => {
    (G.__fvCopyTrace as string[]).length = 0; // the steps of the tests before it
    mock.setWebSocketConnect(never as Any);
    start.startLiveStore(cx);
    mock.setRecordElements(true);
    const ws = Object.create(Workspace.prototype);
    ws.waitFrom = Date.now() - lib.WAIT_SAID_MS;
    const clicks: Any[] = [];
    const walk = (e: Any) => {
      for (const [op, args] of e?.__ops ?? []) {
        if (op === "on_click") clicks.push(args[0]);
        for (const a of args) {
          if (op === "when" && typeof a === "function" && args[0]) continue;
          if (a?.__ops) walk(a);
        }
      }
    };
    walk(ws.latePage({}));
    expect(clicks).toHaveLength(1);
    expect(steps()).not.toContain("start (try again)");
    clicks[0]({}, { notify() {} });
    expect(await until(() => steps().includes("start (try again)"))).toBe(true);
    expect(ws.waitedLong()).toBe(false);
    // The start is through before the test ends: what it asks later is counted by the next test file. The one it took over
    // from has stopped at its next wait, or was ahead of it.
    expect(await until(() => steps().includes("this machine's records"))).toBe(
      true,
    );
  });
});
