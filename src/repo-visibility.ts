// The owner's plan and decisions never go to a public repository (task P8.SS1.SH1.T91). T84 and T90 commit and push
// `.fleet-decisions/` and `.fleet-plan/` on the checkout's own branch; FleetCommand's origin is public, so the
// owner's private decisions and his whole plan reached public main. Now:
//
//   * a repository is "private" only when its origin is a GitHub repository that GitHub itself says is private
//     (`gh api repos/<owner>/<repo>`, else the unauthenticated API). Anything else (public, no origin, another
//     host, no answer) is treated as public: the plan and decisions stay out of git;
//   * in such a repository both folders are listed in `.git/info/exclude` (the checkout's own ignore list, so no
//     tracked file changes), taken out of the index when tracked, and never committed (src/decision-files.ts);
//   * every push fleetctl makes (the decisions push, `fleetctl sync`, landing, a berth's report) is refused when
//     it would carry a file under either folder to a repository that is not private (`publicPushProblem`);
//   * the machines share them over ssh instead (`fleetctl sync`, src/fleet-sync.ts), never through the remote.
//
// FLEETCTL_REPO_VISIBILITY=public|private|unknown overrides the lookup (tests).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { runGitHidden } from "./git-run.ts";

export type Visibility = "private" | "public" | "unknown";

/** The folders that carry the owner's plan and decisions (T84, T90). */
export const PRIVATE_DIRS = [".fleet-decisions", ".fleet-plan"] as const;

/** The folder of a de-registered project's chats (src/project-archive.ts). */
export const ARCHIVE_DIR = ".fleet-archive";

/** `owner/repo` of a GitHub remote URL (https, ssh or scp-like), else undefined. */
export function githubSlug(url: string): string | undefined {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?(?:[^@/]+@)?github\.com[:/])([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * The `gh` to run: the one on PATH, else at its usual install paths. fleetctl started by the watcher or
 * `fleetctl exec` on the Mac has no /opt/homebrew/bin on PATH (P8.SS1.SH1.T92).
 */
export function findGh(
  env: Record<string, string | undefined> = process.env,
  which: () => string | null = () =>
    Bun.which("gh", { PATH: env.PATH ?? env.Path ?? "" }),
  exists: (file: string) => boolean = existsSync,
): string {
  const usual = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
  for (const p of [env.ProgramFiles, env["ProgramFiles(x86)"]])
    if (p) usual.push(join(p, "GitHub CLI", "gh.exe"));
  return which() ?? usual.find(exists) ?? "gh";
}

type Run = (
  cmd: string,
  args: string[],
  timeout: number,
) => { status: number | null; stdout: string | null };

const runHidden: Run = (cmd, args, timeout) =>
  spawnSync(cmd === "gh" ? findGh() : cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout,
  });

/** What GitHub says of `owner/repo`: gh (authenticated: sees private repositories), else the public API. */
export function askGitHub(slug: string, run: Run = runHidden): Visibility {
  const gh = run("gh", ["api", `repos/${slug}`, "--jq", ".private"], 20_000);
  const said = (gh.stdout ?? "").trim();
  if (gh.status === 0 && said === "true") return "private";
  if (gh.status === 0 && said === "false") return "public";
  // No gh, or not logged in: the public API answers for a public repository only. Its 404 therefore means the
  // repository is not public, so a push to it shows nobody anything (P8.SS1.SH1.T92).
  const curl = run(
    "curl",
    [
      "-s",
      "-m",
      "20",
      "-o",
      "-",
      "-w",
      "\n%{http_code}",
      "-H",
      "Accept: application/vnd.github+json",
      `https://api.github.com/repos/${slug}`,
    ],
    25_000,
  );
  const lines = (curl.stdout ?? "").trimEnd().split("\n");
  const code = lines.pop();
  if (curl.status === 0 && code === "404") return "private";
  if (curl.status === 0 && code === "200") {
    try {
      const v = JSON.parse(lines.join("\n")) as { private?: boolean };
      if (v.private === false) return "public";
      if (v.private === true) return "private";
    } catch {
      // not an answer
    }
  }
  return "unknown";
}

/** Whether `origin` is a GitHub repository: then "unknown" only means GitHub did not answer. */
export function hasGitHubOrigin(root: string): boolean {
  const url = runGitHidden(root, ["remote", "get-url", "origin"]);
  return url.code === 0 && githubSlug(url.out) !== undefined;
}

/** The git dir shared by every checkout of the repository (worktrees included). */
function commonDir(root: string): string | undefined {
  const r = runGitHidden(root, ["rev-parse", "--git-common-dir"]);
  if (r.code !== 0 || r.out === "") return undefined;
  return isAbsolute(r.out) ? r.out : join(root, r.out);
}

const CACHE_FILE = "fleet-visibility.json";
/** A private answer is asked again after this long (a repository made public is noticed within it). */
const PRIVATE_TTL_MS = 10 * 60_000;

/**
 * The visibility of the repository at `root`, by its `origin`. Only "private" lets the plan and decisions into git.
 * A private answer is kept in the git dir for ten minutes (`fresh` asks anyway); public and unknown are asked
 * again each time.
 */
export function repoVisibility(
  root: string,
  o: {
    env?: Record<string, string | undefined>;
    ask?: (slug: string) => Visibility;
    fresh?: boolean;
  } = {},
): Visibility {
  const forced = (o.env ?? process.env).FLEETCTL_REPO_VISIBILITY;
  if (forced === "public" || forced === "private" || forced === "unknown")
    return forced;
  const url = runGitHidden(root, ["remote", "get-url", "origin"]);
  if (url.code !== 0 || url.out === "") return "unknown";
  const slug = githubSlug(url.out);
  if (slug === undefined) return "unknown";
  const dir = commonDir(root);
  const cache = dir === undefined ? undefined : join(dir, CACHE_FILE);
  if (cache !== undefined && o.fresh !== true) {
    try {
      const v = JSON.parse(readFileSync(cache, "utf8")) as {
        slug?: string;
        at?: number;
      };
      if (v.slug === slug && Date.now() - Number(v.at) < PRIVATE_TTL_MS)
        return "private";
    } catch {
      // nothing kept
    }
  }
  const said = (o.ask ?? askGitHub)(slug);
  if (cache !== undefined) {
    try {
      if (said === "private")
        writeFileSync(cache, JSON.stringify({ slug, at: Date.now() }));
      else if (existsSync(cache)) writeFileSync(cache, "{}");
    } catch {
      // not kept: asked again next time
    }
  }
  return said;
}

const EXCLUDE_NOTE =
  "# The owner's plan and decisions never go to a public repository (fleetctl, P8.SS1.SH1.T91)";

/**
 * Undo fleetctl's own ignore lines, for a repository that is private after all (one hit by the T92 defect, or one
 * made private): without this git refuses to add the plan and decisions again. Lines it did not write stay.
 */
export function letIntoGit(root: string): void {
  const dir = commonDir(root);
  if (dir === undefined) return;
  const exclude = join(dir, "info", "exclude");
  try {
    const lines = readFileSync(exclude, "utf8").split("\n");
    const at = lines.findIndex((l) => l.trim() === EXCLUDE_NOTE);
    if (at < 0) return;
    const ours = new Set<string>(PRIVATE_DIRS.map((d) => `/${d}/`));
    let end = at + 1;
    while (ours.has((lines[end] ?? "").trim())) end++;
    lines.splice(at, end - at);
    writeFileSync(exclude, lines.join("\n"));
  } catch {
    // no ignore list
  }
}

/**
 * Keep the plan and decisions out of git in a repository that is not private: list both folders in
 * `.git/info/exclude` and take any tracked file under them out of the index (the files stay on disk).
 * With `untrack: false` (visibility not known) tracked files are left tracked.
 * Returns what it changed, for the caller's line.
 */
export function keepOutOfGit(
  root: string,
  o: { untrack?: boolean } = {},
): string[] {
  const done: string[] = [];
  const dir = commonDir(root);
  if (dir !== undefined) {
    const exclude = join(dir, "info", "exclude");
    let text = "";
    try {
      text = readFileSync(exclude, "utf8");
    } catch {
      // none yet
    }
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const add = PRIVATE_DIRS.map((d) => `/${d}/`).filter((l) => !have.has(l));
    if (add.length > 0) {
      try {
        mkdirSync(dirname(exclude), { recursive: true });
        writeFileSync(
          exclude,
          `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${EXCLUDE_NOTE}\n${add.join("\n")}\n`,
        );
        done.push(`ignored ${add.join(" ")}`);
      } catch {
        // the commit refusal still holds
      }
    }
  }
  if (o.untrack === false) return done;
  const tracked = runGitHidden(root, ["ls-files", "--", ...PRIVATE_DIRS]);
  if (tracked.code === 0 && tracked.out !== "") {
    const rm = runGitHidden(root, [
      "rm",
      "-r",
      "--cached",
      "--quiet",
      "--",
      ...PRIVATE_DIRS,
    ]);
    if (rm.code === 0) done.push("untracked the plan and decision files");
  }
  return done;
}

/** Folders whose files never go to a repository that is not private without being refused here. */
const NEVER_PUBLIC = [...PRIVATE_DIRS, ARCHIVE_DIR];

const ARCHIVE_PUSH_FILE = "fleet-archive-push.json";

/** The dated archive folders the owner answered "push" for, in this repository with this origin. */
function allowedArchives(root: string, remote: string): string[] {
  const dir = commonDir(root);
  if (dir === undefined) return [];
  const url = runGitHidden(root, ["remote", "get-url", remote]).out;
  try {
    const v = JSON.parse(
      readFileSync(join(dir, ARCHIVE_PUSH_FILE), "utf8"),
    ) as { url?: string; folders?: string[] };
    return v.url === url && Array.isArray(v.folders) ? v.folders : [];
  } catch {
    return [];
  }
}

/** Record the owner's "push" for the archive of `date`: the one way past the refusal. */
export function allowArchivePush(
  root: string,
  date: string,
  remote = "origin",
): void {
  const dir = commonDir(root);
  if (dir === undefined) throw new Error(`${root} is not a git repository`);
  const url = runGitHidden(root, ["remote", "get-url", remote]).out;
  const folders = [...new Set([...allowedArchives(root, remote), date])];
  writeFileSync(join(dir, ARCHIVE_PUSH_FILE), JSON.stringify({ url, folders }));
}

/** The files under the plan, decision and archive folders that pushing `sha` would carry: in its tree or in a new commit. */
export function privatePathsIn(
  root: string,
  sha: string,
  remote: string,
): string[] {
  const tree = runGitHidden(root, [
    "ls-tree",
    "-r",
    "--name-only",
    sha,
    "--",
    ...NEVER_PUBLIC,
  ]);
  const found = new Set(
    tree.code === 0 ? tree.out.split(/\r?\n/).filter(Boolean) : [],
  );
  const log = runGitHidden(root, [
    "log",
    "--format=",
    "--name-only",
    sha,
    "--not",
    `--remotes=${remote}`,
    "--",
    ...NEVER_PUBLIC,
  ]);
  if (log.code === 0)
    for (const f of log.out.split(/\r?\n/).filter(Boolean)) found.add(f);
  return [...found].sort();
}

/**
 * Why pushing `refs` (local refs or commits) to `remote` is refused, or undefined when it may go: refused when any
 * of them carries a plan or decision file and the repository is not private. Visibility is asked only then.
 */
export function publicPushProblem(
  root: string,
  refs: string[],
  remote = "origin",
  o: {
    env?: Record<string, string | undefined>;
    ask?: (slug: string) => Visibility;
  } = {},
): string | undefined {
  const files = new Set<string>();
  for (const r of refs)
    for (const f of privatePathsIn(root, r, remote)) files.add(f);
  if (files.size === 0) return undefined;
  const v = repoVisibility(root, o);
  if (v === "private") return undefined;
  const which = v === "public" ? "public" : "not known to be private";
  const allowed = allowedArchives(root, remote);
  const archived = [...files].filter((f) => f.startsWith(`${ARCHIVE_DIR}/`));
  const refused = archived.filter(
    (f) => !allowed.includes(f.split("/")[1] ?? ""),
  );
  if (refused.length > 0)
    return `not pushed: ${refused.length} file${refused.length === 1 ? "" : "s"} of the chat archive (${refused[0]}${refused.length > 1 ? ", ..." : ""}) would go to ${remote}, which is ${which}; it goes there only after the owner answers "push" to that question on the Decisions page`;
  const list = [...files].filter((f) => !archived.includes(f));
  if (list.length === 0) return undefined;
  return `not pushed: ${list.length} plan or decision file${list.length === 1 ? "" : "s"} (${list.slice(0, 2).join(", ")}${list.length > 2 ? ", ..." : ""}) would go to ${remote}, which is ${which}; the plan and decisions never go to a public repository`;
}
