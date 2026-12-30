// Child program of test/p30-t11-tree-blocks.test.ts (task P30.SS2.SH1.T11): a plan's tree whose rows stand in blocks, each a view of
// its own, in the stand-in window of p30-t11-blocks-host.ts. A press runs the handler of the picture on show. Prints what came of it.
import {
  allText,
  childrenOf,
  hostShared,
  idOf,
  opsOf,
  walk,
} from "../src/screen-check-host.ts";
import {
  frame,
  held,
  items,
  look,
  now,
  page,
  press,
  redraw,
  run,
  shown,
  slug,
  v,
  ws,
} from "./p30-t11-blocks-host.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
// Which tree: the Epics page's or the Plan tab's.
const tab = process.argv[2] ?? "epics";
const NS = tab === "plan" ? "plan" : `p:${slug}`;
const P = tab === "plan" ? "mp-plan-" : `mp-pt-${NS}-`;
const isRow = (e: Mod) =>
  idOf(e).startsWith(P) && /^P\d[\w.]*$/.test(idOf(e).slice(P.length));
const rowsOf = (els: Mod[]) =>
  els.filter(isRow).map((e) => `${idOf(e)} ${allText(e).join("|")}`);
const rows = () => rowsOf(shown().map(([e]) => e));

hostShared.set("mp.project", slug);
hostShared.set("mp.view", { kind: "project", slug, tab });
const first = await run();
// The same page where a view can hold no other: the rows are drawn in the page.
const { new: _none, ...flat } = page.cx;
const plain = () => rowsOf(walk(ws.render(flat)) as Mod[]);
const same = { blocks: rows(), page: plain() };
await redraw();
const still = await redraw();

// One Task's title changes in the live copy: its block alone is drawn.
const id = (rows()[12] as string).split(" ")[0]?.slice(P.length) ?? "";
const item = items.find((x) => x.id === id);
v.set("tasks", `mac.sample-shop.${id}`, { ...item, title: "A new title" });
now.drawn = [];
const before = now.drawn;
for (let n = 0; n < 40 && !rows().some((x) => x.includes("A new title")); n++) {
  if (n % 10 === 0) ws.reload(page.cx); // as the window does when a value has changed
  frame();
  await new Promise((r) => setTimeout(r, 25));
}
const changed = [...before.filter((x) => x !== "place"), ...(await run())];
const title = rows().filter((x) => x.includes("A new title")).length;

// The branch of the first Planet is closed and opened by its arrow.
const open = rows().length;
press(`${P}tw-P1`);
await run();
const closed = rows();
press(`${P}tw-P1`);
await run();
const opened = rows().length;

// The list of priorities of a row, then the row itself: its panel opens.
press(`mp-pe-${NS}-row-prio-P2`);
const menuDrawn = await run();
// The list hangs in a popover: its rows are no children of the row's.
const listed = () =>
  shown().flatMap(([e]) =>
    opsOf(e)
      .filter(([n]) => n === "content")
      .flatMap(([, a]) => walk(a[0]).map(idOf))
      .filter((x) => /-row-prio-P2-/.test(x)),
  ).length;
const menu = listed();
/** The picture on show of the block with the row `id`: a press begun in one is lost with it. */
const pictureOf = (id: string) =>
  shown().find(([e]) => idOf(e) === `${P}${id}`)?.[1];
const p2Block = menuDrawn.find((x) => x.startsWith("rows")) ?? "rows10";
const p2Start = Number(p2Block.slice(4));
const otherId = rows()
  .slice(p2Start, p2Start + 10)
  .map((r) => r.split(" ")[0]?.slice(P.length) ?? "")
  .find((id) => id && id !== "P2") as string;
/** Another row of P2's own block says something new; the page is drawn, and its block with it. */
const other = async (word: string) => {
  const x = items.find((y) => y.id === otherId);
  v.set("tasks", `mac.sample-shop.${otherId}`, { ...x, title: word });
  for (let n = 0; n < 40 && !rows().some((r) => r.includes(word)); n++) {
    if (n % 10 === 0) ws.reload(page.cx);
    frame();
    await new Promise((r) => setTimeout(r, 25));
  }
  await run();
  return rows().some((r) => r.includes(word));
};
// The list is open and the pointer elsewhere: the block is drawn again in the same picture, the list still in it.
let was = pictureOf("P2");
const menuKept = {
  came: await other("Word one"),
  same: pictureOf("P2") === was,
  listed: listed(),
};
(globalThis as Mod).__fvPlanEditUi.menu = null;
await redraw();
// The pointer is on the block: the picture under it stays, so what is hovered or pressed there is not lost.
const place = shown().find(([e]) => idOf(e) === `fv-part-${p2Block}`)?.[0];
const hover = (on: boolean) =>
  (opsOf(place).find(([n]) => n === "on_hover") as Mod)[1][0](on);
hover(true);
was = pictureOf("P2");
const hoverKept = {
  came: await other("Word two"),
  same: pictureOf("P2") === was,
};
hover(false);
was = pictureOf("P2");
await other("Word three");
const swapped = pictureOf("P2") !== was;
// The keyboard's row is shaded in its block, and only there.
const shaded: string[][] = [];
for (const to of ["P1", "P2"]) {
  ws.navSelSet(`${NS}:${to}`);
  await redraw();
  const mine = shown()
    .map(([e]) => e)
    .filter(isRow);
  shaded.push(
    mine
      .filter(
        (e) =>
          opsOf(e).filter(([n]) => n === "bg").length >
          (tab === "plan" ? 1 : 0),
      )
      .map((e) => idOf(e).slice(P.length)),
  );
}
// Rounds of changes to what the rows show, then every row in the blocks against the same row as the page draws it afresh.
let dice = 7;
const roll = (n: number) => {
  dice = (dice * 48271) % 2147483647;
  return dice % n;
};
const STATUS = ["todo", "doing", "review", "blocked", "done", "backlog"];
const odd: string[] = [];
let moved = 0;
let last = "";
for (let round = 0; round < 6; round++) {
  const seen = shown()
    .map(([e]) => e)
    .filter(isRow);
  for (let k = 0; k < 6; k++) {
    // Rows on show, and Tasks under them, whose counts the rows show.
    const at = idOf(seen[roll(seen.length)]).slice(P.length);
    const under = items.filter(
      (x) => x.id === at || (x.level === "task" && x.id.startsWith(`${at}.`)),
    );
    const x = under[roll(under.length)];
    Object.assign(
      x,
      [
        { status: STATUS[roll(6)] },
        { title: `Said in round ${round}, ${k}` },
        { priority: ["low", "normal", "high", "urgent"][roll(4)] },
      ][roll(3)],
    );
    v.set("tasks", `mac.sample-shop.${x.id}`, { ...x });
  }
  if (round === 2) press(`${P}tw-P2`);
  if (round === 4) hostShared.set("mp.planSort", "priority");
  ws.reload(page.cx);
  for (let n = 0; n < 12; n++) {
    page.dirty = true;
    frame();
    await new Promise((r) => setTimeout(r, 25));
  }
  await run();
  const blocks = new Map(
    shown()
      .map(([e]) => e)
      .filter(isRow)
      .map((e) => [idOf(e), JSON.stringify(look(e))]),
  );
  const fresh = (walk(ws.render(flat)) as Mod[])
    .filter(isRow)
    .map((e): [string, string] => [idOf(e), JSON.stringify(look(e))]);
  for (const [i, said] of fresh)
    if (blocks.get(i) !== said) odd.push(`${round} ${i}`);
  const all = JSON.stringify(fresh);
  if (all !== last) moved++;
  last = all;
  await redraw();
}
hostShared.set("mp.planSort", null as Mod);
await redraw();
press(`${P}P2`);
await run();
const panel = Boolean(ws.side);

// The reader goes on: the rows of that place, the same as those drawn in the page.
now.top = 700;
await redraw();
const known = now.keys;
const further = { blocks: rows(), page: plain() };
const knownPage = now.keys;

// ---- found on reading the change again
now.top = 0;
await redraw();
/** The rows on show that are not as the page draws them afresh. */
const oldRows = () => {
  const said = (els: Mod[]) =>
    new Map(els.filter(isRow).map((e) => [idOf(e), JSON.stringify(look(e))]));
  const on = said(shown().map(([e]) => e));
  return [...said(walk(ws.render(flat)) as Mod[])]
    .filter(([i, x]) => on.get(i) !== x)
    .map(([i]) => i.slice(P.length));
};
// A row's own priority changes under a parent's that is higher: what it shows is the parent's, what it says of its own is new.
const own = items.find((x) => x.id === "P2.SS1") as Mod;
const parent = items.find((x) => x.id === "P2") as Mod;
const change = async (x: Mod, priority: string) => {
  x.priority = priority;
  v.set("tasks", `mac.sample-shop.${x.id}`, { ...x });
  ws.reload(page.cx);
  for (let n = 0; n < 16; n++) {
    page.dirty = true;
    frame();
    await new Promise((r) => setTimeout(r, 25));
  }
  await run();
};
await change(parent, "urgent");
await change(own, "low");
await change(own, "high");
const ownPriority = oldRows();
await redraw();
// The list of open branches is another one after a jump to an item (artifacts.js planGo): the arrow still works.
const A = (globalThis as Mod).__fvArt.open;
let jumped = [1, 0];
if (A?.[NS]) {
  A[NS] = { ...A[NS] };
  await redraw();
  const n = rows().length;
  press(`${P}tw-P1`);
  await run();
  jumped = [n, rows().length];
  press(`${P}tw-P1`);
  await run();
}
// A page as narrow as in the LCARS look, with an item chosen: the rows lose their level's name.
const close = async () => {
  ws.navEsc?.();
  await redraw();
};
const narrow: string[] = [];
const beside: number[] = []; // the widths at which the rows stand beside the panel
for (const width of [700, 780, 860, 890, 1000, 1400]) {
  await close();
  ws.width = width;
  await redraw();
  narrow.push(...oldRows().map((x) => `${width} ${x}`));
  await redraw();
  press(`${P}P1.SS1`);
  await run();
  if (!rows().length) continue; // the panel covers them
  beside.push(width);
  narrow.push(...oldRows().map((x) => `${width} chosen ${x}`));
  await redraw();
}
await close();
ws.width = 1400;
await redraw();
// The reader passes quickly: the blocks are asked for, and gone from the page before they were drawn. Then back.
ws.treeParts = undefined;
const band = ws.pageBand;
const at = (y: number) => {
  ws.pageBand = () => ({ top: y, bottom: y + 10 });
  page.dirty = true;
};
at(-290); // near the first block only
frame();
await new Promise((r) => setTimeout(r, 20));
at(1400); // near the last one only
await run();
const passed = { on: rows(), page: plain() };
ws.pageBand = band;
await redraw();

// The counts of a Planet and what is under it, each on one line, on a narrow page too.
const broken: string[] = [];
for (const width of [700, 900, 1400]) {
  ws.width = width;
  await redraw();
  for (const e of walk(ws.render(flat)) as Mod[]) {
    const text = allText(e).join("");
    if (!/^\d+\/\d+( done)?$/.test(text)) continue;
    const ops = opsOf(e) as [string, unknown[]][];
    const w = ops.find(([n]) => n === "w")?.[1][0] as number | undefined;
    if (w === undefined) continue;
    if (w < text.length * 7 || !ops.some(([n]) => n === "whitespace_nowrap"))
      broken.push(`${width} ${text} in ${w}`);
  }
}
ws.width = 1400;
await redraw();

// How high the tree is in every frame while the reader goes up and down: a block with no picture yet has its room.
const high = (x: unknown): number => {
  const e = held.get(x);
  if (e) return high(e.tree);
  if (typeof x !== "function") return 0;
  const h = opsOf(x).find(([n]) => n === "h");
  return h && typeof h[1][0] === "number"
    ? h[1][0]
    : childrenOf(x).reduce((n: number, c) => n + high(c), 0);
};
const heights = new Set<number>();
let empty = 0; // frames in which a block had no picture yet
ws.treeParts = undefined; // as after another page: no block has a picture
for (const to of [0, 700, 0]) {
  now.top = to;
  page.dirty = true;
  for (let i = 0; i < 12; i++) {
    frame();
    const tree = shown().find(([e]) => idOf(e) === `mp-pe-${NS}-rows`)?.[0];
    heights.add(high(tree));
    if (shown().filter(([e]) => isRow(e)).length === 0) empty++;
    await new Promise((r) => setTimeout(r, 5));
  }
}
const known2 = now.keys.filter((k) => !k.includes(":card:")).length;

await new Promise<void>((done) =>
  process.stdout.write(
    JSON.stringify({
      first,
      same,
      still,
      changed: [...new Set(changed)],
      title,
      open,
      closed: closed.length,
      opened,
      menuDrawn: [...new Set(menuDrawn)],
      menu,
      menuKept,
      hoverKept,
      swapped,
      shaded,
      odd,
      ownPriority,
      jumped,
      beside,
      narrow,
      broken,
      passed,
      heights: [...heights],
      empty,
      rowsKnown: known2,
      moved,
      panel,
      further,
      keys: { all: known, page: knownPage },
    }),
    () => done(),
  ),
);
process.exit(0);
