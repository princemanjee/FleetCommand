// Finished work never waits on the owner (task P4.SS1.SH1.T1). The owner's standing order of 7 Dec: work is
// committed, pushed and merged as soon as it is done, and a decision whose choice is the fixed "Unblock it"
// fallback is answered automatically (T84's rule, `autoApprovable`). A Task in review used to wait for a click
// on the Decisions page even so, and one whose branch was already on main stayed in review on the machine that
// had not landed it. `fleetctl bearings` (which the Decisions page reads, on every machine) now runs
// `settleReviews` on each spacedock first:
//
//   * a Task in review whose work is proven to be in the default branch (task P30.SS1.SH1.T67, src/merged-proof.ts:
//     the commit its agent last reported, its branch here and its branch on origin now are all on it, and the
//     branch once had a commit of its own) is accepted and marked done here, so its done status is written to the
//     shared plan (`updatePlan`) and travels to the other machines like any plan change; one this machine
//     cannot tell about is left in review and named in `unproven` with why;
//   * landing starts only on `fleetctl task accept` (task P30.SS1.SH1.T16): when the charter lands accepted
//     work (`[land] auto`), no other Task in review is accepted or queued here; it is left waiting for that;
//   * where the charter does not, any other Task in review gets its decision held with the fixed fallback
//     options (Unblock it recommended / keep it blocked / drop it); when T84's rule approves that decision it
//     is answered at once and the Task is accepted in the standing order's words. A Task about outward work (publishing, a pull-request merge, a release, sending) is left in review
//     with no decision held: a ready Task is the First Mate's to review (task P10.SS1.SH1.T74, src/auto-unblock.ts).
//     An owner's own answer that was not Unblock it stands.
//   * work that waits for the owner is never accepted (task P4.SS1.SH1.T11, `ownerWait` in src/review-hold-back.ts):
//     a Task whose desc or ticket asks for the owner's sign-off, play, approval or check-in, one with a decision
//     open or answered by the owner, one whose branch carries another unfinished Task's commits, and one whose
//     desc says never land on main. The first is not closed as done even when its branch is on main, until it is
//     accepted. A Task accepted or done is never named as waiting (task P30.SS1.SH1.T99).

import { autoApproveHere } from "./auto-approve-home.ts";
import { NO_BRANCH } from "./branch-head.ts";
import {
  AUTO_WORDS,
  autoApprovable,
  blockedTaskOptions,
  type DecisionFileOptions,
  OLD_AUTO_WORDS,
  UNBLOCK_TEXT,
} from "./decision-files.ts";
import { readRefQuick, symbolicRefQuick } from "./git-refs.ts";
import { runGitHidden } from "./git-run.ts";
import { holdTask } from "./hold.ts";
import { autoLandOn, mergeLineClash } from "./land.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import {
  type MergedProof,
  type MergedProofInput,
  mergedProof,
  type RepoSnapshot,
  repoSnapshot,
} from "./merged-proof.ts";
import { originFresh, readOrigin, readOriginRead } from "./origin-read.ts";
import {
  acceptItem,
  moveItem,
  openHoldsFor,
  type Plan,
  type PlanItem,
  readPlan,
} from "./plan-store.ts";
import {
  type AcceptProof,
  acceptProof,
  doneKind,
  withoutProof,
} from "./proof-cli.ts";
import { retroRefusal } from "./retro-record.ts";
import { ownerGate, ownerWait } from "./review-hold-back.ts";
import { landingGate, WindowProofError } from "./window-proof.ts";

/** The words a Task merged elsewhere is accepted with. */
export const MERGED_WORDS =
  "Accepted automatically: its branch is already merged into the default branch (owner standing order of 7 Dec)";
/** The words a finished Task is accepted with when its fixed-option decision was approved automatically. */
export const REVIEW_WORDS =
  "Accepted automatically: owner standing order of 7 Dec (finished work is merged as soon as it is done)";
/** The question of the decision held on a Task in review. */
export const REVIEW_PROMPT = "Ready for review";

/** Why a finished Task waits where accepted work lands at once. */
export const ACCEPT_WAIT =
  "it lands only on fleetctl task accept, which has not been given";

/** A Task in review that something is not proven of. */
export interface Unproven {
  task: string;
  why: string;
  /**
   * `merge`: its branch looks merged here but is not proven to be (task P30.SS1.SH1.T67); it goes on through the
   * other rules like any Task in review. `proof`: no proof on record shows that it works; it is the First Mate's to
   * look at, never the owner's (task P29.SS2.SH1.T1).
   */
  lacks: Array<"merge" | "proof">;
}

/** The Tasks in `list` with no proof on record: the First Mate's one line. */
export function lackingProof(list: readonly Unproven[]): string[] {
  return list.filter((u) => u.lacks.includes("proof")).map((u) => u.task);
}

/** How long origin may take to answer about the Tasks a sweep is about to close; `fleetctl bearings` waits on it. */
const CLOSE_READ_MS = 10_000;

export interface SettleResult {
  /** Tasks whose work is proven to be on the default branch already: accepted and done. */
  closed: string[];
  /** Tasks whose fixed-option decision was answered automatically and that were accepted. */
  accepted: string[];
  /** Tasks left for the owner (outward work, their sign-off, holds, stacked or integration branches), with why. */
  waiting: Array<{ task: string; why: string }>;
  /** What an accept here said of a proof it could not run again. */
  said: string[];
  /**
   * Tasks something is not proven of, one entry each: left as they are, with why. `merge`: the branch looks merged
   * here but is not proven to be (task P30.SS1.SH1.T67), or was merged and has a commit made after that which is not
   * on the default branch (task P30.SS1.SH1.T89).
   */
  unproven: Unproven[];
  /** When the watcher last read origin's default branch here, ISO; left out when it never did. */
  originRead?: string;
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = runGitHidden(root, args, 15000);
  return { ok: r.code === 0, out: r.out.trim() };
}

// Task P10.SS1.SH1.T237: the watcher runs this for every Task in review on every pass. A ref is read from disk
// (src/git-refs.ts) and git is asked only when the disk cannot say.
function refSha(root: string, ref: string): string | undefined {
  const quick = readRefQuick(root, ref);
  if (quick !== null) return quick;
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok && r.out !== "" ? r.out : undefined;
}

/** The default branch's tips (local and origin's), whichever exist. */
export function defaultTips(root: string): string[] {
  let name: string | undefined;
  const quick = symbolicRefQuick(root, "refs/remotes/origin/HEAD");
  const head =
    quick !== null
      ? { ok: quick !== undefined, out: quick ?? "" }
      : git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out.startsWith("refs/remotes/origin/"))
    name = head.out.slice("refs/remotes/origin/".length);
  const names = name !== undefined ? [name] : ["main", "master"];
  const out: string[] = [];
  for (const n of names)
    for (const ref of [`refs/heads/${n}`, `refs/remotes/origin/${n}`]) {
      const sha = refSha(root, ref);
      if (sha !== undefined && !out.includes(sha)) out.push(sha);
    }
  return out;
}

/**
 * Whether task `id`'s work is proven to be on the default branch (task P30.SS1.SH1.T67, src/merged-proof.ts):
 * every commit known for it (reported, here, on origin now) is on it, and the branch once had a commit of its own.
 */
export function branchMerged(
  root: string,
  id: string,
  input: MergedProofInput = {},
): boolean {
  return mergedProof(root, id, input).merged;
}

/** The Tasks in review that are work (not decisions themselves). */
export function reviewTasks(plan: Plan): PlanItem[] {
  return plan.items.filter(
    (i) => i.level === "task" && i.status === "review" && i.hold === undefined,
  );
}

/** The owner's last answer to a decision on `id`, if any. */
function lastAnswer(plan: Plan, id: string): string | undefined {
  const last = plan.items
    .filter((h) => h.hold?.origin === id && h.hold.answer !== undefined)
    .sort((a, b) =>
      String(b.hold?.answer?.at).localeCompare(String(a.hold?.answer?.at)),
    )[0];
  return last?.hold?.answer?.option;
}

/** The decision held on a Task in review: the fixed fallback, Unblock it recommended. */
export function reviewDecision(t: PlanItem) {
  const options = blockedTaskOptions();
  return {
    prompt: `${REVIEW_PROMPT}: ${t.title}`,
    options,
    reasons: options[0]?.reason ?? "",
  };
}

/** The rule of every accept (`acceptProof`): the Task waits unless its proof held in a second run; what is said is kept. */
async function proofAllows(
  root: string,
  task: string,
  o: DecisionFileOptions,
  out: SettleResult,
  known: { reportedOn?: string; merged?: boolean } = {},
): Promise<AcceptProof> {
  // No accept without its retro, an automatic one either (task P29.SS3.SH1.T2).
  const unready = retroRefusal(readPlan(root, o), task);
  if (unready !== undefined) {
    out.waiting.push({ task, why: unready[0] as string });
    return { ok: false, lines: unready };
  }
  const p = await acceptProof(root, task, {
    platform: o.platform,
    home: o.home,
    ...known,
    out: () => {},
    err: () => {},
    run: false,
  });
  if (p.ok) out.said.push(...p.lines);
  else if (!lackingProof(out.unproven).includes(task))
    out.waiting.push({ task, why: p.lines[0] ?? "its proof does not hold" });
  return p;
}

/** Settle every Task in review of the plan at `root` (see the head of this file). */
export async function settleReviews(
  root: string,
  o: DecisionFileOptions & {
    /** The other machine that holds a Task's done report, when one does (src/reported-elsewhere.ts); the watcher asks. */
    reportedOn?: (task: string) => Promise<string | undefined>;
  } = {},
): Promise<SettleResult> {
  const out: SettleResult = {
    closed: [],
    accepted: [],
    waiting: [],
    said: [],
    unproven: [],
  };
  let plan = readPlan(root, o);
  if (plan === undefined) return out;
  let records: readonly LedgerRecord[] = [];
  try {
    records = readLedger(ledgerPath(root, o)).records;
  } catch {
    // no ledger here: the branches alone say what is known
  }
  let tasks = reviewTasks(plan);
  const bare = withoutProof(
    root,
    tasks.filter((t) => t.accepted === undefined).map((t) => t.id),
    o,
  );
  // From the plan home alone: every machine sees the same Tasks, and the First Mate gets one line for them.
  if (autoApproveHere(o))
    for (const task of bare)
      out.unproven.push({
        task,
        why: "no proof on record shows that it works",
        lacks: ["proof"],
      });
  // The sweep does not ask origin about every Task (task P30.SS1.SH1.T67): the watcher reads it, and what it read
  // says what may be gone by here. With no reading, or an old one, a Task not proven merged is "cannot know".
  const seen = readOriginRead(root);
  const snap = tasks.length > 0 ? repoSnapshot(root) : undefined;
  if (tasks.length > 0 && seen.main !== undefined) out.originRead = seen.main;
  const prove = (
    t: PlanItem,
    origin: { fresh: boolean; unreached?: string },
    at: RepoSnapshot | undefined,
  ) =>
    mergedProof(root, t.id, {
      records,
      since: Date.parse(t.started ?? "") || 0,
      ...origin,
      ...(at === undefined ? {} : { snap: at }),
    });
  const proofs = new Map<string, MergedProof>();
  for (const t of tasks)
    proofs.set(t.id, prove(t, originFresh(seen, t.id), snap));
  // The owner signs it off (or plays it, approves it, checks in on it) even on main (P4.SS1.SH1.T11). Once it is
  // accepted that wait is over: it closes and is not reported (P30.SS1.SH1.T99).
  const gateOf = (t: PlanItem) =>
    t.accepted === undefined ? ownerGate(root, t) : undefined;
  // That reading may be minutes old, and a commit pushed after the merge is not in it (task P30.SS1.SH1.T89): the
  // Tasks about to be closed are read on origin once more, together, and judged on that.
  const held = plan;
  const closing = tasks.filter(
    (t) =>
      proofs.get(t.id)?.merged === true &&
      openHoldsFor(held, t.id).length === 0 &&
      gateOf(t) === undefined,
  );
  /** Tasks that looked merged on the old reading and are not closed on the new one. */
  const kept = new Set<string>();
  if (closing.length > 0 && snap?.hasOrigin !== false) {
    const again = await readOrigin(root, {
      tasks: closing.map((t) => t.id),
      timeoutMs: CLOSE_READ_MS,
      budgetMs: CLOSE_READ_MS,
      record: false,
    });
    const now = repoSnapshot(root);
    // Asking origin takes a moment: a Task moved, or a question put on it, meanwhile is as the plan has it now.
    plan = readPlan(root, o);
    if (plan === undefined) return out;
    tasks = reviewTasks(plan).filter((t) => proofs.has(t.id));
    for (const t of closing) {
      const old = proofs.get(t.id) as MergedProof;
      const proof: MergedProof = again.read.includes(t.id)
        ? prove(t, { fresh: true }, now)
        : {
            merged: false,
            unknown: true,
            origin: "unreachable",
            why: `it looked merged (${old.why}), but origin did not answer when its branch was read once more before closing it`,
          };
      proofs.set(t.id, proof);
      if (!proof.merged) kept.add(t.id);
    }
  }
  for (const t of tasks) {
    // (1) Proven on main (its last reported commit and every known tip, and a commit of its own): done
    // everywhere, whatever else. A machine that cannot tell leaves it and says why (task P30.SS1.SH1.T67), and
    // one merged in part, with a commit after the merge, is named with that commit (task P30.SS1.SH1.T89).
    const proof = proofs.get(t.id) as MergedProof;
    if (
      !proof.merged &&
      (proof.unknown || proof.partly !== undefined || kept.has(t.id))
    ) {
      const known = out.unproven.find((u) => u.task === t.id);
      if (known === undefined)
        out.unproven.push({ task: t.id, why: proof.why, lacks: ["merge"] });
      else {
        known.why = `${proof.why}; ${known.why}`;
        known.lacks.push("merge");
      }
    }
    if (proof.merged) {
      if (openHoldsFor(plan, t.id).length > 0) continue; // a question still open on it is the owner's
      const gate = gateOf(t);
      if (gate !== undefined) {
        out.waiting.push({ task: t.id, why: gate });
        continue;
      }
      // Not among those read again (its question was answered while origin was asked): the next sweep closes it.
      if (!closing.some((c) => c.id === t.id)) continue;
      if (t.accepted === undefined) {
        // Its done report may be on the machine its agent ran on (task P29.SS2.SH1.T1).
        const reportedOn = bare.has(t.id)
          ? await o.reportedOn?.(t.id)
          : undefined;
        const proved = await proofAllows(root, t.id, o, out, {
          reportedOn,
          merged: true,
        });
        if (!proved.ok) continue;
        await acceptItem(root, t.id, MERGED_WORDS, {
          ...o,
          acceptedCommit: proved.commit ?? NO_BRANCH,
        });
      }
      await moveItem(root, t.id, "done", o);
      out.closed.push(t.id);
      out.unproven = out.unproven.filter((u) => u.task !== t.id);
      continue;
    }
    // Only the plan home holds and answers a Task's review decision (task P10.SS1.SH1.T108).
    if (!autoApproveHere(o)) continue;
    // An accepted Task waits for its landing, not for the owner.
    if (t.accepted !== undefined) continue;
    const d = reviewDecision(t);
    // (2) Work that waits for the owner (P4.SS1.SH1.T11): their sign-off, a decision open or answered by them,
    // another Task's unfinished work on its branch, or work that never lands on main. It is reported as waiting,
    // for the First Mate's review queue; no decision is held for it (task P10.SS1.SH1.T74).
    const why = ownerWait({
      root,
      plan,
      task: t,
      bases: defaultTips(root),
      isAutomatic,
    });
    if (why !== undefined) {
      out.waiting.push({ task: t.id, why });
      continue;
    }
    // (2) A FleetView change with no window proof on its head (task P10.SS1.SH1.T235): a done
    // report is not an accept, so nothing is accepted or queued until the proof is recorded.
    const unseen = bare.has(t.id) ? undefined : windowWait(root, t.id);
    if (unseen !== undefined) {
      out.waiting.push({ task: t.id, why: unseen });
      continue;
    }
    const last = lastAnswer(plan, t.id);
    // The owner answered otherwise (keep it, drop it, own words): that stands.
    if (last !== undefined && last !== UNBLOCK_TEXT) continue;
    if (!autoApprovable(d, t.title)) {
      // (2) Outward work is the First Mate's to review; no decision is held for it.
      out.waiting.push({ task: t.id, why: "it is about outward work" });
      continue;
    }
    // (2) With no proof it is in the First Mate's one line (`unproven`), whatever the charter lands.
    if (bare.has(t.id)) continue;
    // (2) Accepting it here would land it: only `fleetctl task accept` does that (P30.SS1.SH1.T16).
    if (autoLandOn(root, o)) {
      const kind = doneKind(root, t.id, o);
      out.waiting.push({
        task: t.id,
        why: kind === undefined ? ACCEPT_WAIT : `${ACCEPT_WAIT}; ${kind}`,
      });
      continue;
    }
    // (2) One that clashes with main or an accepted Task ahead of it waits for that (P30.SS1.SH1.T92).
    const clash = await clashWait(root, t.id, o);
    if (clash !== undefined) {
      out.waiting.push({ task: t.id, why: clash });
      continue;
    }
    const proved = await proofAllows(root, t.id, o, out);
    if (!proved.ok) continue;
    // (2) The fixed fallback with Unblock it recommended: answered at once, recorded as decided.
    if (last === undefined) {
      const held = await holdTask(root, { origin: t.id, ...d }, o);
      if (held.hold?.state !== "answered") continue;
    }
    await acceptItem(root, t.id, REVIEW_WORDS, {
      ...o,
      acceptedCommit: proved.commit ?? NO_BRANCH,
    });
    out.accepted.push(t.id);
  }
  // A sweep over many Tasks takes a while. One accepted or done since the plan was read is not ready for review
  // any more (task P30.SS1.SH1.T99).
  if (out.waiting.length > 0) {
    const now = readPlan(root, o);
    const still = new Set(
      (now === undefined ? [] : reviewTasks(now))
        .filter((t) => t.accepted === undefined)
        .map((t) => t.id),
    );
    out.waiting = out.waiting.filter((w) => still.has(w.task));
  }
  return out;
}

/** Why `task` waits for the merge line, or undefined; a repository git cannot compare holds nothing up. */
async function clashWait(
  root: string,
  task: string,
  o: DecisionFileOptions,
): Promise<string | undefined> {
  try {
    return await mergeLineClash(root, task, o);
  } catch {
    return undefined;
  }
}

/** Why `task` waits for window proof before it can be accepted automatically, or undefined. */
export function windowWait(root: string, task: string): string | undefined {
  try {
    return landingGate(root, task)?.message;
  } catch (e) {
    if (e instanceof WindowProofError)
      return `its window proof could not be checked: ${e.message}`;
    throw e;
  }
}

/** The answer words of an automatic approval (so a reader can tell it from the owner's own). */
export function isAutomatic(words: string | undefined): boolean {
  return (
    words === AUTO_WORDS ||
    words === OLD_AUTO_WORDS ||
    words === REVIEW_WORDS ||
    words === MERGED_WORDS
  );
}
