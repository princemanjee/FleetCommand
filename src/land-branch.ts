// Where a Task's branch is, for its landing (task P10.SS1.SH1.T103). Every machine settles the Tasks in
// review of the one shared plan, so a machine can accept, and queue, a Task whose branch was built on
// another machine and lives only there. The PC's queue picked up two Tasks the Mac had already merged
// and failed every ten minutes on a branch it did not have. A landing merges only on the machine that
// holds the branch:
//
//   here       the branch `fleet/cmd/<task>` is here with all its commits: this machine lands it
//   in-origin  this machine does not hold the branch, and it is already in origin's default branch
//              (its tip, local or origin's, is in it, or a merge of it is): another machine landed it
//   elsewhere  this machine does not hold the branch and another one does: the plan names another
//              machine for the Task, the branch here is a name whose commits are missing, or only
//              origin has the branch
//   none       no branch anywhere this machine can see, and the Task is not another machine's: the
//              landing goes on as before (a Task done in the plan alone has nothing to merge)
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";

export type BranchHome =
  | { kind: "here" }
  | { kind: "in-origin"; reason: string }
  | { kind: "elsewhere"; reason: string }
  | { kind: "none" };

export interface BranchHomeInput {
  /** The repository's default branch (`main`). */
  base: string;
  /** This machine's Sector name. */
  here: string;
  /** The machine the plan names for the Task (`PlanItem.machine`), if any. */
  machine?: string;
  /** Fetch origin's default branch and the Task's branch first (the charter's `[land] push`). */
  fetch: boolean;
}

const FETCH_MS = 60_000;

function git(root: string, args: string[], timeoutMs = 15_000) {
  const r = runGitHidden(root, args, timeoutMs, { GIT_TERMINAL_PROMPT: "0" });
  return { ok: r.code === 0, out: r.out };
}

function commitOf(root: string, ref: string): string | undefined {
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok && r.out !== "" ? r.out : undefined;
}

/** Whether `ref` names something at all, even an object this repository does not have. */
function refNamed(root: string, ref: string): boolean {
  const r = git(root, ["rev-parse", "--verify", "--quiet", ref]);
  return r.ok && r.out !== "";
}

/** Whether every commit and object of `tip` not on `base` is in this repository. */
function whole(root: string, tip: string, base: string): boolean {
  const not = commitOf(root, `refs/heads/${base}`);
  return git(
    root,
    ["rev-list", "--objects", "--quiet", tip, ...(not ? ["--not", not] : [])],
    120_000,
  ).ok;
}

function fetchInto(root: string, branch: string): void {
  git(
    root,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ],
    FETCH_MS,
  );
}

/** Whether origin's default branch has a merge of `branch` (git's, or `fleetctl ship merge`'s words). */
function mergeNamed(root: string, originBase: string, branch: string): boolean {
  const r = git(
    root,
    [
      "log",
      "--format=%H",
      "-n",
      "1",
      "--fixed-strings",
      `--grep=Merge branch '${branch}'`,
      `--grep=Merge ${branch} into `,
      originBase,
    ],
    60_000,
  );
  return r.ok && r.out !== "";
}

/** Where `task`'s branch is (see the head of this file). Never throws. */
export function branchHome(
  root: string,
  task: string,
  input: BranchHomeInput,
): BranchHome {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  const localRef = `refs/heads/${branch}`;
  const local = commitOf(root, localRef);
  if (local !== undefined && whole(root, local, input.base))
    return { kind: "here" };
  const hasOrigin = git(root, ["remote", "get-url", "origin"]).ok;
  if (input.fetch && hasOrigin) {
    fetchInto(root, input.base);
    fetchInto(root, branch);
  }
  const originBase = `refs/remotes/origin/${input.base}`;
  const remote = commitOf(root, `refs/remotes/origin/${branch}`);
  if (commitOf(root, originBase) !== undefined) {
    const tips = [remote].filter((x): x is string => x !== undefined);
    const merged =
      tips.some(
        (t) => git(root, ["merge-base", "--is-ancestor", t, originBase]).ok,
      ) || mergeNamed(root, originBase, branch);
    if (merged)
      return {
        kind: "in-origin",
        reason: `${branch} is not on this machine (${input.here}) and is already in origin's ${input.base}: another machine landed it`,
      };
  }
  if (input.machine !== undefined && input.machine !== input.here)
    return {
      kind: "elsewhere",
      reason: `${branch} is on ${input.machine}, not this machine (${input.here}); ${input.machine} lands it`,
    };
  if (refNamed(root, localRef))
    return {
      kind: "elsewhere",
      reason: `${branch} is named here but its commits are not on this machine (${input.here}); the machine that built it lands it`,
    };
  if (remote !== undefined && input.machine === undefined)
    return {
      kind: "elsewhere",
      reason: `${branch} is not on this machine (${input.here}), only on origin; the machine that built it lands it`,
    };
  return { kind: "none" };
}
