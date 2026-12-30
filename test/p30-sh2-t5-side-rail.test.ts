// Task P30.SS2.SH2.T5: the mode icons are a view of their own, so that the side list's draw is further from the 50 ms at
// which a draw is stopped. The rows stay in the list's own draw, and are never older than the data.
import { afterAll, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mock: Any = await import("./herdr-mod-mock.ts");
const bar: Any = await import(
  new URL("../mods/fleet-view/sidebar.js", import.meta.url).href
);
const { pageWords }: Any = await import(
  new URL("../mods/fleet-view/drawpace.js", import.meta.url).href
);
const restore = mock.keepModState();
afterAll(restore);

const t = new Proxy({}, { get: () => "#000000" });
/** Every id and word of a built tree; a child that is a view's entity is kept apart. */
function read(el: Any, into = { ids: [] as string[], words: [] as string[] }) {
  if (typeof el === "string") into.words.push(el);
  for (const [name, args] of el?.__ops ?? []) {
    if (name === "id") into.ids.push(String(args[0]));
    if (name === "child" || name === "children")
      for (const c of (args as Any[]).flat()) read(c, into);
  }
  return into;
}
const drawn = <T>(make: () => T): T => {
  mock.setRecordElements(true);
  try {
    return make();
  } finally {
    mock.setRecordElements(false);
  }
};
const side = () =>
  Object.assign(new bar.Sidebar(), {
    projects: [],
    machines: [],
    detail: {},
    expanded: new Set(),
    q: "",
    listsRead: true,
  });

/** A window that makes views: what was made, told to draw again, and put off to after the draw. */
function host() {
  const made: { Kind: Any; props: Any; entity: object }[] = [];
  const told: unknown[] = [];
  const later: ((cx: Any) => void)[] = [];
  const cx: Any = {
    spawn: () => {},
    notify: (e?: unknown) => told.push(e),
    timer: {
      after: (_ms: number, f: (cx: Any) => void) => later.push(f),
      every: () => {},
    },
    new: (Kind: Any, props: Any) => {
      const entity = { view: made.length };
      made.push({ Kind, props, entity });
      return entity;
    },
  };
  const run = () => {
    for (const f of later.splice(0)) f(cx);
  };
  return { made, told, cx, run };
}

test("the mode icons are a view of their own, with all their icons", () => {
  mock.sharedStore.set("mp.view", { kind: "dashboard" });
  const h = host();
  const s = side();
  s.makeRail(h.cx);
  expect(h.made).toHaveLength(1);
  const whole = drawn(() => read(s.render(h.cx)));
  expect(whole.ids.filter((id) => id.startsWith("mp-act-"))).toEqual([]);
  const [{ Kind, props }] = h.made as [(typeof h.made)[number]];
  const rail = new Kind();
  rail.init(props);
  const here = drawn(() =>
    read(s.activityBar(t, { kind: "dashboard" })),
  ).ids.filter((id) => id.startsWith("mp-act"));
  expect(here.length).toBeGreaterThan(5);
  expect(drawn(() => read(rail.render(h.cx))).ids).toEqual(
    expect.arrayContaining(here),
  );
});

test("what no shared value holds is told to the icons' view", () => {
  mock.sharedStore.set("mp.view", { kind: "dashboard" });
  const h = host();
  const s = side();
  s.makeRail(h.cx);
  const entity = h.made[0]?.entity;
  drawn(() => s.render(h.cx));
  h.run();
  drawn(() => s.render(h.cx));
  h.run();
  expect(h.told).not.toContain(entity);
  s.actSel = "decisions";
  drawn(() => s.render(h.cx));
  h.run();
  expect(h.told).toContain(entity);
});

test("a row is in the draw that follows its data, never a kept one", () => {
  mock.sharedStore.set("mp.view", { kind: "project", slug: "a", tab: "plan" });
  const h = host();
  const s = side();
  s.makeRail(h.cx);
  const project = (name: string) => ({ slug: "a", name, agents: [] });
  s.projects = [project("Old name")];
  expect(drawn(() => read(s.render(h.cx))).words).toContain("Old name");
  s.projects = [project("New name")];
  const words = drawn(() => read(s.render(h.cx))).words;
  expect(words).toContain("New name");
  expect(words).not.toContain("Old name");
});

// The check reads a part's words in their order: after the list's, the mailbox's number was the last project's.
test("the icons' words stand before the list's, as when the list drew them", () => {
  const h = host();
  const s = side();
  s.makeRail(h.cx);
  const G = globalThis as Any;
  const was = G.__fvWords;
  const view = {};
  const own = { words: ["SPACEDOCKS", "sample-site"], els: [], marks: [] };
  G.__fvWords = { on: true, parts: new Map([[view, own]]) };
  try {
    const rail = s.parts.places.get("rail");
    rail.shown = 0;
    rail.copies[0].said = { words: ["6"], els: [], marks: [] };
    Object.assign(s.parts, { on: true, view });
    pageWords(s.parts);
    pageWords(s.parts);
    expect(own.words).toEqual(["6", "SPACEDOCKS", "sample-site"]);
  } finally {
    G.__fvWords = was;
  }
});
