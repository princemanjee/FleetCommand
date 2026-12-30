// Task P30.SS2.SH4.T18, the Ship's Log: its lines below the fold are scrolled to for the window check, "You" is
// written with the verb of "you", and the reply's address does not break in the middle of a fleet's name.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { isLongPage } from "../src/window-check-whole.ts";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });

function texts(el: Any, out: string[] = []): string[] {
  for (const [name, args] of el?.__ops ?? []) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push(c);
      else texts(c, out);
    }
  }
  return out;
}
const draw = (make: () => Any) => {
  mock.setRecordElements(true);
  try {
    return make();
  } finally {
    mock.setRecordElements(false);
  }
};

let log: Any;
let base: Any;
let origScroll: Any;
const asked: number[] = [];
beforeAll(async () => {
  const gpuiBase = "gpui-base"; // the stand-in from herdr-mod-mock.ts; no types for it here
  base = await import(gpuiBase);
  origScroll = base.ScrollHandle.new;
  base.ScrollHandle.new = () => ({
    offset: () => ({ x: 0, y: 0 }),
    scroll_to_item: (i: number) => asked.push(i),
    release: () => true,
  });
  // @ts-expect-error plain JS module of the FleetView mod
  log = await import("../mods/fleet-view/shipslog.js");
});
afterAll(() => {
  base.ScrollHandle.new = origScroll;
  log.resetShipsLogState();
  mock.resetSharedStore();
});

const said = (kind: string, from: string, to: string) => ({
  id: `${from}-${to}-${kind}`,
  ts: "2026-12-29T10:00:00Z",
  kind,
  from,
  to,
  text: "hello",
});

describe("the Ship's Log", () => {
  it("is read in parts by the window check", () => {
    expect(isLongPage("shipslog@dark")).toBe(true);
  });

  it("scrolls its lines for page:middle, page:bottom and page:top, each command once", async () => {
    mock.resetSharedStore();
    // @ts-expect-error plain JS module of the FleetView mod
    const fleetsel = await import("../mods/fleet-view/fleetsel.js");
    const timers: Array<(cx: Any) => void> = [];
    const cx: Any = {
      spawn: () => {},
      notify: () => {},
      timer: { after: (_ms: number, fn: (cx: Any) => void) => timers.push(fn) },
    };
    const st = log.shipslogState();
    st.at = Date.now();
    st.loadedFleet = fleetsel.selectedFleet();
    st.sd = { slug: "local:x", name: "x", path: "/x", fleet: "local" };
    st.log = {
      nodes: [
        {
          id: "admiral",
          rank: "fleet-admiral",
          label: "Fleet Admiral",
          parent: null,
          count: 17,
        },
      ],
      entries: Array.from({ length: 17 }, (_, i) => ({
        ...said("say", "P1.SS1.SH1.T1", "admiral"),
        id: `l${i}`,
      })),
      multi: false,
      sources: [],
    };
    const view = {};
    log.shipslogInput(view); // makes the view's field and scroll handle, as Workspace.init does
    const drawn = () => {
      asked.length = 0;
      log.shipslogView(view, t, cx);
      while (timers.length) timers.shift()?.(cx);
      return [...asked];
    };
    expect(drawn()).toEqual([0]); // the first draw of a conversation: its top
    let n = Date.now();
    for (const [dir, item] of [
      ["page:middle", 8],
      ["page:bottom", 16],
      ["page:top", 0],
    ] as const) {
      mock.sharedStore.set("mp.pageScroll", { dir, n: n++ });
      expect(drawn()).toEqual([item]);
      expect(drawn()).toEqual([]);
    }
    // A command of long ago is not run by a view that draws for the first time.
    mock.sharedStore.set("mp.pageScroll", {
      dir: "page:bottom",
      n: Date.now() - 60_000,
    });
    expect(drawn()).toEqual([]);
  });

  it("writes what you did with the verb of you", () => {
    const head = (kind: string, from: string, to: string) =>
      texts(
        draw(() => log.line(t, said(kind, from, to), 0, new Set(), false)),
      ).slice(0, 2);
    expect(head("say", "admiral", "team")).toEqual(["You", "say to team"]);
    expect(head("order", "admiral", "first-mate")).toEqual([
      "You",
      "order first-mate",
    ]);
    expect(head("say", "first-mate", "admiral")).toEqual([
      "first-mate",
      "says to you",
    ]);
  });

  it("gives the reply's address room for one line", () => {
    const to = "→ p1.ss2.sh1.t2 · sample-shop · This fleet";
    const el = draw(() => log.replyTo(t, to));
    const width = el.__ops.find(([op]: [string]) => op === "max_w")[1][0];
    // The small text of the window is at most 7 pixels to a letter; the field beside it takes what is left.
    expect(width).toBeGreaterThanOrEqual(to.length * 7);
  });
});
