// Redirects from the docs' old addresses (P24.SS3.SH1.T4).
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
import { dirname, join } from "node:path";
import { type Config, siteUrls } from "../scripts/pages-site.ts";
import {
  addFallbackRedirects,
  addRedirects,
  builtDocsUrls,
  checkRedirects,
  oldAddresses,
  redirectTarget,
  stubPage,
  stubPath,
} from "../scripts/site-redirects.ts";

const repo = join(import.meta.dir, "..");
const urls = [
  "/",
  "/about.html",
  "/docs/",
  "/docs/glossary.html",
  "/docs/manuals/",
  "/docs/manuals/site/index.html",
  "/docs/manuals/site/assets/site.css",
  "/docs/verb-map.json",
  "/docs/readme.html",
];

describe("the old addresses", () => {
  test("are the /docs/ pages without the /docs prefix", () => {
    expect([...oldAddresses(urls)]).toEqual([
      ["/glossary.html", "/docs/glossary.html"],
      ["/manuals/", "/docs/manuals/"],
      ["/manuals/site/index.html", "/docs/manuals/site/index.html"],
      ["/readme.html", "/docs/readme.html"],
    ]);
  });

  test("leave out the Docs Library itself, pictures, scripts and data files", () => {
    const old = [...oldAddresses(urls).keys()];
    expect(old).not.toContain("/");
    expect(old.some((o) => o.endsWith(".css") || o.endsWith(".json"))).toBe(
      false,
    );
  });

  test("never take the place of a marketing page", () => {
    const old = oldAddresses(["/docs/about.html", "/docs/index.html"]);
    expect(old.size).toBe(0);
  });

  test("cover every page the real site builds under /docs/", () => {
    const config = Bun.YAML.parse(
      readFileSync(join(repo, "_config.yml"), "utf8"),
    ) as Config;
    const built = [...siteUrls(repo, config).keys()];
    const old = oldAddresses(built);
    expect(old.get("/glossary.html")).toBe("/docs/glossary.html");
    expect(old.get("/manuals/quick-start/")).toBe("/docs/manuals/quick-start/");
    // The manuals' search page: its folder address is also /manuals/site/index.html.
    expect(old.get("/manuals/site/")).toBe("/docs/manuals/site/");
    expect(old.get("/adr/")).toBe("/docs/adr/");
  });
});

describe("the stub pages", () => {
  test("a folder address is its index.html, a page is itself", () => {
    expect(stubPath("/manuals/")).toBe("manuals/index.html");
    expect(stubPath("/glossary.html")).toBe("glossary.html");
  });

  test("hold only front matter naming the new address", () => {
    expect(stubPage("/docs/glossary.html")).toBe(
      "---\nredirect_to: /docs/glossary.html\nsitemap: false\n---\n",
    );
  });

  const tmp = mkdtempSync(join(tmpdir(), "site-redirects-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  test("are written into the copy, and never over a file that is there", () => {
    writeFileSync(join(tmp, "readme.html"), "keep me");
    const written = addRedirects(tmp, urls);
    expect(written).toEqual([
      "/glossary.html",
      "/manuals/",
      "/manuals/site/index.html",
    ]);
    expect(existsSync(join(tmp, "manuals", "index.html"))).toBe(true);
    expect(readFileSync(join(tmp, "readme.html"), "utf8")).toBe("keep me");
  });
});

describe("reading the built redirects back", () => {
  const tmp = mkdtempSync(join(tmpdir(), "site-redirects-built-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(tmp, rel)), { recursive: true });
    writeFileSync(join(tmp, rel), text);
  };
  const refresh = (to: string) =>
    `<!DOCTYPE html><meta http-equiv="refresh" content="0; url=${to}">`;
  put("docs/glossary.html", "glossary");
  put("docs/manuals/index.html", "manuals");
  put(
    "glossary.html",
    refresh("https://cv.princerehman.com/FleetCommand/docs/glossary.html"),
  );
  put("manuals/index.html", refresh("/FleetCommand/docs/gone/"));

  test("finds the pages under /docs/ in the built site", () => {
    expect(builtDocsUrls(tmp).sort()).toEqual([
      "/docs/glossary.html",
      "/docs/manuals/",
    ]);
  });

  test("reads the address a redirect page sends to", () => {
    expect(redirectTarget(refresh("/x/"))).toBe("/x/");
    expect(redirectTarget("<p>no redirect</p>")).toBeUndefined();
  });

  test("passes a redirect to a built page, and finds one that goes nowhere or is missing", () => {
    const problems = checkRedirects(
      tmp,
      [...builtDocsUrls(tmp), "/docs/missing.html"],
      "/FleetCommand",
    );
    expect(problems).toEqual([
      "redirect: /manuals/ sends to /FleetCommand/docs/gone/, not to /docs/manuals/",
      "redirect: old address /missing.html was not built",
    ]);
  });

  test("writes a plain page where Jekyll skipped an excluded name, and the check passes it", () => {
    put("docs/agents/index.html", "agents");
    put("docs/qpu/A B.html", "a b");
    const base = "/FleetCommand";
    const docs = builtDocsUrls(tmp);
    const written = addFallbackRedirects(tmp, docs, base);
    expect(written).toEqual(["/agents/", "/qpu/A B.html"].sort());
    expect(readFileSync(join(tmp, "qpu", "A B.html"), "utf8")).toContain(
      'content="0; url=/FleetCommand/docs/qpu/A%20B.html"',
    );
    // Only the address the earlier test left wrong still fails.
    expect(checkRedirects(tmp, docs, base)).toEqual([
      "redirect: /manuals/ sends to /FleetCommand/docs/gone/, not to /docs/manuals/",
    ]);
  });
});
