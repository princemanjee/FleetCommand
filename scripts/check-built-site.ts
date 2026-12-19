// The built-site check (P24.SS1.SH1.T2): reads the HTML Jekyll wrote into .fleet/pages/site and
// finds what the source checks cannot. Every href and src that stays inside the site must reach a
// built file (and, with a #fragment, an element with that id), and no page may load anything from
// another site: a script, stylesheet, image, frame, media file or CSS url() on another origin is a
// problem. A link a visitor clicks (<a href>, <area href>) may leave the site.
// `bun run pages:publish` runs it after the build and refuses to push on any problem; it prints one
// PROBLEM line each. Run on its own: `bun scripts/check-built-site.ts [site-folder] [baseurl]`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
/** <link rel> values that make the browser fetch the target (the others, such as canonical, only name it). */
const LOADING_RELS = new Set([
  "stylesheet",
  "icon",
  "shortcut",
  "apple-touch-icon",
  "preload",
  "modulepreload",
  "prefetch",
  "manifest",
  "mask-icon",
]);

/**
 * The loads from another site that are allowed on purpose, each one exact URL (never a host or a
 * pattern): the owner's own tag manager (P24.SS1.SH1.T9). A page may load these and nothing else.
 */
export const ALLOWED_LOADS: readonly string[] = [
  "https://www.googletagmanager.com/gtm.js?id=GTM-PP83SZB6",
];

export type Ref = { tag: string; attr: string; value: string; loads: boolean };

function decode(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Every href, src and srcset reference in a page, with whether it loads (rather than being clicked). */
export function refsOf(html: string): Ref[] {
  const refs: Ref[] = [];
  const body = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const m of body.matchAll(
    /<([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi,
  )) {
    const tag = (m[1] ?? "").toLowerCase();
    const attrs = m[2] ?? "";
    const get = (name: string): string | undefined => {
      const a = new RegExp(
        `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
        "i",
      ).exec(attrs);
      return a ? decode(a[1] ?? a[2] ?? a[3] ?? "") : undefined;
    };
    const href = get("href");
    if (href !== undefined) {
      const rels = (get("rel") ?? "").toLowerCase().split(/\s+/);
      const clicked = tag === "a" || tag === "area";
      const loads =
        !clicked && (tag !== "link" || rels.some((r) => LOADING_RELS.has(r)));
      refs.push({ tag, attr: "href", value: href, loads });
    }
    const src = get("src");
    if (src !== undefined)
      refs.push({ tag, attr: "src", value: src, loads: true });
    for (const name of ["srcset", "imagesrcset"]) {
      const set = get(name);
      if (set)
        for (const part of set.split(",")) {
          const url = part.trim().split(/\s+/)[0];
          if (url) refs.push({ tag, attr: name, value: url, loads: true });
        }
    }
    const style = get("style");
    if (style)
      for (const u of cssUrls(style))
        refs.push({ tag, attr: "style", value: u, loads: true });
  }
  for (const m of body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    for (const u of cssUrls(m[1] ?? ""))
      refs.push({ tag: "style", attr: "url()", value: u, loads: true });
  return refs;
}

function cssUrls(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi,
  ))
    out.push(m[1] ?? m[2] ?? m[3] ?? "");
  for (const m of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi))
    out.push(m[1] ?? m[2] ?? "");
  return out.filter(Boolean);
}

/** The ids and anchor names in a page. */
export function anchorsOf(html: string): Set<string> {
  const ids = new Set<string>();
  for (const m of html.matchAll(
    /\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
  ))
    ids.add(decode(m[1] ?? m[2] ?? ""));
  return ids;
}

/** Every file under a folder, as absolute paths. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

/** The built file a site path names: the file itself, or a folder's index.html; undefined when none. */
function builtFile(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  if (statSync(path).isDirectory()) {
    const index = join(path, "index.html");
    return existsSync(index) ? index : undefined;
  }
  return path;
}

/**
 * The problems in a built site: one line each, naming the page and the link. `baseurl` is the path
 * the site is served under (Jekyll's baseurl, "/FleetCommand"), which root-relative links start with.
 */
export function checkBuiltSite(site: string, baseurl = ""): string[] {
  const root = resolve(site);
  const base = baseurl.replace(/\/+$/, "");
  const problems: string[] = [];
  if (!existsSync(join(root, "index.html")))
    return [`${root}: the built site has no index.html`];
  const pages = filesUnder(root)
    .filter((f) => f.endsWith(".html"))
    .sort();
  const anchorCache = new Map<string, Set<string>>();
  const anchors = (file: string) => {
    let a = anchorCache.get(file);
    if (!a) {
      a = anchorsOf(readFileSync(file, "utf8"));
      anchorCache.set(file, a);
    }
    return a;
  };
  for (const page of pages) {
    const name = relative(root, page).split(sep).join("/");
    const bad = (what: string, link: string) =>
      problems.push(`${name}: ${what} ${link}`);
    for (const ref of refsOf(readFileSync(page, "utf8"))) {
      const link = ref.value.trim();
      const shown = `${ref.attr}="${link}"`;
      if (!link) {
        bad("empty", shown);
        continue;
      }
      if (SCHEME.test(link)) {
        if (
          /^(?:mailto|tel|sms|javascript|data|blob|about):/i.test(link) &&
          !ref.loads
        )
          continue;
        if (/^(?:data|blob):/i.test(link)) continue;
        if (ref.loads && ALLOWED_LOADS.includes(link)) continue;
        if (ref.loads) bad("loads from another site:", shown);
        continue;
      }
      const hash = link.indexOf("#");
      const noHash = hash >= 0 ? link.slice(0, hash) : link;
      const fragment = hash >= 0 ? safeDecode(link.slice(hash + 1)) : "";
      const pathPart = safeDecode(noHash.split("?")[0] ?? "");
      let target: string;
      if (!pathPart) target = page;
      else if (pathPart.startsWith("/")) {
        if (base && pathPart !== base && !pathPart.startsWith(`${base}/`)) {
          bad("points outside the site's base path", shown);
          continue;
        }
        target = join(root, pathPart.slice(base.length));
      } else target = resolve(dirname(page), pathPart);
      if (relative(root, target).startsWith("..")) {
        bad("leaves the built site:", shown);
        continue;
      }
      const file = builtFile(target);
      if (!file) {
        bad("is broken, no built file for", shown);
        continue;
      }
      if (
        fragment &&
        fragment !== "top" &&
        file.endsWith(".html") &&
        !anchors(file).has(fragment)
      )
        bad(
          "is broken, missing anchor in " +
            relative(root, file).split(sep).join("/") +
            " for",
          shown,
        );
    }
  }
  return problems;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The baseurl from the repository's _config.yml ("" when it has none). */
export function baseurlOf(repo: string): string {
  const cfg = join(repo, "_config.yml");
  if (!existsSync(cfg)) return "";
  const m = /^baseurl:\s*["']?([^"'\s#]*)/m.exec(readFileSync(cfg, "utf8"));
  return m?.[1] ?? "";
}

if (import.meta.main) {
  const repo = resolve(import.meta.dir, "..");
  const site = resolve(
    process.argv[2] ?? join(repo, ".fleet", "pages", "site"),
  );
  const problems = checkBuiltSite(site, process.argv[3] ?? baseurlOf(repo));
  for (const p of problems) console.log(`PROBLEM: ${p}`);
  console.log(`built-site link check: ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
