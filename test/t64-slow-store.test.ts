// Task P30.SS1.SH1.T64: on a slow or loaded PC the start waits for no program, a long read is not taken for a stalled one,
// and no page says "none" for what was not read. The link itself (livestore.js) is task P10.SS1.SH1.T227's.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const store: Any = await import(mod("livestore.js"));
const copy: Any = await import(mod("localcopy.js"));
const livestart: Any = await import(mod("livestart.js"));
const read: Any = await import(mod("livestore-read.js"));
const saved: Any = await import(mod("chatsaved.js"));
const lib: Any = await import(mod("lib.js"));
const artifacts: Any = await import(mod("artifacts.js"));
const chat: Any = await import(mod("chat.js"));
const views: Any = await import(mod("views.js"));
const counts: Any = await import(mod("counts.js"));
const activity: Any = await import(mod("projectactivity.js"));
const decisions: Any = await import(mod("decisions.js"));
const dashboard: Any = await import(mod("dashboard.js"));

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
    livestart.forgetHomeForTest(); // the module keeps the home fleetctl said, also from the test file before this one
    restore = mock.keepModState();
    mock.sharedStore.set("fv.copyHome", HOME);
    mock.setReadTextFileHandler(async (p: string) =>
      p === `${HOME}/live-store/join.json` ? JOIN : null,
    );
  });
  afterEach(async () => {
    start.__fvFill?.fill?.stop();
    lib.claimJob("livestore"); // ends the start's loops
    // A start on its way ends over its stand-ins: without them it looks for the default home, which is this machine's own.
    await new Promise((r) => setTimeout(r, 30));
    mock.resetReadTextFileHandler();
    mock.resetWebSocketConnect();
    forgetLive(lib, mock.sharedStore);
    livestart.forgetHomeForTest();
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
    const { startLiveStore } = livestart;
    const cx = {
      spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
      timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
      notify: () => {},
    };
    mock.sharedStore.set("mp.live", { phase: "live", asOf: 1 });
    startLiveStore(cx);
    expect(mock.sharedStore.get("mp.live")).toMatchObject({
      phase: "loading",
      asOf: null, // the time of the values drawn, known once they are in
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

test("a failed poll keeps its own words beside the plain sentence, without the password", async () => {
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    values: new store.LiveValues(),
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    password: async () => ({ ok: true, value: "made-up" }),
    connect: async () => {
      throw new Error("socket made-up closed early\nmore");
    },
  });
  await c.pollOne([]);
  expect(c.state().error).toContain("cannot be reached");
  expect(c.state().cause).toBe("socket … closed early");
});

test("a store that answers again is being read, not down, until all of it is in", async () => {
  const s = new FakeStore();
  for (let i = 0; i < 9; i++) s.put("tasks", `mac.Alpha.T${i}`, { id: i });
  let up = false;
  const phases: string[] = [];
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => {
      if (!up) throw new Error("connection refused");
      return s.connect();
    },
    password: async () => ({ ok: true, value: "x" }),
    values: new store.LiveValues(),
    cursors: new Map(),
    pageBatch: 3,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    onState: (x: Any) => {
      if (phases.at(-1) !== x.phase) phases.push(x.phase);
    },
  });
  const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];
  for (let i = 0; i < store.DOWN_AFTER; i++) await c.pollOne(reads);
  expect(phases.at(-1)).toBe("down");
  up = true;
  await c.pollOne(reads);
  expect(phases.slice(-3)).toEqual(["down", "loading", "live"]);
  expect(c.state().error).toBeNull();
});

describe("a view whose draw the runtime cut off", () => {
  /** A view whose draw ends when `ok` says so (a cut-off draw runs nothing after it; here it throws), and its clock. */
  function cutView(ok: () => boolean) {
    const timers: { ms: number; f: (c: Any) => void }[] = [];
    let asked = 0;
    const cx: Any = {
      timer: { after: (ms: number, f: Any) => timers.push({ ms, f }) },
      notify: () => {
        asked++;
      },
    };
    const v = new views.default();
    v.roleName = "header";
    v.part = {
      render() {
        if (!ok()) throw new Error("interrupted");
        return "drawn";
      },
    };
    const draw = () => {
      try {
        return v.render(cx);
      } catch {
        return null;
      }
    };
    /** Runs the timers set so far, but the one that ends short draws (t64-start-and-link); how long each waited. */
    const tick = () => {
      const due = timers.splice(0).filter((t) => t.ms < 5000);
      for (const t of due) t.f(cx);
      return due.map((t) => t.ms);
    };
    return { draw, tick, asked: () => asked };
  }

  test("is drawn again by itself, less often each time, and left alone once it is drawn", () => {
    let ok = false;
    const w = cutView(() => ok);
    const waits: number[] = [];
    for (let i = 1; i <= 8; i++) {
      w.draw();
      waits.push(...w.tick());
      expect(w.asked()).toBe(i);
    }
    expect(waits[0]).toBeLessThanOrEqual(20); // at once: the broken view's words never stay
    expect(waits.at(-1)).toBeGreaterThan(waits[0] as number);
    expect(Math.max(...waits)).toBeLessThanOrEqual(10_000);
    ok = true;
    expect(w.draw()).toBe("drawn");
    w.tick();
    expect(w.asked()).toBe(8);
  });

  test("many draws in a row set one timer", () => {
    const w = cutView(() => true);
    for (let i = 0; i < 20; i++) w.draw();
    expect(w.tick()).toHaveLength(1);
  });
});

describe("the Dashboard's rows", () => {
  const row = (
    id: string,
    fleet: string,
    priority: string,
    created: string,
  ) => ({
    x: { id, priority, created },
    p: { slug: `${fleet}:A`, name: "A", fleet },
  });

  test("a machine is asked once whether it is heard from, however many rows it has", () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      row(`T${i}`, i % 2 ? "mac" : "pc", "normal", "2026-12-01"),
    );
    const asked: string[] = [];
    const now = dashboard.stillCurrent(rows, new Set(), (fleet: string) => {
      asked.push(fleet);
      return fleet === "mac" ? "as of 10:00" : "";
    });
    expect(now).toHaveLength(25);
    expect(now.every((r: Any) => r.p.fleet === "pc")).toBe(true);
    expect(asked.sort()).toEqual(["mac", "pc"]);
  });

  test("a board column is sorted once: urgent first, then the newest", () => {
    const sets = {
      todo: [
        row("old", "pc", "normal", "2026-12-01"),
        row("new", "pc", "normal", "2026-12-20"),
        row("urgent", "pc", "urgent", "2026-11-01"),
      ],
      doing: [],
      review: [],
      blocked: [],
    };
    const by = dashboard.boardOrder(sets);
    expect(by.todo.map((r: Any) => r.x.id)).toEqual(["urgent", "new", "old"]);
    expect(dashboard.boardOrder(sets)).toBe(by);
    expect(sets.todo[0]?.x.id).toBe("old");
  });
});

describe("the Decisions page with more decisions than a draw has time for", () => {
  const list = (name: string, open: number, decided: number) => ({
    g: name,
    rows: [
      ...Array.from({ length: open }, (_, i) => ({
        open: true,
        id: `${name} open ${i}`,
      })),
      ...Array.from({ length: decided }, (_, i) => ({
        open: false,
        id: `${name} decided ${i}`,
      })),
    ],
  });
  const ids = (p: Any) =>
    p.lists.flatMap((l: Any) => l.rows.map((r: Any) => r.id));

  test("draws one page of them, what waits first over every spacedock", () => {
    const lists = [list("A", 1, 1000), list("B", 2, 1000)];
    const p = decisions.decisionPage(lists, 0, 10);
    expect(ids(p)).toHaveLength(10);
    expect(ids(p).filter((x: string) => x.includes("open"))).toEqual([
      "A open 0",
      "B open 0",
      "B open 1",
    ]);
    expect([p.before, p.after, p.total]).toEqual([0, 1993, 2003]);
  });

  test("every decision is on exactly one page, and a page past the end is the last", () => {
    const lists = [list("A", 3, 20), list("B", 12, 4)];
    const seen: string[] = [];
    for (let n = 0; n < 4; n++)
      seen.push(...ids(decisions.decisionPage(lists, n, 10)));
    expect(seen).toHaveLength(39);
    expect(new Set(seen).size).toBe(39);
    expect(decisions.decisionPage(lists, 99, 10).page).toBe(3);
  });

  test("a list that fits is drawn as it is", () => {
    const lists = [list("A", 1, 2), list("B", 0, 2)];
    const p = decisions.decisionPage(lists, 0, 10);
    expect(p.lists).toEqual(lists);
    expect([p.before, p.after]).toEqual([0, 0]);
  });
});

describe("the project's Overview", () => {
  const ev = (n: number) => ({
    type: "message",
    ts: new Date(n * 1000).toISOString(),
    from: "a",
    to: "all",
    text: `line ${n}`,
  });
  test("works its activity out once for the same messages", () => {
    const ws: Any = { events: [ev(1), ev(2)] };
    const p = { slug: "local:T64" };
    const once = activity.projectItems(ws, p);
    expect(once.map((x: Any) => x.txt)).toEqual(["line 2", "line 1"]);
    // The page keeps its list while a read brings nothing new, so the same list is asked again at every draw.
    expect(activity.projectItems(ws, p)).toBe(once);
    ws.events = [...ws.events, ev(3)];
    expect(activity.projectItems(ws, p)).toHaveLength(3);
  });
  test("the chat's strip draws the newest agents, and says how many more there are", () => {
    const names = Array.from({ length: 200 }, (_, i) => `a${i}`);
    const few = chat.stripPage(names, false);
    expect(few.names).toEqual(names.slice(0, chat.STRIP_PAGE));
    expect(few.more).toBe(200 - chat.STRIP_PAGE);
    expect(chat.stripPage(names, true)).toEqual({ names, more: 0 });
    expect(chat.stripPage(names.slice(0, 9), false).more).toBe(0);
    // The one whose box is open is always there.
    expect(chat.stripPage(names, false, "a150").names).toContain("a150");
  });
  test("counts Tasks only, never a blocked or finished Planet", () => {
    const row = (id: string, status: string, kind = "task") => ({
      id,
      status,
      kind,
      ...(kind === "epic" ? { level: "epic" } : {}),
    });
    expect(
      counts.taskTally([
        row("P1", "blocked", "epic"),
        row("P2", "done", "epic"),
        row("P1.SS1.SH1.T1", "blocked"),
        row("P1.SS1.SH1.T2", "done"),
        row("P1.SS1.SH1.T3", "review"),
      ]),
    ).toMatchObject({ open: 2, done: 1, doing: 0, blocked: 1, review: 1 });
  });

  test("counts its Tasks again when they changed", () => {
    const tasks: Any[] = [
      { id: "1", level: "task", status: "done" },
      { id: "2", level: "task", status: "doing" },
      { id: "3", level: "task", status: "review" },
      { id: "P1", level: "epic", status: "doing" },
    ];
    const first = counts.taskTally(tasks);
    expect(first).toMatchObject({
      open: 2,
      done: 1,
      doing: 1,
      blocked: 0,
      review: 1,
    });
    expect(counts.taskTally(tasks)).toBe(first);
    tasks[1].status = "done"; // as the task panel does before the plan says so
    lib.dropTaskCache();
    expect(counts.taskTally(tasks)).toMatchObject({ done: 2, doing: 0 });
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
