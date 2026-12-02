// Every Markdown page renders on GitHub with sound links, and the manuals site published from docs/
// (GitHub Pages) has no broken relative link and is current (P8.SS1.SH1.T73).
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import {
  badMermaid,
  checkLink,
  checkRepo,
  checkSiteLinks,
  idsOf,
  isGeneratedSitePage,
  SITE_PAGES,
  linksOf,
} from "../scripts/check-links.ts";
import {
  findManuals,
  linksOutOfManuals,
  renderMarkdown,
} from "../scripts/docs-site.ts";
import { buildManualsSite } from "../scripts/pages-publish.ts";
import { scratchDir } from "../src/scratch.ts";

const root = join(import.meta.dir, "..");

describe("pieces", () => {
  test("a link into the uncommitted manuals site is sound only for a page the build makes", () => {
    const site = join(root, "docs", "manuals", "site");
    expect(isGeneratedSitePage(root, site)).toBe(true);
    expect(isGeneratedSitePage(root, join(site, "index.html"))).toBe(true);
    expect(isGeneratedSitePage(root, join(site, "user"))).toBe(true);
    expect(isGeneratedSitePage(root, join(site, "user", "index.html"))).toBe(
      true,
    );
    expect(isGeneratedSitePage(root, join(site, "nope", "index.html"))).toBe(
      false,
    );
    expect(isGeneratedSitePage(root, join(root, "docs", "nope.md"))).toBe(
      false,
    );
  });

  test("links and ids come out of rendered HTML", () => {
    const html = renderMarkdown(
      "# A & B\n\n[x](b.md#c) ![p](img/p.png) [w](https://e.org)\n",
    );
    expect(linksOf(html)).toEqual([
      "#a--b",
      "b.md#c",
      "img/p.png",
      "https://e.org",
    ]);
    expect(idsOf(html).has("a--b")).toBe(true);
  });

  test("a mermaid block must be a kind GitHub draws", () => {
    expect(badMermaid("```mermaid\nflowchart LR\nA-->B\n```\n")).toEqual([]);
    expect(
      badMermaid("```mermaid\n%% note\nsequenceDiagram\nA->>B: x\n```\n"),
    ).toEqual([]);
    expect(badMermaid("```mermaid\nnonsense\n```\n")).toEqual(["nonsense"]);
  });

  test("external links pass; missing files, headings and root paths fail", () => {
    const from = join(root, "README.md");
    expect(checkLink(root, from, "https://example.org/x")).toBe("");
    expect(checkLink(root, from, "GLOSSARY.md")).toBe("");
    expect(checkLink(root, from, "#the-command-hierarchy")).toBe("");
    expect(checkLink(root, from, "nope.md")).toContain("missing file");
    expect(checkLink(root, from, "#no-such-heading")).toContain(
      "missing heading",
    );
    expect(checkLink(root, from, "/docs/development.md")).toContain(
      "relative path",
    );
  });

  test("a site page may link to a page Jekyll builds from Markdown, a Markdown page may not", () => {
    const site = join(root, "docs", "manuals", "site", "index.html");
    expect(checkLink(root, site, "../../../about.html")).toBe("");
    expect(checkLink(root, site, "../../../index.html")).toBe("");
    expect(checkLink(root, site, "../../index.html")).toBe("");
    expect(checkLink(root, site, "../../adr/index.html")).toBe("");
    expect(checkLink(root, site, "../../gone.html")).toContain("missing file");
    expect(checkLink(root, site, "../../about.html")).toContain("missing file");
    expect(checkLink(root, site, "../../../README.html")).toContain(
      "missing file",
    );
    const md = join(root, "index.md");
    expect(checkLink(root, md, "about.html")).toContain("missing file");
  });

  test("a site link that leaves docs/manuals goes one folder up, or is named when outside docs/", () => {
    const html =
      '<a href="../../../GLOSSARY.md">g</a> <a href="../../development.md#x">d</a> <a href="../faq/index.html">f</a> <img src="img/a.png">';
    expect(linksOutOfManuals(html, "user")).toBe(
      '<span class="soon">g <small>(GLOSSARY.md in the repository)</small></span> <a href="../../../development.html#x">d</a> <a href="../faq/index.html">f</a> <img src="img/a.png">',
    );
    expect(
      linksOutOfManuals(
        '<a href="../GLOSSARY.md">g</a>',
        "",
        "https://e.org/r",
      ),
    ).toBe('<a href="https://e.org/r/blob/main/docs/GLOSSARY.md">g</a>');
  });
});

describe("the repository", () => {
  test("every Markdown page and the Pages site link soundly", () => {
    expect(checkRepo(root)).toEqual([]);
  });

  test("the built site has a page per manual with every heading of its README, and sound links", () => {
    // The site is not committed (bug B25): build it into a copy the way pages:publish does.
    const copy = scratchDir("repo-links-site-");
    try {
      cpSync(join(root, "docs"), join(copy, "docs"), {
        recursive: true,
        filter: (f) => !f.includes(`${sep}manuals${sep}site`),
      });
      for (const f of SITE_PAGES) cpSync(join(root, f), join(copy, f));
      expect(buildManualsSite(copy)).toEqual([]);
      const src = join(copy, "docs", "manuals");
      const site = join(src, "site");
      for (const slug of findManuals(src)) {
        const page = join(site, slug, "index.html");
        expect(existsSync(page)).toBe(true);
        const built = idsOf(readFileSync(page, "utf8"));
        const wanted = idsOf(
          renderMarkdown(readFileSync(join(src, slug, "README.md"), "utf8")),
        );
        const missing = [...wanted].filter((id) => !built.has(id));
        expect({ slug, missing }).toEqual({ slug, missing: [] });
      }
      expect(checkSiteLinks(copy)).toEqual([]);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
