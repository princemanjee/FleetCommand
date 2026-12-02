// Bug B25 (P2.SS1.SH1.T13): the manuals site in docs/manuals/site is generated, so no branch
// carries it. Two branches that each edit a manual and run the site build merge without a
// conflict, and `bun run pages:publish` builds the site into the copy it publishes.
import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { buildSite, mermaidPath } from "../scripts/docs-site.ts";
import { buildManualsSite, MANUALS_SITE } from "../scripts/pages-publish.ts";
import { scratchDir } from "../src/scratch.ts";

const repo = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      // Git for Windows checks text out with CRLF by default; the PC's merge check failed here
      // when the scratch repo lacked this repo's .gitattributes (eol=lf). Set it everywhere.
      "-c",
      "core.autocrlf=true",
      ...args,
    ],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: r.exitCode,
    out: `${r.stdout.toString()}${r.stderr.toString()}`.trim(),
  };
}

function manual(slug: string, body: string) {
  return `# ${slug}\n\n## Contents\n\n- [Part](#part)\n\n## Part\n\n${body}\n\n## Index\n\n- ${slug} term: [Part](#part)\n`;
}

describe("the generated manuals site", () => {
  test("is not tracked by git and is ignored", () => {
    const tracked = git(repo, "ls-files", "--", MANUALS_SITE);
    expect(tracked.out).toBe("");
    const ignored = git(
      repo,
      "check-ignore",
      "-q",
      "--no-index",
      `${MANUALS_SITE}/search-index.js`,
    );
    expect(ignored.code).toBe(0);
  });

  test("two branches that each edit a manual and build the site merge without a conflict", () => {
    const dir = scratchDir("b25-merge-");
    dirs.push(dir);
    expect(git(dir, "init", "-q", "-b", "main").code).toBe(0);
    for (const f of [".gitignore", ".gitattributes"])
      copyFileSync(join(repo, f), join(dir, f));
    const src = join(dir, "docs", "manuals");
    for (const slug of ["alpha", "beta"]) {
      mkdirSync(join(src, slug), { recursive: true });
      writeFileSync(join(src, slug, "README.md"), manual(slug, "First."));
    }
    const build = () =>
      expect(
        buildSite({
          src,
          out: join(src, "site"),
          mermaidJs: mermaidPath(),
          copyPictures: false,
        }).problems,
      ).toEqual([]);
    build();
    git(dir, "add", "-A");
    expect(git(dir, "commit", "-q", "-m", "base").code).toBe(0);

    for (const [branch, slug] of [
      ["a", "alpha"],
      ["b", "beta"],
    ] as const) {
      git(dir, "checkout", "-q", "-b", branch, "main");
      writeFileSync(
        join(src, slug, "README.md"),
        manual(slug, `Changed on ${branch}.`),
      );
      build();
      git(dir, "add", "-A");
      expect(git(dir, "commit", "-q", "-m", branch).code).toBe(0);
      const files = git(dir, "show", "--name-only", "--format=", "HEAD").out;
      expect(files).toBe(`docs/manuals/${slug}/README.md`);
    }

    git(dir, "checkout", "-q", "main");
    expect(git(dir, "merge", "-q", "--no-edit", "a").code).toBe(0);
    const second = git(dir, "merge", "-q", "--no-edit", "b");
    expect(second).toEqual({ code: 0, out: "" });
  });

  test("pages:publish builds the site into the copy of HEAD it publishes", () => {
    const dir = scratchDir("b25-publish-");
    dirs.push(dir);
    const src = join(dir, "docs", "manuals");
    mkdirSync(join(src, "alpha"), { recursive: true });
    writeFileSync(join(src, "alpha", "README.md"), manual("alpha", "Hi."));
    expect(buildManualsSite(dir)).toEqual([]);
    const site = join(dir, MANUALS_SITE);
    for (const f of [
      "index.html",
      "terms.html",
      "search-index.js",
      "assets/mermaid.min.js",
      "alpha/index.html",
    ])
      expect(existsSync(join(site, f))).toBe(true);
    expect(readFileSync(join(site, "search-index.js"), "utf8")).toContain(
      "alpha",
    );
  });

  test("pages:publish stops on a manual the site build finds a problem in", () => {
    const dir = scratchDir("b25-problem-");
    dirs.push(dir);
    const src = join(dir, "docs", "manuals");
    mkdirSync(join(src, "alpha"), { recursive: true });
    writeFileSync(join(src, "alpha", "README.md"), "# alpha\n\nNo contents.\n");
    expect(buildManualsSite(dir).length).toBeGreaterThan(0);
  });
});
