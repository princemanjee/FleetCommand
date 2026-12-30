// Task P30.SS2.SH1.T11: the cards of the Plan's board stand in blocks of four, each a view of its own, so the page's own draw has few
// calls and a change draws the block it is in. What the owner sees and presses must be as when the page drew them itself.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(60_000);

interface Said {
  first: string[];
  start: { cards: number; odd: string[] };
  still: string[];
  changed: string[];
  form: number;
  formKept: { form: number; same: boolean };
  picked: boolean;
  formGone: number;
  hoverKept: boolean;
  swapped: boolean;
  odd: string[];
  moved: number;
  zoomless: number;
  again: number;
  rooms: string[];
  known: string[];
  knownPage: string[];
  shaded: boolean[];
  opened: { panel: boolean; odd: number };
}
const p = Bun.spawn(
  [process.execPath, join(import.meta.dir, "p30-t11-card-blocks-child.ts")],
  { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
);
const [out, err, code] = await Promise.all([
  new Response(p.stdout).text(),
  new Response(p.stderr).text(),
  p.exited,
]);
if (code !== 0) throw new Error(err);
const said: Said = JSON.parse(out);

test("the blocks show the cards as the page drew them itself, each block drawn once", () => {
  expect(said.start.cards).toBeGreaterThan(20);
  expect(said.start.odd).toEqual([]);
  expect(said.first.length).toBeGreaterThan(5);
  expect(new Set(said.first).size).toBe(said.first.length);
  expect(said.still).toEqual(["page"]);
});

test("a card that changes draws its own block and no other", () => {
  expect(said.changed.length).toBe(1);
});

test("no card keeps an old state: after rounds of changes each is what the page draws afresh", () => {
  expect(said.moved).toBe(6);
  expect(said.odd).toEqual([]);
});

test("the form that hands a card over opens, stays while the card beside it changes, takes a press and closes", () => {
  expect(said.form).toBeGreaterThan(2);
  expect(said.formKept).toEqual({ form: said.form, same: true });
  expect(said.picked).toBe(true);
  expect(said.formGone).toBe(0);
});

test("the picture under the pointer is not changed for another, so no press or hover is lost", () => {
  expect(said.hoverKept).toBe(true);
  expect(said.swapped).toBe(true); // with the pointer elsewhere it is: the test can tell the two apart
});

test("the cards' real heights draw the page once, and a place has the room of its cards", () => {
  expect(said.zoomless).toBe(1);
  expect(said.again).toBe(0);
  for (const x of said.rooms) {
    const [room, n] = x.split(" for ").map(Number) as [number, number];
    expect(room).toBe(n * 150 + (n - 1) * 6);
  }
});

test("the keyboard knows every card in order, its card alone is shaded, and a press opens the panel", () => {
  expect(said.known.length).toBeGreaterThan(said.start.cards);
  expect(said.known).toEqual(said.knownPage);
  expect(said.shaded).toEqual([true]);
  expect(said.opened).toEqual({ panel: true, odd: 0 });
});
