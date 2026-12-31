// Task P33.SS1.SH2.T6: the dialog that splits a Planet, drawn and driven through its elements: the pointer from the press to the
// release, the keys, its one call of `plan regroup`, its draft over a closed window, and a plan that changed while it was open.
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
import { parseRegroup } from "../src/plan-regroup.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetReadTextFileHandler,
  setExecHandler,
  setProps,
  setReadTextFileHandler,
  setRecordElements,
  setTerminalsList,
  writeTextFileCalls,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const GPUI: string = "gpui-base"; // a name only the app and the stand-in have, not the type check
const timers: Any[] = [];
const cx: Any = {
  notify() {},
  stop_propagation() {},
  spawn: (f: Any) => f(cx),
  focus_handle: () => ({ focus() {} }),
  timer: { after: (_ms: number, f: Any) => timers.push(f) },
};
const CTX = { key: "local|c:/s", name: "s", fleet: "local", root: "C:/s" };
const SHIP = "P1.SS1.SH1";
const T = (k: number) => `${SHIP}.T${k}`;
const LEVEL = ["epic", "feature", "sprint", "task"];
let items: Any[] = [];
const item = (id: string, title: string, more = {}) => ({
  id,
  level: LEVEL[id.split(".").length - 1],
  parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
  title,
  status: "backlog",
  ...more,
});
const plan = (more: Record<string, object> = {}) =>
  [
    item("P1", "Harbour"),
    item("P1.SS1", "Moorings"),
    item(SHIP, "First pier"),
    item(T(1), "Draw"),
    item(T(2), "Paint"),
    item(T(3), "Sweep"),
    item(T(4), "Light", { status: "done" }),
    item("P2", "Tea room", { detail: { closed_next: "P1" } }),
  ].map((x) => ({ ...x, ...more[x.id] }));
const calls: string[][] = [];
let answer = { code: 0, stdout: "", stderr: "" };
let ships: Any[] = [];
const boxes: Any[] = [];
let oldInput: Any;
let PlanetSplit: Any;
let drafts: Any;

beforeAll(async () => {
  const base = (await import(GPUI)) as Any;
  oldInput = base.InputState.new;
  base.InputState.new = (o: Any) => {
    let v = o.value ?? "";
    const on: Record<string, Any> = {};
    const box = {
      value: () => v,
      on: (e: string, f: Any) => {
        on[e] = f;
      },
      focus() {},
      type(x: string) {
        v = x;
        on.submit({}, cx);
      },
    };
    boxes.push(box);
    return box;
  };
  PlanetSplit = (await load("planetsplit.js")).PlanetSplit;
  drafts = (await load("drafts.js")).draftsStore();
  setReadTextFileHandler(async (path: string) =>
    path.endsWith("/.fleet/ledger/plan.json")
      ? JSON.stringify({ project: "s", items })
      : null,
  );
  setExecHandler(async (_c, args = []) => {
    if (args.includes("ship"))
      return { code: 0, stdout: JSON.stringify(ships), stderr: "" };
    const i = args.indexOf("regroup");
    if (i < 1) return { code: 1, stdout: "", stderr: "none" };
    calls.push(args.slice(i - 1));
    return answer;
  });
  setRecordElements(true);
});
afterAll(async () => {
  setRecordElements(false);
  setTerminalsList([]);
  resetReadTextFileHandler();
  ((await import(GPUI)) as Any).InputState.new = oldInput;
});
beforeEach(() => {
  items = plan();
  ships = [];
  calls.length = 0;
  boxes.length = 0;
  timers.length = 0;
  writeTextFileCalls.length = 0;
  setTerminalsList([]);
  answer = { code: 0, stdout: JSON.stringify({ made: [] }), stderr: "" };
  drafts.set(`planet-split|${CTX.key}|P1`, "");
});

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const last = (e: unknown, name: string) =>
  ops(e)
    .filter(([n]) => n === name)
    .at(-1)?.[1] as Any[] | undefined;
const arg = (e: unknown, name: string) => last(e, name)?.[0];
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
const all = (e: unknown): unknown[] => [
  e,
  ...children(e).flatMap((c) => (c && typeof c !== "string" ? all(c) : [])),
];
const texts = (e: unknown): string[] =>
  children(e).flatMap((c) => (typeof c === "string" ? [c] : c ? texts(c) : []));

const HEAD = 70;
const WIDE = 400;
const HIGH = 500;
async function open() {
  setProps({ role: "planetsplit", ctx: CTX, id: "P1", title: "Harbour" });
  const d = new PlanetSplit();
  let closed = false;
  d.close = () => {
    closed = true;
  };
  d.init(cx);
  await Bun.sleep(20);
  const root = () => d.render();
  const KEYS = { shift: false, control: false, alt: false, platform: false };
  /** A place in the window: columns stand side by side, each its head and its rows. */
  const move = (x: number, y: number, pressed_button?: string) => {
    const e = root();
    for (const el of all(e)) {
      const [f] = last(el, "on_window_mouse_move") ?? [];
      if (!f) continue;
      const [, kind, n] =
        /^fps-(head|rows)-(\d+)$/.exec(String(arg(el, "id"))) ?? [];
      const box = !kind
        ? { x: 0, y: 0, width: 2000, height: 900 }
        : {
            x: Number(n) * WIDE,
            y: kind === "head" ? 0 : HEAD,
            width: WIDE,
            height: kind === "head" ? HEAD : HIGH,
          };
      f(
        {
          position: { x, y },
          local_position: { x: x - box.x, y: y - box.y },
          bounds: box,
          modifiers: KEYS,
          pressed_button,
        },
        cx,
      );
    }
  };
  const up = () => (last(root(), "on_window_mouse_up") as Any)[1]({}, cx);
  const down = (id: string, mods = {}, at = { x: 0, y: 0 }) =>
    (last(byId(root(), `fps-row-${id}`), "on_mouse_down") as Any)[1](
      { button: "left", position: at, modifiers: { ...KEYS, ...mods } },
      cx,
    );
  const p = {
    d,
    closed: () => closed,
    root,
    has: (id: string) => Boolean(byId(root(), id)),
    says: (id: string) => texts(byId(root(), id)).join(" "),
    /** The titles in column `i`, top to bottom. */
    rows: (i: number) =>
      all(byId(root(), `fps-rows-${i}`))
        .filter((e) => /^fps-title-/.test(String(arg(e, "id"))))
        .flatMap(texts),
    async press(...ids: string[]) {
      for (const id of ids)
        (arg(byId(root(), id), "on_click") as Any)?.({}, cx);
      await Bun.sleep(20);
    },
    off: (id: string) => arg(byId(root(), id), "on_click") === undefined,
    choose(id: string, mods = {}) {
      down(id, mods);
      up();
    },
    /** Presses a row, and goes with the button held to a place in column `i`: `row` rows down, or its head. */
    carry(id: string, i: number, row: number | "head") {
      const y = row === "head" ? 20 : HEAD + row * 28;
      down(id, {}, { x: 50, y: 5 });
      move(i * WIDE + 60, y, "left");
      move(i * WIDE + 60, y, "left");
    },
    move,
    up,
    drag(id: string, i: number, row: number | "head") {
      p.carry(id, i, row);
      up();
    },
    async add(title: string) {
      await p.press("fps-add");
      boxes.at(-1).type(title);
    },
    key: (key: string, mods = {}) =>
      (arg(root(), "on_key_down") as Any)(
        { key, keystroke: key, modifiers: { ...KEYS, ...mods } },
        cx,
      ),
  };
  return p;
}
const NEW = ["Moorings", "First pier"];

describe("the dialog", () => {
  test("shows the Planet as one column, its finished tickets last", async () => {
    const p = await open();
    expect(p.rows(0)).toEqual([...NEW, "Draw", "Paint", "Sweep", "Light"]);
    expect(p.says("fps-head-0")).toContain(
      "1 Space Station · 1 Ship · 4 tickets (1 done)",
    );
    expect(p.has("fps-col-1")).toBe(false);
    expect(p.off("fps-save")).toBe(true);
    expect(p.off("fps-undo")).toBe(true);
  });

  test("says what can be dragged: of a Ship only tickets", async () => {
    const p = await open();
    const says = () => texts(p.root()).find((x) => x.startsWith("Drag "));
    expect(says()).toStartWith(
      "Drag tickets, Ships and Space Stations to the Planet they",
    );
    p.d.s.root = { ...p.d.s.root, level: "feature" };
    expect(says()).toStartWith("Drag tickets and Ships to the Space Station");
    p.d.s.root = { ...p.d.s.root, level: "sprint" };
    expect(says()).toStartWith("Drag tickets to the Ship they");
  });

  test("Add a Planet asks for a title, and an empty column stands beside it", async () => {
    const p = await open();
    await p.press("fps-add");
    boxes.at(-1).type("  ");
    expect(p.says("fps-name-err")).toBe("It needs a title");
    boxes.at(-1).type("Lighthouse");
    expect(p.says("fps-head-1")).toBe("New Planet 1 Lighthouse empty");
    expect(p.rows(1)).toEqual([]);
  });

  test("one ticket dragged there, three at once, a whole Ship; then Undo three times and Redo", async () => {
    const p = await open();
    await p.add("Lighthouse");
    p.drag(T(1), 1, 3);
    expect(p.rows(1)).toEqual([...NEW, "Draw"]);
    expect(p.says("fps-count")).toStartWith("1 change not saved");
    p.choose(T(2));
    p.choose(T(3), { platform: true });
    p.drag(T(2), 1, "head");
    expect(p.rows(1)).toEqual([...NEW, "Draw", "Paint", "Sweep"]);
    p.drag(SHIP, 1, 12);
    expect(p.rows(0)).toEqual(["Moorings"]);
    await p.press("fps-undo", "fps-undo", "fps-undo");
    expect(p.rows(1)).toEqual([]);
    await p.press("fps-redo");
    expect(p.rows(1)).toEqual([...NEW, "Draw"]);
    p.key("z", { platform: true });
    expect(p.rows(1)).toEqual([]);
    p.key("z", { platform: true, shift: true });
    expect(p.rows(1)).toEqual([...NEW, "Draw"]);
  });

  test("a ticket on a ticket: the cursor says no, the reason flies along, and nothing moves", async () => {
    const p = await open();
    p.carry(T(1), 0, 3.5);
    expect(last(p.root(), "cursor_no_drop")).toBeDefined();
    expect(p.says("fps-flying")).toBe("Draw A ticket goes into a Ship");
    // No tooltip of the row under the pointer covers it.
    const tip = () => last(byId(p.root(), `fps-title-${T(2)}`), "tooltip");
    expect(tip()).toBeUndefined();
    p.up();
    expect(tip()).toEqual(["Paint"]);
    expect(p.says("fps-count")).toBe("No changes");
    // Between two it lands.
    p.drag(T(1), 0, 3.9);
    expect(p.rows(0).slice(2, 4)).toEqual(["Paint", "Draw"]);
  });

  test("a press that does not go far is a choice, and a release elsewhere, or outside, moves nothing", async () => {
    const p = await open();
    p.choose(T(1));
    expect(p.says("fps-chosen")).toStartWith("1 chosen");
    // Again: it stays chosen, as in a list of files. Cmd takes it out.
    p.choose(T(1));
    expect(p.says("fps-chosen")).toStartWith("1 chosen");
    p.choose(T(1), { platform: true });
    expect(p.has("fps-chosen")).toBe(false);
    p.choose(T(1));
    p.choose(T(3), { shift: true });
    expect(p.says("fps-chosen")).toStartWith("3 chosen");
    p.carry(T(1), 4, 3);
    p.up();
    expect(p.says("fps-count")).toBe("No changes");
    // Let go outside the window: the next move has no button held.
    p.carry(T(1), 0, 1);
    p.move(10, 10);
    p.up();
    expect(p.says("fps-count")).toBe("No changes");
  });

  test("two chosen, the keyboard on the new column, Move here: by the button, and by its key", async () => {
    const p = await open();
    await p.add("Lighthouse");
    p.key("left");
    for (const k of ["down", "down", "down", "space", "down", "space"])
      p.key(k);
    expect(p.says("fps-chosen")).toStartWith("2 chosen");
    p.key("right");
    expect(p.has("fps-here-1")).toBe(true);
    p.key("m");
    expect(p.rows(1)).toEqual([...NEW, "Draw", "Paint"]);
    p.choose(T(3));
    await p.press("fps-here-1");
    expect(p.rows(1)).toEqual([...NEW, "Draw", "Paint", "Sweep"]);
  });

  test("the open tickets of a Ship alone", async () => {
    const p = await open();
    await p.add("Lighthouse");
    await p.press(`fps-open-${SHIP}`, "fps-here-1");
    expect(p.rows(0)).toEqual([...NEW, "Light"]);
  });

  test("a level folds", async () => {
    const p = await open();
    await p.press(`fps-fold-${SHIP}`);
    expect(p.rows(0)).toEqual(NEW);
  });

  test("a closed Planet brought in says so and takes nothing; untouched, its column can be taken away", async () => {
    const p = await open();
    await p.press("fps-bring", "fps-bring-P2");
    expect(p.says("fps-head-1")).toContain(
      "Closed for new Tasks: they go to P1",
    );
    p.carry(T(1), 1, 3);
    expect(p.says("fps-flying")).toContain("P2 is closed for new Tasks");
    p.up();
    expect(p.says("fps-count")).toBe("No changes");
    await p.press("fps-away-1");
    expect(p.has("fps-col-1")).toBe(false);
  });
});

async function moved() {
  const p = await open();
  await p.add("Lighthouse");
  p.drag(T(1), 1, 3);
  p.drag(T(2), 1, 3);
  return p;
}

describe("Save", () => {
  test("is one call, whose file the command takes, then it closes and keeps no draft", async () => {
    const p = await moved();
    await p.press("fps-save");
    expect(calls).toHaveLength(1);
    const [call = []] = calls;
    expect(call.slice(0, 2)).toEqual(["plan", "regroup"]);
    expect(call.slice(-2)).toEqual(["--root", "C:/s"]);
    const file = call[call.indexOf("--file") + 1];
    const sent = parseRegroup(
      writeTextFileCalls.find((x) => x.path === file)?.text ?? "",
    );
    expect(sent.new.map((x) => x.title)).toEqual(["Lighthouse", ...NEW]);
    expect(sent.moves.map((x) => x.id)).toEqual([T(1), T(2)]);
    expect(p.closed()).toBe(true);
    expect((await open()).has("fps-back")).toBe(false);
  });

  test("closed before it, the changes are offered again; Drop takes them away", async () => {
    await moved();
    const p = await open();
    expect(p.says("fps-back")).toStartWith("2 changes from before");
    expect(p.rows(1)).toEqual([...NEW, "Draw", "Paint"]);
    await p.press("fps-drop-old");
    expect(p.has("fps-col-1")).toBe(false);
    expect((await open()).has("fps-back")).toBe(false);
  });

  test("Cancel asks once", async () => {
    const p = await moved();
    await p.press("fps-cancel");
    expect(p.closed()).toBe(false);
    expect(p.says("fps-ask")).toBe("2 changes are not saved. Drop them?");
    await p.press("fps-stay");
    expect(p.rows(1)).toHaveLength(4);
    await p.press("fps-cancel", "fps-drop");
    expect(p.closed()).toBe(true);
    expect((await open()).has("fps-back")).toBe(false);
  });

  test("a moved ticket that changed meanwhile: nothing is written, its row is marked, the other changes stay", async () => {
    const p = await moved();
    items = plan({ [T(1)]: { status: "doing" } });
    await p.press("fps-save");
    expect(calls).toEqual([]);
    expect(p.says("fps-changed")).toContain(
      `${T(1)}: it is In Progress now, and was Backlog.`,
    );
    expect(p.has(`fps-why-${T(1)}`)).toBe(true);
    expect(p.off("fps-save")).toBe(true);
    await p.press("fps-read-again");
    expect(p.rows(1)).toEqual([...NEW, "Paint"]);
    expect(p.rows(0)).toContain("Draw");
    await p.press("fps-save");
    expect(calls).toHaveLength(1);
    expect(p.closed()).toBe(true);
  });

  test("one that changed between the last look and the save is marked by what the command says", async () => {
    const p = await moved();
    answer = {
      code: 1,
      stdout: "",
      stderr: `fleetctl plan: move 2 of 2, ${T(2)}: it changed since the file was made: it is doing now, and the file says backlog; read the plan again`,
    };
    await p.press("fps-save");
    expect(p.has(`fps-why-${T(2)}`)).toBe(true);
    expect(p.closed()).toBe(false);
  });

  test("any other refusal is said, and the changes are kept", async () => {
    const p = await moved();
    answer = { code: 1, stdout: "", stderr: "fleetctl plan: the disk is odd" };
    await p.press("fps-save");
    expect(p.says("fps-err")).toMatch(/^Not saved: the disk is odd/);
    expect(p.rows(1)).toHaveLength(4);
    expect(p.off("fps-save")).toBe(false);
  });
});

describe("what it says before Save", () => {
  test("an agent at work is marked, and its new Captain is named", async () => {
    const labels = { "fleet.task": T(1), "fleet.spacedock": "s" };
    setTerminalsList([{ address: "t1", state: "live", labels }]);
    ships = [{ sprint: SHIP, commanding_officer: { rank: "captain" } }];
    const p = await moved();
    expect(p.has(`fps-agent-${T(1)}`)).toBe(true);
    expect(p.has(`fps-agent-${T(2)}`)).toBe(false);
    expect(p.has(`fps-launched-${SHIP}`)).toBe(true);
    expect(p.says("fps-foot")).toContain(
      `The agent of ${T(1)} no longer answers to the Captain of ${SHIP}.`,
    );
  });

  test("only the rows on the screen are drawn, and a drag held at the foot scrolls on", async () => {
    items = [
      ...plan(),
      ...Array.from({ length: 300 }, (_, i) => item(T(i + 10), `More ${i}`)),
    ];
    const p = await open();
    (last(byId(p.root(), "fps-rows-0"), "on_size_change") as Any)[0](
      { width: WIDE, height: HIGH },
      cx,
    );
    expect(p.rows(0).length).toBeLessThan(22);
    p.carry(T(1), 0, 17.5);
    const was = p.rows(0)[0];
    for (let i = 0; i < 10; i++) timers.pop()?.(cx);
    expect(p.rows(0)[0]).not.toBe(was);
    p.up();
  });
});
