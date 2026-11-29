// `bun run pages:publish` (P8.SS1.SH1.T78): the parts that need neither Docker nor GitHub. The
// build and the staged gh-pages commit are tried for real with `bun run pages:publish -- --dry-run`.
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BRANCH,
  dockerArgs,
  listFiles,
  pagesDirs,
  parseArgs,
} from "../scripts/pages-publish.ts";
import { scratchDir } from "../src/scratch.ts";

const repo = resolve(import.meta.dir, "..");

describe("pages:publish", () => {
  test("is a package.json script", async () => {
    const pkg = (await Bun.file(join(repo, "package.json")).json()) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["pages:publish"]).toBe("bun scripts/pages-publish.ts");
  });

  test("reads its options and refuses an unknown one", () => {
    expect(parseArgs([])).toEqual({
      dryRun: false,
      noBuild: false,
      allowDirty: false,
    });
    expect(parseArgs(["--dry-run", "--allow-dirty"])).toEqual({
      dryRun: true,
      noBuild: false,
      allowDirty: true,
    });
    expect(() => parseArgs(["--push"])).toThrow("unknown option --push");
  });

  test("works only under the repository's .fleet/pages folder", () => {
    const d = pagesDirs(repo);
    const base = join(repo, ".fleet", "pages");
    expect(d.work).toBe(base);
    for (const p of [d.src, d.site, d.publish])
      expect(p.startsWith(base)).toBe(true);
  });

  test("publishes to gh-pages with the github-pages Jekyll build in Docker", () => {
    expect(BRANCH).toBe("gh-pages");
    const args = dockerArgs("/x/.fleet/pages");
    expect(args).toContain("ruby:3.3");
    expect(args).toContain("type=bind,source=/x/.fleet/pages,target=/work");
    expect(args.at(-1)).toContain("github-pages");
    expect(args.at(-1)).toContain("jekyll build -s /work/src -d /work/site");
  });

  test("lists built files with forward slashes, sorted, without .git", () => {
    const dir = scratchDir("pages-publish-");
    try {
      mkdirSync(join(dir, "docs", "adr"), { recursive: true });
      mkdirSync(join(dir, ".git"));
      writeFileSync(join(dir, ".git", "HEAD"), "x");
      writeFileSync(join(dir, "index.html"), "x");
      writeFileSync(join(dir, ".nojekyll"), "");
      writeFileSync(join(dir, "docs", "adr", "a.html"), "x");
      expect(listFiles(dir)).toEqual([
        ".nojekyll",
        "docs/adr/a.html",
        "index.html",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
