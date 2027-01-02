// Task P39.SS2.SH2.T8: in the LCARS look, the first look of a window, the Plan page stood without its rows after 3 s.
// They were drawn in blocks, each a view of its own, drawn a frame after the page and shown a frame later still, and a
// window nobody sees draws a frame seldom. A short list is drawn with the page.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
await import("./herdr-mod-mock.ts");
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const pace: Any = await import(mod("drawpace.js"));
const edit: Any = await import(mod("planeditview.js"));

/** How many of `n` rows the page's own draw makes, on a page that can draw rows in blocks. */
function madeByThePage(n: number) {
  const host: Any = { navPush() {} };
  const o: Any = {
    host,
    ns: "plan",
    blocks: pace.newParts("tree plan local:Alpha"),
    names: (level: string) => level,
    view: { byId: new Map() },
    ctx: null,
    sel: null,
    sort: "manual",
    close() {},
  };
  const rows = Array.from({ length: n }, (_, i) => ({
    id: `P${i}`,
    parent: null,
    depth: 0,
    item: { id: `P${i}`, level: "epic", title: `Planet ${i}`, status: "todo" },
  }));
  let made = 0;
  edit.planRows(
    o,
    {},
    rows,
    (r: Any) => {
      made++;
      return r.id;
    },
    24,
    0,
    () => [],
  );
  return made;
}

describe("the Plan page's rows", () => {
  test("a short list is all there in the page's own draw; a long one is left to its blocks", () => {
    expect(madeByThePage(7)).toBe(7);
    expect(madeByThePage(edit.SHORT_ROWS ?? 12)).toBe(12);
    expect(madeByThePage(13)).toBe(0);
  });
});
