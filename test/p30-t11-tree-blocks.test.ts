// Task P30.SS2.SH1.T11: the rows of the Epics tree stand in blocks of ten, each a view of its own, so the page's own draw has few
// calls and a change draws the block it is in. What the owner sees and presses must be as when the page drew them itself.
import { expect, setDefaultTimeout, test } from "bun:test";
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
  panel: boolean;
  further: { blocks: string[]; page: string[] };
  keys: { all: string[]; page: string[] };
}
const p = Bun.spawn(
  [process.execPath, join(import.meta.dir, "p30-t11-tree-blocks-child.ts")],
  { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
);
const [out, err, code] = await Promise.all([
  new Response(p.stdout).text(),
  new Response(p.stderr).text(),
  p.exited,
]);
if (code !== 0) throw new Error(err);
const said: Said = JSON.parse(out);

test("the blocks show the rows the page drew itself, each block drawn once", () => {
  expect(said.same.page.length).toBeGreaterThan(20);
  expect(said.same.blocks).toEqual(said.same.page);
  const blocks = said.first.filter((x) => x !== "page");
  expect(blocks.length).toBeGreaterThan(2);
  expect(new Set(blocks).size).toBe(blocks.length);
});

test("a page drawn again with nothing changed draws no block", () => {
  expect(said.still).toEqual(["page"]);
});

test("a Task that changes draws its own block and no other", () => {
  expect(said.title).toBe(1);
  expect(said.changed.filter((x) => x !== "page")).toEqual(["rows10"]);
});

test("the arrow closes and opens a branch, the list of priorities opens, and a row opens its panel", () => {
  expect(said.closed).toBeLessThan(said.open);
  expect(said.opened).toBe(said.open);
  expect(said.menu).toBeGreaterThan(3);
  expect(said.menuDrawn.filter((x) => x !== "page")).toEqual(["rows0"]);
  expect(said.panel).toBe(true);
});

test("further down every row of that place is there, and the keyboard knows them all in order", () => {
  expect(
    said.further.page.filter((x) => !said.further.blocks.includes(x)),
  ).toEqual([]);
  expect(said.keys.all.length).toBeGreaterThan(20);
  expect(said.keys.all).toEqual(said.keys.page);
});
