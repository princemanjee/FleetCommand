// `bun run pages:publish` (P8.SS1.SH1.T78): the parts that need neither Docker nor GitHub. The
// build and the staged gh-pages commit are tried for real with `bun run pages:publish -- --dry-run`.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  addInstallers,
  BRANCH,
  checkPublicPages,
  dockerArgs,
  INSTALLERS,
  listFiles,
  missingInstallers,
  pagesDirs,
  parseArgs,
  runFromCommit,
  uncommitted,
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

  // Task P10.SS1.SH1.T228: a publish from a machine with no Docker is handed to the Mac, which builds with --here.
  test("--here builds on this machine only", () => {
    expect(parseArgs(["--here"]).here).toBe(true);
    expect(parseArgs([]).here).toBeUndefined();
  });

  test("--commit runs the commit's own scripts, so a checkout on another branch cannot judge it", () => {
    const dir = scratchDir("pages-from-commit-");
    try {
      const g = (...a: string[]) => {
        const r = Bun.spawnSync(["git", ...a], { cwd: dir });
        if (r.exitCode !== 0) throw new Error(r.stderr.toString());
        return r.stdout.toString().trim();
      };
      g("init", "--quiet");
      g("config", "user.email", "t@example.com");
      g("config", "user.name", "t");
      mkdirSync(join(dir, "scripts"), { recursive: true });
      // A commit whose own script reports where it runs and which repository it was told to publish.
      writeFileSync(
        join(dir, "scripts", "pages-publish.ts"),
        `// FC_PAGES_REPO\nconsole.log("tool=" + import.meta.dir + " repo=" + process.env.FC_PAGES_REPO + " args=" + process.argv.slice(2).join(","));\nprocess.exit(7);\n`,
      );
      g("add", "-A");
      g("commit", "--quiet", "-m", "new");
      const newer = g("rev-parse", "HEAD");
      // An older commit whose script knows nothing of running from a copy.
      writeFileSync(
        join(dir, "scripts", "pages-publish.ts"),
        "process.exit(0);\n",
      );
      g("commit", "--quiet", "-am", "old");
      const older = g("rev-parse", "HEAD");

      const dirs = pagesDirs(dir);
      mkdirSync(dirs.work, { recursive: true });
      // The commit's own script ran (it exits 7); this checkout's pages-publish.ts never would.
      const code = runFromCommit(dir, dirs, newer, ["--commit", newer]);
      expect(code).toBe(7);
      // The unpacked copy is removed afterwards.
      expect(
        readdirSync(dirs.work).filter((n) => n.startsWith("tool")),
      ).toEqual([]);
      // A commit that predates this is not run from a copy: the caller goes on with this checkout's scripts.
      expect(runFromCommit(dir, dirs, older, ["--commit", older])).toBe(
        undefined,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Task P2.SS1.SH1.T42: the owner's publish stopped on stray untracked files in the checkout.
  test("--commit names the commit to build and needs a commit id", () => {
    expect(parseArgs(["--commit", "abc1234"])).toEqual({
      dryRun: false,
      noBuild: false,
      allowDirty: false,
      commit: "abc1234",
    });
    expect(() => parseArgs(["--commit"])).toThrow("--commit needs a commit");
    expect(() => parseArgs(["--commit", "--dry-run"])).toThrow(
      "--commit needs a commit",
    );
    expect(() => parseArgs(["--commit", "main; rm"])).toThrow(
      "is not a commit id",
    );
  });

  test("a stray untracked file stops a publish of HEAD but never a publish of a named commit", () => {
    const dir = scratchDir("pages-publish-dirty-");
    try {
      const run = (...a: string[]) =>
        expect(
          Bun.spawnSync(["git", ...a], { cwd: dir, stdout: "ignore" }).exitCode,
        ).toBe(0);
      run("init", "-q");
      writeFileSync(join(dir, "a.txt"), "a\n");
      run("add", "a.txt");
      run(
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "user.name=t",
        "commit",
        "-q",
        "-m",
        "a",
      );
      expect(uncommitted(dir, parseArgs([]))).toBe("");
      // Like the leftovers a test once wrote into the Mac checkout (test/fleet-home.test.ts).
      writeFileSync(join(dir, "fleetctl-fleethome-x"), "");
      expect(uncommitted(dir, parseArgs([]))).toContain("fleetctl-fleethome-x");
      expect(uncommitted(dir, parseArgs(["--commit", "abc1234"]))).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  test("puts the three one-line installers at the site root, as the short URLs name them", () => {
    // The short URLs: cv.princerehman.com/FleetCommand/install.sh, install.ps1 and install.cmd.
    expect([...INSTALLERS]).toEqual([
      "install.sh",
      "install.ps1",
      "install.cmd",
    ]);
    for (const name of INSTALLERS)
      expect(readFileSync(join(repo, "scripts", name), "utf8")).toContain(
        `https://cv.princerehman.com/FleetCommand/${name === "install.sh" ? "install.sh" : "install.ps1"}`,
      );
    const site = scratchDir("pages-installers-");
    try {
      writeFileSync(join(site, "index.html"), "x");
      expect(missingInstallers(site)).toEqual([...INSTALLERS]);
      addInstallers(repo, site);
      expect(missingInstallers(site)).toEqual([]);
      expect(listFiles(site)).toEqual([
        "index.html",
        "install.cmd",
        "install.ps1",
        "install.sh",
      ]);
      // The shell and PowerShell scripts are served exactly as committed: no carriage return
      // reaches `curl ... | sh`.
      for (const name of ["install.sh", "install.ps1"]) {
        const served = readFileSync(join(site, name));
        expect(served.equals(readFileSync(join(repo, "scripts", name)))).toBe(
          true,
        );
      }
      expect(readFileSync(join(site, "install.sh"), "utf8")).not.toContain(
        "\r",
      );
      // Command Prompt reads install.cmd with CRLF line ends.
      const cmd = readFileSync(join(site, "install.cmd"), "utf8");
      const source = readFileSync(join(repo, "scripts", "install.cmd"), "utf8");
      expect(cmd).toBe(source.replace(/\r?\n/g, "\r\n"));
      expect(cmd.split("\n").length).toBeGreaterThan(5);
      expect(cmd.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    } finally {
      rmSync(site, { recursive: true, force: true });
    }
  });

  test("refuses to publish an installer that is not in the repository", () => {
    const src = scratchDir("pages-installers-src-");
    const site = scratchDir("pages-installers-site-");
    try {
      mkdirSync(join(src, "scripts"));
      writeFileSync(join(src, "scripts", "install.sh"), "echo hi\n");
      expect(() => addInstallers(src, site)).toThrow(
        "scripts/install.ps1 is missing",
      );
    } finally {
      rmSync(src, { recursive: true, force: true });
      rmSync(site, { recursive: true, force: true });
    }
  });
});

describe("the private data check before a publish (task P30.SS2.SH5.T6)", () => {
  function commitWith(files: Record<string, string>) {
    const dir = scratchDir("fc-public-check-");
    const git = (...a: string[]) =>
      spawnSync("git", a, { cwd: dir, encoding: "utf8" }).stdout.trim();
    git("init", "-q");
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      "x",
    );
    return { dir, full: git("rev-parse", "HEAD") };
  }

  test("a commit without the check is not published", () => {
    const { dir, full } = commitWith({ "docs/a.md": "a\n" });
    expect(() => checkPublicPages(dir, full)).toThrow(
      "has no scripts/public-names.ts",
    );
  });

  test("a finding stops it and names the file; a clean commit passes", () => {
    const stand = (body: string) =>
      commitWith({ "scripts/public-names.ts": body });
    const bad = stand(
      'console.error("  docs/shot.png: not listed"); process.exit(1);\n',
    );
    expect(() => checkPublicPages(bad.dir, bad.full)).toThrow(
      "docs/shot.png: not listed",
    );
    const good = stand("process.exit(0);\n");
    expect(() => checkPublicPages(good.dir, good.full)).not.toThrow();
  });
});
