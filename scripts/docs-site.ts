// `bun run docs:site`: build the manuals in docs/manuals into one static, offline, searchable HTML
// site in docs/manuals/site/ (P1.SS2.SH1.T20).
//
// Every manual is docs/manuals/<slug>/README.md with its pictures in docs/manuals/<slug>/img/.
// The site has: a page per manual with its own table of contents, client-side full-text search
// (the index is a script, so it works from file:// with no server), one combined index of terms
// built from every manual's "Index" section, Mermaid diagrams drawn in the browser by a local copy
// of mermaid, and a Mac / PC filter that hides the "On a Mac" or "On Windows (PC)" sections.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative } from "node:path";

/** The FleetCommand version the site describes, from package.json. */
export const VERSION: string = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
).version;

/** The manuals, in reading order. A folder not named here comes after them, by name. */
export const MANUAL_ORDER = [
  "quick-start",
  "installation",
  "user",
  "how-to",
  "instructions",
  "technical",
  "development",
  "agents",
  "faq",
  "support",
];

/** Folders under docs/manuals that are not manuals. */
const NOT_MANUALS = new Set(["site", "pc-notes"]);

export type Platform = "mac" | "pc";

export type Heading = {
  level: number;
  id: string;
  text: string;
  platform?: Platform;
};

export type Manual = {
  slug: string;
  title: string;
  html: string;
  headings: Heading[];
  terms: IndexTerm[];
};

export type IndexTerm = {
  term: string;
  links: { label: string; anchor: string }[];
};

export type SearchEntry = {
  manual: string;
  manualTitle: string;
  heading: string;
  anchor: string;
  platform?: Platform;
  text: string;
};

/** The platform a heading starts, or undefined. */
export function platformOf(headingText: string): Platform | undefined {
  const t = headingText.trim().toLowerCase();
  if (t === "on a mac") return "mac";
  if (t === "on windows (pc)") return "pc";
  return undefined;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

export const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const stripTags = (html: string) =>
  decode(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

/** Markdown to HTML, with an id on every heading. */
export function renderMarkdown(md: string): string {
  return githubIds(Bun.markdown.html(md, { headings: true }));
}

/**
 * The id GitHub gives a heading, so a link written for GitHub works on the site too: lower case,
 * every character but letters, digits, spaces, `-` and `_` dropped, each space a `-` (so
 * "15. Tokens & Access" is `15-tokens--access`).
 */
export function githubSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
    .replace(/ /g, "-");
}

/** Give every heading its GitHub id; a repeated id gets -1, -2 and so on, as on GitHub. */
export function githubIds(html: string): string {
  const seen = new Map<string, number>();
  return html.replace(
    /<h([1-6]) id="[^"]*"><a href="#[^"]*">([\s\S]*?)<\/a><\/h\1>/g,
    (_m, level: string, inner: string) => {
      const base = githubSlug(decode(inner.replace(/<[^>]+>/g, "")));
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      const id = n === 0 ? base : `${base}-${n}`;
      return `<h${level} id="${id}"><a href="#${id}">${inner}</a></h${level}>`;
    },
  );
}

/**
 * Point links at the site's pages: `README.md` becomes `index.html`, in this folder or another
 * manual's (`../user/README.md#x` → `../user/index.html#x`). Links to anything else stay.
 */
export function rewriteLinks(html: string): string {
  return html.replace(
    /href="([^"#]*?)README\.md(#[^"]*)?"/g,
    (_m, base: string, hash: string | undefined) =>
      `href="${base}index.html${hash ?? ""}"`,
  );
}

/**
 * A link to a manual that is not built yet (`<slug>/index.html`, or `../<slug>/index.html` from a
 * manual) becomes plain text marked "not written yet", so the site has no broken links.
 */
export function markUnbuilt(html: string, built: string[]): string {
  return html.replace(
    /<a href="(?:\.\.\/)?([a-z0-9-]+)\/index\.html(?:#[^"]*)?">([\s\S]*?)<\/a>/g,
    (m, slug: string, text: string) =>
      built.includes(slug)
        ? m
        : `<span class="soon">${text} <small>(not written yet)</small></span>`,
  );
}

/**
 * A link that leaves docs/manuals (to `GLOSSARY.md` at the root, or `docs/development.md`) is
 * written for the Markdown file one folder up from the site page. A link to a file inside docs/
 * gets the one extra `../` the site folder adds. GitHub Pages serves only docs/, so a link to a
 * file outside it becomes plain text naming the file, unless `repoUrl` (the repository's web
 * address, given on purpose: FLEET_DOCS_REPO_URL) is known, when it opens `<repoUrl>/blob/main/<path>`.
 * `fromDir` is the page's folder inside docs/manuals ("" for the home, the slug for a manual).
 */
export function linksOutOfManuals(
  html: string,
  fromDir: string,
  repoUrl?: string,
): string {
  const where = (path: string) =>
    posix.normalize(posix.join("docs/manuals", fromDir, path));
  const leaves = (t: string) =>
    !(t.startsWith("docs/manuals/") || t === "docs/manuals");
  const outsideDocs = (t: string) => !t.startsWith("docs/");
  const withoutUrl = repoUrl
    ? html
    : html.replace(
        /<a href="([^"#:/][^"#:]*)(#[^"]*)?">([\s\S]*?)<\/a>/g,
        (m, path: string, _hash: string | undefined, text: string) => {
          const t = where(path);
          return leaves(t) && outsideDocs(t)
            ? `<span class="soon">${text} <small>(${t} in the repository)</small></span>`
            : m;
        },
      );
  return withoutUrl.replace(
    /(\s(?:href|src)=")([^"#:]+)(#[^"]*)?"/g,
    (m, pre: string, path: string, hash: string | undefined) => {
      if (path.startsWith("/")) return m;
      const t = where(path);
      if (!leaves(t)) return m;
      // A page under docs/ is served as the .html Jekyll builds from it (P8.SS1.SH1.T76).
      const page = path
        .replace(/(^|\/)README\.md$/, "$1index.html")
        .replace(/\.md$/, ".html");
      const to = repoUrl ? `${repoUrl}/blob/main/${t}` : `../${page}`;
      return `${pre}${to}${hash ?? ""}"`;
    },
  );
}

/** A ```mermaid block becomes the <pre class="mermaid"> that mermaid draws. */
export function mermaidBlocks(html: string): string {
  return html.replace(
    /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g,
    (_m, body: string) => `<pre class="mermaid">${body}</pre>`,
  );
}

const HEADING_RE = /<h([1-6]) id="([^"]*)">([\s\S]*?)<\/h\1>/g;

/** Every heading in rendered HTML, with the platform of the section it starts or sits in. */
export function headingsOf(html: string): Heading[] {
  const out: Heading[] = [];
  const open: { level: number; platform: Platform }[] = [];
  for (const m of html.matchAll(HEADING_RE)) {
    const level = Number(m[1]);
    const text = stripTags(m[3] ?? "");
    while (open.length && (open[open.length - 1]?.level ?? 0) >= level)
      open.pop();
    const own = platformOf(text);
    if (own) open.push({ level, platform: own });
    const platform = own ?? open[open.length - 1]?.platform;
    out.push({
      level,
      id: m[2] ?? "",
      text,
      ...(platform ? { platform } : {}),
    });
  }
  return out;
}

/**
 * Wrap each "On a Mac" and "On Windows (PC)" section, from its heading up to the next heading of
 * the same or a higher level, in <section class="platform" data-platform="mac|pc">.
 */
export function wrapPlatforms(html: string): string {
  let out = "";
  let last = 0;
  const open: number[] = [];
  for (const m of html.matchAll(HEADING_RE)) {
    const at = m.index ?? 0;
    const level = Number(m[1]);
    out += html.slice(last, at);
    while (open.length && (open[open.length - 1] ?? 0) >= level) {
      out += "</section>\n";
      open.pop();
    }
    const p = platformOf(stripTags(m[3] ?? ""));
    if (p) {
      out += `<section class="platform" data-platform="${p}">\n`;
      open.push(level);
    }
    out += m[0];
    last = at + m[0].length;
  }
  out += html.slice(last);
  out += "</section>\n".repeat(open.length);
  return out;
}

/**
 * The terms in a manual's "Index" section (the last `## Index` heading). Each list item is a term
 * followed by links to headings: `- **Berth** — [Words](#words), [Set up](#set-up)`.
 */
export function parseIndex(md: string): IndexTerm[] {
  const start = md.search(/^## Index( of terms)?\s*$/im);
  if (start < 0) return [];
  const rest = md.slice(start).split("\n").slice(1);
  const terms: IndexTerm[] = [];
  for (const line of rest) {
    if (/^#{1,2} /.test(line)) break;
    const item = /^\s*[-*] (.+)$/.exec(line);
    const row = /^\s*\|(.+)\|\s*$/.exec(line);
    let body: string;
    if (item) body = item[1] ?? "";
    else if (row) {
      // A table row: the term is the first cell, the links are in any cell.
      const cells = (row[1] ?? "").split("|").map((c) => c.trim());
      const first = cells[0] ?? "";
      if (/^-+$/.test(first.replace(/:/g, "")) || /^term$/i.test(first))
        continue;
      const links = [...(row[1] ?? "").matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)];
      if (links.length === 0) continue;
      body = `${first.replace(/\[|\]\([^)]*\)/g, "")} ${links.map((l) => l[0]).join(", ")}`;
    } else continue;
    const links = [...body.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((l) => ({
      label: l[1] ?? "",
      anchor: l[2] ?? "",
    }));
    const first = body.indexOf("[");
    const term = (first < 0 ? body : body.slice(0, first))
      .replace(/[*_`]/g, "")
      .replace(/[\s:—–-]+$/u, "")
      .trim();
    if (term) terms.push({ term, links });
  }
  return terms;
}

/** One search entry for each heading's section: the words from the heading to the next heading. */
export function searchEntries(
  slug: string,
  manualTitle: string,
  html: string,
): SearchEntry[] {
  const heads = headingsOf(html);
  const matches = [...html.matchAll(HEADING_RE)];
  const out: SearchEntry[] = [];
  matches.forEach((m, i) => {
    const h = heads[i];
    if (!h) return;
    const from = (m.index ?? 0) + m[0].length;
    const to = matches[i + 1]?.index ?? html.length;
    const body = html
      .slice(from, to)
      .replace(/<pre class="mermaid">[\s\S]*?<\/pre>/g, " ");
    out.push({
      manual: slug,
      manualTitle,
      heading: h.text,
      anchor: h.id,
      ...(h.platform ? { platform: h.platform } : {}),
      text: stripTags(body),
    });
  });
  return out;
}

/** The manual folders under `src`, in reading order. */
export function findManuals(src: string): string[] {
  const found = readdirSync(src).filter(
    (d) =>
      !NOT_MANUALS.has(d) &&
      statSync(join(src, d)).isDirectory() &&
      existsSync(join(src, d, "README.md")),
  );
  const rank = (s: string) => {
    const i = MANUAL_ORDER.indexOf(s);
    return i < 0 ? MANUAL_ORDER.length : i;
  };
  return found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function loadManual(src: string, slug: string): Manual {
  const md = readFileSync(join(src, slug, "README.md"), "utf8");
  const raw = renderMarkdown(md);
  const headings = headingsOf(raw);
  const title = headings.find((h) => h.level === 1)?.text ?? slug;
  const html = wrapPlatforms(mermaidBlocks(rewriteLinks(raw)));
  return { slug, title, html, headings, terms: parseIndex(md) };
}

/** Problems with a manual's links to its own headings and pictures; empty when it is sound. */
export function checkManual(src: string, m: Manual): string[] {
  const ids = new Set(m.headings.map((h) => h.id));
  const problems: string[] = [];
  for (const a of m.html.matchAll(/href="#([^"]+)"/g)) {
    const id = a[1] ?? "";
    if (!ids.has(id))
      problems.push(`${m.slug}: link to missing heading #${id}`);
  }
  for (const t of m.terms) {
    if (t.links.length === 0)
      problems.push(`${m.slug}: index term "${t.term}" has no link`);
  }
  for (const img of m.html.matchAll(/<img src="([^"]+)"/g)) {
    const s = img[1] ?? "";
    if (/^[a-z]+:/i.test(s)) continue;
    if (!existsSync(join(src, m.slug, s)))
      problems.push(`${m.slug}: missing picture ${s}`);
  }
  if (!m.headings.some((h) => /^(contents|table of contents)$/i.test(h.text)))
    problems.push(`${m.slug}: no table of contents heading`);
  if (m.terms.length === 0) problems.push(`${m.slug}: no index of terms`);
  return problems;
}

const STYLE = `
:root{--bg:#000;--fg:#f5e6d3;--muted:#c9b8a6;--line:#3a3340;--side:#0d0b10;--accent:#ff9900;--link:#99ccff;--code:#17141c;--hit:#664400;--lilac:#cc99cc;--peach:#ffcc99}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 -apple-system,"Segoe UI",system-ui,sans-serif}
a{color:var(--link)}
header{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:10px 16px 10px 24px;background:var(--bg);border-bottom:6px solid var(--accent);border-left:24px solid var(--accent);border-bottom-left-radius:28px}
header .home{font-weight:700;text-decoration:none;color:var(--accent);text-transform:uppercase;letter-spacing:.08em}
header .docs{color:var(--lilac);text-decoration:none;text-transform:uppercase;font-size:13px;letter-spacing:.06em}
footer{max-width:1200px;margin:0 auto;padding:12px 32px 32px;color:var(--muted);font-size:13px;border-top:1px solid var(--line)}
#q{flex:1 1 220px;min-width:0;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--side);color:var(--fg);font:inherit}
.filter{display:flex;gap:4px}
.filter button{border:1px solid var(--line);background:var(--side);color:var(--fg);padding:5px 10px;border-radius:6px;font:inherit;font-size:14px;cursor:pointer}
.filter button[aria-pressed=true]{background:var(--accent);color:var(--bg);border-color:var(--accent)}
.wrap{display:flex;max-width:1200px;margin:0 auto}
nav.side{flex:0 0 260px;padding:16px;border-right:1px solid var(--line);background:var(--side);position:sticky;top:57px;align-self:flex-start;max-height:calc(100vh - 57px);overflow:auto;font-size:14px}
nav.side ul{list-style:none;padding-left:0;margin:0 0 12px}
nav.side ul ul{padding-left:14px}
nav.side li{margin:3px 0}
nav.side h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#000;background:var(--lilac);border-radius:0 12px 12px 0;padding:2px 10px;margin:12px 0 6px}
h1,h2{color:var(--peach)}
nav.side a.here{font-weight:700}
main{flex:1;min-width:0;padding:16px 32px 64px}
main img{max-width:100%;height:auto;border:1px solid var(--line);border-radius:6px}
pre,code{background:var(--code);border-radius:4px;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{padding:1px 4px}
pre{padding:10px 12px;overflow:auto}
pre code{padding:0;background:none}
code{overflow-wrap:break-word}
pre code{overflow-wrap:normal}
pre.mermaid{background:none;text-align:center}
table{border-collapse:collapse;display:block;overflow:auto}
th,td{border:1px solid var(--line);padding:5px 10px;text-align:left;vertical-align:top}
h1 a,h2 a,h3 a,h4 a{color:inherit;text-decoration:none}
section.platform{border-left:3px solid var(--line);padding-left:14px}
section.platform[data-platform=mac]{border-left-color:#4a90d9}
section.platform[data-platform=pc]{border-left-color:#3fa34d}
body[data-only=mac] [data-platform=pc],body[data-only=pc] [data-platform=mac]{display:none}
#results{display:none}
body.searching #results{display:block}
body.searching #page{display:none}
#results .r{margin:0 0 16px}
#results .r small{color:var(--muted)}
mark{background:var(--hit);color:inherit}
.soon{color:var(--muted)}
.terms dt{font-weight:700;margin-top:10px}
.terms dd{margin-left:16px}
nav.side summary{display:none}
@media (max-width:760px){.wrap{display:block}nav.side{position:static;max-height:none;border-right:0;border-bottom:1px solid var(--line);padding:8px 16px}nav.side summary{display:list-item;cursor:pointer;padding:4px 0;color:var(--peach)}main{padding:16px}header{position:static;gap:6px;padding:6px 10px;border-bottom-width:3px;border-left-width:10px;border-bottom-left-radius:14px}header .home{font-size:14px}#q{flex-basis:100%;padding:4px 8px}.filter button{padding:2px 8px;font-size:13px}}
`;

/** The page script: the platform filter and the full-text search over window.SEARCH_INDEX. */
// Each diagram opens large; the site's own layout loads the same file.
const DIAGRAM_ZOOM = readFileSync(
  join(import.meta.dir, "..", "assets", "js", "diagram-zoom.js"),
  "utf8",
);

const SCRIPT = `
(function(){
  var KEY="fleet-manuals-only";
  function setOnly(v){
    if(v==="all")document.body.removeAttribute("data-only");else document.body.setAttribute("data-only",v);
    document.querySelectorAll(".filter button").forEach(function(b){b.setAttribute("aria-pressed",String(b.dataset.only===v))});
    try{localStorage.setItem(KEY,v)}catch(e){}
    search();
  }
  var saved="all";try{saved=localStorage.getItem(KEY)||"all"}catch(e){}
  document.querySelectorAll(".filter button").forEach(function(b){b.addEventListener("click",function(){setOnly(b.dataset.only)})});
  var q=document.getElementById("q"),out=document.getElementById("results"),root=document.body.dataset.root||"";
  function esc(s){return s.replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
  function mark(s,words){var h=esc(s);words.forEach(function(w){var re=new RegExp("("+w.replace(/[.*+?^\${}()|[\\]\\\\]/g,"\\\\$&")+")","gi");h=h.replace(re,"<mark>$1</mark>")});return h}
  function search(){
    var v=(q.value||"").trim().toLowerCase();
    if(!v){document.body.classList.remove("searching");return}
    document.body.classList.add("searching");
    var words=v.split(/\\s+/).filter(Boolean),only=document.body.getAttribute("data-only");
    var hits=[];
    (window.SEARCH_INDEX||[]).forEach(function(e){
      if(only&&e.platform&&e.platform!==only)return;
      var head=e.heading.toLowerCase(),body=e.text.toLowerCase(),score=0;
      for(var i=0;i<words.length;i++){var w=words[i],inH=head.indexOf(w)>=0,inB=body.indexOf(w)>=0;if(!inH&&!inB)return;score+=(inH?5:0)+(inB?1:0)}
      hits.push({e:e,score:score});
    });
    hits.sort(function(a,b){return b.score-a.score});
    var html="<h1>Search: "+esc(v)+"</h1><p>"+hits.length+" result"+(hits.length===1?"":"s")+(hits.length>60?", showing the first 60":"")+"</p>";
    hits.slice(0,60).forEach(function(h){
      var e=h.e,t=e.text,at=t.toLowerCase().indexOf(words[0]),from=Math.max(0,at-80),snip=(from>0?"…":"")+t.slice(from,from+220)+(t.length>from+220?"…":"");
      html+='<div class="r"><a href="'+root+e.manual+'/index.html#'+e.anchor+'">'+mark(e.heading,words)+'</a> <small>'+esc(e.manualTitle)+(e.platform?" · "+(e.platform==="mac"?"Mac":"PC"):"")+'</small><br>'+mark(snip,words)+'</div>';
    });
    out.innerHTML=html;
  }
  q.addEventListener("input",search);
  out.addEventListener("click",function(ev){if(ev.target.closest&&ev.target.closest("a")){q.value="";document.body.classList.remove("searching")}});
  document.addEventListener("keydown",function(ev){if(ev.key==="/"&&document.activeElement!==q){ev.preventDefault();q.focus()}if(ev.key==="Escape"){q.value="";search()}});
  setOnly(saved==="mac"||saved==="pc"?saved:"all");
  var toc=document.querySelector("details.contents");
  if(toc&&window.matchMedia){var narrow=matchMedia("(max-width:760px)");var fold=function(){toc.open=!narrow.matches};fold();narrow.addEventListener("change",fold);
    document.addEventListener("keydown",function(ev){if(ev.key==="Escape"&&narrow.matches&&toc.open){toc.open=false;toc.querySelector("summary").focus()}})}
  if(window.mermaid){var dark=window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches;mermaid.initialize({startOnLoad:true,theme:dark?"dark":"default",securityLevel:"strict"})}
})();
`;

function tocList(headings: Heading[], here = ""): string {
  const items = headings.filter((h) => h.level === 2 || h.level === 3);
  let html = "<ul>";
  let inSub = false;
  for (const h of items) {
    const p = h.platform ? ` data-platform="${h.platform}"` : "";
    const a = `<a href="${here}#${h.id}">${escapeHtml(h.text)}</a>`;
    if (h.level === 3) {
      if (!inSub) {
        html = html.replace(/<\/li>$/, "");
        html += "<ul>";
        inSub = true;
      }
      html += `<li${p}>${a}</li>`;
    } else {
      if (inSub) {
        html += "</ul></li>";
        inSub = false;
      }
      html += `<li${p}>${a}</li>`;
    }
  }
  if (inSub) html += "</ul></li>";
  return `${html}</ul>`;
}

function page(o: {
  title: string;
  root: string;
  manuals: Manual[];
  current?: Manual;
  body: string;
}): string {
  const list = o.manuals
    .map(
      (m) =>
        `<li><a href="${o.root}${m.slug}/index.html"${m === o.current ? ' class="here"' : ""}>${escapeHtml(m.title)}</a></li>`,
    )
    .join("");
  const toc = o.current
    ? `<h2>On this page</h2>${tocList(o.current.headings)}`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-PP83SZB6"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(o.title)}</title>
<link rel="stylesheet" href="${o.root}assets/site.css">
</head>
<body data-root="${o.root}">
<header>
<a class="home" href="${o.root}index.html">FleetCommand manuals</a>
<a class="docs" href="${o.root}../../index.html">Docs library</a>
<input id="q" type="search" placeholder="Search every manual (press /)" aria-label="Search every manual">
<div class="filter" role="group" aria-label="Show steps for">
<button type="button" data-only="all" aria-pressed="true">Mac and PC</button>
<button type="button" data-only="mac" aria-pressed="false">Mac only</button>
<button type="button" data-only="pc" aria-pressed="false">PC only</button>
</div>
</header>
<div class="wrap">
<nav class="side" aria-label="Manuals">
<details class="contents" open>
<summary>Manuals and contents</summary>
<h2>Manuals</h2><ul>${list}<li><a href="${o.root}terms.html">Index of terms</a></li></ul>
${toc}
</details>
</nav>
<main>
<div id="results" aria-live="polite"></div>
<div id="page">
${o.body}
</div>
</main>
</div>
<footer>FleetCommand ${escapeHtml(VERSION)} · <a href="${o.root}../../../index.html">FleetCommand home</a> · <a href="${o.root}../../index.html">Docs library</a> · <a href="${o.root}../../../about.html">About</a></footer>
<script src="${o.root}search-index.js"></script>
<script src="${o.root}assets/mermaid.min.js"></script>
<script src="${o.root}assets/site.js"></script>
</body>
</html>
`;
}

/** The combined index of terms: every term from every manual, A to Z, each linking to its headings. */
export function termsPage(manuals: Manual[]): string {
  const all = new Map<string, { term: string; refs: string[] }>();
  for (const m of manuals) {
    for (const t of m.terms) {
      const key = t.term.toLowerCase();
      const entry = all.get(key) ?? { term: t.term, refs: [] };
      for (const l of t.links) {
        const href = l.anchor.startsWith("#")
          ? `${m.slug}/index.html${l.anchor}`
          : rewriteLinks(`href="${l.anchor}"`).slice(6, -1);
        entry.refs.push(
          `<a href="${escapeHtml(href)}">${escapeHtml(m.title)} › ${escapeHtml(l.label)}</a>`,
        );
      }
      all.set(key, entry);
    }
  }
  const sorted = [...all.values()].sort((a, b) =>
    a.term.localeCompare(b.term, "en", { sensitivity: "base" }),
  );
  let html =
    "<h1>Index of terms</h1><p>Every term from every manual. Each link opens the heading that explains it.</p>";
  let letter = "";
  for (const e of sorted) {
    const l = e.term[0]?.toUpperCase() ?? "";
    if (l !== letter) {
      if (letter) html += "</dl>";
      letter = l;
      html += `<h2 id="letter-${escapeHtml(l.toLowerCase())}">${escapeHtml(l)}</h2><dl class="terms">`;
    }
    html += `<dt>${escapeHtml(e.term)}</dt><dd>${e.refs.join("<br>")}</dd>`;
  }
  if (letter) html += "</dl>";
  return html;
}

export type BuildResult = {
  manuals: string[];
  entries: number;
  terms: number;
  problems: string[];
};

/**
 * Build the site from `src` (docs/manuals) into `out`. `mermaidJs` is the file copied to
 * assets/mermaid.min.js. The old `out` is removed first.
 */
export function buildSite(o: {
  src: string;
  out: string;
  mermaidJs: string;
  /** The repository's web address, for links that leave docs/ (see linksOutOfManuals). */
  repoUrl?: string;
  /**
   * false: pages show each manual's own `img/` pictures by a relative path instead of a copy, so
   * the site committed for GitHub Pages carries no second copy of them. Default true (a copy).
   */
  copyPictures?: boolean;
}): BuildResult {
  const slugs = findManuals(o.src);
  const manuals = slugs.map((s) => loadManual(o.src, s));
  const problems = manuals.flatMap((m) => checkManual(o.src, m));
  rmSync(o.out, { recursive: true, force: true });
  mkdirSync(join(o.out, "assets"), { recursive: true });
  writeFileSync(join(o.out, "assets", "site.css"), STYLE);
  writeFileSync(join(o.out, "assets", "site.js"), `${SCRIPT}\n${DIAGRAM_ZOOM}`);
  cpSync(o.mermaidJs, join(o.out, "assets", "mermaid.min.js"));

  const entries: SearchEntry[] = [];
  for (const m of manuals) {
    m.html = linksOutOfManuals(markUnbuilt(m.html, slugs), m.slug, o.repoUrl);
    if (o.copyPictures === false) {
      const pageDir = join(o.out, m.slug);
      const manualDir = join(o.src, m.slug);
      m.html = m.html.replace(
        /(\ssrc=")([^"#:]+)"/g,
        (_m, pre: string, path: string) =>
          `${pre}${relative(pageDir, join(manualDir, path)).split("\\").join("/")}"`,
      );
    }
    entries.push(...searchEntries(m.slug, m.title, m.html));
    const dir = join(o.out, m.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "index.html"),
      page({ title: m.title, root: "../", manuals, current: m, body: m.html }),
    );
    const img = join(o.src, m.slug, "img");
    if (existsSync(img) && o.copyPictures !== false)
      cpSync(img, join(dir, "img"), { recursive: true });
  }

  const homeMd = join(o.src, "README.md");
  let home: string;
  if (existsSync(homeMd)) {
    const raw = renderMarkdown(readFileSync(homeMd, "utf8"));
    home = linksOutOfManuals(
      markUnbuilt(wrapPlatforms(mermaidBlocks(rewriteLinks(raw))), slugs),
      "",
      o.repoUrl,
    );
    entries.push(
      ...searchEntries("", "Manuals home", home).map((e) => ({
        ...e,
        manual: ".",
      })),
    );
  } else {
    home = `<h1>FleetCommand manuals</h1><ul>${manuals.map((m) => `<li><a href="${m.slug}/index.html">${escapeHtml(m.title)}</a></li>`).join("")}</ul>`;
  }
  writeFileSync(
    join(o.out, "index.html"),
    page({ title: "FleetCommand manuals", root: "", manuals, body: home }),
  );
  writeFileSync(
    join(o.out, "terms.html"),
    page({
      title: "Index of terms",
      root: "",
      manuals,
      body: termsPage(manuals),
    }),
  );
  writeFileSync(
    join(o.out, "search-index.js"),
    `window.SEARCH_INDEX=${JSON.stringify(entries).replace(/</g, "\\u003c")};\n`,
  );
  const terms = new Set(
    manuals.flatMap((m) => m.terms.map((t) => t.term.toLowerCase())),
  ).size;
  return { manuals: slugs, entries: entries.length, terms, problems };
}

/**
 * The files buildSite writes into its `out` folder for the manuals in `src`, relative to `out`
 * with forward slashes. The site is not committed (bug B25), so link checks use this list to
 * know a link into it is sound before it is built.
 */
export function siteOutputs(src: string): string[] {
  return [
    "index.html",
    "terms.html",
    "search-index.js",
    "assets/site.css",
    "assets/site.js",
    "assets/mermaid.min.js",
    ...findManuals(src).map((slug) => `${slug}/index.html`),
  ];
}

/** Where the mermaid browser build is, from the installed package. */
export function mermaidPath(): string {
  const find = () =>
    join(
      dirname(Bun.resolveSync("mermaid/package.json", import.meta.dir)),
      "dist",
      "mermaid.min.js",
    );
  try {
    return find();
  } catch {
    // A checkout that has not run `bun install` since mermaid was added: install, then look again.
    console.log("mermaid is not installed: running bun install");
    const r = Bun.spawnSync([process.execPath, "install"], {
      cwd: join(import.meta.dir, ".."),
      stdout: "inherit",
      stderr: "inherit",
    });
    // Bun remembers the failed lookup, so look for the file itself.
    const file = join(
      import.meta.dir,
      "..",
      "node_modules",
      "mermaid",
      "dist",
      "mermaid.min.js",
    );
    if (r.exitCode !== 0 || !existsSync(file))
      throw new Error(
        "mermaid is still missing: run bun install, then bun run docs:site",
      );
    return file;
  }
}

if (import.meta.main) {
  const repo = join(import.meta.dir, "..");
  const src = join(repo, "docs", "manuals");
  const out = join(src, "site");
  const repoUrl = process.env.FLEET_DOCS_REPO_URL || undefined;
  const r = buildSite({
    src,
    out,
    mermaidJs: mermaidPath(),
    repoUrl,
    copyPictures: false,
  });
  for (const p of r.problems) console.error(`PROBLEM: ${p}`);
  console.log(
    `docs site: ${r.manuals.length} manual(s) (${r.manuals.join(", ")}), ${r.entries} searchable sections, ${r.terms} index terms`,
  );
  console.log(`open ${join("docs", "manuals", "site", "index.html")}`);
  process.exit(r.problems.length ? 1 : 0);
}
