// `bun run docs:pages`: keep the GitHub Pages site ready to build, and check it (P8.SS1.SH1.T74).
//
// The site is served from main / (root) (P8.SS1.SH1.T76): its own pages (index.md, about.md,
// creator.md) and theme (_config.yml, _layouts, _includes, _data, assets) sit at the repo root, and
// the docs library stays in docs/ with its own index page at /docs/. _config.yml excludes everything
// else at the root, so Jekyll builds only the site and the docs.
//
// GitHub Pages builds the repo root with its own Jekyll and plugins, so there is no local build to run
// without Ruby. This script does what can be done without it: it copies GLOSSARY.md (which sits
// outside docs/) to docs/glossary.md, and it checks the site the way Jekyll would read it: the
// config uses only plugins GitHub Pages runs, front matter parses, every layout and include exists,
// no page without front matter holds Liquid, and every link in the navigation is a page the site
// builds. A github-pages Jekyll build of the repo root is the full check where Ruby is installed.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { siteOutputs } from "./docs-site.ts";
import { badMermaidLabels, mermaidParseProblems } from "./mermaid-labels.ts";

/** The plugins GitHub Pages runs, from its list of supported plugins. */
export const PAGES_PLUGINS = new Set([
  "jekyll-avatar",
  "jekyll-coffeescript",
  "jekyll-default-layout",
  "jekyll-feed",
  "jekyll-gist",
  "jekyll-github-metadata",
  "jekyll-include-cache",
  "jekyll-mentions",
  "jekyll-optional-front-matter",
  "jekyll-paginate",
  "jekyll-readme-index",
  "jekyll-redirect-from",
  "jekyll-relative-links",
  "jekyll-remote-theme",
  "jekyll-seo-tag",
  "jekyll-sitemap",
  "jekyll-titles-from-headings",
  "jemoji",
]);

/** The Liquid tags Jekyll 3 knows, so a misspelt tag is caught before GitHub Pages fails on it. */
const LIQUID_TAGS = new Set([
  "assign",
  "capture",
  "endcapture",
  "case",
  "when",
  "endcase",
  "comment",
  "endcomment",
  "for",
  "endfor",
  "break",
  "continue",
  "if",
  "elsif",
  "else",
  "endif",
  "unless",
  "endunless",
  "include",
  "include_relative",
  "link",
  "post_url",
  "raw",
  "endraw",
  "highlight",
  "endhighlight",
  "increment",
  "decrement",
  "cycle",
]);

const PAIRS: [string, string][] = [
  ["for", "endfor"],
  ["if", "endif"],
  ["unless", "endunless"],
  ["case", "endcase"],
  ["capture", "endcapture"],
  ["comment", "endcomment"],
  ["raw", "endraw"],
  ["highlight", "endhighlight"],
];

export type Config = {
  plugins?: string[];
  theme?: unknown;
  remote_theme?: unknown;
  exclude?: string[];
  baseurl?: string;
  fleet_version?: string;
  [key: string]: unknown;
};

export type NavGroup = {
  title: string;
  links: { title: string; url: string }[];
};

/** Split a file into its front matter (undefined when it has none) and its body. */
export function frontMatter(text: string): {
  data?: Record<string, unknown>;
  body: string;
  error?: string;
} {
  const t = text.replace(/^﻿/, "");
  if (!/^---\r?\n/.test(t)) return { body: t };
  const end = t.slice(4).search(/^---\s*$/m);
  if (end < 0) return { body: t, error: "front matter is not closed with ---" };
  const yaml = t.slice(4, 4 + end);
  const body = t.slice(4 + end).replace(/^---\s*\r?\n?/, "");
  try {
    const data = (Bun.YAML.parse(yaml) ?? {}) as Record<string, unknown>;
    if (typeof data !== "object" || Array.isArray(data))
      return { body, error: "front matter is not a mapping" };
    return { data, body };
  } catch (e) {
    return { body, error: `front matter does not parse: ${String(e)}` };
  }
}

/** Every file under `dir`, as posix paths relative to it, skipping folders `skip` says to. */
export function walk(
  dir: string,
  base = "",
  skip: (rel: string) => boolean = () => false,
): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!skip(rel)) out.push(...walk(dir, rel, skip));
    } else out.push(rel);
  }
  return out;
}

/** The site's own entries at the repo root; every other root entry must be in `exclude`. */
export const SITE_ROOT = new Set([
  "index.md",
  "about.md",
  "creator.md",
  "assets",
  "docs",
]);

/**
 * The files Jekyll reads for the site, without descending into folders it leaves out (the theme
 * folders are kept: Jekyll reads them, though they are not pages).
 */
export function siteFiles(site: string, config: Config): string[] {
  const theme = /^_(layouts|includes|data)$/;
  return walk(
    site,
    "",
    (rel) => !theme.test(rel) && isExcluded(rel, config.exclude ?? []),
  );
}

/** Whether Jekyll leaves a source path out of the site: `_` and `.` folders, and `exclude`. */
export function isExcluded(rel: string, exclude: string[]): boolean {
  if (rel.split("/").some((p) => p.startsWith("_") || p.startsWith(".")))
    return true;
  return exclude.some((x) => rel === x || rel.startsWith(`${x}/`));
}

/**
 * The URL Jekyll and the GitHub Pages plugins give a source file, relative to the site root:
 * `a/README.md` becomes `/a/` (jekyll-readme-index, when the folder has no index), `a/index.md`
 * becomes `/a/`, `a/b.md` becomes `/a/b.html`, and any other file keeps its path.
 */
export function urlOf(rel: string, files: Set<string>): string {
  const dir = posix.dirname(rel) === "." ? "" : `${posix.dirname(rel)}/`;
  const name = posix.basename(rel);
  if (/^readme\.md$/i.test(name)) {
    const hasIndex =
      files.has(`${dir}index.md`) || files.has(`${dir}index.html`);
    if (!hasIndex) return `/${dir}`;
  }
  if (name === "index.md" || name === "index.html") return `/${dir}`;
  if (name.endsWith(".md")) return `/${dir}${name.slice(0, -3)}.html`;
  return `/${rel}`;
}

/** The same URL either way round: `/a/` and `/a/index.html` are one page. */
const norm = (u: string) => {
  const p = u.split("#")[0] ?? "";
  return p.endsWith("/index.html") ? p.slice(0, -"index.html".length) : p;
};

/** The manuals site, which `bun run pages:publish` builds into its copy (not committed: bug B25). */
export const MANUALS_SITE = "docs/manuals/site";

/**
 * The pages and files the site builds, keyed by URL, each with its source path. The manuals site
 * counts whether or not it is built here, since the publish always builds it.
 */
export function siteUrls(site: string, config: Config): Map<string, string> {
  const generated = siteOutputs(join(site, "docs", "manuals")).map(
    (f) => `${MANUALS_SITE}/${f}`,
  );
  const all = [...new Set([...siteFiles(site, config), ...generated])];
  const files = new Set(all);
  const urls = new Map<string, string>();
  for (const rel of all) {
    if (isExcluded(rel, config.exclude ?? [])) continue;
    urls.set(norm(urlOf(rel, files)), rel);
  }
  return urls;
}

/** The glossary page: GLOSSARY.md with front matter, so the site can carry it. */
export function glossaryPage(glossary: string): string {
  return `---\ntitle: Glossary\ndescription: Every FleetCommand word, defined.\n---\n\n<!-- Copied from GLOSSARY.md by bun run docs:pages. Change GLOSSARY.md, not this file. -->\n\n${glossary}`;
}

/** The folders under docs/ whose page is an index of their Markdown files, with its title and lead. */
export const FOLDER_INDEXES: { dir: string; title: string; lead: string }[] = [
  {
    dir: "adr",
    title: "Architecture decision records",
    lead: "Each record gives a decision about how FleetCommand is built, the reasons and what it rules out.",
  },
  {
    dir: "spikes",
    title: "Spikes",
    lead: "Each spike is a short experiment and what it proved.",
  },
  {
    dir: "agents",
    title: "Agent docs",
    lead: "How agents working on FleetCommand find issues, use triage labels and read the domain docs.",
  },
];

/**
 * A folder's index page: a plain Markdown list of its pages by their first heading, so it reads
 * the same on GitHub and on the site, and holds no Liquid.
 */
export function folderIndex(
  docs: string,
  f: { dir: string; title: string; lead: string },
): string {
  const files = readdirSync(join(docs, f.dir))
    .filter((n) => n.endsWith(".md") && n !== "index.md")
    .sort();
  const items = files.map((n) => {
    const h1 =
      /^# (.+)$/m.exec(readFileSync(join(docs, f.dir, n), "utf8"))?.[1] ?? n;
    return `- [${h1.trim()}](${n})`;
  });
  return [
    "---",
    `title: ${f.title}`,
    "---",
    "",
    "<!-- Written by bun run docs:pages from the files in this folder. -->",
    "",
    `# ${f.title}`,
    "",
    f.lead,
    "",
    ...items,
    "",
  ].join("\n");
}

/** Problems that would break the GitHub Pages build or leave a dead link; empty when sound. */
export function checkPagesSite(repo: string): string[] {
  const site = repo;
  const docs = join(repo, "docs");
  const problems: string[] = [];
  const cfgPath = join(site, "_config.yml");
  if (!existsSync(cfgPath)) return ["_config.yml is missing at the repo root"];
  let config: Config;
  try {
    config = Bun.YAML.parse(readFileSync(cfgPath, "utf8")) as Config;
  } catch (e) {
    return [`_config.yml does not parse: ${String(e)}`];
  }
  if (existsSync(join(docs, "_config.yml")))
    problems.push(
      "docs/_config.yml: the site is built from the repo root; remove it",
    );
  for (const e of readdirSync(site)) {
    if (e.startsWith(".") || e.startsWith("_") || SITE_ROOT.has(e)) continue;
    if (!isExcluded(e, config.exclude ?? []))
      problems.push(
        `${e}: at the repo root but neither site content nor in _config.yml's exclude`,
      );
  }
  if (!(config.exclude ?? []).includes("README.md"))
    problems.push(
      "_config.yml: README.md must be excluded; it is GitHub's readme, not the site's home",
    );
  const home = join(site, "index.md");
  // A page on the marketing layout gets its Docs link from the layout's main menu and names the version in
  // its footer (site.fleet_version, checked against package.json below) (P24.SS2.SH1.T5).
  const onHomeLayout = (f: string) =>
    /^---\r?\n[\s\S]*?^layout: home\r?$[\s\S]*?^---/m.test(
      readFileSync(f, "utf8"),
    );
  if (!existsSync(home))
    problems.push("index.md is missing: it is the site's home page");
  else if (onHomeLayout(home)) {
    if (
      !/>Docs</.test(
        readFileSync(join(site, "_includes", "home-nav.html"), "utf8"),
      )
    )
      problems.push(
        "_includes/home-nav.html: the home page's main menu does not link to the docs library",
      );
  } else if (!/href="docs\/"/.test(readFileSync(home, "utf8")))
    problems.push("index.md: does not link to the docs library at docs/");
  if (!existsSync(join(docs, "index.md")))
    problems.push(
      "docs/index.md is missing: it is the docs library's index page",
    );

  // The docs' old addresses redirect to /docs/ through this plugin (P24.SS3.SH1.T4).
  if (!(config.plugins ?? []).includes("jekyll-redirect-from"))
    problems.push(
      "_config.yml: plugins must include jekyll-redirect-from; the docs' old addresses redirect through it",
    );
  for (const p of config.plugins ?? [])
    if (!PAGES_PLUGINS.has(p))
      problems.push(`_config.yml: plugin ${p} is not one GitHub Pages runs`);
  if (config.theme !== undefined || config.remote_theme !== undefined)
    problems.push(
      "_config.yml: the site must use its own layouts, not a theme",
    );
  for (const f of ["Gemfile", "Gemfile.lock"])
    for (const [d, label] of [
      [site, ""],
      [docs, "docs/"],
    ] as const)
      if (existsSync(join(d, f)))
        problems.push(
          `${label}${f}: GitHub Pages uses its own gems; remove it`,
        );
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  if (config.fleet_version !== pkg.version)
    problems.push(
      `_config.yml: fleet_version ${config.fleet_version} is not package.json's ${pkg.version}`,
    );
  // The home and About pages name the version in plain text (Markdown pages hold no Liquid).
  for (const page of ["index.md", "about.md", "docs/index.md"]) {
    const f = join(site, page);
    if (
      existsSync(f) &&
      !(page === "index.md" && onHomeLayout(f)) &&
      !readFileSync(f, "utf8").includes(`FleetCommand **${pkg.version}**`)
    )
      problems.push(
        `${page}: does not name FleetCommand **${pkg.version}**, package.json's version`,
      );
  }
  for (const f of FOLDER_INDEXES) {
    const p = join(docs, f.dir, "index.md");
    if (!existsSync(p) || readFileSync(p, "utf8") !== folderIndex(docs, f))
      problems.push(
        `docs/${f.dir}/index.md does not list the folder as it is now: run bun run docs:pages`,
      );
  }

  const layouts = new Set(
    existsSync(join(site, "_layouts"))
      ? readdirSync(join(site, "_layouts")).map((f) => f.replace(/\.html$/, ""))
      : [],
  );
  const includes = new Set(
    existsSync(join(site, "_includes"))
      ? readdirSync(join(site, "_includes"))
      : [],
  );
  const defaults = (config.defaults ?? []) as {
    values?: { layout?: string };
  }[];
  for (const d of defaults) {
    const l = d.values?.layout;
    if (l && !layouts.has(l))
      problems.push(
        `_config.yml: default layout ${l} has no _layouts/${l}.html`,
      );
  }

  const all = siteFiles(site, config);
  for (const rel of all) {
    if (!/\.(md|html|yml)$/.test(rel)) continue;
    const inTheme = /^_(layouts|includes)\//.test(rel);
    if (!inTheme && isExcluded(rel, config.exclude ?? [])) continue;
    if (rel.endsWith(".yml")) continue;
    const text = readFileSync(join(site, rel), "utf8");
    const fm = frontMatter(text);
    if (fm.error) problems.push(`${rel}: ${fm.error}`);
    const layout = fm.data?.layout;
    if (typeof layout === "string" && !layouts.has(layout))
      problems.push(`${rel}: layout ${layout} has no _layouts/${layout}.html`);
    // Jekyll runs Liquid on every page: a Markdown file (front matter or not, through
    // jekyll-optional-front-matter), an HTML file with front matter, and the theme.
    const liquid = inTheme || rel.endsWith(".md") || fm.data !== undefined;
    if (!liquid) continue;
    problems.push(...checkLiquid(rel, fm.body, includes));
  }

  // Mermaid draws a label it reads as a list, heading, link or code as "Unsupported markdown"
  // (bug B5). Every page the site builds is checked, and the repo README, which GitHub draws.
  const withDiagrams = [
    ...all.filter((rel) => rel.endsWith(".md")),
    ...(existsSync(join(site, "README.md")) ? ["README.md"] : []),
  ];
  const diagramPages: string[] = [];
  for (const rel of new Set(withDiagrams)) {
    const text = readFileSync(join(site, rel), "utf8");
    if (!text.includes("```mermaid")) continue;
    diagramPages.push(rel);
    for (const p of badMermaidLabels(text))
      problems.push(
        `${rel}: mermaid diagram ${p.block} label "${p.label}" is read as Markdown ${p.kinds.join(", ")}, which Mermaid draws as "Unsupported markdown"`,
      );
  }
  // A block Mermaid cannot parse at all is drawn as "Syntax error in text".
  for (const p of mermaidParseProblems(site, diagramPages))
    problems.push(
      `${p.file}: mermaid diagram ${p.block} does not parse, which Mermaid draws as "Syntax error in text": ${p.error}`,
    );

  const nav = existsSync(join(site, "_data", "nav.yml"))
    ? (Bun.YAML.parse(
        readFileSync(join(site, "_data", "nav.yml"), "utf8"),
      ) as NavGroup[])
    : [];
  if (nav.length === 0) problems.push("_data/nav.yml has no groups");
  const urls = siteUrls(site, config);
  // The docs navigation links back to the home page (P24.SS3.SH1.T4).
  if (!nav.some((g) => (g.links ?? []).some((l) => l.url === "/")))
    problems.push(
      "_data/nav.yml: the docs navigation must link back to the home page (url: /)",
    );
  for (const g of nav)
    for (const l of g.links ?? []) {
      if (/^[a-z]+:/i.test(l.url)) continue;
      if (!urls.has(norm(l.url)))
        problems.push(
          `nav: "${l.title}" links to ${l.url}, which the site does not build`,
        );
    }

  // Links the theme's own pages write with relative_url.
  for (const rel of all) {
    if (!/\.(md|html)$/.test(rel)) continue;
    const text = readFileSync(join(site, rel), "utf8");
    for (const m of text.matchAll(
      /\{\{\s*'([^']+)'\s*\|\s*relative_url\s*\}\}/g,
    )) {
      const u = m[1] ?? "";
      if (!urls.has(norm(u)))
        problems.push(`${rel}: links to ${u}, which the site does not build`);
    }
  }

  const creator = join(site, "creator.md");
  if (existsSync(creator)) {
    const text = readFileSync(creator, "utf8");
    const fm = frontMatter(text);
    if (fm.data?.status !== "draft for owner review")
      problems.push(
        "creator.md: front matter must say status: draft for owner review until the owner approves it",
      );
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(fm.body))
      problems.push("creator.md: holds an email address");
    if (/\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/.test(fm.body))
      problems.push("creator.md: holds a phone number");
  } else problems.push("creator.md is missing");

  const glossary = join(repo, "GLOSSARY.md");
  const copy = join(docs, "glossary.md");
  if (
    existsSync(glossary) &&
    (!existsSync(copy) ||
      readFileSync(copy, "utf8") !==
        glossaryPage(readFileSync(glossary, "utf8")))
  )
    problems.push(
      "docs/glossary.md is not GLOSSARY.md as it is now: run bun run docs:pages",
    );

  return problems;
}

/** Liquid problems in one file's body: unknown tags, unclosed blocks, missing includes. */
export function checkLiquid(
  rel: string,
  body: string,
  includes: Set<string>,
): string[] {
  const problems: string[] = [];
  // Text inside {% raw %} is not Liquid.
  const text = body.replace(
    /\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g,
    "",
  );
  const stack: string[] = [];
  for (const m of text.matchAll(/\{%-?\s*(\w+)([^%]*?)-?%\}/g)) {
    const tag = m[1] ?? "";
    if (!LIQUID_TAGS.has(tag)) {
      problems.push(`${rel}: unknown Liquid tag {% ${tag} %}`);
      continue;
    }
    if (tag === "include") {
      const args = (m[2] ?? "").trim();
      // An include whose name is one of its own parameters ({% include {{ include.card }} %}, the look includes)
      // cannot be checked here; its callers' card="<file>" is checked instead, just below.
      const name = /^\{\{\s*include\.\w+\s*\}\}/.test(args)
        ? ""
        : (args.split(/\s+/)[0] ?? "");
      if (name !== "" && !includes.has(name))
        problems.push(`${rel}: includes ${name}, which _includes lacks`);
      for (const c of args.matchAll(/\bcard="([^"]+)"/g))
        if (!includes.has(c[1] as string))
          problems.push(`${rel}: passes card ${c[1]}, which _includes lacks`);
    }
    const open = PAIRS.find(([o]) => o === tag);
    const close = PAIRS.find(([, c]) => c === tag);
    if (open) stack.push(tag);
    else if (close) {
      if (stack.pop() !== close[0])
        problems.push(`${rel}: {% ${tag} %} closes nothing`);
    }
  }
  for (const t of stack) problems.push(`${rel}: {% ${t} %} is never closed`);
  // A lone }} is plain text to Liquid; a {{ with no }} after it fails the build.
  for (const part of text.split("{{").slice(1))
    if (!part.includes("}}"))
      problems.push(`${rel}: a {{ is never closed with }}`);
  return problems;
}

if (import.meta.main) {
  const repo = join(import.meta.dir, "..");
  const glossary = readFileSync(join(repo, "GLOSSARY.md"), "utf8");
  writeFileSync(join(repo, "docs", "glossary.md"), glossaryPage(glossary));
  for (const f of FOLDER_INDEXES)
    writeFileSync(
      join(repo, "docs", f.dir, "index.md"),
      folderIndex(join(repo, "docs"), f),
    );
  const problems = checkPagesSite(repo);
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  const config = Bun.YAML.parse(
    readFileSync(join(repo, "_config.yml"), "utf8"),
  ) as Config;
  console.log(
    `pages site: ${siteUrls(repo, config).size} files and pages, ${problems.length} problem(s)`,
  );
  process.exit(problems.length ? 1 : 0);
}
