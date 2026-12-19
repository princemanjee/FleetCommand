// `fleetctl git status|files|diff|show|log --task <id> [--file <path>] --json` (plan task
// P22.SS1.SH1.T1). Every command reads only, and `--task` finds the Task's berth through the
// spacedock registry so `--fleet <sector>` answers for another machine from any folder.
import { BerthError, defaultBase } from "./berth.ts";
import { type BerthDiff, berthDiff } from "./berth-diff.ts";
import {
  type GitCommitShow,
  GitJsonError,
  logCommits,
  resolveTaskTarget,
  type ShowFile,
  showCommit,
  showFileAt,
  type TaskTarget,
} from "./git-json.ts";
import { BaseBranchError } from "./git-refs.ts";
import { PlanError } from "./plan-store.ts";

export const GIT_JSON_VERBS = [
  "status",
  "files",
  "diff",
  "show",
  "log",
] as const;
export type GitJsonVerb = (typeof GIT_JSON_VERBS)[number];

export function isGitJsonVerb(v: string | undefined): v is GitJsonVerb {
  return v !== undefined && (GIT_JSON_VERBS as readonly string[]).includes(v);
}

export const GIT_JSON_USAGE = `Usage: fleetctl git status|files|diff|show|log --task <id> [--file <path>] [--repo <path>] [--json]
       fleetctl git diff --task <id> [--scope all|uncommitted] [--file <path>] [--json]
       fleetctl git show --task <id> [--ref <ref>] [--file <path>] [--json]
       fleetctl git log --task <id> [--file <path>] [--limit <n>] [--json]`;

interface Parsed {
  task?: string;
  repo?: string;
  file?: string;
  scope?: string;
  ref?: string;
  limit?: number;
  json: boolean;
}

class UsageError extends Error {}

const VALUE_FLAGS = new Set([
  "--task",
  "--repo",
  "--file",
  "--scope",
  "--ref",
  "--limit",
]);

function parseGitArgs(args: string[]): Parsed {
  const p: Parsed = { json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") {
      p.json = true;
      continue;
    }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq === -1 ? a : a.slice(0, eq);
    if (!VALUE_FLAGS.has(flag)) throw new UsageError(`unknown option ${a}`);
    const v = eq === -1 ? args[++i] : a.slice(eq + 1);
    if (v === undefined || (eq === -1 && v.startsWith("--")))
      throw new UsageError(`${flag} needs a value`);
    if (flag === "--task") p.task = v;
    else if (flag === "--repo") p.repo = v;
    else if (flag === "--file") p.file = v;
    else if (flag === "--scope") p.scope = v;
    else if (flag === "--ref") p.ref = v;
    else if (flag === "--limit") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1)
        throw new UsageError(`--limit needs a positive whole number, got ${v}`);
      p.limit = n;
    }
  }
  if (p.task === undefined || p.task === "")
    throw new UsageError("--task <id> is required");
  if (p.scope !== undefined && p.scope !== "all" && p.scope !== "uncommitted")
    throw new UsageError(`--scope takes all or uncommitted, got ${p.scope}`);
  return p;
}

function statusShape(d: BerthDiff): Record<string, unknown> {
  return {
    task: d.task,
    branch: d.branch,
    target: d.target,
    source: d.source,
    machine: d.machine,
    path: d.path,
    pruned: d.pruned,
    merged: d.merged,
    scope: d.scope,
    base: d.base,
    ahead: d.ahead,
    behind: d.behind,
    dirty: d.dirty,
    files: d.files.map((f) => ({
      path: f.path,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      loadMode: f.loadMode,
    })),
  };
}

function reviewTarget(p: Parsed, io: { home: string }): TaskTarget {
  return resolveTaskTarget(p.task as string, {
    repo: p.repo,
    cwd: process.cwd(),
    home: io.home,
  });
}

async function runStatus(
  p: Parsed,
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    home: string;
  },
): Promise<number> {
  const target = reviewTarget(p, io);
  const repo = p.repo ?? target.root;
  const d = berthDiff(repo, p.task as string, {
    scope: "uncommitted",
    file: p.file,
  });
  if (p.json) {
    io.out(JSON.stringify(statusShape(d)));
    return 0;
  }
  io.out(
    `${d.task}: ${d.branch} against ${d.target} (${d.base}), ${d.ahead} ahead, ${d.behind} behind, ${d.dirty} uncommitted`,
  );
  for (const f of d.files)
    io.out(`${f.status}\t+${f.additions}\t-${f.deletions}\t${f.path}`);
  return 0;
}

async function runFiles(
  p: Parsed,
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    home: string;
  },
): Promise<number> {
  const target = reviewTarget(p, io);
  const repo = p.repo ?? target.root;
  const d = berthDiff(repo, p.task as string, {
    scope: "all",
    file: p.file,
  });
  if (p.json) {
    io.out(JSON.stringify(statusShape(d)));
    return 0;
  }
  for (const f of d.files)
    io.out(
      `${f.status}\t+${f.additions}\t-${f.deletions}\t${f.path}\t${f.loadMode}`,
    );
  return 0;
}

async function runDiff(
  p: Parsed,
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    home: string;
  },
): Promise<number> {
  const target = reviewTarget(p, io);
  const repo = p.repo ?? target.root;
  const d = berthDiff(repo, p.task as string, {
    scope: p.scope as "all" | "uncommitted" | undefined,
    file: p.file,
  });
  if (p.json) {
    io.out(JSON.stringify(d));
    return 0;
  }
  io.out(
    `${d.task}: ${d.branch} against ${d.target} (${d.base}), ${d.ahead} ahead, ${d.behind} behind, ${d.dirty} uncommitted`,
  );
  for (const f of d.files) {
    io.out(
      `${f.status}\t+${f.additions}\t-${f.deletions}\t${f.path}\t${f.loadMode}${f.truncated ? "\t(cut short; use --file to see all of it)" : ""}`,
    );
    if (f.diff !== "") io.out(f.diff);
  }
  return 0;
}

async function runShow(
  p: Parsed,
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    home: string;
  },
): Promise<number> {
  const target = reviewTarget(p, io);
  const ref = p.ref ?? (target.live ? "HEAD" : target.branch);
  if (p.file !== undefined) {
    const f: ShowFile = showFileAt(target.dir, ref, p.file);
    if (p.json) {
      io.out(
        JSON.stringify({
          task: target.task,
          ...f,
        }),
      );
    } else if (f.binary)
      io.out(`${f.path} at ${ref}: binary (${f.size} bytes)`);
    else io.out(f.content);
    return 0;
  }
  const c: GitCommitShow = showCommit(target.dir, ref);
  if (p.json) {
    io.out(JSON.stringify({ task: target.task, ref, ...c }));
    return 0;
  }
  io.out(`${c.short} ${c.subject}`);
  io.out(`${c.author} <${c.email}> ${c.date}`);
  if (c.body !== "") io.out(c.body);
  for (const f of c.files)
    io.out(
      `${f.binary ? "binary" : `+${f.additions} -${f.deletions}`}\t${f.path}`,
    );
  return 0;
}

async function runLog(
  p: Parsed,
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    home: string;
  },
): Promise<number> {
  const target = reviewTarget(p, io);
  const base = defaultBase(target.root);
  const tip = target.live ? "HEAD" : `refs/heads/${target.branch}`;
  const commits = logCommits(target.dir, base, tip, {
    file: p.file,
    limit: p.limit,
  });
  if (p.json) {
    io.out(
      JSON.stringify({
        task: target.task,
        branch: target.branch,
        target: base,
        path: target.path,
        pruned: !target.live,
        commits,
      }),
    );
    return 0;
  }
  for (const c of commits)
    io.out(`${c.short}\t${c.date}\t${c.author}\t${c.subject}`);
  return 0;
}

type Io = {
  out: (line: string) => void;
  err: (line: string) => void;
  home: string;
};

/** Run `fleetctl git status|files|diff|show|log ...` and return the exit code. */
export async function runGitJsonCommand(
  args: string[],
  io: Io,
): Promise<number> {
  const [verb, ...rest] = args;
  try {
    if (!isGitJsonVerb(verb)) throw new UsageError(GIT_JSON_USAGE);
    const p = parseGitArgs(rest);
    if (verb === "status") return await runStatus(p, io);
    if (verb === "files") return await runFiles(p, io);
    if (verb === "diff") return await runDiff(p, io);
    if (verb === "show") return await runShow(p, io);
    return await runLog(p, io);
  } catch (e) {
    if (
      e instanceof UsageError ||
      e instanceof GitJsonError ||
      e instanceof BerthError ||
      e instanceof PlanError ||
      e instanceof BaseBranchError
    ) {
      for (const l of e.message.split("\n")) io.err(`fleetctl git: ${l}`);
      return 1;
    }
    throw e;
  }
}
