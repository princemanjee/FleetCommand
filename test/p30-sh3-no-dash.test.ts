// A lone dash where a value should be reads as a figure that failed (window check: Dashboard and Agents). An empty
// Board column says "none"; an agent with no last activity or no tokens has an empty cell.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) =>
  readFileSync(join(import.meta.dir, "..", "mods", "fleet-view", file), "utf8");

describe("no lone dash for a value", () => {
  test("an empty column of the Dashboard's Board says none", () => {
    expect(source("dashboard.js")).toContain(
      'when(!items.length, (e) => e.child(txt(T.text.xs, t.dim).h(T.h.rowDense).child("none")))',
    );
  });

  test("the Agents table leaves a cell empty", () => {
    expect(source("agentsview.js")).not.toMatch(/: "[–—]"\)/);
  });
});
