// Forge detection and pull request creation (plan task 61): find the forge from a repository's
// remote URL (GitHub first, others reported as unsupported), push a task's or a Ship's branch
// and open a pull request through the GitHub command line, then print the pull request's full
// URL and store it on the plan item. Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  BERTH_BRANCH_PREFIX,
  defaultBase,
  SHIP_BRANCH_PREFIX,
} from "./berth.ts";
import { shipOf } from "./dispatch.ts";
import {
  fsIsFile,
  type Invocation,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import {
  article,
  childrenOf,
  findItem,
  findRepoRoot,
  PlanError,
  type PlanItem,
  requirePlan,
  setItem,
} from "./plan-store.ts";

export class ForgeError extends Error {}

export type ForgeName = "github" | "gitlab" | "bitbucket" | "unknown";

export interface Forge {
  name: ForgeName;
  /** Only GitHub is supported so far. */
  supported: boolean;
  host: string;
  /** `owner/name`, when the URL has that shape. */
  slug?: string;
}

/** A filesystem path rather than a URL: absolute, relative, or with a Windows drive letter. */
export function isLocalPath(url: string): boolean {
  const u = url.trim();
  return (
    /^[a-zA-Z]:[\\/]/.test(u) ||
    u.startsWith("/") ||
    u.startsWith("\\\\") ||
    u.startsWith("./") ||
    u.startsWith("../") ||
    u.startsWith("file://")
  );
}

/** Host and path of a remote URL: https, `ssh://` and the scp-like `user@host:owner/name`. */
export function parseRemoteUrl(
  url: string,
): { host: string; path: string } | undefined {
  const u = url.trim();
  const scheme =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(u);
  const scp = /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)(.+)$/.exec(u);
  const m = scheme ?? scp;
  if (m === null) return undefined;
  const path = (m[2] as string).replace(/\/+$/, "").replace(/\.git$/, "");
  return { host: (m[1] as string).toLowerCase(), path };
}

/** The forge a remote URL belongs to. GitHub is recognised by its host. */
export function detectForge(url: string): Forge {
  const parsed = parseRemoteUrl(url);
  if (parsed === undefined)
    throw new ForgeError(`cannot read the remote URL: ${url}`);
  const { host, path } = parsed;
  const slug = /^[^/]+\/[^/]+$/.test(path) ? path : undefined;
  const base = { host, ...(slug === undefined ? {} : { slug }) };
  if (host === "github.com" || host === "www.github.com")
    return { name: "github", supported: true, ...base };
  if (host === "gitlab.com" || host.startsWith("gitlab."))
    return { name: "gitlab", supported: false, ...base };
  if (host === "bitbucket.org")
    return { name: "bitbucket", supported: false, ...base };
  return { name: "unknown", supported: false, ...base };
}

function git(cwd: string, args: string[]) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    ok: r.status === 0,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
  };
}

/** The URL of a remote of the repository at `root`. */
export function remoteUrl(root: string, remote = "origin"): string {
  const r = git(root, ["config", "--get", `remote.${remote}.url`]);
  if (!r.ok || r.out === "")
    throw new ForgeError(`the repository has no remote named ${remote}`);
  return r.out;
}

/** The full URL of a pull request in text printed by the GitHub command line. */
export function findPullRequestUrl(text: string): string | undefined {
  const all = text.match(/https?:\/\/[^\s"']+\/pull\/\d+/g);
  return all?.[all.length - 1];
}

export interface PrRequest {
  /** The repository root. */
  root: string;
  remote?: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  platform?: Platform;
  /** The program that is the GitHub command line; default: `$FLEETCTL_GH`, else `gh` on PATH. */
  gh?: string;
}

function ghProgram(r: { gh?: string }, platform: Platform): string {
  const given = r.gh ?? process.env.FLEETCTL_GH;
  const name = given !== undefined && given !== "" ? given : "gh";
  const found = resolveProgram(name, {
    platform,
    pathEnv: process.env.PATH ?? process.env.Path ?? "",
    pathExt: process.env.PATHEXT,
    isFile: fsIsFile(platform),
  });
  if (found === undefined)
    throw new ForgeError(
      "the GitHub command line (gh) is not installed or not on PATH",
    );
  return found;
}

/** Run the GitHub command line in `root`; returns its exit status and everything it printed. */
export function runGh(
  root: string,
  args: string[],
  o: { platform?: Platform; gh?: string; input?: string } = {},
): { status: number; text: string } {
  const platform = o.platform ?? (process.platform as Platform);
  const gh = ghProgram(o, platform);
  let inv: Invocation;
  try {
    inv = programInvocation(gh, args, platform);
  } catch (e) {
    throw new ForgeError(e instanceof Error ? e.message : String(e));
  }
  const res = spawnSync(inv.command, inv.args, {
    cwd: root,
    encoding: "utf8",
    ...(o.input === undefined ? {} : { input: o.input }),
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    windowsHide: true,
  });
  if (res.error)
    throw new ForgeError(`gh failed to start: ${res.error.message}`);
  return {
    status: res.status ?? 1,
    text: `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim(),
  };
}

export interface ReviewRequest {
  /** The repository root. */
  root: string;
  /** Full pull request URL (e.g. `https://github.com/owner/repo/pull/7`). */
  pr: string;
  /** Optional review comment body; sent on stdin so line breaks survive a .cmd shim. */
  body?: string;
  platform?: Platform;
  /** The program that is the GitHub command line; default: `$FLEETCTL_GH`, else `gh` on PATH. */
  gh?: string;
}

/** Submit an approving review for a pull request through the forge's review interface. */
export function approvePullRequest(r: ReviewRequest): void {
  const platform = r.platform ?? (process.platform as Platform);
  const forge = detectForge(r.pr);
  if (!forge.supported)
    throw new ForgeError(
      `the pull request is on ${forge.name === "unknown" ? forge.host : forge.name}, which is not supported yet; only GitHub is`,
    );
  const body = r.body?.trim();
  const hasBody = body !== undefined && body !== "";
  const args = hasBody
    ? ["pr", "review", r.pr, "--approve", "--body-file", "-"]
    : ["pr", "review", r.pr, "--approve"];
  const res = runGh(r.root, args, {
    platform,
    gh: r.gh,
    ...(hasBody ? { input: body } : {}),
  });
  if (res.status !== 0)
    throw new ForgeError(
      `gh pr review failed: ${res.text || `exit ${res.status}`}`,
    );
}

/** Push the branch, open the pull request and return its URL. */
export function createPullRequest(r: PrRequest): string {
  const platform = r.platform ?? (process.platform as Platform);
  const remote = r.remote ?? "origin";
  const remoteLoc = remoteUrl(r.root, remote);
  if (isLocalPath(remoteLoc))
    throw new ForgeError(
      `the remote ${remote} is a local path, not a forge host`,
    );
  const forge = detectForge(remoteLoc);
  if (!forge.supported)
    throw new ForgeError(
      `the remote ${remote} is on ${forge.name === "unknown" ? forge.host : forge.name}, which is not supported yet; only GitHub is`,
    );
  if (
    !git(r.root, ["show-ref", "--verify", "--quiet", `refs/heads/${r.branch}`])
      .ok
  )
    throw new ForgeError(`the branch ${r.branch} does not exist`);
  const push = git(r.root, [
    "push",
    "--set-upstream",
    remote,
    `refs/heads/${r.branch}:refs/heads/${r.branch}`,
  ]);
  if (!push.ok) throw new ForgeError(`git push failed: ${push.err}`);
  const gh = ghProgram(r, platform);
  // The body goes on stdin (`--body-file -`) so a line break survives a .cmd shim; a title
  // is one line, so any line break in it becomes a space.
  let inv: Invocation;
  try {
    inv = programInvocation(
      gh,
      [
        "pr",
        "create",
        "--head",
        r.branch,
        "--base",
        r.base,
        "--title",
        r.title.replace(/\s*[\r\n]+\s*/g, " "),
        "--body-file",
        "-",
      ],
      platform,
    );
  } catch (e) {
    throw new ForgeError(e instanceof Error ? e.message : String(e));
  }
  const res = spawnSync(inv.command, inv.args, {
    cwd: r.root,
    encoding: "utf8",
    input: r.body,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    windowsHide: true,
  });
  if (res.error)
    throw new ForgeError(`gh failed to start: ${res.error.message}`);
  const text = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  const url = findPullRequestUrl(text);
  if (res.status !== 0) {
    // An open pull request for the branch already exists: gh names it in the message.
    if (url !== undefined && /already exists/i.test(text)) return url;
    throw new ForgeError(
      `gh pr create failed: ${text.trim() || `exit ${res.status}`}`,
    );
  }
  if (url === undefined)
    throw new ForgeError(`gh did not print a pull request URL: ${text.trim()}`);
  return url;
}

/** The pull request's body: the brief's summary of the item. */
export function pullRequestBody(
  item: PlanItem,
  children: PlanItem[] = [],
): string {
  const lines = [`${item.title} (${item.id})`];
  if (item.desc !== "") lines.push("", item.desc);
  if (children.length > 0) {
    lines.push("", "Tasks:");
    for (const c of children) lines.push(`- ${c.id}: ${c.title}`);
  }
  return `${lines.join("\n")}\n`;
}

export interface PrTarget {
  task?: string;
  ship?: string;
  root?: string;
  base?: string;
  remote?: string;
}

export interface PrResult {
  url: string;
  branch: string;
  base: string;
  item: string;
}

/** Create the pull request for a task's branch or a Ship's integration branch and store the URL. */
export async function createForItem(
  t: PrTarget,
  o: { platform?: Platform; home?: string; gh?: string } = {},
): Promise<PrResult> {
  const platform = o.platform ?? (process.platform as Platform);
  const opts = { platform, home: o.home };
  if ((t.task === undefined) === (t.ship === undefined))
    throw new ForgeError("give exactly one of --task <id> and --ship <id>");
  const root = findRepoRoot(t.root ?? ".", opts);
  const plan = requirePlan(root, opts);
  const id = (t.task ?? t.ship) as string;
  const item = findItem(plan, id);
  let branch: string;
  let body: string;
  let shipBranch: string | undefined;
  if (t.task !== undefined) {
    if (item.level !== "task")
      throw new ForgeError(
        `${id} is ${article(item.level)} ${item.level}, not a task`,
      );
    branch = `${BERTH_BRANCH_PREFIX}${id}`;
    body = pullRequestBody(item);
    const ship = shipOf(plan, item);
    if (ship !== null) shipBranch = `${SHIP_BRANCH_PREFIX}${ship}`;
  } else {
    if (item.level !== "sprint")
      throw new ForgeError(`${id} is a ${item.level}, not a Ship`);
    branch = `${SHIP_BRANCH_PREFIX}${id}`;
    body = pullRequestBody(item, childrenOf(plan, id));
  }
  let base = t.base;
  if (base === undefined) {
    // A task started from its Ship's branch goes back into that branch.
    if (
      shipBranch !== undefined &&
      git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${shipBranch}`])
        .ok
    )
      base = shipBranch;
    else base = defaultBase(root).replace(/^origin\//, "");
  }
  const url = createPullRequest({
    root,
    remote: t.remote,
    branch,
    base,
    title: item.title,
    body,
    platform,
    gh: o.gh,
  });
  await setItem(root, id, { pr: url }, opts);
  return { url, branch, base, item: id };
}

export const PR_USAGE =
  "Usage: fleetctl pr create (--task <id> | --ship <id>) [--base <branch>] [--remote <name>] [--root <path>]";

/** Run one `pr` command; returns the exit code. */
export async function runPrCommand(
  args: string[],
  o: {
    out: (line: string) => void;
    err: (line: string) => void;
    home?: string;
    platform?: Platform;
    gh?: string;
  },
): Promise<number> {
  if (args[0] !== "create") {
    o.err(PR_USAGE);
    return 1;
  }
  try {
    const t: Record<string, string> = {};
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      const eq = a.indexOf("=");
      const name = a.slice(2, eq === -1 ? undefined : eq);
      if (
        !a.startsWith("--") ||
        !["task", "ship", "base", "remote", "root"].includes(name)
      )
        throw new ForgeError(`unexpected argument ${a}`);
      let value: string;
      if (eq !== -1) value = a.slice(eq + 1);
      else {
        const next = rest[i + 1];
        if (next === undefined) throw new ForgeError(`--${name} needs a value`);
        value = next;
        i++;
      }
      if (name in t) throw new ForgeError(`--${name} given twice`);
      t[name] = value;
    }
    const r = await createForItem(t, o);
    o.out(r.url);
    return 0;
  } catch (e) {
    if (e instanceof ForgeError || e instanceof PlanError) {
      o.err(`fleetctl pr create: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
