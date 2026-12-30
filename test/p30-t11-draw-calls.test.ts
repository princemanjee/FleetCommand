// Task P30.SS2.SH1.T11: Herdr stops a draw at about 50 ms, and a draw's time goes with the calls made on its elements. Each page is
// drawn by the center view from a made-up fleet of 900 Tasks in the first project (400 in the two others), and the calls of its
// largest draw are counted. The Tasks page of all projects made a row for every Task it lists: 25,323 calls with the finished ones shown, more
// with each Task. Calls are counted, not time, so a busy machine cannot fail this.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(60_000);

interface Page {
  view: string;
  calls: number;
  most: number;
  rows: [string, number][];
  cols: [string, [string, number][]][];
  treeHigh: number;
  error?: string;
  text: string;
  panels: [string, number][];
}
async function count(tasks: number, views?: unknown[]): Promise<Page[]> {
  const p = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "p30-t11-draw-calls-child.ts"),
      String(tasks),
      ...(views ? [JSON.stringify(views)] : []),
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
const FINISHED = { kind: "tasks-page", finished: true };
const PLAN = { kind: "project", slug: "local:sample-shop", tab: "plan" };
const BOARD_AT = [2600, 3600];
const [large, small, all, boards] = await Promise.all([
  count(900),
  count(300, [FINISHED]),
  count(900, [
    FINISHED,
    { ...FINISHED, top: 12_000 },
    { ...FINISHED, top: 1e9 },
  ]),
  count(
    900,
    BOARD_AT.map((top) => ({ ...PLAN, top })),
  ),
]);
const of = (pages: Page[], view: string) =>
  pages.find((x) => x.view === view) as Page;

/** The most calls one draw of a page may make: 2,000, but for the plan pages, held where they are now until they are cut too. */
const MOST: Record<string, number> = {
  "project/plan": 600, // its rows in blocks too; at the board more, see below
  "project/epics": 400, // its rows stand in blocks, each a view of its own (planeditview.js rowBlocks)
  "project/tasks": 3200,
  dashboard: 800, // the wait page; whole, its panels are drawn one by one
};
test("every page is drawn with its values, and none makes more calls in one draw than it may", () => {
  expect(large.length).toBeGreaterThan(20);
  expect(large.filter((x) => x.error)).toEqual([]);
  expect(
    large.filter((x) => /Reading (this page|the plan)/.test(x.text)),
  ).toEqual([]);
  expect(
    large
      .filter((x) => x.most > (MOST[x.view] ?? 2000))
      .map((x) => [x.view, x.most]),
  ).toEqual([]);
});

test("no panel of the Dashboard and no block of a plan tree makes more than 1,200", () => {
  for (const view of ["dashboard", "project/epics", "project/plan"]) {
    const { panels } = of(large, view);
    expect(panels.length).toBeGreaterThan(4);
    expect(panels.filter(([, n]) => n > 1200)).toEqual([]);
  }
});

test("the Plan's board makes the cards on screen and few others, and is as long as with all of them", () => {
  const HIGH = 130; // what a card not laid out yet counts as (planview.js CARD_H)
  const GAP = 6;
  const from = [0, 0];
  boards.forEach((x, i) => {
    expect(x.error).toBeUndefined();
    expect(x.cols.length).toBe(6);
    const top = BOARD_AT[i] as number;
    for (const [status, els] of x.cols) {
      const cards = els.reduce(
        (n, [id, h]) =>
          n + (id.startsWith("mp-plan-card-") ? 1 : (h + GAP) / (HIGH + GAP)),
        0,
      );
      expect([status, cards]).toEqual([status, Math.round(cards)]); // whole cards
      if (status === "done") expect(cards).toBe(20);
      // No room reaches into the screen. The first card stands about 200 below the tree's height (ROWS_TOP and BOARD_HEAD).
      let y = 200 + x.treeHigh;
      for (const [id, h] of els) {
        const high = id.startsWith("mp-plan-card-") ? HIGH : h;
        if (id.startsWith("mp-plan-room-")) {
          expect(y + high < top || y > top + 1000).toBe(true);
          from[i] = (from[i] ?? 0) + 1;
        }
        y += high + GAP;
      }
    }
  });
  expect(from[1]).toBeGreaterThan(0); // there are rooms at all
});

test("the Tasks page with its finished Tasks shown makes no more calls for more Tasks", () => {
  const n = small[0]?.most ?? 0;
  expect(n).toBeGreaterThan(300); // its rows are there
  for (const x of all) expect(x.most).toBeLessThan(2000);
  expect(Math.abs((all[0]?.most ?? 0) - n)).toBeLessThan(200);
});

test("wherever the reader stands the page is as long, and the rows are those of that place", () => {
  const GAP = 2;
  const ROW = 28;
  const isRow = (id: string) => /^mp-tasks-sample-.*P\d/.test(id);
  const isRoom = (id: string) => /^mp-tasks-room-/.test(id);
  // In rows: the ones made, and those the empty rooms stand for.
  const long = all.map((x) =>
    x.rows.reduce(
      (n, [id, h]) =>
        n + (isRow(id) ? 1 : isRoom(id) ? (h + GAP) / (ROW + GAP) : 0),
      0,
    ),
  );
  expect(long).toEqual([900, 900, 900]); // only the project in view lists its Tasks
  const first = all.map((x) => x.rows.find(([id]) => isRow(id))?.[0]);
  expect(new Set(first).size).toBe(3);
  // 12,000 down, less the 400 made above the screen: about the 386th row. A heading parts the empty rooms before it.
  const mid = all[1]?.rows ?? [];
  const above = mid
    .slice(
      0,
      mid.findIndex(([id]) => isRow(id)),
    )
    .filter(([id]) => isRoom(id))
    .reduce((n, [, h]) => n + (h + GAP) / (ROW + GAP), 0);
  expect(above).toBeGreaterThan(375);
  expect(above).toBeLessThan(395);
});
