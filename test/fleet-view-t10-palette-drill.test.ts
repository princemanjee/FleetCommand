// Task P8.SS1.SH1.T10, seen in the owner's window: in the palette, clicking a row's "→ actions" hint opened the item
// (the row's own click) instead of its actions. The hint now drills in, as → does.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const src = readFileSync(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "palette.js"),
  "utf8",
);

describe("palette: clicking '→ actions' drills in (T10)", () => {
  it("the hint has its own click that stops the row's and drills", () => {
    expect(src).toContain(".id(`hvpl-drill-${i}`)");
    expect(src).toContain(
      '.on_mouse_down("left", (_e, cx) => cx.stop_propagation())',
    );
    expect(src).toContain(
      ".on_click((_e, cx) => { cx.stop_propagation(); cx.spawn(async (cx) => this.drill(e, cx)); })",
    );
  });
});
