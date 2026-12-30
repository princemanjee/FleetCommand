// Task P30.SS2.SH1.T11: "Expand sidebar" and "Collapse sidebar" do what they say, also when the list has moved since they were
// drawn (a page with an open list was just opened): the press folded the list and the page then kept it folded.
import { afterEach, expect, test } from "bun:test";
import {
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
// @ts-expect-error plain JS module of the FleetView mod
const bar: Any = await import("../mods/fleet-view/toolbar.js");
afterEach(() => {
  setRecordElements(false);
  bar.endSlide(bar.LEFT.id);
  resetSharedStore();
});
const find = (el: Any, id: string): Any => {
  if (!el?.__ops) return null;
  if (el.__ops.some(([n, a]: Any) => n === "id" && a[0] === id)) return el;
  for (const [n, args] of el.__ops)
    if (n === "child" || n === "children")
      for (const c of args.flat()) {
        const hit = find(c, id);
        if (hit) return hit;
      }
  return null;
};
/** A press on the button as it is drawn while the list is `folded`, made when the list is `now` folded or not. */
const press = (id: string, folded: boolean, now: boolean) => {
  sharedStore.set("mp.view", { kind: "project", slug: "a", tab: "plan" });
  sharedStore.set(bar.LEFT.key, folded);
  setRecordElements(true);
  const el = find(new bar.Lights().render({ notify: () => {} }), id);
  setRecordElements(false);
  const click = el.__ops.find(([n]: [string]) => n === "on_click")[1][0];
  sharedStore.set(bar.LEFT.key, now);
  click({}, { notify: () => {}, timer: { after: () => {} } });
  bar.endSlide(bar.LEFT.id);
  return {
    folded: bar.isCollapsed(bar.LEFT),
    kept: (sharedStore.get("mp.modeLayout") as Any)?.projects?.left,
  };
};

test("Expand opens a folded list and leaves an open one open", () => {
  expect(press("mp-logo-rail", true, true)).toEqual({
    folded: false,
    kept: "open",
  });
  resetSharedStore();
  expect(press("mp-logo-rail", true, false).folded).toBe(false);
});
test("Collapse folds an open list and leaves a folded one folded", () => {
  expect(press("mp-collapse-left", false, false)).toEqual({
    folded: true,
    kept: "rail",
  });
  resetSharedStore();
  expect(press("mp-collapse-left", false, true).folded).toBe(true);
});
