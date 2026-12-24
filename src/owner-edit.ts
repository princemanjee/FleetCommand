// `fleetctl fs write` and `fleetctl git commit --task <id>` (plan task P22.SS1.SH1.T3, decision D5).
// The owner edits a file of a Task's berth from FleetView's file view and commits it on the Task branch.
// Both commands are for the owner's FleetView session only:
//   - the caller must say `--owner` (FleetView does; nothing else is meant to);
//   - an agent's Berth is refused: FLEET_COMMANDER_TASK or FLEET_AGENT in the environment, or a working
//     folder inside a `cmd-<task>` berth;
//   - the berth must be on its own `fleet/cmd/<task>` branch (never main), and the repository not public.
// The commit goes through the berth's own commit hook (never `--no-verify`), so a Task that says no
// trailers gets none; a `Co-authored-by:` line in the message is dropped in any case.
// The ledger records `git.owner_commit { task, branch, sha, files }`.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { BERTH_BRANCH_PREFIX, BerthError } from "./berth.ts";
import { FS_READ_LIMIT } from "./fs-json.ts";
import { GitJsonError, resolveTaskTarget, safePathIn } from "./git-json.ts";
import { BaseBranchError } from "./git-refs.ts";
import { appendEvent } from "./ledger.ts";
import { PlanError } from "./plan-store.ts";
import { repoVisibility, type Visibility } from "./repo-visibility.ts";

export const OWNER_COMMIT_EVENT = "git.owner_commit";
export const OWNER_EDIT_USAGE = `Usage: fleetctl fs write --task <id> --path <p> --owner [--repo <path>] [--json]   (the new content on standard input)
       fleetctl git commit --task <id> --file <path> [--file <path> ...] [-m <message>] --owner [--repo <path>] [--json]`;

/** What the caller is: the environment and working folder the gate reads. Tests pass their own. */
export interface OwnerContext {
  env: Record<string, string | undefined>;
  cwd: string;
  visibility?: (root: string) => Visibility;
  /** The new content for `fs write`; default standard input. */
  stdin?: () => Promise<string>;
}

type Io = {
  out: (line: string) => void;
  err: (line: string) => void;
  home: string;
};

class UsageError extends Error {}

/** The first reason the caller is not the owner's FleetView session, or null. */
export function notOwnerSession(
  owner: boolean,
  ctx: Pick<OwnerContext, "env" | "cwd">,
): string | null {
  const agent = (
    ctx.env.FLEET_COMMANDER_TASK ??
    ctx.env.FLEET_AGENT ??
    ""
  ).trim();
  if (agent !== "")
    return `refused: this is an agent's Berth (${agent}); only the owner's FleetView session may edit and commit`;
  if (
    ctx.cwd
      .split(/[\\/]/)
      .some((seg) => seg.startsWith("cmd-") && seg.length > 4)
  )
    return "refused: this runs inside a Berth; only the owner's FleetView session may edit and commit";
  if (!owner)
    return "refused: only the owner's FleetView session may edit and commit (give --owner from FleetView)";
  return null;
}

function git(
  cwd: string,
  args: string[],
): { code: number; out: string; err: string } {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
}

/** Refuse unless the berth is on its own Task branch (never main) in a repository that is not public. */
function checkEditable(
  dir: string,
  task: string,
  visibility: (root: string) => Visibility,
): string {
  const b = git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = b.code === 0 ? b.out : "";
  if (branch === "") throw new GitJsonError("refused: HEAD is detached");
  if (branch === "main" || branch === "master")
    throw new GitJsonError(
      `refused: on ${branch}; the owner's edits go on the Task branch, never main`,
    );
  if (branch !== `${BERTH_BRANCH_PREFIX}${task}`)
    throw new GitJsonError(
      `refused: on ${branch}, not the Task branch ${BERTH_BRANCH_PREFIX}${task}`,
    );
  if (visibility(dir) === "public")
    throw new GitJsonError("refused: the repository is public");
  return branch;
}

interface Parsed {
  task?: string;
  repo?: string;
  path: string;
  files: string[];
  message?: string;
  owner: boolean;
  json: boolean;
}

function parseArgs(args: string[]): Parsed {
  const p: Parsed = { path: "", files: [], owner: false, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") p.json = true;
    else if (a === "--owner") p.owner = true;
    else {
      const eq = a.startsWith("--") ? a.indexOf("=") : -1;
      const flag = a === "-m" ? "-m" : eq === -1 ? a : a.slice(0, eq);
      if (
        !["--task", "--repo", "--path", "--file", "-m", "--message"].includes(
          flag,
        )
      )
        throw new UsageError(`unknown option ${a}`);
      const v = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (v === undefined || (eq === -1 && v.startsWith("--")))
        throw new UsageError(`${flag} needs a value`);
      if (flag === "--task") p.task = v;
      else if (flag === "--repo") p.repo = v;
      else if (flag === "--path") p.path = v;
      else if (flag === "--file") p.files.push(v);
      else p.message = v;
    }
  }
  if (p.task === undefined || p.task === "")
    throw new UsageError("--task <id> is required");
  return p;
}

/** Write `content` over an existing text file of the berth, atomically; returns what was written. */
export function ownerWriteFile(
  root: string,
  rel: string,
  content: string,
): { path: string; size: number } {
  if (rel === "") throw new GitJsonError("--path names a file");
  const full = safePathIn(root, rel);
  if (rel.split(/[\\/]/).includes(".git"))
    throw new GitJsonError("refused: .git is not edited from FleetView");
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(full);
  } catch {
    throw new GitJsonError(`no such file in the berth: ${rel}`);
  }
  if (!st.isFile())
    throw new GitJsonError(
      `${JSON.stringify(rel)} is not a regular file (a link or folder is not edited)`,
    );
  const baseReal = realpathSync(root);
  const parentReal = realpathSync(dirname(full));
  if (parentReal !== baseReal && !parentReal.startsWith(baseReal + sep))
    throw new GitJsonError(
      `path ${JSON.stringify(rel)} leaves the berth through a link`,
    );
  if (st.size > FS_READ_LIMIT)
    throw new GitJsonError(
      `${rel} is over ${FS_READ_LIMIT} bytes; it is not edited here`,
    );
  if (readFileSync(full).includes(0))
    throw new GitJsonError(`${rel} is binary; it is not edited here`);
  const buf = Buffer.from(content, "utf8");
  if (buf.includes(0))
    throw new GitJsonError("the new content holds a NUL byte");
  const tmp = join(
    dirname(full),
    `.fleet-edit-${process.pid}-${Date.now()}.tmp`,
  );
  const fd = openSync(tmp, "wx", st.mode & 0o777);
  try {
    writeSync(fd, buf);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, full);
  return { path: rel, size: buf.length };
}

/** Commit the named files on the Task branch through the berth's hook; returns the commit. */
export function ownerCommit(
  dir: string,
  task: string,
  files: string[],
  message: string,
): { sha: string; files: string[] } {
  const clean = message
    .split(/\r?\n/)
    .filter((l) => !/^\s*co-authored-by:/i.test(l))
    .join("\n")
    .trim();
  const msg = clean === "" ? `Owner edit: ${task}` : clean;
  const rels = files.map((f) => {
    safePathIn(dir, f);
    return f;
  });
  const add = git(dir, ["add", "--", ...rels]);
  if (add.code !== 0) throw new GitJsonError(`git add: ${add.err}`);
  const staged = git(dir, [
    "diff",
    "--cached",
    "--name-only",
    "-z",
    "--",
    ...rels,
  ]);
  const changed = staged.out.split("\0").filter((f) => f !== "");
  if (changed.length === 0) {
    git(dir, ["reset", "-q", "--", ...rels]);
    throw new GitJsonError("nothing to commit: the file is as committed");
  }
  const c = git(dir, ["commit", "-q", "-m", msg, "--", ...rels]);
  if (c.code !== 0) {
    git(dir, ["reset", "-q", "--", ...rels]);
    const why = `${c.err}\n${c.out}`.split(/\r?\n/).filter((l) => l.trim());
    throw new GitJsonError(
      `git commit failed: ${why.slice(-2).join("; ") || `exit ${c.code}`}`,
    );
  }
  return { sha: git(dir, ["rev-parse", "HEAD"]).out, files: changed };
}

/** Run `fleetctl fs write ...` (verb "fs-write") or `fleetctl git commit ...` (verb "git-commit"). */
export async function runOwnerEditCommand(
  verb: "fs-write" | "git-commit",
  args: string[],
  io: Io,
  ctx: OwnerContext = { env: process.env, cwd: process.cwd() },
): Promise<number> {
  const label = verb === "fs-write" ? "fs" : "git";
  try {
    const p = parseArgs(args);
    const no = notOwnerSession(p.owner, ctx);
    if (no !== null) throw new GitJsonError(no);
    const target = resolveTaskTarget(p.task as string, {
      repo: p.repo,
      cwd: ctx.cwd,
      home: io.home,
    });
    if (!target.live)
      throw new GitJsonError(
        `the berth for ${target.task} is gone; only its branch ${target.branch} is left`,
      );
    const branch = checkEditable(
      target.dir,
      target.task,
      ctx.visibility ?? repoVisibility,
    );
    if (verb === "fs-write") {
      const content = await (ctx.stdin ?? (() => Bun.stdin.text()))();
      const r = ownerWriteFile(target.dir, p.path, content);
      const body = { task: target.task, branch, ...r };
      io.out(
        p.json ? JSON.stringify(body) : `wrote ${r.path} (${r.size} bytes)`,
      );
      return 0;
    }
    if (p.files.length === 0) throw new UsageError("--file <path> is required");
    const c = ownerCommit(target.dir, target.task, p.files, p.message ?? "");
    let ledger = true;
    try {
      await appendEvent(
        target.root,
        {
          kind: OWNER_COMMIT_EVENT,
          actor: "owner",
          data: { task: target.task, branch, sha: c.sha, files: c.files },
        },
        { home: io.home },
      );
    } catch (e) {
      ledger = false;
      io.err(
        `fleetctl git: committed, but the ledger record failed: ${(e as Error).message}`,
      );
    }
    const body = {
      task: target.task,
      branch,
      sha: c.sha,
      files: c.files,
      ledger,
    };
    io.out(
      p.json
        ? JSON.stringify(body)
        : `committed ${c.sha.slice(0, 8)} on ${branch}: ${c.files.join(", ")}`,
    );
    return 0;
  } catch (e) {
    if (
      e instanceof UsageError ||
      e instanceof GitJsonError ||
      e instanceof BerthError ||
      e instanceof PlanError ||
      e instanceof BaseBranchError
    ) {
      for (const l of e.message.split("\n")) io.err(`fleetctl ${label}: ${l}`);
      if (e instanceof UsageError) io.err(OWNER_EDIT_USAGE);
      return 1;
    }
    throw e;
  }
}
