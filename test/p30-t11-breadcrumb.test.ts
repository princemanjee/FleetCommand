// Task P30.SS2.SH1.T11: in a narrow header the breadcrumb shortens from its beginning; its last part, where the owner is, stays.
import { afterEach, expect, test } from "bun:test";
import {
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
afterEach(() => {
  setRecordElements(false);
  resetSharedStore();
});

/** Every element with an id that begins with this, in the order drawn. */
function byId(el: Any, start: string, out: Any[] = []) {
  if (!el?.__ops) return out;
  const id = el.__ops.find(([n]: [string]) => n === "id")?.[1][0];
  if (String(id ?? "").startsWith(start)) out.push(el);
  for (const [n, args] of el.__ops)
    if (n === "child" || n === "children")
      for (const c of args.flat()) byId(c, start, out);
  return out;
}

test("the page's own name gives up no room, the project's name does", async () => {
  // @ts-expect-error plain JS module of the FleetView mod
  const bar: Any = await import("../mods/fleet-view/toolbar.js");
  sharedStore.set("mp.view", {
    kind: "project",
    slug: "local:long",
    tab: "plan",
  });
  const header = new bar.Header();
  header.project = {
    slug: "local:long",
    name: "a-spacedock-with-a-very-long-name-for-a-narrow-window",
    agents: [],
    tasks: [],
  };
  setRecordElements(true);
  const crumbs = byId(
    header.render({
      notify: () => {},
      spawn: () => {},
      timer: { after: () => {} },
    }),
    "mp-crumb-",
  );
  setRecordElements(false);
  const ops = crumbs.map((c) => c.__ops.map(([n]: [string]) => n));
  expect(crumbs.length).toBeGreaterThan(1);
  expect(ops.at(-1)).toContain("flex_none");
  for (const o of ops.slice(0, -1)) {
    expect(o).toContain("flex_shrink");
    expect(o).not.toContain("flex_none");
  }
});
