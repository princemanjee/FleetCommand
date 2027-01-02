// The GitHub account's repositories, and cloning one (spec part 4.3, list 2).
//
// GitHub is asked through its command line (`gh`, or `$FLEETCTL_GH`). The last answer is kept in
// the fleet home with the time it was read, so it can be given again with its age.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isCloneRoot, remoteOf } from "./clones.ts";
import { runProgram } from "./director.ts";
import { getFleetHome, isThrowaway } from "./fleet-home.ts";
import { projectsRoot } from "./portable-path.ts";
import { findGh, githubSlug } from "./repo-visibility.ts";
import { selfCommand } from "./self-command.ts";

const LIST_MS = 60_000;
const CLONE_MS = 10 * 60_000;
const CACHE_FILE = "github-repos.json";
/** The most repositories asked for; a list this long may have more behind it. */
export const LIST_LIMIT = 1000;

export interface GitHubOptions {
  /** The command that is GitHub's command line; tests pass a stand-in. */
  gh?: string[];
  timeoutMs?: number;
  now?: () => number;
}

export interface GitHubRepository {
  /** `owner/name`. */
  name: string;
  url: string;
  visibility: "private" | "public";
}

export interface GitHubList {
  repositories: GitHubRepository[];
  /** When GitHub gave this list, or null when none was ever read. */
  readAt: string | null;
  ageSeconds: number | null;
  /** Why GitHub was not read this time. */
  problem?: string;
  /** The list is as long as was asked for, so the account may have more. */
  cutShort?: true;
}

function ghCommand(o: GitHubOptions): string[] | undefined {
  if (o.gh !== undefined) return o.gh;
  const given = process.env.FLEETCTL_GH;
  if (given !== undefined && given !== "") return [given];
  const found = findGh();
  return found === undefined ? undefined : [found];
}

/** Run `gh`; its output, or why it failed in words a person can act on. */
async function askGh(
  args: string[],
  o: GitHubOptions,
  timeoutMs: number,
): Promise<{ out: string } | { error: string }> {
  const gh = ghCommand(o);
  if (gh === undefined)
    return { error: "GitHub's command line (gh) is not installed" };
  const r = await runProgram([...gh, ...args], o.timeoutMs ?? timeoutMs);
  if (r.code === 0) return { out: r.out };
  if (r.code === null) return { error: "GitHub gave no answer in time" };
  if (/gh auth login/.test(r.out))
    return { error: "not signed in to GitHub (gh auth login)" };
  return { error: r.out.trim().split(/\r?\n/).pop() || `gh exit ${r.code}` };
}

interface Kept {
  readAt: number;
  repositories: GitHubRepository[];
}

function kept(): Kept | undefined {
  try {
    const v = JSON.parse(
      readFileSync(join(getFleetHome(), CACHE_FILE), "utf8"),
    ) as Kept;
    // A time of reading that is no date is a list nobody can say the age of.
    const dated =
      typeof v.readAt === "number" &&
      !Number.isNaN(new Date(v.readAt).getTime());
    return Array.isArray(v.repositories) && dated ? v : undefined;
  } catch {
    return undefined;
  }
}

function keep(v: Kept): void {
  try {
    const file = join(getFleetHome(), CACHE_FILE);
    mkdirSync(dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.tmp`;
    writeFileSync(part, JSON.stringify(v));
    renameSync(part, file);
  } catch {
    // not kept: the list just read is still given
  }
}

async function read(
  o: GitHubOptions,
): Promise<GitHubRepository[] | { error: string }> {
  // A throwaway fleet home (a trial, a proof window) is photographed: the installed `gh` is signed in to the owner's
  // account, whose private names must not be listed there (task P36.SS12.SH1.T2). A stand-in is asked as ever.
  const standIn = o.gh !== undefined || Boolean(process.env.FLEETCTL_GH);
  if (!standIn && isThrowaway(getFleetHome()))
    return { error: "not asked: this fleet home is a temporary one" };
  const r = await askGh(
    [
      "repo",
      "list",
      "--limit",
      String(LIST_LIMIT),
      "--json",
      "nameWithOwner,visibility,url",
    ],
    o,
    LIST_MS,
  );
  if ("error" in r) return r;
  try {
    // `gh` may add notices around the list.
    const rows = JSON.parse(
      r.out.slice(r.out.indexOf("["), r.out.lastIndexOf("]") + 1),
    ) as { nameWithOwner: string; visibility: string; url: string }[];
    return rows.map((x) => ({
      name: x.nameWithOwner,
      url: x.url,
      visibility: x.visibility === "PUBLIC" ? "public" : "private",
    }));
  } catch {
    return { error: "GitHub's answer had no list of repositories" };
  }
}

/**
 * The account's repositories. GitHub is asked; when it cannot be, the last list is given with why.
 * With `keptOnly`, the last list is given at once, and GitHub is asked only when there is none.
 */
export async function githubRepositories(
  o: GitHubOptions & { keptOnly?: boolean } = {},
): Promise<GitHubList> {
  const now = o.now ?? Date.now;
  const given = (v: Kept, problem?: string): GitHubList => ({
    repositories: v.repositories,
    readAt: new Date(v.readAt).toISOString(),
    ageSeconds: Math.max(0, Math.round((now() - v.readAt) / 1000)),
    ...(problem === undefined ? {} : { problem }),
    ...(v.repositories.length >= LIST_LIMIT ? { cutShort: true as const } : {}),
  });
  const last = kept();
  if (o.keptOnly && last !== undefined) return given(last);
  const got = await read(o);
  if (Array.isArray(got)) {
    const fresh = { readAt: now(), repositories: got };
    keep(fresh);
    return given(fresh);
  }
  if (last !== undefined) return given(last, got.error);
  return {
    repositories: [],
    readAt: null,
    ageSeconds: null,
    problem: got.error,
  };
}

/** The `owner/name` of the GitHub repository the clone at `folder` came from, lower case. */
export function githubOrigin(folder: string): string | undefined {
  const remote = remoteOf(folder);
  return remote === "" ? undefined : githubSlug(`https://${remote}`);
}

/** `owner/name` from a GitHub address or a listed name; undefined for anything else. */
function slugOf(address: string): string | undefined {
  const slug = githubSlug(address) ?? address;
  return /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[A-Za-z0-9._-]+$/.test(slug)
    ? slug
    : undefined;
}

export type Cloned = { folder: string; cloned: boolean } | { error: string };

async function cloneHere(slug: string, o: GitHubOptions): Promise<Cloned> {
  const root = projectsRoot();
  if (root === null)
    return { error: "no projects folder set (fleetctl fleet root <folder>)" };
  const folder = join(root, slug.slice(slug.indexOf("/") + 1));
  if (existsSync(folder)) {
    if (isCloneRoot(folder) && githubOrigin(folder) === slug.toLowerCase())
      return { folder, cloned: false };
    return { error: `${folder} already exists and is not a clone of ${slug}` };
  }
  const r = await askGh(["repo", "clone", slug, folder], o, CLONE_MS);
  return "error" in r ? r : { folder, cloned: true };
}

/**
 * Clone a GitHub address or listed repository into the projects folder of `machine` (this one when
 * not given). A clone already there is left as it is.
 */
export async function cloneRepository(
  address: string,
  o: GitHubOptions & { machine?: string; self?: string[] } = {},
): Promise<Cloned> {
  const slug = slugOf(address);
  if (slug === undefined)
    return { error: `${address} is not a GitHub address or owner/name` };
  if (o.machine === undefined) return cloneHere(slug, o);
  const r = await runProgram(
    [
      ...(o.self ?? selfCommand()),
      "--fleet",
      o.machine,
      "project",
      "candidates",
      "--here",
      "--clone",
      slug,
      "--json",
    ],
    o.timeoutMs ?? CLONE_MS,
  );
  try {
    const got = JSON.parse(
      r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1),
    ) as Cloned;
    if ("folder" in got || "error" in got) return got;
  } catch {
    // said below
  }
  return {
    error: `${o.machine}: ${r.code === null ? "no answer in time" : r.out.trim().split(/\r?\n/).pop()}`,
  };
}
