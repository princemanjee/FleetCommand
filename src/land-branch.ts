// Where a Task's branch is, for its landing (task P10.SS1.SH1.T103). Every machine settles the Tasks in
// review of the one shared plan, so a machine can accept, and queue, a Task whose branch was built on
// another machine and lives only there. The PC's queue picked up two Tasks the Mac had already merged
// and failed every ten minutes on a branch it did not have. A landing merges only on the machine that
// holds the branch:
//
//   here       the branch `fleet/cmd/<task>` is here with all its commits: this machine lands it
//   in-origin  this machine does not hold the branch, and it is already in origin's default branch
//              (its tip, local or origin's, is in it, or a merge of it is): another machine landed it
//   origin     the branch is not here but origin has it, not yet in origin's default branch, and the
//              plan names no other machine: this machine takes origin's branch and lands it (task
//              P10.SS1.SH1.T163: a Task built on the ROG and pushed only to GitHub was marked done on the
//              PC with nothing merged)
//   elsewhere  this machine does not hold the branch and another one does: the plan names another
//              machine for the Task, or the branch here is a name whose commits are missing
//   none       no branch anywhere this machine can see (not here, not on origin), and the Task is not
//              another machine's: nothing can be merged, so the landing is stuck, never done
//
// Origin's default branch and the Task's branch are always fetched first when there is an origin.
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";

export type BranchHome =
  | { kind: "here" }
  | { kind: "in-origin"; reason: string }
  | { kind: "origin"; tip: string; reason: string }
  | { kind: "elsewhere"; reason: string }
  | { kind: "none"; reason: string };

export interface BranchHomeInput {
  /** The repository's default branch (`main`). */
  base: string;
  /** This machine's Sector name. */
  here: string;
  /** The machine the plan names for the Task (`PlanItem.machine`), if any. */
  machine?: string;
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
  if (hasOrigin) {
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
  if (
    remote !== undefined &&
    (local === undefined ? !refNamed(root, localRef) : local === remote) &&
    whole(root, remote, input.base)
  )
    return {
      kind: "origin",
      tip: remote,
      reason: `${branch} is only on origin; this machine (${input.here}) takes it from origin and lands it`,
    };
  if (refNamed(root, localRef))
    return {
      kind: "elsewhere",
      reason: `${branch} is named here but its commits are not on this machine (${input.here}); the machine that built it lands it`,
    };
  return {
    kind: "none",
    reason: hasOrigin
      ? `${branch} exists nowhere: not on this machine (${input.here}) and not on origin; nothing was merged, so the Task is not done`
      : `${branch} is not on this machine (${input.here}) and there is no origin to take it from; nothing was merged, so the Task is not done`,
  };
}

/**
 * Make the local branch `fleet/cmd/<task>` point at origin's tip `tip` (the `origin` case above), so
 * the landing merges it like any other. A local name already there is left alone. Throws when git refuses.
 */
export function takeOriginBranch(
  root: string,
  task: string,
  tip: string,
): void {
  const ref = `refs/heads/${BERTH_BRANCH_PREFIX}${task}`;
  if (commitOf(root, ref) === tip) return;
  const r = runGitHidden(root, ["update-ref", ref, tip, ""], 15_000, {
    GIT_TERMINAL_PROMPT: "0",
  });
  if (r.code !== 0)
    throw new Error(
      `could not take ${BERTH_BRANCH_PREFIX}${task} from origin: ${r.err || `git update-ref exited ${r.code}`}`,
    );
}

/** Whether `tip` is in the local default branch `base`: the only proof a landing merged it. */
export function inBase(root: string, tip: string, base: string): boolean {
  return git(root, ["merge-base", "--is-ancestor", tip, `refs/heads/${base}`])
    .ok;
}
