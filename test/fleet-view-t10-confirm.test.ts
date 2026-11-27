// Task P8.SS1.SH1.T10, seen in the owner's window: Delete Project's "Are you sure?" lasts 3 s; a slower second click
// only armed it again and nothing said so, so the project was never deleted and no message showed.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const src = readFileSync(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "workspace.js"),
  "utf8",
);
const fn = src.slice(
  src.indexOf("  confirmButton(t, id, label"),
  src.indexOf("  clipChange(cx, fn)"),
);

describe("a confirm that ran out says so (T10)", () => {
  it("goes back to its label after 3 s and remembers it ran out", () => {
    expect(fn).toContain("cx.timer.after(3000");
    expect(fn).toContain(
      "this.confirm = null; this.confirmGone = { id, at: Date.now() };",
    );
  });
  it("a late click says to click again, then arms it", () => {
    expect(fn).toContain("toast(`Click ${label} again to confirm`");
    expect(fn.indexOf("toast(`Click ${label} again")).toBeLessThan(
      fn.indexOf("this.confirm = id;"),
    );
  });
});
