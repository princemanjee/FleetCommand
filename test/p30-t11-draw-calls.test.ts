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
const [large, small, all] = await Promise.all([
  count(900),
  count(300, [FINISHED]),
  count(900, [
    FINISHED,
    { ...FINISHED, top: 12_000 },
    { ...FINISHED, top: 1e9 },
  ]),
]);
const of = (pages: Page[], view: string) =>
  pages.find((x) => x.view === view) as Page;

/** The most calls one draw of a page may make: 2,000, but for the plan pages, held where they are now until they are cut too. */
const MOST: Record<string, number> = {
  "project/plan": 8200, // planview.js: the board and the tree in one draw
  "project/epics": 3900, // in the middle of a long plan 5,300: rows are made above the screen too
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

test("no panel of the Dashboard makes more than 1,200", () => {
  const { panels } = of(large, "dashboard");
  expect(panels.length).toBeGreaterThan(4);
  expect(panels.filter(([, n]) => n > 1200)).toEqual([]);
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
