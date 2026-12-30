// Child program of test/p30-t11-tree-blocks.test.ts (task P30.SS2.SH1.T11): the Epics page of a made-up project of 300 Tasks, in a
// stand-in for Herdr's runtime where a view keeps its last picture until it is told to draw again, as the real one does. Its
// rows stand in blocks, each a view of its own. A press runs the handler of the picture on show. Prints as JSON what came of it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import {
  allText,
  childrenOf,
  hostShared,
  idOf,
  opsOf,
  walk,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const slug = "local:sample-shop";
const no = async () => ({ code: 1, stdout: "", stderr: "no" });
const { m } = await loadFleetView({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t11-blocks-")),
  exec: no,
  hcProgram: null,
  hc: no,
  readTextFile: async () => null,
});
const lib = m.lib;
lib.setLiveWho({ here: "mac", home: "mac" });
lib.setLiveState({ phase: "live", error: null });
const v = lib.liveValues();
v.set("fleet", "mac._.machine", { os: "darwin", reachable: true });
v.set("spacedocks", "mac.sample-shop.listing", {
  name: "sample-shop",
  path: "/w/sample-shop",
});
const items: Mod[] = madeUpPlan("sample-shop", 300).items;
for (const x of items) v.set("tasks", `mac.sample-shop.${x.id}`, x);

const h = headlessCx();
const base = h.cx as Mod;
interface Held {
  view: Mod;
  cx: Mod;
  dirty: boolean;
  tree: unknown;
  drawn: number;
}
const held = new Map<unknown, Held>();
const add = (view: Mod): Held => {
  const o: Held = { view, cx: null, dirty: true, tree: null, drawn: 0 };
  o.cx = {
    ...base,
    notify: (e?: unknown) => {
      (e ? (held.get(e) as Held) : o).dirty = true;
    },
    new: (Class: Mod, props: unknown) => {
      const child = new Class();
      const entity = () => {};
      const c = add(child);
      held.set(entity, c);
      child.init?.(props, c.cx);
      return entity;
    },
    spawn: (fn: Mod) => base.spawn(() => fn(o.cx)),
    timer: {
      ...base.timer,
      after: (ms: number, fn: Mod) => base.timer.after(ms, () => fn(o.cx)),
    },
  };
  return o;
};
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
ws.width = 1400;
ws.height = 1000;
try {
  ws.init(h.cx);
} catch {}
await h.settle(500);
h.markBackground();
lib.setLivePending(false);
lib.setLiveWho({ here: "mac", home: "mac" });
lib.setLiveState({ phase: "live", error: null });
(globalThis as Mod).__fvLive.pages = {
  ready: () => true,
  baseReady: () => true,
  planRead: () => true,
  chatReady: () => true,
  opening: () => false,
};
ws.bandFollowed = true;
let top = 0;
ws.pageBand = () => ({ top, bottom: top + 1000 });
const page = add(ws);
// The rows the keyboard knows, in their order: told by the page's draw, never by a block's.
let keys: string[] = [];
const { navClear, navPush } = ws;
ws.navClear = (...a: unknown[]) => {
  keys = [];
  return navClear.apply(ws, a);
};
ws.navPush = (x: Mod) => {
  keys.push(x.key);
  return navPush.call(ws, x);
};

let drawn: string[] = [];
/** One frame: each view on show that was told to is drawn, the outer ones first. */
function frame() {
  const before = drawn.length;
  const draw = (o: Held) => {
    o.dirty = false;
    o.tree = o.view.render(o.cx);
    o.drawn++;
    drawn.push(
      o === page ? "page" : o.view.c ? String(o.view.c.p.name) : "place",
    );
  };
  const go = (x: unknown) => {
    const o = held.get(x);
    if (o) {
      if (o.dirty) draw(o);
      go(o.tree);
    } else if (typeof x === "function") for (const c of childrenOf(x)) go(c);
  };
  if (page.dirty) draw(page);
  go(page.tree);
  return drawn.length - before;
}
/** Frames until nothing is left to do; which views were drawn, without the places. */
async function run() {
  drawn = [];
  for (let i = 0, still = 0; i < 200 && still < 8; i++) {
    still = frame() ? 0 : still + 1;
    await new Promise((r) => setTimeout(r, 5));
  }
  return drawn.filter((x) => x !== "place");
}
/** Every element on show, those of the views inside the page too. */
const shown = (x: unknown = page.tree, o = page): [Mod, Held][] => {
  const e = held.get(x);
  if (e) return shown(e.tree, e);
  if (typeof x !== "function") return [];
  return [[x, o], ...childrenOf(x).flatMap((c) => shown(c, o))];
};
const ROW = /^mp-pt-p:local:sample-shop-(P\d[\w.]*)$/;
const rowsOf = (els: Mod[]) =>
  els
    .filter((e) => ROW.test(idOf(e)))
    .map((e) => `${idOf(e)} ${allText(e).join("|")}`);
const rows = () => rowsOf(shown().map(([e]) => e));
const press = (id: string) => {
  const hit = shown().find(([e]) => idOf(e) === id);
  if (!hit) throw new Error(`no ${id} on the page`);
  const click = opsOf(hit[0]).find(([n]) => n === "on_click") as Mod;
  click[1][0]({}, { ...hit[1].cx, stop_propagation() {} });
};
const redraw = () => {
  page.dirty = true;
  return run();
};

hostShared.set("mp.project", slug);
hostShared.set("mp.view", { kind: "project", slug, tab: "epics" });
const first = await run();
// The same page where a view can hold no other: the rows are drawn in the page.
const { new: _none, ...flat } = page.cx;
const plain = () => rowsOf(walk(ws.render(flat)) as Mod[]);
const same = { blocks: rows(), page: plain() };
await redraw();
const still = await redraw();

// One Task's title changes in the live copy: its block alone is drawn.
const id = (rows()[12] as string).split(" ")[0]?.replace(/^.*shop-/, "") ?? "";
const item = items.find((x) => x.id === id);
v.set("tasks", `mac.sample-shop.${id}`, { ...item, title: "A new title" });
drawn = [];
const before = drawn;
for (let n = 0; n < 40 && !rows().some((x) => x.includes("A new title")); n++) {
  if (n % 10 === 0) ws.reload(page.cx); // as the window does when a value has changed
  frame();
  await new Promise((r) => setTimeout(r, 25));
}
const changed = [...before.filter((x) => x !== "place"), ...(await run())];
const title = rows().filter((x) => x.includes("A new title")).length;

// The branch of the first Planet is closed and opened by its arrow.
const P = "mp-pt-p:local:sample-shop-";
const open = rows().length;
press(`${P}tw-P1`);
await run();
const closed = rows();
press(`${P}tw-P1`);
await run();
const opened = rows().length;

// The list of priorities of a row, then the row itself: its panel opens.
press("mp-pe-p:local:sample-shop-row-prio-P2");
const menuDrawn = await run();
// The list hangs in a popover: its rows are no children of the row's.
const menu = shown().flatMap(([e]) =>
  opsOf(e)
    .filter(([n]) => n === "content")
    .flatMap(([, a]) => walk(a[0]).map(idOf))
    .filter((x) => /-row-prio-P2-/.test(x)),
).length;
press(`${P}P2`);
await run();
const panel = Boolean(ws.side);

// The reader goes on: the rows of that place, the same as those drawn in the page.
top = 700;
await redraw();
const known = keys;
const further = { blocks: rows(), page: plain() };
const knownPage = keys;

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
      panel,
      further,
      keys: { all: known, page: knownPage },
    }),
    () => done(),
  ),
);
process.exit(0);
