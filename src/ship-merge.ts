// Merging a Commander's branch into its Ship's integration branch (plan task 105) without
// checking anything out: `git merge-tree --write-tree` builds the merged tree in the object
// database, `git commit-tree` makes the merge commit and `git update-ref` moves the Ship's
// branch only if it still has the value it was read at. No working tree is touched, so
// `git status --porcelain` on the Planetary Surface stays empty. A conflict changes nothing;
// it is recorded and sent to the Ship's commanding officer with the files named.
//
// A Task whose Ship was never launched merges into the default branch instead (working
// slice, ticket 26). That is the one case that touches a working tree: the copy where the
// default branch is checked out is fast-forwarded to the merge, so its files follow.
//
// Before anything moves, two guards run (plan task P8.SS1.SH1.T54, `src/merge-guard.ts`): a
// branch that deletes or changes biome.json, tsconfig.json or the package.json scripts is
// refused unless its Task names the file, and the merged tree must pass the repository's
// check (the charter's `verify.check`, else the package.json `check` script) in a worktree
// at `<root>/.fleet/merge-check/<task>`, with the packages of its own lockfile. A step that fails
// there is run on the plain target branch too: when it fails there as well, the refusal names that
// branch or the machine, not the Task's branch (task P30.SS1.SH1.T49). What failed is said before
// that run, and where the failed test files are known, only they run there (task P31.SS1.SH1.T32).
// `--skip-check "<the owner's words>"` skips both and records the words.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { newerThanAccepted, olderAccept } from "./accepted-commit.ts";
import {
  BerthError,
  checkTaskName,
  defaultBase,
  isClean,
  listBerths,
} from "./berth.ts";
import {
  addMergedTask,
  type BridgeLog,
  readBridgeLog,
  shipBranchOf,
} from "./bridge-log.ts";
import { CharterError, loadCharter, type MergePolicy } from "./charter.ts";
import { syncDocs } from "./docs-publish-auto.ts";
import { sendInbox } from "./inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import {
  configTampering,
  dropStaleIndexLock,
  dropTrialCopies,
  type LockDeps,
  onlyTheFiles,
  runRepoCheck,
} from "./merge-guard.ts";
import { type MergeTreeOutput, readMergeTree } from "./merge-tree.ts";
import type { Platform } from "./paths.ts";
import {
  findItem,
  findRepoRoot,
  moveItem,
  notAccepted,
  PlanError,
  type PlanOptions,
  requirePlan,
  whileAccepted,
} from "./plan-store.ts";
import { ShipError } from "./ship.ts";
import { landingGateAnywhere } from "./window-check-fetch.ts";
import { recordRefusal, WindowProofError } from "./window-proof.ts";

/**
 * The window-proof gate on every merge (task P10.SS1.SH1.T235). `ship merge` and `task accept`
 * ran it at the keyboard (T233), but `berth merge`, the landing queue and the standing order's
 * automatic accept did not, so a FleetView change could land unseen. Every merge comes through
 * `mergeTask` or `mergeBerth`, so the gate here covers them all. Throws before anything moves.
 */
async function windowGateMerge(
  root: string,
  task: string,
  popts: { platform: Platform; home?: string },
): Promise<void> {
  let refused: Awaited<ReturnType<typeof landingGateAnywhere>>;
  try {
    refused = await landingGateAnywhere(root, task, popts);
  } catch (e) {
    if (e instanceof WindowProofError)
      throw new ShipError(
        `${task} is not merged: ${e.message} (nothing was merged)`,
      );
    throw e;
  }
  if (refused === undefined) return;
  await recordRefusal(root, task, "land", refused, popts);
  throw new ShipError(
    `${task} is not merged: ${refused.message} (nothing was merged)`,
  );
}

export const SHIP_MERGE_EVENT = "ship.merge";
export const SHIP_MERGE_REFUSED_EVENT = "ship.merge-refused";
export const TASK_BRANCH_PREFIX = "fleet/cmd/";

/** `ship merge` options: the plan's, and the owner's words when the guards are skipped. */
export interface MergeOptions extends PlanOptions {
  /** The owner's explicit word to merge without the guards; recorded in the ledger. */
  skipCheck?: string;
  /** Per-step time limit in milliseconds for the repository check; defaults to 30 minutes. */
  checkTimeoutMs?: number;
  /** Told the moment a step of the check fails, before the target branch is tried; awaited. */
  onStepFailed?: (failure: StepFailure) => Promise<void>;
}

/** A step of the repository's check that failed on the merged tree. */
export interface StepFailure {
  step: string;
  code: number;
  /** The failing tests, each led by its file; empty when the output names none. */
  tests: string[];
  output: string;
  /** The test files the target branch is tried with; absent when it runs the whole step or is not tried. */
  only?: string[];
}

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
  /** Said beside the outcome: the accept is from before accepts named their commit. */
  older?: string;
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
    windowsHide: true,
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

/** What `git merge-tree` printed; output with no tree in it stops the merge. */
function mergedTree(out: string): MergeTreeOutput {
  try {
    return readMergeTree(out);
  } catch (e) {
    throw new ShipError((e as Error).message);
  }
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

/**
 * After an accepted task's branch has landed, the task becomes done so the plan is true
 * (working slice, ticket 14). A task without the owner's acceptance is left as it is; a
 * failure is a warning, since the merge itself has happened.
 */
async function markDone(
  root: string,
  task: string,
  popts: { platform: Platform; home?: string },
  result: MergeResult,
): Promise<void> {
  try {
    const item = findItem(requirePlan(root, popts), task);
    if (item.accepted === undefined) return;
    await moveItem(root, task, "done", popts);
  } catch (e) {
    result.warnings.push(
      `${task} was merged but not marked done: ${(e as Error).message}`,
    );
  }
}

/**
 * The Task's work is already on `branch` (a merge stopped halfway, or squashed before): finish what that merge
 * did not, once and never with a second commit (P30.SS2.SH5.T15). The Task is marked done, the merge is recorded
 * if the ledger has none, the Task's trial copies in `.fleet/merge-check` are removed, and an `index.lock` left
 * in the checkout is removed when no git process is running.
 */
async function finishLanded(
  root: string,
  data: { ship: string; task: string; branch: string },
  head: string,
  tip: string,
  where: string | undefined,
  popts: { platform: Platform; home?: string },
  result: MergeResult,
  deps: LockDeps = {},
): Promise<boolean> {
  const { task } = data;
  if (!ownWorkLanded(root, task, tip, popts)) return false;
  await markDone(root, task, popts, result);
  try {
    // The record of this round: the same branch commit (an older round's record does not count).
    const have = readLedger(ledgerPath(root, popts)).records.some(
      (r) =>
        r.kind === SHIP_MERGE_EVENT &&
        r.data?.task === task &&
        r.data?.branch === data.branch &&
        (r.data?.commit === tip || r.data?.to === tip),
    );
    if (!have) {
      await appendEvent(
        root,
        {
          kind: SHIP_MERGE_EVENT,
          actor: "fleetctl",
          data: { ...data, from: head, to: head, commit: tip, finished: true },
        },
        popts,
      );
    }
  } catch (e) {
    result.warnings.push(`ledger record not written: ${(e as Error).message}`);
  }
  try {
    dropTrialCopies(root, task);
  } catch (e) {
    result.warnings.push(`trial copy not removed: ${(e as Error).message}`);
  }
  if (where !== undefined) {
    const dirty = git(where, ["status", "--porcelain", "--untracked-files=no"]);
    if (dirty.status !== 0 || dirty.out !== "")
      result.warnings.push(
        `${where} was left with changes by a merge that stopped; nothing in it was touched, look at it with git status`,
      );
    else dropStaleIndexLock(where, deps);
  }
  return true;
}

/**
 * Whether the Task's work, and not a branch with nothing of its own, is what the default branch holds: the owner
 * accepted exactly this branch tip, and the branch's reflog shows a commit made on it.
 */
function ownWorkLanded(
  root: string,
  task: string,
  tip: string,
  popts: { platform: Platform; home?: string },
): boolean {
  try {
    const { accepted } = findItem(requirePlan(root, popts), task);
    if (accepted === undefined || accepted.commit !== tip) return false;
  } catch {
    return false;
  }
  const log = git(root, [
    "reflog",
    "show",
    "--format=%gs",
    `refs/heads/${TASK_BRANCH_PREFIX}${task}`,
    "--",
  ]);
  return (
    log.status === 0 &&
    log.out.split("\n").some((l) => /^(commit|cherry-pick)\b/.test(l))
  );
}

/**
 * The check failed for a reason that is not in the Task's branch: the target branch fails the same
 * step, or the machine could not run the check. No worker on the branch can fix it.
 */
export class NotTheBranchError extends ShipError {}

/**
 * Why `head` is not what was accepted, or undefined; a Task with no accept is not judged here. An accept from before
 * accepts named their commit lands as it did then, with a line in `result.older` that says so.
 */
function notWhatWasAccepted(
  root: string,
  task: string,
  head: string,
  popts: { platform: Platform; home?: string },
  result: MergeResult,
): string | undefined {
  const { accepted } = findItem(requirePlan(root, popts), task);
  if (accepted === undefined) return undefined;
  const older = olderAccept(task, accepted, head);
  if (older !== undefined) result.older = older;
  return newerThanAccepted(root, task, accepted, head);
}

/** Refuse a merge: record why in the ledger, then throw. Nothing has moved. */
async function refuse(
  root: string,
  data: { ship: string; task: string; branch: string },
  reason: string,
  popts: { platform: Platform; home?: string },
  notBranch = false,
): Promise<never> {
  try {
    await appendEvent(
      root,
      {
        kind: SHIP_MERGE_REFUSED_EVENT,
        actor: "fleetctl",
        data: { ...data, reason },
      },
      popts,
    );
  } catch {
    // The refusal stands without its record.
  }
  const text = `${reason} (nothing was merged)`;
  throw notBranch ? new NotTheBranchError(text) : new ShipError(text);
}

/**
 * The first guard: refuse a branch that changes how it is checked (biome.json, tsconfig.json,
 * the package.json scripts, the charter's `[verify] guarded` files on top of those, and each
 * repository file a `verify.check` step runs) unless the Task's description or title names the
 * file.
 */
async function guardConfig(
  root: string,
  data: { ship: string; task: string; branch: string },
  base: string,
  tip: string,
  taskText: string,
  skip: string | undefined,
  popts: { platform: Platform; home?: string },
): Promise<void> {
  if (skip !== undefined) return;
  // A charter that does not load adds nothing; the built-in guarded files still apply.
  let charterList: string[] = [];
  let charterCheck: string | undefined;
  try {
    const verify = loadCharter(root, popts).charter.verify;
    charterList = verify.guarded ?? [];
    charterCheck = verify.check;
  } catch {
    charterList = [];
    charterCheck = undefined;
  }
  const found = configTampering(
    root,
    base,
    tip,
    taskText,
    charterList,
    charterCheck,
  );
  if (found.length === 0) return;
  await refuse(
    root,
    data,
    `${TASK_BRANCH_PREFIX}${data.task} ${found.join(", ")}, which the Task's description does not name; name the file in the Task, or merge with --skip-check "<the owner's words>"`,
    popts,
  );
}

/**
 * The second guard: the merged tree must pass the repository's check. A step that fails is run on
 * `base`, the target branch without the Task, to say whose fault it is.
 */
async function guardCheck(
  root: string,
  data: { ship: string; task: string; branch: string },
  merged: string,
  base: string,
  skip: string | undefined,
  popts: { platform: Platform; home?: string },
  result: MergeResult,
  o: Pick<MergeOptions, "checkTimeoutMs" | "onStepFailed">,
): Promise<void> {
  const { checkTimeoutMs } = o;
  if (skip !== undefined) {
    result.warnings.push(
      `the check and the config guard were skipped on the owner's word: ${skip}`,
    );
    return;
  }
  // A fleet can name a faster check in the charter; a charter that does not load leaves
  // the repository's own package.json check.
  let charterCheck: string | undefined;
  try {
    charterCheck = loadCharter(root, popts).charter.verify.check;
  } catch {
    charterCheck = undefined;
  }
  const c = await runRepoCheck(root, merged, data.task, charterCheck, {
    timeoutMs: checkTimeoutMs,
  });
  if (!c.ran) return;
  if (c.ok) {
    // What the check left out and why, such as a test run this exact tree already passed.
    for (const note of c.notes ?? [])
      result.warnings.push(`the check: ${note}`);
    return;
  }
  // The test files that failed, where main can be tried with them alone.
  const narrow =
    c.machine === true || c.cancelled === true || c.files === undefined
      ? undefined
      : onlyTheFiles(root, base, charterCheck, c.step, c.files);
  if (c.cancelled !== true)
    try {
      await o.onStepFailed?.({
        step: c.step,
        code: c.code,
        tests: c.tests ?? [],
        output: c.output,
        ...(narrow === undefined ? {} : { only: narrow.files }),
      });
    } catch {
      // Saying it early must not change the verdict.
    }
  if (c.machine === true)
    await refuse(
      root,
      data,
      `this machine could not run the repository's check, at step \`${c.step}\` (exit ${c.code}); the branch is not at fault:\n${c.output}`,
      popts,
      true,
    );
  if (c.cancelled !== true) {
    const tryBase = (script: string | undefined, until: string) =>
      runRepoCheck(root, base, data.task, script, {
        timeoutMs: checkTimeoutMs,
        until,
      });
    let until = narrow?.step ?? c.step;
    let plain = await tryBase(narrow?.script ?? charterCheck, until);
    // Files that pass alone can still fail after the others, so the whole step is tried before the branch is blamed.
    const alone = narrow !== undefined && plain.ran && plain.ok;
    if (alone) {
      until = c.step;
      plain = await tryBase(charterCheck, until);
    }
    if (plain.ran && !plain.ok && (plain.step === until || plain.machine))
      await refuse(
        root,
        data,
        `${data.branch} itself (${base.slice(0, 12)}, without this branch) fails the check at the same step \`${c.step}\` (exit ${plain.code})${alone ? ", though the failed test files pass there alone" : ""}, so ${data.branch} or this machine is at fault, not the branch; fix that, then merge again:\n${plain.output}`,
        popts,
        true,
      );
  }
  await refuse(
    root,
    data,
    `the merged tree fails the repository's check at step \`${c.step}\` (exit ${c.code}):\n${c.output}`,
    popts,
  );
}

/** The inbox that reaches the Ship's commanding officer. */
function officerInbox(log: BridgeLog): string {
  return log.commanding_officer.task ?? `sprint-${log.sprint}`;
}

/** The worktree where `branch` is being rebased, or undefined. */
function rebasingAt(root: string, branch: string): string | undefined {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  for (const line of r.out.split(/\r?\n/)) {
    if (!line.startsWith("worktree ")) continue;
    const dir = line.slice(9);
    for (const state of ["rebase-merge", "rebase-apply"]) {
      const path = git(dir, ["rev-parse", "--git-path", `${state}/head-name`]);
      if (path.status !== 0) continue;
      const file = path.out.trim();
      const full = isAbsolute(file) ? file : join(dir, file);
      if (
        existsSync(full) &&
        readFileSync(full, "utf8").trim() === `refs/heads/${branch}`
      )
        return dir;
    }
  }
  return undefined;
}

/** The identity a commit is made with where git has none configured. */
function commitEnv(root: string): NodeJS.ProcessEnv | undefined {
  return git(root, ["var", "GIT_COMMITTER_IDENT"]).status === 0
    ? undefined
    : {
        GIT_AUTHOR_NAME: "fleetctl",
        GIT_AUTHOR_EMAIL: "fleetctl@localhost",
        GIT_COMMITTER_NAME: "fleetctl",
        GIT_COMMITTER_EMAIL: "fleetctl@localhost",
      };
}

/** The branch moved while a merge onto it was being prepared; running the merge again is safe. */
export class MainMovedError extends ShipError {}

export type TookOrigin =
  | { outcome: "nothing" }
  | { outcome: "taken"; head: string }
  | { outcome: "unreachable"; reason: string }
  | { outcome: "conflict"; files: string[] };

/**
 * Bring origin's `branch` into the local one before a landing merges or pushes (task
 * P10.SS1.SH1.T95): a fast-forward where the local branch is behind, a merge commit where both
 * have moved on, nothing where it already has all of origin's. A conflict changes nothing. An
 * origin that does not answer is said and not fatal: the push will answer for it.
 */
export function takeOrigin(root: string, branch: string): TookOrigin {
  if (git(root, ["remote", "get-url", "origin"]).status !== 0)
    return { outcome: "nothing" };
  const remoteRef = `refs/remotes/origin/${branch}`;
  const fetch = spawnSync(
    "git",
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:${remoteRef}`,
    ],
    {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  );
  if (fetch.status !== 0) {
    const why = (fetch.stderr ?? "").trim() || fetch.error?.message || "";
    // An origin that does not have the branch yet has nothing to take.
    if (/couldn't find remote ref/i.test(why)) return { outcome: "nothing" };
    return {
      outcome: "unreachable",
      reason: why.replace(/(:\/\/)[^@/\s'"]+@/g, "$1***@"),
    };
  }
  const ref = `refs/heads/${branch}`;
  const old = need(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const theirs = need(root, ["rev-parse", "--verify", `${remoteRef}^{commit}`]);
  const has = (a: string, b: string) =>
    git(root, ["merge-base", "--is-ancestor", a, b]).status === 0;
  if (has(theirs, old)) return { outcome: "nothing" };
  let next = theirs;
  if (!has(old, theirs)) {
    const mt = git(root, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      old,
      theirs,
    ]);
    if (mt.status === 1) {
      return {
        outcome: "conflict",
        files: [...new Set(mergedTree(mt.out).rest)],
      };
    }
    if (mt.status !== 0)
      throw new ShipError(`git merge-tree failed: ${mt.err || mt.out}`);
    next = need(
      root,
      [
        "commit-tree",
        mergedTree(mt.out).tree,
        "-p",
        old,
        "-p",
        theirs,
        "-m",
        `Merge origin/${branch} into ${branch}`,
      ],
      commitEnv(root),
    );
  }
  const rebasing = rebasingAt(root, branch);
  if (rebasing !== undefined)
    throw new ShipError(
      `${branch} is being rebased in ${rebasing}; finish or abort the rebase first (nothing was merged)`,
    );
  const where = checkedOutAt(root, branch);
  const moved =
    where !== undefined
      ? git(where, ["merge", "--ff-only", "--quiet", next])
      : git(root, ["update-ref", "-m", "land: take origin", ref, next, old]);
  if (moved.status !== 0) {
    if (git(root, ["rev-parse", ref]).out !== old)
      throw new MainMovedError(
        `${branch} changed while taking origin's ${branch}; nothing was moved, run the merge again`,
      );
    throw new ShipError(
      `could not move ${where ?? branch} to origin's ${branch}: ${moved.err || moved.out}`,
    );
  }
  return { outcome: "taken", head: next };
}

/**
 * Merge the branch of `task` into the default branch under the charter's `merge.policy`:
 * `fast-forward` only moves the branch when it has not moved on, `merge-commit` makes a merge
 * commit, `squash` one commit named after the Task, and `pull-request` is refused. The new
 * commit is built in the object database first, so a conflict changes nothing. Where the
 * default branch is checked out, that copy must have nothing uncommitted and is moved with a
 * fast-forward to the new commit; elsewhere only the branch moves.
 */
async function mergeIntoDefault(
  root: string,
  sprint: string,
  task: string,
  title: string,
  popts: { platform: Platform; home?: string },
  via: "ship" | "berth" = "ship",
  desc = "",
  o: MergeOptions = {},
): Promise<MergeResult> {
  const skip = o.skipCheck;
  let policy: MergePolicy;
  try {
    policy = loadCharter(root, popts).charter.merge.policy;
  } catch (e) {
    throw new ShipError(
      e instanceof CharterError ? e.problems.join("; ") : String(e),
    );
  }
  if (policy === "pull-request")
    throw new ShipError(
      `this repository's merge rule is pull-request; open one with fleetctl pr create --task ${task}`,
    );
  let branch: string;
  try {
    branch = defaultBase(root);
  } catch (e) {
    throw new ShipError((e as Error).message);
  }
  if (branch.startsWith("origin/"))
    throw new ShipError(
      `the default branch exists only as ${branch}; check it out locally first`,
    );
  const taskBranch = `${TASK_BRANCH_PREFIX}${task}`;
  const ref = `refs/heads/${branch}`;
  const old = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (old.status !== 0)
    throw new ShipError(`the default branch ${branch} does not exist`);
  const theirs = git(root, [
    "rev-parse",
    "--verify",
    `refs/heads/${taskBranch}^{commit}`,
  ]);
  if (theirs.status !== 0)
    throw new ShipError(`the branch ${taskBranch} does not exist`);
  const result: MergeResult = {
    outcome: "merged",
    ship: sprint,
    branch,
    task,
    head: old.out,
    files: [],
    warnings: [],
  };
  if (
    git(root, ["merge-base", "--is-ancestor", theirs.out, old.out]).status === 0
  ) {
    result.outcome = "up-to-date";
    await finishLanded(
      root,
      { ship: sprint, task, branch },
      old.out,
      theirs.out,
      checkedOutAt(root, branch),
      popts,
      result,
    );
    return result;
  }
  const unproven = notWhatWasAccepted(root, task, theirs.out, popts, result);
  if (unproven !== undefined)
    return await refuse(root, { ship: sprint, task, branch }, unproven, popts);
  // A rebase of the branch shows it as detached in the worktree list; moving the branch
  // underneath it would break the rebase, so it is refused.
  const rebasing = rebasingAt(root, branch);
  if (rebasing !== undefined)
    throw new ShipError(
      `${branch} is being rebased in ${rebasing}; finish or abort the rebase first (nothing was merged)`,
    );
  const where = checkedOutAt(root, branch);
  if (where !== undefined) {
    // Untracked files are left to the fast-forward, which refuses one it would overwrite.
    const dirty = git(where, ["status", "--porcelain", "--untracked-files=no"]);
    if (dirty.status !== 0 || dirty.out !== "")
      throw new ShipError(
        `${where} has changes not committed on ${branch}; commit or put them aside first (nothing was merged)`,
      );
  }
  const guard = { ship: sprint, task, branch };
  await guardConfig(
    root,
    guard,
    old.out,
    theirs.out,
    `${title}\n${desc}`,
    skip,
    popts,
  );

  let next: string;
  const ahead =
    git(root, ["merge-base", "--is-ancestor", old.out, theirs.out]).status ===
    0;
  if (policy === "fast-forward") {
    if (!ahead)
      throw new ShipError(
        `${branch} has moved on since ${taskBranch} started; ask the agent to rebase on ${branch}, or set merge.policy to merge-commit (nothing was merged)`,
      );
    next = theirs.out;
  } else {
    const mt = git(root, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      old.out,
      theirs.out,
    ]);
    if (mt.status === 1) {
      result.outcome = "conflict";
      result.files = [...new Set(mergedTree(mt.out).rest)];
      try {
        await appendEvent(
          root,
          {
            kind: SHIP_MERGE_REFUSED_EVENT,
            actor: "fleetctl",
            data: { ship: sprint, task, branch, files: result.files },
          },
          popts,
        );
      } catch (e) {
        result.warnings.push(
          `ledger record not written: ${(e as Error).message}`,
        );
      }
      return result;
    }
    if (mt.status !== 0)
      throw new ShipError(`git merge-tree failed: ${mt.err || mt.out}`);
    const { tree } = mergedTree(mt.out);
    // The branch's work is already in: a squash stopped before the Task was marked done (P30.SS2.SH5.T15).
    if (
      tree === git(root, ["rev-parse", `${old.out}^{tree}`]).out &&
      (await finishLanded(
        root,
        guard,
        old.out,
        theirs.out,
        where,
        popts,
        result,
      ))
    ) {
      result.outcome = "up-to-date";
      return result;
    }
    next = need(
      root,
      policy === "squash"
        ? ["commit-tree", tree, "-p", old.out, "-m", `${task}: ${title}`]
        : [
            "commit-tree",
            tree,
            "-p",
            old.out,
            "-p",
            theirs.out,
            "-m",
            `Merge ${taskBranch} into ${branch}`,
          ],
      commitEnv(root),
    );
  }

  await guardCheck(root, guard, next, old.out, skip, popts, result, o);

  // The branch moves only while the owner's acceptance stands (ticket 13).
  const move = (): void => {
    if (where !== undefined) {
      // The owner's copy moves with the branch; `next` descends from its HEAD.
      const ff = git(where, ["merge", "--ff-only", "--quiet", next]);
      if (ff.status !== 0) {
        if (git(root, ["rev-parse", ref]).out !== old.out)
          throw new MainMovedError(
            `${branch} changed while merging; nothing was moved, run the merge again`,
          );
        throw new ShipError(
          `could not move ${where} to the merge: ${ff.err || ff.out}`,
        );
      }
    } else {
      const up = git(root, [
        "update-ref",
        "-m",
        `${via} merge ${task}`,
        ref,
        next,
        old.out,
      ]);
      if (up.status !== 0)
        throw new MainMovedError(
          `${branch} changed while merging; nothing was moved, run the merge again`,
        );
    }
  };
  try {
    await whileAccepted(root, task, popts, move);
  } catch (e) {
    if (e instanceof PlanError)
      throw new ShipError(`${e.message} (nothing was merged)`);
    throw e;
  }
  result.head = next;
  await markDone(root, task, popts, result);
  // A change to the manuals' sources joins the one docs update decision (P2.SS1.SH1.T20), or, with
  // `[docs] auto_publish = true`, publishes it in the background (P10.SS1.SH1.T153).
  try {
    await syncDocs(root, { ...popts, start: old.out });
  } catch (e) {
    result.warnings.push(
      `docs update decision not kept: ${(e as Error).message}`,
    );
  }
  try {
    await appendEvent(
      root,
      {
        kind: SHIP_MERGE_EVENT,
        actor: "fleetctl",
        data: {
          ship: sprint,
          task,
          branch,
          from: old.out,
          to: next,
          commit: theirs.out,
          policy,
          ...(skip !== undefined ? { skip_check: skip } : {}),
        },
      },
      popts,
    );
  } catch (e) {
    result.warnings.push(`ledger record not written: ${(e as Error).message}`);
  }
  return result;
}

/**
 * Merge a Task's berth branch (`fleet/cmd/<task>`) into the repository's default branch with
 * the same checks as `ship merge` into the default branch: owner acceptance (checked early and
 * under lock), charter `merge.policy`, clean berth (when present), clean and non-rebasing
 * default branch, conflict check in the object database, ledger recording, and marking the
 * accepted task done.
 */
export async function mergeBerth(
  repo: string,
  task: string,
  o: MergeOptions = {},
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
  if (item.accepted === undefined)
    throw new ShipError(
      `${task} is not merged: ${notAccepted(task)} (nothing was merged)`,
    );
  const berth = listBerths(root, popts).find(
    (b) => b.task.toLowerCase() === task.toLowerCase(),
  );
  if (berth !== undefined && berth.state !== "missing" && !isClean(berth.path))
    throw new ShipError(
      `berth ${berth.path} has uncommitted changes; commit them first (nothing was merged)`,
    );
  await windowGateMerge(root, task, popts);
  return mergeIntoDefault(
    root,
    item.parent,
    task,
    item.title,
    popts,
    "berth",
    item.desc,
    o,
  );
}

/** Merge the branch of `task` into the integration branch of its Ship. */
export async function mergeTask(
  repo: string,
  task: string,
  o: MergeOptions = {},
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
  await windowGateMerge(root, task, popts);
  const log = readBridgeLog(root, sprint, popts);
  // A Ship that was never launched has no integration branch: the Task lands on the
  // default branch, the way its berth started from it, and only with the owner's acceptance
  // (working slice, ticket 13).
  if (log === undefined) {
    // Refused early, before any work; checked again under the plan's lock when main moves.
    if (item.accepted === undefined)
      throw new ShipError(
        `${task} is not merged: ${notAccepted(task)} (nothing was merged)`,
      );
    return mergeIntoDefault(
      root,
      sprint,
      task,
      item.title,
      popts,
      "ship",
      item.desc,
      o,
    );
  }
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
    if (
      await finishLanded(
        root,
        { ship: sprint, task, branch },
        old.out,
        theirs.out,
        undefined,
        popts,
        result,
      )
    )
      try {
        addMergedTask(root, sprint, task, popts);
      } catch (e) {
        result.warnings.push(`bridge log not updated: ${(e as Error).message}`);
      }
    return result;
  }

  const guard = { ship: sprint, task, branch };
  const unproven = notWhatWasAccepted(root, task, theirs.out, popts, result);
  if (unproven !== undefined) return await refuse(root, guard, unproven, popts);
  await guardConfig(
    root,
    guard,
    old.out,
    theirs.out,
    `${item.title}\n${item.desc}`,
    o.skipCheck,
    popts,
  );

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
    const files = [...new Set(mergedTree(mt.out).rest)];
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
  const { tree } = mergedTree(mt.out);

  // Make sure a commit can be made even where no identity is configured.
  const env = commitEnv(root);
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
  await guardCheck(root, guard, commit, old.out, o.skipCheck, popts, result, o);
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
  await markDone(root, task, popts, result);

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
        data: {
          ship: sprint,
          task,
          branch,
          from: old.out,
          to: commit,
          commit: theirs.out,
          ...(o.skipCheck !== undefined ? { skip_check: o.skipCheck } : {}),
        },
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
