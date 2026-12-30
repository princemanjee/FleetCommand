// Task P30.SS2.SH2.T9: the plan page holds one copy of a project, the newest. Its rows and cards are drawn in views of their own, a
// view whose words did not change is not drawn again, and the app frees none that has drawn: the handlers of each held the whole
// project as it was at that drawing, 10 to 50 MiB more with every visit of a large plan.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { keepModState, setRecordElements } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const planview: Any = await import(mod("planview.js"));
const drawpace: Any = await import(mod("drawpace.js"));
const GPUI: string = "gpui-kit"; // a name only the app and the stand-in have, not the type check
const { div }: Any = await import(GPUI);
const t: Any = new Proxy({}, { get: () => "#123456" });

let restore = () => {};
beforeEach(() => {
  restore = keepModState();
  setRecordElements(true);
});
afterEach(() => {
  setRecordElements(false);
  restore();
});

/** The app: it holds every view made and the last thing each drew, for good. */
function app() {
  const views: { view: Any; drew: Any }[] = [];
  const timers: ((cx: Any) => void)[] = [];
  const cx: Any = {
    notify(entity?: Any) {
      const v = views.find((x) => x.view === entity?.view);
      if (v) v.drew = v.view.render(cx);
    },
    spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
    sleep: async () => {},
    timer: { after: (_ms: number, f: (cx: Any) => void) => timers.push(f) },
    new(View: Any, props: Any) {
      const view = new View();
      view.init(props);
      const entry = { view, drew: null as Any };
      views.push(entry);
      timers.push(() => {
        entry.drew = view.render(cx);
      });
      return { view };
    },
  };
  const settle = () => {
    for (let i = 0; i < 400 && timers.length; i++)
      for (const f of timers.splice(0)) f(cx);
  };
  return { cx, views, settle, timers };
}
const project = (changed: string) => ({
  ...{ slug: "local:Alpha", name: "Alpha", path: "/x/Alpha", fleet: "local" },
  ...{ agents: [], tasks: [] },
  planItems: [
    { id: "P1", level: "epic", parent: null, title: "Pier", status: "todo" },
    { id: "P1.SS1", level: "feature", parent: "P1", title: "Dock" },
    { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1", title: "Ship" },
    ...Array.from({ length: 30 }, (_, i) => ({
      ...{ id: `P1.SS1.SH1.T${i}`, level: "task", parent: "P1.SS1.SH1" },
      ...{ title: i === 29 ? changed : `Lamp ${i}`, status: "todo" },
    })),
  ],
});
const page = () => {
  const host: Any = {
    ...{ bandFollowed: true, reload() {}, contentW: () => 1200 },
    pageBand: () => ({ top: 0, bottom: 4000 }),
    navMark: (el: Any) => el,
    navShow: (el: Any) => el,
    navPush() {},
    navSelKey: () => null,
  };
  return host;
};
const find = (x: Any, id: string): Any => {
  const ops: [string, Any[]][] = x?.__ops ?? [];
  if (ops.some(([op, v]) => op === "id" && v[0] === id)) return x;
  for (const [op, v] of ops)
    for (const y of op === "child" ? [v[0]] : op === "children" ? v[0] : []) {
      const hit = y?.__ops ? find(y, id) : null;
      if (hit) return hit;
    }
  return null;
};

async function visited() {
  const { cx, views, settle, timers } = app();
  const host = page();
  const st: Any = {};
  host.planStates = st;
  const draw = async (p: Any) => {
    planview.planTab(host, t, p, cx);
    const s = st["local:Alpha"];
    Object.assign(s, await planview.loadPlan(p, { labels: [] }));
    for (const x of p.planItems) s.open.add(x.id);
    for (let i = 0; i < 4; i++) {
      planview.planTab(host, t, p, cx);
      settle();
    }
  };
  const drawn = (id: string) =>
    views.map((v) => find(v.drew, id)).find(Boolean);
  const first = await (async () => {
    const p = project("Lantern");
    await draw(p);
    return new WeakRef(p);
  })();
  const kept = drawn("mp-plan-P1.SS1.SH1.T0");
  const second = project("Beacon");
  await draw(second);
  timers.length = 0; // a refresh's time limit: in the app it comes, and is gone
  return { cx, views, host, drawn, first, kept, second, s: st["local:Alpha"] };
}

test("the project as it was before is let go, though views that drew it are still held", async () => {
  const v = await visited();
  // The first rows did not change, so their view kept what it drew of the project before.
  expect(v.kept).toBeTruthy();
  expect(v.drawn("mp-plan-P1.SS1.SH1.T0")).toBe(v.kept);
  expect(v.drawn("mp-plan-card-P1.SS1.SH1.T0")).toBeTruthy();
  for (let i = 0; i < 6; i++) {
    await Bun.sleep(5);
    Bun.gc(true);
  }
  expect(v.first.deref()).toBeUndefined();
  expect(v.views.length).toBeGreaterThan(3); // read last: the views are held until here
});

test("a plan that was left is in nothing the page's rows and cards work on", async () => {
  const v = await visited();
  expect(v.s.o.view.items.length).toBe(33);
  planview.letPlansGo();
  expect(v.s.o).toEqual({});
  expect(v.s.model).toBeNull();
  // Opened again it is drawn whole, by the views that are left or by new ones.
  Object.assign(v.s, await planview.loadPlan(v.second, { labels: [] }));
  planview.planTab(v.host, t, v.second, v.cx);
  expect(v.s.o.view.items.length).toBe(33);
});

test("once a plan was let go every panel is drawn again, both its copies, and then stands still", () => {
  const { cx, views, settle } = app();
  const host = drawpace.newParts("one-copy");
  let now = "with the plan";
  let draws = 0;
  // What a panel drew holds the project in its handlers; here the text it was made with stands for that.
  const look = (sig: string) =>
    drawpace.partsLook(host, cx, () => {
      const held = now;
      drawpace.partIs(host, "tile", sig, () => {
        draws++;
        return div().id(held);
      });
    });
  const copies = () =>
    views
      .map((v) => v.drew)
      .filter((el) => find(el, "with the plan") || find(el, "without it"));
  for (const sig of ["1 task", "2 tasks"]) {
    look(sig);
    settle();
  }
  now = "without it";
  look("2 tasks");
  settle();
  expect(copies().some((el) => find(el, "with the plan"))).toBe(true); // its words did not change
  drawpace.drawAnew();
  look("2 tasks");
  settle();
  expect(copies().length).toBeGreaterThan(1);
  expect(copies().filter((el) => find(el, "with the plan"))).toEqual([]);
  const before = draws;
  look("2 tasks");
  settle();
  expect(draws).toBe(before);
});

test("a press on a row drawn before works on the plan as it is now", async () => {
  const v = await visited();
  const click = v.kept.__ops.find(([op]: [string]) => op === "on_click")[1][0];
  click({}, { ...v.cx, stop_propagation() {} });
  expect(v.s.sel).toBe("P1.SS1.SH1.T0");
  expect(v.s.model.byId.get("P1.SS1.SH1.T29").title).toBe("Beacon");
});
