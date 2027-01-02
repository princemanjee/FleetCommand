// Task P31.SS1.SH1.T37: FleetCommand's plan under Artifacts filled the window's script memory. The owner's design of 30 Dec
// 2026: the breakdown holds its top level, the children of the levels that are open and the details of the one item that is
// clicked; the counts of a closed level come from a summary. What is read, not only what is drawn.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const tree: Any = await import(mod("plantree.js"));
const model: Any = await import(mod("planmodel.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const lib: Any = await import(mod("lib.js"));
const start: Any = await import(mod("livestart.js"));
const artifacts: Any = await import(mod("artifacts.js"));
const edits: Any = await import(mod("planedit.js"));
const planedit: Any = await import(mod("planeditview.js"));

const LONG = "what this one asks for, at length. ".repeat(60); // 2,100 characters
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// A reader as livestart.js makes one for a plan: it asks when it is told to, and keeps no link of its own.
const reader = (s: FakeStore) => (values: Any, cursors: Any) =>
  store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors,
    follow: false,
    pageBatch: 50,
    sleep,
    answerMs: 1000,
    pollLimitMs: 5000,
  });

/** A plan of 2 Planets, each with 2 Ships of `tasks` Tasks; every item has long details. */
function planOf(tasks = 5) {
  const items: Record<string, unknown>[] = [];
  for (const p of ["P1", "P2"]) {
    items.push({
      id: p,
      level: "epic",
      parent: null,
      title: `planet ${p}`,
      status: "doing",
      desc: LONG,
    });
    for (const s of ["SH1", "SH2"]) {
      const ship = `${p}.${s}`;
      items.push({
        id: ship,
        level: "sprint",
        parent: p,
        title: `ship ${ship}`,
        status: "doing",
        desc: LONG,
      });
      for (let t = 1; t <= tasks; t++)
        items.push({
          id: `${ship}.T${t}`,
          level: "task",
          parent: ship,
          title: `task ${ship}.T${t}`,
          status: t === 1 ? "done" : "todo",
          priority: t === 2 ? "urgent" : undefined,
          desc: LONG,
          detail: LONG,
          notes: [LONG],
        });
    }
  }
  return items;
}

/** A source that hands out `items` and says what it was asked for. */
function sourceOf(items: Record<string, unknown>[]) {
  const s = {
    items,
    asked: [] as string[][],
    passes: 0,
    sent: new Map<string, string>(), // what the last pass gave, as text
    gone: [] as string[],
    async outline(put: (ref: string, v: unknown) => void) {
      s.passes++;
      for (const x of s.items) {
        const text = JSON.stringify(x);
        if (s.sent.get(String(x.id)) === text) continue;
        s.sent.set(String(x.id), text);
        put(String(x.id), JSON.parse(text));
      }
      for (const id of s.gone.splice(0)) {
        s.sent.delete(id);
        put(id, null);
      }
      return { ok: true };
    },
    async rows(refs: string[], put: (ref: string, v: unknown) => void) {
      s.asked.push([...refs].sort());
      for (const x of s.items)
        if (refs.includes(String(x.id)))
          put(String(x.id), JSON.parse(JSON.stringify(x)));
      return { ok: true };
    },
    close() {},
  };
  return s;
}
const titled = (t: Any) =>
  t
    .items()
    .filter((x: Any) => x.title !== undefined)
    .map((x: Any) => x.id);
const chars = (t: Any) => JSON.stringify(t.items()).length;

describe("the measuring script", () => {
  const TEXT = [
    "window 1; trials of 60 s, 1 rounds: artifacts:30, idle:240",
    "idle               least 31.9 MiB, most 65.4 MiB, at the end 58.0 MiB",
    "   live, 466 values; 01-idle.png",
    "(the first trial above is the opening)",
    "artifacts          least 58.0 MiB, most 65.0 MiB, at the end 65.0 MiB",
    "bottom             least 69.1 MiB, most 170.5 MiB, at the end 70.4 MiB",
    "idle               least 62.5 MiB, most 70.4 MiB, at the end 66.0 MiB",
  ].join("\n");

  test("reads the steps of a run and holds them against the goal: never past 160, within 15 of the start after", async () => {
    const m = await import("../dev/p31-t37-breakdown-memory.ts");
    const steps = m.stepsIn(TEXT);
    expect(steps.map((s) => s.name)).toEqual([
      "idle",
      "artifacts",
      "bottom",
      "idle",
    ]);
    expect(m.judged(steps)).toEqual({
      ...{ start: 58, peak: 170.5, after: 66 },
      ...{ ok: false, known: true },
    });
    const under = m.stepsIn(TEXT.replace("170.5", "70.5"));
    expect(m.judged(under).ok).toBe(true);
    const held = m.stepsIn(TEXT.replace("at the end 66.0", "at the end 73.1"));
    expect(m.judged(held).ok).toBe(false);
    // A window whose memory could not be read proves nothing.
    const none = m.stepsIn(
      "idle  least unknown, most unknown, at the end unknown (no reader)\nidle  least unknown, most unknown, at the end unknown (no reader)",
    );
    expect(m.judged(none)).toMatchObject({ ok: false, known: false });
  });
});

describe("a plan's breakdown", () => {
  test("opens with the top level only: every other item is in the summary, without its title or its texts", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    expect(t.whole()).toBe(true);
    expect(t.size()).toBe(26);
    expect(titled(t)).toEqual(["P1", "P2"]);
    expect(s.asked).toEqual([]); // the top level came with the summary's pass
    for (const x of t.items()) {
      expect(x.desc).toBeUndefined();
      expect(x.detail).toBeUndefined();
      expect(x.notes).toBeUndefined();
    }
    // 26 items of 2,100 to 6,300 characters each, and the tree holds a few thousand.
    expect(JSON.stringify(planOf()).length).toBeGreaterThan(130_000);
    expect(chars(t)).toBeLessThan(4000);
  });

  test("counts a closed level from the summary, as the page counts the whole plan", async () => {
    const all = planOf();
    const t = tree.createPlanTree(sourceOf(all));
    await t.read();
    const lazy = model.tallied(model.treeOf(null, t.items(), "mine"));
    const whole = model.tallied(model.treeOf(null, all, "mine"));
    expect(lazy.roll.get("P1")).toEqual({ n: 10, d: 2 });
    expect([...lazy.roll]).toEqual([...whole.roll]);
    expect(lazy.totals).toEqual(whole.totals);
  });

  test("reads the children of a level when it is opened, and gives them back when it is closed", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    await t.show({ open: ["P1"] });
    expect(s.asked).toEqual([["P1.SH1", "P1.SH2"]]);
    expect(titled(t)).toEqual(["P1", "P1.SH1", "P1.SH2", "P2"]);
    await t.show({ open: ["P1", "P1.SH2"] });
    expect(s.asked[1]).toEqual([1, 2, 3, 4, 5].map((n) => `P1.SH2.T${n}`));
    expect(titled(t).length).toBe(9);
    expect(t.ready()).toBe(true);
    // Closed again: nothing is asked, and the rows are gone at once.
    const done = t.show({ open: [] });
    expect(titled(t)).toEqual(["P1", "P2"]);
    await done;
    expect(s.asked.length).toBe(2);
    expect(chars(t)).toBeLessThan(4000);
  });

  test("reads an item's details when it is clicked, and gives them back when it is closed", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    await t.show({ open: ["P1", "P1.SH1"], pick: "P1.SH1.T2" });
    const of = (id: string) => t.items().find((x: Any) => x.id === id);
    expect(of("P1.SH1.T2").desc).toBe(LONG);
    expect(of("P1.SH1.T2").notes).toEqual([LONG]);
    expect(of("P1.SH1.T3").desc).toBeUndefined();
    const with1 = chars(t);
    await t.show({ open: ["P1", "P1.SH1"], pick: "P1.SH1.T3" });
    expect(of("P1.SH1.T2").desc).toBeUndefined();
    expect(of("P1.SH1.T3").desc).toBe(LONG);
    expect(chars(t)).toBe(with1);
    await t.show({ open: ["P1", "P1.SH1"], pick: null });
    expect(of("P1.SH1.T3").desc).toBeUndefined();
    expect(of("P1.SH1.T3").title).toBe("task P1.SH1.T3");
    // An item with no details recorded reads as one with none, not as one still being read.
    s.items.push({ id: "P3", level: "epic", parent: null, title: "bare" });
    await t.read();
    await t.show({ pick: "P3" });
    expect(of("P3").desc).toBe("");
  });

  test("Expand all reads every row and no text, and Collapse all gives them back", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    await t.show({ all: true });
    expect(titled(t).length).toBe(26);
    expect(s.asked.length).toBe(1);
    expect(s.asked[0]?.length).toBe(24);
    expect(chars(t)).toBeLessThan(8000);
    await t.show({});
    expect(titled(t)).toEqual(["P1", "P2"]);
  });

  test("a later read brings what changed: a count under a closed level, the title of an open row, an item that is gone", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    await t.show({ open: ["P1"] });
    const roll = () =>
      model.tallied(model.treeOf(null, t.items(), "mine")).roll;
    expect(roll().get("P2")).toEqual({ n: 10, d: 2 });
    const before = t.items();
    (s.items.find((x) => x.id === "P2.SH1.T3") as Any).status = "done";
    (s.items.find((x) => x.id === "P1.SH1") as Any).title = "renamed";
    s.items = s.items.filter((x) => x.id !== "P2.SH2.T5");
    s.gone.push("P2.SH2.T5");
    await t.read();
    expect(t.items()).not.toBe(before); // a new list: what was laid out of the old one is not used again
    expect(roll().get("P2")).toEqual({ n: 9, d: 3 });
    expect(t.items().find((x: Any) => x.id === "P1.SH1").title).toBe("renamed");
    expect(t.has("P2.SH2.T5")).toBe(false);
    expect(s.asked.length).toBe(1); // the change itself was enough
    // Nothing changed: the list is the same one, so nothing is laid out again.
    const same = t.items();
    await t.read();
    expect(t.items()).toBe(same);
  });

  test("a link to one item says which levels to open above it", async () => {
    const t = tree.createPlanTree(sourceOf(planOf()));
    await t.read();
    expect(t.path("P2.SH1.T4")).toEqual(["P2", "P2.SH1", "P2.SH1.T4"]);
    expect(t.path("nowhere")).toBeNull();
  });

  test("an item whose parent is not in the plan stands at the top, as on the whole plan", async () => {
    const s = sourceOf([
      ...planOf(1),
      { id: "X9", level: "task", parent: "gone", title: "an orphan" },
    ]);
    const t = tree.createPlanTree(s);
    await t.read();
    expect(titled(t)).toEqual(["P1", "P2", "X9"]);
    expect(s.asked).toEqual([["X9"]]);
  });

  test("a read that fails says so and keeps what was here; given back, it holds nothing", async () => {
    const s = sourceOf(planOf());
    const t = tree.createPlanTree(s);
    await t.read();
    s.outline = async () => ({ ok: false, err: "the store is away" });
    await t.read();
    expect(t.err()).toBe("the store is away");
    expect(t.size()).toBe(26);
    t.close();
    expect(t.items()).toEqual([]);
    expect(t.size()).toBe(0);
  });

  test("the items come in the plan's order of ids, whatever order they were read in", async () => {
    const t = tree.createPlanTree(sourceOf(planOf(11).reverse()));
    await t.read();
    const ids = t.items().map((x: Any) => x.id);
    expect(ids.slice(0, 3)).toEqual(["P1", "P1.SH1", "P1.SH1.T1"]);
    expect(ids.indexOf("P1.SH1.T2")).toBeLessThan(ids.indexOf("P1.SH1.T10"));
  });
});

describe("a breakdown read from the live store", () => {
  const stores: FakeStore[] = [];
  afterEach(() => stores.splice(0));
  function filled(tasks = 40) {
    const s = new FakeStore();
    stores.push(s);
    s.put("tasks", "pc.Alpha.plan", {
      title: "Alpha",
      labels: { epic: "World" },
    });
    for (const x of planOf(tasks))
      s.put("tasks", `pc.Alpha.${x.id}`, x as never);
    s.put("tasks", "pc.Beta.P1", { id: "P1", level: "epic", title: "other" });
    return s;
  }
  const sourceOn = (s: FakeStore) =>
    tree.storePlanSource({
      client: reader(s),
      machine: "pc",
      project: "Alpha",
    });

  test("holds the summary and the open rows of its own plan, and asks the store for a level's rows by name", async () => {
    const s = filled();
    const t = tree.createPlanTree(sourceOn(s));
    await t.read();
    expect(t.err()).toBeNull();
    expect(t.size()).toBe(2 + 4 + 160);
    expect(titled(t)).toEqual(["P1", "P2"]);
    expect(t.labels()).toEqual({ epic: "World" });
    expect(chars(t)).toBeLessThan(20_000); // of 800,000 characters in the store
    s.sent = [];
    await t.show({ open: ["P2"] });
    expect(s.sent.sort()).toEqual([
      "$KV.tasks.pc.Alpha.P2.SH1",
      "$KV.tasks.pc.Alpha.P2.SH2",
    ]);
    expect(titled(t)).toEqual(["P1", "P2", "P2.SH1", "P2.SH2"]);
  });

  test("after the first read the store sends only what changed", async () => {
    const s = filled();
    const t = tree.createPlanTree(sourceOn(s));
    await t.read();
    s.sent = [];
    await t.read();
    expect(s.sent).toEqual([]);
    s.put("tasks", "pc.Alpha.P1.SH1.T7", {
      id: "P1.SH1.T7",
      level: "task",
      parent: "P1.SH1",
      title: "task P1.SH1.T7",
      status: "done",
      desc: LONG,
    });
    s.del("tasks", "pc.Alpha.P1.SH1.T8");
    await t.read();
    // The changed item, and the word that the other one is gone.
    expect(s.sent).toEqual([
      "$KV.tasks.pc.Alpha.P1.SH1.T7",
      "$KV.tasks.pc.Alpha.P1.SH1.T8",
    ]);
    expect(t.has("P1.SH1.T8")).toBe(false);
    const roll = model.tallied(model.treeOf(null, t.items(), "mine")).roll;
    expect(roll.get("P1.SH1")).toEqual({ n: 39, d: 2 });
  });

  test("an item's details come by its own name, and a store that is away is said", async () => {
    const s = filled();
    const t = tree.createPlanTree(sourceOn(s));
    await t.read();
    s.sent = [];
    await t.show({ pick: "P1.SH2.T3" });
    expect(s.sent).toEqual(["$KV.tasks.pc.Alpha.P1.SH2.T3"]);
    expect(t.items().find((x: Any) => x.id === "P1.SH2.T3").detail).toBe(LONG);
    t.close();
    const away = tree.createPlanTree(
      tree.storePlanSource({
        client: (values: Any, cursors: Any) => {
          const c = reader(s)(values, cursors);
          return {
            ...c,
            pollOne: async () => ({ ok: false, error: "it does not answer" }),
          };
        },
        machine: "pc",
        project: "Alpha",
      }),
    );
    await away.read();
    expect(away.err()).toBe("it does not answer");
    expect(away.whole()).toBe(false);
  });
});

describe("a project's plan under Artifacts, in a window that reads the live store", () => {
  let restore = () => {};
  let builder: ReturnType<typeof setInterval> | undefined;
  let asOf: number | null = null;
  const clients: { stop(): unknown }[] = [];
  const art = () => (globalThis as Any).__fvArt;
  beforeEach(() => {
    asOf = lib.liveValues().asOf;
    restore = mock.keepModState();
    Object.assign(art(), { at: 0, busy: 0, list: [], sel: null, tab: "tree" });
    Object.assign(art(), { body: {}, shown: null, demo: false, lazy: null });
    Object.assign(art(), { open: {}, pick: {}, openVer: 0 });
  });
  afterEach(() => {
    clearInterval(builder);
    for (const c of clients.splice(0)) c.stop();
    art().lazy?.t.close();
    art().lazy = null;
    tree.lendPlanReader(null);
    lib.setLiveStepper(null);
    forgetLive(lib, mock.sharedStore);
    mock.sharedStore.delete("mp.center");
    restore();
    lib.liveValues().asOf = asOf;
  });
  const KEY = "sd|local:Alpha";
  const NS = `a:${KEY}`;

  /** The window's own wiring over a store that holds Alpha's plan (26 items with long details) and a small Beta. */
  async function open(plan = planOf()) {
    const s = new FakeStore();
    s.put("fleet", "pc._.machine", { version: "1" });
    for (const sd of ["Alpha", "Beta"]) {
      s.put("spacedocks", `pc.${sd}.listing`, { name: sd, path: `/x/${sd}` });
      s.put("spacedocks", `pc.${sd}.summary`, { open: [], recent: [] });
    }
    for (const x of plan) s.put("tasks", `pc.Alpha.${x.id}`, x as never);
    s.put("tasks", "pc.Beta.P1", { id: "P1", level: "epic", title: "other" });
    const values = lib.liveValues();
    const cursors = new Map();
    const pages = cache.createPages({
      values,
      cursors,
      sleep,
      view: start.pageShown,
      project: start.copyShown,
      chat: lib.projectCopy,
      panel: lib.panelProject,
      meta: () => ({ here: "pc", home: "pc" }),
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages(pages);
    lib.setLiveStepper({ sleep });
    const building = { on: false };
    builder = setInterval(async () => {
      if (building.on || !lib.projectsBuildWanted()) return;
      building.on = true;
      await lib.runProjectsBuild(() => sleep(1));
      building.on = false;
    }, 1);
    const client = clientOf(s, values, cursors);
    clients.push(client);
    tree.lendPlanReader(reader(s));
    // The programs the page runs: none may read a plan.
    const ran: string[] = [];
    mock.setExecHandler(
      async (command: string, args: string[] = []) => {
        ran.push([command, ...args].join(" "));
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
    const jobs: Promise<unknown>[] = [];
    const cx: Any = {
      notify() {},
      timer: { after() {} },
      spawn: (f: Any) => void jobs.push(Promise.resolve(f(cx))),
    };
    const words = (e: Any): string[] =>
      typeof e === "string"
        ? [e]
        : Array.isArray(e)
          ? e.flatMap(words)
          : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
              op === "child" || op === "children" ? words(v[0]) : [],
            );
    const theme = new Proxy({}, { get: () => "#123456" });
    const draw = () => {
      mock.setRecordElements(true);
      try {
        const ws = { contentW: () => 1200 };
        return words(artifacts.artifactsView(ws, theme, cx)).join("\n");
      } finally {
        mock.setRecordElements(false);
      }
    };
    const w = {
      store: s,
      values,
      pages,
      ran,
      async go(view: Any) {
        mock.sharedStore.set("mp.view", view);
        mock.sharedStore.set("mp.center", "mp-view");
        await pages.open();
        const plan = pages.plan();
        expect((await client.pollOne(plan.reads)).ok).toBe(true);
        await plan.done();
        lib.copyChanged();
        lib.liveProjectsNow();
        await sleep(60);
      },
      /** The page as it reads once all it asked for is in. */
      async page() {
        for (let i = 0; i < 6; i++) {
          draw();
          if (!jobs.length) break;
          await Promise.all(jobs.splice(0));
        }
        return draw();
      },
      /** A press on a row's arrow, on Expand all or Collapse all. */
      opened(open: Record<string, boolean>) {
        art().open[NS] = open;
        art().openVer++;
      },
      leave: () => start.letGo(pages, sleep, () => {}),
    };
    mock.sharedStore.set("mp.project", "local:Alpha");
    await w.go({ kind: "artifacts", tab: "tree" });
    await artifacts.loadArtifacts(true);
    art().sel = KEY;
    art().tab = "tree";
    return w;
  }
  const tasksHeld = () =>
    lib
      .liveValues()
      .keys("tasks")
      .filter((k: string) => k.startsWith("pc.Alpha."));

  test("it opens with its top level only, counted, and the window takes no item of the plan into its values", async () => {
    const w = await open();
    const text = await w.page();
    expect(text).toContain("planet P1");
    expect(text).toContain("planet P2");
    expect(text).not.toContain("ship P1.SH1");
    expect(text).not.toContain("task P1.SH1.T1");
    expect(text).toContain("2/10"); // a closed Planet's Tasks done, from the summary
    expect(text).toContain("4 of 20 tasks done");
    expect(text).toContain("Breakdown · 26");
    expect(tasksHeld()).toEqual([]);
    expect(start.pageShown().kind).toBe("artifacts");
  });

  test("a level's rows come when it is opened and go when it is closed; an item's details when it is clicked", async () => {
    const w = await open();
    await w.page();
    w.store.sent = [];
    w.opened({ P1: true });
    let text = await w.page();
    expect(text).toContain("ship P1.SH1");
    expect(text).toContain("ship P1.SH2");
    expect(text).not.toContain("ship P2.SH1");
    expect(text).not.toContain("task P1.SH1.T1");
    expect(w.store.sent.sort()).toEqual([
      "$KV.tasks.pc.Alpha.P1.SH1",
      "$KV.tasks.pc.Alpha.P1.SH2",
    ]);
    w.opened({ P1: true, "P1.SH1": true });
    art().pick[NS] = "P1.SH1.T2";
    text = await w.page();
    expect(text).toContain("task P1.SH1.T2");
    expect(text).toContain("what this one asks for, at length."); // its details, in its panel
    const held = () => JSON.stringify(art().lazy.t.items()).length;
    expect(held()).toBeGreaterThan(2000);
    delete art().pick[NS];
    w.opened({});
    text = await w.page();
    expect(text).not.toContain("ship P1.SH1");
    expect(held()).toBeLessThan(4000);
    expect(tasksHeld()).toEqual([]);
  });

  test("Expand all shows every row, and Collapse all gives them back", async () => {
    const w = await open();
    await w.page();
    w.opened(Object.fromEntries(planOf().map((x) => [x.id, true])));
    let text = await w.page();
    expect(text).toContain("task P2.SH2.T5");
    expect(art().lazy.t.ready()).toBe(true);
    w.opened({});
    text = await w.page();
    expect(text).not.toContain("task P2.SH2.T5");
    expect(JSON.stringify(art().lazy.t.items()).length).toBeLessThan(4000);
  });

  test("the plan's file is never read, also while an authorized Task has not started", async () => {
    const plan = planOf();
    Object.assign(plan.find((x) => x.id === "P1.SH1.T3") as object, {
      authorized: { at: new Date().toISOString() },
    });
    const w = await open(plan);
    w.opened({ P1: true, "P1.SH1": true });
    art().pick[NS] = "P1.SH1.T3";
    for (const tab of ["tree", "plan", "map", "tree"]) {
      art().tab = tab;
      await w.page();
    }
    expect(w.ran.filter((c) => /plan\.json|plan ls|file read/.test(c))).toEqual(
      [],
    );
  });

  test("a link to one item opens the levels above it, also to an item that is done", async () => {
    const w = await open();
    await w.page();
    expect(await artifacts.planGo("P2.SH1.T1", true)).toBe(true); // a done one: only the summary knows it
    const text = await w.page();
    expect(text).toContain("ship P2.SH1");
    expect(text).toContain("task P2.SH1.T1");
    expect(text).not.toContain("ship P1.SH1");
    expect(art().pick[NS]).toBe("P2.SH1.T1");
    expect(await artifacts.planGo("P9.nowhere", false)).toBe(false);
  });

  test("the Map shows every Task once its rows are in; the Plan tab counts from the summary", async () => {
    const w = await open();
    art().tab = "map";
    let text = await w.page();
    expect(text).toContain("4 of 20 tasks done");
    expect(text).toContain("planet P1");
    art().tab = "plan";
    text = await w.page();
    expect(text).toContain("4 of 20 Missions done.");
    expect(JSON.stringify(art().lazy.t.items()).length).toBeLessThan(4000);
  });

  // The right-click menu reads the plan's file for the details of a row (planeditview.js openMenuOn), and a save then reads it
  // again. The file has the change before the store's copy, the one this page draws: laid out ahead, it let go of the change,
  // and the row stood in its old place under "Place saved" (task P33.SS1.SH2.T6).
  test("a row that was moved, and a title that was written, stay so while only the plan's file has them", async () => {
    edits.resetEditsForTest();
    const w = await open();
    w.opened({ P1: true });
    await w.page();
    const { ctx } = art().list.find((x: Any) => x.key === KEY);
    let file = planOf();
    mock.setReadTextFileHandler(async (path: string) =>
      path.endsWith("plan.json")
        ? JSON.stringify({ project: "Alpha", items: file })
        : null,
    );
    const jobs: Promise<unknown>[] = [];
    const cx: Any = {
      notify() {},
      timer: { after() {} },
      spawn: (f: Any) => void jobs.push(Promise.resolve(f(cx))),
    };
    const ships = async () =>
      [...(await w.page()).matchAll(/ship (P1\.SH\d)|renamed/g)].map(
        (m) => m[1] ?? m[0],
      );
    try {
      planedit.wantFull(ctx, cx); // the menu was opened
      await Promise.all(jobs.splice(0));
      expect(edits.fullPlan(ctx.key)?.items?.length).toBe(26);
      expect(await ships()).toEqual(["P1.SH1", "P1.SH2"]);

      const item = { id: "P1.SH1", parent: "P1", title: "ship P1.SH1" };
      const was = ["P1.SH1", "P1.SH2"];
      const send = async () => ({ ok: true, err: "" });
      const down = edits.stepMove(was, item.id, "down");
      await edits.saveOrder(ctx, item, down, was, send);
      await edits.saveFields(ctx, item, { title: "renamed" }, send);
      const place: Record<string, number> = { "P1.SH2": 1, "P1.SH1": 2 };
      file = planOf().map((x) => ({
        ...x,
        ...(place[String(x.id)] ? { order: place[String(x.id)] } : {}),
        ...(x.id === "P1.SH1" ? { title: "renamed" } : {}),
      }));
      planedit.planSaved(ctx, cx);
      await Promise.all(jobs.splice(0));
      expect(
        edits.fullPlan(ctx.key)?.items.find((x: Any) => x.id === "P1.SH1")
          .title,
      ).toBe("renamed"); // the file was read again
      expect(await ships()).toEqual(["P1.SH2", "renamed"]);

      // The store has it too, and then another change from elsewhere: that one wins.
      for (const x of file)
        w.store.put("tasks", `pc.Alpha.${x.id}`, x as never);
      art().lazy.due = true;
      expect(await ships()).toEqual(["P1.SH2", "renamed"]);
      for (const x of planOf())
        w.store.put("tasks", `pc.Alpha.${x.id}`, x as never);
      art().lazy.due = true;
      expect(await ships()).toEqual(["P1.SH1", "P1.SH2"]);
    } finally {
      mock.resetReadTextFileHandler();
      edits.resetEditsForTest();
    }
  });

  test("a change in the store is drawn at the next read, and the page that is left gives its plan back", async () => {
    const w = await open();
    await w.page();
    w.store.put("tasks", "pc.Alpha.P1.SH1.T2", {
      ...{ id: "P1.SH1.T2", level: "task", parent: "P1.SH1" },
      ...{ title: "task P1.SH1.T2", status: "done", desc: LONG },
    });
    art().lazy.due = true;
    const text = await w.page();
    expect(text).toContain("3/10");
    const t = art().lazy.t;
    await w.go({ kind: "dashboard" });
    await w.leave();
    expect(art().lazy).toBeNull();
    expect(t.size()).toBe(0);
  });
});
