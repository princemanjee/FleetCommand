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
let projects: Any;
let counts: Any;
let supervisor: Any;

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
  projects = await load("projectsmodel.js");
  counts = await load("counts.js");
  supervisor = await load("supervisor.js");
  // Another test file in this process may have left its own (broken) backup set: every save would be refused.
  (await load("ownerkeep.js")).setBackupForTest(null);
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

  test("P opens the list at the priority in the panel when the panel covers the rows, on whichever row the keyboard is", async () => {
    const p = page();
    p.ws.width = 800; // narrower than a page with room beside it
    click(p.select("P2").row("P2"));
    p.press("p");
    const id = `mp-pe-${p.ns}-panel-prio-P2`;
    const menu = () => (globalThis as Any).__fvPlanEditUi.menu;
    expect(menu()).toBe(id);
    // Its list is drawn in the panel, not under it.
    expect(byId(p.panel(), id)).toBeUndefined(); // the list holds it now
    p.press("p");
    expect(menu()).toBeNull();
    p.select("P3").press("p").press("1");
    await settle();
    expect(calls.map((c) => c.slice(2, 5))).toEqual([
      ["P2", "--priority", "urgent"],
    ]);
    // While the item is edited the form has the priorities, and P opens nothing out of sight.
    p.press("e").press("p");
    expect(menu()).toBeNull();
    // With room beside it the row's own list opens, as before.
    p.press("escape");
    p.ws.width = 1600;
    p.press("p");
    expect(menu()).toContain("-row-prio-");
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

  test("words the plan already says are no unsaved edit after a restart", async () => {
    const s = store();
    drafts.setDraftsForTest(drafts.makeDrafts(s.io));
    open(page()).title.type("Dock nine");
    await drafts.draftsStore().flush();
    (globalThis as Any).__fvPlanEditUi.forms.clear();
    const saved = ITEMS.map((x: Any) =>
      x.id === "P1" ? { ...x, title: "Dock nine" } : x,
    );
    expect(texts(page().row("P1"))).toContain("Unsaved edit");
    const p = page(saved);
    expect(texts(p.row("P1"))).not.toContain("Unsaved edit");
    click(p.row("P1"));
    expect(p.part("form")).toBeUndefined();
  });

  test("the task panel says a plan that reads as empty is away, not that the task is gone", async () => {
    const url = join(import.meta.dir, "../mods/fleet-view/taskpanel.js");
    const { taskPanel, NO_TASKS } = await import(pathToFileURL(url).href);
    const said = (tasks: { id: string }[]) =>
      texts(
        taskPanel({ tpProject: { slug: "x", name: "X", tasks } }, t, {
          slug: "x",
          id: "T1",
        }),
      );
    expect(said([])).toContain(NO_TASKS);
    expect(said([{ id: "T2" }])).toContain("This task no longer exists.");
  });

  test("only the open item's row has the outline", () => {
    const p = page();
    click(p.row("P2"));
    const lined = ["P1", "P2", "P3"].filter(
      (id) => arg(p.row(id), "border_color") === (t as Any).accent,
    );
    expect(lined).toEqual(["P2"]);
  });

  test("a narrow window leaves the row's room to the title", () => {
    const p = page();
    expect(texts(p.row("P1"))).toContain("Planet");
    expect(texts(p.row("P1"))).toContain("Backlog");
    p.ws.width = 690; // the LCARS layout's page
    expect(texts(p.row("P1"))).toContain("Planet");
    p.ws.width = 500;
    const row = texts(p.row("P1"));
    expect(row).toContain((ITEMS[0] as Any).title);
    expect(row).not.toContain("Planet");
    expect(row).not.toContain("Backlog");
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

describe("the line about the last save", () => {
  test("goes while a new edit is open: that one is not saved", async () => {
    const p = page();
    click(p.row("P1"));
    click(p.part("edit"));
    boxes[0]?.type("One");
    p.draw();
    click(p.part("save"));
    await settle();
    expect(texts(p.part("note")).join("")).toMatch(/^Title saved at /);
    click(p.part("edit"));
    expect(p.part("note")).toBeUndefined();
  });
});

describe("what a save refuses", () => {
  const typeAndSave = async (title: string) => {
    const p = page();
    click(p.row("P1"));
    click(p.part("edit"));
    boxes[0]?.type(title);
    p.draw();
    click(p.part("save"));
    await settle();
    return p;
  };
  test("an empty title, and one longer than 200 characters; the words stay", async () => {
    const empty = await typeAndSave("  ");
    expect(texts(empty.part("form-err"))).toEqual([
      "The title is empty. Give it one, then save.",
    ]);
    expect(calls).toEqual([]);
    click(empty.part("cancel"));
    (globalThis as Any).__fvPlanEditUi.dropped.clear();
    boxes.length = 0;
    const long = await typeAndSave("x".repeat(201));
    expect(texts(long.part("form-err")).join("")).toContain(
      "The title has 201 characters; 200 is the most.",
    );
    expect(calls).toEqual([]);
    expect(boxes[0]?.value()).toBe("x".repeat(201));
    boxes[0]?.type("x".repeat(200));
    click(long.part("save"));
    await settle();
    expect(calls).toHaveLength(1);
  });
  test("a priority alone is a change; an option's name never reaches the screen", () => {
    const base = { title: "a", desc: "b", priority: "" };
    expect(pe.changesOf({ ...base, priority: "low", base })).toEqual({
      priority: "low",
    });
    expect(pe.changesOf({ ...base, base })).toEqual({});
    expect(pe.whyNot("fleetctl plan set: --title must be a text")).toBe(
      "fleetctl on this computer did not accept the title.",
    );
  });
});

describe("an item removed while it is edited", () => {
  test("keeps the words on screen, says so, and lets them be dropped", () => {
    const items = ITEMS.map((x) => ({ ...x }));
    const p = page(items);
    click(p.row("P2"));
    click(p.part("edit"));
    boxes[0]?.type("My long thought");
    items.splice(1, 1);
    (globalThis as Any).__fvPlanEdits.ver++;
    const said = texts(p.part("gone")).join(" ");
    expect(said).toContain("P2 is no longer in the plan");
    expect(said).toContain("My long thought");
    click(p.part("gone-drop"));
    expect(p.panel()).toBeNull();
    expect((globalThis as Any).__fvPlanEditUi.forms.size).toBe(0);
  });
  test("with nothing typed the panel closes", () => {
    const items = ITEMS.map((x) => ({ ...x }));
    const p = page(items);
    click(p.row("P2"));
    items.splice(1, 1);
    (globalThis as Any).__fvPlanEdits.ver++;
    expect(p.panel()).toBeNull();
  });
});

describe("a change over the plan's copy", () => {
  const plan = (o: number[]) =>
    ["P1", "P2", "P3"].map((id, i) => epic(id, { order: o[i] }));
  const order = (items: Any[], now?: number) =>
    pe
      .planView("k", items, "mine", now)
      .kids.get("")
      .map((x: Any) => x.id);
  const move = (ids: string[], id: string, slot: number) =>
    pe.saveOrder(
      { ...CTX, key: "k" },
      epic(id),
      pe.slotMove(ids, id, slot),
      ids,
      async (a: string[]) => {
        calls.push(a);
        return { ok: a[2] !== "P9" };
      },
    );
  test("a move holds over an older copy, and ends with the copy that has it, a third order or 15 minutes", async () => {
    const old = plan([1, 2, 3]);
    await move(["P1", "P2", "P3"], "P1", 3);
    expect(calls[0]?.slice(3, 5)).toEqual(["--below", "P3"]);
    expect(order(old)).toEqual(["P2", "P3", "P1"]);
    expect(order(old, Date.now() + pe.HOLD_MS + 1000)).toEqual([
      "P1",
      "P2",
      "P3",
    ]);
    await move(["P1", "P2", "P3"], "P1", 3);
    expect(order(plan([2, 3, 1]))).toEqual(["P3", "P1", "P2"]);
    expect(order(old)).toEqual(["P1", "P2", "P3"]);
    await move(["P1", "P2", "P3"], "P1", 3);
    expect(order(plan([3, 1, 2]))).toEqual(["P2", "P3", "P1"]);
    expect(order(old)).toEqual(["P1", "P2", "P3"]);
  });
  test("a row dropped further down lands where the line was", () => {
    const l = ["a", "b", "c", "d"];
    expect(pe.slotMove(l, "a", 2).ids).toEqual(["b", "a", "c", "d"]);
    expect(pe.slotMove(l, "d", 1).ids).toEqual(["a", "d", "b", "c"]);
    expect(pe.slotMove(l, "b", 2)).toBeNull();
  });
  test("saves run one at a time, and one that breaks does not stop the next", async () => {
    let running = 0;
    let most = 0;
    const slow = (fail: boolean) => async () => {
      running++;
      most = Math.max(most, running);
      await Bun.sleep(10);
      running--;
      if (fail) throw new Error("broke");
      return { ok: true };
    };
    const a = pe.saveFields(CTX, epic("P1"), { title: "1" }, slow(true));
    const b = pe.saveFields(CTX, epic("P2"), { title: "2" }, slow(false));
    expect([await a, await b]).toEqual(["broke.", null]);
    expect(most).toBe(1);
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

test("the sort chosen is the same after a restart", async () => {
  const s = store();
  drafts.setDraftsForTest(drafts.makeDrafts(s.io));
  const p = page(ITEMS);
  click(byId(p.draw().tree, `mp-pe-${p.ns}-sort-priority`));
  await drafts.draftsStore().flush();
  const again = async () => {
    sharedStore.delete("mp.planSort");
    drafts.setDraftsForTest(drafts.makeDrafts(s.io));
    (globalThis as Any).__fvPlanEditUi.draftsAsked = false;
    const { readDrafts, planSort } = await load("planeditview.js");
    readDrafts(cx);
    await Bun.sleep(5);
    return planSort();
  };
  expect(await again()).toBe("priority");
  click(byId(p.draw().tree, `mp-pe-${p.ns}-sort-mine`));
  await drafts.draftsStore().flush();
  expect(await again()).toBe("mine");
});

test("the plan of a machine that is offline says so and since when; one here, or one that is heard, does not", async () => {
  const { offlineLine } = await load("planeditview.js");
  const line = (fleet: string) =>
    offlineLine(t, { ns: "x", ctx: { ...CTX, fleet } });
  const live = (globalThis as Any).__fvLive;
  const had = { here: live.here, state: live.state, pending: live.pending };
  // What the window knows of the machines, as silentNow keeps it.
  const heard = (out: Map<string, number | null>) => {
    live.silent = {
      values: live.values,
      rev: live.values.rev,
      own: live.own,
      downAt: live.downAt,
      phase: live.state.phase,
      here: live.here,
      at: Date.now(),
      out,
    };
  };
  try {
    Object.assign(live, {
      here: "pc",
      state: { phase: "live", liveAt: Date.now(), error: null },
      pending: false,
    });
    heard(new Map());
    expect(line("mac")).toBeNull();
    heard(new Map([["mac", Date.now() - 1_200_000]]));
    expect(line("local")).toBeNull();
    expect(texts(line("mac")).join(" ")).toMatch(
      /^Mac is offline: not heard from since .*\d\d:\d\d\. Changes to this plan cannot be saved now\. What you type is kept\.$/,
    );
    // On the page itself, above the rows.
    const tree = art.planTree(t, ITEMS, "p:off", null, {
      host: {},
      ctx: { ...CTX, fleet: "mac" },
      cx,
    });
    expect(byId(tree, "mp-pe-p:off-offline")).toBeTruthy();
  } finally {
    Object.assign(live, had);
    live.silent = undefined;
  }
});

test("a task panel closes when another project's page comes on screen, not beside its own or a page of no project", async () => {
  const { panelLeft } = await load("taskpanel.js");
  const host = {},
    tp = { slug: "a", id: "P1.T1" };
  const at = (slug: string) => panelLeft(host, tp, { kind: "project", slug });
  expect(at("a")).toBe(false);
  expect(at("b")).toBe(true);
  expect(at("b")).toBe(false); // opened there on purpose: it stays
  expect(panelLeft(host, tp, { kind: "tasks" })).toBe(false);
  expect(at("b")).toBe(true);
  expect(panelLeft(host, null, { kind: "project", slug: "c" })).toBe(false);
});

describe("one order on every page", () => {
  const task = (id: string, parent: string, more = {}) => ({
    id,
    level: "task",
    parent,
    title: id,
    status: "todo",
    ...more,
  });
  // An urgent Task under a Planet of no priority, another Planet High, two Tasks at the same place, one placed by hand.
  const PLAN: Any[] = [
    epic("P1", { priority: "high" }),
    epic("P2"),
    epic("P3", { priority: "low" }),
    task("P1.T1", "P1", { ref: 1 }),
    task("P1.T2", "P1", { ref: 2, order: 5, priority: "low" }),
    task("P2.T3", "P2", { ref: 3 }),
    task("P2.T4", "P2", { ref: 4, priority: "urgent" }),
    task("P2.T10", "P2", { ref: 5, order: 7 }),
    task("P2.T9", "P2", { ref: 6, order: 7 }),
    task("P3.T7", "P3", { ref: 7 }),
  ];
  const want = PLAN.filter((x) => x.level === "task")
    .sort(pickOrder({ items: PLAN } as unknown as Plan) as Any)
    .map((x) => x.id);

  test("the board, the Tasks page and the Projects page have the Director's", () => {
    expect(want.slice(0, 3)).toEqual(["P2.T4", "P1.T2", "P1.T1"]);
    expect([...pe.pickPlaces(pe.planView(null, PLAN)).keys()]).toEqual(want);
    const board = model.boardColumns(model.buildPlanModel(PLAN, null));
    expect(board.flatMap((c: Any) => c.tasks.map((x: Any) => x.id))).toEqual(
      want,
    );
    const tasks = lib
      .buildPlanView(PLAN)
      .tasks.filter((x: Any) => x.id.includes("."));
    expect(
      tasks.sort((a: Any, b: Any) => a.pick - b.pick).map((x: Any) => x.id),
    ).toEqual(want);
    // The Overview's lists, and an agent's next Tasks.
    const mixed = () =>
      tasks.slice().sort((a: Any, b: Any) => (a.id < b.id ? 1 : -1));
    expect(
      mixed()
        .sort(counts.comparePicks)
        .map((x: Any) => x.id),
    ).toEqual(want);
    expect(
      supervisor.readyFor({ tasks: mixed() }, "x").map((x: Any) => x.id),
    ).toEqual(want);
    const next = projects.projectSummary({ name: "x", plan: PLAN }).next;
    expect([next.id, next.priority]).toEqual(["P2.T4", "urgent"]);
    const second = projects.projectSummary({
      name: "x",
      plan: PLAN.map((x) => (x.id === "P2.T4" ? { ...x, status: "done" } : x)),
    }).next;
    expect([second.id, second.priority]).toEqual(["P1.T2", "high"]);
  });

  test("sorted by Priority, siblings stand by the priority their row shows, and Tasks as they are picked", () => {
    const v = pe.planView(null, PLAN, "priority");
    const ids = (k: string) => v.kids.get(k).map((x: Any) => x.id);
    // The urgent Task under P2 (Normal) does not lift it over P1 (High).
    expect(ids("")).toEqual(["P1", "P2", "P3"]);
    for (const k of ["P1", "P2", "P3"])
      expect(ids(k)).toEqual(want.filter((x) => x.startsWith(`${k}.`)));
  });

  test("a Normal Planet or Space Station never stands over a more urgent one, whatever is under it", () => {
    const station = (id: string, parent: string, more = {}) => ({
      id,
      level: "feature",
      parent,
      title: id,
      ...more,
    });
    const plan = [
      epic("P1"),
      epic("P2", { priority: "urgent" }), // nothing under it
      epic("P3"),
      station("P1.SS1", "P1"),
      station("P1.SS2", "P1", { priority: "high" }),
      task("P1.SS1.T1", "P1.SS1", { ref: 1, priority: "urgent" }),
      task("P3.T2", "P3", { ref: 2 }),
    ];
    const kids = (list: Any[], k: string) =>
      pe
        .planView(null, list, "priority")
        .kids.get(k)
        .map((x: Any) => x.id);
    expect(kids(plan, "")).toEqual(["P2", "P1", "P3"]);
    expect(kids(plan, "P1")).toEqual(["P1.SS2", "P1.SS1"]);
    // Between two that show the same, the one with the next Task: with P1's done, P3's.
    const later = plan.map((x) =>
      x.id === "P1.SS1.T1" ? { ...x, status: "done" } : x,
    );
    expect(kids(later, "")).toEqual(["P2", "P3", "P1"]);
  });
});

describe("the status in the panel", () => {
  const PLAN: Any[] = [
    epic("P1", { status: "todo" }),
    epic("P2", { status: "todo" }),
    {
      id: "T1",
      level: "task",
      parent: "P1",
      title: "Paint",
      desc: "",
      status: "todo",
    },
  ];
  test("a Task's is picked from a list, by a click or a number, and is saved", async () => {
    const p = page(PLAN).select("T1");
    click(p.row("T1"));
    click(p.part("panel-status-T1"));
    p.press("3");
    await settle();
    expect(calls.map((c) => c.slice(0, 5))).toEqual([
      ["plan", "set", "T1", "--status", "doing"],
    ]);
    expect(texts(p.part("note")).join("")).toMatch(/^Status saved at /);
    expect(texts(p.part("panel-status-T1"))).toEqual(["In Progress"]);
  });
  test("one that follows what is under it has no list; an empty Planet's has", () => {
    const p = page(PLAN);
    click(p.row("P1"));
    expect(arg(p.part("panel-status-P1"), "on_click")).toBeUndefined();
    click(p.row("P2"));
    expect(arg(p.part("panel-status-P2"), "on_click")).toBeDefined();
  });
});

describe("priority shown", () => {
  test("a row whose priority comes from above names the level it is from; the panel names the item", () => {
    const p = page([
      epic("P1", { priority: "urgent" }),
      { ...(ITEMS[3] as Any), priority: "low" },
    ]);
    expect(texts(p.row("P1.SS1"))).toContain("Urgent");
    expect(texts(p.row("P1.SS1"))).toContain("from Planet");
    click(p.row("P1.SS1"));
    expect(texts(p.part("prio-from"))).toEqual([
      "from its Planet P1; its own is Low",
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
    expect(texts(p.panel())).toContain("Space Station P1.SS1");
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
      ["s-P1.SS1", "Space Station P1.SS1"],
      ["t-P1.SS1.SH1.T1", "Task P1.SS1.SH1.T1"],
      ["up", "Ship P1.SS1.SH1"],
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

describe("a project's Epics page", () => {
  const project = (slug: string) => ({
    slug,
    name: slug,
    fleet: "local",
    path: `C:/${slug}`,
    dir: `C:/${slug}`,
    engine: "fleetctl",
    tasks: [],
    planItems: ITEMS,
  });
  test("shows the plan the Plan tab holds, and opens, edits and prioritises every level", async () => {
    const ws = new Workspace();
    ws.reload = () => {};
    ws.width = 1600;
    const p = project("e1");
    const draw = () => {
      ws.navView = "e";
      ws.side = null;
      ws.navClear({ is_focused: () => true, focus() {} });
      return ws.epicsPage(t, p, cx);
    };
    draw();
    await Bun.sleep(50);
    expect(texts(draw())).toContain("New Planet");
    click(byId(draw(), "mp-pt-p:e1-P1"));
    click(byId(draw(), "mp-pt-p:e1-P1.SS1"));
    draw();
    expect(texts(ws.side)).toContain("Space Station P1.SS1");
    click(byId(ws.side, "mp-pe-p:e1-edit"));
    boxes[0]?.type("Dock two");
    draw();
    click(byId(ws.side, "mp-pe-p:e1-save"));
    await settle();
    click(byId(draw(), "mp-pe-p:e1-row-prio-P2"));
    draw();
    ws.onKey({ key: "1", modifiers: {} }, cx);
    await settle();
    expect(calls.map((c) => c.slice(0, 5))).toEqual([
      ["plan", "set", "P1.SS1", "--title", "Dock two"],
      ["plan", "set", "P2", "--priority", "urgent"],
    ]);
  });
});

describe("the levels' names", () => {
  test("are read once for a plan and are the same on every page", async () => {
    const ctx = { ...CTX, key: "local|c:/labels", root: "C:/labels" };
    const view = await load("planeditview.js");
    file = JSON.stringify({ labels: { epic: "World", item: "Work item" } });
    expect(view.labelsFor(ctx)).toBeNull();
    view.labelsFor(ctx, cx);
    await Bun.sleep(30);
    file = null;
    expect(view.labelsFor(ctx, cx)).toMatchObject({
      epic: "World",
      item: "Work item",
    });
  });

  test("are the plan's own labels, by default the glossary's", () => {
    const tree = (labels: Any) =>
      texts(art.planTree(t, ITEMS, "words", labels, { ctx: CTX }));
    expect(tree(null)).toContain(
      "3 Planets · 1 Space Station · 0 of 0 tasks done",
    );
    expect(tree({ epic: "World" })).toContain(
      "3 Worlds · 1 Space Station · 0 of 0 tasks done",
    );
  });

  test("are the plan's own in an Artifacts plan's text too", () => {
    const e = art.spacedockPlanEntry(
      { slug: "z", name: "z", path: "C:/z", fleet: "local" },
      ITEMS,
    );
    expect(e.body.text).toContain("3 Planets · 1 Space Station");
    const own = model.levelNames({ epic: "World", task: "Job" });
    expect(e.body.textOf(own)).toContain("3 Worlds · 1 Space Station");
  });

  test("the Epics page says once that its Planets are the project's epics", () => {
    const note = (labels: Any) => {
      const ws = new Workspace();
      ws.width = 1600;
      ws.navClear({ is_focused: () => true, focus() {} });
      const p = { slug: "y", name: "y", path: "C:/y", tree: ITEMS, labels };
      return texts(ws.epicsTree(t, p, cx)).filter((x) => /epics\./.test(x));
    };
    expect(note(null)).toEqual(["Planets are this project's epics."]);
    expect(note({ epic: "Epic" })).toEqual([]);
  });
});
