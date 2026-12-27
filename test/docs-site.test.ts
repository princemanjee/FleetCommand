// The manuals site (`bun run docs:site`, P1.SS2.SH1.T20): links, platform sections, the index of
// terms, the search index, a full build from a stand-in manuals folder, and the real manuals.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSite,
  checkManual,
  findManuals,
  githubSlug,
  headingsOf,
  loadManual,
  markUnbuilt,
  mermaidBlocks,
  mermaidPath,
  parseIndex,
  platformOf,
  renderMarkdown,
  rewriteLinks,
  searchEntries,
  termsPage,
  VERSION,
  wrapPlatforms,
} from "../scripts/docs-site.ts";

const tmp = mkdtempSync(join(tmpdir(), "docs-site-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("pieces", () => {
  test("README.md links point at index.html, other links stay", () => {
    const html = rewriteLinks(
      '<a href="../user/README.md#on-a-mac">x</a> <a href="README.md">y</a> <a href="quick-start/README.md">z</a> <a href="https://e.org/README.md.txt">w</a> <a href="#a">v</a>',
    );
    expect(html).toContain('href="../user/index.html#on-a-mac"');
    expect(html).toContain('href="index.html"');
    expect(html).toContain('href="quick-start/index.html"');
    expect(html).toContain('href="#a"');
  });

  test("a link to a manual not built yet becomes plain text", () => {
    const html = markUnbuilt(
      '<a href="faq/index.html">FAQ</a> <a href="../user/index.html#x">User</a> <a href="../quick-start/index.html">QS</a>',
      ["quick-start"],
    );
    expect(html).toContain(
      '<span class="soon">FAQ <small>(not written yet)</small></span>',
    );
    expect(html).toContain('<span class="soon">User');
    expect(html).toContain('<a href="../quick-start/index.html">QS</a>');
  });

  test("heading ids match GitHub's, so links written for GitHub work", () => {
    expect(githubSlug("15. Tokens & Access")).toBe("15-tokens--access");
    expect(githubSlug("5. Tests with a throwaway FLEET_HOME")).toBe(
      "5-tests-with-a-throwaway-fleet_home",
    );
    expect(githubSlug("On Windows (PC)")).toBe("on-windows-pc");
    const h = headingsOf(
      renderMarkdown(
        "## 15. Tokens & Access\n\n## Use `FLEET_HOME`\n\n## On a Mac\n\n## On a Mac\n",
      ),
    );
    expect(h.map((x) => x.id)).toEqual([
      "15-tokens--access",
      "use-fleet_home",
      "on-a-mac",
      "on-a-mac-1",
    ]);
  });

  test("an index of terms may be a table, under Index of Terms", () => {
    const terms = parseIndex(
      "# M\n\n## Index of Terms\n\n| Term | Role | Covered in |\n| --- | --- | --- |\n| Admiral | Epic lead | [Plan](#plan), [Steer](#steer) |\n| Loose | no link | none |\n",
    );
    expect(terms).toEqual([
      {
        term: "Admiral",
        links: [
          { label: "Plan", anchor: "#plan" },
          { label: "Steer", anchor: "#steer" },
        ],
      },
    ]);
  });

  test("a mermaid block becomes a pre.mermaid with its text", () => {
    const html = mermaidBlocks(
      renderMarkdown("```mermaid\ngraph TD\n  A-->B\n```\n"),
    );
    expect(html).toContain('<pre class="mermaid">graph TD\n  A--&gt;B\n</pre>');
    expect(html).not.toContain("language-mermaid");
  });

  test("platform headings are found by their exact words", () => {
    expect(platformOf("On a Mac")).toBe("mac");
    expect(platformOf("On Windows (PC)")).toBe("pc");
    expect(platformOf("On a Mackerel")).toBeUndefined();
  });

  test("platform sections are wrapped up to the next heading of the same level", () => {
    const html = wrapPlatforms(
      renderMarkdown(
        "# T\n\n## Install\n\n### On a Mac\n\nbrew\n\n#### Detail\n\nmac detail\n\n### On Windows (PC)\n\nwinget\n\n## Next\n\nshared\n",
      ),
    );
    const mac = html.indexOf('data-platform="mac"');
    const pc = html.indexOf('data-platform="pc"');
    expect(mac).toBeGreaterThan(0);
    expect(pc).toBeGreaterThan(mac);
    const macPart = html.slice(mac, pc);
    expect(macPart).toContain("brew");
    expect(macPart).toContain("mac detail");
    expect(macPart).toContain("</section>");
    const pcPart = html.slice(pc);
    expect(pcPart.indexOf("</section>")).toBeLessThan(pcPart.indexOf("shared"));
    expect((html.match(/<section/g) ?? []).length).toBe(2);
    expect((html.match(/<\/section>/g) ?? []).length).toBe(2);
  });

  test("a platform section at the end of the page is closed", () => {
    const html = wrapPlatforms(renderMarkdown("## On a Mac\n\nlast\n"));
    expect(html.trim().endsWith("</section>")).toBe(true);
  });

  test("headings carry the platform of the section they sit in", () => {
    const h = headingsOf(
      renderMarkdown("## A\n\n## On a Mac\n\n### Inside\n\n## B\n"),
    );
    expect(h.map((x) => [x.text, x.platform])).toEqual([
      ["A", undefined],
      ["On a Mac", "mac"],
      ["Inside", "mac"],
      ["B", undefined],
    ]);
  });

  test("the index section gives terms and their links", () => {
    const terms = parseIndex(
      "# M\n\n## Index\n\n- **Berth** — [Words](#words), [Set up](#set-up)\n- `fleetctl` [Install](#install)\n- Nothing here\n\n## After\n\n- **Not** [x](#x)\n",
    );
    expect(terms).toEqual([
      {
        term: "Berth",
        links: [
          { label: "Words", anchor: "#words" },
          { label: "Set up", anchor: "#set-up" },
        ],
      },
      { term: "fleetctl", links: [{ label: "Install", anchor: "#install" }] },
      { term: "Nothing here", links: [] },
    ]);
  });

  test("search entries hold each section's words and platform, without diagrams", () => {
    const html = mermaidBlocks(
      renderMarkdown(
        "# Guide\n\nintro words\n\n## On a Mac\n\nopen Terminal\n\n```mermaid\ngraph TD\nSecretNode-->B\n```\n",
      ),
    );
    const e = searchEntries("guide", "Guide", html);
    expect(e[0]).toMatchObject({
      heading: "Guide",
      anchor: "guide",
      text: "intro words",
    });
    expect(e[1]).toMatchObject({
      heading: "On a Mac",
      platform: "mac",
      text: "open Terminal",
    });
  });

  test("the combined index merges a term across manuals, A to Z", () => {
    const html = termsPage([
      {
        slug: "a",
        title: "Alpha",
        html: "",
        headings: [],
        terms: [
          { term: "zeta", links: [{ label: "Z", anchor: "#z" }] },
          { term: "Berth", links: [{ label: "B1", anchor: "#b1" }] },
        ],
      },
      {
        slug: "b",
        title: "Beta",
        html: "",
        headings: [],
        terms: [{ term: "berth", links: [{ label: "B2", anchor: "#b2" }] }],
      },
    ]);
    expect(html.indexOf("Berth")).toBeLessThan(html.indexOf("zeta"));
    expect(html).toContain('href="a/index.html#b1"');
    expect(html).toContain('href="b/index.html#b2"');
    expect((html.match(/<dt>/g) ?? []).length).toBe(2);
  });
});

describe("a build from a stand-in manuals folder", () => {
  const src = join(tmp, "manuals");
  const out = join(src, "site");
  mkdirSync(join(src, "quick-start", "img"), { recursive: true });
  mkdirSync(join(src, "faq"), { recursive: true });
  mkdirSync(join(src, "pc-notes"), { recursive: true });
  writeFileSync(join(src, "pc-notes", "quick-start.md"), "# not a manual\n");
  writeFileSync(
    join(src, "README.md"),
    "# Manuals\n\n- [Quick Start](quick-start/README.md)\n- [FAQ](faq/README.md)\n",
  );
  writeFileSync(join(src, "quick-start", "img", "tasks.png"), "png");
  writeFileSync(
    join(src, "quick-start", "README.md"),
    "# Quick Start\n\n## Contents\n\n- [Install](#install)\n\n## Install\n\nshared step\n\n### On a Mac\n\nRun brew zanzibar.\n\n![Tasks](img/tasks.png)\n\n### On Windows (PC)\n\nRun winget quokka.\n\n```mermaid\ngraph LR\nA-->B\n```\n\nSee the [FAQ](../faq/README.md#why).\n\n## Index\n\n- **Install** — [Install](#install)\n",
  );
  writeFileSync(
    join(src, "faq", "README.md"),
    "# FAQ\n\n## Contents\n\n- [Why](#why)\n\n## Why\n\nBecause.\n\n## Index\n\n- **Install** — [Why](#why)\n",
  );
  const r = buildSite({ src, out, mermaidJs: mermaidPath() });

  test("it finds the manuals in reading order and skips the rest", () => {
    expect(findManuals(src)).toEqual(["quick-start", "faq"]);
    expect(r.manuals).toEqual(["quick-start", "faq"]);
    expect(r.problems).toEqual([]);
  });

  test("it writes every page, the search index, the assets and the pictures", () => {
    for (const f of [
      "index.html",
      "terms.html",
      "search-index.js",
      "assets/site.css",
      "assets/site.js",
      "assets/mermaid.min.js",
      "quick-start/index.html",
      "quick-start/img/tasks.png",
      "faq/index.html",
    ])
      expect(existsSync(join(out, f))).toBe(true);
    expect(existsSync(join(out, "pc-notes"))).toBe(false);
  });

  test("a manual page has its own contents, the filter, the search box and nothing from the network", () => {
    const html = readFileSync(join(out, "quick-start", "index.html"), "utf8");
    expect(html).toContain("On this page");
    expect(html).toContain('href="#install"');
    expect(html).toContain('data-only="mac"');
    expect(html).toContain('data-only="pc"');
    expect(html).toContain('id="q"');
    expect(html).toContain('<pre class="mermaid">');
    expect(html).toContain('href="../faq/index.html#why"');
    expect(html).toContain('<section class="platform" data-platform="mac">');
    expect(html).toContain('src="../assets/mermaid.min.js"');
    // The one network request is the site-wide Google Tag Manager tag (P11.SS1.SH1.T1).
    expect(
      html.split("googletagmanager.com/gtm.js?id=GTM-PP83SZB6").length - 1,
    ).toBe(1);
    expect(
      html.replace(
        'src="https://www.googletagmanager.com/gtm.js?id=GTM-PP83SZB6"',
        "",
      ),
    ).not.toMatch(/(src|href)="https?:/);
    expect(html).toContain('href="../../../index.html">Docs library</a>');
    expect(html).toContain(`FleetCommand ${VERSION}`);
  });

  // The page is black whatever the system's light setting, so a light diagram loses its lines.
  test("diagrams are drawn dark whatever the system's light setting", () => {
    const js = readFileSync(join(out, "assets", "site.js"), "utf8");
    expect(js).toContain('mermaid.initialize({startOnLoad:true,theme:"dark"');
    expect(js).not.toContain("prefers-color-scheme");
  });

  test("the search index covers every manual, with platform tags", () => {
    const js = readFileSync(join(out, "search-index.js"), "utf8");
    const entries = JSON.parse(
      js.replace(/^window\.SEARCH_INDEX=/, "").replace(/;\s*$/, ""),
    );
    const mac = entries.find((e: { text: string }) =>
      e.text.includes("zanzibar"),
    );
    const pc = entries.find((e: { text: string }) => e.text.includes("quokka"));
    expect(mac).toMatchObject({
      manual: "quick-start",
      platform: "mac",
      anchor: "on-a-mac",
    });
    expect(pc).toMatchObject({
      manual: "quick-start",
      platform: "pc",
      anchor: "on-windows-pc",
    });
    expect(entries.some((e: { manual: string }) => e.manual === "faq")).toBe(
      true,
    );
  });

  test("the index of terms joins both manuals' entries for a term", () => {
    const html = readFileSync(join(out, "terms.html"), "utf8");
    expect(html).toContain('href="quick-start/index.html#install"');
    expect(html).toContain('href="faq/index.html#why"');
  });

  test("the home page links to every manual's page", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain('href="quick-start/index.html"');
    expect(html).toContain('href="faq/index.html"');
  });

  test("a broken heading link, a missing picture, no contents and no index are problems", () => {
    mkdirSync(join(src, "bad"), { recursive: true });
    writeFileSync(
      join(src, "bad", "README.md"),
      "# Bad\n\n[x](#nowhere)\n\n![p](img/none.png)\n",
    );
    const p = checkManual(src, loadManual(src, "bad"));
    expect(p).toContain("bad: link to missing heading #nowhere");
    expect(p).toContain("bad: missing picture img/none.png");
    expect(p).toContain("bad: no table of contents heading");
    expect(p).toContain("bad: no index of terms");
    rmSync(join(src, "bad"), { recursive: true, force: true });
  });
});

describe("the real manuals", () => {
  const src = join(import.meta.dir, "..", "docs", "manuals");
  test("the home lists every manual folder", () => {
    const home = readFileSync(join(src, "README.md"), "utf8");
    for (const slug of findManuals(src))
      expect(home).toContain(`${slug}/README.md`);
  });
  test("every manual has contents, an index, sound heading links and its pictures", () => {
    for (const slug of findManuals(src))
      expect(checkManual(src, loadManual(src, slug))).toEqual([]);
  });
});
