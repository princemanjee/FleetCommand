// Task P30.SS2.SH1.T11: the rows of a plan's tree (the Epics page and the Plan tab) stand in blocks of ten, each a view of its
// own, so the page's own draw has few calls and a change draws the block it is in. What the owner sees and presses must be as
// when the page drew them itself: no row with an old state, no press, hover or open list lost, the page as long, every key.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(60_000);

interface Said {
  first: string[];
  same: { blocks: string[]; page: string[] };
  still: string[];
  changed: string[];
  title: number;
  open: number;
  closed: number;
  opened: number;
  menuDrawn: string[];
  menu: number;
  menuKept: { came: boolean; same: boolean; listed: number };
  hoverKept: { came: boolean; same: boolean };
  swapped: boolean;
  shaded: string[][];
  odd: string[];
  ownPriority: string[];
  jumped: [number, number];
  beside: number[];
  narrow: string[];
  broken: string[];
  passed: { on: string[]; page: string[] };
  moved: number;
  heights: number[];
  empty: number;
  rowsKnown: number;
  panel: boolean;
  further: { blocks: string[]; page: string[] };
  keys: { all: string[]; page: string[] };
}
const ROW_HIGH = 40; // tokens.js T.h.rowTall
async function run(tab: string): Promise<Said> {
  const p = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "p30-t11-tree-blocks-child.ts"),
      tab,
    ],
    { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out);
}
const [epics, plan] = await Promise.all([run("epics"), run("plan")]);

for (const [name, said] of [
  ["the Epics page", epics],
  ["the Plan tab", plan],
] as const)
  describe(name, () => {
    test("the blocks show the rows the page drew itself, each block drawn once", () => {
      expect(said.same.page.length).toBeGreaterThan(20);
      expect(said.same.blocks).toEqual(said.same.page);
      const blocks = said.first.filter((x) => x.startsWith("rows"));
      expect(blocks.length).toBeGreaterThan(2);
      expect(new Set(blocks).size).toBe(blocks.length);
    });

    test("a page drawn again with nothing changed draws no block", () => {
      expect(said.still).toEqual(["page"]);
    });

    test("a Task that changes draws its own block of rows and no other", () => {
      expect(said.title).toBe(1);
      expect(said.changed.filter((x) => x.startsWith("rows"))).toEqual([
        "rows10",
      ]);
    });

    test("no row keeps an old state: after rounds of changes each is what the page draws afresh", () => {
      expect(said.moved).toBeGreaterThan(3); // the changes came through
      expect(said.odd).toEqual([]);
    });

    test("a count of Tasks stands on one line at every width", () => {
      expect(said.broken).toEqual([]);
    });

    test("a row's own priority changes under a higher one of its parent: no old row", () => {
      expect(said.ownPriority).toEqual([]);
    });

    test("an item is chosen on a narrow page and on a wide one: no old row", () => {
      expect(said.beside.length).toBeGreaterThan(1);
      expect(said.narrow).toEqual([]);
    });

    test("a block passed by before it was drawn does not hold back the one the reader stops at", () => {
      expect(said.passed.page.length).toBeGreaterThan(0);
      expect(
        said.passed.page.filter((x) => !said.passed.on.includes(x)),
      ).toEqual([]);
    });

    test("the arrow works after a jump to an item has made the list of open branches anew", () => {
      expect(said.jumped[1]).toBeLessThan(said.jumped[0]);
    });

    test("the arrow closes and opens a branch, and a row opens its panel", () => {
      expect(said.closed).toBeLessThan(said.open);
      expect(said.opened).toBe(said.open);
      expect(said.panel).toBe(true);
    });

    test("an open list of priorities stays in its picture while another row of the block changes", () => {
      expect(said.menu).toBeGreaterThan(3);
      expect(said.menuDrawn.filter((x) => x.startsWith("rows"))).toEqual([
        "rows10",
      ]);
      expect(said.menuKept).toEqual({
        came: true,
        same: true,
        listed: said.menu,
      });
    });

    test("the picture under the pointer is not changed for another, so no press or hover is lost", () => {
      expect(said.hoverKept).toEqual({ came: true, same: true });
      expect(said.swapped).toBe(true); // with the pointer elsewhere it is: the test can tell the two apart
    });

    test("the page is as long in every frame, before a block has its first picture too", () => {
      expect(said.empty).toBeGreaterThan(0);
      expect(said.heights).toEqual([said.rowsKnown * ROW_HIGH]);
    });

    test("the keyboard knows every row in order, and its row alone is shaded", () => {
      expect(said.keys.all.length).toBeGreaterThan(20);
      expect(said.keys.all).toEqual(said.keys.page);
      expect(said.shaded).toEqual([["P1"], ["P2"]]);
      expect(
        said.further.page.filter((x) => !said.further.blocks.includes(x)),
      ).toEqual([]);
    });
  });
