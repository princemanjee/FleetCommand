// A stand-in for Herdr's runtime for the block tests of task P30.SS2.SH1.T11 (p30-t11-tree-blocks, p30-t11-card-blocks): the page of a
// made-up project of 300 Tasks, where a view keeps its last picture until it is told to draw again, as the real one does.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import {
  childrenOf,
  hostShared,
  idOf,
  opsOf,
  walk,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
export type Mod = any;
export const slug = "local:sample-shop";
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
export const v = lib.liveValues();
v.set("fleet", "mac._.machine", { os: "darwin", reachable: true });
v.set("spacedocks", "mac.sample-shop.listing", {
  name: "sample-shop",
  path: "/w/sample-shop",
});
export const items: Mod[] = madeUpPlan("sample-shop", 300).items;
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
export const held = new Map<unknown, Held>();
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
export const ws: Mod = new m.ws.Workspace();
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
/** Where the reader stands, the views drawn of late, and the keys the page told the keyboard of. */
export const now = { top: 0, drawn: [] as string[], keys: [] as string[] };
ws.pageBand = () => ({ top: now.top, bottom: now.top + 1000 });
export const page = add(ws);
// The rows the keyboard knows, in their order: told by the page's draw, never by a block's.
const { navClear, navPush } = ws;
ws.navClear = (...a: unknown[]) => {
  now.keys = [];
  return navClear.apply(ws, a);
};
ws.navPush = (x: Mod) => {
  now.keys.push(x.key);
  return navPush.call(ws, x);
};

/** One frame: each view on show that was told to is drawn, the outer ones first. */
export function frame() {
  const before = now.drawn.length;
  const draw = (o: Held) => {
    o.dirty = false;
    o.tree = o.view.render(o.cx);
    o.drawn++;
    now.drawn.push(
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
  return now.drawn.length - before;
}
/** Frames until nothing is left to do; which views were drawn, without the places. */
export async function run() {
  now.drawn = [];
  for (let i = 0, still = 0; i < 200 && still < 8; i++) {
    still = frame() ? 0 : still + 1;
    await new Promise((r) => setTimeout(r, 5));
  }
  return now.drawn.filter((x) => x !== "place");
}
/** Every element on show, those of the views inside the page too. */
export const shown = (x: unknown = page.tree, o = page): [Mod, Held][] => {
  const e = held.get(x);
  if (e) return shown(e.tree, e);
  if (typeof x !== "function") return [];
  return [[x, o], ...childrenOf(x).flatMap((c) => shown(c, o))];
};
/** All that is asked of an element and those in it, as text: its colours, sizes and words. A handler is only named. */
export const look = (e: Mod): Mod =>
  typeof e !== "function"
    ? e
    : opsOf(e).length
      ? opsOf(e).map(([n, a]) => [
          n,
          ...a.map((x: Mod) => (Array.isArray(x) ? x.map(look) : look(x))),
        ])
      : "handler";
export const press = (id: string) => {
  const hit = shown().find(([e]) => idOf(e) === id);
  if (!hit) throw new Error(`no ${id} on the page`);
  const click = opsOf(hit[0]).find(([n]) => n === "on_click") as Mod;
  click[1][0]({}, { ...hit[1].cx, stop_propagation() {} });
};
export const redraw = () => {
  page.dirty = true;
  return run();
};
