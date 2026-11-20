// Merging a Commander's branch into its Ship's integration branch (plan task 105) without
// checking anything out: `git merge-tree --write-tree` builds the merged tree in the object
// database, `git commit-tree` makes the merge commit and `git update-ref` moves the Ship's
// branch only if it still has the value it was read at. No working tree is touched, so
// `git status --porcelain` on the Planetary Surface stays empty. A conflict changes nothing;
// it is recorded and sent to the Ship's commanding officer with the files named.
import { spawnSync } from "node:child_process";
import {
  addMergedTask,
  type BridgeLog,
  readBridgeLog,
  shipBranchOf,
} from "./bridge-log.ts";
import { BerthError, checkTaskName } from "./berth.ts";
import { appendEvent } from "./ledger.ts";
import { sendInbox } from "./inbox.ts";
import type { Platform } from "./paths.ts";
import {
  findItem,
  findRepoRoot,
  type PlanOptions,
  requirePlan,
} from "./plan-store.ts";
import { ShipError } from "./ship.ts";

export const SHIP_MERGE_EVENT = "ship.merge";
export const SHIP_MERGE_REFUSED_EVENT = "ship.merge-refused";
export const TASK_BRANCH_PREFIX = "fleet/cmd/";

export interface MergeResult {
  /** `merged`, `up-to-date` (nothing to merge) or `conflict` (nothing changed). */
  outcome: "merged" | "up-to-date" | "conflict";
  ship: string;
  branch: string;
  task: string;
  /** The Ship branch's commit after the merge (unchanged on `up-to-date` and `conflict`). */
  head: string;
  /** Conflicting files, for `conflict`. */
  files: string[];
  /** The message left for the commanding officer. */
  notified?: string;
  warnings: string[];
}

function git(
  root: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): { status: number; out: string; err: string } {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  });
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? "").replace(/\r?\n$/, ""),
    err: (r.stderr ?? "").trim(),
  };
}

function need(root: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const r = git(root, args, env);
  if (r.status !== 0)
    throw new ShipError(`git ${args[0]} failed: ${r.err || r.out}`);
  return r.out;
}

function checkedOutAt(root: string, branch: string): string | undefined {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  let dir: string | undefined;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) dir = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return undefined;
}

/** The inbox that reaches the Ship's commanding officer. */
function officerInbox(log: BridgeLog): string {
  return log.commanding_officer.task ?? `sprint-${log.sprint}`;
}

/** Merge the branch of `task` into the integration branch of its Ship. */
export async function mergeTask(
  repo: string,
  task: string,
  o: PlanOptions = {},
): Promise<MergeResult> {
  const popts = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  try {
    checkTaskName(task);
  } catch (e) {
    if (e instanceof BerthError) throw new ShipError(e.message);
    throw e;
  }
  const root = findRepoRoot(repo, popts);
  const plan = requirePlan(root, popts);
  const item = (() => {
    try {
      return findItem(plan, task);
    } catch {
      throw new ShipError(`${task} is not in the plan`);
    }
  })();
  if (item.level !== "task" || item.parent === null)
    throw new ShipError(`${task} is not a Task of a Ship`);
  const sprint = item.parent;
  const log = readBridgeLog(root, sprint, popts);
  if (log === undefined)
    throw new ShipError(
      `Ship ${sprint} is not launched; run fleetctl ship launch ${sprint}`,
    );
  const branch = log.branch === shipBranchOf(sprint) ? log.branch : "";
  const taskBranch = `${TASK_BRANCH_PREFIX}${task}`;
  const shipRef = `refs/heads/${branch}`;
  const taskRef = `refs/heads/${taskBranch}`;
  const old = git(root, ["rev-parse", "--verify", `${shipRef}^{commit}`]);
  if (old.status !== 0)
    throw new ShipError(`the Ship branch ${branch} does not exist`);
  const theirs = git(root, ["rev-parse", "--verify", `${taskRef}^{commit}`]);
  if (theirs.status !== 0)
    throw new ShipError(`the branch ${taskBranch} does not exist`);
  const where = checkedOutAt(root, branch);
  if (where !== undefined)
    throw new ShipError(
      `${branch} is checked out in ${where}; a merge would leave that copy behind`,
    );

  const result: MergeResult = {
    outcome: "merged",
    ship: sprint,
    branch,
    task,
    head: old.out,
    files: [],
    warnings: [],
  };

  // Already part of the Ship branch: nothing to do.
  if (
    git(root, ["merge-base", "--is-ancestor", theirs.out, old.out]).status === 0
  ) {
    result.outcome = "up-to-date";
    return result;
  }

  // The merge, in the object database only.
  const mt = git(root, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    old.out,
    theirs.out,
  ]);
  if (mt.status === 1) {
    const lines = mt.out.split(/\r?\n/).slice(1);
    const files = [...new Set(lines.filter((l) => l !== ""))];
    result.outcome = "conflict";
    result.files = files;
    const text = `merge of ${task} into ${branch} refused: conflicts in ${files.join(", ")}; the branch was not moved`;
    try {
      await appendEvent(
        root,
        {
          kind: SHIP_MERGE_REFUSED_EVENT,
          actor: "fleetctl",
          data: { ship: sprint, task, branch, files },
        },
        popts,
      );
    } catch (e) {
      result.warnings.push(
        `ledger record not written: ${(e as Error).message}`,
      );
    }
    try {
      const to = officerInbox(log);
      await sendInbox(root, to, text, popts);
      result.notified = to;
    } catch (e) {
      result.warnings.push(`officer not messaged: ${(e as Error).message}`);
    }
    return result;
  }
  if (mt.status !== 0)
    throw new ShipError(`git merge-tree failed: ${mt.err || mt.out}`);
  const tree = mt.out.split(/\r?\n/)[0] as string;

  // Make sure a commit can be made even where no identity is configured.
  const ident = git(root, ["var", "GIT_COMMITTER_IDENT"]);
  const env =
    ident.status === 0
      ? undefined
      : {
          GIT_AUTHOR_NAME: "fleetctl",
          GIT_AUTHOR_EMAIL: "fleetctl@localhost",
          GIT_COMMITTER_NAME: "fleetctl",
          GIT_COMMITTER_EMAIL: "fleetctl@localhost",
        };
  const commit = need(
    root,
    [
      "commit-tree",
      tree,
      "-p",
      old.out,
      "-p",
      theirs.out,
      "-m",
      `Merge ${taskBranch} into ${branch}`,
    ],
    env,
  );
  // Move the branch only if nobody moved it meanwhile.
  const up = git(root, [
    "update-ref",
    "-m",
    `ship merge ${task}`,
    shipRef,
    commit,
    old.out,
  ]);
  if (up.status !== 0)
    throw new ShipError(
      `${branch} changed while merging; nothing was moved, run the merge again`,
    );
  result.head = commit;

  try {
    const r = addMergedTask(root, sprint, task, popts);
    if (r.mirrorError !== undefined)
      result.warnings.push(`bridge log mirror not written: ${r.mirrorError}`);
  } catch (e) {
    result.warnings.push(`bridge log not updated: ${(e as Error).message}`);
  }
  try {
    await appendEvent(
      root,
      {
        kind: SHIP_MERGE_EVENT,
        actor: "fleetctl",
        data: { ship: sprint, task, branch, from: old.out, to: commit },
      },
      popts,
    );
  } catch (e) {
    result.warnings.push(`ledger record not written: ${(e as Error).message}`);
  }
  try {
    const to = officerInbox(log);
    await sendInbox(
      root,
      to,
      `${task} is merged into ${branch} (now ${commit.slice(0, 12)})`,
      popts,
    );
    result.notified = to;
  } catch (e) {
    result.warnings.push(`officer not messaged: ${(e as Error).message}`);
  }
  return result;
}
