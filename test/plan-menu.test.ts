// Task P33.SS1.SH2.T1: the menu a right press opens on a row or a card of a plan. What stands in it for each kind of item and
// state, how the keys walk it, and what a pick writes. The presses and keys go through the drawn elements, as the window's do.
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
import {
  closeOverlayCalls,
  notifyCalls,
  openOverlayCalls,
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
let menu: Any;
let edit: Any;
let view: Any;
let art: Any;
let Workspace: Any;
let oldPopup: Any;
const GPUI: string = "gpui-base"; // a name only the app and the stand-in have, not the type check

let stopped = 0;
const cx: Any = {
  notify() {},
  stop_propagation() {
    stopped++;
  },
  spawn: (f: Any) => f(cx),
  timer: { after: (_ms: number, f: Any) => f(cx) },
};
const calls: string[][] = [];
const U = () => (globalThis as Any).__fvPlanEditUi;

beforeAll(async () => {
  const base = (await import(GPUI)) as Any;
  // A Popup that keeps its trigger and its content, so a drawn menu can be read.
  oldPopup = base.Popup.new;
  base.Popup.new = (id: string) => {
    const el = base.v_flex().id(id);
    const over = new Proxy(el, {
      get: (_x, k) =>
        k === "content"
          ? (c: unknown) => {
              el.child(c);
              return over;
            }
          : k === "anchor"
            ? () => over
            : el[k],
    });
    return over;
  };
  edit = await load("planedit.js");
  menu = await load("planmenu.js");
  view = await load("planeditview.js");
  art = await load("artifacts.js");
  Workspace = (await load("workspace.js")).Workspace;
  setExecHandler(async (_c, args = []) => {
    const i = args.findIndex((x) => x === "plan" || x === "task");
    if (
      i >= 0 &&
      ["set", "move", "authorize", "activate"].includes(args[i + 1] ?? "")
    ) {
      calls.push(args.slice(i));
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "none" };
  });
  setRecordElements(true);
});
afterAll(async () => {
  setRecordElements(false);
  ((await import(GPUI)) as Any).Popup.new = oldPopup;
});
beforeEach(() => {
  edit.resetEditsForTest();
  calls.length = 0;
  stopped = 0;
  Object.assign(U(), { menu: null, ctx: null, drag: null, dragged: 0 });
  U().forms.clear();
  sharedStore.delete("mp.planSort");
  sharedStore.set("mp.view", { kind: "artifacts" });
});

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const arg = (e: unknown, name: string) =>
  ops(e)
    .filter(([n]) => n === name)
    .at(-1)?.[1][0];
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
const down = (e: unknown, button: string) =>
  ops(e)
    .filter(([n, a]) => n === "on_mouse_down" && a[0] === button)
    .map(([, a]) => a[1] as Any);
const t = new Proxy({}, { get: () => "#000000" });

const CTX = { key: "local|c:/menu", name: "x", fleet: "local", root: "C:/m" };
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const item = (id: string, level: string, more = {}) => ({
  id,
  level,
  parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
  title: `Title ${id}`,
  desc: "words",
  status: "backlog",
  ...more,
});
const plan = (one = {}, two = {}, three = {}) => [
  item("P1", "epic", { priority: "low" }),
  item("P1.SS1", "feature"),
  item("P1.SS1.SH1", "sprint"),
  item(T1, "task", one),
  item(`${T1}.TG1`, "item"),
  item(T2, "task", two),
  item("P1.SS1.SH1.T3", "task", three),
  item("P2", "epic"),
];

const o = (items: Any[], more = {}) => ({
  ns: "x",
  ctx: CTX,
  why: "",
  sort: "mine",
  sel: null,
  names: (l: string) =>
    (({ epic: "Planet", sprint: "Ship", task: "Task" }) as Any)[l] ?? l,
  view: edit.planView(CTX.key, items),
  ...more,
});
/** The lines of an item's menu by their key: "label" when it can be used, "label (why)" when it is greyed. */
const linesOf = (items: Any[], id: string, more = {}): Any[] => {
  const page = o(items, more);
  return view.menuOf(page, page.view.byId.get(id));
};
const said = (lines: Any[]) =>
  Object.fromEntries(
    lines
      .filter((x) => !x.sep)
      .map((x) => [x.key, x.off ? `${x.label} (${x.off})` : x.label]),
  );

describe("what stands in the menu", () => {
  test("of a Task still to start", () => {
    const lines = linesOf(plan(), T1);
    expect(said(lines)).toEqual({
      open: "Open",
      activate: "Activate",
      start: "Start work",
      now: "Start work NOW",
      back: "Take back (It is not authorized)",
      prio: "Change priority",
      status: "Change status",
      move: "Move",
      edit: "Edit…",
      split: "Split…",
    });
    const prio = lines.find((x) => x.key === "prio").rows;
    expect(prio.map((x: Any) => x.label)).toEqual([
      "Urgent",
      "High",
      "Normal",
      "Low",
      "Same as P1.SS1.SH1 (Low)",
    ]);
    expect(prio.filter((x: Any) => x.tick).map((x: Any) => x.key)).toEqual([
      "parent",
    ]);
    const status = lines.find((x) => x.key === "status").rows;
    expect(status.map((x: Any) => x.label)).toEqual([
      "Backlog",
      "To Do",
      "In Progress",
      "Review",
      "Blocked",
      "Done",
    ]);
    expect(status.find((x: Any) => x.tick).value).toBe("backlog");
  });

  test("a priority of its own has the tick", () => {
    const rows = linesOf(plan({ priority: "high" }), T1).find(
      (x) => x.key === "prio",
    ).rows;
    expect(rows.filter((x: Any) => x.tick).map((x: Any) => x.key)).toEqual([
      "high",
    ]);
  });

  test("Start work is greyed with the reason where nothing can start", () => {
    const start = (more: Any) => said(linesOf(plan(more), T1)).start;
    expect(start({ status: "done" })).toBe("Start work (It is done)");
    expect(start({ status: "review" })).toBe(
      "Start work (Its work is finished and waits for a look)",
    );
    expect(start({ status: "doing" })).toBe(
      "Start work (It is being worked on)",
    );
    expect(start({ held: "open" })).toBe(
      "Start work (It is a decision: it is answered, not started)",
    );
    expect(start({ kind: "rea" })).toBe(
      "Start work (It is a REA task: no agent is started for it)",
    );
  });

  test("an authorized Task says so and what it waits for, and can be taken back until an agent has it", () => {
    const at = new Date().toISOString();
    const waiting = said(
      linesOf(plan({ authorized: { at, waits: "room for an agent" } }), T1),
    );
    expect(waiting.start).toMatch(
      /^Authorized \d\d:\d\d · Waits for room for an agent \(Authorized \d\d:\d\d\. Waits for room for an agent\)$/,
    );
    expect(waiting.back).toBe("Take back");
    const doing = said(
      linesOf(plan({ status: "doing", authorized: { at } }), T1),
    );
    expect(doing.start).toBe("Start work (It is being worked on)");
    expect(doing.back).toBe("Take back (An agent has started)");
  });

  test("of a Planet: the number of Tasks it starts, and no Change status", () => {
    const at = new Date().toISOString();
    expect(said(linesOf(plan(), "P1"))).toEqual({
      open: "Open",
      activate: "Activate 3 Tasks",
      start: "Start work on 3 Tasks",
      now: "Start work NOW on 3 Tasks",
      back: "Take back (No Task inside is authorized and still to start)",
      prio: "Change priority",
      move: "Move",
      edit: "Edit…",
      split: "Split…",
      close: "Close for new Tasks",
    });
    const some = said(
      linesOf(plan({ status: "done" }, { authorized: { at } }), "P1"),
    );
    expect(some.start).toBe("Start work on 1 Task");
    expect(some.back).toBe("Take back for 1 Task");
    expect(said(linesOf(plan(), "P2")).start).toBe(
      "Start work (No Task inside is still to start)",
    );
    const rows = linesOf(plan(), "P1").find((x) => x.key === "prio").rows;
    expect(rows.length).toBe(4); // nothing above it to be the same as
  });

  test("of a Target: its Task's start, no Take back and no status", () => {
    const lines = said(linesOf(plan(), `${T1}.TG1`));
    expect(Object.keys(lines)).toEqual([
      "open",
      "start",
      "prio",
      "move",
      "edit",
    ]);
    expect(lines.start).toBe("Start work");
    expect(said(linesOf(plan({ status: "doing" }), `${T1}.TG1`)).start).toBe(
      "Start work (Its Task is being worked on)",
    );
  });

  test("Move: each step that leads nowhere is greyed, and all of it when sorted by priority", () => {
    const move = (id: string, more = {}) =>
      linesOf(plan(), id, more).find((x) => x.key === "move");
    expect(move(T1).rows.map((x: Any) => x.off)).toEqual([
      "It is the first",
      "",
      "It is the first",
    ]);
    expect(move("P2").rows.map((x: Any) => x.off)).toEqual([
      "",
      "It is the last",
      "",
    ]);
    expect(move(T1, { sort: "priority" }).off).toBe(
      "Rows move only when the sort is My order",
    );
  });

  test("a plan that cannot be changed from here has Open alone, the rest with the page's reason", () => {
    const lines = linesOf(plan(), T1, { ctx: null, why: "No folder here." });
    expect(lines.filter((x) => !x.sep && !x.off).map((x) => x.key)).toEqual([
      "open",
    ]);
    expect(
      lines.filter((x) => x.off).every((x) => x.off === "No folder here."),
    ).toBe(true);
  });

  test("while a change of the item is saved, what writes is greyed", async () => {
    let done: Any;
    const items = plan();
    const saving = edit.saveFields(
      CTX,
      items[3],
      { priority: "high" },
      () =>
        new Promise((ok) => {
          done = ok;
        }),
    );
    const off = linesOf(items, T1).filter((x) => x.off === "Being saved");
    expect(off.map((x) => x.key)).toEqual([
      "activate",
      "start",
      "now",
      "back",
      "prio",
      "status",
      "move",
      "split",
    ]);
    await Bun.sleep(1);
    done({ ok: true });
    await saving;
    expect(said(linesOf(items, T1)).start).toBe("Start work");
  });

  test("Edit waits for the details", () => {
    expect(said(linesOf(plan({ desc: undefined }), T1)).edit).toBe(
      "Edit… (Its details are still being read)",
    );
  });
});

describe("the keys in the menu", () => {
  const lines = () => linesOf(plan(), T1);
  const walk = (m: Any, ...keys: string[]) =>
    keys.map((k) => menu.menuKey(m, lines(), k)).at(-1);

  test("Down and Up walk the lines round, Home and End go to the ends", () => {
    const m = menu.newMenu({ at: 0, byKey: true });
    walk(m, "down", "down");
    expect(m.at).toBe(2);
    walk(m, "up", "up", "up");
    expect(m.at).toBe(9);
    walk(m, "down");
    expect(m.at).toBe(0);
    walk(m, "end");
    expect(m.at).toBe(9);
    walk(m, "home");
    expect(m.at).toBe(0);
  });

  test("Right opens a roll-out, Left closes it, Enter picks in it", () => {
    const m = menu.newMenu({ at: 5 });
    expect(walk(m, "right")).toEqual({});
    expect([m.sub, m.inSub, m.subAt]).toEqual(["prio", true, 0]);
    walk(m, "left");
    expect([m.sub, m.inSub, m.at]).toEqual([null, false, 5]);
    const { pick } = walk(m, "right", "down", "enter");
    expect([pick[0].key, pick[1].value]).toEqual(["prio", "high"]);
  });

  test("Enter on a line picks it, on a greyed one nothing; Esc closes; another key is not the menu's", () => {
    expect(walk(menu.newMenu({ at: 0 }), "enter").pick[0].key).toBe("open");
    expect(walk(menu.newMenu({ at: 4 }), "enter")).toEqual({});
    expect(walk(menu.newMenu({ at: 7 }), "right", "enter")).toEqual({}); // Up, of the first
    expect(walk(menu.newMenu(), "escape")).toEqual({ close: true });
    expect(walk(menu.newMenu(), "x")).toBeNull();
  });
});

describe("the pointer in the menu", () => {
  const timed = () => {
    const due: Any[] = [];
    return {
      due,
      cx: { timer: { after: (_ms: number, f: Any) => due.push(f) } } as Any,
    };
  };
  test("a roll-out opens after a rest, not in passing, and stays while the pointer is in it", () => {
    const all = linesOf(plan(), T1);
    const of = (k: string) => all.find((x) => x.key === k);
    const m = menu.newMenu();
    const { due, cx: c } = timed();
    const go = (k: string, on: boolean) =>
      menu.menuPoint(m, all, of(k), on, c, () => {});
    const rest = () => {
      for (const f of due.splice(0)) f(c);
    };
    go("prio", true);
    expect(m.sub).toBeNull();
    rest();
    expect(m.sub).toBe("prio");
    // Across "Change status" into the list.
    go("prio", false);
    go("status", true);
    go("status", false);
    m.over = true;
    rest();
    expect(m.sub).toBe("prio");
    m.over = false;
    go("edit", true);
    rest();
    expect(m.sub).toBeNull();
  });
});

let n = 0;
/** A plan under Artifacts in a real Workspace: its keys come in through onKey. */
function page(items: Any[] = plan()) {
  const ns = `mm${n++}`;
  const ws = new Workspace();
  ws.reload = () => {};
  ws.width = 1600;
  const p: Any = {
    ns,
    ws,
    draw() {
      ws.navView = "t";
      ws.side = null;
      ws.sideW = 0;
      ws.navClear({ is_focused: () => true, focus() {} });
      p.tree = art.planTree(t, items, ns, null, {
        host: ws,
        ctx: CTX,
        refresh() {
          p.read = (p.read ?? 0) + 1;
        },
        cx,
      });
      return p.tree;
    },
    row: (id: string) => byId(p.draw(), `mp-pt-${ns}-${id}`),
    /** The right button on a row, at a place in it. */
    right(id: string) {
      const [f] = down(p.row(id), "right");
      f(
        {
          button: "right",
          position: { x: 300, y: 200 },
          local_position: { x: 120, y: 9 },
        },
        cx,
      );
      return p;
    },
    part: (id: string) => byId(p.draw(), `mp-pe-${ns}-ctx${id}`),
    press(...keys: string[]) {
      for (const key of keys) {
        const [k, shift] = key.startsWith("shift-")
          ? [key.slice(6), true]
          : [key, false];
        p.draw();
        ws.onKey({ key: k, modifiers: { shift } }, cx);
      }
      return p;
    },
    keyboardOn(id: string) {
      down(p.row(id), "left").at(-1)({}, cx);
      return p;
    },
  };
  return p;
}
const click = (e: unknown) => (arg(e, "on_click") as Any)(null, cx);

describe("on a plan's page", () => {
  test("the right button opens the menu in the pressed row, where the pointer was", () => {
    const p = page().right("P1");
    expect(texts(p.part(""))).toContain("Start work on 3 Missions");
    expect(byId(p.row("P1"), `mp-pe-${p.ns}-ctx`)).toBeDefined();
    expect(byId(p.row("P2"), `mp-pe-${p.ns}-ctx`)).toBeUndefined();
    expect([U().ctx.x, U().ctx.y]).toEqual([120, 9]);
    expect(stopped).toBeGreaterThan(0);
  });

  test("a pick closes the menu, is written, and the row says it", async () => {
    const p = page().right("P2");
    click(p.part("-prio"));
    click(p.part("-prio-high"));
    expect(p.part("")).toBeUndefined();
    await Bun.sleep(30);
    expect(calls).toEqual([
      ["plan", "set", "P2", "--priority", "high", "--root", "C:/m"],
    ]);
    expect(texts(p.row("P2"))).toContain("High");
    expect(texts(p.row("P2"))).toContain("Saved");
  });

  test("Start work and Take back write the owner's word for the item", async () => {
    const p = page().right("P1");
    click(p.part("-start"));
    await Bun.sleep(30);
    p.right("P1");
    expect(texts(p.part("-back"))).toEqual(["Take back for 3 Missions"]);
    click(p.part("-back"));
    await Bun.sleep(30);
    expect(calls.map((c) => c.slice(0, 4))).toEqual([
      ["task", "authorize", "P1", "--root"],
      ["task", "authorize", "P1", "--off"],
    ]);
  });

  test("Move writes one step", async () => {
    const p = page().right("P2");
    click(p.part("-move"));
    click(p.part("-move-up"));
    await Bun.sleep(30);
    expect(calls[0]?.slice(0, 5)).toEqual([
      "plan",
      "move",
      "P2",
      "--above",
      "P1",
    ]);
  });

  test("a greyed line takes no press and has its reason", () => {
    const p = page().right("P2");
    expect(arg(p.part("-start"), "on_click")).toBeUndefined();
    expect(arg(p.part("-start"), "tooltip")).toBe(
      "No Mission inside is still to start",
    );
  });

  test("Esc and a press beside it close it, and nothing is written", () => {
    const p = page().right("P1").press("escape");
    expect(p.part("")).toBeUndefined();
    p.right("P1");
    stopped = 0;
    (arg(p.part(""), "on_mouse_down_out") as Any)({ button: "left" }, cx);
    expect(p.part("")).toBeUndefined();
    expect(stopped).toBe(1); // what lies under the pointer gets no press
    expect(calls).toEqual([]);
  });

  test("a press in the roll-out is not beside the menu", () => {
    const p = page().right("P1");
    click(p.part("-prio"));
    (arg(p.part("-prio-roll"), "on_hover") as Any)(true, cx);
    (arg(p.part(""), "on_mouse_down_out") as Any)({ button: "left" }, cx);
    expect(p.part("-prio-roll")).toBeDefined();
  });

  test("Shift+F10 and the Menu key open it on the keyboard's row; the arrows and Enter pick there", async () => {
    const p = page().keyboardOn("P2").press("menu");
    expect(byId(p.row("P2"), `mp-pe-${p.ns}-ctx`)).toBeDefined();
    p.press("escape", "shift-f10");
    // Open, Activate, Start work, Start work NOW, Take back, Change priority.
    p.press("down", "down", "down", "down");
    expect(texts(p.part("-why"))).toEqual([
      "No Mission inside is authorized and still to start",
    ]);
    p.press("down", "right", "down", "enter");
    await Bun.sleep(30);
    expect(calls[0]?.slice(1, 5)).toEqual(["set", "P2", "--priority", "high"]);
    expect(p.part("")).toBeUndefined();
  });

  test("Right in the menu does not open the row's branch, and Down does not leave the row", () => {
    const p = page().keyboardOn("P1").press("menu");
    const rows = texts(p.tree).filter((x) => x.startsWith("Title ")).length;
    p.press("down", "right");
    expect(texts(p.draw()).filter((x) => x.startsWith("Title ")).length).toBe(
      rows,
    );
    expect(p.ws.navSelKey()).toBe(`${p.ns}:P1`);
  });

  test("the list of the priority chip and the menu are never open together", () => {
    const p = page().keyboardOn("P2").press("p").right("P2");
    expect(U().menu).toBeNull();
    p.press("escape").press("p");
    expect(U().ctx).toBeNull();
    expect(U().menu).toContain("P2");
  });

  test("a row's signature changes with the menu, so its block is drawn again", () => {
    const page = o(plan());
    const it = page.view.byId.get("P1");
    const was = JSON.stringify(view.rowSign(page, it));
    view.openMenuOn(page, it, "row", { x: 5, y: 5 }, cx);
    const open = JSON.stringify(view.rowSign(page, it));
    expect(open).not.toBe(was);
    U().ctx.sub = "prio";
    expect(JSON.stringify(view.rowSign(page, it))).not.toBe(open);
  });
});

test("a card of the board opens the same menu, and not on the same Task's row", () => {
  const page: Any = o(plan(), { ns: "card" });
  const it = page.view.byId.get(T1);
  const draw = () => {
    const el = view.planCard(page, art.div?.() ?? plain(), it, () => {});
    return el;
  };
  const [f] = down(draw(), "right");
  f({ button: "right", local_position: { x: 3, y: 4 } }, cx);
  expect(texts(byId(draw(), "mp-pe-card-ctx"))).toContain("Change status");
  expect(view.rowSign(page, it).at(-1)).toBeNull();
});

// Task P33.SS1.SH2.T9.
describe("Start work NOW", () => {
  const at = "2026-12-31T10:00:00.000Z";
  const later = "2026-12-31T11:00:00.000Z";
  const lines = (more: Any, id = T1) => said(linesOf(plan(more), id));

  test("is there for one that waits already, and greyed as Start work is once an agent has it", () => {
    expect(lines({ authorized: { at } }).now).toBe("Start work NOW");
    expect(lines({ status: "done" }).now).toBe("Start work NOW (It is done)");
    expect(lines({ status: "doing", authorized: { at } }).now).toBe(
      "Start work NOW (It is being worked on)",
    );
    expect(lines({ authorized: { at } }, "P1").now).toBe(
      "Start work NOW on 3 Tasks",
    );
    expect(said(linesOf(plan(), `${T1}.TG1`)).now).toBeUndefined();
  });

  /** Presses it on T1 with a stand-in fleetctl that says `out`. */
  const press = async (items: Any[], out: string) => {
    const sent: string[][] = [];
    const v = edit.planView(CTX.key, items);
    const it = v.byId.get(T1);
    const why = await edit.saveAuthorized(
      CTX,
      it,
      edit.startableNow(v, it),
      true,
      async (argv: string[]) => {
        sent.push(argv);
        return { ok: true, out };
      },
      { now: true },
    );
    expect(why).toBeFalsy();
    expect(sent).toEqual([
      ["task", "authorize", T1, "--now", "--root", "C:/m"],
    ]);
    const after = edit.planView(CTX.key, items);
    return edit.authOf(after, after.byId.get(T1));
  };

  test("with no place free the row says it is first in line, and for what", async () => {
    const a = await press(
      plan(),
      `${T1} "Title": first in line: waits for room for an agent on mac\n`,
    );
    expect(a.words).toBe("First in line. Waits for room for an agent on mac");
    expect(a.now).toBe(true);
  });

  test("started, the row says so, and for a minute only", async () => {
    const items = plan();
    const a = await press(items, `${T1} "Title": started on mac as opus\n`);
    expect([a.words, a.started]).toEqual(["Started", true]);
    const v = edit.planView(
      CTX.key,
      items,
      "mine",
      Date.now() + edit.STARTED_MS + 1000,
    );
    expect(edit.authOf(v, v.byId.get(T1))?.words).not.toBe("Started");
  });

  test("of two presses the later one is first in line", () => {
    const v = edit.planView(
      CTX.key,
      plan(
        { authorized: { at, first: true, waits: "room" } },
        { authorized: { at: later, first: true, waits: "room" } },
      ),
    );
    const words = (id: string) => edit.authOf(v, v.byId.get(id)).words;
    expect(words(T1)).toBe("Waits for room");
    expect(words(T2)).toBe("First in line. Waits for room");
  });

  test("the plan's next change waits for the press, not for the Director", async () => {
    const items = plan();
    const v = edit.planView(CTX.key, items);
    const order: string[] = [];
    let answer: Any;
    const now = edit.saveAuthorized(
      CTX,
      v.byId.get(T1),
      [v.byId.get(T1)],
      true,
      () =>
        new Promise((ok) => {
          order.push("now");
          answer = ok;
        }),
      { now: true, written: async () => {} },
    );
    await edit.saveFields(CTX, items[7], { priority: "high" }, async () => {
      order.push("priority");
      return { ok: true };
    });
    expect(order).toEqual(["now", "priority"]);
    answer({ ok: true, out: "" });
    await now;
  });
});

describe("Split…", () => {
  const split = (more: Any) => said(linesOf(plan(more), T1)).split;
  test("is greyed, and says why, where a ticket cannot be split", () => {
    expect(split({})).toBe("Split…");
    // With an agent at work too: it keeps one of the tickets.
    expect(split({ status: "doing" })).toBe("Split…");
    expect(split({ status: "done" })).toBe("Split… (Its work is finished)");
    const why = `split into ${T2}, P1.SS1.SH1.T3`;
    expect(split({ status: "done", withdrawn: { at: "x", why } })).toBe(
      `Split… (It was split into ${T2}, P1.SS1.SH1.T3)`,
    );
  });

  test("opens the dialog of that ticket, with plain values only", () => {
    openOverlayCalls.length = 0;
    const pg: Any = o(plan(), { ns: "card" });
    const it = pg.view.byId.get(T1);
    const draw = () => view.planCard(pg, plain(), it, () => {});
    down(draw(), "right")[0](
      { button: "right", local_position: { x: 3, y: 4 } },
      cx,
    );
    click(byId(draw(), "mp-pe-card-ctx-split"));
    expect(openOverlayCalls.map((x: Any) => x.props)).toEqual([
      { role: "ticketsplit", ctx: CTX, id: T1, title: `Title ${T1}` },
    ]);
    expect(calls).toEqual([]);
  });

  // Task P33.SS1.SH2.T6.
  test("of a Planet, a Space Station and a Ship opens the dialog with columns; an empty one has nothing to split", () => {
    openOverlayCalls.length = 0;
    for (const id of ["P1", "P1.SS1", "P1.SS1.SH1"]) {
      expect(said(linesOf(plan(), id)).split).toBe("Split…");
      const pg: Any = o(plan(), { ns: "card" });
      const it = pg.view.byId.get(id);
      const draw = () => view.planCard(pg, plain(), it, () => {});
      down(draw(), "right")[0](
        { button: "right", local_position: { x: 3, y: 4 } },
        cx,
      );
      click(byId(draw(), "mp-pe-card-ctx-split"));
      const { props, modal } = openOverlayCalls.at(-1) as Any;
      expect(modal).toBe(true);
      expect(props).toMatchObject({ role: "planetsplit", ctx: CTX, id });
      expect(Object.keys(props.names)).toEqual(["epic", "feature", "sprint"]);
    }
    const bare = plan().filter((x: Any) => !x.id.startsWith("P1."));
    expect(said(linesOf(bare, "P1")).split).toBe(
      "Split… (It has nothing inside)",
    );
  });

  test("a second Split…, of a ticket or a Planet, closes the dialog that is open: there is never one on another", () => {
    openOverlayCalls.length = 0;
    const split = (id: string) => {
      const pg: Any = o(plan(), { ns: "card" });
      const it = pg.view.byId.get(id);
      const draw = () => view.planCard(pg, plain(), it, () => {});
      down(draw(), "right")[0](
        { button: "right", local_position: { x: 3, y: 4 } },
        cx,
      );
      click(byId(draw(), "mp-pe-card-ctx-split"));
    };
    split(T1);
    closeOverlayCalls.length = 0;
    split("P1");
    expect(closeOverlayCalls).toEqual(["overlay-1"]);
    split("P1.SS1");
    expect(closeOverlayCalls).toEqual(["overlay-1", "overlay-2"]);
    split(T1);
    expect(closeOverlayCalls).toEqual(["overlay-1", "overlay-2", "overlay-3"]);
    expect(openOverlayCalls).toHaveLength(4);
  });

  test("once the dialog has saved, the page behind it reads its plan again, once; another plan's page does not", async () => {
    const p = page();
    p.draw();
    view.splitSaved({ ...CTX, key: "local|c:/other" });
    p.draw();
    await Bun.sleep(20);
    expect(p.read).toBeUndefined();
    view.splitSaved(CTX);
    p.draw();
    p.draw();
    await Bun.sleep(20);
    expect(p.read).toBe(1);
    sharedStore.delete("mp.planSplitAt");
  });

  test("the original stands over the new tickets, though it is done", () => {
    const why = `split into ${T2}, P1.SS1.SH1.T3`;
    const v = edit.planView(
      null,
      plan({ status: "done", withdrawn: { at: "x", why } }),
    );
    expect(v.kids.get("P1.SS1.SH1").map((x: Any) => x.id)).toEqual([
      T1,
      T2,
      "P1.SS1.SH1.T3",
    ]);
  });
});

describe("Close for new Tasks", () => {
  const close = (items: Any[], id = "P1") =>
    linesOf(items, id).find((x) => x.key === "close");
  const closed = () => {
    const items: Any[] = plan();
    items[0] = { ...items[0], detail: { closed_next: "P2" } };
    return items;
  };

  test("offers the other open Planets", () => {
    expect(close(plan()).rows.map((x: Any) => x.label)).toEqual([
      "P2 Title P2",
    ]);
    expect(close(plan(), T1)).toBeUndefined();
    const alone = plan().filter((x) => x.id !== "P2");
    expect(close(alone).off).toBe(
      "Add a Planet first: new Tasks need one to go to",
    );
  });

  test("a closed one says where they go, and offers Open again", () => {
    const line = close(closed());
    expect(line.label).toBe("Closed: new Tasks go to P2");
    expect(line.rows.map((x: Any) => [x.label, x.tick])).toEqual([
      ["P2 Title P2", true],
      ["Open again", false],
    ]);
    // A closed Planet takes no other's new Tasks.
    expect(close(closed(), "P2").off).toContain("Add a Planet first");
  });

  test("a pick writes it, and Open again takes it off", async () => {
    const p = page().right("P1");
    click(p.part("-close"));
    click(p.part("-close-P2"));
    await Bun.sleep(30);
    p.right("P1");
    expect(texts(p.part("-close"))).toEqual(["Closed: new Missions go to P2"]);
    click(p.part("-close"));
    click(p.part("-close-again"));
    await Bun.sleep(30);
    expect(calls).toEqual([
      ["plan", "set", "P1", "--closed", "P2", "--root", "C:/m"],
      ["plan", "set", "P1", "--closed", "none", "--root", "C:/m"],
    ]);
  });
});

// T1's report: in a hidden window a press soon after a Move opened another ticket.
test("after a Move each drawn row opens the item whose title it shows", async () => {
  const items = plan();
  items.push({ ...item("P3", "epic"), detail: undefined } as Any);
  const p = page(items).right("P3");
  click(p.part("-move"));
  click(p.part("-move-top"));
  const shown = () => texts(p.draw()).filter((x) => /^Title P\d$/.test(x));
  expect(shown()).toEqual(["Title P3", "Title P1", "Title P2"]);
  for (const id of ["P3", "P1", "P2"]) {
    expect(texts(p.row(id))).toContain(`Title ${id}`);
    p.keyboardOn(id);
    expect(p.ws.navSelKey()).toBe(`${p.ns}:${id}`);
  }
  // A block of rows is drawn again when another item stands in it: its signature names the item.
  const pg = o(items);
  const sign = (id: string) =>
    JSON.stringify(view.rowSign(pg, pg.view.byId.get(id)));
  expect(sign("P3")).not.toBe(sign("P2"));
  await Bun.sleep(30);
});

let plain: () => unknown;
beforeAll(async () => {
  const base = (await import(GPUI)) as Any;
  plain = () => base.v_flex().id("card");
});

// Task P33.SS1.SH2.T4.
describe("Activate", () => {
  const IN_TURN = "Ready: it starts in its turn, after the ones you started.";
  const FIRST_MATE = "Ready; the First Mate starts it in its turn.";
  const starts = (start?: boolean) => [
    { path: "C:\\M\\", fleet: "local", director: { start } },
  ];
  const line = (items: Any[], id: string, more = {}) =>
    linesOf(items, id, more).find((x) => x.key === "activate");

  test("is greyed, and says why, where a Task is not in Backlog", () => {
    const why = (more: Any) => line(plan(more), T1)?.off;
    expect(why({})).toBe("");
    expect(why({ status: "todo" })).toBe("It is already To do");
    expect(why({ status: "done" })).toBe("It is done");
    expect(why({ status: "doing" })).toBe("It is being worked on");
    expect(why({ status: "blocked" })).toBe(
      "It is blocked: it goes to To do when what it waits for is gone",
    );
    // Answered or not, the command refuses a Task that holds a decision.
    for (const state of ["open", "answered"])
      expect(why({ hold: { state } })).toBe(
        "It is a decision: it is answered, not started",
      );
    expect(why({ kind: "rea" })).toBe(
      "It is a REA task: no agent is started for it",
    );
    expect(line(plan(), `${T1}.TG1`)).toBeUndefined();
  });

  test("of a level above, names how many Tasks in Backlog it takes", () => {
    const items = plan({}, { status: "todo" });
    expect(line(items, "P1")?.label).toBe("Activate 2 Tasks");
    const none = { status: "todo" };
    expect(line(plan(none, none, none), "P1")?.off).toBe(
      "No Task inside is in Backlog",
    );
  });

  test("says it starts by itself only where the project's automatic starts are on", () => {
    const tip = (projects: Any[]) => line(plan(), T1, { projects })?.tip;
    expect(tip(starts(true))).toBe(IN_TURN);
    expect(tip(starts(false))).toBe(FIRST_MATE);
    // A project whose charter was not read is not promised a start.
    expect(tip([])).toBe(FIRST_MATE);
    expect(line(plan(), "P1", { projects: [] })?.tip).toBe(
      "Ready; the First Mate starts them in their turn.",
    );
  });

  test("the words are shown when the line is pointed at", () => {
    const p = page().right("P1");
    expect(arg(p.part("-activate"), "tooltip")).toBe(
      "Ready; the First Mate starts them in their turn.",
    );
  });

  test("a press is one save of the item, and every Backlog Task inside says To do", async () => {
    const p = page(plan({}, { status: "done" })).right("P1");
    notifyCalls.length = 0;
    click(p.part("-activate"));
    await Bun.sleep(30);
    expect(calls).toEqual([["task", "activate", "P1", "--root", "C:/m"]]);
    const v = edit.planView(CTX.key, plan({}, { status: "done" }));
    expect(
      [T1, T2, "P1.SS1.SH1.T3"].map((id) => v.byId.get(id).status),
    ).toEqual(["todo", "done", "todo"]);
    expect(notifyCalls.map((n) => [n.title, n.body])).toEqual([
      ["2 Missions are ready", "The First Mate starts them in turn."],
    ]);
    p.right("P1");
    expect(arg(p.part("-activate"), "on_click")).toBeUndefined();
  });

  test("a save that fails is said, and the Task stays where it was", async () => {
    const items = plan();
    notifyCalls.length = 0;
    const why = await edit.saveActivate(
      CTX,
      items[3],
      [items[3]],
      async () => ({ ok: false, err: "cannot reach" }),
    );
    expect(why).toBeTruthy();
    const v = edit.planView(CTX.key, items);
    expect(v.byId.get(T1).status).toBe("backlog");
  });
});

// Task P33.SS1.SH2.T7.
describe("the same menu on a project's Tasks tab and the Tasks page", () => {
  const project = (more: Any = {}) => ({
    slug: "local:x",
    name: "x",
    path: "C:/m",
    fleet: "local",
    planItems: plan(),
    ...more,
  });
  let tasks: Any;
  let tabs = 0;
  beforeAll(async () => {
    tasks = await load("tasksview.js");
  });
  beforeEach(() => {
    sharedStore.delete("mp.taskPanel");
    sharedStore.delete("mp.planCmd");
  });

  /** One ticket's row as either page makes it, its menu and its keys. */
  function ticket(sd: Any = project(), id = T1) {
    const ns = `tk${tabs++}`;
    const ws = new Workspace();
    ws.reload = () => {};
    const p: Any = {
      ws,
      ns,
      draw: () => tasks.ticketMenu(ws, t, cx, sd, ns, plain(), id),
      right() {
        down(p.draw(), "right")[0](
          { button: "right", local_position: { x: 7, y: 8 } },
          cx,
        );
        return p;
      },
      part: (x: string) => byId(p.draw(), `mp-pe-${ns}-ctx${x}`),
      press(key: string) {
        p.draw();
        if (key === "escape") ws.navEsc();
        else ws.navKeys[key](cx);
        return p;
      },
    };
    return p;
  }
  const lineKeys = () =>
    linesOf(plan(), T1)
      .filter((x) => !x.sep)
      .map((x) => x.key);

  test("a right press has the lines the Plan tab has", () => {
    const p = ticket().right();
    for (const line of linesOf(plan(), T1).filter((x) => !x.sep))
      expect(texts(p.part(`-${line.key}`))).toContain(line.label);
    expect([U().ctx.x, U().ctx.y]).toEqual([7, 8]);
  });

  test("a priority and Start work are written in the ticket's own project", async () => {
    const other = project({ slug: "local:y", name: "y", path: "C:/other" });
    const p = ticket(other).right();
    click(p.part("-prio"));
    click(p.part("-prio-high"));
    await Bun.sleep(30);
    p.right();
    click(p.part("-start"));
    await Bun.sleep(30);
    expect(calls).toEqual([
      ["plan", "set", T1, "--priority", "high", "--root", "C:/other"],
      ["task", "authorize", T1, "--root", "C:/other"],
    ]);
  });

  test("Open opens the ticket's panel; Edit… opens its form on the Plan tab", () => {
    const p = ticket().right();
    click(p.part("-open"));
    expect(sharedStore.get("mp.taskPanel")).toMatchObject({
      slug: "local:x",
      id: T1,
    });
    expect(sharedStore.get("mp.planCmd")).toBeUndefined();
    p.right();
    click(p.part("-edit"));
    expect(sharedStore.get("mp.planCmd")).toMatchObject({
      id: T1,
      edit: true,
    });
  });

  test("Split… opens the dialog of that ticket", () => {
    openOverlayCalls.length = 0;
    const p = ticket().right();
    click(p.part("-split"));
    expect((openOverlayCalls.at(-1) as Any).props).toMatchObject({
      role: "ticketsplit",
      id: T1,
    });
  });

  test("of a machine that is offline every line but Open is greyed and says why", () => {
    const live = (globalThis as Any).__fvLive;
    const had = { here: live.here, state: live.state, pending: live.pending };
    try {
      Object.assign(live, {
        here: "pc",
        state: { phase: "live", liveAt: Date.now(), error: null },
        pending: false,
      });
      live.silent = {
        values: live.values,
        rev: live.values.rev,
        own: live.own,
        downAt: live.downAt,
        phase: "live",
        here: "pc",
        at: Date.now(),
        out: new Map([["mac", Date.now() - 1_200_000]]),
      };
      const p = ticket(project({ fleet: "mac" })).right();
      for (const key of lineKeys()) {
        const el = p.part(`-${key}`);
        if (key === "open") expect(arg(el, "on_click")).toBeDefined();
        else {
          expect(arg(el, "on_click")).toBeUndefined();
          expect(arg(el, "tooltip")).toContain("is offline");
        }
      }
    } finally {
      Object.assign(live, had);
      live.silent = undefined;
    }
  });

  test("the open menu takes the keys, and Esc closes it", () => {
    const p = ticket().right();
    p.press("down").press("escape");
    expect(p.part("")).toBeUndefined();
  });

  test("the Menu key and Shift+F10 open it on the keyboard's row, which has no keys of its own while it is open", () => {
    const p = ticket();
    const keys = () => tasks.ticketKeys(p.ws, cx, project(), p.ns, T1) as Any;
    expect(Object.keys(keys())).toEqual(["menu", "f10"]);
    keys().f10(cx);
    expect(U().ctx.byKey).toBe(true);
    expect(p.part("")).toBeDefined();
    expect(keys()).toEqual({});
  });

  // The app draws nothing of the page when a child is null; a hidden window showed that once "Saved" had gone.
  test("a ticket saved a while ago is drawn with no empty child", async () => {
    const p = ticket().right();
    click(p.part("-prio"));
    click(p.part("-prio-high"));
    await Bun.sleep(30);
    const real = Date.now;
    Date.now = () => real() + 60_000;
    try {
      expect(children(p.draw()).filter((x) => x == null)).toEqual([]);
    } finally {
      Date.now = real;
    }
  });

  test("the Tasks tab's line takes the right button; the agent's page draws it without", () => {
    const ws = new Workspace();
    const p = project();
    const x = { id: T1, title: "Title", status: "todo", priority: "normal" };
    ws.navClear({ is_focused: () => true, focus() {} });
    ws.navView = "t";
    ws.project = p;
    expect(down(ws.taskLine(t, x, { p, cx }), "right")).toHaveLength(1);
    expect(down(ws.taskLine(t, x), "right")).toHaveLength(0);
  });
});
