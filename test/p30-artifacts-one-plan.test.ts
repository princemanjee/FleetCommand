// Task P30.SS2.SH2.T9, the stopgap: Artifacts lays out the plan on screen only, draws a plan the window holds from its values
// and never from its file as well, and does not read a second large plan whole: that one opens a part at a time.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const art: Any = await import(mod("artifacts.js"));
const edit: Any = await import(mod("planedit.js"));

const A = () => (globalThis as Any).__fvArt;
const t: Any = new Proxy({}, { get: () => "#123456" });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ws: Any = {
  contentW: () => 1200,
  pageBand: () => ({ top: 0, bottom: 900 }),
  navMark: (el: Any) => el,
  navPush() {},
};
const cx: Any = {
  notify() {},
  timer: { after() {} },
  spawn: (f: Any) => void Promise.resolve(f(cx)).catch(() => {}),
};
const rows = (n: number, desc?: string) => [
  { id: "P1", level: "epic", parent: null, title: "Pier", desc },
  ...Array.from({ length: n }, (_, i) => ({
    ...{ id: `P1.T${i}`, level: "task", parent: "P1", title: `Lamp ${i}` },
    ...{ status: "todo", desc },
  })),
];
const project = (name: string, counts = {}) => ({
  ...{ slug: `local:${name}`, name, path: `/x/${name}`, fleet: "local" },
  counts,
});
const words = (el: Any): string => {
  const out: string[] = [];
  const walk = function walk(x: Any) {
    if (typeof x === "string") out.push(x);
    for (const [op, a] of x?.__ops ?? [])
      if (op === "child") walk(a[0]);
      else if (op === "children") for (const y of a[0]) walk(y);
  };
  walk(el);
  return out.join(" ");
};

let restore = () => {};
let asked: string[] = [];
beforeEach(() => {
  restore = mock.keepModState();
  asked = [];
  mock.setRecordElements(true);
  mock.setExecHandler(async (_c: string, args: string[]) => {
    asked.push((args ?? []).join(" "));
    const line = (args ?? []).join(" ");
    const out = line.includes("--parent P1")
      ? [{ id: "P1.F1", level: "feature", title: "Lamps", status: "todo" }]
      : [{ id: "P1", level: "epic", title: "Pier", status: "todo" }];
    return { code: 0, stdout: JSON.stringify(out), stderr: "" };
  });
  Object.assign(A(), { at: Date.now(), busy: 0, list: [], sel: null });
  Object.assign(A(), {
    tab: "tree",
    body: {},
    open: {},
    pick: {},
    demo: false,
  });
  Object.assign(A(), {
    shown: null,
    parts: null,
    others: null,
    fmpAt: Date.now(),
  });
  mock.sharedStore.set("mp.view", { kind: "artifacts" });
});
afterEach(async () => {
  await sleep(5);
  mock.setRecordElements(false);
  forgetLive(lib, mock.sharedStore);
  restore();
});
const planReads = () => asked.filter((x) => /plan (ls|list)/.test(x));

test("only the plan on screen is laid out, and it is let go when another is opened", () => {
  const list = ["Alpha", "Beta"].map((n) =>
    art.spacedockPlanEntry(project(n), rows(20, "words")),
  );
  Object.assign(A(), { list, sel: list[0].key });
  art.artifactsView(ws, t, cx);
  expect(list.map((x) => x.built)).toEqual([true, false]);
  A().sel = list[1].key;
  expect(words(art.artifactsView(ws, t, cx))).toContain("Lamp 3");
  expect(list.map((x) => x.built)).toEqual([false, true]);
});

test("a plan the window holds is not read from its file as well, also where rows have no details", async () => {
  const a = art.spacedockPlanEntry(project("Alpha"), rows(20));
  Object.assign(A(), { list: [a], sel: a.key });
  expect(words(art.artifactsView(ws, t, cx))).toContain("Lamp 3");
  await sleep(20);
  expect(edit.fullPlan(a.ctx.key)).toBeNull();
  expect(planReads()).toEqual([]);
});

test("a second large plan is a list that opens one part at a time, and is never read whole", async () => {
  const v = lib.liveValues();
  for (let i = 0; i <= art.BIG; i++)
    v.set("tasks", `pc.Alpha.P1.T${i}`, { id: `P1.T${i}` });
  const b = art.spacedockPlanEntry(
    project("Beta", { "task:done": 2000 }),
    rows(20),
    null,
    "open",
  );
  Object.assign(A(), { list: [b], sel: b.key });
  expect(art.secondBig(b)).toBe(true);
  expect(words(art.artifactsView(ws, t, cx))).toContain(
    "Open one part at a time",
  );
  await sleep(20);
  expect(words(art.artifactsView(ws, t, cx))).toContain("Pier");
  await art.openPart(b, "P1", [{ id: "P1", title: "Pier" }]);
  const drawn = words(art.artifactsView(ws, t, cx));
  expect(drawn).toContain("Lamps");
  expect(edit.fullPlan(b.ctx.key)).toBeNull();
  expect(planReads().length).toBe(2);
  expect(planReads().every((x) => /--level epic|--parent P1/.test(x))).toBe(
    true,
  );
});

test("the same plan is read whole, as before, when no other large one is held", async () => {
  const b = art.spacedockPlanEntry(
    project("Beta", { "task:done": 2000 }),
    rows(20),
    null,
    "open",
  );
  Object.assign(A(), { list: [b], sel: b.key });
  expect(art.secondBig(b)).toBe(false);
  art.artifactsView(ws, t, cx);
  expect(edit.fullPlan(b.ctx.key)).not.toBeNull();
});
