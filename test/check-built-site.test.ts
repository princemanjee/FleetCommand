// The built-site check (P24.SS1.SH1.T2), tried on small built-site fixtures (rule 4.6).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ALLOWED_LOADS, checkBuiltSite } from "../scripts/check-built-site.ts";
import { scratchDir } from "../src/scratch.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function site(files: Record<string, string>): string {
  const dir = scratchDir("built-site-");
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

const good = {
  "index.html": `<!doctype html><link rel="stylesheet" href="/FleetCommand/a.css"><link rel="canonical" href="https://x.example/">
<a href="/FleetCommand/about.html#team">About</a> <a href="docs/">Docs</a> <a href="https://github.com/x/y">GitHub</a>
<img src="img/p.png"><a href="#top">up</a><a href="mailto:a@b.c">mail</a>`,
  "a.css": "body{}",
  "about.html": `<h2 id="team">Team</h2><a href="index.html">home</a>`,
  "docs/index.html": `<a href="../index.html">home</a>`,
  "img/p.png": "x",
};

describe("checkBuiltSite", () => {
  test("a sound site has no problems", () => {
    expect(checkBuiltSite(site(good), "/FleetCommand")).toEqual([]);
  });

  test("a broken src, a broken href and a missing anchor give three PROBLEM lines", () => {
    const dir = site({
      ...good,
      "index.html": `<img src="img/missing.png"><a href="gone.html">gone</a><a href="about.html#nowhere">x</a>`,
    });
    const problems = checkBuiltSite(dir, "/FleetCommand");
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("index.html");
    expect(problems.join("\n")).toContain('src="img/missing.png"');
    expect(problems.join("\n")).toContain('href="gone.html"');
    expect(problems.join("\n")).toContain('href="about.html#nowhere"');
  });

  test("a page that loads from another site is a problem; a clicked link is not", () => {
    const dir = site({
      ...good,
      "index.html": `<script async src="https://t.example/gtm.js"></script>
<link rel="stylesheet" href="https://fonts.example/css"><link rel="preconnect" href="https://fonts.example">
<style>@import "https://x.example/a.css"; body{background:url(//cdn.example/b.png)}</style>
<img srcset="img/p.png 1x, https://c.example/p2.png 2x">
<a href="https://example.org/">out</a>`,
    });
    const problems = checkBuiltSite(dir, "/FleetCommand");
    expect(problems).toHaveLength(5);
    expect(
      problems.every((p) =>
        p.startsWith("index.html: loads from another site"),
      ),
    ).toBe(true);
  });

  test("the owner's tag manager is allowed by an explicit list; no other load from another site is", () => {
    const gtm = "https://www.googletagmanager.com/gtm.js?id=GTM-PP83SZB6";
    expect(ALLOWED_LOADS).toEqual([gtm]);
    const dir = site({
      ...good,
      "index.html": `<script async src="${gtm}"></script>`,
    });
    expect(checkBuiltSite(dir, "/FleetCommand")).toEqual([]);
    // Another container, another file of the same host, and another host are still refused.
    const other = site({
      ...good,
      "index.html": `<script src="https://www.googletagmanager.com/gtm.js?id=GTM-OTHER"></script>
<script src="https://www.googletagmanager.com/gtag/js?id=GTM-PP83SZB6"></script>
<script src="https://evil.example/gtm.js?id=GTM-PP83SZB6"></script>
<script src="${gtm}&x=1"></script>`,
    });
    expect(checkBuiltSite(other, "/FleetCommand")).toHaveLength(4);
  });

  test("a root-relative link outside the base path, or above the site, is a problem", () => {
    const dir = site({
      ...good,
      "index.html": `<a href="/other/x.html">a</a><a href="../../x.html">b</a>`,
    });
    expect(checkBuiltSite(dir, "/FleetCommand")).toHaveLength(2);
  });

  test("a site with no index.html is refused", () => {
    expect(checkBuiltSite(site({ "a.html": "" }))).toHaveLength(1);
  });
});
