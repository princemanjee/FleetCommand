// The marketing layout (P24.SS2.SH1.T1): _layouts/home.html and its includes draw the page as the owner chose.
// Hyperreal 3D is the stage and Terminal the screen (D1), the page opens at hue 263 in Hybrid (dusk) with
// Terminal dark (D2, D3) even without JavaScript, one Prism panel per page (D12), and the main menu carries
// Product, Features, Savings, Docs, GitHub and the install call to action (spec, Page sections).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(repo, rel), "utf8");
const layout = read("_layouts/home.html");
const named = (text: string) =>
  [...text.matchAll(/\{%\s*include\s+([\w.-]+)/g)].map((m) => m[1] ?? "");
const includes = named(layout);
/** The layout with every include it names, and theirs in turn (as Jekyll draws it). */
function expand(text: string, seen = new Set<string>()): string {
  return [
    text,
    ...named(text)
      .filter((i) => !seen.has(i) && seen.add(i))
      .map((i) => expand(read(`_includes/${i}`), seen)),
  ].join("\n");
}
const drawn = expand(layout);

describe("home layout", () => {
  test("every include it names exists", () => {
    expect(includes.length).toBeGreaterThan(10);
    for (const i of includes)
      expect(existsSync(join(repo, "_includes", i))).toBe(true);
  });

  test("opens in Hybrid (dusk) from the markup alone, Terminal parts dark", () => {
    expect(layout).toMatch(/<html[^>]*data-theme="hybrid"/);
    const terminals = [...drawn.matchAll(/class="ds-terminal[^"]*"([^>]*)>/g)];
    expect(terminals.length).toBeGreaterThan(0);
    for (const t of terminals) expect(t[1]).toContain('data-theme="dark"');
  });

  test("the theme script opens at hue 263 in Hybrid and colours Terminal from the same Prism state", () => {
    const js = read("assets/js/home-theme.js");
    expect(js).toContain('hue: 263, mode: "hybrid"');
    expect(js).toContain("T.engine.terminal(terminalState(s))");
    expect(js).toContain("E.subscribe(paintGuests)");
  });

  test("one Prism control panel per page, and Terminal's own panel is never mounted", () => {
    expect(drawn.match(/data-prism-panel/g)?.length).toBe(1);
    expect(read("assets/js/home-theme.js")).not.toContain("Terminal.Prism");
  });

  test("the main menu carries Product, Features, Savings, Docs, GitHub and Install", () => {
    const nav = read("_includes/home-nav.html");
    for (const label of [
      ">Product<",
      ">Features<",
      ">Savings<",
      ">Docs<",
      ">GitHub<",
      ">Install<",
    ])
      expect(nav).toContain(label);
    expect(nav).toContain("docs/index.html");
  });

  test("the home page draws every section of the spec, each with words to read without JavaScript", () => {
    for (const id of [
      "product",
      "story-bug",
      "areas",
      "features",
      "savings",
      "your-fleet",
      "how-it-works",
      "numbers",
      "works-with",
      "install",
      "questions",
    ])
      expect(drawn).toContain(`id="${id}"`);
    const preview = read("home-preview/index.md");
    expect(preview).toMatch(/^layout: home$/m);
    expect(preview).toMatch(/^home_sections: true$/m);
  });

  test("the live home page keeps its own layout until the home page Task switches it (no placeholders at the root)", () => {
    expect(read("index.md")).not.toMatch(/^layout: home$/m);
    expect(read("home-preview/index.md")).toMatch(/^preview: true$/m);
    expect(read("_includes/home-head.html")).toContain(
      '{% if page.preview %}<meta name="robots" content="noindex">',
    );
  });

  test("loads nothing from another site but the site's tag", () => {
    const loads = [...drawn.matchAll(/(?:src|href)="(https?:[^"]+)"/g)]
      .map((m) => m[1] ?? "")
      .filter((u) => !u.startsWith("https://github.com/"));
    expect(loads).toEqual([
      "https://www.googletagmanager.com/gtm.js?id=GTM-PP83SZB6",
    ]);
  });
});
