// Task P30.SS1.SH1.T60: one guard (lib.js planHolds) for every screen that counts a plan, and what it says when the store
// loses a reply, drops the connection, is started again, deletes an item or holds an empty plan.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { clientOf, FakeStore } from "./fake-live-store.ts";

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
const poll = async (s: FakeStore) => {
  const r = pages.plan();
  const c = clientOf(s, values, cursors);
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
  mock.sharedStore.set("mp.view", { kind: "project", slug: SLUG, tab: "plan" });
  mock.sharedStore.set("mp.project", SLUG);
  now = 1000;
  values = new LiveValues();
  cursors = new Map();
  pages = cache.createPages({
    values,
    cursors,
    view: () => ({ kind: "project", tab: "plan" }),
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

afterAll(() => {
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
      expect((await poll(s)).ok).toBe(false);
      let p = await build();
      expect(p.planItems.length).toBeGreaterThan(0);
      expect(p.planItems.length).toBeLessThan(2 * TASKS + 2);
      expect(lib.planHolds(p)).toBeNull();
      expect(tile(p, "Open tasks")).toBe("…");
      expect(tile(p, "Completed")).toBe("…");
      // It is not being read now, so the page does not say so for ever.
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
  test("its plan is a part while it is read, and while the machines write it once more", async () => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    expect(lib.planHolds(await build())).toBe("all");

    const again = new Flaky();
    fill(again, ["P1"]);
    again.stream("tasks").created = "2026-12-25T00:00:00Z";
    const during: boolean[] = [];
    values.onChange((b: string) => {
      if (b === "tasks") during.push(pages.planRead());
    });
    await poll(again);
    expect(during.length).toBeGreaterThan(0);
    expect(during).not.toContain(true);
    // Read to its end, and only half of the plan is back.
    let p = await build();
    expect(p.planItems).toHaveLength(TASKS + 1);
    expect(lib.planHolds(p)).toBeNull();
    expect(tile(p, "Open tasks")).toBe("…");

    fill(again);
    await poll(again);
    lib.planHolds(newest());
    p = await build();
    expect(lib.planHolds(p)).toBe("all");
    expect(tile(p, "Open tasks")).toBe("12");
  });

  test("a plan that is smaller now is whole once nothing more came for a while", async () => {
    const s = new Flaky();
    fill(s);
    await poll(s);
    const again = new Flaky();
    fill(again, ["P1"]);
    again.stream("tasks").created = "2026-12-25T00:00:00Z";
    await poll(again);
    expect(lib.planHolds(await build())).toBeNull();
    now += cache.REFILL_QUIET_MS - 1;
    values.set("tasks", "mac.Beta.T1", item("T1", "task"), 1); // another project's change does not count
    expect(lib.planHolds(await build())).toBeNull();
    now += 2;
    expect(lib.planHolds(await build())).toBe("all");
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
      e.whole([item("P1", "epic"), item("P1.T1", "task", "done")]),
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
