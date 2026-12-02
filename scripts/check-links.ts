// `bun run check:links` (P8.SS1.SH1.T73): every Markdown page git tracks must render on GitHub with
// working relative links and pictures, heading links that reach a heading, and mermaid blocks of a
// kind GitHub draws, and no Liquid markers Jekyll (GitHub Pages from the repo root) would eat. A
// link into the manuals site (docs/manuals/site, not committed: bug B25) is sound when the site
// build makes that page; `bun run pages:publish` checks the built site's own links
// (checkSiteLinks). Prints one PROBLEM line each and exits 1 when there is any.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { renderMarkdown, siteOutputs } from "./docs-site.ts";

/** The site's own pages at the repo root, which Jekyll builds beside docs/ (P8.SS1.SH1.T76). */
export const SITE_PAGES = new Set(["index.md", "about.md", "creator.md"]);

/** The diagram kinds GitHub's mermaid draws that these docs use or may use. */
export const MERMAID_KINDS = [
  "flowchart",
  "graph",
  "sequenceDiagram",
  "classDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "gantt",
  "pie",
  "journey",
  "mindmap",
  "timeline",
  "gitGraph",
  "quadrantChart",
];

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Every href and src in rendered HTML, in order, entities decoded. */
export function linksOf(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g))
    out.push(
      (m[1] ?? "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'"),
    );
  return out;
}

/** The ids of an HTML page's elements (headings carry GitHub's ids after renderMarkdown). */
export function idsOf(html: string): Set<string> {
  const ids = new Set<string>();
  for (const m of html.matchAll(/\sid="([^"]*)"/g)) ids.add(m[1] ?? "");
  return ids;
}

/** The first word of each ```mermaid block that is not a kind GitHub draws. */
export function badMermaid(md: string): string[] {
  const bad: string[] = [];
  for (const m of md.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)^```/gm)) {
    const first =
      (m[1] ?? "")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("%%")) ?? "";
    const kind = first.split(/\s+/)[0] ?? "";
    if (!MERMAID_KINDS.includes(kind)) bad.push(kind || "(empty)");
  }
  return bad;
}

const htmlCache = new Map<string, string>();
function renderedFile(file: string): string {
  let html = htmlCache.get(file);
  if (html === undefined) {
    const text = readFileSync(file, "utf8");
    html = file.endsWith(".md") ? renderMarkdown(text) : text;
    htmlCache.set(file, html);
  }
  return html;
}

/**
 * The Markdown file GitHub Pages' Jekyll builds a missing `.html` page of the site from
 * (P8.SS1.SH1.T74): `a/b.html` from `a/b.md`, and `a/index.html` from `a/index.md` or
 * `a/README.md`. The site is the repo root's own pages and docs/ (P8.SS1.SH1.T76). Only an HTML
 * page of the site (the manuals site) links to these.
 */
export function jekyllSource(root: string, target: string): string | undefined {
  const r = relative(root, target).split(sep).join("/");
  if (!r || r.startsWith("..") || !target.endsWith(".html")) return undefined;
  if (!r.startsWith("docs/") && !SITE_PAGES.has(r.replace(/\.html$/, ".md")))
    return undefined;
  const base = target.slice(0, -".html".length);
  const candidates = [`${base}.md`];
  if (target.endsWith(`${sep}index.html`) || target.endsWith("/index.html"))
    candidates.push(join(dirname(target), "README.md"));
  return candidates.find((c) => existsSync(c));
}

/** Check one link from `from` (a file); "" when it is sound, else the problem. */
export function checkLink(root: string, from: string, link: string): string {
  if (!link || EXTERNAL.test(link)) return "";
  const hash = link.indexOf("#");
  const pathPart = decodeURIComponent(
    (hash >= 0 ? link.slice(0, hash) : link).split("?")[0] ?? "",
  );
  const anchor = hash >= 0 ? decodeURIComponent(link.slice(hash + 1)) : "";
  if (pathPart.startsWith("/"))
    return `link ${link} starts at the site root; GitHub and GitHub Pages need a relative path`;
  let target = pathPart ? resolve(dirname(from), pathPart) : from;
  if (!existsSync(target) && from.endsWith(".html"))
    target = jekyllSource(root, target) ?? target;
  if (!existsSync(target) && isGeneratedSitePage(root, target)) return "";
  if (!existsSync(target)) return `link to missing file ${link}`;
  if (statSync(target).isDirectory()) {
    const index = ["README.md", "index.html", "index.md"].find((n) =>
      existsSync(join(target, n)),
    );
    if (!index) return `link to folder ${link} with no README.md or index.html`;
    target = join(target, index);
  }
  if (!relative(root, target) || relative(root, target).startsWith(".."))
    return `link ${link} leaves the repository`;
  if (anchor && [".md", ".html"].includes(extname(target))) {
    if (!idsOf(renderedFile(target)).has(anchor))
      return `link to missing heading ${link}`;
  }
  return "";
}

/**
 * Whether `target` is a file the manuals site build writes into docs/manuals/site. That folder is
 * not committed (bug B25; `bun run pages:publish` builds it), so a link to one of its pages is
 * sound before it is built.
 */
export function isGeneratedSitePage(root: string, target: string): boolean {
  const src = join(root, "docs", "manuals");
  const site = join(src, "site");
  const inSite = relative(site, target).replace(/\\/g, "/");
  if (inSite.startsWith("..") || isAbsolute(inSite)) return false;
  const page = inSite === "" ? "index.html" : inSite;
  const outputs = new Set(siteOutputs(src));
  return outputs.has(page) || outputs.has(`${page}/index.html`);
}

/** Markdown files git tracks (or, outside git, every .md under root but node_modules and .fleet). */
export function trackedMarkdown(root: string): string[] {
  const r = spawnSync("git", ["ls-files", "-z", "--", "*.md"], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status === 0 && r.stdout)
    return r.stdout
      .split("\0")
      .filter(Boolean)
      .map((f) => join(root, f))
      .filter((f) => existsSync(f));
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".fleet" || e.name === ".git")
        continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) out.push(p);
    }
  };
  walk(root);
  return out;
}

/** Every .html file under a folder. */
function htmlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith(".html")) out.push(p);
  }
  return out;
}

/** Problems in the Markdown pages and in the GitHub Pages site (the root's pages and docs/). */
export function checkRepo(root: string): string[] {
  const problems: string[] = [];
  const rel = (f: string) => relative(root, f).replace(/\\/g, "/");
  for (const file of trackedMarkdown(root)) {
    const md = readFileSync(file, "utf8");
    for (const kind of badMermaid(md))
      problems.push(
        `${rel(file)}: mermaid block of kind "${kind}" GitHub does not draw`,
      );
    for (const link of linksOf(renderedFile(file))) {
      const p = checkLink(root, file, link);
      if (p) problems.push(`${rel(file)}: ${p}`);
    }
  }
  for (const file of trackedMarkdown(root)) {
    if (!rel(file).startsWith("docs/") && !SITE_PAGES.has(rel(file))) continue;
    if (/\{\{|\{%/.test(readFileSync(file, "utf8")))
      problems.push(
        `${rel(file)}: holds {{ or {% , which Jekyll (GitHub Pages) reads as Liquid; wrap it in {% raw %}...{% endraw %}`,
      );
  }
  return problems;
}

/**
 * Links in a built manuals site under `root`/docs/manuals/site. The site is not committed (bug
 * B25), so `bun run pages:publish` runs this on the copy it builds and publishes.
 */
export function checkSiteLinks(root: string): string[] {
  const rel = (f: string) => relative(root, f).replace(/\\/g, "/");
  const site = join(root, "docs", "manuals", "site");
  const problems: string[] = [];
  if (!existsSync(join(site, "index.html")))
    problems.push("docs/manuals/site has no index.html");
  for (const file of htmlFiles(site)) {
    for (const link of linksOf(renderedFile(file))) {
      const p = checkLink(root, file, link);
      if (p) problems.push(`${rel(file)}: ${p}`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const problems = checkRepo(root);
  for (const p of problems) console.log(`PROBLEM: ${p}`);
  console.log(
    problems.length
      ? `links: ${problems.length} problem(s)`
      : "links: every Markdown page and the Pages site link soundly",
  );
  process.exit(problems.length ? 1 : 0);
}
