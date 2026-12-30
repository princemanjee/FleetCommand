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

// A plan whose rows are all held, an item of it picked, and presses through what is drawn.
const opened = (tab: "tree" | "map", items: Any[], pick: string) => {
  const a = art.spacedockPlanEntry(project("Alpha"), items);
  Object.assign(A(), { list: [a], sel: a.key, tab, words: null });
  const ns = `${tab === "map" ? "m" : "a"}:${a.key}`;
  A().pick[ns] = pick;
  mock.sharedStore.set("mp.view", { kind: "artifacts", tab });
  const find = function find(x: Any, id: string): Any {
    const at = x?.__ops ?? [];
    if (at.some(([op, v]: Any) => op === "id" && v[0] === id)) return x;
    for (const [op, v] of at) {
      const kids = op === "child" ? [v[0]] : op === "children" ? v[0] : [];
      for (const y of kids) {
        const hit = y?.__ops ? find(y, id) : null;
        if (hit) return hit;
      }
    }
    return null;
  };
  const draw = () => art.artifactsView(ws, t, cx);
  return {
    a,
    draw,
    said: () => words(draw()),
    part: (id: string) => find(draw(), `mp-pe-${ns}-${id}`),
    async press(id: string) {
      const el = this.part(id);
      el.__ops.find(([op]: Any) => op === "on_click")[1][0](null, cx);
      await sleep(20);
    },
  };
};

for (const tab of ["tree", "map"] as const)
  test(`details that could not be read are said, with Try again (${tab})`, async () => {
    let ok = false;
    mock.setExecHandler(async (_c: string, args: string[]) => {
      asked.push((args ?? []).join(" "));
      return ok
        ? {
            code: 0,
            stdout: JSON.stringify([
              { id: "P1.T3", level: "task", title: "Lamp 3", desc: "Oil it" },
            ]),
            stderr: "",
          }
        : { code: 1, stdout: "", stderr: "the disk is away" };
    });
    const p = opened(tab, rows(20), "P1.T3");
    expect(p.said()).toContain("Reading the details…");
    await sleep(20);
    expect(p.said()).toContain("The details could not be read");
    // Drawn again and again it asks no more by itself.
    const n = planReads().length;
    p.draw();
    p.draw();
    await sleep(20);
    expect(planReads().length).toBe(n);
    ok = true;
    await p.press("reread");
    expect(p.said()).toContain("Oil it");
    expect(p.said()).not.toContain("could not be read");
    expect(planReads().every((x) => x.includes("--parent P1"))).toBe(true);
    expect(edit.fullPlan(p.a.ctx.key)).toBeNull();
  });

test("a part that could not be read is read anew on Try again, not given the kept failure", async () => {
  const b = art.spacedockPlanEntry(project("Beta"), rows(5), null, "open");
  let ok = false;
  mock.setExecHandler(async () =>
    ok
      ? {
          code: 0,
          stdout: JSON.stringify([{ id: "P1", level: "epic", title: "Pier" }]),
          stderr: "",
        }
      : { code: 1, stdout: "", stderr: "the disk is away" },
  );
  await art.openPart(b, null);
  expect(A().parts.err).toContain("the disk is away");
  ok = true;
  await art.openPart(b, null);
  expect(A().parts.items?.length).toBe(1);
});

test("an item the answer does not have is said too, not read for ever", async () => {
  const p = opened("tree", rows(20), "P1.T3"); // the stand-in answers with other items
  p.draw();
  await sleep(20);
  expect(p.said()).toContain("The details could not be read");
});

test("Start work and an edit show at once in a plan whose rows are all held, with no read of its file", async () => {
  let done = () => {};
  const held = new Promise<void>((r) => {
    done = r;
  });
  mock.setExecHandler(async (_c: string, args: string[]) => {
    asked.push((args ?? []).join(" "));
    await held; // the program has not answered yet
    return { code: 0, stdout: "", stderr: "" };
  });
  const p = opened("tree", rows(20, "words"), "P1.T3");
  expect(p.part("start")).not.toBeNull();
  await p.press("start");
  expect(asked.some((x) => x.includes("task authorize P1.T3"))).toBe(true);
  expect(p.part("start")).toBeNull();
  expect(words(p.part("auth"))).toContain("Starting");
  const item = { id: "P1.T3", title: "Lamp 3", desc: "words" };
  const saved = edit.saveFields(
    p.a.ctx,
    item,
    { title: "Lantern" },
    () => held,
  );
  expect(p.said()).toContain("Lantern");
  done();
  await saved.catch(() => {});
  await sleep(20);
  expect(words(p.part("auth"))).toContain("Starting");
  expect(edit.fullPlan(p.a.ctx.key)).toBeNull();
  // What the store sends next stands: the agent has it.
  const next = rows(20, "words").map((x) =>
    x.id === "P1.T3"
      ? { ...x, status: "doing", authorized: { at: new Date().toISOString() } }
      : x,
  );
  const b = art.spacedockPlanEntry(project("Alpha"), next);
  Object.assign(A(), { list: [b], sel: b.key });
  expect(words(p.part("auth"))).toContain("Working");
});

test("an authorized Task that waits is drawn again in time, so Starting does not stand for good", async () => {
  const at = new Date(Date.now() - 60_000).toISOString();
  const items = rows(20, "words").map((x) =>
    x.id === "P1.T3" ? { ...x, authorized: { at } } : x,
  );
  const p = opened("tree", items, "P1.T3");
  const after: number[] = [];
  const timed = { ...cx, timer: { after: (ms: number) => after.push(ms) } };
  art.artifactsView(ws, t, timed);
  await sleep(20);
  expect(after).toContain(10000);
  expect(planReads()).toEqual([]);
  expect(edit.fullPlan(p.a.ctx.key)).toBeNull();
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
