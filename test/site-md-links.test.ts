// P24.SS1.SH1.T9: links to Markdown sources in the built site point at the built page, or at the
// GitHub source when the site has no page for them. Tried on a small built-site fixture.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkBuiltSite } from "../scripts/check-built-site.ts";
import { rewriteMdLinks } from "../scripts/site-md-links.ts";
import { scratchDir } from "../src/scratch.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function site(files: Record<string, string>): string {
  const dir = scratchDir("md-links-");
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

const GH = "https://github.com/some-owner/proj/blob/main";
const opts = { repo: "some-owner/proj", baseurl: "/Proj" };
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

const built = {
  "about.html": "<h1>About</h1>",
  "docs/glossary.html": '<h2 id="term">Term</h2>',
  "docs/index.html": '<a href="spikes/index.md">Spikes</a>',
  "docs/spikes/index.html": "<h1>Spikes</h1>",
  "docs/manuals/quick-start/index.html": "<h1>Quick start</h1>",
  "docs/manuals/technical/index.html": '<h2 id="x">x</h2>',
  "docs/manuals/development/index.html":
    '<a href="../technical/README.md#x">t</a> <a href="../../glossary.md">g</a>',
};

describe("rewriteMdLinks", () => {
  test("a link to README.md, index.md or a page's .md becomes the built page, kept relative", () => {
    const dir = site({
      ...built,
      "index.html": `<a href="docs/manuals/quick-start/README.md">q</a> <a href='about.md'>a</a> <a href="docs/glossary.md#term">g</a>`,
    });
    const r = rewriteMdLinks(dir, opts);
    expect(r.problems).toEqual([]);
    expect(read(dir, "index.html")).toBe(
      `<a href="docs/manuals/quick-start/">q</a> <a href='about.html'>a</a> <a href="docs/glossary.html#term">g</a>`,
    );
    expect(read(dir, "docs/index.html")).toBe('<a href="spikes/">Spikes</a>');
    expect(read(dir, "docs/manuals/development/index.html")).toBe(
      '<a href="../technical/#x">t</a> <a href="../../glossary.html">g</a>',
    );
  });

  test("a percent-encoded link finds the page whose name has spaces, and stays encoded", () => {
    const dir = site({
      ...built,
      "index.html": "<h1>home</h1>",
      "docs/qpu/My Notes.html": '<h1 id="a">n</h1>',
      "docs/index.html": `<a href="qpu/My%20Notes.md#a">n</a> <a href="qpu/Gone%20Notes.md">g</a>`,
    });
    rewriteMdLinks(dir, opts);
    expect(read(dir, "docs/index.html")).toBe(
      `<a href="qpu/My%20Notes.html#a">n</a> <a href="${GH}/docs/qpu/Gone%20Notes.md">g</a>`,
    );
    expect(checkBuiltSite(dir, "/Proj")).toEqual([]);
  });

  test("a Markdown source with no built page links to its GitHub source", () => {
    const dir = site({
      ...built,
      "index.html": `<a href="CHANGELOG.md">c</a> <a href="docs/nope/README.md#top">n</a>`,
      "docs/manuals/support/index.html": `<a href="../../../CHANGELOG.md">c</a>`,
    });
    rewriteMdLinks(dir, opts);
    expect(read(dir, "index.html")).toBe(
      `<a href="${GH}/CHANGELOG.md">c</a> <a href="${GH}/docs/nope/README.md#top">n</a>`,
    );
    expect(read(dir, "docs/manuals/support/index.html")).toBe(
      `<a href="${GH}/CHANGELOG.md">c</a>`,
    );
  });

  test("root-relative links under the base path, external links and non-links are left alone or mapped", () => {
    const dir = site({
      ...built,
      "index.html": `<a href="/Proj/about.md">a</a> <a href="https://example.org/x.md">x</a> <a href="mailto:a@b.md">m</a> <p>see about.md</p> <img src="pic.png">`,
    });
    rewriteMdLinks(dir, opts);
    expect(read(dir, "index.html")).toBe(
      `<a href="/Proj/about.html">a</a> <a href="https://example.org/x.md">x</a> <a href="mailto:a@b.md">m</a> <p>see about.md</p> <img src="pic.png">`,
    );
  });

  test("after the rewrite the built-site check finds no broken link", () => {
    const dir = site({
      ...built,
      "index.html": `<a href="docs/manuals/quick-start/README.md">q</a> <a href="about.md">a</a> <a href="CHANGELOG.md">c</a>`,
    });
    expect(checkBuiltSite(dir, "/Proj").length).toBeGreaterThan(0);
    rewriteMdLinks(dir, opts);
    expect(checkBuiltSite(dir, "/Proj")).toEqual([]);
  });

  test("pages:publish rewrites before it checks, and the sources load no font from another site", () => {
    const publish = readFileSync(
      join(import.meta.dir, "..", "scripts", "pages-publish.ts"),
      "utf8",
    );
    const rewrite = publish.indexOf("rewriteMdLinks(dirs.site");
    expect(rewrite).toBeGreaterThan(0);
    expect(rewrite).toBeLessThan(publish.indexOf("checkBuiltSite(dirs.site"));
    for (const f of ["_includes/head.html", "docs/readme.html"])
      expect(
        readFileSync(join(import.meta.dir, "..", f), "utf8"),
      ).not.toContain("fonts.googleapis.com");
  });

  test("a link above the site is reported, not guessed", () => {
    const dir = site({ ...built, "index.html": `<a href="../x.md">x</a>` });
    const r = rewriteMdLinks(dir, opts);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain("index.html");
  });
});
