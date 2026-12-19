// Links to Markdown sources in the built site (P24.SS1.SH1.T9). Jekyll's own jekyll-relative-links
// rewrites only some Markdown links; a link written as raw HTML in a page, or to a README.md that
// jekyll-readme-index turned into a folder page, stays `...README.md` in the built HTML and is dead
// on the live site. This runs over the built site after Jekyll: every `href` to a `.md` source
// becomes its built page (README.md and index.md become the folder, `a.md` becomes `a.html`), kept
// relative so the base path does not matter, or the GitHub source when the site has no page for it.
// The built-site check then proves it; the check itself is never loosened.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

export type MdLinkOptions = {
  /** `owner/name` on GitHub, for a source with no page (the `repository` in _config.yml). */
  repo: string;
  /** The path the site is served under, which a root-relative link starts with ("/FleetCommand"). */
  baseurl?: string;
  /** The branch the GitHub source links name. */
  branch?: string;
};

export type MdLinkResult = {
  /** How many links went to a built page. */
  pages: number;
  /** How many went to the GitHub source. */
  github: number;
  /** Links it could not map (they leave the site), one line each. */
  problems: string[];
};

const SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function htmlFiles(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...htmlFiles(dir, rel));
    else if (e.name.endsWith(".html")) out.push(rel);
  }
  return out;
}

/** The repository `owner/name` in `_config.yml`, or undefined. */
export function repositoryOf(root: string): string | undefined {
  const cfg = join(root, "_config.yml");
  if (!existsSync(cfg)) return undefined;
  return /^repository:\s*["']?([^"'\s#]+)/m.exec(
    readFileSync(cfg, "utf8"),
  )?.[1];
}

/**
 * Rewrite every `.md` link in the built HTML under `site`, in place. A link that is external, has
 * no `.md` path, or is a plain word in text is left as it is.
 */
export function rewriteMdLinks(
  site: string,
  opts: MdLinkOptions,
): MdLinkResult {
  const base = (opts.baseurl ?? "").replace(/\/+$/, "");
  const branch = opts.branch ?? "main";
  const result: MdLinkResult = { pages: 0, github: 0, problems: [] };
  const built = (rel: string) => existsSync(join(site, rel));
  /** The built page for a Markdown source at `src` (site-relative), as a site-relative path, or undefined. */
  const pageOf = (src: string): string | undefined => {
    const dir = posix.dirname(src) === "." ? "" : posix.dirname(src);
    const name = posix.basename(src);
    if (/^(?:readme|index)\.md$/i.test(name)) {
      if (built(posix.join(dir, "index.html"))) return dir ? `${dir}/` : "/";
    }
    const html = `${src.slice(0, -".md".length)}.html`;
    if (built(html)) return html;
    return undefined;
  };

  for (const page of htmlFiles(site)) {
    const text = readFileSync(join(site, page), "utf8");
    const out = text.replace(
      /(<a\b[^>]*?\shref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
      (whole, head: string, dq: string | undefined, sq: string | undefined) => {
        const value = dq ?? sq ?? "";
        const quote = dq !== undefined ? '"' : "'";
        if (SCHEME.test(value) && !value.startsWith("/")) return whole;
        if (value.startsWith("//")) return whole;
        const cut = value.search(/[?#]/);
        const raw = cut < 0 ? value : value.slice(0, cut);
        const tail = cut < 0 ? "" : value.slice(cut);
        if (!/\.md$/i.test(raw)) return whole;
        // The file is named plainly (spaces, not %20); what is written back is encoded again.
        let path = raw;
        try {
          path = decodeURIComponent(raw);
        } catch {
          // a stray %: look it up as written
        }
        // Where the source is, relative to the site's root.
        let src: string;
        if (path.startsWith("/")) {
          if (base && path !== base && !path.startsWith(`${base}/`))
            return whole;
          src = posix.normalize(path.slice(base.length)).replace(/^\/+/, "");
        } else src = posix.normalize(posix.join(posix.dirname(page), path));
        if (src.startsWith("..")) {
          result.problems.push(`${page}: link ${value} leaves the site`);
          return whole;
        }
        const target = pageOf(src);
        let href: string;
        if (target === undefined) {
          result.github++;
          href = `https://github.com/${opts.repo}/blob/${branch}/${encodeURI(src)}${tail}`;
        } else {
          result.pages++;
          if (path.startsWith("/"))
            href = `${base}${target.startsWith("/") ? "" : "/"}${encodeURI(target)}${tail}`;
          else {
            const isDir = target.endsWith("/");
            let rel = posix.relative(
              posix.dirname(page),
              isDir ? target.slice(0, -1) : target,
            );
            if (isDir) rel = rel === "" ? "./" : `${rel}/`;
            href = `${encodeURI(rel)}${tail}`;
          }
        }
        return `${head}${quote}${href}${quote}`;
      },
    );
    if (out !== text) writeFileSync(join(site, page), out);
  }
  return result;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const site = process.argv[2] ?? join(root, ".fleet", "pages", "site");
  const repo = repositoryOf(root);
  if (!repo) throw new Error("_config.yml has no repository");
  const r = rewriteMdLinks(site, { repo });
  for (const p of r.problems) console.log(`PROBLEM: ${p}`);
  console.log(
    `md links: ${r.pages} to built pages, ${r.github} to GitHub, ${r.problems.length} problem(s)`,
  );
  process.exit(r.problems.length ? 1 : 0);
}
