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
//     accepted. A Task accepted or done is never named as waiting (task P30.SS1.SH1.T99);
//   * before that, every open Task is looked at, whatever its status (task P30.SS1.SH1.T126, `settleCarried`): one tied
//     to a carrier (`fleetctl task lands-with`) closes when the carrier is done and its merge is on the default branch,
//     and one reported done whose whole branch came in with another Task's merge is tied to that Task and closes. The
//     words name the carrier and the merge. An open question, the owner's sign-off, a block, a proof that has not held
//     and work of its own that is not on main or not reported done keep it open. One that only looks finished (a note,
//     a part of its branch) is never closed: it is in `looks`, which the watcher tells the First Mate once.

import { autoApproveHere } from "./auto-approve-home.ts";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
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
  broughtInBy,
  inDefaultBranch,
  type MainLine,
  type MergedProof,
  type MergedProofInput,
  madeAt,
  mainLine,
  mergedProof,
  mergeOfTask,
  partBroughtInBy,
  type RepoSnapshot,
  repoSnapshot,
} from "./merged-proof.ts";
import { originFresh, readOrigin, readOriginRead } from "./origin-read.ts";
import { goneKey, goneRecords } from "./plan-merge.ts";
import { sharedConflicts } from "./plan-share.ts";
import {
  acceptItem,
  closeCarried,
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
  untriedSteps,
  withoutProof,
} from "./proof-cli.ts";
import { proofRecordOf } from "./proof-record.ts";
import { retroRefusal } from "./retro-record.ts";
import { ownerGate, ownerWait } from "./review-hold-back.ts";
import { landingGate, WindowProofError } from "./window-proof.ts";

/** The words a Task merged elsewhere is accepted with. */
export const MERGED_WORDS =
  "Accepted automatically: its branch is already merged into the default branch (owner standing order of 7 Dec)";
/** How the words begin that a Task is accepted with when its work landed inside another Task's merge. */
export const CARRIED_WORDS =
  "Accepted automatically: its work landed inside the merge of";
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
  /** Open Tasks that look finished with no proof of it: never closed, named to the First Mate once each. */
  looks: LooksDone[];
  /** When the watcher last read origin's default branch here, ISO; left out when it never did. */
  originRead?: string;
}

/** An open Task that looks finished and is not closed (task P30.SS1.SH1.T126). */
export interface LooksDone {
  task: string;
  /**
   * `tie`: it is tied to a carrier (`task lands-with`) and something keeps it open. `branch`: its branch is on the
   * default branch, wholly or in part. `note`: a note says its work was done elsewhere.
   */
  kind: "tie" | "branch" | "note";
  why: string;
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

/**
 * The last answer, whoever gave it, to the review question on `id` (`REVIEW_PROMPT`), if any. An answer to another
 * question says nothing about accepting the Task (task P30.SS1.SH1.T123); the owner's is `ownerWait`'s to see.
 */
function lastAnswer(plan: Plan, id: string): string | undefined {
  const last = plan.items
    .filter(
      (h) =>
        h.hold?.origin === id &&
        h.hold.answer !== undefined &&
        h.hold.prompt.startsWith(REVIEW_PROMPT),
    )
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

export interface SettleOptions extends DecisionFileOptions {
  /** The other machine that holds a Task's done report, when one does (src/reported-elsewhere.ts); the watcher asks. */
  reportedOn?: (task: string) => Promise<string | undefined>;
}

const emptyResult = (): SettleResult => ({
  closed: [],
  accepted: [],
  waiting: [],
  said: [],
  unproven: [],
  looks: [],
});

function recordsHere(root: string, o: DecisionFileOptions) {
  try {
    return readLedger(ledgerPath(root, o)).records;
  } catch {
    return []; // no ledger here: the branches and the plan alone say what is known
  }
}

// ---------------------------------------------------------------------------
// Work that landed inside another Task's merge (task P30.SS1.SH1.T126)

/** What this machine's ledger says of a Task's latest run. */
interface Run {
  sent: number;
  report?: { state: string; at: number };
  sha?: string;
  rejected: number;
}

function runsOf(records: readonly LedgerRecord[]): Map<string, Run> {
  const out = new Map<string, Run>();
  const of = (task: string) => {
    let r = out.get(task);
    if (r === undefined) {
      r = { sent: 0, rejected: 0 };
      out.set(task, r);
    }
    return r;
  };
  for (const r of records) {
    const at = Date.parse(r.ts) || 0;
    const task = typeof r.data?.task === "string" ? r.data.task : undefined;
    if (r.kind === "ship.dispatch" && task !== undefined)
      out.set(task, { sent: at, rejected: 0 });
    else if (r.kind === "task.rejected" && task !== undefined)
      of(task).rejected = at;
    else {
      const by =
        r.kind === "berth.push"
          ? task
          : r.kind === "ship.report" && r.actor?.startsWith(BERTH_PREFIX)
            ? r.actor.slice(BERTH_PREFIX.length)
            : undefined;
      if (by === undefined) continue;
      const run = of(by);
      const { sha, state } = r.data ?? {};
      if (typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha))
        run.sha = sha;
      // `resolved` closes a question; it says nothing of the work.
      if (typeof state === "string" && state !== "resolved")
        run.report = { state, at };
    }
  }
  return out;
}

/** The words that say a Task's work was done under another one. A denial or a plan ("will be built in") is none. */
const DONE_ELSEWHERE =
  /(?<!\b(?:not|never|be|to)\s)\b(?:built|done|finished|merged|landed|fixed|shipped|included|covered|replaced|superseded|taken\s+over)\b/gi;
/** Where it was done: each id-like word after one of these. */
const WHERE_DONE =
  /\b(?:in|by|with|on|inside|under|of)\s+(?:the\s+)?([A-Za-z0-9][\w-]*(?:\.[\w-]+)*)/gi;
const COMMITS_ON_MAIN =
  /\b(?:commits?|work|branch|changes?)\s+(?:is|are)\s+(?:already\s+|all\s+)?(?:on|in)\s+main\b/i;

/** The newest note of `t` that says its work was done elsewhere, with the Task it names. */
function elsewhereNote(
  t: PlanItem,
  byId: ReadonlyMap<string, PlanItem>,
): { said: string; by?: PlanItem } | undefined {
  for (const { text } of [...(t.notes ?? [])].reverse()) {
    const said =
      text.length > 160 ? `${text.slice(0, 157).trimEnd()}...` : text;
    for (const m of text.matchAll(DONE_ELSEWHERE)) {
      // The rest of its sentence, a few words of it.
      const rest = text
        .slice(m.index + m[0].length)
        .split(/\.(?:\s|$)|[;\n]/)[0] as string;
      for (const w of rest.slice(0, 80).matchAll(WHERE_DONE)) {
        const by = byId.get(w[1] as string);
        if (by?.level === "task" && by.id !== t.id) return { said, by };
      }
    }
    if (COMMITS_ON_MAIN.test(text)) return { said };
  }
  return undefined;
}

/** One look at the plan, the ledger and the default branch, for every open Task. */
interface Look {
  root: string;
  plan: Plan;
  byId: Map<string, PlanItem>;
  runs: Map<string, Run>;
  records: readonly LedgerRecord[];
  snap?: RepoSnapshot;
  line?: MainLine;
  /** When the Task's status was last set back, ms, on whichever machine (the shared plan's records). */
  setBack: (task: string) => number;
}

function lookAt(
  root: string,
  plan: Plan,
  records: readonly LedgerRecord[],
  runs: Map<string, Run>,
): Look {
  const snap = repoSnapshot(root);
  const line = snap === undefined ? undefined : mainLine(root, snap);
  let gone: ReturnType<typeof goneRecords> | undefined;
  return {
    root,
    plan,
    byId: new Map(plan.items.map((i) => [i.id, i])),
    runs,
    records,
    ...(snap === undefined ? {} : { snap }),
    ...(line === undefined ? {} : { line }),
    setBack: (task) => {
      gone ??= goneRecords(sharedConflicts(root));
      return Date.parse(gone.get(goneKey(task, "status"))?.at ?? "") || 0;
    },
  };
}

const ms = (v: unknown): number =>
  typeof v === "string" ? Date.parse(v) || 0 : 0;

/** When the Task's latest run began, ms: the plan's start or a dispatch, here or on another machine. */
const runStart = (l: Look, t: PlanItem): number =>
  Math.max(ms(t.started), ms(t.detail?.started), l.runs.get(t.id)?.sent ?? 0);

/** Whether the Task's agent reported this run done, here or on another machine, and nothing took that back since. */
function reportedDone(l: Look, t: PlanItem): boolean {
  const from = runStart(l, t);
  const run = l.runs.get(t.id);
  const here = run?.report;
  const there = ms(proofRecordOf(t)?.at);
  let at = 0;
  if (here !== undefined && here.at >= from && here.at >= there)
    at = here.state === "done" ? here.at : 0;
  else if (there >= from) at = there;
  return at > 0 && (run?.rejected ?? 0) <= at && l.setBack(t.id) <= at;
}

/** Every commit known to be the tip of the Task's work: reported in this run, its branch here and on origin. */
function tipsOf(l: Look, t: PlanItem): string[] {
  const name = `${BERTH_BRANCH_PREFIX}${t.id}`;
  return [
    ...new Set(
      [
        l.runs.get(t.id)?.sha,
        l.snap?.refs.get(`refs/heads/${name}`),
        l.snap?.refs.get(`refs/remotes/origin/${name}`),
      ].filter((x): x is string => x !== undefined),
    ),
  ];
}

const onDefault = (l: Look, sha: string): boolean =>
  l.snap !== undefined && inDefaultBranch(l.root, l.snap, sha);

/** The merge that brought a done Task's work onto the default branch: its own, or its carrier's. */
function mergeOf(
  l: Look,
  t: PlanItem,
  seen = new Set<string>(),
): string | undefined {
  if (l.line === undefined || t.status !== "done" || seen.has(t.id))
    return undefined;
  seen.add(t.id);
  const from = ms(t.started);
  const own = mergeOfTask(l.line, t.id, from);
  if (own !== undefined) return own;
  // What its landing recorded: a fast-forward leaves no merge in the commits.
  const kept = t.detail?.merge_commit;
  if (
    typeof kept === "string" &&
    /^[0-9a-f]{40,64}$/.test(kept) &&
    onDefault(l, kept) &&
    (madeAt(l.root, kept) ?? 0) + 999 >= from
  )
    return kept;
  const by = t.lands_with === undefined ? undefined : l.byId.get(t.lands_with);
  return by === undefined ? undefined : mergeOf(l, by, seen);
}

type Verdict =
  /** Its work landed inside `carrier`'s merge; `tied`: the plan says so. */
  | { close: "carried"; carrier: string; merge: string; tied: boolean }
  /** Its own branch is merged, whatever the plan says of its status. */
  | { close: "own" }
  /** It is named; `again`: origin is read first, since this machine's copy may only be old. */
  | { look: LooksDone; again?: true };

/** What is known of the open Task `t`: whether it closes, or only looks finished. Undefined: neither. */
function judge(l: Look, t: PlanItem): Verdict | undefined {
  // A question still open on it is the owner's.
  if (openHoldsFor(l.plan, t.id).length > 0) return undefined;
  const look = (kind: LooksDone["kind"], why: string, again = false) => ({
    look: { task: t.id, kind, why },
    ...(again ? { again: true as const } : {}),
  });
  const name = l.snap?.name ?? "main";
  const tips = tipsOf(l, t);
  const missing = tips.find((s) => !onDefault(l, s));
  const blocked =
    t.status === "blocked"
      ? `it is blocked${t.blocked_reason === undefined ? "" : ` (${t.blocked_reason})`}`
      : undefined;
  const gate = () =>
    t.accepted === undefined ? ownerGate(l.root, t) : undefined;

  if (t.lands_with !== undefined) {
    const by = l.byId.get(t.lands_with);
    if (by === undefined)
      return look(
        "tie",
        `it lands with ${t.lands_with}, which is not in the plan`,
      );
    if (by.status === "done") {
      const merge = mergeOf(l, by);
      const said = `it lands with ${by.id}, which is done, but`;
      if (merge === undefined)
        return look("tie", `${said} no merge of ${by.id} is on ${name}`, true);
      if (missing !== undefined)
        return look(
          "tie",
          `${said} its own branch is at ${missing.slice(0, 8)}, which is not on ${name}`,
          true,
        );
      const held = blocked ?? gate();
      if (held !== undefined) return look("tie", `${said} ${held}`);
      const ran =
        (l.runs.get(t.id)?.sent ?? 0) > 0 ||
        l.runs.get(t.id)?.report !== undefined ||
        t.detail?.worktree !== undefined ||
        t.detail?.branch !== undefined;
      if (t.status === "doing" && ran && !reportedDone(l, t))
        return look(
          "tie",
          `${said} an agent was started on it and has not reported it done`,
        );
      return { close: "carried", carrier: by.id, merge, tied: true };
    }
    // Its carrier is not finished: nothing to say yet, unless its work came in another way (below).
  }

  const from = runStart(l, t);
  // A Task in review is judged by `settleReviews` itself, and named there.
  const review = t.status === "review";
  const done = review || reportedDone(l, t);
  if (l.line !== undefined && tips.length > 0 && from > 0) {
    if (missing === undefined) {
      // Its own merge is found by its name alone; only another Task's has to be looked for commit by commit.
      const own = mergeOfTask(l.line, t.id, from);
      const ins = (own === undefined ? tips : [])
        .map((s) => ({
          s,
          by: broughtInBy(l.root, l.line as MainLine, s),
        }))
        .filter(
          (x) => x.by !== undefined && (madeAt(l.root, x.s) ?? 0) + 999 >= from,
        )
        .sort((a, b) => (b.by?.at ?? 0) - (a.by?.at ?? 0));
      const by =
        own === undefined ? ins[0]?.by : { merge: own, at: 0, task: t.id };
      const carrier =
        by?.task === undefined || by.task === t.id
          ? undefined
          : l.byId.get(by.task);
      if (done && by !== undefined && carrier !== undefined) {
        if (carrier.status !== "done") return undefined;
        const held = blocked ?? gate();
        if (held === undefined)
          return {
            close: "carried",
            carrier: carrier.id,
            merge: by.merge,
            tied: false,
          };
        if (!review)
          return look(
            "branch",
            `it was reported done and its branch is on ${name}, merged with ${carrier.id}, but ${held}`,
          );
      }
      if (!done && by !== undefined)
        return look(
          "branch",
          `its whole branch is on ${name} (${by.task === undefined ? "" : `merged with ${by.task} in `}${by.merge.slice(0, 8)}), but no done report of it stands`,
        );
    }
    if (done && !review) {
      const proof = mergedProof(l.root, t.id, {
        records: l.records,
        since: ms(t.started),
        fresh: true,
        ...(l.snap === undefined ? {} : { snap: l.snap }),
      });
      if (proof.merged) {
        const held = blocked ?? gate();
        return held === undefined
          ? { close: "own" }
          : look(
              "branch",
              `it was reported done and its branch is on ${name}, but ${held}`,
            );
      }
    }
    if (missing !== undefined && !review) {
      const part = partBroughtInBy(l.root, l.line, missing, from);
      if (part !== undefined)
        return look(
          "branch",
          `part of its branch is on ${name} (${part.task === undefined ? "" : `merged with ${part.task} in `}${part.merge.slice(0, 8)}), but ${missing.slice(0, 8)} is not`,
        );
    }
  }
  if (t.lands_with !== undefined) return undefined; // it closes with its carrier
  const note = elsewhereNote(t, l.byId);
  if (note === undefined) return undefined;
  const by = note.by;
  return look(
    "note",
    `its note says "${note.said}", which is no proof${by === undefined ? "" : `; ${by.id} is ${by.status}. If that is so: fleetctl task lands-with ${t.id} ${by.id}`}`,
  );
}

/** The open Tasks that are work (not decisions). */
const openTasks = (plan: Plan): PlanItem[] =>
  plan.items.filter(
    (i) => i.level === "task" && i.status !== "done" && i.hold === undefined,
  );

/** Why a rider with no report of its own may not close: a try-it step of it has no pass by another agent. */
function untriedWhy(
  root: string,
  task: string,
  o: DecisionFileOptions,
): string | undefined {
  const untried = untriedSteps(root, task, o);
  if (untried === undefined || untried.steps.length === 0) return undefined;
  const { steps } = untried;
  return `no other agent has passed try-it ${steps.length === 1 ? "step" : "steps"} ${steps.join(", ")} of it (fleetctl proof tried ${task})`;
}

/** One pass over every open Task; the Tasks it closed. */
async function carriedPass(
  root: string,
  o: SettleOptions,
  out: SettleResult,
  records: readonly LedgerRecord[],
  runs: Map<string, Run>,
): Promise<string[]> {
  const first = readPlan(root, o);
  if (first === undefined || openTasks(first).length === 0) return [];
  let l = lookAt(root, first, records, runs);
  const verdicts = new Map<string, Verdict>();
  for (const t of openTasks(first)) {
    const v = judge(l, t);
    if (v !== undefined) verdicts.set(t.id, v);
  }
  // What is here may be old: a commit pushed after the merge, or the merge itself, is on origin first. Those about to
  // close, and those only a newer reading can settle, are read there once, together, and judged again.
  const ask = [...verdicts]
    .filter(([, v]) => "close" in v || v.again === true)
    .map(([id]) => id);
  if (ask.length > 0 && l.snap?.hasOrigin === true) {
    const { read } = await readOrigin(root, {
      tasks: ask,
      timeoutMs: CLOSE_READ_MS,
      budgetMs: CLOSE_READ_MS,
      record: false,
    });
    const plan = readPlan(root, o);
    if (plan === undefined) return [];
    l = lookAt(root, plan, records, runs);
    for (const id of ask) {
      const was = verdicts.get(id) as Verdict;
      verdicts.delete(id);
      const t = l.byId.get(id);
      if (t === undefined || t.status === "done") continue;
      if (read.includes(id)) {
        const v = judge(l, t);
        if (v !== undefined) verdicts.set(id, v);
      } else if ("close" in was && !out.unproven.some((u) => u.task === id))
        out.unproven.push({
          task: id,
          why: "its work looks merged, but origin did not answer when its branch was read once more before closing it",
          lacks: ["merge"],
        });
    }
  }

  const closed: string[] = [];
  out.looks = [];
  for (const [id, v] of verdicts) {
    if ("look" in v) {
      out.looks.push(v.look);
      continue;
    }
    const t = l.byId.get(id) as PlanItem;
    const kind = v.close === "carried" && v.tied ? "tie" : "branch";
    // Its own try-it steps and retro, as for any accept. One the plan ties, never reported done itself, has no proof
    // of its own: its carrier's stands for it.
    let commit: string | undefined;
    if (t.accepted === undefined) {
      let why: string | undefined;
      if (kind === "tie" && !reportedDone(l, t))
        why = retroRefusal(l.plan, id)?.[0] ?? untriedWhy(l.root, id, o);
      else {
        const told = emptyResult();
        const reportedOn = withoutProof(root, [id], o).has(id)
          ? await o.reportedOn?.(id)
          : undefined;
        const p = await proofAllows(root, id, o, told, {
          reportedOn,
          merged: true,
        });
        if (p.ok) {
          commit = p.commit;
          out.said.push(...told.said);
        } else why = told.waiting[0]?.why ?? "its proof does not hold";
      }
      if (why !== undefined) {
        // A Task in review is named by `settleReviews` for this.
        if (kind === "tie" || t.status !== "review")
          out.looks.push({
            task: id,
            kind,
            why:
              v.close === "carried"
                ? `its work landed with ${v.carrier}, but ${why}`
                : `it was reported done and its branch is merged, but ${why}`,
          });
        continue;
      }
    }
    const acceptedCommit = commit ?? tipsOf(l, t)[0] ?? NO_BRANCH;
    if (v.close === "carried") {
      const words = `${CARRIED_WORDS} ${v.carrier}, whose merge into ${l.snap?.name ?? "main"} is ${v.merge.slice(0, 12)}`;
      const r = await closeCarried(root, t, v.carrier, words, {
        ...o,
        acceptedCommit,
        replaces: isAutomatic,
      });
      if (r !== undefined) closed.push(id);
    } else {
      if (t.accepted === undefined)
        await acceptItem(root, id, MERGED_WORDS, { ...o, acceptedCommit });
      await moveItem(root, id, "done", o);
      closed.push(id);
    }
  }
  // From the plan home alone: every machine sees the same Tasks, and the First Mate gets one line for each.
  if (!autoApproveHere(o)) out.looks = [];
  return closed;
}

async function closeCarriedInto(
  root: string,
  o: SettleOptions,
  out: SettleResult,
  records: readonly LedgerRecord[],
): Promise<void> {
  const runs = runsOf(records);
  // One that closes may carry others in turn.
  for (;;) {
    const closed = await carriedPass(root, o, out, records, runs);
    out.closed.push(...closed);
    if (closed.length === 0) return;
  }
}

/**
 * Close every open Task whose work landed inside another Task's merge, or whose own branch is merged whatever its
 * status, and name the ones that only look finished (see the head of this file). Nothing is merged or landed here.
 */
export async function settleCarried(
  root: string,
  o: SettleOptions = {},
): Promise<SettleResult> {
  const out = emptyResult();
  await closeCarriedInto(root, o, out, recordsHere(root, o));
  return out;
}

/** Settle every Task in review of the plan at `root`, and every open one that landed (see the head of this file). */
export async function settleReviews(
  root: string,
  o: SettleOptions = {},
): Promise<SettleResult> {
  const out = emptyResult();
  if (readPlan(root, o) === undefined) return out;
  const records = recordsHere(root, o);
  await closeCarriedInto(root, o, out, records);
  const before = out.closed.length;
  await settleInReview(root, o, out, records);
  // A Task closed just now may carry others.
  if (out.closed.length > before) await closeCarriedInto(root, o, out, records);
  return out;
}

async function settleInReview(
  root: string,
  o: SettleOptions,
  out: SettleResult,
  records: readonly LedgerRecord[],
): Promise<SettleResult> {
  let plan = readPlan(root, o);
  if (plan === undefined) return out;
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
    words === MERGED_WORDS ||
    words?.startsWith(`${CARRIED_WORDS} `) === true
  );
}
