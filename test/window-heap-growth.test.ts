// Task P32.SS1.SH2.T56: the window ran out of script memory on real data. The Board built every Planet, Space Station,
// Ship and Target at each draw; it builds only the rows on screen. Made-up board, stand-in elements.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  keepModState,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const board: Any = await import(String("../mods/fleet-view/boardview.js"));

const SHIPS = 300;
const TARGETS = 5;
const t = new Proxy({}, { get: () => "#000" });

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const made = {
  counts: {
    planets: 10,
    readyPlanets: 1,
    stations: 30,
    readyStations: 2,
    targets: SHIPS * TARGETS,
    doneTargets: 3,
    lockedTargets: 4,
    ships: SHIPS,
    readyShips: 5,
  },
  planets: range(10).map((p) => ({
    id: `P${p}`,
    title: `Planet ${p}`,
    ready: false,
    stations: range(3).map((s) => ({
      id: `P${p}.SS${s}`,
      title: `Station ${p} ${s}`,
      ready: false,
      ships: range(SHIPS / 30).map((h) => ({
        id: `P${p}.SS${s}.SH${h}`,
        title: `Ship ${p} ${s} ${h}`,
        ready: true,
        gate: { review: "pass" },
        velocity: { perDay: 1, done: 1, total: 3 },
        targets: range(TARGETS).map((g) => ({
          id: `P${p}.SS${s}.SH${h}.T1.I${g}`,
          title: `Target ${p} ${s} ${h} ${g}`,
          state: g === 1 ? "locked" : "open",
          holders: g === 1 ? ["cmd-made-up"] : [],
        })),
      })),
    })),
  })),
};

/** All elements under `el`, in order, and the words they say. */
function walk(el: Any, out: { els: Any[]; said: string[] }) {
  if (!el?.__ops) return out;
  out.els.push(el);
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string" || typeof c === "number")
        out.said.push(String(c));
      else walk(c, out);
    }
  }
  return out;
}
const draw = (el: Any) => walk(el, { els: [], said: [] });
const op = (el: Any, name: string) =>
  el.__ops.find(([n]: [string]) => n === name);

let restore: () => void;
beforeEach(() => {
  restore = keepModState();
  setRecordElements(true);
  (globalThis as Any).__fvBoard.by.big = {
    at: Date.now(),
    busy: false,
    err: "",
    board: made,
  };
});
afterEach(() => {
  delete (globalThis as Any).__fvBoard.by.big;
  setRecordElements(false);
  restore();
});

const drawBoard = () =>
  draw(
    board.boardTab({ rcx: { notify() {} }, height: 900 }, t, {
      slug: "big",
      fleet: "local",
    }),
  );

describe("a board of 300 Ships", () => {
  it("makes a bounded number of elements", () => {
    const { els, said } = drawBoard();
    expect(els.length).toBeLessThan(800);
    // The head of the page and the first rows are there.
    for (const w of ["Board", "Planet 1", "Station 1 1", "Ship 1 1 1"])
      expect(said).toContain(w);
    expect(said).not.toContain("Ship 10 3 10");
  });

  it("gives the list what is left of the page below the head, so the page has nothing to scroll", () => {
    const ws = {
      rcx: { notify() {} },
      height: 900,
      // The page's part on screen, as the LCARS look leaves it in a small window.
      pageBand: () => ({ top: 0, bottom: 600 }),
    };
    const at = () =>
      draw(board.boardTab(ws, t, { slug: "big", fleet: "local" })).els;
    const head = at().find((e) => op(e, "on_size_change"));
    let drawnAgain = 0;
    op(head, "on_size_change")[1][0](
      { height: 180 },
      { notify: () => drawnAgain++ },
    );
    expect(drawnAgain).toBe(1);
    const box = at().find((e) =>
      e.__ops.some(
        ([n, a]: [string, Any[]]) =>
          n === "child" && a[0]?.__ops && op(a[0], "list"),
      ),
    );
    // 600, less the page's 16 above and 24 below, the head's 180 and the 8 between head and list.
    expect(op(box, "h")[1][0]).toBe(600 - 16 - 24 - 180 - 8);
  });

  // P39.SS2.SH2.T8: `window check` cannot scroll this list (a `list` takes no scroll handle), so the rows below the
  // window's edge were never read.
  it("starts further down where the check asks for the middle or the end of the page, and only in its window", () => {
    const rows = () => {
      const list = drawBoard().els.find((e) => op(e, "list"));
      const [count, , render] = op(list, "list")[1];
      return range(count).flatMap((i) => draw(render(i - 1)).said);
    };
    const last = made.planets.at(-1)?.stations.at(-1)?.ships.at(-1);
    const end = last?.targets.at(-1)?.title ?? last?.title;
    const g = globalThis as Any;
    const words = g.__fvWords;
    const ask = (dir: string) =>
      sharedStore.set("mp.pageScroll", { dir, n: 1 });
    try {
      ask("page:bottom");
      g.__fvWords = { ...words, on: false }; // whatever a file run before left
      expect(rows()).toContain("Planet 1"); // a person's window: nothing changes
      g.__fvWords = { ...words, on: true };
      const bottom = rows();
      expect(bottom).not.toContain("Planet 1");
      expect(bottom).toContain(String(end));
      ask("page:middle");
      const middle = rows();
      expect(middle.length).toBeGreaterThan(bottom.length);
      expect(middle).not.toContain("Planet 1");
      ask("page:top");
      expect(rows()).toContain("Planet 1");
    } finally {
      g.__fvWords = words;
      sharedStore.delete("mp.pageScroll");
    }
  });

  it("has every row, in the plan's order, for the one who scrolls", () => {
    const list = drawBoard().els.find((e) => op(e, "list"));
    const [count, key, render] = op(list, "list")[1];
    const rows = range(count).map((i) => draw(render(i - 1)));
    const said = rows.flatMap((r) => r.said);
    const titles = made.planets.flatMap((p) => [
      p.title,
      ...p.stations.flatMap((s) => [
        s.title,
        ...s.ships.flatMap((h) => [h.title, ...h.targets.map((g) => g.title)]),
      ]),
    ]);
    const wanted = new Set(titles);
    expect(said.filter((w) => wanted.has(w))).toEqual(titles);
    expect(new Set(range(count).map((i) => key(i - 1))).size).toBe(count);
    // A locked Target still says who holds it.
    const locked = rows
      .flatMap((r) => r.els)
      .find((e) => op(e, "id")?.[1][0] === "mp-board-tg-P1.SS1.SH1.T1.I1");
    expect(op(locked, "tooltip")[1][0]).toBe("Held by cmd-made-up");
  });
});
