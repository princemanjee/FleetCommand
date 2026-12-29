// Task P30.SS2.SH2.T6: the owner, 28 Dec: "DASHBOARD IS MISSING ABUNCH OF TILES." After draws that were cut off the page was drawn by
// halves, for up to 30 minutes. Now every tile and panel is always on it: each is a view of its own, drawn again only when what
// it shows changed, and its last picture stays until the new one is whole.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(120_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program
type Any = any;
const p = Bun.spawn(
  [process.execPath, join(import.meta.dir, "p30-dashboard-whole-child.ts")],
  { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
);
const [out, err, code] = await Promise.all([
  new Response(p.stdout).text(),
  new Response(p.stderr).text(),
  p.exited,
]);
if (code !== 0) throw new Error(err);
const r: Any = JSON.parse(out);

const TILES = [
  "Agents working",
  "Needs you",
  "Blocked",
  "Tasks done · 7d",
  "Open tasks",
  "Machines online",
  "Dollars wasted",
  "Not landed",
  "Tokens today",
];
const PANELS = [
  ...TILES,
  "Spent today",
  "Activity",
  "Tokens per day",
  "Tasks throughput",
  "Board",
  "Machines",
  "Limits left",
];
const missing = (d: Any, names = PANELS) =>
  names.filter((w) => !d.text.includes(w));

test("with the short draw on, every tile and panel is on the page and no link asks for the rest", () => {
  expect(missing(r.short)).toEqual([]);
  expect(r.short.ids).toEqual(
    expect.arrayContaining(["mp-dk-ask", "mp-dk-money", "mp-dk-main"]),
  );
  expect(r.short.text.join("\n")).not.toMatch(/Show the (top|rest) of this/);
});

test("the line under Open tasks is its counts only, short enough for its tile", () => {
  const line = r.short.text.find((x: string) => / in review · /.test(x));
  expect(line).toMatch(/^\d+\+? blocked · \d+\+? in review · \d+\+? backlog$/);
});

test("a tile that has no picture yet has its place and its name", () => {
  expect(missing(r.firstPlaces, TILES)).toEqual([]);
});

// Task P30.SS2.SH2.T1: a hidden window stood on a wholly empty Dashboard, the draw before the page's frame was made.
test("no frame of the page is empty: it says Reading until its panels have their places", () => {
  expect(r.emptyFrames).toBe(0);
  expect(r.lostSays).toBe(true);
});

test("a check reads the words of the panels on the picture, not of one drawn since", () => {
  for (const s of [r.notShown, r.drawnSince]) {
    expect(s.words).not.toContain("the tile's words");
    expect(s.marks).toContain("skeleton");
  }
  expect(r.shownNow).toContain("the tile's words");
});

test("a frame that never came is asked for again", () => {
  expect(r.lostCame).toBe(true);
});

test("a panel is drawn again only when what it shows changed", () => {
  expect(r.same).toEqual(r.before);
  const again = Object.keys(r.same).filter(
    (k) => r.oneChanged[k] !== r.same[k],
  );
  expect(again).toEqual(["activity"]);
});

test("a press on a tile changes the list beside it", () => {
  expect(r.filtered.ids).not.toContain("mp-dk-g-needs");
  expect(r.short.ids).toContain("mp-dk-g-needs");
});

test("ten draws are cut off: every tile stays and no panel says it could not be drawn", () => {
  expect(r.cuts).toBe(10);
  expect(r.broken).toBe(0);
  expect(r.least).toBe(TILES.length);
  expect(missing(r.afterCuts)).toEqual([]);
});
