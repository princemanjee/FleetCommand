// The independent review's send-back of the site (supervisor's messages 0004 and 0005, P24.SS3.SH1.T3).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");

describe("one true figure each on the home page", () => {
  const value = read("_includes/home-value.html");

  test("the headline drop is the one the pictures carry: 18 Dec, cut to a whole number (92%)", () => {
    expect(value).toContain('rows | where: "id", "dec-18" | first');
    expect(value).toContain("first.percent | minus: last.percent | floor");
    // 13-15 Dec $472 for 9 tasks against 18 Dec $331 for 85
    expect(Math.floor(100 - (331 / 85 / (472 / 9)) * 100)).toBe(92);
  });

  test("the period, the merge count, the job heading, the money claim and the ranks say what is shown", () => {
    expect(value).not.toContain("last 30 days.");
    expect(value).toContain("from 13 to 20 December 2026");
    expect(read("_includes/home-numbers.html")).toContain(
      "merges by the merge command, on one machine",
    );
    expect(read("_includes/home-areas.html")).not.toContain("take five tools");
    expect(read("_includes/home-savings.html")).not.toContain(
      "and none is in money",
    );
    expect(read("_includes/home-how.html")).toContain(
      "the diagram below draws every rank",
    );
    // the "Same work" picture sat above a note saying this was not a controlled test
    expect(read("_data/home_art.yml")).not.toContain(
      "file: hero-cost-per-task.webp",
    );
  });
});

describe("percentages only (owner, 26 December 2026)", () => {
  const money = /\$\s?\d|\d dollars|\busd\b/i;

  test("no money in Home's data, its includes or the link preview", () => {
    for (const f of [
      "_data/home_value.yml",
      "_data/home_art.yml",
      "_includes/home-value.html",
      "_includes/home-head.html",
      "index.md",
    ])
      expect(read(f), f).not.toMatch(money);
  });

  test("the screens that show money, and the pictures that were wrong, are off Home", () => {
    const art = read("_data/home_art.yml");
    for (const f of [
      "shot-dashboard",
      "shot-spend",
      "typical-week-vs-fleet",
      "ranks-chain-of-command",
      "savings-stack",
    ])
      expect(art, f).not.toContain(`file: ${f}.webp`);
  });

  test("About's table has every rank of src/chain.ts", async () => {
    const { CHAIN_RANKS, RANKS } = await import("../src/chain.ts");
    for (const r of CHAIN_RANKS)
      expect(read("about.md"), r).toContain(`| ${RANKS[r].title} |`);
  });
});

describe("phones, keys and footers", () => {
  test("on a narrow screen the theme button sits in the page, not over the text", () => {
    expect(read("assets/css/home.css")).toContain(
      ".home-prism .hyp-prism-trigger {\n    position: relative;",
    );
  });

  test("Escape closes the theme panel and the docs menu", () => {
    expect(read("assets/js/home-theme.js")).toContain('e.key !== "Escape"');
    expect(read("_layouts/default.html")).toContain('e.key!=="Escape"');
  });

  test("the docs tables stack on a phone and wrap on a wide screen", () => {
    expect(read("_layouts/default.html")).toContain('"data-label"');
    expect(read("assets/css/fleet.css")).toContain("attr(data-label)");
  });

  test("the manuals site folds its contents on a phone, says how many results it shows, and names Linux", () => {
    const src = read("scripts/docs-site.ts");
    expect(src).toContain('<details class="contents" open>');
    expect(src).toContain("showing the first 60");
    expect(read("_includes/footer.html")).toContain("macOS, Windows and Linux");
  });

  test("the old design page has a phone layout and claims no provider count", () => {
    const html = read("docs/readme.html");
    expect(html).toContain('name="viewport"');
    expect(html).not.toContain("375 Providers");
  });

  test("a diagram opens large, on the site and in the manuals", () => {
    expect(read("_layouts/default.html")).toContain(
      "assets/js/diagram-zoom.js",
    );
    expect(read("scripts/docs-site.ts")).toContain("DIAGRAM_ZOOM");
    expect(read("assets/js/diagram-zoom.js")).toContain("showModal()");
  });

  test("an index term that is a command option keeps both dashes", () => {
    for (const slug of ["faq", "support"])
      expect(read(`docs/manuals/${slug}/README.md`)).not.toMatch(
        /^- \*\*[^`*]*--/m,
      );
  });

  test("the phase 0 report publishes no spend, token count or memory size", () => {
    const report = read("docs/qpu/phase0-report.md");
    expect(report).not.toMatch(/\$\d|billion|GiB|\d{1,3}(,\d{3}){2,}/);
  });
});
