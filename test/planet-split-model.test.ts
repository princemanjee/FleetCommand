// Task P33.SS1.SH2.T6: the rules of the dialog that splits a Planet, a Space Station or a Ship, without a window. The file it
// makes is given to the real `plan regroup`, and what the dialog showed is held against the plan that comes out.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { siblingsOf } from "../src/plan-order.ts";
import { parseRegroup, regroup } from "../src/plan-regroup.ts";
import { type Plan, type PlanItem, spreadGo } from "../src/plan-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const m: Any = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "planetsplitmodel.js"),
  ).href
);
const planPage: Any = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "planmodel.js"),
  ).href
);

const LEVEL = ["epic", "feature", "sprint", "task", "item"];
const item = (id: string, title: string, more = {}): PlanItem =>
  ({
    id,
    level: LEVEL[id.split(".").length - 1],
    parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
    title,
    desc: "",
    status: "backlog",
    ...(id.split(".").length === 4 ? { after: [] } : {}),
    ...more,
  }) as PlanItem;
const A = "P1.SS1.SH1";
const B = "P1.SS1.SH2";
const T = (k: number, ship = A) => `${ship}.T${k}`;
/** P1 with two Space Stations, three Ships and seven tickets; P2 with one Ship; P3 closed, its new Tasks go to P2. */
const plan = (more: Record<string, object> = {}): PlanItem[] =>
  [
    item("P1", "Harbour"),
    item("P1.SS1", "Moorings"),
    item(A, "First pier"),
    item(T(1), "Draw"),
    item(T(2), "Paint"),
    item(T(3), "Sweep"),
    item(T(4), "Light", { status: "done" }),
    item(`${T(1)}.TG1`, "A rail"),
    item(B, "Second pier"),
    item(T(1, B), "Posts"),
    item(T(2, B), "Planks"),
    item("P1.SS2", "Offices"),
    item("P1.SS2.SH1", "Desk"),
    item("P1.SS2.SH1.T1", "Chair"),
    item("P2", "Boat house"),
    item("P2.SS1", "Slip"),
    item("P2.SS1.SH1", "Rails"),
    item("P2.SS1.SH1.T1", "Weld"),
    item("P3", "Tea room", { detail: { closed_next: "P2" } }),
    item("P3.SS1", "Kitchen"),
    item("P3.SS1.SH1", "Stove"),
    item("P3.SS1.SH1.T1", "Boil"),
  ].map((x) => ({ ...x, ...more[x.id] }) as PlanItem);

/** A dialog without its window. */
function dialog(items = plan(), id = "P1") {
  const d = m.newDraft(id);
  const p = {
    d,
    items,
    s: m.lay(items, d) as Any,
    again: () => {
      p.s = m.lay(p.items, d);
    },
    add(title: string): string {
      const key = m.addColumn(d, title);
      p.again();
      return key;
    },
    /** Why it may not land there; "" once it has. */
    drop(ids: string | string[], to: string, at = "in"): string {
      const why = m.refusal(p.s, [ids].flat(), to, at);
      if (why) return why;
      m.addMove(d, p.s, [ids].flat(), to, at);
      p.again();
      return "";
    },
    /** A column as text: a line for each row, two spaces a level. */
    tree: (col: string): string[] =>
      m
        .rowsOf(p.s, col, new Set())
        .map((r: Any) => `${"  ".repeat(r.depth)}${r.item.title}`),
    /** The plan after the real save. */
    saved() {
      const file = parseRegroup(JSON.stringify(m.fileOf(p.s)));
      return regroup(
        { project: "x", items: p.items } as unknown as Plan,
        file,
        "2026-12-31T12:00:00.000Z",
      );
    },
  };
  return p;
}
/** The same text of a saved plan. */
function treeOf(p: Plan, id: string, depth = 0): string[] {
  const first = p.items.find((x) => x.parent === id && x.level !== "item");
  if (!first) return [];
  return siblingsOf(p, first).flatMap((x) => [
    `${"  ".repeat(depth)}${x.title}`,
    ...treeOf(p, x.id, depth + 1),
  ]);
}

describe("where a thing lands", () => {
  test("a ticket on a new Planet: a Space Station and a Ship named as the ones it came from, made once", () => {
    const p = dialog();
    const n = p.add("New one");
    expect(p.tree(n)).toEqual([]);
    expect(p.drop(T(1), n)).toBe("");
    expect(p.tree(n)).toEqual(["Moorings", "  First pier", "    Draw"]);
    expect(p.drop([T(2), T(1, B)], n)).toBe("");
    expect(p.tree(n)).toEqual([
      "Moorings",
      "  First pier",
      "    Draw",
      "    Paint",
      "  Second pier",
      "    Posts",
    ]);
  });

  test("a ticket on a Ship, and on a Space Station: there a Ship says where it is from", () => {
    const p = dialog();
    p.drop(T(1), B);
    expect(p.s.byId.get(T(1)).parent).toBe(B);
    p.drop([T(2), T(3)], "P1.SS2");
    expect(p.tree("P1").slice(-6)).toEqual([
      "Offices",
      "  Desk",
      "    Chair",
      "  Moved from First pier",
      "    Paint",
      "    Sweep",
    ]);
    // From that Ship on: not "Moved from Moved from".
    p.drop(T(2), "P2.SS1");
    expect(p.tree("P2")).toContain("  Moved from First pier");
  });

  test("a Ship on a Planet and on a Space Station, a Space Station on a Planet: all in it goes along", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop(B, n);
    expect(p.tree(n)).toEqual([
      "Moorings",
      "  Second pier",
      "    Posts",
      "    Planks",
    ]);
    p.drop(A, "P1.SS2");
    expect(p.s.byId.get(A).parent).toBe("P1.SS2");
    p.drop("P1.SS2", n);
    expect(p.tree(n)).toHaveLength(12);
    // What the moves left empty stays.
    expect(p.tree("P1")).toEqual(["Moorings"]);
  });

  test("back on the Planet it came from, a ticket finds its own Ship; a Ship the dialog made goes when it is empty", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop(T(1), n);
    p.drop(T(1), "P1");
    expect(p.s.byId.get(T(1)).parent).toBe(A);
    expect(p.tree(n)).toEqual([]);
    expect(m.changesIn(p.s).moved).toEqual([]);
  });

  test("beside a row of the same level: before or after it, among its own", () => {
    const p = dialog();
    p.drop(T(1, B), T(2), "above");
    expect(p.tree("P1").slice(1, 6)).toEqual([
      "  First pier",
      "    Draw",
      "    Posts",
      "    Paint",
      "    Sweep",
    ]);
    p.drop([T(1), T(2)], T(3), "below");
    expect(p.tree("P1").slice(2, 6)).toEqual([
      "    Posts",
      "    Sweep",
      "    Draw",
      "    Paint",
    ]);
  });

  test("what may not be: a ticket in a ticket, a Ship in a Ship or a ticket, a thing where it is", () => {
    const p = dialog();
    expect(p.drop(T(1), T(2))).toBe("A ticket goes into a Ship");
    expect(p.drop(A, B)).toBe("A Ship goes into a Space Station");
    expect(p.drop(A, T(1, B))).toBe("A Ship goes into a Space Station");
    expect(p.drop("P1.SS1", A)).toBe("A Space Station goes into a Planet");
    expect(p.drop(T(1), A)).toBe("It is there already");
    expect(p.drop(T(1), "P1")).toBe("It is there already");
    expect(p.drop(T(1), T(2), "above")).toBe("It is there already");
    expect(p.drop(T(1), T(1))).not.toBe("");
    expect(p.d.steps).toEqual([]);
  });

  test("a chosen ticket inside a chosen Ship goes with it, once", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop([A, T(1)], n);
    expect(p.d.steps.at(-1).ids).toEqual([A]);
    expect(p.s.byId.get(T(1)).parent).toBe(A);
  });

  test("the question of a ticket goes with it, as the save does", () => {
    const D = `${T(1)}.D1`;
    const question = {
      ...item(T(9), "Which colour?"),
      id: D,
      hold: { origin: T(1), state: "open" },
    } as unknown as PlanItem;
    const p = dialog([...plan(), question]);
    p.drop(T(1), B);
    expect(p.s.byId.get(D).parent).toBe(B);
    expect(m.changesIn(p.s).moved.map((x: Any) => x.id)).toEqual([T(1)]);
    expect(p.saved().plan.items.find((x) => x.id === D)?.parent).toBe(B);
  });
});

describe("decisions", () => {
  const D1 = `${T(1)}.D1`;
  const D4 = `${T(4)}.D1`;
  const ask = (of: string, state: string) =>
    ({
      ...item(T(9), `Question on ${of}`),
      id: `${of}.D1`,
      status: state === "open" ? "blocked" : "done",
      hold: { origin: of, state },
    }) as unknown as PlanItem;
  const items = () => [...plan(), ask(T(1), "open"), ask(T(4), "answered")];
  const row = (p: Any, id: string) =>
    m.rowsOf(p.s, "P1", new Set()).find((r: Any) => r.item.id === id);

  test("none is a row, and none is counted: each count is the Plan page's", () => {
    const p = dialog(items());
    const ids = m.rowsOf(p.s, "P1", new Set()).map((r: Any) => r.item.id);
    expect(ids).toContain(T(1));
    expect(ids).not.toContain(D1);
    expect(ids).not.toContain(D4);
    const page = planPage.buildPlanModel(p.items);
    for (const id of ["P1", "P1.SS1", A, B]) {
      const { done, total } = planPage.countsOf(page, id);
      expect([id, m.doneOf(p.s, id)]).toEqual([id, { done, total }]);
    }
    expect(m.headWords(p.s, A)).toBe("4 tickets (1 done)");
    expect(row(p, A).n).toBe(4);
  });

  test("a moved ticket takes its decision along, still unseen", () => {
    const p = dialog(items());
    p.drop(T(1), B);
    expect(p.s.byId.get(D1).parent).toBe(B);
    expect(p.tree("P1").join()).not.toContain("Question");
    expect(m.doneOf(p.s, B)).toEqual({ done: 0, total: 3 });
    expect(m.changeWords(p.s)).toBe("1 change not saved: 1 ticket");
    expect(p.saved().plan.items.find((x) => x.id === D1)?.parent).toBe(B);
  });

  test("a Ship with only a decision left reads empty", () => {
    const ship = "P1.SS2.SH1";
    const p = dialog([
      ...plan().filter((x) => x.id !== `${ship}.T1`),
      { ...ask(`${ship}.T1`, "open"), parent: ship },
    ]);
    expect([row(p, ship).n, row(p, ship).open]).toEqual([0, false]);
    expect(m.doneOf(p.s, ship)).toEqual({ done: 0, total: 0 });
  });

  test("a ticket closed as a duplicate is a row but is not counted", () => {
    const words = "Closed as a word-for-word duplicate of T1";
    const p = dialog(plan({ [T(4)]: { accepted: { words } } }));
    expect(p.tree("P1")).toContain("    Light");
    expect(m.doneOf(p.s, A)).toEqual({ done: 0, total: 3 });
    expect(m.headWords(p.s, A)).toBe("3 tickets");
  });
});

describe("the place under the pointer", () => {
  const over = (p: Any, ids: string[], y: number) =>
    m.dropAt(p.s, ids, m.rowsOf(p.s, "P1", new Set()), "P1", y);
  test("a ticket over a ticket: its edges are before and after, its middle is no", () => {
    const p = dialog();
    // Rows: Moorings, First pier, Draw, Paint, Sweep, Light, Second pier, …
    expect(over(p, [T(1, B)], 3.1)).toMatchObject({
      to: T(2),
      at: "above",
      line: 3,
      why: "",
    });
    expect(over(p, [T(1, B)], 3.9)).toMatchObject({ at: "below", line: 4 });
    expect(over(p, [T(1, B)], 3.5)).toMatchObject({
      to: T(2),
      at: "in",
      why: "A ticket goes into a Ship",
    });
  });
  test("over a Ship it goes in; after an open Ship is after all that is in it; under the last row is the Planet", () => {
    const p = dialog();
    expect(over(p, [T(1, B)], 1.05)).toMatchObject({
      to: A,
      at: "in",
      why: "",
    });
    expect(over(p, ["P1.SS2.SH1"], 1.9)).toMatchObject({
      to: A,
      at: "below",
      line: 6,
    });
    expect(over(p, [T(1)], 40)).toMatchObject({ to: "P1", at: "in" });
  });
});

describe("a closed Planet", () => {
  const no = "P3 is closed for new Tasks: they go to P2";
  test("takes nothing, gives freely, and what came out of it may go back", () => {
    const p = dialog();
    expect(p.drop(T(1), "P3")).toBe(no);
    expect(p.drop(T(1), "P3.SS1.SH1")).toBe(no);
    expect(p.drop(T(1), "P3.SS1.SH1.T1", "below")).toBe(no);
    expect(p.drop(A, "P3.SS1")).toBe(no);
    const c = dialog(plan(), "P3");
    const n = c.add("New one");
    expect(c.drop("P3.SS1.SH1.T1", n)).toBe("");
    expect(c.drop("P3.SS1.SH1.T1", "P3.SS1.SH1")).toBe("");
    expect(m.changesIn(c.s).moved).toEqual([]);
  });
  test("a ticket from elsewhere does not come in inside a Ship of its own", () => {
    const p = dialog(plan(), "P3");
    const n = p.add("New one");
    p.drop("P3.SS1.SH1", n);
    p.drop(T(1), "P3.SS1.SH1");
    expect(p.drop("P3.SS1.SH1", "P3")).toBe(no);
  });
});

describe("the steps", () => {
  test("Undo and Redo go one step at a time, a new step ends Redo, Undo all clears the list", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop(T(1), n);
    p.drop([T(2), T(3)], n);
    p.drop(B, n);
    const full = p.tree(n);
    const go = (f: string) => {
      m[f](p.d);
      p.again();
    };
    go("undo");
    expect(p.tree(n)).toHaveLength(5);
    go("undo");
    go("undo");
    expect(p.tree(n)).toEqual([]);
    go("redo");
    expect(p.tree(n)).toEqual(["Moorings", "  First pier", "    Draw"]);
    go("redo");
    go("redo");
    expect(p.tree(n)).toEqual(full);
    go("undo");
    p.drop(T(1), B);
    expect(p.d.undone).toEqual([]);
    go("undoAll");
    expect(p.s.byId.has(n)).toBe(false);
    expect(m.fileOf(p.s)).toEqual({ new: [], moves: [] });
  });

  test("a new name for a new Planet is a step too", () => {
    const p = dialog();
    const n = p.add("New one");
    m.rename(p.d, n, "Better");
    p.again();
    expect(p.s.byId.get(n).title).toBe("Better");
    m.undo(p.d);
    p.again();
    expect(p.s.byId.get(n).title).toBe("New one");
  });

  test("the changes in words: what was moved is counted, new Planets are said beside it", () => {
    const p = dialog();
    const say = () => m.changeWords(p.s);
    expect(say()).toBe("");
    const n = p.add("New one");
    expect(say()).toBe("1 change not saved: 1 new Planet");
    p.drop(T(1), n);
    expect(say()).toBe("1 change not saved: 1 ticket, with 1 new Planet");
    p.drop([T(2), T(3)], n);
    p.drop(B, n);
    expect(say()).toBe(
      "4 changes not saved: 3 tickets and 1 Ship, with 1 new Planet",
    );
  });

  test("the draft comes back as it was; one that is no draft is none", () => {
    const p = dialog();
    p.drop(T(1), p.add("New one"));
    const back = m.unpack(m.pack(p.d));
    expect(m.fileOf(m.lay(p.items, back))).toEqual(m.fileOf(p.s));
    expect(m.unpack("")).toBeNull();
    expect(m.unpack("{}")).toBeNull();
    expect(m.isEmpty(m.newDraft("P1"))).toBe(true);
    expect(m.isEmpty(p.d)).toBe(false);
  });
});

describe("a plan that moved on", () => {
  test("names what changed among the things moved, and keeps the other changes", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop([T(1), T(2)], n);
    p.drop(T(3), B);
    const now = plan({
      [T(1)]: { status: "doing" },
      [T(1, B)]: { title: "x" },
    });
    expect([...m.stale(p.d, now)]).toEqual([
      [T(1), "it is In Progress now, and was Backlog"],
    ]);
    p.items = now;
    m.dropStale(p.d, now);
    p.again();
    expect(p.s.byId.get(T(1)).parent).toBe(A);
    expect(p.tree(n)).toEqual(["Moorings", "  First pier", "    Paint"]);
    expect(p.s.byId.get(T(3)).parent).toBe(B);
    expect(m.stale(p.d, now).size).toBe(0);
  });
  test("moved by somebody else, renamed, or gone; and a Ship it was to go into that is gone", () => {
    const p = dialog();
    p.drop(T(1), B);
    p.drop(T(2), "P1.SS2.SH1");
    p.drop(T(3), "P2");
    const now = plan({
      [T(2)]: { parent: "P2.SS1.SH1" },
      [T(3)]: { title: "Brush" },
    }).filter((x) => !x.id.startsWith(B));
    expect(Object.fromEntries(m.stale(p.d, now))).toEqual({
      [B]: "it is no longer in the plan",
      [T(2)]: `it was moved: it is in P2.SS1.SH1 now, and was in ${A}`,
      [T(3)]: "its title is another",
    });
    m.dropStale(p.d, now);
    expect(p.d.steps).toEqual([]);
  });
});

describe("what the dialog says before Save", () => {
  test("a head's counts", () => {
    const p = dialog();
    expect(m.headWords(p.s, "P1")).toBe(
      "2 Space Stations · 3 Ships · 7 tickets (1 done)",
    );
    const n = p.add("New one");
    expect(m.headWords(p.s, n)).toBe("empty");
  });
  test("finished tickets stand below the open ones", () => {
    const p = dialog(plan({ [T(1)]: { status: "done" } }));
    expect(p.tree("P1").slice(2, 6)).toEqual([
      "    Paint",
      "    Sweep",
      "    Draw",
      "    Light",
    ]);
  });
  test("a ticket that will start, as the save starts it; one whose word was taken back does not", () => {
    const go = { at: "2026-12-30T10:00:00.000Z" };
    const items = plan({
      "P2.SS1": { go },
      [T(2)]: { authorized: { at: go.at, off: true } },
    });
    const p = dialog(items);
    p.drop([T(1), T(2), T(4)], "P2.SS1.SH1");
    p.drop(B, "P2.SS1");
    const said = p.items.filter((x) => m.willStart(p.s, x.id)).map((x) => x.id);
    expect(said).toEqual([T(1), T(1, B), T(2, B)]);
    expect(m.willStart(p.s, T(1))).toBe("Will start: P2.SS1 is authorized");
    const after = spreadGo(undefined, p.saved().plan, go.at);
    const starts = after.items.filter(
      (x) =>
        x.id.startsWith("P1") &&
        x.authorized !== undefined &&
        x.authorized.off !== true,
    );
    expect(starts.map((x) => x.id)).toEqual(said);
  });
  test("whose agent answers to another Captain", () => {
    const p = dialog();
    p.drop(T(1), B);
    p.drop(T(2), "P2.SS1.SH1");
    const say = (captains: string[]) =>
      m.captainWords(p.s, new Set([T(1), T(2), T(3)]), new Set(captains));
    expect(say([])).toEqual([]);
    expect(say([B])).toEqual([
      `The agent of ${T(1)} answers to the Captain of ${B} from now on.`,
    ]);
    expect(say([A])).toEqual([
      `The agent of ${T(1)} no longer answers to the Captain of ${A}.`,
      `The agent of ${T(2)} no longer answers to the Captain of ${A}.`,
    ]);
  });
});

describe("a Space Station and a Ship as columns", () => {
  test("their columns are of the same parent, and so are the ones to bring in", () => {
    const st = dialog(plan(), "P1.SS1");
    expect(m.others(st.s, st.d).map((x: Any) => x.id)).toEqual(["P1.SS2"]);
    const n = st.add("Third");
    st.drop(T(1), n);
    expect(st.tree(n)).toEqual(["Moved from First pier", "  Draw"]);
    const third = st.saved().plan.items.find((x) => x.title === "Third");
    expect(third).toMatchObject({ id: "P1.SS3", parent: "P1" });
    const sh = dialog(plan(), A);
    const k = sh.add("Third pier");
    sh.drop(T(1), k);
    expect(sh.tree(k)).toEqual(["Draw"]);
    expect(m.changeWords(sh.s)).toBe(
      "1 change not saved: 1 ticket, with 1 new Ship",
    );
    const pl = dialog();
    expect(m.others(pl.s, pl.d).map((x: Any) => x.id)).toEqual(["P2", "P3"]);
  });
});

describe("the save", () => {
  test("keeps every id, and makes what is new", () => {
    const p = dialog();
    const n = p.add("New one");
    p.drop([T(1), T(2)], n);
    p.drop("P1.SS2.SH1", n);
    const r = p.saved();
    expect(r.made.map((x) => [x.id, x.title])).toEqual([
      ["P4", "New one"],
      ["P4.SS1", "Moorings"],
      ["P4.SS2", "Offices"],
      ["P4.SS1.SH1", "First pier"],
    ]);
    expect(r.moved.map((x) => x.id)).toEqual([T(1), T(2), "P1.SS2.SH1"]);
    expect(m.savedWords(p.s, r)).toBe(
      "2 tickets, 1 Ship and 1 new Planet (P4)",
    );
  });

  test("whatever was dragged, the plan saved is the one the dialog showed", () => {
    // A small generator with a seed, so a failure can be run again.
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    let landed = 0;
    for (let round = 0; round < 150; round++) {
      // The dialog has finished tickets last, whatever their place in the plan: here none is.
      const items = plan({
        [T(4)]: { status: "backlog" },
        ...(round % 3 ? {} : { [T(2)]: { order: 1000 }, [B]: { order: 500 } }),
      });
      const p = dialog(items);
      const made = p.add("New one");
      const cols = ["P1", "P2", made];
      for (let i = 0; i < 12; i++) {
        const rows = cols.flatMap((c) => m.rowsOf(p.s, c, new Set()));
        const pick = (): string => rows[rnd(rows.length)].item.id;
        const ids = rnd(3) ? [pick()] : [...new Set([pick(), pick()])];
        const to = rnd(4) ? pick() : (cols[rnd(3)] as string);
        const at = ["in", "above", "below"][rnd(3)];
        if (p.drop(ids, to, at) === "") landed++;
        if (!rnd(6) && p.d.steps.length > 1) {
          m.undo(p.d);
          p.again();
        }
      }
      const r = p.saved();
      const id = r.made.find((x) => x.key === made)?.id ?? "";
      for (const [col, is] of [
        ["P1", "P1"],
        ["P2", "P2"],
        [made, id],
      ] as [string, string][])
        expect([round, ...treeOf(r.plan, is)]).toEqual([round, ...p.tree(col)]);
    }
    expect(landed).toBeGreaterThan(300);
  });
});
