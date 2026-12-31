// Task P31.SS1.SH1.T37: FleetCommand's plan under Artifacts filled the window's script memory. The owner's design of 30 Dec
// 2026: the breakdown holds its top level, the children of the levels that are open and the details of the one item that is
// clicked; the counts of a closed level come from a summary. What is read, not only what is drawn.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeStore } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
await import("./herdr-mod-mock.ts");
const tree: Any = await import(mod("plantree.js"));
const model: Any = await import(mod("planmodel.js"));
const store: Any = await import(mod("livestore.js"));

const LONG = "what this one asks for, at length. ".repeat(60); // 2,100 characters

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
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
      answerMs: 1000,
      pollLimitMs: 5000,
    });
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
