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
const chat: Any = await import(mod("chat.js"));
const pace: Any = await import(mod("drawpace.js"));
const GPUI: string = "gpui-kit"; // a name only the app and the stand-in have, not the type check
const kit: Any = await import(GPUI);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const homes: string[] = [];
afterEach(() => {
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
    view: { kind: "project" } as { kind: string },
    project: "Alpha" as string | null,
    chat: "Alpha" as string | null,
    panel: null as string | null,
  };
  const disk = { fails: false, slow: null as Promise<void> | null, writes: 0 };
  const pages = cache.createPages({
    values,
    cursors,
    view: () => at.view,
    project: () => (at.project ? { name: at.project, machine: "pc" } : null),
    chat: () => (at.chat ? { name: at.chat, machine: "pc" } : null),
    panel: () => at.panel,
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
    poll,
    async go(kind: string, project: string | null = "Alpha") {
      at.view = { kind };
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
    w.at.view = { kind: "project" };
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

  test("stays while the page is in view, while another page shows it, and while one of its Tasks is open", async () => {
    const w = windowOn();
    await w.go("project");
    expect(await w.pages.letGo()).toBe(false);
    expect(w.held()).toEqual(WHOLE);
    await w.go("map"); // its Tasks and agents, not its answered questions
    await w.pages.letGo();
    expect(w.held()).toEqual({ ...WHOLE, decisions: 1 });
    await w.go("project"); // and these come back though the rest never left
    expect(w.held()).toEqual(WHOLE);
    w.at.panel = "Alpha";
    await w.go("dashboard");
    await w.pages.letGo();
    expect(w.held()).toEqual(WHOLE);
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
    expect(await w.pages.letGo()).toBe(true);
    expect(w.held()).toEqual(GONE);
    w.at.view = { kind: "project" };
    await w.pages.open();
    expect(w.values.get("agents", "pc.Alpha.cmd-1").state).toBe("x");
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
    w.at.view = { kind: "project" };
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
      await lib.runProjectsBuild(() => sleep(building.ms));
      building.on = false;
    }, 1);
    const client = clientOf(s, values, cursors);
    clients.push(client);
    return {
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
      leave: () => start.letGo(pages, sleep, () => {}),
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

  test("a plan open under Artifacts stays whole, and only that one is laid out", async () => {
    const w = open();
    await w.go({ kind: "project", slug: SLUG, tab: "plan" });
    await w.go({ kind: "artifacts" });
    await artifacts.loadArtifacts(true);
    const at = (id: string) => art().list.find((x: Any) => x.id === id);
    expect(art().sel).toBe(at("Alpha").key);
    expect(start.copyShown()).toEqual({ name: "Alpha", machine: "pc" });
    expect([at("Alpha").built, at("Beta").built]).toEqual([true, false]);
    await w.leave();
    expect(w.values.keys("tasks").length).toBe(TASKS + 1);
    expect(at("Alpha").body.tree.length).toBe(TASKS + 1);
  });
});
