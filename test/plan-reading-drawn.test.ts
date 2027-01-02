// Task P30.SS1.SH1.T60: the Plan tab says "Reading the plan" until the model it DRAWS holds the whole read. On 25 Dec the
// store read had ended, the projects were still built from the values of a moment before, and the tab said "7 Planets, 5
// Space Stations, 5 Ships, 24 Tasks" and "0/0 done" of a plan of 13 Space Stations and 48 Tasks.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { clientOf, FakeStore } from "./fake-live-store.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const plan: Any = await import(mod("planview.js"));
const { LiveValues }: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const holds: Any = await import(mod("localcopy.js"));
const { flushNotes }: Any = await import(mod("drawpace.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared live state of the mod
const LIVE = (globalThis as any).__fvLive;
// What these tests leave in the mod (the side list's projects, the values) is put back at the end: every file of one
// process shares it, and the next one's first window would list this file's projects as read.
const restore = mock.keepModState();

const HERE = "prince-desktop";
const SLUG = "local:DeskCam";
const row = (id: string, level: string, status = "done") => ({
  id,
  level,
  status,
  title: id,
  parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
});
const PLAN = [
  row("P1", "epic"),
  row("P2", "epic"),
  row("P1.SS1", "feature"),
  row("P1.SS1.SH1", "sprint"),
  row("P1.SS1.SH1.T1", "task"),
  row("P2.SS1", "feature"),
  row("P2.SS1.SH1", "sprint"),
  row("P2.SS1.SH1.T1", "task", "todo"),
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const put = (v: Any, rows: Any[]) => {
  for (const x of rows) v.set("tasks", `${HERE}.DeskCam.${x.id}`, x, 1);
};
const cx: Any = {
  notify() {},
  timer: { after() {} },
  spawn: (f: Any) => f(cx),
};

// What the drawn elements say: every text child of the tree.
const texts = (el: Any): string[] => {
  if (typeof el === "string") return [el];
  const ops: [string, Any[]][] = el?.__ops ?? [];
  return ops.flatMap(([n, a]) =>
    n === "child"
      ? texts(a[0])
      : n === "children"
        ? [...a[0]].flatMap(texts)
        : [],
  );
};
const t = new Proxy({}, { get: () => "#000000" });

let pages: Any;
let v: Any;
const host: Any = {};
const projects = () => LIVE.proj?.list ?? [];
const project = () => projects().find((x: Any) => x.slug === SLUG);
const draw = async (p = project()) => {
  const el = plan.planTab(host, t, p, cx);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return el;
};
// What the tab says it drew is a note: it is written with the next redraw (drawpace.js).
const drawn = () => {
  flushNotes();
  return mock.sharedStore.get("mp.planDraw");
};
const build = async () => {
  lib.liveProjectsNow();
  await lib.runProjectsBuild(async () => {});
};

beforeEach(() => {
  mock.setExecHandler(async () => new Promise(() => {}));
  mock.sharedStore.set("mp.view", { kind: "project", slug: SLUG });
  mock.sharedStore.set("mp.project", SLUG);
  v = new LiveValues();
  v.set("fleet", `${HERE}._.machine`, { reachable: true }, 1);
  v.set("spacedocks", `${HERE}.DeskCam.listing`, { name: "DeskCam" }, 1);
  v.set("tasks", `${HERE}.DeskCam.plan`, { title: "DeskCam plan" }, 1);
  LIVE.values = v;
  LIVE.held = true;
  LIVE.proj = undefined;
  LIVE.dirty = undefined;
  let at: number | null = null;
  pages = {
    ready: () => true,
    planRead: () => at !== null,
    planReadAt: () => at,
    end: () => {
      at = v.revOf("tasks");
    },
  };
  LIVE.pages = pages;
  lib.setLiveStepper({ sleep });
  lib.setLiveWho({ here: HERE, home: HERE });
  lib.setLiveState({ phase: "live" });
  for (const k of Object.keys(host)) delete host[k];
  flushNotes();
  mock.sharedStore.delete("mp.planDraw");
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 30)); // a list still being read ends first
  LIVE.values = new LiveValues();
  LIVE.held = false;
  LIVE.here = undefined;
  LIVE.pages = undefined;
  LIVE.proj = undefined;
  LIVE.dirty = undefined;
  lib.setLiveStepper(null);
  lib.setLiveState({ phase: null });
  mock.resetSharedStore();
  restore();
});

describe("the Plan tab between the end of the read and the draw of it", () => {
  test("the read has ended and the projects are not built from it yet: still reading", async () => {
    put(v, PLAN.slice(0, 4));
    await build();
    await draw();
    await draw();
    expect(drawn()).toMatchObject({ planets: 2, reading: true });
    // The rest comes in and the read ends; the build of it has not run.
    put(v, PLAN.slice(4));
    pages.end();
    await draw();
    expect(lib.liveReadingPlans(host.planStates[SLUG].rows)).toBe(true);
    expect(drawn()).toMatchObject({ reading: true });
  });

  test("the projects are built and the model is not: still reading; with the model, the whole plan", async () => {
    put(v, PLAN.slice(0, 4));
    await build();
    await draw();
    await draw();
    put(v, PLAN.slice(4));
    pages.end();
    await build();
    const s = host.planStates[SLUG];
    // This draw starts the model's build and still draws the old one.
    expect(s.model.levelCount.task).toBe(0);
    plan.planTab(host, t, project(), cx);
    expect(drawn()).toMatchObject({ reading: true });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await draw();
    expect(s.model.levelCount.task).toBe(2);
    expect(drawn()).toMatchObject({ planets: 2, reading: false });
  });

  test("no count of a part is on the page: not in the header, a Planet's row or the board", async () => {
    mock.setRecordElements(true);
    try {
      put(v, PLAN.slice(0, 5));
      v.progress.set(`tasks|${HERE}.DeskCam.P1.>`, {
        done: true,
        at: v.revOf("tasks"),
      });
      await build();
      await draw();
      const part = texts(await draw());
      expect(part).toContain("Reading the plan: 5 so far");
      // P1 was opened and read whole: its count is true. P2 was not.
      expect(part.filter((x) => / done$/.test(x))).toEqual([
        "1/1 done",
        "1/1 done",
      ]);
      expect(part).toContain("reading…");
      expect(part.join("\n")).not.toMatch(/ · \d+ Mission|Board: every task/);
      put(v, PLAN.slice(5));
      pages.end();
      await build();
      await draw();
      const whole = texts(await draw());
      expect(whole.join("\n")).toMatch(/2 Planets · .* · 2 Missions/);
      expect(whole).toContain("0/1 done");
      expect(whole).not.toContain("reading…");
      expect(whole).toContain("Board: every task");
    } finally {
      mock.setRecordElements(false);
    }
  });

  // The project's summary brings recent Tasks before their Ships: hundreds of them, each drawn as a row at the top level,
  // took the draw past the runtime's limit ("This view could not be re-rendered", in the pictures of 25 Dec).
  test("a Task whose Ship is not in yet waits for it; in a whole plan one with no Ship is still listed", async () => {
    mock.setRecordElements(true);
    try {
      put(v, [...PLAN.slice(0, 2), PLAN[7]]);
      await build();
      await draw();
      const part = texts(await draw());
      expect(part).toContain("P2");
      expect(part).not.toContain("P2.SS1.SH1.T1");
      pages.end();
      put(v, [{ ...PLAN[7], title: "again" }]);
      await build();
      await draw();
      expect(texts(await draw())).toContain("P2.SS1.SH1.T1");
    } finally {
      mock.setRecordElements(false);
    }
  });

  test("the panel of an opened item gives no count of a part either", async () => {
    mock.setRecordElements(true);
    try {
      put(v, PLAN);
      v.progress.set(`tasks|${HERE}.DeskCam.P1.>`, {
        done: true,
        at: v.revOf("tasks"),
      });
      await build();
      await draw();
      const panel = async (id: string) => {
        host.planStates[SLUG].sel = id;
        return texts(await draw());
      };
      const count = (x: string) => /^\d+ of \d+ tasks? done$/.test(x);
      // P1 was read whole; P2, and a Space Station under it, were not.
      expect((await panel("P1")).filter(count)).toEqual(["1 of 1 task done"]);
      expect((await panel("P2")).filter(count)).toEqual([]);
      expect((await panel("P2.SS1")).filter(count)).toEqual([]);
      pages.end();
      await build();
      await draw();
      expect((await panel("P2")).filter(count)).toEqual(["0 of 1 task done"]);
    } finally {
      mock.setRecordElements(false);
    }
  });

  test("a page still holding the project of before the last build draws the newest rows", async () => {
    put(v, PLAN.slice(0, 4));
    await build();
    const old = project();
    put(v, PLAN.slice(4));
    pages.end();
    await build();
    await draw(old);
    await draw(old);
    expect(host.planStates[SLUG].model.levelCount.task).toBe(2);
    expect(drawn()).toMatchObject({ reading: false });
  });

  test("a change after the read keeps the whole plan on screen: it is never reading again", async () => {
    put(v, PLAN);
    pages.end();
    await build();
    await draw();
    await draw();
    put(v, [row("P2.SS1.SH1.T1", "task")]);
    await draw();
    expect(drawn()).toMatchObject({ reading: false });
  });

  test("while nothing is in, the draws tell the shared state once (each telling draws again)", async () => {
    await build();
    let told = 0;
    const set = mock.sharedStore.set.bind(mock.sharedStore);
    mock.sharedStore.set = (k: string, x: unknown) => {
      if (k === "mp.planDraw") told++;
      return set(k, x);
    };
    try {
      for (let i = 0; i < 5; i++) {
        await draw();
        flushNotes();
      }
    } finally {
      delete mock.sharedStore.set;
    }
    expect(told).toBe(1);
  });
});

describe("a Planet's own count while the plan is read", () => {
  const read = (id: string, at: number | null) =>
    v.progress.set(`tasks|${HERE}.DeskCam.${id}.>`, {
      done: at !== null,
      at,
    });
  test("is given only once that Planet is read and drawn", async () => {
    put(v, PLAN.slice(0, 5));
    read("P1", v.revOf("tasks"));
    await build();
    const p = project();
    expect(lib.livePlanetWhole(p, p.planItems, "P1")).toBe(true);
    expect(lib.livePlanetWhole(p, p.planItems, "P2")).toBe(false);
    // P2 is read now, and the rows are from before that.
    put(v, PLAN.slice(5));
    read("P2", v.revOf("tasks"));
    expect(lib.livePlanetWhole(p, p.planItems, "P2")).toBe(false);
    await build();
    expect(lib.livePlanetWhole(p, project().planItems, "P2")).toBe(true);
  });
});

describe("the reads of a Plan page", () => {
  const filled = () => {
    const s = new FakeStore();
    s.put("fleet", "mac._.machine", { version: "1" });
    s.put("spacedocks", "mac.Alpha.listing", { name: "Alpha" });
    s.put("decisions", "mac.Alpha.H1", { kind: "hold", id: "H1" });
    for (const p of ["P1", "P2", "P3", "P4"]) {
      s.put("tasks", `mac.Alpha.${p}`, row(p, "epic"));
      for (let i = 1; i <= 7; i++)
        s.put("tasks", `mac.Alpha.${p}.T${i}`, row(`${p}.T${i}`, "task"));
    }
    return s;
  };
  const pagesOn = (values: Any, cursors: Any) =>
    cache.createPages({
      values,
      cursors,
      view: () => ({ ...WHOLE_PAGE }),
      project: () => ({ name: "Alpha", machine: "mac" }),
      meta: () => ({ here: "pc", home: "mac" }),
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
      sleep,
    });
  const count = (values: Any, p: string) =>
    values.keys("tasks").filter((k: string) => k.startsWith(`mac.Alpha.${p}.`))
      .length;

  test("the plan is in as soon as its own reads end, before the page's decisions", async () => {
    const s = filled();
    const values = new LiveValues();
    const cursors = new Map();
    const p = pagesOn(values, cursors);
    let atDecision: boolean | null = null;
    values.onChange((bucket: string) => {
      if (bucket === "decisions") atDecision ??= p.planRead();
      if (bucket === "tasks") expect(p.planRead()).toBe(false);
    });
    const r = p.plan();
    const got = await clientOf(s, values, cursors).pollOne(r.reads, r.urgent);
    expect(got.ok).toBe(true);
    expect(atDecision as unknown as boolean).toBe(true);
    expect(p.planReadAt()).toBe(values.revOf("tasks"));
  });

  test("a Planet opened while the plan's pages come in is whole before the others are", async () => {
    const s = filled();
    const values = new LiveValues();
    const cursors = new Map();
    const p = pagesOn(values, cursors);
    let opened = false;
    let others: number[] | null = null;
    values.onChange((bucket: string, key: string) => {
      // The owner opens the last Planet once the first one's tasks start to come in.
      if (bucket === "tasks" && key.startsWith("mac.Alpha.P1.") && !opened) {
        opened = true;
        p.prioritize("Alpha", "P4");
      }
      if (count(values, "P4") === 7)
        others ??= ["P2", "P3"].map((x) => count(values, x));
    });
    const r = p.plan();
    const got = await clientOf(s, values, cursors).pollOne(r.reads, r.urgent);
    expect(got.ok).toBe(true);
    expect(others as unknown as number[]).toEqual([0, 0]);
    // And the whole plan is in at the end.
    for (const x of ["P1", "P2", "P3", "P4"]) expect(count(values, x)).toBe(7);
  });

  test("a new build is due when the Planets are in, an opened one is whole, and the plan is in", async () => {
    const s = filled();
    const values = new LiveValues();
    const cursors = new Map();
    const p = pagesOn(values, cursors);
    const news: string[] = [];
    let last = p.planNews();
    let opened = false;
    values.onChange((bucket: string, key: string) => {
      if (p.planNews() !== last) {
        last = p.planNews();
        news.push(
          `${bucket} ${["P1", "P4"].map((x) => count(values, x)).join(",")}`,
        );
      }
      if (key.startsWith("mac.Alpha.P1.") && !opened) {
        opened = true;
        p.prioritize("Alpha", "P4");
      }
    });
    expect(p.planReading()).toBe(true);
    const r = p.plan();
    await clientOf(s, values, cursors).pollOne(r.reads, r.urgent);
    // Before the first Planet's tasks; with P4 whole and P1 not; and before what every page shares and the decisions.
    expect(news).toHaveLength(3);
    expect(news[0]).toBe("tasks 1,0");
    expect(news[1]).toMatch(/^tasks [1-6],7$/);
    expect(news[2]).toBe("fleet 7,7");
    expect(p.planReading()).toBe(false);
  });

  test("while the plan is read the projects are built at its news and seldom between, else at once", () => {
    const now = { t: 0, news: 0, reading: true };
    const due = holds.buildPace({
      reading: () => now.reading,
      news: () => now.news,
      now: () => now.t,
      every: 2500,
    });
    const at = (t: number) => {
      now.t = t;
      const is = due.due();
      if (is) due.built();
      return is;
    };
    expect(at(0)).toBe(true);
    expect(at(300)).toBe(false);
    now.news++;
    expect(at(400)).toBe(true);
    expect(at(500)).toBe(false);
    expect(at(2900)).toBe(true);
    now.reading = false;
    expect(at(2901)).toBe(true);
    expect(at(2902)).toBe(true);
  });

  test("the plan's items come in a few large pages, not one read per Planet", async () => {
    const s = filled();
    const values = new LiveValues();
    const cursors = new Map();
    const p = pagesOn(values, cursors);
    const r = p.plan();
    await clientOf(s, values, cursors).pollOne(r.reads, r.urgent);
    const filters = new Set(
      s.asked.filter((a) => a.stream === "KV_tasks").map((a) => a.filter),
    );
    expect([...filters]).toEqual([
      "$KV.tasks.mac.Alpha.*",
      "$KV.tasks.mac.Alpha.>",
    ]);
  });
});
