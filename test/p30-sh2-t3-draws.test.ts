// Task P30.SS2.SH2.T3: the plan's rows, the Artifacts Map and the chat make only what is near the part on screen, and the page
// stays as long, with every line at its place.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  keepModState,
  type RecordedElement,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const GPUI: string = "gpui-kit"; // a name only the app and the stand-in have, not the type check
const t: Any = new Proxy({}, { get: () => "#123456" });
let edit: Any;
let art: Any;
let chat: Any;
let kit: Any;
let map: Any;

beforeAll(async () => {
  edit = await load("planeditview.js");
  art = await load("artifacts.js");
  chat = await load("chat.js");
  map = await load("mapview.js");
  kit = await import(GPUI);
});
// Where the files of one run share the mod's modules (seen on Windows), these are the same objects for all of them: each
// test starts from their start values, set in place, and puts back what it found.
let restore = () => {};
beforeEach(() => {
  restore = keepModState();
  const G = globalThis as Any;
  Object.assign(G.__fvMap, {
    ...{ pos: {}, more: {}, sel: null, kb: null, filter: null, W: 0, H: 0 },
    ...{ pan: { x: 0, y: 0 }, zoom: 1, blkTop: 0, blkTasks: 0 },
  });
  Object.assign(G.__fvArt, { sel: null, tab: "plan", body: {}, open: {} });
  G.__fvPlanEditUi.forms.clear();
  G.__fvPlanEditUi.dropped.clear();
  Object.assign(G.__fvPlanEditUi, { menu: null, drag: null, dragged: 0 });
  G.__fvPlanLabels.clear();
  setRecordElements(true);
});
afterEach(() => {
  setRecordElements(false);
  restore();
});

const ops = (el: Any): Any[] => (el as RecordedElement)?.__ops ?? [];
const arg = (el: Any, op: string) => ops(el).find(([o]) => o === op)?.[1]?.[0];
const children = (el: Any): Any[] =>
  ops(el).flatMap(([op, a]) =>
    op === "child" ? [a[0]] : op === "children" ? a[0] : [],
  );
const all = (el: Any): Any[] => [el, ...children(el).flatMap(all)];
const ids = (el: Any): string[] =>
  all(el)
    .map((x) => arg(x, "id"))
    .filter((x) => typeof x === "string");

/** A page 900 high whose reader stands `top` down. */
const page = (top: number, over: Any = {}) => ({
  nav: [] as string[],
  bandFollowed: true,
  pageBand: () => ({ top, bottom: top + 900 }),
  navMark(el: Any, item: Any) {
    this.nav.push(item.key);
    return el;
  },
  navPush(item: Any) {
    this.nav.push(item.key);
  },
  contentW: () => 1200,
  ...over,
});
const planet = { id: "P1", parent: null, level: "epic", title: "Harbour" };
const plan = (n: number) => [
  planet,
  ...Array.from({ length: n }, (_, i) => ({
    id: `P1.T${i + 1}`,
    parent: "P1",
    level: "task",
    title: `Pier ${i + 1}`,
    status: "todo",
  })),
];

describe("the plan's rows", () => {
  const rowsBox = (host: Any, ns: string) =>
    all(art.planTree(t, plan(120), ns, null, { host })).find(
      (x) => arg(x, "id") === `mp-pe-${ns}-rows`,
    );
  const drawn = (box: Any, ns: string) =>
    ids(box).filter((id) => new RegExp(`^mp-pt-${ns}-P1(\\.T\\d+)?$`).test(id));

  test("are made near the part on screen, and the box keeps the height of all", () => {
    for (const [ns, top] of [
      ["t3a", 0],
      ["t3b", 1500],
      ["t3c", 9000],
    ] as [string, number][]) {
      const box = rowsBox(page(top), ns);
      const made = drawn(box, ns).length;
      const rooms = children(box).filter((x) =>
        String(arg(x, "id")).startsWith(`mp-pe-${ns}-room-`),
      );
      expect(made).toBeLessThan(75);
      const high = rooms.reduce((n, r) => n + arg(r, "h"), 0);
      // A tree row is two lines of text high (T.h.rowTall).
      expect(high + made * 40).toBe(121 * 40);
    }
    const here = drawn(rowsBox(page(1500), "t3d"), "t3d");
    // Row 60 stands about 1,790 down: on screen. The first and the last are not.
    expect(here).toContain("mp-pt-t3d-P1.T60");
    expect(here).not.toContain("mp-pt-t3d-P1");
    expect(here).not.toContain("mp-pt-t3d-P1.T120");
  });

  test("are all known to the keyboard, in their order", () => {
    const host = page(1500);
    rowsBox(host, "t3e");
    expect(host.nav).toEqual(plan(120).map((x) => `t3e:${x.id}`));
  });

  test("are all made on a page that cannot say where it stands, or would not draw again", () => {
    for (const [ns, over] of [
      ["t3f", { pageBand: () => null }],
      ["t3g", { bandFollowed: undefined }],
    ] as [string, Any][])
      expect(drawn(rowsBox(page(0, over), ns), ns)).toHaveLength(121);
  });

  test("tell the page where they were drawn, so it draws again once the reader is elsewhere", () => {
    const host: Any = page(700);
    expect(edit.drawnPart(host)).toEqual({
      top: 700 - edit.MORE_PX,
      bottom: 1600 + edit.MORE_PX,
    });
    expect(host.bandDrawn).toBe(700);
  });
});

test("the Artifacts Map makes the Planets near the part on screen, in a sky as high as before", () => {
  const many = Array.from({ length: 12 }, (_, i) => [
    { ...planet, id: `P${i + 1}` },
    {
      id: `P${i + 1}.T1`,
      parent: `P${i + 1}`,
      level: "task",
      title: "Pier",
      status: "blocked",
    },
  ]).flat();
  // 400 px wide: one Planet a row.
  const map = (host: Any) =>
    art.planMap(t, many, "t3m", null, 400, null, { host });
  const planets = (el: Any) => ids(el).filter((id) => /^mp-pm-t3m-p-/.test(id));
  const heights = (el: Any) =>
    all(el)
      .map((x) => arg(x, "h"))
      .filter((h) => h >= 12 * 520);
  const some = map(page(2300));
  const whole = map({ contentW: () => 400 });
  expect(planets(whole)).toHaveLength(12);
  expect(planets(some)).toEqual([
    "mp-pm-t3m-p-P4",
    "mp-pm-t3m-p-P5",
    "mp-pm-t3m-p-P6",
    "mp-pm-t3m-p-P7",
  ]);
  expect(heights(some)).toEqual(heights(whole));
  expect(heights(some).length).toBeGreaterThan(0);
});

describe("the chat's lines", () => {
  const lines = Array.from({ length: 80 }, (_, i) => ({
    id: `m${i}`,
    ts: `2026-12-28T10:${String(i % 60).padStart(2, "0")}:00Z`,
    type: "message",
    text: `line ${i}`,
  }));
  const none = () => false;
  const known = (h: number) => {
    const m = new Map<string, number>();
    const r = chat.lineRooms(lines, m, { y: 0, seen: 900 }, false, none);
    for (const k of r.keys) m.set(k, h);
    return m;
  };
  const made = (r: Any): number[] =>
    r.rooms.flatMap((h: number | null, i: number) => (h == null ? [i] : []));

  test("are made near the reader, with a room of its own height for each other one", () => {
    const at = { y: 3000, seen: 900 };
    const r = chat.lineRooms(lines, known(100), at, false, none);
    expect(made(r)[0]).toBe(24);
    expect(made(r).at(-1)).toBe(44);
    expect(r.rooms).toHaveLength(80);
    expect(r.rooms.filter((h: number | null) => h === 100)).toHaveLength(59);
    expect(r.more).toBe(false);
  });

  test("at the end the newest come first, and the others are learned a few at a time", () => {
    const heights = new Map<string, number>();
    let draws = 0;
    let r: Any;
    do {
      r = chat.lineRooms(lines, heights, { y: 0, seen: 900 }, true, none);
      expect(made(r).at(-1)).toBe(79);
      expect(made(r).length).toBeLessThan(40);
      for (const i of made(r)) heights.set(r.keys[i], 90);
      draws++;
    } while (r.more && draws < 20);
    expect(heights.size).toBe(80);
    expect(draws).toBeLessThan(8);
  });

  test("a line never drawn is drawn for a reader who scrolled up: its height is not guessed under them", () => {
    const at = { y: 3000, seen: 900 };
    const r = chat.lineRooms(lines, new Map(), at, false, none);
    expect(made(r)).toHaveLength(80);
  });

  test("one that is selected stays, wherever it is", () => {
    const keep = (_e: Any, i: number) => i === 3;
    const at = { y: 0, seen: 900 };
    const r = chat.lineRooms(lines, known(100), at, true, keep);
    expect(made(r)[0]).toBe(3);
  });

  test("a chat that is not looked after draws them all", () => {
    const self: Any = { item: (_t: Any, e: Any) => e.id };
    const els = chat.Chat.prototype.lineEls.call(
      self,
      t,
      {},
      lines,
      (x: Any) => x,
    );
    expect(els).toEqual(lines.map((e) => e.id));
  });

  test("are drawn with rooms among them, each at its own place in the list", () => {
    let asked = 0;
    const self: Any = {
      linesFollowed: true,
      item: (_t: Any, _e: Any, i: number) => kit.div().id(`mp-c-${i}`),
      scroll: {
        offset: () => ({ x: 0, y: 7100 }),
        content_size: () => ({ height: 8000 }),
        viewport_size: () => ({ height: 900 }),
        scroll_to_item: () => asked++,
      },
    };
    const draw = () =>
      chat.Chat.prototype.lineEls.call(self, t, {}, lines, (x: Any) => x);
    for (let k = 0; k < 8; k++) {
      for (const el of draw())
        arg(el, "on_size_change")?.({ width: 300, height: 100 });
      self.linesWas.at -= 100;
    }
    const els = draw().map((el: Any) => arg(el, "id"));
    expect(els).toHaveLength(80);
    expect(els[79]).toBe("mp-c-79");
    expect(els[0]).toBe("mp-c-room-0");
    // The 9 on screen, the 5 over them and the one at the edge.
    expect(els.filter((x: string) => /^mp-c-\d+$/.test(x))).toHaveLength(15);
    expect(asked).toBeGreaterThan(0);
    expect(self.linesTop).toBe(7100);
  });
});

describe("the Map", () => {
  const tasks = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      x: { id: i, title: `Pier ${i}` },
      p: { slug: "h", name: "Harbour" },
    }));
  const at = (W: number, H: number) => {
    const S = (globalThis as Any).__fvMap;
    Object.assign(S, { W, H, zoom: 1, pan: { x: 0, y: 0 }, blkTop: 0 });
    return map.geo();
  };

  test("draws as many blocked Tasks as can be read, none over another, and says how many more there are", () => {
    for (const [W, H] of [
      [1500, 900],
      [900, 600],
      [2600, 1300],
    ] as [number, number][])
      for (const n of [1, 7, 23, 189]) {
        const G = at(W, H);
        const els = map.blockedObjects(t, G, tasks(n));
        const last = els.at(-1);
        const more = arg(last, "id") === "mp-map-bo-more";
        const drawn = more ? els.length - 1 : els.length;
        const words = more ? all(last).flatMap(children) : [];
        if (more) expect(words).toContain(`+${n - drawn} more`);
        else expect(drawn).toBe(n);
        const spots = els.map((e: Any) => [
          arg(e, "left"),
          arg(e, "top"),
          arg(e, "w"),
        ]);
        for (const [i, a] of spots.entries())
          for (const b of spots.slice(i + 1))
            expect(
              Math.abs(a[0] - b[0]) >= Math.min(a[2], b[2]) ||
                Math.abs(a[1] - b[1]) >= 60 ||
                more,
            ).toBe(true);
      }
  });

  test("keeps a row for them under the ships that fill their zone", () => {
    const G = at(1500, 900);
    const ships = Array.from({ length: 60 }, (_, i) => ({
      key: `k${i}`,
      zone: "blocked",
      state: "blocked",
      a: { name: `n${i}` },
    }));
    const S = (globalThis as Any).__fvMap;
    S.blkTasks = 189;
    map.packZones(G, ships);
    const [, y0, , y1] = map.ZONES.blocked.rect;
    expect((y1 - y0) * G.ih - S.blkTop).toBeGreaterThanOrEqual(76);
  });
});

test("the closed chat's strip has the Space Station and Ship on a line of their own", () => {
  expect(chat.railLabel(["P21.2.2", "T1"])).toEqual(["P21", "2.2", "T1"]);
  expect(chat.railLabel(["orches…"])).toEqual(["orches…"]);
});
