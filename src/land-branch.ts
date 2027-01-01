// Where a Task's branch is, for its landing (task P10.SS1.SH1.T103). Every machine settles the Tasks in
// review of the one shared plan, so a machine can accept, and queue, a Task whose branch was built on
// another machine and lives only there. The PC's queue picked up two Tasks the Mac had already merged
// and failed every ten minutes on a branch it did not have. A landing merges only on the machine that
// holds the branch:
//
//   here       the branch `fleet/cmd/<task>` is here with all its commits: this machine lands it, unless
//              origin's default branch already has its changes (`git diff origin/main...branch` is
//              empty, task P10.SS1.SH1.T179): then it is `in-origin`
//   in-origin  this machine does not hold the branch, and it is proven to be in origin's default branch
//              (task P30.SS1.SH1.T67, src/merged-proof.ts: origin's branch as origin has it now is on
//              it and had work of its own since the Task was last started, or the branch has left
//              origin and a merge of it since then, with its changes, is there): another machine landed
//              it. A name left here from dispatch time, or a merge from an earlier round, proves nothing
//   origin     the branch is not here but origin has it, not yet in origin's default branch, and the
//              plan names no other machine: this machine takes origin's branch and lands it (task
//              P10.SS1.SH1.T163: a Task built on the ROG and pushed only to GitHub was marked done on the
//              PC with nothing merged)
//   elsewhere  this machine does not hold the branch and another one does: the plan names another
//              machine for the Task, or the branch here is a name whose commits are missing
//   none       no branch anywhere this machine can see (not here, not on origin), and the Task is not
//              another machine's: nothing can be merged, so the Task is dropped from the queue with one
//              line, never marked done and never retried (task P10.SS1.SH1.T179)
//
// Origin's default branch and the Task's branch are always fetched first when there is an origin.
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { changesNothing } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { mergedProof } from "./merged-proof.ts";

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
  /** When the Task was last started, ms (the plan's `started`), for the proof that it is merged. */
  since?: number;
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

/**
 * Whether `branch` adds nothing to `originBase`: its tip is in it, or the branch's own changes since
 * it left the base (src/fork-point.ts, so a merge of main into it counts for nothing) are none. A
 * diff git cannot make says there is something left.
 */
export function nothingLeft(
  root: string,
  originBase: string,
  branch: string,
): boolean {
  if (git(root, ["merge-base", "--is-ancestor", branch, originBase]).ok)
    return true;
  return changesNothing(root, originBase, branch);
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
  const localWhole = local !== undefined && whole(root, local, input.base);
  const hasOrigin = git(root, ["remote", "get-url", "origin"]).ok;
  const originBase = `refs/remotes/origin/${input.base}`;
  // A landing may wait longer for origin than a sweep that `fleetctl bearings` waits on.
  const proofInput = {
    base: input.base,
    originOnly: true,
    since: input.since,
    timeoutMs: 60_000,
  };
  if (localWhole) {
    // Task P10.SS1.SH1.T179: a branch whose changes origin's default branch already has (merged by
    // hand, then main merged back into the branch) is landed: nothing is left to check or merge.
    if (hasOrigin) fetchInto(root, input.base);
    if (
      commitOf(root, originBase) !== undefined &&
      nothingLeft(root, originBase, localRef)
    ) {
      // Task P30.SS1.SH1.T67: "nothing left" is a landing only when the work is proven to be there. A branch
      // that never had a commit of its own has nothing left either, and it is not done.
      const p = mergedProof(root, task, proofInput);
      // Origin did not answer: a commit pushed after the merge would not be seen (task P30.SS1.SH1.T89).
      if (p.merged && p.origin !== "unreachable")
        return {
          kind: "in-origin",
          reason: `${branch} has no changes left that origin's ${input.base} lacks: already landed (${p.why})`,
        };
      if (p.merged || p.origin === "unreachable" || !p.unknown)
        return {
          kind: "elsewhere",
          reason: `${branch} has no changes left that origin's ${input.base} lacks, but it is not known to be landed: ${p.merged ? `origin did not answer when its branch was read (${p.why})` : p.why}`,
        };
      return {
        kind: "none",
        reason: `${branch} has no changes that origin's ${input.base} lacks and is not known to be merged (${p.why}); nothing was merged, so the Task is not done`,
      };
    }
    return { kind: "here" };
  }
  if (hasOrigin) {
    fetchInto(root, input.base);
    fetchInto(root, branch);
  }
  // Origin's branch as origin has it now (task P30.SS1.SH1.T67): a name left here from dispatch time, when
  // the branch was the default branch itself, is not a landing. A fetch that failed leaves such a name.
  const proof =
    hasOrigin && commitOf(root, originBase) !== undefined
      ? mergedProof(root, task, { ...proofInput, askOrigin: true })
      : undefined;
  const remote =
    proof?.origin === "gone"
      ? undefined
      : commitOf(root, `refs/remotes/origin/${branch}`);
  if (proof !== undefined) {
    // The proof covers a branch that has left origin too (a landed branch is deleted there): a merge of it
    // since the Task was last started, with its changes. A merge from an earlier round is not a landing.
    if (proof.merged && proof.origin === "unreachable")
      return {
        kind: "elsewhere",
        reason: `${branch} looks landed in origin's ${input.base}, but origin did not answer when its branch was read (${proof.why})`,
      };
    if (proof.merged)
      return {
        kind: "in-origin",
        reason: `${branch} is not on this machine (${input.here}) and is already in origin's ${input.base}: another machine landed it`,
      };
  }
  const other =
    input.machine !== undefined && input.machine !== input.here
      ? input.machine
      : undefined;
  // Task P10.SS1.SH1.T235: a branch built on another machine and pushed to origin (every report
  // pushes it) is landed here from origin. Passing it over left accepted work landed nowhere when
  // the machine that built it does not land for the spacedock.
  if (
    remote !== undefined &&
    (local === undefined ? !refNamed(root, localRef) : local === remote) &&
    whole(root, remote, input.base)
  )
    return {
      kind: "origin",
      tip: remote,
      reason:
        other === undefined
          ? `${branch} is only on origin; this machine (${input.here}) takes it from origin and lands it`
          : `${branch} was built on ${other} and pushed to origin; this machine (${input.here}) takes it from origin and lands it`,
    };
  if (other !== undefined)
    return {
      kind: "elsewhere",
      reason: `${branch} is on ${other}, not on origin and not on this machine (${input.here}); it lands once ${other} pushes it`,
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
