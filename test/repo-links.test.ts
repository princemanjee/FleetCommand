// Every Markdown page renders on GitHub with sound links, and the manuals site published from docs/
// (GitHub Pages) has no broken relative link and is current (P8.SS1.SH1.T73).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  badMermaid,
  checkLink,
  checkRepo,
  idsOf,
  linksOf,
} from "../scripts/check-links.ts";
import {
  findManuals,
  githubRepoUrl,
  linksOutOfManuals,
  renderMarkdown,
} from "../scripts/docs-site.ts";

const root = join(import.meta.dir, "..");

describe("pieces", () => {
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

  test("a site link that leaves docs/manuals goes to GitHub, or one folder further up", () => {
    const html =
      '<a href="../../../GLOSSARY.md">g</a> <a href="../faq/index.html">f</a> <img src="img/a.png">';
    const url = "https://github.com/o/r";
    expect(linksOutOfManuals(html, "user", url)).toBe(
      '<a href="https://github.com/o/r/blob/main/GLOSSARY.md">g</a> <a href="../faq/index.html">f</a> <img src="img/a.png">',
    );
    expect(linksOutOfManuals('<a href="../../dev.md#x">d</a>', "user")).toBe(
      '<a href="../../../dev.md#x">d</a>',
    );
    expect(linksOutOfManuals('<a href="../GLOSSARY.md">g</a>', "", url)).toBe(
      '<a href="https://github.com/o/r/blob/main/docs/GLOSSARY.md">g</a>',
    );
  });

  test("the GitHub address comes from the remote, https or ssh", () => {
    expect(githubRepoUrl("https://github.com/o/r.git\n")).toBe(
      "https://github.com/o/r",
    );
    expect(githubRepoUrl("git@github.com:o/r.git")).toBe(
      "https://github.com/o/r",
    );
    expect(githubRepoUrl("https://example.org/o/r.git")).toBeUndefined();
  });
});

describe("the repository", () => {
  test("every Markdown page and the Pages site link soundly", () => {
    expect(checkRepo(root)).toEqual([]);
  });

  test("the committed site has a page per manual with every heading of its README", () => {
    const src = join(root, "docs", "manuals");
    const site = join(src, "site");
    expect(existsSync(join(site, "index.html"))).toBe(true);
    for (const slug of findManuals(src)) {
      const page = join(site, slug, "index.html");
      expect(existsSync(page)).toBe(true);
      const built = idsOf(readFileSync(page, "utf8"));
      const wanted = idsOf(
        renderMarkdown(readFileSync(join(src, slug, "README.md"), "utf8")),
      );
      const missing = [...wanted].filter((id) => !built.has(id));
      // A failure here means the manuals changed after the site was built: run bun run docs:site.
      expect({ slug, missing }).toEqual({ slug, missing: [] });
    }
  });
});
