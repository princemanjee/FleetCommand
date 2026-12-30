// Task P30.SS2.SH2.T5: the Projects page builds every card in one draw, and a draw has about 50 ms. A draw's time goes with
// the calls made on its elements, so they are counted here for cards like those of the made-up fleet.
import { afterAll, expect, test } from "bun:test";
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
const { T }: Any = await import(mod("tokens.js"));
const restore = mock.keepModState();
afterAll(restore);

const t = new Proxy({}, { get: () => "#000000" });
const cx = { spawn: () => {}, notify: () => {}, timer: { after: () => {} } };

interface Seen {
  calls: number;
  elements: number;
  words: string[];
}
/** What the tree under `el` took to build and says. */
function look(el: Any, into: Seen = { calls: 0, elements: 0, words: [] }) {
  if (typeof el === "string") into.words.push(el);
  if (!el?.__ops) return into;
  into.elements++;
  for (const [name, args] of el.__ops) {
    into.calls++;
    if (name === "child") look(args[0], into);
    if (name === "children") for (const c of args[0] as Any[]) look(c, into);
  }
  return into;
}
const rows = () =>
  Array.from({ length: 27 }, (_, i) => {
    const name = `Far${i}`;
    const plan = madeUpPlan(name, 42);
    for (const x of plan.items.filter((y: Any) => y.level === "task").slice(-8))
      Object.assign(x, { status: "blocked", blocked_reason: "Waits" });
    return {
      ...projectSummary({
        slug: `mac:${name}`,
        name,
        path: `/far/${name}`,
        plan: plan.items,
        agents: [],
      }),
      key: name,
      slug: `mac:${name}`,
      name,
      machine: "mac64",
      machines: [{ machine: "mac64", reach: "in" }],
    };
  });

/** The cards of the Projects page, as built for the made-up rows. */
function drawn(): Any[] {
  const P = pv.projectsPage();
  const made = rows();
  Object.assign(P, {
    rows: made,
    counts: pageCounts(made),
    at: Date.now(),
    errors: [],
  });
  mock.setRecordElements(true);
  const page = pv.projectsView({}, t, cx);
  mock.setRecordElements(false);
  const list = (el: Any): Any =>
    el?.__ops?.some(
      ([n, a]: [string, Any[]]) => n === "id" && a[0] === "mp-pj-list",
    )
      ? el
      : el?.__ops
          ?.filter(([n]: [string]) => n === "child")
          .map(([, a]: [string, Any[]]) => list(a[0]))
          .find(Boolean);
  const cards = list(page).__ops.find(
    ([n]: [string]) => n === "children",
  )[1][0];
  return cards;
}
const has = (el: Any, name: string, arg?: unknown) =>
  el.__ops.some(
    ([n, a]: [string, unknown[]]) =>
      n === name && (arg === undefined || a[0] === arg),
  );

// 305 calls a card before this task, 273 now.
test("a card sets its lines' text style once, and says all it said", () => {
  const cards = drawn();
  expect(cards).toHaveLength(27);
  const [card] = cards;
  const s = look(card);
  expect(s.calls).toBeLessThanOrEqual(275);
  expect(has(card, "text_size", T.text.sm)).toBe(true);
  expect(has(card, "text_color")).toBe(true);
  expect(has(card, "whitespace_normal")).toBe(true);
  const said = s.words.join("\n");
  for (const words of ["Far0", "All Tasks", "Waiting on", "Next", "mac64"])
    expect(said).toContain(words);
});
