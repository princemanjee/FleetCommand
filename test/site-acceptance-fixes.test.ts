// Defects the site acceptance walk-through found in Chrome (P24.SS3.SH1.T3): text below AA contrast, and docs
// pages that scrolled sideways on a phone because a long inline code word could not wrap.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");

describe("acceptance fixes", () => {
  test("a product shot's title has its own colour on its dark bar, in every light setting", () => {
    expect(read("assets/css/home.css")).toMatch(
      /\.home-shot-bar b \{[^}]*color: #c9d1e3;/,
    );
  });

  test("a long inline code word wraps in the docs and the manuals site; code blocks still scroll", () => {
    for (const path of ["assets/css/fleet.css", "scripts/docs-site.ts"]) {
      const css = read(path);
      expect(css).toContain("code{overflow-wrap:break-word}");
      expect(css).toContain("pre code{overflow-wrap:normal}");
    }
  });

  test("diagram edge labels are white on their grey box (AA)", () => {
    expect(read("assets/css/fleet.css")).toContain(
      ".edgeLabel p{color:#fff!important}",
    );
  });

  test("no table on the site's pages has an empty column heading", () => {
    for (const path of ["about.md", "docs/development.md"])
      expect(read(path)).not.toMatch(/^\| \|.*\r?\n\| -/m);
  });
});
