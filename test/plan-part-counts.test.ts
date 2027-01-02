// Task P30.SS1.SH1.T60: one guard (lib.js planHolds) for every screen that counts a plan, and what it says when the store
// loses a reply, drops the connection, is started again, deletes an item or holds an empty plan.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { clientOf, FakeStore } from "./fake-live-store.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const { LiveValues }: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const { Workspace }: Any = await import(mod("workspace.js"));
const { projectSummary }: Any = await import(mod("projectsmodel.js"));
const { livePage }: Any = await import(mod("tasksmodel.js"));
const art: Any = await import(mod("artifacts.js"));
const dash: Any = await import(mod("dashboard.js"));
const LIVE = (globalThis as Any).__fvLive;
// What these tests leave in the mod (the side list's projects, the values) is put back at the end: every file of one
// process shares it, and the next one's first window would list this file's projects as read.
const restore = mock.keepModState();

const SLUG = "mac:Alpha";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const item = (id: string, level: string, status = "todo") => ({
  id,
  level,
  status,
  title: id,
  parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
});

/** A store that stops answering, or hangs up, after `after` more pages. */
class Flaky extends FakeStore {
  fault: { how: "silent" | "closed"; after: number } | null = null;
  override connect() {
    const c = super.connect();
    return {
      ...c,
      write: async (text: string) => {
        if (this.fault && text.includes("DIRECT.GET.KV_tasks")) {
          if (this.fault.after-- <= 0) {
            if (this.fault.how === "closed") c.close();
            return;
          }
        }
        return c.write(text);
      },
    };
  }
}

const TASKS = 7;
const fill = (s: FakeStore, epics = ["P1", "P2"]) => {
  s.put("fleet", "mac._.machine", { version: "1", reachable: true });
  s.put("spacedocks", "mac.Alpha.listing", {
    name: "Alpha",
    path: "/repo/Alpha",
    planAt: "2026-12-25T10:00:00Z",
  });
  for (const p of epics) {
    s.put("tasks", `mac.Alpha.${p}`, item(p, "epic"));
    for (let i = 1; i <= TASKS; i++)
      s.put(
        "tasks",
        `mac.Alpha.${p}.T${i}`,
        item(`${p}.T${i}`, "task", i === 1 ? "done" : "todo"),
      );
  }
};

let values: Any;
let cursors: Map<string, unknown>;
let pages: Any;
let now = 0;
const newest = () => LIVE.proj?.list.find((x: Any) => x.slug === SLUG);
const build = async () => {
  lib.liveProjectsNow();
  await lib.runProjectsBuild(async () => {});
  return newest();
};
const poll = async (s: FakeStore, c = clientOf(s, values, cursors)) => {
  const r = pages.plan();
  const got = await c.pollOne(r.reads, r.urgent);
  if (got.ok) await r.done?.();
  lib.setLiveState(c.state());
  return got;
};

// Every text the drawn elements hold.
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
/** The Overview's number under `label`. */
const tile = (p: Any, label: string) => {
  mock.setRecordElements(true);
  try {
    const all = texts(new Workspace().kpis(t, p));
    return all[all.indexOf(label) + 1];
  } finally {
    mock.setRecordElements(false);
  }
};

/** The Overview's "Today" card, as text. */
const today = (p: Any) => {
  mock.setRecordElements(true);
  try {
    const w = new Workspace();
    w.events = [];
    return texts(w.todayCard(t, p)).join(" ");
  } finally {
    mock.setRecordElements(false);
  }
};

beforeEach(() => {
  mock.setExecHandler(async () => new Promise(() => {}));
  // A page that reads a whole project: the Plan page reads its Planets and Stations alone (task P39.SS2.SH2.T1).
  mock.sharedStore.set("mp.view", { ...WHOLE_PAGE, slug: SLUG });
  mock.sharedStore.set("mp.project", SLUG);
  now = 1000;
  values = new LiveValues();
  cursors = new Map();
  pages = cache.createPages({
    values,
    cursors,
    view: () => ({ ...WHOLE_PAGE }),
    project: () => ({ name: "Alpha", machine: "mac" }),
    meta: () => ({ here: "pc", home: "mac" }),
    readFile: async () => null,
    writeFile: async () => {},
    commit: async () => {},
    sleep,
    now: () => now,
  });
  Object.assign(LIVE, {
    values,
    held: true,
    proj: undefined,
    dirty: undefined,
    pages,
  });
  lib.setLiveStepper({ sleep });
  lib.setLiveWho({ here: "pc", home: "mac" });
  lib.setLiveState({ phase: "live" });
});

afterAll(async () => {
  await sleep(30); // a list still being read ends first
  Object.assign(LIVE, {
    values: new LiveValues(),
    held: false,
    here: undefined,
    pages: undefined,
    proj: undefined,
    dirty: undefined,
  });
  lib.setLiveStepper(null);
  lib.setLiveState({ phase: null });
  mock.resetSharedStore();
  restore();
});

describe("before anything of a plan is in", () => {
  test("no 0 is shown as a total: not on the Overview, over the projects, or on Artifacts", async () => {
    // Only what every page shares is here: the project's listing, which says when its plan file was written.
    values.set("fleet", "mac._.machine", { version: "1", reachable: true }, 1);
    values.set(
      "spacedocks",
      "mac.Alpha.listing",
      { name: "Alpha", planAt: 5 },
      1,
    );
    const p = await build();
    expect(p.planItems ?? []).toHaveLength(0);
    expect(lib.planHolds(p)).toBeNull();
    expect(tile(p, "Open tasks")).toBe("…");
    expect(tile(p, "Completed")).toBe("…");
    expect(lib.plansPart([p])).toBe(true);
    const e = art.spacedockPlanEntry(p, [], null, lib.planHolds(p));
    expect(e.body.text).toContain("Reading the whole plan…");
    expect(e.body.text).not.toContain("No items yet");
    expect(today(p)).toContain("Reading the plan…");
    expect(today(p)).not.toContain("Nothing yet today.");
  });

  test("the Dashboard counts nothing from a list read before the projects were in", async () => {
    values.set("fleet", "mac._.machine", { version: "1", reachable: true }, 1);
    await build();
    expect(dash.dashUnread([])).toBe(false); // the store has no project: 0 is right
    values.set(
      "spacedocks",
      "mac.Alpha.listing",
      { name: "Alpha", planAt: 5 },
      1,
    );
    const p = await build();
    expect(dash.dashUnread([])).toBe(true);
    expect(dash.dashUnread([p])).toBe(false);
    expect(dash.dashUnread([p], 0)).toBe(true); // the charts of the empty list
    expect(dash.dashUnread([p], 1)).toBe(false);
  });

  test("a listing that names no plan file is a project with no plan: 0, never reading", async () => {
    values.set("fleet", "mac._.machine", { version: "1", reachable: true }, 1);
    values.set("spacedocks", "mac.Alpha.listing", { name: "Alpha" }, 1);
    const p = await build();
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("0");
    expect(today(p)).toContain("Nothing yet today.");
  });
});

describe("the store fails while a plan is read", () => {
  for (const how of ["silent", "closed"] as const)
    test(`${how === "silent" ? "a reply is lost" : "the connection drops"}: no total, the reason in words, and the whole plan at the next read`, async () => {
      const s = new Flaky();
      fill(s);
      s.fault = { how, after: 3 };
      const client = clientOf(s, values, cursors); // the window's one: it counts the polls it missed
      expect((await poll(s, client)).ok).toBe(false);
      let p = await build();
      expect(p.planItems.length).toBeGreaterThan(0);
      expect(p.planItems.length).toBeLessThan(2 * TASKS + 2);
      expect(lib.planHolds(p)).toBeNull();
      expect(tile(p, "Open tasks")).toBe("…");
      expect(tile(p, "Completed")).toBe("…");
      // One missed poll is tried again at once: it is still being read.
      expect(lib.planPartText(p.planItems.length)).toBe(
        `Reading the plan: ${p.planItems.length} so far`,
      );
      // Down after three in a row: it is not being read now, so the page does not say so for ever.
      for (let i = 0; i < 2; i++) {
        s.fault = { how: "closed", after: 0 };
        await poll(s, client);
      }
      p = await build();
      expect(lib.planPartText(p.planItems.length)).toBe(
        `The live store stopped answering: ${p.planItems.length} items of the plan came in`,
      );
      s.fault = null;
      expect((await poll(s)).ok).toBe(true);
      p = await build();
      expect(lib.planHolds(p)).toBe("all");
      expect(tile(p, "Open tasks")).toBe("12");
      expect(tile(p, "Completed")).toBe("2");
    });

  test("this machine's own records gave the plan whole: it is drawn while the store is away", async () => {
    const s = new Flaky();
    fill(s);
    s.fault = { how: "closed", after: 3 };
    await poll(s);
    expect(pages.planRead()).toBe(false);
    pages.ownRead("Alpha", "mac");
    expect(pages.planRead()).toBe(false); // they had no plan of it
    pages.ownRead("Alpha", "mac", true);
    const p = await build();
    expect(lib.planHolds(p)).toBe("all");
    expect(lib.liveReadingPlans(p.planItems)).toBe(false);
    // The store is back and those records' rows go: a part again until its next whole read.
    pages.planDropped("mac.Alpha");
    expect(lib.planHolds(p)).toBeNull();
  });
});

describe("a store that was started again", () => {
  /** A store read whole, then a new one with only `epics` in it yet. */
  const restarted = async (epics: string[]) => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    expect(lib.planHolds(await build())).toBe("all");
    expect(lib.planOld(newest())).toBe("");
    const again = new Flaky();
    fill(again, epics);
    for (const b of ["tasks", "spacedocks"])
      again.stream(b).created = "2026-12-25T00:00:00Z";
    return again;
  };
  const summary = (s: FakeStore, todo: number, done: number) =>
    s.put("spacedocks", "mac.Alpha.summary", {
      counts: { "epic:todo": 1, "task:todo": todo, "task:done": done },
      tasks: [],
      agents: {},
      open: [],
      recent: [],
    });

  test("the last whole plan stays on show, with its age, until every item is back", async () => {
    const again = await restarted(["P1"]);
    now = Date.now() + 1000;
    const during: number[] = [];
    values.onChange((b: string) => {
      if (b === "tasks")
        during.push([...values.entries("tasks")].filter(([, v]) => v).length);
    });
    await poll(again);
    expect(during.filter((n) => n < 2 * TASKS + 2)).toEqual([]); // no row went away
    let p = await build();
    expect(p.planItems).toHaveLength(2 * TASKS + 2);
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("12");
    expect(lib.planOld(p)).toStartWith("as of ");

    fill(again);
    await poll(again);
    p = await build();
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("12");
    expect(values.refill.has("tasks|mac.Alpha.>")).toBe(false);
  });

  test("time is no proof: half a plan never becomes the total, however long nothing comes", async () => {
    const again = await restarted(["P1"]);
    await poll(again);
    for (let i = 0; i < 3; i++) {
      now += 3_600_000;
      await poll(again);
      const p = await build();
      expect(p.planItems).toHaveLength(2 * TASKS + 2);
      expect(tile(p, "Open tasks")).toBe("12");
      expect(lib.planOld(p)).toStartWith("as of ");
    }
  });

  test("a project whose watcher has no plan gets no summary: what the new store lacks is gone at once", async () => {
    const s = new Flaky();
    fill(s);
    s.put("spacedocks", "mac.Alpha.listing", { name: "Alpha", path: "/a" });
    await poll(s);
    const again = new Flaky();
    fill(again, ["P1"]);
    again.put("spacedocks", "mac.Alpha.listing", { name: "Alpha", path: "/a" });
    for (const b of ["tasks", "spacedocks"])
      again.stream(b).created = "2026-12-25T00:00:00Z";
    await poll(again);
    expect(values.keys("tasks").some((k: string) => k.includes(".P2"))).toBe(
      false,
    );
    expect(values.refill.has("tasks|*.Alpha.>")).toBe(false);
  });

  test("a plan that is smaller now is whole when its new summary counts what is here, not before", async () => {
    const again = await restarted(["P1"]);
    summary(again, 9, 1); // the watcher's plan has more than the store has yet
    await poll(again);
    expect((await build()).planItems).toHaveLength(2 * TASKS + 2);
    summary(again, TASKS - 1, 1);
    await poll(again);
    const p = await build();
    expect(p.planItems).toHaveLength(TASKS + 1);
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("6");
    expect(lib.planOld(p)).toBe("");
  });

  test("the page's copy is not saved while it holds rows the new store lacks", async () => {
    const again = await restarted(["P1"]);
    const before = pages.saves?.();
    await poll(again);
    await poll(again);
    if (before !== undefined) expect(pages.saves()).toBe(before);
    expect(values.refill.get("tasks|mac.Alpha.>").kept.size).toBe(TASKS + 1);
  });

  test("a reading that breaks off leaves what was whole before it", async () => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    const again = new Flaky();
    fill(again);
    again.stream("tasks").created = "2026-12-25T00:00:00Z";
    again.fault = { how: "closed", after: 3 };
    expect((await poll(again)).ok).toBe(false);
    const p = await build();
    expect(p.planItems).toHaveLength(2 * TASKS + 2);
    expect(lib.planHolds(p)).toBe("all");
  });
});

describe("a plan that changes or is empty", () => {
  test("a deleted item leaves the count, and the plan stays whole", async () => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    s.del("tasks", "mac.Alpha.P2.T7");
    await poll(s);
    const p = await build();
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("11");
  });

  test("an empty plan is whole: 0, never reading", async () => {
    const s = new Flaky();
    fill(s, []);
    expect((await poll(s)).ok).toBe(true);
    const p = await build();
    expect(p.planItems ?? []).toHaveLength(0);
    expect(lib.planHolds(p)).toBe("all");
    expect(lib.liveReadingPlans(p.planItems)).toBe(false);
    expect(tile(p, "Open tasks")).toBe("0");
  });
});

describe("the other screens", () => {
  const part = async () => {
    const s = new Flaky();
    fill(s);
    s.fault = { how: "closed", after: 3 };
    await poll(s);
    return build();
  };

  test("the side list and the Dashboard, Map and Tasks counts say it is a part", async () => {
    const p = await part();
    expect(lib.planNumber(p, 5)).toBe("…");
    expect(lib.plansPart([p])).toBe(true);
    const page = livePage([p], { inView: "Alpha", holds: lib.planHolds });
    expect(page.repos[0].holds).toBeNull();
  });

  // Each screen drawn by its own code: what is taken out there fails here.
  const drawnText = (draw: () => Any) => {
    mock.setRecordElements(true);
    try {
      return texts(draw()).join(" | ");
    } finally {
      mock.setRecordElements(false);
    }
  };
  // Runs what a page spawns, and its short waits; nothing it asks a program for is there.
  const cx: Any = {
    notify() {},
    sleep,
    timer: {
      after(ms: number, f: Any) {
        if (ms <= 100) setTimeout(() => f(cx), ms);
      },
      every: () => ({ cancel() {} }),
    },
    spawn: (f: Any) =>
      Promise.resolve()
        .then(() => f(cx))
        .catch(() => {}),
  };
  /** A page may draw before its first poll has ended: what every page shares is here, the plan is a part. */
  const partOnScreen = async () => {
    mock.setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
    const p = await part();
    lib.setLiveState({ phase: "live" });
    LIVE.pages = {
      ...pages,
      baseReady: () => true,
    };
    return p;
  };

  test("rows built before the plan's read ended are a part, though the read has ended", async () => {
    const s = new Flaky();
    fill(s);
    s.fault = { how: "closed", after: 3 };
    await poll(s);
    const early = await build();
    s.fault = null;
    await poll(s);
    expect(pages.planAt("mac.Alpha")).not.toBeNull();
    expect(lib.planHolds(early)).toBeNull();
    expect(lib.planHolds(await build())).toBe("all");
  });

  test("the side list's Tasks and Epics rows are not counted from a part", async () => {
    const p = await partOnScreen();
    const { Sidebar } = await import(mod("sidebar.js"));
    const sb = new Sidebar();
    sb.expanded = new Set([p.slug]);
    sb.reload(cx);
    for (let i = 0; i < 100 && !sb.detail?.[p.slug]; i++) await sleep(20);
    expect(sb.detail[p.slug]).toEqual({ tasks: "…", epics: "…" });
  });

  test("a Projects card of a part counts neither its Tasks nor its Ship", async () => {
    await part();
    const pv = await import(mod("projectsview.js"));
    const P = pv.projectsPage();
    void pv.loadProjectsPage(() => {}).catch(() => {});
    const row = () => P.rows?.find((r: Any) => r.name === "Alpha");
    for (let i = 0; i < 100 && !row()?.part; i++) await sleep(20);
    expect(row()).toMatchObject({ part: true });
    P.rows = [
      { ...row(), pending: false, ship: { title: "Ship", done: 1, total: 3 } },
    ];
    P.at = Date.now();
    P.liveRev = lib.liveRevNow();
    const words = drawnText(() => pv.projectsView({}, t, cx));
    expect(words).toContain("counting…");
    expect(words).not.toMatch(/\d+ of \d+/);
    P.rows = [{ ...P.rows[0], part: false }];
    expect(drawnText(() => pv.projectsView({}, t, cx))).toContain("1 of 3");
  });

  // The pictures of 25 Dec: "2 idle" and "No Ship with Tasks left" 0.2 s before "1 waiting on you (7 items)".
  test("a project whose plan is not read, or only a part of it, is not said to be idle or without a Ship", async () => {
    await part();
    const pv = await import(mod("projectsview.js"));
    const model = await import(mod("projectsmodel.js"));
    const P = pv.projectsPage();
    const draw = (rows: Any[]) => {
      P.rows = rows;
      P.counts = model.pageCounts(rows);
      P.at = Date.now();
      P.liveRev = lib.liveRevNow();
      return drawnText(() => pv.projectsView({}, t, cx));
    };
    const whole = model.projectSummary({
      name: "Beta",
      plan: [item("P1.T1", "task", "done")],
    });
    for (const how of [{ pending: true }, { part: true }]) {
      const row = model.projectSummary({ name: "Alpha", plan: [], ...how });
      const words = draw([row]);
      expect(words).toContain("Reading…");
      expect(words).not.toMatch(/Idle|No Ship|changed never|Nothing ready/);
      expect(P.counts).toMatchObject({ idle: 0, total: 1, unread: 1 });
      expect(pv.projectsHeader()).toBe("1 project: 1 still being read");
      expect(draw([row, whole])).toContain("1+"); // what is read already is "at least"
      expect(draw([whole])).not.toContain("1+");
    }
  });

  // Task P30.SS2.SH3.T1: a Commander listed before any copy was read was forgotten, and Projects said 1 works where 2 did.
  test("a change of who works, seen before any copy is read, still works the cards out later", async () => {
    await partOnScreen();
    const pv = await import(mod("projectsview.js"));
    const P = pv.projectsPage();
    for (const m of Object.values(P.data)) if (m instanceof Map) m.clear();
    Object.assign(P, {
      rows: [],
      counts: {},
      crew: "before",
      at: Date.now(),
      liveRev: lib.liveRevNow(),
    });
    drawnText(() => pv.projectsView({}, t, cx));
    expect(P.crew).toBe("before"); // nothing to work out from yet: not forgotten
    P.data.fulls.set("x", { full: null, have: false });
    const was = P.computes;
    drawnText(() => pv.projectsView({}, t, cx));
    for (let i = 0; i < 100 && P.computes === was; i++) await sleep(10);
    expect(P.computes).toBeGreaterThan(was);
  });

  // The pictures of 25 Dec: "610 of 649 done" of a project drawn from its summary, 0.2 s before "1413 of 1452".
  test("a Projects card drawn from the summary is never counted from the summary's few rows, not even at first", async () => {
    mock.setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
    mock.sharedStore.set("mp.view", { kind: "projects-page" });
    values.set("fleet", "mac._.machine", { version: "1", reachable: true }, 1);
    values.set("spacedocks", "mac.Alpha.listing", { name: "Alpha", planAt: 5 });
    values.set("spacedocks", "mac.Alpha.summary", {
      counts: { "task:todo": 1, "task:done": 40 },
      tasks: [item("P1.T9", "task"), item("P1.T1", "task", "done")],
      agents: {},
      open: [],
      recent: [],
    });
    await build();
    const pv = await import(mod("projectsview.js"));
    const P = pv.projectsPage();
    for (const m of Object.values(P.data)) if (m instanceof Map) m.clear();
    Object.assign(P, { rows: null, busy: 0, slowBusy: 0, at: 0 });
    const seen = new Set<string>();
    const look = () => {
      const r = P.rows?.find((x: Any) => x.name === "Alpha");
      if (r && !r.pending && !r.part)
        seen.add(`${r.progress.done}/${r.progress.total}`);
    };
    void pv.loadProjectsPage(look).catch(() => {});
    for (let i = 0; i < 50; i++) {
      await sleep(10);
      look();
    }
    expect([...seen]).toEqual(["40/41"]);
  });

  test("the side list says it is reading, not 0, while its list is older than the store's projects", async () => {
    await partOnScreen();
    const { Sidebar } = await import(mod("sidebar.js"));
    const sb = new Sidebar();
    sb.projects = [];
    expect(sb.listLate("projects")).toBe(true);
    sb.projects = [newest()];
    expect(sb.listLate("projects")).toBe(false);
    LIVE.values = new LiveValues();
    LIVE.values.set("fleet", "mac._.machine", { reachable: true }, 1);
    LIVE.proj = undefined;
    await build();
    sb.projects = [];
    expect(sb.listLate("projects")).toBe(false); // the store has no project
    // Its names are in and the projects are not built from them yet: "SPACEDOCKS 0" in the pictures.
    LIVE.values.set("spacedocks", "mac.Beta.listing", { name: "Beta" }, 1);
    LIVE.proj = { ...LIVE.proj, list: [] };
    expect(sb.listLate("projects")).toBe(true);
    expect(dash.dashUnread([])).toBe(true);
  });

  test("the Dashboard's tiles of a part are 'at least'", async () => {
    await partOnScreen();
    const ws = { contentW: () => 1400 };
    let words = "";
    for (let i = 0; i < 100 && !words.includes("Open tasks"); i++) {
      words = drawnText(() => dash.dashboardView(ws, t, cx));
      await sleep(20);
    }
    expect(words).toMatch(/Open tasks \| \d+\+/);
    expect(words).toContain("not every plan is read");
  });

  test("the Map's blocked count of a part is 'at least'", async () => {
    values.set("tasks", "mac.Alpha.P1.T9", item("P1.T9", "task", "blocked"), 1);
    const p = await part();
    const map = await import(mod("mapview.js"));
    const M = (globalThis as Any).__fvMap;
    Object.assign(M, { projects: [p], taskProjects: null, at: Date.now() });
    drawnText(() => map.mapView({ contentW: () => 1400 }, t, cx));
    await sleep(20);
    expect(String(mock.sharedStore.get("mp.mapSub"))).toMatch(
      /\d+\+ Tasks? blocked/,
    );
  });

  test("the Tasks page never says 'No open tasks' of a part", async () => {
    const p = await part();
    const tv = await import(mod("tasksview.js"));
    const S = tv.tasksPage();
    const page = (holds: unknown) => {
      Object.assign(S, {
        repos: [
          {
            name: "Alpha",
            slug: p.slug,
            path: p.path,
            tasks: [],
            holds,
          },
        ],
        tasks: [
          {
            key: "a",
            id: "P1.T1",
            title: "T",
            state: "done",
            repo: "Alpha",
          },
        ],
        agents: [],
        at: Date.now(),
        liveRev: lib.liveRevNow(),
      });
      return drawnText(() => tv.tasksView({}, t, cx));
    };
    expect(page(null)).toMatch(/Reading the plan: \d+ so far/);
    expect(page(null)).not.toMatch(/no open task/i);
    expect(page("open")).toMatch(/no open task/i);
  });

  test("a project's Tasks and Epics tabs wait for the whole plan", async () => {
    const p = await part();
    const w = new Workspace();
    w.project = p;
    for (const tab of ["tasks", "epics"]) {
      const words = drawnText(() =>
        w.projectView(t, { kind: "project", slug: p.slug, tab }, cx),
      );
      expect(words).toMatch(/Reading the plan: \d+ so far/);
      expect(words).not.toMatch(/P1\.T1/);
    }
  });

  // A window without the keyboard reads its project again every 30 s only: the page stood grey for that long with the whole
  // plan in memory.
  test("a page opened before the projects were built draws its project as soon as they are", async () => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    const p = await build();
    const w = new Workspace();
    w.project = null;
    const page = async (slug: string, tab: string) => {
      const draw = () =>
        drawnText(() => w.projectView(t, { kind: "project", slug, tab }, cx));
      draw(); // the plan's model is built after the first draw
      await sleep(20);
      return draw();
    };
    for (const tab of ["plan", "epics"]) {
      expect(await page(p.slug, tab)).toMatch(/2 Planets/);
      // Another project's page is not drawn from this one, and what the page holds of its own is not touched.
      expect(await page("local:Other", tab)).not.toMatch(/Planet/);
    }
    expect(w.project).toBeNull();
  });

  test("a Projects card of a part is not counted and not called a project without a plan", () => {
    const r = projectSummary({ name: "Alpha", plan: [], part: true });
    expect(r).toMatchObject({ part: true, noPlan: false });
  });

  test("the Artifacts entry and its tree give no count of a part", async () => {
    const p = await part();
    const e = art.spacedockPlanEntry(p, p.planItems, null, lib.planHolds(p));
    expect(e.body.text).toContain("Reading the whole plan…");
    expect(e.body.text).not.toMatch(/\d+ of \d+ Tasks done|\d+ Tasks?\b/);
    expect(
      e.whole([item("P1", "epic"), item("P1.T1", "task", "done")])({
        task: "Task",
      }),
    ).toMatch(/1 of 1 Tasks done/);
    mock.setRecordElements(true);
    try {
      const drawn = (words: string | null) =>
        texts(
          art.planTree(t, p.planItems, `t60-${words}`, null, { part: words }),
        ).join("\n");
      expect(drawn(null)).toMatch(/\d+ of \d+ tasks done/);
      expect(drawn("Reading")).not.toMatch(/\d+ of \d+|\d+\/\d+/);
    } finally {
      mock.setRecordElements(false);
    }
  });

  test("a project drawn from its summary: the open ones are right, the finished are its own number", async () => {
    mock.sharedStore.set("mp.view", { kind: "dashboard" });
    mock.sharedStore.delete("mp.project");
    values.set("fleet", "mac._.machine", { version: "1", reachable: true }, 1);
    values.set("spacedocks", "mac.Alpha.listing", { name: "Alpha" }, 1);
    values.set(
      "spacedocks",
      "mac.Alpha.summary",
      {
        counts: { "task:todo": 1, "task:done": 40 },
        tasks: [item("P1.T9", "task"), item("P1.T1", "task", "done")],
        agents: {},
        open: [],
        recent: [],
      },
      1,
    );
    const p = await build();
    expect(lib.planHolds(p)).toBe("open");
    expect(tile(p, "Open tasks")).toBe("1");
    expect(tile(p, "Completed")).toBe("40");
    expect(lib.plansPart([p])).toBe(false);
  });
});
