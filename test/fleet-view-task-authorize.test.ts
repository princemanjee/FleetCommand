// Task P30.SS1.SH1.T109: the Start work button of an item's panel, what the panel says after the press, Take back, and the
// mark on the row. The presses go through the drawn elements, as the window's do.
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
let Workspace: Any;
const calls: string[][] = [];
let answer = { code: 0, stdout: "", stderr: "" };
const cx: Any = {
  notify() {},
  stop_propagation() {},
  spawn: (f: Any) => f(cx),
  timer: { after: (_ms: number, f: Any) => f(cx) },
};

beforeAll(async () => {
  pe = await load("planedit.js");
  art = await load("artifacts.js");
  Workspace = (await load("workspace.js")).Workspace;
  setExecHandler(async (_c, args = []) => {
    const i = args.indexOf("authorize");
    if (i < 0) return { code: 1, stdout: "", stderr: "none" };
    calls.push(args.slice(i - 1));
    return answer;
  });
  setRecordElements(true);
});
afterAll(() => setRecordElements(false));
beforeEach(() => {
  pe.resetEditsForTest();
  calls.length = 0;
  answer = { code: 0, stdout: "", stderr: "" };
  sharedStore.set("mp.view", { kind: "artifacts" });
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
const t = new Proxy({}, { get: () => "#000000" });
const CTX = { key: "local|c:/x", name: "x", fleet: "local", root: "C:/x" };

const NOW = () => new Date().toISOString();
const task = (n: number, more = {}) => ({
  id: `P1.SS1.SH1.T${n}`,
  level: "task",
  parent: "P1.SS1.SH1",
  title: `Task ${n}`,
  status: "todo",
  desc: "",
  after: [],
  ...more,
});
const above = [
  { id: "P1", level: "epic", parent: null, title: "Planet", desc: "" },
  { id: "P1.SS1", level: "feature", parent: "P1", title: "Dock", desc: "" },
  {
    id: "P1.SS1.SH1",
    level: "sprint",
    parent: "P1.SS1",
    title: "Ship",
    desc: "",
  },
];
let n = 0;
function page(tasks: Any[], sel: string) {
  const ns = `au${n++}`;
  const items = [...above, ...tasks];
  const ws = new Workspace();
  ws.reload = () => {};
  ws.width = 1600;
  (globalThis as Any).__fvArt.pick[ns] = sel;
  (globalThis as Any).__fvArt.open[ns] = Object.fromEntries(
    items.map((x) => [x.id, true]),
  );
  let tree: unknown;
  const draw = () => {
    ws.navView = "t";
    ws.side = null;
    ws.sideW = 0;
    ws.navClear({ is_focused: () => true, focus() {} });
    tree = art.planTree(t, items, ns, null, {
      host: ws,
      ctx: CTX,
      refresh() {},
      cx,
    });
  };
  return {
    part: (id: string) => {
      draw();
      return byId(ws.side, `mp-pe-${ns}-${id}`);
    },
    press(id: string) {
      (arg(this.part(id), "on_click") as Any)(null, cx);
      return Bun.sleep(20);
    },
    said() {
      return texts(this.part("auth")).join(" ");
    },
    mark: (id: string) => {
      draw();
      return byId(tree, `mp-pe-${ns}-auth-mark-${id}`);
    },
  };
}
const T1 = "P1.SS1.SH1.T1";

describe("the Start work button", () => {
  test("one press authorizes the Task; the panel says so at once, with Take back and a mark on the row", async () => {
    const p = page([task(1)], T1);
    expect(texts(p.part("start"))).toEqual(["Start work"]);
    expect(p.part("auth")).toBeUndefined();
    await p.press("start");
    expect(calls).toEqual([["task", "authorize", T1, "--root", "C:/x"]]);
    expect(p.part("start")).toBeUndefined();
    expect(p.said()).toMatch(/^Authorized \d\d:\d\d · Starting Take back$/);
    expect(p.mark(T1)).toBeDefined();
    await p.press("take-back");
    expect(calls[1]).toEqual([
      "task",
      "authorize",
      T1,
      "--off",
      "--root",
      "C:/x",
    ]);
    expect(p.part("auth")).toBeUndefined();
    expect(p.mark(T1)).toBeUndefined();
    expect(texts(p.part("start"))).toEqual(["Start work"]);
  });

  test("on a Ship, a Space Station and a Planet it says how many Tasks it covers", async () => {
    const tasks = [
      task(1),
      task(2, { status: "backlog" }),
      task(3),
      task(4, { status: "done" }),
      task(5, { status: "doing" }),
      task(6, { held: "open" }),
    ];
    for (const id of ["P1", "P1.SS1", "P1.SS1.SH1"])
      expect(texts(page(tasks, id).part("start"))).toEqual([
        "Start work on 3 Missions",
      ]);
    const p = page(tasks, "P1.SS1.SH1");
    await p.press("start");
    expect(calls[0]?.slice(1, 3)).toEqual(["authorize", "P1.SS1.SH1"]);
    expect(p.part("start")).toBeUndefined();
    expect(p.said()).toMatch(
      /^Authorized \d\d:\d\d · 3 Missions: 3 starting Take back$/,
    );
    for (const i of [1, 2, 3]) expect(p.mark(`P1.SS1.SH1.T${i}`)).toBeDefined();
    expect(p.mark("P1.SS1.SH1.T5")).toBeUndefined();
  });

  const step = {
    id: `${T1}.TG1`,
    level: "item",
    parent: T1,
    title: "s",
    status: "backlog",
    desc: "",
  };

  test("a done Task, one at work, a decision and a REA task have none, nor has a Target of theirs or a done Target", () => {
    for (const more of [
      { status: "done" },
      { status: "doing" },
      { status: "review" },
      { held: "open" },
      { kind: "rea" },
    ]) {
      expect(page([task(1, more)], T1).part("start")).toBeUndefined();
      const its = page([task(1, more), step], step.id);
      expect(its.part("start")).toBeUndefined();
    }
    const done = page([task(1), { ...step, status: "done" }], step.id);
    expect(done.part("start")).toBeUndefined();
  });

  test("on a Target it starts its Task, and says that Task's line with Take back", async () => {
    const p = page([task(1), step], step.id);
    expect(texts(p.part("start"))).toEqual(["Start work"]);
    expect(arg(p.part("start"), "tooltip")).toBe("Starts its Mission Task 1");
    await p.press("start");
    expect(calls[0]?.slice(1, 3)).toEqual(["authorize", step.id]);
    expect(p.part("start")).toBeUndefined();
    expect(p.said()).toMatch(/^Authorized \d\d:\d\d · Starting Take back$/);
    expect(p.mark(T1)).toBeDefined();
    await p.press("take-back");
    expect(calls[1]?.slice(1, 4)).toEqual(["authorize", step.id, "--off"]);
    expect(texts(p.part("start"))).toEqual(["Start work"]);
  });

  test("a press that is not saved is said, and the button is back", async () => {
    answer = { code: 1, stdout: "", stderr: "fleetctl task: no such item: x" };
    const p = page([task(1)], T1);
    await p.press("start");
    expect(texts(p.part("start"))).toEqual(["Start work"]);
    expect(p.part("auth")).toBeUndefined();
    expect(texts(p.part("panel")).join(" ")).toContain(
      "Authorization not saved: it is no longer in the plan.",
    );
  });
});

describe("what the panel says of an authorized Task", () => {
  const said = (more: Any, others: Any[] = []) =>
    page([task(1, more), ...others], T1).said();

  test("it waits for a Task by name before the Director says so", () => {
    expect(
      said({ authorized: { at: NOW() }, after: ["P1.SS1.SH1.T2"] }, [task(2)]),
    ).toContain('Waits for P1.SS1.SH1.T2 "Task 2"');
  });

  test("the Director's reason, once it gave one", () => {
    expect(
      said({ authorized: { at: NOW(), waits: "room for an agent" } }),
    ).toContain("Waits for room for an agent");
  });

  test("Working once an agent has it, and nothing to take back", () => {
    const p = page(
      [task(1, { status: "doing", authorized: { at: NOW() } })],
      T1,
    );
    expect(p.said()).toMatch(/^Authorized \d\d:\d\d · Working$/);
    expect(p.part("take-back")).toBeUndefined();
    expect(p.mark(T1)).toBeUndefined();
  });

  test("never Starting for long: with no word from the Director it says that", () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    expect(said({ authorized: { at } })).toContain(
      "Waits for the Director, which has not started it yet",
    );
  });

  test("one of another day has its date, and one taken back says nothing", () => {
    expect(
      said({ authorized: { at: "2026-01-05T12:00:00Z", waits: "x" } }),
    ).toMatch(/^Authorized 5 Jan \d\d:\d\d/);
    const p = page([task(1, { authorized: { at: NOW(), off: true } })], T1);
    expect(p.part("auth")).toBeUndefined();
    expect(p.part("start")).toBeDefined();
  });

  test("a Ship says how its authorized Tasks stand, and offers the rest", () => {
    const at = NOW();
    const p = page(
      [
        task(1, { status: "doing", authorized: { at } }),
        task(2, { authorized: { at, waits: "room for an agent" } }),
        task(3, { status: "done", authorized: { at } }),
        task(4),
      ],
      "P1.SS1.SH1",
    );
    expect(p.said()).toMatch(
      /· 2 Missions: 1 working, 1 waiting P1\.SS1\.SH1\.T2: Waits for room for an agent Take back$/,
    );
    expect(texts(p.part("start"))).toEqual(["Start work on 1 Mission"]);
  });
});

test("while an authorized Task has not started, the open plan is read again soon and its newer copy is drawn", async () => {
  const view = await load("planeditview.js");
  const ctx = { ...CTX, key: "local|c:/follow", root: "C:/follow" };
  const timers: number[] = [];
  const c = {
    ...cx,
    spawn() {},
    timer: { after: (ms: number) => timers.push(ms) },
  };
  const plain = [task(1)];
  expect(view.followAuthorized(ctx, plain, 1, c)).toBe(plain);
  expect(timers).toEqual([]);
  const waiting = [task(1, { authorized: { at: NOW() } })];
  view.followAuthorized(ctx, waiting, 1, c);
  view.followAuthorized(ctx, waiting, 1, c);
  expect(timers).toEqual([view.FOLLOW_MS]);
  const items = [task(1, { status: "doing", authorized: { at: NOW() } })];
  await pe.readFull(ctx.key, async () => ({ items }), { force: true });
  expect(view.followAuthorized(ctx, waiting, 1, c)).toBe(items);
  const later = Date.now() + 1000;
  expect(view.followAuthorized(ctx, waiting, later, c)).toBe(waiting);
});

test("a copy of the plan that has a newer mark wins over the one drawn here", async () => {
  const view = (x: Any) => pe.planView(CTX.key, [x]).byId.get(T1).authorized;
  const send = async () => ({ ok: true });
  const old = task(1);
  await pe.saveAuthorized(CTX, old, [old], true, send);
  expect(view(old).at).toBeDefined();
  const mark = { at: "2026-12-26T10:00:00Z", waits: "room for an agent" };
  expect(view(task(1, { authorized: mark }))).toEqual(mark);
});
