// `bun run pages:publish`: build the GitHub Pages site on this machine and push the built files to
// the gh-pages branch (P8.SS1.SH1.T78). GitHub Actions is never used; GitHub only serves files
// that were built here. The pattern is princerehman.com's `npm run deploy`
// (scripts/deploy-pages.mjs there).
//
// The build is the same real github-pages Jekyll build T75 and T76 ran: the `ruby:3.3` Docker image
// with the `github-pages` gem (kept in the `fc-pages-gems` Docker volume so it installs once),
// running `jekyll build` over a `git archive HEAD` copy of the repository. It builds the root site
// (home, About, Creator, the LCARS theme) and the docs library under docs/. Every folder it uses is
// under this repository's .fleet/pages/, never the system temp folder on C:.
//
//   bun run pages:publish                  check, build and push to gh-pages
//   bun run pages:publish -- --dry-run     check, build and stage the commit; list the files; no push
//   bun run pages:publish -- --no-build    publish the last build in .fleet/pages/site as it is
//   bun run pages:publish -- --allow-dirty run with uncommitted changes (only HEAD is built)
//   bun run pages:publish -- --commit <sha> build and push that commit; the working tree is not looked at
//   bun run pages:publish -- --here        build on this machine only; never hand the build to another one
//
// Docker runs on the Mac only (owner's rule). A publish started where Docker does not answer (the PC)
// hands the commit to the first paired machine where it does, which builds and stages it; gh-pages is
// pushed from there, or from here when that machine has no GitHub credentials; and the commit is
// recorded in this repository's .fleet/pages/published.json (P10.SS1.SH1.T228).
//
// `--commit <sha>` is judged by that commit's own scripts: the commit is unpacked under .fleet/pages/tool-<pid>
// and the publish runs from there, so the site check, the manuals build and the link checks are the ones
// the commit carries, never those of whatever branch this checkout is on (P10.SS1.SH1.T228).
//
// It refuses a dirty working tree by default, so every publish maps to a commit (the gh-pages
// commit message records it). `--commit` is what the docs update decision runs (task P2.SS1.SH1.T42):
// the commit is named, so a stray untracked file in the checkout can no longer stop the owner's publish.
//
// One publish at a time in this repository's .fleet/pages (P30.SS1.SH1.T29, src/publish-lock.ts): a second
// one says one is running and waits. The same commit then ends with the first one's result; another commit
// is built in its turn. A killed publish holds nothing.
//
// The one-line installers (scripts/install.sh, install.ps1, install.cmd) are copied into the built
// site's root (P9.SS2.SH4.T3), so cv.princerehman.com/FleetCommand/install.sh and its siblings serve
// the installers at HEAD. A publish whose site lacks any of them is refused.
//
// A commit, or a built site, that holds the private question set or a manual's picture that is not on the list of
// made-up ones is refused before anything is staged (scripts/private-files.ts, P24.SS3.SH1.T5).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { writePublished } from "../src/docs-publish.ts";
import {
  DOCKER_PROBE_MS,
  publishPlaces,
  publishWhereDockerAnswers,
  pushStagedHere,
  realRun,
} from "../src/docs-publish-run.ts";
import { processAlive } from "../src/proc.ts";
import { type PublishResult, withPublishLock } from "../src/publish-lock.ts";
import { baseurlOf, checkBuiltSite } from "./check-built-site.ts";
import { checkSiteLinks } from "./check-links.ts";
import { buildSite, mermaidPath } from "./docs-site.ts";
import { fleetctlIn, writeNumbersViaFleetctl } from "./fleet-numbers.ts";
import {
  type Config,
  checkPagesSite,
  MANUALS_SITE,
  siteUrls,
} from "./pages-site.ts";
import { privateInCommit, privateInSite, refusal } from "./private-files.ts";
import { writeSavings } from "./savings-estimates.ts";
import { repositoryOf, rewriteMdLinks } from "./site-md-links.ts";
import {
  addFallbackRedirects,
  addRedirects,
  builtDocsUrls,
  checkRedirects,
} from "./site-redirects.ts";

// The manuals site is ignored by git (bug B25): branches never carry it, and the publish builds it
// into its copy of HEAD.
export { MANUALS_SITE };

export const BRANCH = "gh-pages";
/** What a publish prints, and the code it exits with, when it built and staged but could not push. */
export const PUSH_FAILED = "[pages] push failed:";
export const PUSH_FAILED_EXIT = 3;
export const IMAGE = "ruby:3.3";
export const GEM_VOLUME = "fc-pages-gems";

/**
 * Build the manuals site from `root`'s docs/manuals into `root`'s docs/manuals/site, the way the
 * Pages site serves it (pictures from the manuals' own folders). Returns the build's problems.
 */
export function buildManualsSite(root: string): string[] {
  const src = join(root, "docs", "manuals");
  return buildSite({
    src,
    out: join(root, MANUALS_SITE),
    mermaidJs: mermaidPath(),
    copyPictures: false,
  }).problems;
}

/** The one-line installers, served from the site root at their own names. */
export const INSTALLERS = ["install.sh", "install.ps1", "install.cmd"] as const;

/**
 * Copy the one-line installers from `src`'s scripts/ into the root of the built `site`. Command
 * Prompt runs install.cmd, so it is served with CRLF line ends; the shell and PowerShell scripts are
 * copied byte for byte (a carriage return would break `curl ... | sh`).
 */
export function addInstallers(src: string, site: string): void {
  for (const name of INSTALLERS) {
    const from = join(src, "scripts", name);
    if (!existsSync(from))
      throw new Error(
        `scripts/${name} is missing; the installer cannot be published`,
      );
    const to = join(site, name);
    if (name.endsWith(".cmd"))
      writeFileSync(to, readFileSync(from, "utf8").replace(/\r?\n/g, "\r\n"));
    else cpSync(from, to);
  }
}

/** The installers missing from the root of the built `site`. */
export function missingInstallers(site: string): string[] {
  return INSTALLERS.filter((name) => !existsSync(join(site, name)));
}

export type Options = {
  dryRun: boolean;
  noBuild: boolean;
  allowDirty: boolean;
  /** Build and publish this commit instead of HEAD; the working tree is then not checked. */
  commit?: string;
  /** Build on this machine only: never hand the build to a machine where Docker answers. */
  here?: boolean;
};

/** Set by the publish that unpacked a commit's own scripts: the real repository's folder. */
export const REPO_ENV = "FC_PAGES_REPO";
/** `1` is the same as `--here` (a remote posix shell sets it; a checkout older than this ignores it). */
export const HERE_ENV = "FC_PAGES_HERE";

export function parseArgs(argv: string[]): Options {
  const known = new Set(["--dry-run", "--no-build", "--allow-dirty", "--here"]);
  let commit: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--commit") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--"))
        throw new Error("pages:publish: --commit needs a commit");
      if (!/^[0-9a-f]{4,40}$/i.test(v))
        throw new Error(`pages:publish: --commit ${v} is not a commit id`);
      commit = v;
    } else if (!known.has(a))
      throw new Error(`pages:publish: unknown option ${a}`);
  }
  return {
    dryRun: argv.includes("--dry-run"),
    noBuild: argv.includes("--no-build"),
    allowDirty: argv.includes("--allow-dirty"),
    ...(commit === undefined ? {} : { commit }),
    ...(argv.includes("--here") || process.env[HERE_ENV] === "1"
      ? { here: true }
      : {}),
  };
}

/** The folders the publish uses, all under the repository's own .fleet/pages/. */
export function pagesDirs(repo: string) {
  const work = join(resolve(repo), ".fleet", "pages");
  return {
    work,
    src: join(work, "src"),
    site: join(work, "site"),
    publish: join(work, "publish"),
  };
}

/** Every file under a folder, as sorted forward-slash paths relative to it (.git left out). */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === ".git") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** The build container's name, one per build folder, so a killed publish's container can be ended. */
export function containerName(work: string): string {
  return `fc-pages-${createHash("sha256").update(work).digest("hex").slice(0, 12)}`;
}

/** The `docker run` arguments for the github-pages Jekyll build of `work/src` into `work/site`. */
export function dockerArgs(work: string): string[] {
  return [
    "run",
    "--rm",
    "--name",
    containerName(work),
    "--mount",
    `type=bind,source=${work},target=/work`,
    "-v",
    `${GEM_VOLUME}:/usr/local/bundle`,
    "-e",
    "JEKYLL_ENV=production",
    IMAGE,
    "bash",
    "-c",
    "set -e; gem list -i github-pages >/dev/null || gem install -N github-pages >/dev/null; " +
      "jekyll build -s /work/src -d /work/site",
  ];
}

function log(line: string) {
  console.log(`[pages] ${line}`);
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(
      `git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`,
    );
  return r.stdout.trim();
}

function build(repo: string, dirs: ReturnType<typeof pagesDirs>, ref = "HEAD") {
  // A killed publish leaves its container writing into these folders; this one holds the lock, so end it.
  spawnSync("docker", ["rm", "--force", containerName(dirs.work)], {
    stdio: "ignore",
    timeout: DOCKER_PROBE_MS,
  });
  rmSync(dirs.src, { recursive: true, force: true });
  rmSync(dirs.site, { recursive: true, force: true });
  mkdirSync(dirs.src, { recursive: true });
  // The committed tree only, so the build matches the commit exactly.
  const archive = join(dirs.work, "src.tar");
  git(repo, "archive", "--format=tar", "-o", archive, ref);
  const tar = spawnSync("tar", ["-xf", "src.tar", "-C", "src"], {
    cwd: dirs.work,
    encoding: "utf8",
  });
  rmSync(archive, { force: true });
  if (tar.status !== 0)
    throw new Error(`tar failed: ${(tar.stderr || tar.stdout).trim()}`);
  // The savings estimates are computed from this machine's recorded data into the copy's _data/, never
  // into a commit (task P24.SS2.SH1.T7). A failure leaves the file out; the site builds without figures.
  try {
    const s = writeSavings(repo, join(dirs.src, "_data", "savings.yml"));
    log(
      `wrote _data/savings.yml (${s.figures.length} figures, ${s.ratios.length} calculator ratios) into the copy`,
    );
  } catch (e) {
    log(`no savings estimates this time: ${(e as Error).message}`);
  }
  // The site check reads the copy, so a file only in this checkout (committed nowhere) never counts.
  const problems = checkPagesSite(dirs.src);
  if (problems.length) {
    for (const p of problems) console.error(`PROBLEM: ${p}`);
    rmSync(dirs.src, { recursive: true, force: true });
    throw new Error(
      "the site check found problems; fix them (bun run docs:pages)",
    );
  }
  // The manuals site is not committed (bug B25): build it into the copy so Jekyll serves it.
  const built = buildManualsSite(dirs.src);
  // The docs' old addresses get a redirect page each (P24.SS3.SH1.T4); they are written into the copy,
  // after the manuals site is built so its pages count, and never into a commit.
  const redirects = addRedirects(
    dirs.src,
    siteUrls(
      dirs.src,
      Bun.YAML.parse(
        readFileSync(join(dirs.src, "_config.yml"), "utf8"),
      ) as Config,
    ).keys(),
  );
  log(`wrote ${redirects.length} redirect pages for the docs' old addresses`);
  const siteProblems = built.length ? built : checkSiteLinks(dirs.src);
  if (siteProblems.length) {
    for (const p of siteProblems) console.error(`PROBLEM: ${p}`);
    rmSync(dirs.src, { recursive: true, force: true });
    throw new Error(
      "the manuals site build found problems (bun run docs:site)",
    );
  }
  log(`built the manuals site into ${MANUALS_SITE} of the copy`);
  // The fleet's numbers (counts only, D13) go into the copy for the home page, never into a commit.
  // These scripts' own CLI reads the records: the checkout may sit on a branch too old to read them.
  const cli = fleetctlIn(repo, resolve(import.meta.dir, ".."));
  log(`fleet numbers: ${writeNumbersViaFleetctl(dirs.src, repo, cli)}`);
  log(`$ docker ${dockerArgs(dirs.work).join(" ")}`);
  const r = spawnSync("docker", dockerArgs(dirs.work), {
    stdio: "inherit",
    env: { ...process.env, MSYS_NO_PATHCONV: "1" },
  });
  // The installers come from the same copy of HEAD as the rest of the site.
  if (r.error === undefined && r.status === 0)
    addInstallers(dirs.src, dirs.site);
  // The source copy holds a second biome.json, which would stop `bun run lint` in this repository.
  rmSync(dirs.src, { recursive: true, force: true });
  if (r.error)
    throw new Error(
      `docker could not start (${r.error.message}); start Docker Desktop`,
    );
  if (r.status !== 0)
    throw new Error(`the Jekyll build failed (exit ${r.status})`);
}

/**
 * The uncommitted changes that stop a publish of HEAD (`git status --porcelain`), or "" when there are
 * none. A named commit (`--commit`) is built from git alone, so its working tree never stops it.
 */
export function uncommitted(repo: string, opts: Options): string {
  return opts.commit === undefined ? git(repo, "status", "--porcelain") : "";
}

/** The repository being published: the one that unpacked this commit's scripts, else the one holding them. */
export function repoRoot(): string {
  return resolve(process.env[REPO_ENV] ?? join(import.meta.dir, ".."));
}

/** Remove the unpacked copies (`tool-<pid>`, `remote-tool-<pid>`) whose publish was killed. */
function sweepTools(work: string): void {
  for (const name of readdirSync(work)) {
    const pid = /^(?:remote-)?tool-(\d+)(?:\.tar)?$/.exec(name)?.[1];
    if (pid !== undefined && !processAlive(Number(pid)))
      rmSync(join(work, name), { recursive: true, force: true });
  }
}

/** What makes two publishes the same: the commit, and whether it is pushed. `--no-build` is never the same. */
function lockFor(full: string, opts: Options) {
  return {
    ...(opts.noBuild
      ? {}
      : { key: `${full} ${opts.dryRun ? "dry-run" : "push"}` }),
    what: `${full.slice(0, 7)}${opts.dryRun ? " (dry run)" : ""}`,
    log,
  };
}

/**
 * Run the publish of `full` from that commit's own scripts, unpacked in a folder of this process alone.
 * The commit's script takes the lock; for one that predates the lock it is held here. Returns the exit code, or undefined when the
 * commit's pages-publish.ts predates this (it cannot run from a copy), so this checkout's scripts go on.
 */
export function runFromCommit(
  repo: string,
  dirs: ReturnType<typeof pagesDirs>,
  full: string,
  argv: string[],
): number | undefined {
  const name = `tool-${process.pid}`;
  const tool = join(dirs.work, name);
  const archive = `${tool}.tar`;
  rmSync(tool, { recursive: true, force: true });
  mkdirSync(tool, { recursive: true });
  try {
    git(repo, "archive", "--format=tar", "-o", archive, full);
    const tar = spawnSync("tar", ["-xf", `${name}.tar`, "-C", name], {
      cwd: dirs.work,
      encoding: "utf8",
    });
    if (tar.status !== 0)
      throw new Error(`tar failed: ${(tar.stderr || tar.stdout).trim()}`);
    const script = join(tool, "scripts", "pages-publish.ts");
    const text = existsSync(script) ? readFileSync(script, "utf8") : "";
    if (!text.includes(REPO_ENV)) {
      log(
        `${full.slice(0, 7)} predates running from its own scripts; checking it with this checkout's`,
      );
      return undefined;
    }
    // The commit's scripts find their packages (mermaid) through the checkout's node_modules.
    const modules = join(repo, "node_modules");
    if (existsSync(modules)) symlinkSync(modules, join(tool, "node_modules"));
    log(`running ${full.slice(0, 7)}'s own scripts from ${tool}`);
    const run = () =>
      spawnSync(process.execPath, [script, ...argv], {
        cwd: tool,
        stdio: "inherit",
        env: { ...process.env, [REPO_ENV]: repo },
      }).status ?? 1;
    if (text.includes("withPublishLock")) return run();
    const r = withPublishLock(dirs.work, lockFor(full, parseArgs(argv)), () => {
      const code = run();
      // Another machine looks for the push-failed line in what a follower prints too.
      const line =
        code === PUSH_FAILED_EXIT
          ? `${PUSH_FAILED} the built ${BRANCH} commit stays staged in ${dirs.publish}`
          : `[pages] the publish of ${full.slice(0, 7)} ended (exit ${code})`;
      return { code, line };
    });
    console.log(r.line);
    return r.code;
  } finally {
    rmSync(archive, { force: true });
    rmSync(tool, { recursive: true, force: true });
  }
}

export function main(argv: string[]): number {
  const opts = parseArgs(argv);
  const repo = repoRoot();
  const dirs = pagesDirs(repo);
  mkdirSync(dirs.work, { recursive: true });
  sweepTools(dirs.work);

  const dirty = uncommitted(repo, opts);
  if (dirty && !opts.allowDirty) {
    console.error(
      "[pages] The working tree has uncommitted changes. Commit first, or pass --allow-dirty (only HEAD is built).",
    );
    console.error(dirty);
    return 1;
  }
  const ref = opts.commit === undefined ? "HEAD" : `${opts.commit}^{commit}`;
  const full = git(repo, "rev-parse", "--verify", ref);
  const branch =
    opts.commit === undefined
      ? git(repo, "rev-parse", "--abbrev-ref", "HEAD")
      : "commit";

  // Asked here, before the commit's own scripts run: an old commit's scripts do not know the question.
  const held = privateInCommit(repo, full);
  if (held.length) {
    for (const p of held) console.error(`PROBLEM: ${p}`);
    console.error(`[pages] ${refusal(`commit ${full.slice(0, 7)}`, held)}`);
    return 1;
  }

  // A named commit is judged by its own scripts, run from an unpacked copy (the first pass only).
  if (
    opts.commit !== undefined &&
    !opts.noBuild &&
    process.env[REPO_ENV] === undefined
  ) {
    const code = runFromCommit(repo, dirs, full, argv);
    if (code !== undefined) return code;
  }

  const r = withPublishLock(dirs.work, lockFor(full, opts), () =>
    publishLocked(repo, dirs, opts, { full, branch, dirty: dirty !== "" }),
  );
  // One that followed a failed publish says why it failed, as that one did.
  if (r.code === 1) console.error(`[pages] ${r.line}`);
  else console.log(r.line);
  return r.code;
}

/** The check that nothing private reaches the public pages, in text or pictures (task P24.SS3.SH1.T6). */
export const PUBLIC_CHECK = "scripts/public-names.ts";

/**
 * Run that check on exactly the files of `full`, unpacked in a folder of its own (it reads what git knows of).
 * A commit without the check is not published.
 */
export function checkPublicPages(repo: string, full: string): void {
  const dir = join(pagesDirs(repo).work, `check-${process.pid}`);
  const tar = `${dir}.tar`;
  try {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    git(repo, "archive", "--format=tar", "-o", tar, full);
    const un = spawnSync("tar", ["-xf", `../check-${process.pid}.tar`], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
    });
    if (un.status !== 0) throw new Error(`cannot unpack: ${un.stderr}`);
    if (!existsSync(join(dir, PUBLIC_CHECK)))
      throw new Error(
        `not published: ${full.slice(0, 7)} has no ${PUBLIC_CHECK}, the check for private data (P24.SS3.SH1.T6)`,
      );
    git(dir, "init", "--quiet");
    git(dir, "add", "--all", "--force");
    const r = spawnSync(
      process.execPath,
      [join(dir, PUBLIC_CHECK), "--fleet"],
      {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    if (r.status !== 0) {
      // One line, so the outcome kept on the decision says which files.
      const found = `${r.stdout}${r.stderr}`
        .split(/\r?\n/)
        .filter((l) => l.startsWith("  "))
        .map((l) => l.trim());
      for (const l of found) console.error(`PROBLEM: ${l}`);
      throw new Error(
        `not published: the private data check failed: ${found.join("; ") || (r.stderr ?? "").trim()}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(tar, { force: true });
  }
}

/** Build, check, stage and push `full`, alone in the build folder. */
function publishLocked(
  repo: string,
  dirs: ReturnType<typeof pagesDirs>,
  opts: Options,
  at: { full: string; branch: string; dirty: boolean },
): PublishResult {
  const { full, branch, dirty } = at;
  const sha = full.slice(0, 7);
  checkPublicPages(repo, full);
  if (!opts.noBuild) build(repo, dirs, full);
  if (!existsSync(join(dirs.site, "index.html")))
    throw new Error(
      `${join(dirs.site, "index.html")} is missing; the build did not produce a site`,
    );
  const held = privateInSite(repo, full, dirs.site);
  for (const p of held) console.error(`PROBLEM: ${p}`);
  if (held.length) throw new Error(refusal("the built site", held));
  const missing = missingInstallers(dirs.site);
  if (missing.length)
    throw new Error(
      `the built site lacks ${missing.join(", ")} at its root; build again without --no-build`,
    );
  // The site's address and repository name come from the tree these scripts are in: the named commit's
  // when it runs from its own copy, never those of the branch the checkout is on.
  const own = resolve(import.meta.dir, "..");
  // Links to Markdown sources Jekyll left as they were become the built page (or the GitHub source).
  const docsUrls = builtDocsUrls(dirs.site);
  const fallbacks = addFallbackRedirects(dirs.site, docsUrls, baseurlOf(own));
  log(
    `redirects: ${fallbacks.length} written by hand where Jekyll skips an excluded name`,
  );
  const mdLinks = rewriteMdLinks(dirs.site, {
    repo: repositoryOf(own) ?? "",
    baseurl: baseurlOf(own),
  });
  log(
    `md links: ${mdLinks.pages} to built pages, ${mdLinks.github} to GitHub source`,
  );
  for (const p of mdLinks.problems) console.error(`PROBLEM: ${p}`);
  // Nothing read the HTML Jekyll wrote until here: every link and asset in it must reach a built
  // file, and no page may load from another site. Any problem stops the publish before it stages.
  const builtProblems = [
    ...checkBuiltSite(dirs.site, baseurlOf(own)),
    // Every old docs address must be a built redirect to a built page (P24.SS3.SH1.T4).
    ...checkRedirects(dirs.site, docsUrls, baseurlOf(own)),
  ];
  for (const p of builtProblems) console.error(`PROBLEM: ${p}`);
  log(`built-site link check: ${builtProblems.length} problem(s)`);
  if (builtProblems.length)
    throw new Error(
      `the built site has ${builtProblems.length} problem(s); nothing was pushed`,
    );
  // The files are already built; GitHub Pages must serve them as they are, not run Jekyll again.
  writeFileSync(join(dirs.site, ".nojekyll"), "");

  // Stage the built files on top of the current gh-pages branch in a scratch repository.
  rmSync(dirs.publish, { recursive: true, force: true });
  mkdirSync(dirs.publish, { recursive: true });
  const remote = git(repo, "remote", "get-url", "origin");
  git(dirs.publish, "init", "--quiet");
  git(dirs.publish, "config", "core.autocrlf", "false");
  git(dirs.publish, "remote", "add", "origin", remote);
  // A machine that cannot reach origin (no GitHub credentials, as on the Mac) still stages the build, on a
  // new branch; the machine that took the owner's answer brings it back and pushes it (P2.SS1.SH1.T42).
  let heads: string | undefined;
  try {
    heads = git(dirs.publish, "ls-remote", "--heads", "origin", BRANCH);
  } catch (e) {
    log(
      `cannot reach origin from here (${(e as Error).message.split("\n")[0]}); staging the build on a new ${BRANCH} branch`,
    );
  }
  if (heads === undefined)
    git(dirs.publish, "checkout", "--quiet", "--orphan", BRANCH);
  else if (heads !== "") {
    git(dirs.publish, "fetch", "--quiet", "--depth", "1", "origin", BRANCH);
    git(dirs.publish, "checkout", "--quiet", "-b", BRANCH, "FETCH_HEAD");
  } else {
    log(`origin has no ${BRANCH} branch yet; it starts as a new branch`);
    git(dirs.publish, "checkout", "--quiet", "--orphan", BRANCH);
  }
  for (const entry of readdirSync(dirs.publish))
    if (entry !== ".git")
      rmSync(join(dirs.publish, entry), { recursive: true, force: true });
  cpSync(dirs.site, dirs.publish, { recursive: true });

  const files = listFiles(dirs.publish);
  git(dirs.publish, "add", "--all");
  if (git(dirs.publish, "status", "--porcelain") === "") {
    if (!opts.dryRun) writePublished(repo, full);
    return {
      code: 0,
      line: `[pages] No changes: ${BRANCH} already matches this build.`,
    };
  }
  git(
    dirs.publish,
    "commit",
    "--quiet",
    "-m",
    `Publish ${branch}@${sha}${dirty ? " (dirty tree, HEAD built)" : ""}`,
  );

  if (opts.dryRun) {
    for (const f of files) console.log(f);
    return {
      code: 0,
      line: `[pages] Dry run: ${files.length} built files staged as a ${BRANCH} commit in ${dirs.publish}; nothing pushed.`,
    };
  }
  try {
    git(dirs.publish, "push", "--quiet", "origin", `${BRANCH}:${BRANCH}`);
  } catch (e) {
    // The built commit stays staged; another machine can fetch it from here and push it.
    console.error(`[pages] ${(e as Error).message.split("\n")[0]}`);
    return {
      code: PUSH_FAILED_EXIT,
      line: `${PUSH_FAILED} the built ${BRANCH} commit stays staged in ${dirs.publish} (${BRANCH}); a machine with GitHub credentials can fetch it from there and push it.`,
    };
  }
  // The docs update decision counts changes from here (P2.SS1.SH1.T20).
  writePublished(repo, full);
  return {
    code: 0,
    line: `[pages] Published ${branch}@${sha} to ${BRANCH} (${files.length} files).`,
  };
}

/** Whether `docker info` answers on this machine. */
async function dockerHere(): Promise<boolean> {
  const r = await realRun(
    "docker",
    ["info", "--format", "{{.ServerVersion}}"],
    { timeoutMs: DOCKER_PROBE_MS },
  );
  return r.code === 0;
}

/**
 * The publish started where Docker does not answer: build it on the first paired machine where it does
 * (the Mac), push gh-pages (from here when that machine has no GitHub credentials) and record the commit
 * here. Returns the exit code.
 */
export async function publishElsewhere(opts: Options): Promise<number> {
  const repo = repoRoot();
  const dirty = uncommitted(repo, opts);
  if (dirty && !opts.allowDirty) {
    console.error(
      "[pages] The working tree has uncommitted changes. Commit first, or pass --allow-dirty (only HEAD is built).",
    );
    console.error(dirty);
    return 1;
  }
  const full = git(
    repo,
    "rev-parse",
    "--verify",
    opts.commit === undefined ? "HEAD" : `${opts.commit}^{commit}`,
  );
  log("Docker does not answer on this machine; building where it does");
  // This machine is the first place and already failed the probe; the others are tried in order.
  const { places, skipped } = publishPlaces(repo);
  const r = await publishWhereDockerAnswers(places.slice(1), full, {
    skipped,
    note: log,
    pushHere: pushStagedHere(repo),
  });
  log(r.status.line);
  if (r.ok) writePublished(repo, full);
  return r.ok ? 0 : 1;
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const opts = parseArgs(argv);
    if (
      !opts.here &&
      !opts.noBuild &&
      !opts.dryRun &&
      process.env[REPO_ENV] === undefined &&
      !(await dockerHere())
    )
      process.exit(await publishElsewhere(opts));
    process.exit(main(argv));
  } catch (e) {
    console.error(`[pages] ${(e as Error).message}`);
    process.exit(1);
  }
}
