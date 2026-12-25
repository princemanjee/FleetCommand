// Task P10.SS1.SH1.T230: a Plan page whose project is still being read from the live store says "Reading the plan" and
// draws no count; once the page's reads have ended it shows the whole plan. A part of the plan is never a whole plan.
import { afterAll, describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const plan: Any = await import(mod("planview.js"));
const { LiveValues }: Any = await import(mod("livestore.js"));
const pagereads: Any = await import(mod("pagereads.js"));
const pagereadsPlan = pagereads.planReadsOf as (c: Any, v: Any) => Any[];
// biome-ignore lint/suspicious/noExplicitAny: shared live state of the mod
const LIVE = (globalThis as any).__fvLive;

const AT = Date.parse("2026-12-25T07:00:00Z");
const MACHINE = "macstudio";

// Two epics, a feature, a sprint and a task of one spacedock, as the store holds them.
const rows = [
  { id: "P1", level: "epic", title: "Planet" },
  { id: "P1.SS1", level: "feature", parent: "P1", title: "Station" },
  { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1", title: "Ship" },
  {
    id: "P1.SS1.SH1.T1",
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Task 1",
    status: "done",
  },
];

// The store holds the first `count` rows of the plan so far.
function storeWith(count: number) {
  const v = new LiveValues();
  for (const x of rows.slice(0, count))
    v.set("tasks", `${MACHINE}.DeskCam.${x.id}`, x, AT);
  return v;
}

// The window's page state: the Plan page is ready once its reads have ended.
let planReadNow = false;
function joined(v: Any) {
  LIVE.values = v;
  LIVE.held = true;
  LIVE.pages = { planRead: () => planReadNow };
  lib.setLiveWho({ here: "prince-desktop", home: null });
  lib.setLiveState({ phase: "live" });
}

const cx: Any = {
  notify() {},
  timer: { after() {} },
  spawn: (f: Any) => f(cx),
};
const t = new Proxy({}, { get: () => "#000000" });

describe("a Plan page while its project is still being read", () => {
  test("draws the Planets read so far, asks no program, and counts no total", async () => {
    const calls: string[][] = [];
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      calls.push([...args]);
      return new Promise(() => {}); // no program ever answers
    });
    planReadNow = false;
    joined(storeWith(2)); // two of the four rows read so far
    const host: Any = {};
    const p = {
      slug: `${MACHINE}:DeskCam`,
      name: "DeskCam",
      planItems: rows.slice(0, 2),
    };
    plan.planTab(host, t, p, cx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(lib.liveReadingPlans()).toBe(true);
    // The two rows read so far are the model (the Planets read so far); the header says "reading", never a total.
    expect(host.planStates[p.slug].model.levelCount.epic).toBe(1);
    expect(lib.liveReadingCount(p)).toEqual({ read: 2, of: 2 });
    expect(calls).toEqual([]);
  });

  test("the whole plan shows once the page's reads have ended", async () => {
    mock.setExecHandler(async () => new Promise(() => {}));
    planReadNow = true;
    joined(storeWith(rows.length));
    const host: Any = {};
    const p = { slug: `${MACHINE}:DeskCam`, name: "DeskCam", planItems: rows };
    plan.planTab(host, t, p, cx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(lib.liveReadingPlans()).toBe(false);
    expect(host.planStates[p.slug].model.levelCount.task).toBe(1);
  });

  test("a part of the plan says how far it has come, never as a total", () => {
    planReadNow = false;
    joined(storeWith(2)); // two rows in the page, the store reports 40 more to come
    const v = LIVE.values;
    v.progress = new Map([
      [
        "tasks|macstudio.DeskCam.>",
        {
          plan: "DeskCam",
          machine: MACHINE,
          bucket: "tasks",
          filter: "macstudio.DeskCam.>",
          left: 40,
          done: false,
        },
      ],
    ]);
    const p = {
      slug: `${MACHINE}:DeskCam`,
      name: "DeskCam",
      planItems: rows.slice(0, 2),
    };
    expect(lib.liveReadingCount(p)).toEqual({ read: 2, of: 42 });
    // The machine's summary counts the whole plan: "about" is that total, not what the reads have left to come.
    expect(
      lib.liveReadingCount({
        ...p,
        counts: { "epic:done": 1, "task:todo": 6 },
      }),
    ).toEqual({ read: 2, of: 7 });
    // Nothing read yet: no count at all, the page says only "Reading the plan".
    expect(lib.liveReadingCount({ ...p, planItems: [] })).toBeNull();
  });

  test("the plan's Planets are read first, then their items side by side", () => {
    const v = storeWith(1); // the Planet P1 is in the store
    const reads = pagereadsPlan({ project: "DeskCam", machine: MACHINE }, v);
    expect(reads[0]).toMatchObject({ bucket: "tasks", plan: "DeskCam" });
    expect(reads[0].filter).toBe("macstudio.DeskCam.*");
    expect(typeof reads[1]).toBe("function");
    const items = reads[1]();
    expect(items).toHaveLength(1);
    expect(items[0].filter).toContain(".P1.>");
  });

  test("a plan-select command selects its task once, as a click on its row does", async () => {
    mock.setExecHandler(async () => new Promise(() => {}));
    planReadNow = true;
    joined(storeWith(rows.length));
    const host: Any = {};
    const p = { slug: `${MACHINE}:DeskCam`, name: "DeskCam", planItems: rows };
    mock.sharedStore.set("mp.planCmd", { id: "P1.SS1.SH1.T1", at: Date.now() });
    plan.planTab(host, t, p, cx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    plan.planTab(host, t, p, cx); // the next draw, once the model is built
    expect(host.planStates[p.slug].sel).toBe("P1.SS1.SH1.T1");
    expect(host.planStates[p.slug].tab).toBe("detail");
    expect(mock.sharedStore.get("mp.planCmd")).toBeNull();
  });

  test("a plan-select command left over for more than 15 s is not run", async () => {
    mock.setExecHandler(async () => new Promise(() => {}));
    planReadNow = true;
    joined(storeWith(rows.length));
    const host: Any = {};
    const p = { slug: `${MACHINE}:DeskCam`, name: "DeskCam", planItems: rows };
    mock.sharedStore.set("mp.planCmd", {
      id: "P1.SS1.SH1.T1",
      at: Date.now() - 60_000,
    });
    plan.planTab(host, t, p, cx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(host.planStates[p.slug].sel ?? null).toBeNull();
  });

  test("a page drawn from its cache is ready at once, so its plan shows without a read", () => {
    planReadNow = true;
    joined(storeWith(rows.length));
    expect(lib.liveReadingPlans()).toBe(false);
  });
});

afterAll(() => {
  LIVE.values = new LiveValues();
  LIVE.held = false;
  LIVE.here = undefined;
  LIVE.pages = undefined;
  lib.setLiveState({ phase: null });
});
