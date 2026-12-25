// The GitHub Pages site at the repo root, with the docs library in docs/ (P8.SS1.SH1.T74, T76): with no Ruby here, these check what
// Jekyll on GitHub Pages would trip on, and that every navigation link is a page the site builds.
import { afterAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { buildSite, mermaidPath } from "../scripts/docs-site.ts";
import {
  type Config,
  checkLiquid,
  checkPagesSite,
  FOLDER_INDEXES,
  folderIndex,
  frontMatter,
  glossaryPage,
  type NavGroup,
  siteUrls,
  urlOf,
} from "../scripts/pages-site.ts";

const repo = join(import.meta.dir, "..");
const docs = join(repo, "docs");

describe("the site in this repository", () => {
  test("has no problem that would break the GitHub Pages build or leave a dead nav link", () => {
    expect(checkPagesSite(repo)).toEqual([]);
  });

  test("links every doc library from its navigation", () => {
    const nav = Bun.YAML.parse(
      readFileSync(join(repo, "_data", "nav.yml"), "utf8"),
    ) as NavGroup[];
    const urls = nav.flatMap((g) => g.links.map((l) => l.url));
    for (const u of [
      "/",
      "/about.html",
      "/creator.html",
      "/docs/",
      "/docs/manuals/site/index.html",
      "/docs/manuals/quick-start/",
      "/docs/manuals/installation/",
      "/docs/manuals/user/",
      "/docs/manuals/how-to/",
      "/docs/manuals/instructions/",
      "/docs/manuals/technical/",
      "/docs/manuals/development/",
      "/docs/manuals/faq/",
      "/docs/manuals/support/",
      "/docs/operator-guide.html",
      "/docs/development.html",
      "/docs/decisions.html",
      "/docs/adr/",
      "/docs/glossary.html",
    ])
      expect(urls).toContain(u);
  });

  test("uses only what GitHub Pages builds by itself", () => {
    const config = Bun.YAML.parse(
      readFileSync(join(repo, "_config.yml"), "utf8"),
    ) as Config;
    expect(config.theme).toBeUndefined();
    expect(config.remote_theme).toBeUndefined();
    expect(config.baseurl).toBe("/FleetCommand");
    expect(config.fleet_version).toBe(
      JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version,
    );
  });

  test("marks the creator page as a draft for the owner to review", () => {
    const fm = frontMatter(readFileSync(join(repo, "creator.md"), "utf8"));
    expect(fm.data?.status).toBe("draft for owner review");
  });

  test("serves the searchable manuals site, built at publish, and its pictures from their committed folders", () => {
    const config = Bun.YAML.parse(
      readFileSync(join(repo, "_config.yml"), "utf8"),
    ) as Config;
    const urls = siteUrls(repo, config);
    expect(urls.has("/docs/manuals/site/")).toBe(true);
    expect(urls.has("/docs/manuals/site/user/")).toBe(true);
    expect(urls.has("/docs/manuals/site/assets/mermaid.min.js")).toBe(true);
    // The site is not committed (bug B25): build it the way pages:publish does, pictures by path.
    const out = mkdtempSync(join(tmpdir(), "pages-site-manuals-"));
    try {
      const src = join(docs, "manuals");
      buildSite({ src, out, mermaidJs: mermaidPath(), copyPictures: false });
      const page = join(out, "instructions");
      const html = readFileSync(join(page, "index.html"), "utf8");
      const pictures = [...html.matchAll(/<img src="([^"]+)"/g)];
      expect(pictures.length).toBeGreaterThan(0);
      for (const m of pictures) {
        const rel = relative(repo, resolve(page, m[1] ?? "")).replace(
          /\\/g,
          "/",
        );
        expect(urls.has(`/${rel}`)).toBe(true);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("how Jekyll reads a file", () => {
  const files = new Set([
    "a/README.md",
    "b/README.md",
    "b/index.md",
    "c.md",
    "x/site/index.html",
  ]);

  test("a README becomes its folder's page unless the folder has an index", () => {
    expect(urlOf("a/README.md", files)).toBe("/a/");
    expect(urlOf("b/README.md", files)).toBe("/b/README.html");
    expect(urlOf("b/index.md", files)).toBe("/b/");
  });

  test("Markdown becomes .html and other files keep their path", () => {
    expect(urlOf("c.md", files)).toBe("/c.html");
    expect(urlOf("x/site/index.html", files)).toBe("/x/site/");
    expect(urlOf("assets/css/fleet.css", files)).toBe("/assets/css/fleet.css");
  });

  test("front matter is optional, but when it is there it must close and parse", () => {
    expect(frontMatter("# Hi\n").data).toBeUndefined();
    expect(frontMatter("---\ntitle: Hi\n---\n# Hi\n").data).toEqual({
      title: "Hi",
    });
    expect(frontMatter("---\ntitle: Hi\n# Hi\n").error).toContain("not closed");
    expect(frontMatter("---\ntitle: [Hi\n---\n").error).toContain(
      "does not parse",
    );
  });

  test("Liquid that would fail the build is caught", () => {
    const inc = new Set(["nav.html"]);
    expect(
      checkLiquid(
        "ok.md",
        "{% include nav.html %}{% if a %}{{ b }}{% endif %} }}",
        inc,
      ),
    ).toEqual([]);
    expect(checkLiquid("p.md", "{% include gone.html %}", inc)).toEqual([
      "p.md: includes gone.html, which _includes lacks",
    ]);
    // A look include takes its card's name as a parameter; the caller's card="<file>" is what gets checked.
    expect(
      checkLiquid("look.html", "{% include {{ include.card }} item=x %}", inc),
    ).toEqual([]);
    expect(
      checkLiquid("p.md", '{% include nav.html card="gone.html" %}', inc),
    ).toEqual(["p.md: passes card gone.html, which _includes lacks"]);
    expect(checkLiquid("p.md", "{% include {{ name }} %}", inc)).toEqual([
      "p.md: includes {{, which _includes lacks",
    ]);
    expect(checkLiquid("p.md", "{% for x in y %}", inc)).toEqual([
      "p.md: {% for %} is never closed",
    ]);
    expect(checkLiquid("p.md", "{% bogus %}", inc)).toEqual([
      "p.md: unknown Liquid tag {% bogus %}",
    ]);
    expect(checkLiquid("p.md", "a {{ b", inc)).toEqual([
      "p.md: a {{ is never closed with }}",
    ]);
    expect(
      checkLiquid("p.md", "{% raw %}{{ {% bogus %}{% endraw %}", inc),
    ).toEqual([]);
  });
});

describe("a stand-in site with mistakes in it", () => {
  const tmp = mkdtempSync(join(tmpdir(), "pages-site-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  cpSync(docs, join(tmp, "docs"), {
    recursive: true,
    filter: (s) => !s.includes(join("manuals", "site")) && !s.endsWith(".png"),
  });
  for (const e of [
    "_config.yml",
    "_data",
    "_includes",
    "_layouts",
    "assets",
    "index.md",
    "about.md",
    "creator.md",
  ])
    cpSync(join(repo, e), join(tmp, e), { recursive: true });
  writeFileSync(join(tmp, "stray.md"), "# Not site content\n");
  cpSync(join(repo, "package.json"), join(tmp, "package.json"));
  cpSync(join(repo, "GLOSSARY.md"), join(tmp, "GLOSSARY.md"));
  writeFileSync(
    join(tmp, "_data", "nav.yml"),
    "- title: Start\n  links:\n    - { title: Home, url: / }\n    - { title: Gone, url: /gone.html }\n",
  );
  const cfg = readFileSync(join(tmp, "_config.yml"), "utf8");
  writeFileSync(
    join(tmp, "_config.yml"),
    cfg
      .replace("  - jekyll-redirect-from\n", "")
      .replace(
        "  - jekyll-default-layout\n",
        "  - jekyll-default-layout\n  - jekyll-custom-gem\n",
      ),
  );
  writeFileSync(
    join(tmp, "creator.md"),
    "---\ntitle: x\n---\nMail me at someone@example.com or 555-123-4567.\n",
  );
  writeFileSync(join(tmp, "GLOSSARY.md"), "# Glossary\n\nchanged\n");
  writeFileSync(join(tmp, "docs", "adr", "0002-new.md"), "# 2. A new record\n");
  writeFileSync(
    join(tmp, "about.md"),
    readFileSync(join(repo, "about.md"), "utf8").replace(
      "FleetCommand **",
      "FleetCommand version **",
    ),
  );
  writeFileSync(
    join(tmp, "docs", "manuals", "installation", "README.md"),
    readFileSync(join(docs, "manuals", "installation", "README.md"), "utf8")
      .replace('A["Step 1: ', 'A["1. ')
      .replace(
        'UI -. "runs fleetctl.json" .->',
        "UI -. runs fleetctl.json .->",
      ),
  );
  const problems = checkPagesSite(tmp);

  test("finds a Mermaid label Mermaid would draw as 'Unsupported markdown: list' (bug B5)", () => {
    // The label is the manual's own first step with its "Step 1: " turned into "1. ", whatever its words.
    const bad = problems.filter((p) => p.includes('"Unsupported markdown"'));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toStartWith(
      'docs/manuals/installation/README.md: mermaid diagram 1 label "1. Install prerequisites (',
    );
    expect(bad[0]).toEndWith(
      '" is read as Markdown list, which Mermaid draws as "Unsupported markdown"',
    );
  });

  test("finds a Mermaid block Mermaid cannot parse, drawn as 'Syntax error in text' (bug B5)", () => {
    const bad = problems.filter((p) => p.includes('"Syntax error in text"'));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toStartWith(
      "docs/manuals/installation/README.md: mermaid diagram 2 does not parse",
    );
  });

  test("finds a folder index that misses a page, and an About page that does not name the version", () => {
    expect(
      problems.some((p) => p.startsWith("docs/adr/index.md does not list")),
    ).toBe(true);
    expect(problems.some((p) => p.startsWith("about.md: does not name"))).toBe(
      true,
    );
    const adr = FOLDER_INDEXES.find((f) => f.dir === "adr");
    if (!adr) throw new Error("no adr folder index");
    expect(folderIndex(join(tmp, "docs"), adr)).toContain(
      "- [2. A new record](0002-new.md)",
    );
  });

  test("finds a root file that is neither site content nor excluded", () => {
    expect(problems).toContain(
      "stray.md: at the repo root but neither site content nor in _config.yml's exclude",
    );
  });

  test("finds a dead nav link", () => {
    expect(problems).toContain(
      'nav: "Gone" links to /gone.html, which the site does not build',
    );
  });

  test("finds a site that lacks the redirect plugin (P24.SS3.SH1.T4)", () => {
    expect(problems).toContain(
      "_config.yml: plugins must include jekyll-redirect-from; the docs' old addresses redirect through it",
    );
  });

  test("finds a plugin GitHub Pages does not run", () => {
    expect(problems).toContain(
      "_config.yml: plugin jekyll-custom-gem is not one GitHub Pages runs",
    );
  });

  test("finds a creator page that is not a draft, or that holds an email or phone number", () => {
    expect(problems.filter((p) => p.startsWith("creator.md"))).toHaveLength(3);
  });

  test("finds a glossary copy that has fallen behind GLOSSARY.md", () => {
    expect(problems.some((p) => p.startsWith("docs/glossary.md"))).toBe(true);
    expect(glossaryPage("# G\n")).toContain("title: Glossary");
  });
});
