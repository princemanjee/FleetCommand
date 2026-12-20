// Redirects from the docs' old addresses (P24.SS3.SH1.T4). Before the Pages site moved to the repo
// root (P8.SS1.SH1.T76), the docs were the site: /glossary.html, /manuals/ and the rest. They now
// live under /docs/, so every old address needs a page that sends the visitor to the new one.
//
// jekyll-redirect-from (a GitHub Pages plugin) writes the redirect page for a source page that has
// `redirect_to` in its front matter. The stubs are written into the publish's copy of the repository
// (never into a commit), so the repository holds no second copy of every address. The publish then
// reads the built stubs back (checkRedirects): each one must send to a page the site built.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Root pages and folders that are not docs, so an old docs address never takes their place. */
const ROOT_KEEPS = new Set([
  "/",
  "/index.html",
  "/about.html",
  "/creator.html",
]);

/**
 * The old address of each page under /docs/: the same path without the /docs prefix. Only pages
 * (a folder address or an .html file) get a redirect; pictures, scripts and data files do not.
 * `/docs/` itself has none (the old root is the home page now). Sorted.
 */
export function oldAddresses(urls: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const url of urls) {
    if (!url.startsWith("/docs/") || url === "/docs/") continue;
    if (!(url.endsWith("/") || url.endsWith(".html"))) continue;
    const old = url.slice("/docs".length);
    if (ROOT_KEEPS.has(old) || old.startsWith("/assets/")) continue;
    out.set(old, url);
  }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** The source file for an old address: `/a/` is a/index.html, `/a.html` is a.html. */
export function stubPath(old: string): string {
  return (old.endsWith("/") ? `${old}index.html` : old).slice(1);
}

/** The stub page: front matter only; the plugin fills in the redirect. */
export function stubPage(target: string): string {
  return `---\nredirect_to: ${target}\nsitemap: false\n---\n`;
}

/**
 * Write a stub for every old address into `src` (a copy of the repository). A stub never replaces
 * a file that is already there. Returns the old addresses written.
 */
export function addRedirects(src: string, urls: Iterable<string>): string[] {
  const written: string[] = [];
  for (const [old, target] of oldAddresses(urls)) {
    const file = join(src, stubPath(old));
    if (existsSync(file)) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, stubPage(target));
    written.push(old);
  }
  return written;
}

/** A plain redirect page, the shape the plugin writes, for an address it could not build. */
export function fallbackPage(to: string): string {
  return `<!DOCTYPE html>\n<html lang="en-US">\n  <meta charset="utf-8">\n  <title>Redirecting&hellip;</title>\n  <link rel="canonical" href="${to}">\n  <script>location="${to}"</script>\n  <meta http-equiv="refresh" content="0; url=${to}">\n  <meta name="robots" content="noindex">\n  <h1>Redirecting&hellip;</h1>\n  <a href="${to}">Click here if you are not redirected.</a>\n</html>\n`;
}

/**
 * Write a plain redirect page into the built `site` for each old address Jekyll left out. The
 * plugin cannot build a page under a folder `_config.yml` excludes (agents/, spikes/), or one whose
 * name starts with an excluded name (development.html, for dev). Returns the addresses written.
 */
export function addFallbackRedirects(
  site: string,
  urls: Iterable<string>,
  baseurl: string,
): string[] {
  const written: string[] = [];
  for (const [old, target] of oldAddresses(urls)) {
    const file = join(site, stubPath(old));
    if (existsSync(file)) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, fallbackPage(encodeURI(`${baseurl}${target}`)));
    written.push(old);
  }
  return written;
}

/** The addresses of the built pages under /docs/, read from the built site's files. */
export function builtDocsUrls(site: string): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const e of readdirSync(join(site, rel), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) visit(r);
      else if (e.name === "index.html") out.push(`/${rel}/`);
      else if (e.name.endsWith(".html")) out.push(`/${r}`);
    }
  };
  if (existsSync(join(site, "docs"))) visit("docs");
  return out;
}

/** The address a built redirect page sends to, or undefined when the page is not a redirect. */
export function redirectTarget(html: string): string | undefined {
  const m =
    /<meta\s+http-equiv=["']refresh["']\s+content=["']\s*\d+\s*;\s*url=([^"']+)["']/i.exec(
      html,
    );
  return m?.[1];
}

/**
 * Problems with the built redirects: every old address must be a built page that sends to a built
 * page. `baseurl` is the site's path prefix (`/FleetCommand`).
 */
export function checkRedirects(
  site: string,
  urls: Iterable<string>,
  baseurl: string,
): string[] {
  const problems: string[] = [];
  const exists = (u: string) => {
    const p = u.split("#")[0] ?? "";
    const rel = (p.endsWith("/") ? `${p}index.html` : p).replace(/^\//, "");
    return existsSync(join(site, rel));
  };
  for (const [old, target] of oldAddresses(urls)) {
    const file = join(site, stubPath(old));
    if (!existsSync(file)) {
      problems.push(`redirect: old address ${old} was not built`);
      continue;
    }
    const to = redirectTarget(readFileSync(file, "utf8"));
    if (to === undefined) {
      problems.push(`redirect: ${old} is built but does not redirect`);
      continue;
    }
    let path = to.replace(/^https?:\/\/[^/]+/, "");
    if (baseurl && path.startsWith(`${baseurl}/`))
      path = path.slice(baseurl.length);
    // The plugin writes a space as %20; the file name has the space.
    path = decodeURI(path);
    if (path !== target || !exists(path))
      problems.push(`redirect: ${old} sends to ${to}, not to ${target}`);
  }
  return problems;
}
