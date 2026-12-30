// Task P30.SS2.SH1.T11: the labels of the Dashboard's money cells stand on one line, and the tiles of a row end level. A tile is
// a view in a place in a cell in a row: each of them has to hand the row's height down, or the tile ends where its words do.
import { afterAll, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const restore = mock.keepModState();
afterAll(() => {
  mock.setRecordElements(false);
  restore();
});
mock.resetSharedStore();
const pace: Any = await import(mod("drawpace.js"));
const dash: Any = await import(mod("dashboard.js"));

const t = new Proxy({}, { get: () => "#000000" });
const cx = { spawn: () => {}, notify: () => {}, timer: { after: () => {} } };
const ops = (el: Any): string[] => el.__ops.map(([n]: [string]) => n);
const drawn = (make: () => Any) => {
  mock.setRecordElements(true);
  try {
    return make();
  } finally {
    mock.setRecordElements(false);
  }
};
/** The last of the ways a row may set its children that `el` was given. */
const align = (el: Any) =>
  ops(el)
    .filter((n) => /^items_/.test(n))
    .at(-1);
const byId = (el: Any, id: RegExp, out: Any[] = []): Any[] => {
  if (!el?.__ops) return out;
  if (el.__ops.some(([n, a]: Any) => n === "id" && id.test(String(a[0]))))
    out.push(el);
  for (const [n, a] of el.__ops)
    if (n === "child" || n === "children")
      for (const c of a.flat()) byId(c, id, out);
  return out;
};
const waiting = () => drawn(() => dash.dashboardView({}, t, cx));

test("every row of tiles, and the money cells, take one height", () => {
  // The figures of the last time, so the page has all its rows before anything is read.
  mock.sharedStore.set(dash.DASH_KEY, {
    at: Date.now(),
    tiles: [{ label: "Blocked", value: 0, sub: "", values: [] }],
    rows: [],
  });
  const page = waiting();
  const rows = byId(page, /^mp-dk-(tr\d+|known)$/);
  const money = byId(page, /^mp-dk-money$/);
  expect(rows.length + money.length).toBeGreaterThan(2);
  expect([...rows, ...money].map(align)).toEqual(
    [...rows, ...money].map(() => "items_stretch"),
  );
});

test("a tile grows to its row, its line of numbers at the bottom", () => {
  const tile = drawn(() =>
    dash.statTile(t, "x", { label: "Blocked", value: 0, sub: "", values: [] }),
  );
  expect(ops(tile)).toContain("flex_grow_1");
  const last = tile.__ops.filter(([n]: [string]) => n === "child").at(-1)[1][0];
  expect(ops(last)).toContain("mt_auto");
});

test("the place of a tile hands the height on; another panel's keeps its own", () => {
  const host = pace.newParts("t");
  const place = (name: string, how: Any) => {
    pace.partIs(host, name, "1", () => null, how);
    const v = Object.create(pace.Place.prototype);
    v.p = host.places.get(name);
    return ops(drawn(() => v.render()));
  };
  expect(place("tile0", { fill: true })).toEqual(
    expect.arrayContaining(["flex", "flex_col", "flex_grow_1"]),
  );
  expect(place("board", {})).not.toContain("flex_grow_1");
  pace.partsGone(host);
});
