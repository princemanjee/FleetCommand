// Task P30.SS2.SH2.T9: a very large plan filled the window's script memory: its page took it in, Artifacts laid it out again,
// and nothing gave it back when the page was left. What no page in view needs is saved on this machine and let go, and
// comes back from there; Artifacts holds the one plan on screen.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveSave } from "../src/screen-helpers.ts";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";
// The first window stands on a made-up page that reads the whole plan: "project" alone is the Overview, which no longer
// does (task P39.SS2.SH2.T3).
import { viewOf, WHOLE_PAGE } from "./whole-page.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const lib: Any = await import(mod("lib.js"));
const start: Any = await import(mod("livestart.js"));
const artifacts: Any = await import(mod("artifacts.js"));
const planview: Any = await import(mod("planview.js"));
const edits: Any = await import(mod("planeditview.js"));
const chat: Any = await import(mod("chat.js"));
const pace: Any = await import(mod("drawpace.js"));
// The Map reads no whole plan (task P39.SS2.SH2.T8): the other page that shows a project's tasks, with a cache of its own,
// is the Tasks page with the finished ones asked for.
const tasksPage: Any = await import(mod("reads-tasks-page.js"));
const GPUI: string = "gpui-kit"; // a name only the app and the stand-in have, not the type check
const kit: Any = await import(GPUI);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const homes: string[] = [];
afterEach(() => {
  tasksPage.wantTasks("Alpha", false);
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const TASKS = 300;
/** Two projects on this machine: Alpha with a plan of long texts, agents and answered questions, and a small Beta. */
function filled() {
  const s = new FakeStore();
  s.put("fleet", "pc._.machine", { version: "1" });
  for (const sd of ["Alpha", "Beta"]) {
    s.put("spacedocks", `pc.${sd}.listing`, { name: sd });
    s.put("spacedocks", `pc.${sd}.summary`, { open: [], recent: [] });
  }
  s.put("spacedocks", "pc.Alpha.summary", { open: ["Q1"], recent: [] });
  for (let i = 0; i < TASKS; i++)
    s.put("tasks", `pc.Alpha.P1.T${i}`, {
      id: `P1.T${i}`,
      status: "todo",
      desc: `what ${i} asks for`,
      detail: `more of ${i}`,
    });
  s.put("tasks", "pc.Beta.P1.T1", { id: "P1.T1", status: "todo", desc: "b" });
  for (let i = 0; i < 20; i++)
    s.put("agents", `pc.Alpha.cmd-${i}`, { name: `cmd-${i}` });
  s.put("decisions", "pc.Alpha.Q1", { kind: "hold", id: "Q1" });
  for (let i = 2; i < 30; i++)
    s.put("decisions", `pc.Alpha.Q${i}`, {
      kind: "hold",
      id: `Q${i}`,
      answer: { at: "2026-01-01T00:00:00Z", option: "yes" },
    });
  s.log("pc.Alpha.m1", { id: "m1", kind: "message.say", text: "hello" });
  return s;
}

function windowOn(s = filled()) {
  const home = mkdtempSync(join(tmpdir(), "big-plan-"));
  homes.push(home);
  const values = new store.LiveValues();
  const cursors = new Map();
  const at = {
    view: { ...WHOLE_PAGE } as { kind: string },
    project: "Alpha" as string | null,
    chat: "Alpha" as string | null,
    panel: null as string | null,
    later: 0, // ms the window's clock is ahead
  };
  const disk = { fails: false, slow: null as Promise<void> | null, writes: 0 };
  const pages = cache.createPages({
    values,
    cursors,
    view: () => at.view,
    project: () => (at.project ? { name: at.project, machine: "pc" } : null),
    chat: () => (at.chat ? { name: at.chat, machine: "pc" } : null),
    panel: () => at.panel,
    ticket: () =>
      at.panel ? { project: at.panel, machine: "pc", id: "P1.T5" } : null,
    meta: () => ({ here: "pc", home: "pc" }),
    readFile: async (page: string, name: string) => {
      const p = join(home, "live", "pages", page, name);
      return existsSync(p) ? readFileSync(p, "utf8") : null;
    },
    writeFile: async (name: string, text: string) => {
      disk.writes++;
      await disk.slow;
      if (disk.fails) throw new Error("the disk is full");
      writeFileSync(join(home, name), text);
    },
    commit: async (name: string, page: string) =>
      liveSave(join(home, name), home, Date.now(), page),
    sleep,
    now: () => Date.now() + at.later,
  });
  const client = clientOf(s, values, cursors);
  const poll = async () => {
    const plan = pages.plan();
    const r = await client.pollOne(plan.reads);
    expect(r.ok).toBe(true);
    await plan.done();
  };
  return {
    s,
    values,
    at,
    pages,
    disk,
    client,
    poll,
    async go(kind: string, project: string | null = "Alpha") {
      at.view = viewOf(kind === "project" ? "whole" : kind);
      at.project = project;
      await pages.open();
      await poll();
    },
    /** What the window holds of the buckets a plan is kept in. */
    held: () =>
      Object.fromEntries(
        ["tasks", "agents", "decisions"].map((b) => [
          b,
          values.keys(b).filter((k: string) => k.startsWith("pc.Alpha."))
            .length,
        ]),
      ),
    all: () =>
      ["tasks", "agents", "decisions"].flatMap((b) =>
        values
          .entries(b)
          .map(([k, v]: [string, unknown]) => `${b} ${k} ${JSON.stringify(v)}`)
          .sort(),
      ),
  };
}
const WHOLE = { tasks: TASKS, agents: 20, decisions: 29 };
const GONE = { tasks: 0, agents: 0, decisions: 1 };

describe("a plan whose page was left", () => {
  test("is let go; the open question, the chat and what every page shares stay", async () => {
    const w = windowOn();
    await w.go("project");
    expect(w.held()).toEqual(WHOLE);
    expect(w.pages.planAt("pc.Alpha")).not.toBeNull();
    await w.go("dashboard");
    expect(await w.pages.letGo()).toBe(true);
    expect(w.held()).toEqual(GONE);
    expect(w.values.keys("decisions")).toEqual(["pc.Alpha.Q1"]);
    expect(w.values.keys("log")).toEqual(["pc.Alpha.m1"]);
    expect(w.values.keys("spacedocks").length).toBe(4);
    // What is left is no whole plan, and no screen may count it as one.
    expect(w.pages.planAt("pc.Alpha")).toBeNull();
    expect(w.pages.baseReady()).toBe(true);
    expect(await w.pages.letGo()).toBe(false); // nothing more to give
  });

  test("comes back whole from this machine's own copy, its texts too, and the store is asked only for what changed", async () => {
    const w = windowOn();
    await w.go("project");
    const before = w.all();
    await w.go("dashboard");
    await w.pages.letGo();
    w.s.sent = [];
    w.at.view = { ...WHOLE_PAGE };
    await w.pages.open();
    expect(w.pages.ready()).toBe(true);
    expect(w.pages.planRead()).toBe(true);
    expect(w.all()).toEqual(before);
    expect(w.s.sent).toEqual([]);
    w.s.put("tasks", "pc.Alpha.P1.T7", { id: "P1.T7", status: "done" });
    await w.poll();
    expect(w.s.sent).toEqual(["$KV.tasks.pc.Alpha.P1.T7"]);
    expect(w.values.get("tasks", "pc.Alpha.P1.T7").status).toBe("done");
  });

  test("holds the same after ten rounds as after one", async () => {
    const w = windowOn();
    const size = [];
    for (let i = 0; i < 10; i++) {
      await w.go("project");
      expect(w.held()).toEqual(WHOLE);
      await w.go("dashboard");
      await w.pages.letGo();
      size.push(w.values.size());
    }
    expect(new Set(size).size).toBe(1);
  });

  test("a Task deleted while it was away is gone when it comes back", async () => {
    const w = windowOn();
    await w.go("project");
    await w.go("dashboard");
    await w.pages.letGo();
    w.s.del("tasks", "pc.Alpha.P1.T3");
    await w.go("project");
    expect(w.held()).toEqual({ ...WHOLE, tasks: TASKS - 1 });
  });

  test("stays while the page is in view, and while another page shows it; of a Task in the side panel that one stays", async () => {
    const w = windowOn();
    await w.go("project");
    expect(await w.pages.letGo()).toBe(false);
    expect(w.held()).toEqual(WHOLE);
    tasksPage.wantTasks("Alpha", true);
    await w.go("tasks-page"); // its Tasks, not its answered questions
    await w.pages.letGo();
    expect(w.held()).toMatchObject({ tasks: TASKS, decisions: 1 });
    await w.go("project"); // and these come back though the rest never left
    expect(w.held()).toEqual(WHOLE);
    w.at.panel = "Alpha";
    await w.go("dashboard");
    await w.pages.letGo();
    // Task P39.SS2.SH1.T2: the panel reads its one ticket (and the Planet above it), so the project is let go under it.
    expect(
      w.values.keys("tasks").filter((k: string) => !k.endsWith("Alpha.P1")),
    ).toEqual(["pc.Alpha.P1.T5"]);
    w.at.panel = null;
    await w.pages.letGo();
    expect(w.held()).toEqual(GONE);
  });

  test("a change not saved yet is saved first; one that cannot be saved keeps the plan", async () => {
    const w = windowOn();
    await w.go("project");
    w.values.set("tasks", "pc.Alpha.P1.T5", { id: "P1.T5", status: "new" });
    await w.go("dashboard");
    w.values.set("agents", "pc.Alpha.cmd-1", { name: "cmd-1", state: "x" });
    w.disk.fails = true;
    // The change belongs to the page that is left.
    w.pages.known().dirty.add("project--Alpha--pc");
    expect(await w.pages.letGo()).toBeNull(); // not now: asked again later
    expect(w.held()).toEqual(WHOLE);
    w.disk.fails = false;
    w.at.later = 60_000;
    expect(await w.pages.letGo()).toBe(true);
    expect(w.held()).toEqual(GONE);
    w.at.view = { ...WHOLE_PAGE };
    await w.pages.open();
    expect(w.values.get("agents", "pc.Alpha.cmd-1").state).toBe("x");
  });

  test("a plan whose first read was cut off comes back whole, on another page of the project too", async () => {
    const s = filled();
    const w = windowOn(s);
    await w.pages.open();
    const plan = w.pages.plan();
    const set = w.values.set.bind(w.values);
    let n = 0;
    w.values.set = (b: string, k: string, v: unknown) => {
      const r = set(b, k, v);
      if (b === "tasks" && ++n === 100) s.stop();
      return r;
    };
    expect((await w.client.pollOne(plan.reads)).ok).toBe(false);
    w.values.set = set;
    s.down = false;
    const part = w.held().tasks;
    expect(part).toBeGreaterThan(0);
    expect(part).toBeLessThan(TASKS);
    await w.go("dashboard");
    expect(await w.pages.letGo()).toBe(true);
    tasksPage.wantTasks("Alpha", true);
    await w.go("tasks-page");
    expect(w.pages.planRead()).toBe(true);
    expect(w.held().tasks).toBe(TASKS);
  });

  test("a page that cannot be saved is tried ever later, until it can be or another page is open", async () => {
    const w = windowOn();
    await w.go("project");
    await w.go("dashboard");
    w.pages.known().dirty.add("project--Alpha--pc");
    w.disk.fails = true;
    const from = w.disk.writes;
    const tried = () => w.disk.writes - from;
    for (let i = 0; i < 10; i++) expect(await w.pages.letGo()).toBeNull();
    expect(tried()).toBe(1);
    for (let i = 0; i < 20; i++) {
      w.at.later += 60_000;
      expect(await w.pages.letGo()).toBeNull();
    }
    expect(tried()).toBeGreaterThan(4);
    expect(tried()).toBeLessThan(10);
    expect(w.held()).toEqual(WHOLE);
    w.disk.fails = false;
    expect(await w.pages.letGo()).toBeNull();
    w.at.later += 30 * 60_000;
    expect(await w.pages.letGo()).toBe(true); // the disk works again, the page is the same
    expect(w.held()).toEqual(GONE);
    await w.go("project");
    await w.go("dashboard");
    w.pages.known().dirty.add("project--Alpha--pc");
    w.disk.fails = true;
    expect(await w.pages.letGo()).toBeNull();
    w.disk.fails = false;
    w.at.view = { kind: "agents" };
    expect(await w.pages.letGo()).toBe(true);
  });

  test("a page opened again while its plan is being saved keeps all of it", async () => {
    const w = windowOn();
    await w.go("project");
    await w.go("dashboard");
    w.pages.known().dirty.add("project--Alpha--pc");
    let write = () => {};
    w.disk.slow = new Promise((r) => {
      write = r;
    });
    const from = w.disk.writes;
    const going = w.pages.letGo();
    while (w.disk.writes === from) await sleep(1);
    w.at.view = { ...WHOLE_PAGE };
    await w.pages.open();
    write();
    await going;
    expect(w.held()).toEqual(WHOLE);
    expect(w.pages.planRead()).toBe(true);
  });

  test("nothing is let go while a page is being read or a store is filled again", async () => {
    const w = windowOn();
    await w.go("project");
    await w.go("dashboard");
    const plan = w.pages.plan();
    expect(await w.pages.letGo()).toBeNull();
    await plan.done();
    w.values.refill.set("tasks|pc.Alpha.>", { kept: null });
    expect(await w.pages.letGo()).toBeNull();
    expect(w.held()).toEqual(WHOLE);
  });

  test("the chat is the project's in view, whichever plan the page shows", async () => {
    const w = windowOn();
    await w.go("project", "Beta");
    expect(w.values.keys("log")).toEqual(["pc.Alpha.m1"]);
    expect(w.values.keys("tasks")).toEqual(["pc.Beta.P1.T1"]);
  });
});

describe("the window's pages", () => {
  let restore = () => {};
  let builder: ReturnType<typeof setInterval> | undefined;
  let asOf: number | null = null;
  const clients: { stop(): unknown }[] = [];
  beforeEach(() => {
    asOf = lib.liveValues().asOf;
    restore = mock.keepModState();
    const g = globalThis as Any;
    Object.assign(g.__fvArt, { at: 0, busy: 0, list: [], sel: null });
    Object.assign(g.__fvArt, { body: {}, shown: null, demo: false });
  });
  afterEach(() => {
    clearInterval(builder);
    // One that goes on would write the time of its last answer into the next test file.
    for (const c of clients.splice(0)) c.stop();
    lib.setLiveStepper(null);
    forgetLive(lib, mock.sharedStore);
    mock.sharedStore.delete("mp.center");
    restore();
    lib.liveValues().asOf = asOf; // the next test file has times of its own, and a machine older than this one is silent
  });
  const SLUG = "local:Alpha";
  const art = () => (globalThis as Any).__fvArt;
  const cx: Any = { notify() {}, timer: { after() {} }, spawn() {} };

  /** What the machine's summary says of the plan of `open()`; `news` is laid over the Task named in it. */
  const summary = (news: Any = {}) => ({
    ...{ open: [], recent: [], counts: { "task:todo": TASKS } },
    agents: {},
    tasks: Array.from({ length: TASKS }, (_, i) => ({
      ...{ id: `P1.T${i}`, level: "task", parent: "P1" },
      ...{ status: "todo", title: `Lamp ${i}` },
      ...(news.id === `P1.T${i}` ? news : {}),
    })),
  });

  /** The window's own wiring over a store, with a plan of 300 Tasks under one Planet. */
  function open() {
    const s = filled();
    s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/A" });
    s.put("spacedocks", "pc.Beta.listing", { name: "Beta", path: "/x/B" });
    s.put("tasks", "pc.Alpha.P1", { id: "P1", level: "epic", title: "Pier" });
    for (let i = 0; i < TASKS; i++)
      s.put("tasks", `pc.Alpha.P1.T${i}`, {
        id: `P1.T${i}`,
        level: "task",
        parent: "P1",
        status: "todo",
        title: `Lamp ${i}`,
        desc: `what ${i} asks for`,
      });
    const values = lib.liveValues();
    const cursors = new Map();
    const home = mkdtempSync(join(tmpdir(), "big-plan-"));
    homes.push(home);
    const pages = cache.createPages({
      values,
      cursors,
      sleep,
      view: start.pageShown,
      project: start.copyShown,
      chat: lib.projectCopy,
      panel: lib.panelProject,
      meta: () => ({ here: "pc", home: "pc" }),
      readFile: async (page: string, name: string) => {
        const p = join(home, "live", "pages", page, name);
        return existsSync(p) ? readFileSync(p, "utf8") : null;
      },
      writeFile: async (name: string, text: string) =>
        writeFileSync(join(home, name), text),
      commit: async (name: string, page: string) =>
        liveSave(join(home, name), home, Date.now(), page),
    });
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages(pages);
    lib.setLiveStepper({ sleep });
    // One build at a time, as the window's own loop (livestart.js keepBuilding).
    const building = { on: false, ms: 1 };
    builder = setInterval(async () => {
      if (building.on || !lib.projectsBuildWanted()) return;
      building.on = true;
      await start.buildNoted(() => sleep(building.ms));
      building.on = false;
    }, 1);
    const client = clientOf(s, values, cursors);
    clients.push(client);
    return {
      store: s,
      pages,
      values,
      building,
      async go(view: Any, center = "mp-view", read = true) {
        mock.sharedStore.set("mp.view", view);
        mock.sharedStore.set("mp.center", center);
        if (view.slug) mock.sharedStore.set("mp.project", view.slug);
        await pages.open();
        if (read) {
          const plan = pages.plan();
          expect((await client.pollOne(plan.reads)).ok).toBe(true);
          await plan.done();
        }
        lib.copyChanged();
        lib.liveProjectsNow();
        await sleep(60);
      },
      leave: (o: Any = {}) => start.letGo(pages, sleep, () => {}, o),
    };
  }
  const alpha = () => lib.liveProjectsNow().find((x: Any) => x.slug === SLUG);
  const rowsNow = () => alpha().planItems.map((x: Any) => JSON.stringify(x));
  const weak = (): WeakRef<object>[] =>
    alpha().planItems.map((x: Any) => new WeakRef(x));
  const alive = async (refs: WeakRef<object>[]) => {
    for (let i = 0; i < 4; i++) {
      await sleep(5);
      Bun.gc(true);
    }
    return refs.filter((r) => r.deref()).length;
  };
  // A row or two may still stand in a register of the test's own run.
  const NEARLY_NONE = 10;

  test("the plan page, the chat and Artifacts hold none of a plan that was left", async () => {
    const w = open();
    const host: Any = {};
    const talk = Object.create(chat.Chat.prototype);
    Object.assign(talk, { events: [], sent: [] });
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    planview.planTab(host, {}, alpha(), cx);
    const st = host.planStates[SLUG];
    Object.assign(st, await planview.loadPlan(alpha(), st));
    planview.planTab(host, {}, alpha(), cx);
    talk.project = alpha();
    talk.sentEvents();
    await artifacts.loadArtifacts(true);
    expect(art().list[0].body.tree.length).toBe(TASKS + 1);
    const refs = weak();
    expect(refs.length).toBe(TASKS + 1);
    await w.go({ kind: "dashboard" });
    expect(await w.leave()).toBe(true);
    expect(w.values.keys("tasks").length).toBe(0);
    expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
  });

  test("a change on its way when the plan is let go ends as if the page were open", async () => {
    const w = open();
    let reloads = 0;
    const host: Any = { reload: () => void reloads++ };
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    planview.planTab(host, {}, alpha(), cx);
    const st = host.planStates[SLUG];
    Object.assign(st, await planview.loadPlan(alpha(), st));
    planview.planTab(host, {}, alpha(), cx);
    // The programs that save answer only after the plan was let go.
    let answer = () => {};
    const held = new Promise<void>((r) => {
      answer = r;
    });
    mock.setExecHandler(
      async () => {
        await held;
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
    const jobs: Promise<unknown>[] = [];
    const maker: Any = { ...cx, spawn: (f: Any) => void jobs.push(f(maker)) };
    const row = (n: number) => st.view.byId.get(`P1.T${n}`);
    edits.setPriority(st.o, row(5), "high", maker);
    edits.setStatus(st.o, row(6), "done", maker);
    edits.moveStep(st.o, row(7), "up", maker);
    expect(jobs.length).toBe(3);
    await w.go({ kind: "dashboard" });
    expect(await w.leave()).toBe(true);
    expect(st.o).toEqual({});
    const threw: unknown[] = [];
    for (const j of jobs) j.catch((e) => threw.push(e));
    answer();
    for (let i = 0; i < 100 && reloads < 3 && !threw.length; i++)
      await sleep(10);
    expect(threw).toEqual([]);
    expect(reloads).toBe(3);
  });

  test("Artifacts whose rows were given back does not call them the last ones read when its list fails", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    await artifacts.loadArtifacts(true);
    const words = (e: Any): string[] =>
      typeof e === "string"
        ? [e]
        : Array.isArray(e)
          ? e.flatMap(words)
          : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
              op === "child" || op === "children" ? words(v[0]) : [],
            );
    const theme = new Proxy({}, { get: () => "#123456" });
    const page = () => {
      mock.setRecordElements(true);
      try {
        const ws = { contentW: () => 1200 };
        return words(artifacts.artifactsView(ws, theme, cx)).join("\n");
      } finally {
        mock.setRecordElements(false);
      }
    };
    art().err = new Error("no answer");
    expect(page()).toContain("These are the last ones read");
    art().err = null;
    await w.go({ kind: "dashboard" });
    await w.leave();
    art().err = new Error("no answer");
    art().at = Date.now();
    const text = page();
    expect(text).not.toContain("These are the last ones read");
    expect(text).toContain("no answer");
  });

  test("a panel under the pointer draws its other copy anew once the pointer is gone", () => {
    const wanted = new Set<Any>();
    const timers: ((cx: Any) => void)[] = [];
    const maker: Any = {
      notify: (e: Any) => void (e && wanted.add(e.view)),
      timer: { after: (_ms: number, f: (cx: Any) => void) => timers.push(f) },
      new(View: Any, props: Any) {
        const view = new View();
        view.init(props);
        wanted.add(view);
        return { view };
      },
    };
    const page = pace.newParts("pointer");
    const drew = new Map<number, string>();
    let draws = 0;
    let plan = "old";
    const look = () => {
      pace.partIs(page, "panel", "same words", () => {
        draws++;
        return kit.div();
      });
      pace.drawParts(page, maker);
      for (let i = 0; i < 200 && (wanted.size || timers.length); i++) {
        const views = [...wanted];
        wanted.clear();
        for (const v of views) {
          v.render(maker);
          if (v.i !== undefined) drew.set(v.i, plan);
        }
        for (const f of timers.splice(0)) f(maker);
      }
    };
    look();
    pace.partIs(page, "panel", "other words", () => kit.div());
    pace.drawParts(page, maker);
    look();
    look();
    expect(drew.size).toBe(2);
    const p = page.places.get("panel");
    const front = p.front;
    plan = "new";
    p.over = true;
    pace.drawAnew();
    look();
    expect(p.front).toBe(front); // what is pressed is not taken away
    expect(drew.get(front)).toBe("new");
    p.over = false;
    look();
    expect([...drew.values()]).toEqual(["new", "new"]);
    draws = 0;
    look();
    expect(draws).toBe(0);
  });

  for (const [what, blocks, list] of [
    ["its row blocks", true, false],
    ["its list", false, true],
  ] as [string, boolean, boolean][])
    test(`Artifacts on screen with another plan holds nothing of the one left for it: ${what}`, async () => {
      const w = open();
      const host: Any = {};
      await w.go({ kind: "project", slug: SLUG, tab: "plan" });
      planview.planTab(host, {}, alpha(), cx);
      if (blocks) {
        host.treeParts = pace.newParts(`tree plan ${SLUG}`);
        const p = alpha();
        pace.partIs(host.treeParts, "rows0", "x", () => kit.div().id(p.name));
      }
      const refs = weak();
      art().sel = "sd|local:Beta";
      if (list) await artifacts.loadArtifacts(true);
      await w.go({ kind: "artifacts" });
      expect(await w.leave()).toBe(true);
      expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
      // The list is read again at the next draw, and has the plan as it is now.
      expect(art().at).toBe(0);
      await artifacts.loadArtifacts();
      expect(art().list.map((x: Any) => x.id)).toEqual(["Alpha", "Beta"]);
      expect(art().list[0].left).toBe(false);
      expect(host.planStates[SLUG].model).toBeNull();
    });

  test("Artifacts left with its list being read is asked again for that", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    art().sel = "sd|local:Beta";
    await artifacts.loadArtifacts(true);
    await w.go({ kind: "artifacts" });
    art().busy = Date.now();
    expect(await w.leave()).toBeNull();
    art().busy = 0;
    expect(await w.leave()).toBe(false); // the values went the first time
    expect(art().list[0].left).toBe(true);
  });

  test("coming back builds the plan's rows for its saved copy and its texts, not once more for a read with no news", async () => {
    // The Tasks tab: it reads the whole plan, which the Plan tab no longer does (task P39.SS2.SH2.T1).
    const w = open();
    w.store.put("spacedocks", "pc.Alpha.summary", summary());
    const view = { kind: "project", slug: SLUG, tab: "tasks" };
    await w.go(view);
    await w.go({ kind: "dashboard" });
    expect(await w.leave()).toBe(true);
    mock.sharedStore.set("mp.view", view);
    await w.pages.open();
    lib.liveProjectsNow();
    await sleep(60);
    const rows = alpha().planItems;
    expect(rows.length).toBe(TASKS + 1);
    expect(w.pages.behind()).toBe(true);
    await w.go(view);
    expect(w.pages.behind()).toBe(false);
    expect(alpha().planItems).toBe(rows);
    expect(lib.planHolds(alpha())).toBe("all");
  });

  test("a plan left with a newer summary, or with a part of its rows, is built from the summary at once", async () => {
    // The Tasks tab: it reads the whole plan, which the Plan tab no longer does (task P39.SS2.SH2.T1).
    const w = open();
    w.store.put("spacedocks", "pc.Alpha.summary", summary());
    const view = { kind: "project", slug: SLUG, tab: "tasks" };
    await w.go(view);
    const status = () =>
      alpha().planItems.find((x: Any) => x.id === "P1.T5").status;
    const show = async (v: Any) => {
      mock.sharedStore.set("mp.view", v);
      lib.liveProjectsNow();
      await sleep(60);
    };
    w.values.set(
      ...["spacedocks", "pc.Alpha.summary"],
      summary({ id: "P1.T5", status: "doing" }),
    );
    await show(view);
    expect(status()).toBe("todo"); // the page has the plan's own rows
    await show({ kind: "dashboard" });
    expect(status()).toBe("doing");
    // An agent that ended since, which the summary names no more.
    w.values.set("spacedocks", "pc.Alpha.summary", summary());
    w.values.set("agents", "pc.Alpha.cmd-1", {
      name: "cmd-1",
      live: { status: "working" },
    });
    const works = () =>
      alpha().agents.some((a: Any) => a.liveStatus === "working");
    await show(view);
    expect(works()).toBe(true);
    await show({ kind: "dashboard" });
    expect(works()).toBe(false);
    // Rows that are not the whole plan: the summary names the rest.
    await show(view);
    w.pages.planDropped("pc.Alpha");
    for (let i = 100; i < TASKS; i++)
      w.values.set("tasks", `pc.Alpha.P1.T${i}`, undefined);
    await show(view);
    expect(alpha().planItems.length).toBe(101);
    await show({ kind: "dashboard" });
    expect(alpha().planItems.length).toBe(TASKS + 1);
  });

  test("a plan that was left is not built whole again before it is let go", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    const rows = alpha().planItems;
    expect(rows.length).toBe(TASKS + 1);
    await w.go({ kind: "dashboard" });
    expect(alpha().planItems).toBe(rows);
    // What its machine says of it since is drawn.
    w.values.set("spacedocks", "pc.Alpha.summary", {
      open: [],
      recent: [],
      tasks: [{ id: "P1.T5", level: "task", title: "Lamp 5", status: "done" }],
    });
    alpha();
    await sleep(60);
    expect(alpha().planItems.find((x: Any) => x.id === "P1.T5").status).toBe(
      "done",
    );
    expect(await w.leave()).toBe(true);
    expect(alpha().planItems.length).toBeLessThan(TASKS);
  });

  test("row blocks that are gone hold no plan, though the app still holds their views", async () => {
    const app: Any[] = []; // as the app does while anything has a view's handle: here, for good
    const timers: ((cx: Any) => void)[] = [];
    const maker: Any = {
      notify() {},
      timer: { after: (_ms: number, f: (cx: Any) => void) => timers.push(f) },
      new(View: Any, props: Any) {
        const v = new View();
        v.init(props);
        app.push(v);
        return { view: v };
      },
    };
    const blocks = pace.newParts("tree");
    const drawing = () => {
      const plan = { rows: ["a large plan"] };
      pace.partIs(blocks, "rows 1", "1", () => {
        plan.rows.length;
        return kit.div();
      });
      return new WeakRef(plan);
    };
    const plan = drawing();
    pace.drawParts(blocks, maker);
    const copy = app.find((v) => v.c);
    copy.render(maker);
    pace.partsGone(blocks);
    // A draw and a timer that were already asked for still come, and make nothing anew.
    const made = app.length;
    for (const v of app) v.render(maker);
    for (const f of timers.splice(0)) f(maker);
    expect(app.length).toBe(made);
    expect(await alive([plan])).toBe(0);
    expect(app.length).toBe(made); // read last, so the views are held until here
  });

  test("a build that was on its way when the plan went is not taken for the one without it", async () => {
    const w = open();
    const host: Any = {};
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    planview.planTab(host, {}, alpha(), cx);
    host.project = alpha();
    await w.go({ kind: "dashboard" });
    w.building.ms = 400;
    // One item takes longer to read than a slice, so the build pauses in the middle as a large plan's does.
    w.values.set("agents", "pc.Alpha.cmd-1", {
      name: "cmd-1",
      get proof() {
        for (const end = Date.now() + 12; Date.now() < end; );
        return null;
      },
    });
    w.pages.known().dirty.clear();
    lib.liveProjectsNow();
    for (let i = 0; i < 500 && !w.building.on; i++) await sleep(1);
    expect(w.building.on).toBe(true);
    expect(await w.leave()).toBe(true);
    expect(host.project.slug).toBe(SLUG);
    expect(host.project.planItems.length).toBe(0);
  });

  test("the plan left a moment ago keeps its values and its one build, and the one left before it goes", async () => {
    // The Tasks tab: it reads the whole plan, which the Plan tab no longer does (task P39.SS2.SH2.T1).
    const w = open();
    const host: Any = {};
    await w.go({ kind: "project", slug: SLUG, tab: "tasks" });
    planview.planTab(host, {}, alpha(), cx);
    const st = host.planStates[SLUG];
    Object.assign(st, await planview.loadPlan(alpha(), st));
    planview.planTab(host, {}, alpha(), cx);
    const { model, view } = st;
    const kept = { name: w.pages.current(), slug: SLUG };
    await w.go({ kind: "dashboard" });
    expect(await w.leave({ kept })).toBe(false);
    expect(w.values.keys("tasks").length).toBe(TASKS + 1);
    expect([st.model, st.view]).toEqual([model, view]);
    // Opened again, its rows stand without a read or a build.
    await w.go({ kind: "project", slug: SLUG, tab: "tasks" }, "mp-view", false);
    expect(w.pages.planRead()).toBe(true);
    expect(st.model).toBe(model);
    // Its time is over, or another plan was left since: it goes as any other.
    const refs = weak();
    await w.go({ kind: "dashboard" });
    expect(await w.leave({ kept: { name: "project--Beta--pc" } })).toBe(true);
    expect(w.values.keys("tasks").length).toBe(0);
    expect(st.model).toBeNull();
    expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
  });

  test("a kept plan that goes for another one is not held by what was made of it either", async () => {
    const w = open();
    const host: Any = {};
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    planview.planTab(host, {}, alpha(), cx);
    host.project = alpha();
    const refs = weak();
    await w.go({ kind: "dashboard" });
    expect(await w.leave({ soon: true })).toBe(true); // the build without it is not waited for
    expect(w.values.keys("tasks").length).toBe(0);
    expect(await w.leave()).toBe(true); // so the next time gives back the rest
    expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
    expect(await w.leave()).toBe(false);
  });

  test("whoever still holds the project as it was holds what it is now, not the whole plan", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    // As a read that never came back does, and a handler the app keeps: for good, and nothing gives it up.
    const held = alpha();
    const refs = weak();
    expect(refs.length).toBe(TASKS + 1);
    await w.go({ kind: "dashboard" });
    expect(await w.leave()).toBe(true);
    expect(held).not.toBe(alpha());
    expect(held.planItems).toBe(alpha().planItems);
    expect(held.tasks).toBe(alpha().tasks);
    expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
    expect(held.slug).toBe(SLUG); // read last, so it is held until here
  });

  // Task P31.SS1.SH1.T40: a project was renewed once, then forgotten, so each round of opening and leaving a plan left one more
  // build that somebody held for good.
  test("whoever holds a project of an earlier visit, or of a build in the middle of one, holds the newest after every release", async () => {
    const w = open();
    const held: Any[] = [];
    const refs: WeakRef<object>[] = [];
    for (let round = 0; round < 3; round++) {
      await w.go({ kind: "project", slug: SLUG, tab: "plan" });
      held.push(alpha());
      refs.push(new WeakRef(alpha().planItems));
      w.values.set("tasks", "pc.Alpha.P1.T7", {
        ...{ id: "P1.T7", level: "task", parent: "P1", status: "doing" },
        ...{ title: `Lamp 7 of round ${round}`, desc: "changed on the page" },
      });
      lib.liveProjectsNow();
      await sleep(60);
      expect(alpha()).not.toBe(held.at(-1)); // built again while the page stood
      held.push(alpha());
      refs.push(new WeakRef(alpha().planItems));
      await w.go({ kind: "dashboard" });
      expect(await w.leave()).toBe(true);
      held.push(alpha());
      refs.push(new WeakRef(alpha().planItems));
      for (const p of held) expect(p.planItems).toBe(alpha().planItems);
    }
    expect(new Set(held).size).toBe(9);
    refs.pop(); // the newest build is there
    expect(await alive(refs)).toBeLessThanOrEqual(1);
    expect(held[0].slug).toBe(SLUG); // read last, so they are held until here
  });

  test("the same when the plan went ahead of another one, at the next time", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    const held = alpha();
    const refs = weak();
    await w.go({ kind: "dashboard" });
    expect(await w.leave({ soon: true })).toBe(true);
    expect(await w.leave()).toBe(true);
    expect(held.planItems).toBe(alpha().planItems);
    expect(await alive(refs)).toBeLessThan(NEARLY_NONE);
    expect(held.slug).toBe(SLUG);
  });

  test("which plan is kept: the last one left, for two minutes, and none beside another large one", () => {
    let page = "dashboard";
    const items: Record<string, number> = { a: 3000, b: 2000, small: 40 };
    const keeper = start.createKeeper({
      pages: { current: () => page, planShown: () => items[page] ?? null },
      slug: () => (items[page] ? `local:${page}` : null),
    });
    const go = (to: string, at: number) => {
      page = to;
      return keeper.look(at);
    };
    const kept = () => keeper.kept()?.name ?? null;
    expect([go("dashboard", 0), kept()]).toEqual([false, null]);
    expect([go("a", 1000), kept()]).toEqual([false, null]);
    expect([go("dashboard", 5000), kept()]).toEqual([false, "a"]);
    expect(keeper.kept().slug).toBe("local:a");
    go("agents", 60_000); // another page without a plan: the time goes on
    expect([keeper.over(124_999), kept()]).toEqual([false, "a"]);
    expect([keeper.over(125_000), kept()]).toEqual([true, null]);
    expect(keeper.over(125_100)).toBe(false);
    go("a", 130_000);
    go("dashboard", 131_000);
    expect([go("a", 140_000), kept()]).toEqual([false, null]); // back on screen
    go("dashboard", 141_000);
    expect([go("small", 142_000), kept()]).toEqual([false, "a"]);
    expect([go("dashboard", 143_000), kept()]).toEqual([false, "small"]);
    go("a", 144_000);
    go("dashboard", 145_000);
    expect([go("b", 146_000), kept()]).toEqual([true, null]);
    expect([go("b", 146_100), kept()]).toEqual([false, null]);
    expect([go("a", 147_000), kept()]).toEqual([true, null]); // from one large plan to the next
  });

  test("the terminals over a plan page give it back, and it comes from this machine's copy as it was", async () => {
    const w = open();
    const page = { kind: "project", slug: SLUG, tab: "plan" };
    await w.go(page);
    const before = rowsNow();
    expect(before.length).toBe(TASKS + 1);
    await w.go(page, "mp-terms");
    expect(await w.leave()).toBe(true);
    expect(w.values.keys("tasks").length).toBe(0);
    expect(alpha().name).toBe("Alpha"); // the side list, chat and status bar still have the project
    await w.go(page, "mp-view", false); // the store is not asked
    expect(rowsNow()).toEqual(before);
  });

  test("Artifacts left while it reads its list is asked again, until it has given its plan back", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    await artifacts.loadArtifacts(true);
    await w.go({ kind: "dashboard" });
    art().busy = Date.now();
    expect(await w.leave()).toBeNull();
    expect(art().list[0].body.tree.length).toBe(TASKS + 1);
    art().busy = 0;
    expect(await w.leave()).not.toBeNull();
    expect(art().list[0].body.tree.length).toBe(0);
  });

  test("of two plans picked quickly the last one is shown", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    await artifacts.loadArtifacts(true);
    const [big, small] = art().list;
    big.letBody();
    const steps: Promise<unknown>[] = [];
    const spawning = { ...cx, spawn: (f: Any) => void steps.push(f(cx)) };
    artifacts.choose(big, spawning); // laid out first, in steps
    artifacts.choose(small, spawning);
    await Promise.all(steps);
    expect(steps.length).toBe(1);
    expect(art().sel).toBe(small.key);
  });

  // Task P31.SS1.SH1.T37: it stayed whole here (T9), every item with its details, and FleetCommand's filled the window.
  test("a plan open under Artifacts is no page of its project: the window gives the project's values back, and only that one is laid out", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    await w.go({ kind: "artifacts" });
    await artifacts.loadArtifacts(true);
    const at = (id: string) => art().list.find((x: Any) => x.id === id);
    expect(art().sel).toBe(at("Alpha").key);
    expect(start.pageShown().kind).toBe("artifacts");
    expect(start.copyShown()).toEqual({ name: "Alpha", machine: "pc" }); // whose chat it is
    expect([at("Alpha").built, at("Beta").built]).toEqual([true, false]);
    await w.leave();
    expect(w.values.keys("tasks").length).toBe(0);
  });
});
