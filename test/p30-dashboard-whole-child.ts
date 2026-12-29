// Child program of test/p30-dashboard-whole.test.ts (task P30.SS2.SH2.T6): the Dashboard from the screen check's fixed fleet in a
// stand-in for Herdr's runtime that has nested views as the real one does: each is drawn only when told to, keeps what it drew,
// and says "could not be re-rendered" instead of it when its draw was cut off. Prints as JSON what the page showed.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  childrenOf,
  hostShared,
  idOf,
  opsOf,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const { m, modDir } = await loadFleetView({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t6-app-")),
  exec: fixtureExec([]),
});
const h = headlessCx();
const base = h.cx as Mod;
const BROKEN = "This view could not be re-rendered";

interface Held {
  view: Mod;
  cx: Mod;
  dirty: boolean;
  tree: unknown;
  broken: boolean;
  draws: number;
}
const held = new Map<unknown, Held>();
let drawing = false;
const add = (view: Mod): Held => {
  const o: Held = {
    view,
    cx: null,
    dirty: true,
    tree: null,
    broken: false,
    draws: 0,
  };
  o.cx = {
    ...base,
    notify: (e?: unknown) => {
      if (drawing) throw new Error("notify during a draw");
      (e ? (held.get(e) as Held) : o).dirty = true;
    },
    new: (Class: Mod, props: unknown) => {
      if (drawing) throw new Error("new during a draw");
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
const page = add(ws);
try {
  ws.init(page.cx);
} catch {}
await h.settle(3000);
h.markBackground();

/** How many of the next panel draws are cut off. */
let toCut = 0;
let cuts = 0;
const CUT = new Error("interrupted");
function drawOne(o: Held) {
  o.dirty = false;
  o.draws++;
  drawing = true;
  const p = o.view.c?.p;
  const was = p?.want.draw;
  if (p && !p.frame && toCut > 0) {
    toCut--;
    cuts++;
    p.want = {
      ...p.want,
      draw: () => {
        throw CUT;
      },
    };
  }
  try {
    o.tree = o.view.render(o.cx);
    o.broken = false;
  } catch (e) {
    if (e !== CUT) throw e;
    o.broken = true;
  } finally {
    drawing = false;
    if (p) p.want = { ...p.want, draw: was };
  }
}
/** One frame: each view on the page that was told to is drawn, the outer ones first. Returns how many were. */
function frame() {
  let n = 0;
  const go = (x: unknown) => {
    const o = held.get(x);
    if (o) {
      if (o.dirty) {
        drawOne(o);
        n++;
      }
      go(o.tree);
    } else if (typeof x === "function") for (const c of childrenOf(x)) go(c);
  };
  if (page.dirty) {
    drawOne(page);
    n++;
  }
  go(page.tree);
  return n;
}
/** What a person sees: not what stands in a box of no height. */
function seen() {
  const text: string[] = [];
  const ids: string[] = [];
  const go = (x: unknown) => {
    if (typeof x === "string" || typeof x === "number") {
      if (String(x).trim()) text.push(String(x).trim());
      return;
    }
    const o = held.get(x);
    if (o) {
      if (o.broken) text.push(BROKEN);
      else go(o.tree);
      return;
    }
    if (typeof x !== "function") return;
    if (opsOf(x).some(([n, a]) => n === "h" && a[0] === 0)) return;
    if (idOf(x).startsWith("mp-dk")) ids.push(idOf(x));
    for (const c of childrenOf(x)) go(c);
  };
  go(page.tree);
  return { text, ids };
}
const press = (id: string) => {
  const find = (x: unknown): [unknown, Held] | null => {
    const look = (y: unknown, o: Held): [unknown, Held] | null => {
      const e = held.get(y);
      if (e) return look(e.tree, e);
      if (typeof y !== "function") return null;
      if (idOf(y) === id) return [y, o];
      for (const c of childrenOf(y)) {
        const r = look(c, o);
        if (r) return r;
      }
      return null;
    };
    return look(x, page);
  };
  const hit = find(page.tree);
  if (!hit) throw new Error(`no ${id} on the page`);
  const click = opsOf(hit[0]).find(([n]) => n === "on_click") as Mod;
  click[1][0]({}, hit[1].cx);
};
const draws = () =>
  Object.fromEntries(
    [...ws.parts.places.values()].map((p: Mod) => [
      p.name,
      p.copies.reduce(
        (n: number, c: Mod) => n + (held.get(c.entity) as Held).draws,
        0,
      ),
    ]),
  );
/** Frames until nothing is left to do; `each` sees every one of them. */
async function run(each?: () => void, most = 400) {
  let still = 0;
  for (let i = 0; i < most && still < 6; i++) {
    const n = frame();
    each?.();
    still = n ? 0 : still + 1;
    await new Promise((r) => setTimeout(r, 8));
    if (!n) await h.settle(500);
  }
}

// The window has just opened and draws short: for 30 minutes, as the owner's did.
ws.shortDraw = true;
hostShared.set("mp.view", { kind: "dashboard" });
page.dirty = true;
let firstPlaces: ReturnType<typeof seen> | null = null;
/** Whether the page says anything: its panels, or that it is reading. */
const says = () => {
  const s = seen();
  return s.ids.includes("mp-dk") || s.text.some((x) => /^Reading/.test(x));
};
// A window nobody sees draws one frame and no other until a picture is taken: that frame must say something too.
let emptyFrames = 0;
await run(() => {
  if (!says()) emptyFrames++;
  // The first frame with the places in it, whatever has a picture by then.
  if (!firstPlaces && seen().ids.includes("mp-dk")) firstPlaces = seen();
});
const short = seen();
const before = draws();

// Drawn again with nothing new, then with one number changed.
page.dirty = true;
await run();
const same = draws();
hostShared.set(
  "mp.dashAct",
  (short.text.includes("Lantern") ? "Lantern" : "Orchard") as Mod,
);
page.dirty = true;
await run();
const oneChanged = draws();
hostShared.set("mp.dashAct", null as Mod);

// A press on a tile changes the list, which is another panel.
press("mp-dk-t3");
await run();
const filtered = seen();
press("mp-dk-c-done");
await run();

// Everything is drawn again (another width), and ten draws are cut off meanwhile.
toCut = 10;
ws.contentW = () => 1300;
hostShared.set("mp.dashAct", "Orchard" as Mod);
page.dirty = true;
let least = Number.POSITIVE_INFINITY;
let broken = 0;
const tiles = () =>
  new Set(seen().ids.filter((i) => /^mp-dk-t\d+$/.test(i))).size;
const kick = [
  "ask",
  "tabs",
  "tile0",
  "tile1",
  "tile2",
  "tile3",
  "activity",
  "board",
  "side",
  "money",
];
for (const name of kick) {
  const p = ws.parts.places.get(name);
  p.copies[p.front].sig = "older";
}
await run(() => {
  least = Math.min(least, tiles());
  if (seen().text.includes(BROKEN)) broken++;
});
const afterCuts = seen();

// In a check's window the page's words are those of the panels on the picture: one drawn since then is still "reading".
const W = (globalThis as Mod).__fvWords;
const wasOn = W.on;
W.on = true;
ws.parts.view = ws;
ws.parts.on = true;
const own = { words: ["own"], els: [], marks: [] as string[] };
W.parts.set(ws, own);
const tile = ws.parts.places.get("tile0");
for (const c of tile.copies) c.said = { words: ["the tile's words"] };
const placeOf = held.get(tile.entity) as Held;
const front = tile.front;
tile.front = -1;
drawOne(placeOf);
const notShown = { words: [...own.words], marks: [...own.marks] };
tile.front = front;
const pace: Mod = await import(join(modDir, "drawpace.js"));
pace.pageWords(ws.parts);
const drawnSince = { words: [...own.words], marks: [...own.marks] };
drawOne(placeOf);
const shownNow = [...own.words];
W.on = wasOn;
W.parts.delete(ws);

// The page is made anew and the look that should make its frame is lost: it says "Reading", and asks again after a second.
ws.parts = {
  name: "dashboard",
  places: new Map(),
  queue: new Set(),
  on: false,
  look: null,
  looking: Date.now() + 3_600_000,
};
page.dirty = true;
frame();
const lostSays = says();
for (let i = 0; i < 400 && !seen().ids.includes("mp-dk"); i++) {
  await new Promise((r) => setTimeout(r, 10));
  frame();
  if (!says()) emptyFrames++;
}
const lostCame = seen().ids.includes("mp-dk");

process.stdout.write(
  JSON.stringify({
    notShown,
    drawnSince,
    shownNow,
    emptyFrames,
    lostSays,
    lostCame,
    firstPlaces,
    short,
    before,
    same,
    oneChanged,
    filtered,
    cuts,
    least,
    broken,
    afterCuts,
  }),
);
process.exit(0);
