// Task P30.SS1.SH1.T62: the rules of editing, prioritising and ordering a plan from the two pages that show it
// (mods/fleet-view/planedit.js), and the panel both pages open an item in (planeditview.js).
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
import { countedPriority } from "../src/plan-order.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
let pe: Any;
let art: Any;
beforeAll(async () => {
  pe = await load("planedit.js");
  art = await load("artifacts.js");
});
beforeEach(() => pe.resetEditsForTest());

const CTX = { key: "local|c:/x", name: "x", fleet: "local", root: "C:/x" };
const ITEMS = [
  {
    id: "P1",
    level: "epic",
    parent: null,
    title: "Core",
    status: "doing",
    desc: "one\ntwo",
    priority: "high",
  },
  { id: "P2", level: "epic", parent: null, title: "Edge", desc: "" },
  { id: "P3", level: "epic", parent: null, title: "Last", desc: "" },
  { id: "P1.SS1", level: "feature", parent: "P1", title: "Dock", desc: "" },
];
const ids = (v: Any, parent = "") =>
  (v.kids.get(parent) ?? []).map((x: { id: string }) => x.id);
const item = (v: Any, id: string) => v.byId.get(id);
const with_ = (id: string, more: object) =>
  ITEMS.map((x) => (x.id === id ? { ...x, ...more } : x));

describe("order and priority", () => {
  test("siblings with an order come first by it, the others after them as the plan has them", () => {
    const v = pe.planView(null, with_("P3", { order: 1 }));
    expect(ids(v)).toEqual(["P3", "P1", "P2"]);
  });

  test("an item with no priority of its own shows its parent's, and the sort goes by what it shows", () => {
    const v = pe.planView(
      null,
      with_("P3", { priority: "urgent" }),
      "priority",
    );
    expect(ids(v)).toEqual(["P3", "P1", "P2"]);
    const p = pe.priorityOf(v.byId, item(v, "P1.SS1"));
    expect([p.value, p.from.id]).toEqual(["high", "P1"]);
    expect(pe.priorityOf(v.byId, item(v, "P2"))).toEqual({
      value: "normal",
      from: null,
    });
  });

  test("an item shows the most urgent of its own priority and those above it, as fleetctl counts it", () => {
    const plan = [
      { id: "P1", level: "epic", parent: null, priority: "urgent" },
      { id: "P1.SS1", level: "feature", parent: "P1", priority: "low" },
      { id: "T1", level: "task", parent: "P1.SS1", priority: "normal" },
      { id: "P2", level: "epic", parent: null, priority: "low" },
      { id: "T2", level: "task", parent: "P2", priority: "high" },
      { id: "T3", level: "task", parent: "P2", priority: "low" },
      { id: "T4", level: "task", parent: "P2" },
      { id: "P3", level: "epic", parent: null },
    ].map((x) => ({ title: x.id, status: "backlog", ...x }));
    const byId = new Map(plan.map((x) => [x.id, x]));
    const shown = plan.map((x) => {
      const p = pe.priorityOf(byId, x);
      return [x.id, p.value, p.from?.id ?? null];
    });
    expect(shown).toEqual([
      ["P1", "urgent", null],
      ["P1.SS1", "urgent", "P1"],
      ["T1", "urgent", "P1"],
      ["P2", "low", null],
      ["T2", "high", null],
      ["T3", "low", null],
      ["T4", "low", "P2"],
      ["P3", "normal", null],
    ]);
    // The command's own rule gives the same.
    const as = plan as unknown as PlanItem[];
    for (const [i, x] of as.entries()) {
      const c = countedPriority({ items: as } as unknown as Plan, x);
      expect([
        c.priority as string,
        c.from === x.id ? null : (c.from ?? null),
      ]).toEqual(shown[i]?.slice(1) as [string, string | null]);
    }
  });

  test("Move up, Move down and To top name the sibling fleetctl puts it by", () => {
    const l = ["a", "b", "c"];
    expect(pe.stepMove(l, "b", "up")).toEqual({
      ids: ["b", "a", "c"],
      how: ["--above", "a"],
    });
    expect(pe.stepMove(l, "b", "down")).toEqual({
      ids: ["a", "c", "b"],
      how: ["--below", "c"],
    });
    expect(pe.stepMove(l, "c", "top").how).toEqual(["--top"]);
    expect(pe.stepMove(l, "a", "up")).toBeNull();
    expect(pe.stepMove(l, "a", "top")).toBeNull();
    expect(pe.stepMove(l, "c", "down")).toBeNull();
  });

  test("a row dropped among its siblings lands before or after a sibling's whole open branch", () => {
    const rows = [
      { id: "P1", parent: null, depth: 0 },
      { id: "P1.SS1", parent: "P1", depth: 1 },
      { id: "P1.SS2", parent: "P1", depth: 1 },
      { id: "P2", parent: null, depth: 0 },
      { id: "P3", parent: null, depth: 0 },
    ];
    expect(pe.dropAt(rows, "P3", 0.2)).toEqual({ slot: 0, line: 0 });
    // The pointer over P1's last child: after all of P1, never inside it.
    expect(pe.dropAt(rows, "P3", 2.4)).toEqual({ slot: 1, line: 3 });
    expect(pe.dropAt(rows, "P1", 9)).toEqual({ slot: 3, line: 5 });
    // A Space Station moves among its own Planet's, however far the pointer goes.
    expect(pe.dropAt(rows, "P1.SS1", 9)).toEqual({ slot: 2, line: 3 });
    const l = ["P1", "P2", "P3"];
    expect(pe.slotMove(l, "P3", 1)).toEqual({
      ids: ["P1", "P3", "P2"],
      how: ["--above", "P2"],
    });
    expect(pe.slotMove(l, "P1", 3)).toEqual({
      ids: ["P2", "P3", "P1"],
      how: ["--below", "P3"],
    });
    expect(pe.slotMove(l, "P2", 1)).toBeNull();
    expect(pe.slotMove(l, "P2", 2)).toBeNull();
  });
});

describe("a change made here", () => {
  test("shows at once, goes to fleetctl with only what changed, and is told as saved", async () => {
    const sent: string[][] = [];
    let release = (_: unknown) => {};
    const done = pe.saveFields(
      CTX,
      ITEMS[0],
      { title: "New", desc: "a\n\nb" },
      (argv: string[]) => {
        sent.push(argv);
        return new Promise((r) => {
          release = r;
        });
      },
    );
    await Promise.resolve();
    expect(item(pe.planView(CTX.key, ITEMS), "P1").title).toBe("New");
    expect(pe.saveNote(CTX.key, "P1").state).toBe("saving");
    release({ ok: true });
    expect(await done).toBeNull();
    expect(sent).toEqual([
      [
        "plan",
        "set",
        "P1",
        "--title",
        "New",
        "--desc",
        "a\n\nb",
        "--root",
        "C:/x",
      ],
    ]);
    expect(pe.saveNote(CTX.key, "P1").state).toBe("saved");
  });

  test("an older copy never puts the old value back; a newer one wins", async () => {
    await pe.saveFields(CTX, ITEMS[0], { title: "New" }, async () => ({
      ok: true,
    }));
    for (let i = 0; i < 3; i++)
      expect(item(pe.planView(CTX.key, ITEMS), "P1").title).toBe("New");
    // Someone changed it again since: that is what shows.
    const newer = with_("P1", { title: "Newer" });
    expect(item(pe.planView(CTX.key, newer), "P1").title).toBe("Newer");
    expect(item(pe.planView(CTX.key, newer), "P1").title).toBe("Newer");
  });

  test("a second change before the copy has the first still shows, and the copy's old value stays out", async () => {
    const ok = async () => ({ ok: true });
    await pe.saveFields(CTX, ITEMS[0], { title: "Two" }, ok);
    const drawn = item(pe.planView(CTX.key, ITEMS), "P1");
    await pe.saveFields(CTX, drawn, { title: "Three" }, ok);
    expect(item(pe.planView(CTX.key, ITEMS), "P1").title).toBe("Three");
  });

  test("one that is not saved is taken back, with the reason in plain words", async () => {
    const why = await pe.saveFields(
      CTX,
      ITEMS[0],
      { priority: "urgent" },
      async () => ({ ok: false, err: "machine mac is unreachable" }),
      { where: "Mac" },
    );
    expect(why).toBe("Mac cannot be reached now.");
    expect(item(pe.planView(CTX.key, ITEMS), "P1").priority).toBe("high");
    expect(pe.saveNote(CTX.key, "P1")).toMatchObject({ state: "failed", why });
  });

  test("a short row that says nothing of the details keeps the ones just saved", async () => {
    await pe.saveFields(CTX, ITEMS[0], { desc: "new" }, async () => ({
      ok: true,
    }));
    const short = ITEMS.map(({ desc: _d, ...x }) => x);
    expect(item(pe.planView(CTX.key, short), "P1").desc).toBe("new");
    expect(pe.isShort(short)).toBe(true);
    expect(pe.isShort(ITEMS)).toBe(false);
  });

  test("moves go one after another and hold against the older order", async () => {
    const sent: string[] = [];
    const send = async (argv: string[]) => {
      sent.push(argv.slice(2, 5).join(" "));
      return { ok: true };
    };
    const l = ["P1", "P2", "P3"];
    const a = pe.saveOrder(CTX, ITEMS[2], pe.stepMove(l, "P3", "up"), l, send);
    expect(ids(pe.planView(CTX.key, ITEMS))).toEqual(["P1", "P3", "P2"]);
    const m = ["P1", "P3", "P2"];
    const b = pe.saveOrder(CTX, ITEMS[2], pe.stepMove(m, "P3", "up"), m, send);
    await Promise.all([a, b]);
    expect(sent).toEqual(["P3 --above P2", "P3 --above P1"]);
    expect(ids(pe.planView(CTX.key, ITEMS))).toEqual(["P3", "P1", "P2"]);
    // The plan's copy has it now; a later order from elsewhere is then the plan's.
    const now = with_("P3", { order: -1 });
    expect(ids(pe.planView(CTX.key, now))).toEqual(["P3", "P1", "P2"]);
    expect(ids(pe.planView(CTX.key, with_("P2", { order: -1 })))).toEqual([
      "P2",
      "P1",
      "P3",
    ]);
  });

  test("a move that is refused puts the row back", async () => {
    const l = ["P1", "P2", "P3"];
    const why = await pe.saveOrder(
      CTX,
      ITEMS[2],
      pe.stepMove(l, "P3", "top"),
      l,
      async () => ({ ok: false, err: "fleetctl plan: unknown verb move" }),
    );
    expect(why).toContain("too old");
    expect(ids(pe.planView(CTX.key, ITEMS))).toEqual(l);
  });

  test("why it was not saved names what is wrong, from fleetctl's own words", () => {
    const why = (e: string) => pe.whyNot(e, "Mac");
    // A crash's trace names withLedgerLock: that is no other change being written.
    expect(
      why("EISDIR: illegal operation on a directory, read at withLedgerLock"),
    ).toBe("the plan's file on Mac cannot be read or written now.");
    expect(
      why("fleetctl plan set: timed out waiting for the ledger lock: x.json"),
    ).toStartWith("another change to the plan is being written");
    expect(
      why("fleetctl plan set: C:/x/plan.json is not a valid plan"),
    ).toStartWith("the plan on Mac is damaged");
    for (const e of [
      "fleetctl plan set: not inside a git repository: C:/x",
      "fleetctl plan set: not a folder: C:/x",
      "fleetctl plan set: C:/x is not commissioned (no .fleet/)",
    ])
      expect(why(e)).toBe("the plan cannot be found on Mac.");
    expect(why("ssh: connect to host: timed out")).toContain("did not answer");
    expect(why("")).toBe("fleetctl gave no reason.");
  });

  test("a priority taken off is sent as none", () => {
    expect(pe.setCall(CTX, "P1.SS1", { priority: "" })).toEqual([
      "plan",
      "set",
      "P1.SS1",
      "--priority",
      "none",
      "--root",
      "C:/x",
    ]);
  });
});

describe("a plan that goes away while it is open", () => {
  test("stays as it last was, and says so, until it is back or Refresh takes what is there", () => {
    expect(pe.heldPlan("k", ITEMS)).toEqual({ items: ITEMS, gone: false });
    expect(pe.heldPlan("k", [])).toEqual({ items: ITEMS, gone: true });
    expect(pe.heldPlan("k", ITEMS.slice(1)).gone).toBe(false);
    expect(pe.heldPlan("other", [])).toEqual({ items: [], gone: false });
    pe.forgetPlan("k");
    expect(pe.heldPlan("k", [])).toEqual({ items: [], gone: false });
  });
});

describe("an edit being typed", () => {
  test("is kept whole, and a save sends only what differs from what the edit began with", () => {
    const base = { title: "Core", desc: "one", priority: "" };
    const d = { title: "Core ", desc: "one\ntwo", priority: "", base };
    expect(pe.unpackDraft(pe.packDraft(d))).toEqual(d);
    expect(pe.changesOf(d)).toEqual({ desc: "one\ntwo" });
    expect(pe.changesOf({ ...d, desc: "" })).toEqual({ desc: "" });
    expect(pe.unpackDraft("")).toBeNull();
    expect(pe.unpackDraft("{")).toBeNull();
  });
});

describe("the panel", () => {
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
    children(e).flatMap((c) =>
      typeof c === "string" ? [c] : c ? texts(c) : [],
    );
  const cx: Any = {
    notify() {},
    stop_propagation() {},
    spawn: (f: Any) => f(cx),
  };
  // The app refuses to draw a size that is not one ("expected a number, got nil"); the stand-in elements take anything.
  const badSizes = (e: unknown): string[] => [
    ...ops(e)
      .filter(
        ([n, a]) =>
          /^(w|h|size|gap|p[xytblr]?|m[xytblr]?|rounded|text_size|min_w|max_w)$/.test(
            n,
          ) &&
          (a[0] === undefined || a[0] === null || Number.isNaN(a[0])),
      )
      .map(([n]) => `${String(arg(e, "id"))}.${n}`),
    ...children(e).flatMap((c) =>
      c && typeof c !== "string" ? badSizes(c) : [],
    ),
  ];
  const click = (e: unknown) => (arg(e, "on_click") as Any)(null, cx);
  const t = new Proxy({}, { get: () => "#000000" });
  beforeAll(() => setRecordElements(true));
  afterAll(() => setRecordElements(false));

  test("a Planet, a Space Station and the rest open with their full details, line by line, and Edit", () => {
    const ns = "t62";
    let tree = art.planTree(t, ITEMS, ns, null, { ctx: CTX });
    click(byId(tree, `mp-pt-${ns}-P1`));
    tree = art.planTree(t, ITEMS, ns, null, { ctx: CTX });
    expect(badSizes(tree)).toEqual([]);
    const words = texts(byId(tree, `mp-pt-${ns}-detail`));
    for (const w of ["Planet P1", "Core", "one", "two", "Edit", "Move down"])
      expect(words).toContain(w);
    click(byId(tree, `mp-pt-${ns}-P1.SS1`));
    tree = art.planTree(t, ITEMS, ns, null, { ctx: CTX });
    expect(texts(byId(tree, `mp-pt-${ns}-detail`))).toContain(
      "Space Station P1.SS1",
    );
    click(byId(tree, `mp-pe-${ns}-edit`));
    tree = art.planTree(t, ITEMS, ns, null, { ctx: CTX });
    expect(byId(tree, `mp-pe-${ns}-form`)).toBeDefined();
    expect(badSizes(tree)).toEqual([]);
    expect(texts(byId(tree, `mp-pe-${ns}-form`))).toContain(
      "Same as P1 (High)",
    );
  });

  test("a Task's details stand once, not again as what it requires", () => {
    const ns = "t62d";
    const items = [
      { id: "T9", level: "task", parent: null, title: "Paint", desc: "Blue." },
    ];
    click(
      byId(art.planTree(t, items, ns, null, { ctx: CTX }), `mp-pt-${ns}-T9`),
    );
    const tree = art.planTree(t, items, ns, null, { ctx: CTX });
    const words = texts(byId(tree, `mp-pt-${ns}-detail`));
    expect(words).toContain("Blue.");
    expect(words).not.toContain("What it requires");
  });

  test("an item whose own priority is less urgent says where the one it shows comes from; Edit is on its own", () => {
    const ns = "t62p";
    const items = [
      {
        id: "P9",
        level: "epic",
        parent: null,
        title: "Up",
        priority: "urgent",
      },
      {
        id: "T9",
        level: "task",
        parent: "P9",
        title: "Paint",
        desc: "Blue.",
        priority: "normal",
      },
    ];
    const draw = () => art.planTree(t, items, ns, null, { ctx: CTX });
    click(byId(draw(), `mp-pt-${ns}-T9`));
    let tree = draw();
    expect(texts(byId(tree, `mp-pe-${ns}-panel-prio-T9`))).toContain("Urgent");
    expect(texts(byId(tree, `mp-pe-${ns}-prio-from`))).toContain(
      "from its Planet P9; its own is Normal",
    );
    click(byId(tree, `mp-pe-${ns}-edit`));
    tree = draw();
    expect(texts(byId(tree, `mp-pe-${ns}-form-prio-over`))).toContain(
      "It shows and counts as Urgent, from its Planet P9.",
    );
    expect(badSizes(tree)).toEqual([]);
  });

  test("a report's breakdown opens, says why it cannot be changed, and has no Edit", () => {
    const ns = "t62r";
    const o = { why: "This breakdown belongs to a report." };
    click(byId(art.planTree(t, ITEMS, ns, null, o), `mp-pt-${ns}-P1`));
    const tree = art.planTree(t, ITEMS, ns, null, o);
    expect(texts(tree)).toContain(o.why);
    expect(byId(tree, `mp-pe-${ns}-edit`)).toBeUndefined();
  });
});

describe("open above done", () => {
  const mk = (id: string, status: string, priority: string, order: number) =>
    ({
      id,
      level: "epic",
      parent: null,
      title: id,
      status,
      priority,
      order,
    }) as Any;
  const items = [
    mk("P1", "done", "urgent", 1),
    mk("P2", "todo", "low", 2),
    mk("P3", "done", "high", 3),
    mk("P4", "doing", "medium", 4),
  ];
  test("in My order and in Priority, open stand first and each half keeps its order", () => {
    const ids = (s: string) =>
      pe
        .planView(null, items, s)
        .kids.get("")
        .map((x: Any) => x.id);
    expect(ids("mine")).toEqual(["P2", "P4", "P1", "P3"]);
    expect(ids("priority")).toEqual(["P4", "P2", "P1", "P3"]);
  });
});
