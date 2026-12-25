// Task P30.SS1.SH1.T62: the plan's pages as they are used: the keys, a drag, the form and what it keeps, the sort, the
// panel beside the page, the priority chips. The clicks and keys go through the drawn elements, as the window's do.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pickOrder } from "../src/plan-order.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
let pe: Any;
let art: Any;
let drafts: Any;
let model: Any;
let lib: Any;
let Workspace: Any;

// Text boxes that hold their words, as the app's do.
class Box {
  text: string;
  focused = false;
  on_: Record<string, ((e: Any, cx: Any) => void)[]> = {};
  constructor(o: { value?: string }) {
    this.text = o.value ?? "";
  }
  value() {
    return this.text;
  }
  set_value(v: string) {
    this.text = v;
  }
  on(e: string, f: Any) {
    this.on_[e] = [...(this.on_[e] ?? []), f];
  }
  focus() {
    this.focused = true;
  }
  blur() {
    this.focused = false;
  }
  type(v: string) {
    this.text = v;
    for (const f of this.on_.change ?? []) f(null, cx);
  }
}
const boxes: Box[] = [];
const made = (o: Any) => {
  const b = new Box(o);
  boxes.push(b);
  return b;
};
let olds: Any[] = [];
const GPUI: string = "gpui-base"; // a name only the app and the stand-in have, not the type check

const cx: Any = {
  notify() {},
  stop_propagation() {},
  spawn: (f: Any) => f(cx),
  timer: { after: (_ms: number, f: Any) => f(cx) },
};
const calls: string[][] = [];
let answer = async () => ({ code: 0, stdout: "", stderr: "" });
let file: string | null = null;

beforeAll(async () => {
  const base = (await import(GPUI)) as Any;
  olds = [base.InputState.new, base.TextareaState.new];
  base.InputState.new = made;
  base.TextareaState.new = made;
  pe = await load("planedit.js");
  art = await load("artifacts.js");
  drafts = await load("drafts.js");
  model = await load("planmodel.js");
  lib = await load("lib.js");
  Workspace = (await load("workspace.js")).Workspace;
  setExecHandler(async (_c, args = []) => {
    const i = args.indexOf("plan");
    if (i >= 0 && ["set", "move"].includes(args[i + 1] ?? "")) {
      calls.push(args.slice(i));
      return answer();
    }
    if (i >= 0 && file !== null) return { code: 0, stdout: file, stderr: "" };
    return { code: 1, stdout: "", stderr: "none" };
  });
  setRecordElements(true);
});
afterAll(async () => {
  setRecordElements(false);
  const base = (await import(GPUI)) as Any;
  [base.InputState.new, base.TextareaState.new] = olds;
});

const store = () => {
  let text: string | null = null;
  const io = {
    file: "drafts",
    read: async () => text,
    write: async (_f: string, t: string, expected: string | null) => {
      if (expected !== text) throw new Error("changed meanwhile");
      text = t;
    },
    after: () => true,
  };
  return { io, now: () => JSON.parse(text ?? "{}") };
};
beforeEach(() => {
  pe.resetEditsForTest();
  calls.length = 0;
  boxes.length = 0;
  file = null;
  answer = async () => ({ code: 0, stdout: "", stderr: "" });
  sharedStore.delete("mp.planSort");
  sharedStore.set("mp.view", { kind: "artifacts" }); // the dashboard has keys of its own
  drafts.setDraftsForTest(drafts.makeDrafts(store().io));
  const u = (globalThis as Any).__fvPlanEditUi;
  u.forms.clear();
  u.dropped.clear();
  u.menu = null;
  u.drag = null;
  u.dragged = 0;
});

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const arg = (e: unknown, name: string) =>
  ops(e).find(([n]) => n === name)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
const byId = (e: unknown, id: string): unknown =>
  arg(e, "id") === id
    ? e
    : children(e)
        .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
        .find(Boolean);
const texts = (e: unknown): string[] =>
  children(e).flatMap((c) => (typeof c === "string" ? [c] : c ? texts(c) : []));
const click = (e: unknown) => (arg(e, "on_click") as Any)(null, cx);
const key = (e: unknown, k: string, modifiers = {}) =>
  (arg(e, "on_key_down") as Any)({ key: k, modifiers }, cx);
const t = new Proxy({}, { get: () => "#000000" });
// Until nothing is being saved: a busy computer takes longer than any fixed wait.
const settle = async () => {
  await Bun.sleep(30);
  const forms = (globalThis as Any).__fvPlanEditUi.forms;
  for (let i = 0; i < 400; i++) {
    if (![...forms.values()].some((f: Any) => f.saving)) break;
    await Bun.sleep(10);
  }
  await Bun.sleep(10);
};

const CTX = { key: "local|c:/x", name: "x", fleet: "local", root: "C:/x" };
const epic = (id: string, more = {}) => ({
  id,
  level: "epic",
  parent: null,
  title: `Epic ${id}`,
  desc: "words",
  ...more,
});
const ITEMS = [
  epic("P1"),
  epic("P2"),
  epic("P3"),
  {
    id: "P1.SS1",
    level: "feature",
    parent: "P1",
    title: "Dock",
    desc: "",
  },
];
let n = 0;
// A page in a real Workspace: its rows are marked for the keyboard and its keys come in through onKey.
function page(items: Any[] = ITEMS) {
  const ns = `s${n++}`;
  const ws = new Workspace();
  ws.reload = () => {};
  ws.width = 1600;
  const o: Any = {
    ns,
    ws,
    tree: null,
    draw() {
      ws.navView = "t";

      ws.side = null;
      ws.sideW = 0;
      ws.navClear({ is_focused: () => true, focus() {} });
      o.tree = art.planTree(t, items, ns, null, {
        host: ws,
        ctx: CTX,
        refresh() {},
        cx,
      });
      return o;
    },
    row: (id: string) => byId(o.draw().tree, `mp-pt-${ns}-${id}`),
    press(k: string, modifiers = {}) {
      o.draw();
      ws.onKey({ key: k, modifiers }, cx);
      return o.draw();
    },
    select(id: string) {
      (
        ops(o.row(id))
          .filter(([x]) => x === "on_mouse_down")
          .at(-1) as Any
      )[1][1]({}, cx);
      return o;
    },
    panel: () => {
      o.draw();
      return ws.side;
    },
    part: (id: string) => {
      o.draw();
      return byId(ws.side, `mp-pe-${ns}-${id}`) ?? byId(o.tree, id);
    },
    ids: () =>
      (byId(o.draw().tree, `mp-pe-${ns}-rows`)
        ? children(byId(o.tree, `mp-pe-${ns}-rows`))
        : []
      )
        .map((e) => String(arg(e, "id") ?? ""))
        .filter((x) => x.startsWith(`mp-pt-${ns}-`))
        .map((x) => x.slice(`mp-pt-${ns}-`.length)),
  };
  return o;
}

describe("the keys on a row", () => {
  test("Shift with Up, Down and Home moves the selected item", async () => {
    const p = page();
    p.select("P2").press("up", { shift: true });
    await settle();
    expect(calls.at(-1)).toEqual([
      "plan",
      "move",
      "P2",
      "--above",
      "P1",
      "--root",
      "C:/x",
    ]);
    expect(p.ids().filter((x: string) => !x.includes("."))).toEqual([
      "P2",
      "P1",
      "P3",
    ]);
    p.press("down", { shift: true });
    await settle();
    expect(calls.at(-1)?.slice(1, 5)).toEqual(["move", "P2", "--below", "P1"]);
    p.select("P3").press("home", { shift: true });
    await settle();
    expect(calls.at(-1)?.slice(1, 4)).toEqual(["move", "P3", "--top"]);
  });

  test("E opens the form, Esc cancels it and offers the words back, Esc again closes the item", () => {
    const p = page();
    p.select("P1").press("e");
    const form = p.part("form");
    expect(form).toBeDefined();
    boxes[0]?.type("Half a title");
    key(form, "escape");
    expect(p.part("form")).toBeUndefined();
    click(p.part("undrop"));
    expect(p.part("form")).toBeDefined();
    expect(boxes.at(-2)?.value()).toBe("Half a title");
    p.press("escape");
    expect(p.ws.side).toBeNull();
    expect(texts(p.row("P1"))).toContain("Unsaved edit");
  });

  test("P opens the priorities, a number picks one, Esc closes the list", async () => {
    const p = page();
    p.select("P2").press("p").press("1");
    await settle();
    expect(calls).toEqual([
      ["plan", "set", "P2", "--priority", "urgent", "--root", "C:/x"],
    ]);
    expect(texts(p.row("P2"))).toContain("Urgent");
    expect(texts(p.row("P2"))).toContain("Saved");
    p.press("p");
    expect((globalThis as Any).__fvPlanEditUi.menu).toContain("P2");
    p.press("escape");
    expect((globalThis as Any).__fvPlanEditUi.menu).toBeNull();
  });

  test("a list opened by a click takes a number too, on a row and in the panel", async () => {
    const p = page();
    click(p.row("P2"));
    click(byId(p.draw().tree, `mp-pe-${p.ns}-row-prio-P3`));
    p.press("1");
    click(p.part("panel-prio-P2"));
    p.press("4");
    await settle();
    expect(calls.map((c) => c.slice(2, 5))).toEqual([
      ["P3", "--priority", "urgent"],
      ["P2", "--priority", "low"],
    ]);
    expect((globalThis as Any).__fvPlanEditUi.menu).toBeNull();
  });

  test("Ctrl and a number picks the priority while editing", async () => {
    const p = page();
    p.select("P1").press("e");
    key(p.part("form"), "2", { control: true });
    click(p.part("save"));
    await settle();
    expect(calls.at(-1)?.slice(1, 5)).toEqual([
      "set",
      "P1",
      "--priority",
      "high",
    ]);
  });
});

describe("a row dragged", () => {
  const drag = (p: Any, id: string, y: number) => {
    (
      ops(p.row(id))
        .filter(([x]) => x === "on_mouse_down")
        .at(-1) as Any
    )[1][1]({ position: { y: 100 } }, cx);
    const rows = byId(p.draw().tree, `mp-pe-${p.ns}-rows`);
    (arg(rows, "on_window_mouse_move") as Any)(
      {
        pressed_button: "left",
        position: { y: 160 },
        bounds: { height: 100 },
        local_position: { y },
      },
      cx,
    );
    return byId(p.draw().tree, `mp-pe-${p.ns}-rows`);
  };
  test("shows the line where it would land, and lands there", async () => {
    const p = page(ITEMS.slice(0, 3));
    const rows = drag(p, "P3", 1);
    const line = children(rows).find((c) => arg(c, "h") === 2);
    expect(arg(line, "top")).toBe(0);
    (ops(rows).find(([x]) => x === "on_window_mouse_up") as Any)[1][1](
      null,
      cx,
    );
    await settle();
    expect(calls.at(-1)?.slice(1, 5)).toEqual(["move", "P3", "--above", "P1"]);
    expect(p.ids()).toEqual(["P3", "P1", "P2"]);
    expect(texts(p.row("P3"))).toContain("Saved");
  });
  test("a second line down stands at that row, on both pages", () => {
    const p = page(ITEMS.slice(0, 3));
    const line = children(drag(p, "P1", 99)).find((c) => arg(c, "h") === 2);
    expect(arg(line, "top") as number).toBeGreaterThan(50);
    const src = require("node:fs").readFileSync(
      join(import.meta.dir, "..", "mods", "fleet-view", "planview.js"),
      "utf8",
    );
    expect(src).toContain("}), T.h.rowTall);"); // the Plan tab's rows give their height too
  });
});

describe("the form", () => {
  const open = (p: Any, id = "P1") => {
    p.select(id).press("e");
    return { title: boxes.at(-2) as Box, desc: boxes.at(-1) as Box };
  };
  test("what is typed is kept, and comes back in another window", async () => {
    const s = store();
    drafts.setDraftsForTest(drafts.makeDrafts(s.io));
    open(page()).desc.type("half an ed");
    await drafts.draftsStore().flush();
    expect(Object.values(s.now()).join()).toContain("half an ed");
    // A new window on the same files.
    (globalThis as Any).__fvPlanEditUi.forms.clear();
    drafts.setDraftsForTest(drafts.makeDrafts(s.io));
    await drafts.draftsStore().load();
    const p = page();
    expect(texts(p.row("P1"))).toContain("Unsaved edit");
    click(p.row("P1"));
    expect(boxes.at(-1)?.value()).toBe("half an ed");
  });

  test("a save that fails keeps the words and says why without a code", async () => {
    const p = page();
    const f = open(p);
    f.title.type("New name");
    answer = async () => ({
      code: 1,
      stdout: "",
      stderr: "EISDIR: illegal operation on a directory, read",
    });
    click(p.part("save"));
    await settle();
    const words = texts(p.part("form")).join(" ");
    expect(words).toContain("cannot be read or written now");
    expect(words).not.toContain("EISDIR");
    expect(f.title.value()).toBe("New name");
    expect(texts(p.row("P1"))).toContain("Epic P1");
    answer = async () => ({ code: 0, stdout: "", stderr: "" });
    click(p.part("save"));
    await settle();
    expect(p.part("form")).toBeUndefined();
    expect(texts(p.row("P1"))).toContain("New name");
  });

  test("a field changed elsewhere meanwhile is shown before it is written over", async () => {
    const items = ITEMS.map((x) => ({ ...x }));
    const p = page(items);
    const f = open(p);
    f.title.type("Mine");
    const [first] = items;
    if (first) first.title = "Theirs";
    pe.resetEditsForTest();
    click(p.part("save"));
    await settle();
    expect(calls).toEqual([]);
    expect(texts(p.part("form-clash"))).toContain("Theirs");
    click(p.part("save"));
    await settle();
    expect(calls.at(-1)?.slice(1, 5)).toEqual(["set", "P1", "--title", "Mine"]);
  });

  test("the other's words can be taken instead", async () => {
    const items = ITEMS.map((x) => ({ ...x }));
    const p = page(items);
    const f = open(p);
    f.title.type("Mine");
    const [first] = items;
    if (first) first.title = "Theirs";
    pe.resetEditsForTest();
    click(p.part("save"));
    await settle();
    click(p.part("form-take-title"));
    expect(f.title.value()).toBe("Theirs");
    click(p.part("save"));
    await settle();
    expect(calls).toEqual([]);
  });
});

describe("two windows typing for the same item", () => {
  const K = "plan-edit|local|c:/x|P1";
  test("keep both drafts, and saving one leaves the other's", async () => {
    const s = store();
    const a = drafts.makeDrafts(s.io);
    const b = drafts.makeDrafts(s.io);
    await a.load();
    await b.load();
    a.set("chat:team", "to the team");
    a.set(K, "first window");
    await a.flush();
    b.set(K, "second window");
    await b.flush();
    expect(Object.values(s.now()).sort()).toEqual([
      "first window",
      "second window",
      "to the team",
    ]);
    b.set(K, "");
    await b.flush();
    expect(Object.values(s.now()).sort()).toEqual([
      "first window",
      "to the team",
    ]);
    // The first goes on typing: its own older words are not another window's.
    a.set(K, "first window, more");
    await a.flush();
    expect(s.now()).toEqual({
      "chat:team": "to the team",
      [K]: "first window, more",
    });
  });

  test("the form says so and shows the other words on a click, neither is lost", () => {
    const p = page();
    p.select("P1").press("e");
    boxes.at(-1)?.type("mine");
    const base = { title: "Epic P1", desc: "words", priority: "" };
    drafts
      .draftsStore()
      .set(
        K + drafts.OTHER_WINDOW,
        pe.packDraft({ title: "Epic P1", desc: "theirs", priority: "", base }),
      );
    click(p.part("form-swap"));
    expect(boxes.at(-1)?.value()).toBe("theirs");
    click(p.part("form-swap"));
    expect(boxes.at(-1)?.value()).toBe("mine");
  });
});

describe("the sort", () => {
  test("Priority puts the most urgent first and stops moves; My order puts the rows back", async () => {
    const p = page(
      ITEMS.map((x) => (x.id === "P3" ? { ...x, priority: "urgent" } : x)),
    );
    const top = () => p.ids().filter((x: string) => !x.includes("."));
    click(byId(p.draw().tree, `mp-pe-${p.ns}-sort-priority`));
    expect(top()).toEqual(["P3", "P1", "P2"]);
    p.select("P2").press("up", { shift: true });
    await settle();
    expect(calls).toEqual([]);
    click(byId(p.draw().tree, `mp-pe-${p.ns}-sort-mine`));
    expect(top()).toEqual(["P1", "P2", "P3"]);
  });

  test("the board's columns stand in the order fleetctl picks work", () => {
    const items: Any[] = [
      epic("P1"),
      epic("P2", { priority: "high" }),
      epic("P3", { order: 5 }),
    ];
    let ref = 1;
    for (const e of ["P1", "P2", "P3"])
      for (const k of [1, 2, 3])
        items.push({
          id: `${e}.T${k}`,
          level: "task",
          parent: e,
          title: `${e} ${k}`,
          status: "todo",
          ref: ref++,
          ...(k === 3 ? { order: 1 } : {}),
          ...(e === "P1" && k === 2 ? { priority: "urgent" } : {}),
        });
    items.reverse();
    const want = items
      .filter((x) => x.level === "task")
      .sort(pickOrder({ items } as unknown as Plan) as Any)
      .map((x: PlanItem) => x.id);
    const got = model
      .boardColumns(model.buildPlanModel(items, null))
      .flatMap((c: Any) => c.tasks.map((x: Any) => x.id));
    expect(got).toEqual(want);
    const edited = pe.withEdits(
      model.buildPlanModel(items, null),
      "k",
      "priority",
    );
    expect(
      model
        .boardColumns(edited)
        .flatMap((c: Any) => c.tasks.map((x: Any) => x.id)),
    ).toEqual(want);
  });
});

describe("priority shown", () => {
  test("a row whose priority comes from above names the level it is from; the panel names the item", () => {
    const p = page([
      epic("P1", { priority: "urgent" }),
      { ...(ITEMS[3] as Any), priority: "low" },
    ]);
    expect(texts(p.row("P1.SS1"))).toContain("Urgent");
    expect(texts(p.row("P1.SS1"))).toContain("from epic");
    click(p.row("P1.SS1"));
    expect(texts(p.part("prio-from"))).toEqual([
      "from its epic P1; its own is Low",
    ]);
  });
  test("every other page's Task carries the priority that counts, and its own beside it", () => {
    const v = lib.buildPlanView([
      epic("P1", { priority: "urgent" }),
      { id: "T1", level: "task", parent: "P1", title: "a", priority: "low" },
    ]);
    const x = v.tasks.find((y: Any) => y.id === "T1");
    expect([x.priority, x.own_priority, x.priority_from]).toEqual([
      "urgent",
      "low",
      "P1",
    ]);
  });
});

describe("the open item", () => {
  test("stands beside the page, which gives it room", () => {
    const p = page();
    expect(p.panel()).toBeNull();
    click(p.row("P1.SS1"));
    expect(texts(p.panel())).toContain("Feature P1.SS1");
    expect(p.ws.sideW).toBeGreaterThan(300);
  });

  test("an epic, a feature and a task on the Map open in the same panel, with Edit", () => {
    const items = [
      ...ITEMS,
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "Pier",
        desc: "",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Paint",
        desc: "",
      },
    ];
    const ws: Any = { takeSide() {} };
    const map = () => {
      ws.side = null;
      return art.planMap(t, items, "m62", null, 900, null, {
        host: ws,
        ctx: CTX,
      });
    };
    for (const [id, words] of [
      ["p-P1", "Epic P1"],
      ["s-P1.SS1", "Feature P1.SS1"],
      ["t-P1.SS1.SH1.T1", "Task P1.SS1.SH1.T1"],
      ["up", "Sprint P1.SS1.SH1"],
    ] as const) {
      click(byId(map(), `mp-pm-m62-${id}`));
      map();
      expect(texts(ws.side)).toContain(words);
      click(byId(ws.side, "mp-pe-m62-edit"));
      map();
      expect(byId(ws.side, "mp-pe-m62-form")).toBeDefined();
    }
  });

  test("a project's Epics page opens and edits its items", () => {
    const ws = new Workspace();
    ws.navClear();
    const p = {
      slug: "x",
      name: "x",
      fleet: "local",
      path: "C:/x",
      tree: ITEMS,
    };
    const draw = () => ws.epicsTree(t, p, cx);
    click(byId(draw(), "mp-pt-p:x-P1"));
    draw();
    expect(byId(ws.side, "mp-pe-p:x-edit")).toBeDefined();
    expect(texts(ws.side)).toContain("Move down");
  });
});

describe("the levels' names", () => {
  test("are the owner's words, also for a plan labelled with the fleet's", () => {
    const fleet = {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      item: "Target",
    };
    expect(model.levelNames(fleet)).toEqual({
      epic: "Epic",
      feature: "Feature",
      sprint: "Sprint",
      task: "Task",
      item: "Work item",
    });
    expect(model.levelNames({ epic: "World" }).epic).toBe("World");
    const ns = "words";
    const tree = art.planTree(t, ITEMS, ns, fleet, { ctx: CTX });
    expect(texts(tree)).toContain("3 epics · 1 feature · 0 of 0 tasks done");
  });
});
