// Task P30.SS2.SH1.T11: the Projects page made every card in each draw, 7,474 element calls for the 27 projects of a real
// fleet, and Herdr stops a draw at about 50 ms. Only the cards near the part on screen are made now; an empty room as high as
// the others stands in their place, so the page keeps its length and every card its place.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { madeUpPlan } from "../dev/made-up-fleet.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const pv: Any = await import(mod("projectsview.js"));
const { projectSummary, pageCounts }: Any = await import(
  mod("projectsmodel.js")
);
const restore = mock.keepModState();
afterAll(restore);

const t = new Proxy({}, { get: () => "#000000" });
let told = 0;
const cx = {
  spawn: () => {},
  notify: () => {
    told++;
  },
  timer: { after: () => {} },
};
const N = 27;
const HIGH = 340;
const GAP = 12;

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const kids = (el: Any): Any[] =>
  ops(el).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? a[0] : [],
  );
const calls = (el: Any): number =>
  ops(el).length + kids(el).reduce((n, c) => n + calls(c), 0);
const find = (el: Any, id: string): Any =>
  arg(el, "id") === id
    ? el
    : kids(el)
        .map((c) => find(c, id))
        .find(Boolean);

beforeEach(() => {
  told = 0;
  const P = pv.projectsPage();
  P.high = undefined;
  const rows = Array.from({ length: N }, (_, i) => {
    const name = `Far${i}`;
    return {
      ...projectSummary({
        slug: `mac:${name}`,
        name,
        path: `/far/${name}`,
        plan: madeUpPlan(name, 42).items,
        agents: [],
      }),
      key: name,
      slug: `mac:${name}`,
      name,
      machine: "mac64",
      machines: [{ machine: "mac64", reach: "in" }],
    };
  });
  Object.assign(P, {
    rows,
    counts: pageCounts(rows),
    at: Date.now(),
    errors: [],
  });
});

/** The page drawn for a reader `top` down a page 900 high; every card made is laid out HIGH high, as the window would. */
function draw(top: number | null, width = 1200) {
  const ws =
    top === null
      ? {}
      : {
          bandFollowed: true,
          pageBand: () => ({ top, bottom: top + 900 }),
          contentW: () => width,
        };
  mock.setRecordElements(true);
  const page = pv.projectsView(ws, t, cx);
  mock.setRecordElements(false);
  const parts = kids(find(page, "mp-pj-list"));
  const cards = parts.filter((c) => /^mp-pj-Far/.test(arg(c, "id")));
  for (const c of cards) arg(c, "on_size_change")?.({ height: HIGH }, cx);
  const high = parts.reduce(
    (n, c) => n + (cards.includes(c) ? HIGH : arg(c, "h")),
    GAP * (parts.length - 1),
  );
  return {
    calls: calls(page),
    names: cards.map((c) => arg(c, "id").slice(6)),
    high,
  };
}

test("only the cards near the part on screen are made", () => {
  draw(0);
  const top = draw(0);
  expect(top.names[0]).toBe("Far0");
  expect(top.names.length).toBeGreaterThanOrEqual(3); // 900 px of 340 each
  expect(top.calls).toBeLessThan(2000);
  draw(4000);
  const mid = draw(4000);
  // Card 12 stands about 4,300 down: on screen. The first and the last are not.
  expect(mid.names).toContain("Far12");
  expect(mid.names).not.toContain("Far0");
  expect(mid.names).not.toContain("Far26");
  expect(mid.calls).toBeLessThan(2500);
});

test("the page keeps its length wherever the reader stands", () => {
  for (let y = 0; y < N * (HIGH + GAP); y += 400) draw(y);
  const long = N * HIGH + (N - 1) * GAP;
  for (const y of [0, 2000, 4000, 9000]) expect(draw(y).high).toBe(long);
});

test("a height that was guessed wrong draws the page once more, a known one does not", () => {
  draw(0);
  expect(told).toBeGreaterThan(0);
  draw(0);
  told = 0;
  draw(0);
  expect(told).toBe(0);
});

test("every card is made where the page cannot say what is on screen, and the last one is reached", () => {
  expect(draw(null).names).toHaveLength(N);
  for (let y = 0; y < N * (HIGH + GAP); y += 400) draw(y);
  expect(draw(N * (HIGH + GAP) - 900).names).toContain("Far26");
});
