// Task P32.SS1.SH2.T41: P32.SS1.SH2.T23 makes the window draw only when what a view shows has changed, and its tests
// (test/live-draws.test.ts) show that for the Plan, the Dashboard, the Machines page and the bars. Here is every other page of
// mods/fleet-view/pagereads.js: a real change of a value it shows is drawn within 2 seconds, and a read with nothing new
// draws nothing. The harness is the one of test/live-draws.test.ts.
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
const start: Any = await import(mod("livestart.js"));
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

const HOME = "/t41/fleet";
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
const key = (id: string) => `pc.${DOCK}.${id}`;

// The plan as a watcher puts it: every change goes through the same code as the real feed's.
const TASK = "P1.SS1.SH1.T1";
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
    id: TASK,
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
function putSums() {
  for (const c of sums.changes() as Any[])
    if (c.op === "put") put(c.bucket, c.key, c.value);
}
/** A value put as a watcher puts it: with the project's summary of it. */
function putSummed(bucket: string, k: string, v: unknown) {
  put(bucket, k, v);
  sums.note(bucket, k, v);
  putSums();
}
let was: Any = null;
function putPlan() {
  const next = {
    title: "Harbour plan",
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
  putSums();
}

/** One view as Herdr holds it: drawn when it asked, and at each write of a shared value. */
class Seat {
  view: Any;
  cx: Any;
  dirty = true;
  tree: Any = null;
  draws = 0;
  /** The draws this view asked for itself; a write of a shared value draws every view and is not counted. */
  asked = 0;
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
        const target = e ?? this;
        target.dirty = true;
        target.asked++;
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
// The watchers' heartbeats, as often as the real ones.
let rogReachable = true;
const beat = () => {
  put("fleet", "pc._.machine", machine());
  put("fleet", "rog._.machine", machine({ reachable: rogReachable }));
};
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
  beat();
  put("spacedocks", key("listing"), {
    name: DOCK,
    path: "/t41/Harbour",
    planAt: Date.now(),
    ships: [{ id: "P1.SS1.SH1", status: "doing", branch: "b" }],
  });
  putPlan();
  s.log(key("say0"), {
    id: "say0",
    ts: iso(),
    kind: "message.say",
    from: "first-mate",
    to: "all",
    text: "The log is there from the start, as in a real store",
  });
  mock.sharedStore.set = (k: string, v: Any) => {
    const r = realSet.call(mock.sharedStore, k, v);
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
  mock.sharedStore.set("mp.view", { kind: "dashboard" });
  mock.sharedStore.set("mp.project", SLUG);
  painting = setInterval(() => {
    for (const x of seats.filter((x) => x.dirty)) x.draw();
  }, 16);
  beating = setInterval(beat, 5000);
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

/**
 * `now` is what the page shows before the change and `then` what it shows after it. The read with nothing new is the
 * view's own timed one (workspace.js watchData), made while nothing at all is written to the store, no heartbeat either.
 */
async function page(v: Any, now: string, change: () => void, then: string) {
  mock.sharedStore.set("mp.view", v);
  const view = seat("view");
  const shownBefore = await until(() => shows("view").includes(now), 5000);
  if (!shownBefore) console.log(v.kind, "shows:", shows("view"));
  await sleep(2500);
  const at = Date.now();
  change();
  const drawn = await until(() => shows("view").includes(then), 2000);
  if (!drawn) {
    const late = await until(() => shows("view").includes(then), 8000);
    console.log(v.kind, late ? `late: ${Date.now() - at} ms` : "never shown");
  }

  if (beating) clearInterval(beating);
  await sleep(2500);
  // Three reads: one alone is not drawn by itself where another view's write happened to draw every view meanwhile.
  const from = view.asked;
  for (let i = 0; i < 3; i++) {
    await view.view.reload(view.cx, true).p;
    await sleep(600);
  }
  const idleDraws = view.asked - from;
  beating = setInterval(beat, 5000);

  expect({ shownBefore, drawn, idleDraws }).toEqual({
    shownBefore: true,
    drawn: true,
    idleDraws: 0,
  });
}

const agent = (name: string) =>
  putSummed("agents", key(TASK), {
    task: TASK,
    name,
    rank: "commander",
    ship: "P1.SS1.SH1",
    terminal: "t2",
    live: { status: "working" },
  });

describe("every other page: a real change within 2 seconds, and no draw for a read with nothing new", () => {
  test("Decisions", async () => {
    const ask = (prompt: string) =>
      putSummed("decisions", key("P1.SS1.SH1.T2"), {
        id: "P1.SS1.SH1.T2",
        kind: "hold",
        prompt,
        options: ["Hemp", "Wire"],
      });
    ask("Which rope for the winch");
    await page(
      { kind: "decisions" },
      "Which rope for the winch",
      () => ask("Which chain for the anchor"),
      "Which chain for the anchor",
    );
  }, 30_000);

  test("Mailbox", async () => {
    const block = (why: string) => {
      Object.assign(plan[4], { status: "blocked", blocked_reason: why });
      putPlan();
    };
    block("no grease left");
    await page(
      { kind: "mailbox", tab: "open", at: Date.now() },
      "no grease left",
      () => block("the drum is cracked"),
      "the drum is cracked",
    );
  }, 30_000);

  test("Map", async () => {
    agent("gull");
    await page({ kind: "map" }, "gull", () => agent("heron"), "heron");
  }, 30_000);

  test("Topology", async () => {
    agent("otter");
    await page({ kind: "topology" }, "otter", () => agent("badger"), "badger");
  }, 30_000);

  test("a machine's own page", async () => {
    const gone = () => {
      rogReachable = false;
      beat();
    };
    await page(
      { kind: "vm", name: "rog" },
      "machine · connected",
      gone,
      "machine · unreachable",
    );
    rogReachable = true;
    beat();
  }, 30_000);

  test("Spend", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const panel = (cost: number) =>
      put("spend", "pc._.panel", {
        ok: true,
        json: {
          day,
          total: { cost_usd: cost, requests: 1 },
          by: { spacedock: [], ship: [], rank: [], task: [], workflow: [] },
          ships: [],
          agents: [],
          week: null,
          month: null,
          tokens_by_task: [],
        },
      });
    // A file run before may leave a spend read marked as running that never ran: the page waits 3 minutes for it.
    for (const k of ["__fvSpend", "__fvSpendHist"])
      (globalThis as Any)[k].loading = 0;
    panel(12.34);
    await page({ kind: "spend" }, "$12.34", () => panel(56.78), "$56.78");
  }, 30_000);

  test("Ship's Log", async () => {
    const report = (id: string, text: string) =>
      s.log(key(id), {
        id,
        ts: iso(),
        kind: "ship.report",
        from: `cmd-${TASK}`,
        state: "working",
        text,
      });
    report("r1", "the keel is laid");
    await page(
      { kind: "shipslog" },
      "the keel is laid",
      () => report("r2", "the mast is up"),
      "the mast is up",
    );
  }, 30_000);

  test("Bugs", async () => {
    const bug = (title: string) =>
      put("bugs", key("B1"), {
        id: "B1",
        project: DOCK,
        title,
        task: TASK,
        created: "2026-12-01",
      });
    bug("the bell does not ring");
    await page(
      { kind: "bugs" },
      "the bell does not ring",
      () => bug("the lamp does not light"),
      "the lamp does not light",
    );
  }, 30_000);

  test("Assimilations", async () => {
    const item = (title: string) =>
      put("assimilations", key("A1"), {
        id: "A1",
        title,
        stage: "grilling",
        project: DOCK,
        species: [],
        updated: iso(),
      });
    item("Take in the sail maker");
    await page(
      { kind: "assimilations" },
      "Take in the sail maker",
      () => item("Take in the rope maker"),
      "Take in the rope maker",
    );
  }, 30_000);
});
