// Decisions travel with the project in git (task P8.SS1.SH1.T84). A decision (a hold and its answer) used to
// live only in `.fleet/ledger/plan.json`, which git never sees, so a decision held on the Mac was answered by a
// call from the PC to the Mac, and each machine's Decisions page showed its own list. Now every decision is also
// a file in the repository, `.fleet-decisions/<id>.json`, committed on the checkout's own branch:
//
//   * holding, answering or deferring writes the file at once (the page reads it), and a background
//     `fleetctl hold commit` commits it locally (the repository's own hooks run, so it never waits on them);
//   * the normal commit, push and merge (`fleetctl sync`) carries it to every other machine;
//   * `fleetctl bearings` (which the page reads) syncs the files and the plan both ways first: a decision held
//     elsewhere is held here too when its task is in this plan, and an answer made elsewhere releases the task
//     here. So the page lists the same decisions on every machine, and an answer is recorded where it is made.
//
// Never in a public repository (task P8.SS1.SH1.T91, src/repo-visibility.ts): there the files stay out of git and
// `fleetctl sync` carries them between the machines over ssh.
//
// The plan stays the gate (a held task cannot be finished); the file is what the machines share. Which side wins:
// a further state wins (open < deferred < answered); at the same state the machine that held the decision keeps
// writing its content (options a model suggested, a docs publish's outcome) and every other machine takes it, so
// two machines never rewrite one file back and forth.
//
// Auto-approve (owner's standing order, 7 Dec): a decision that offers only the generic fallback options, with
// "Unblock it: carry on with the recommended next step" recommended (a blocked task's) or "Yes, go ahead"
// recommended (a hold nobody gave options), is answered with the recommended one when it is held, inside fleetctl
// (`holdTask`), and by the watcher when it was already open (src/auto-unblock.ts, task P10.SS1.SH1.T74). Never a
// decision with real options, a question a document records, the docs update decision, or anything about
// publishing, merging a pull request, releasing or sending (`autoApproveSkip`). The watcher's and bearings'
// passes write only on the plan home (task P10.SS1.SH1.T108, src/auto-approve-home.ts), so two machines never
// approve one decision each.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  fallbackOptions,
  normalizeOptions,
  type StoredOption,
} from "./decision-options.ts";
import { runGitHidden } from "./git-run.ts";
import {
  type HoldLevelFields,
  holdProgress,
  levelFields,
  ownersOnly,
} from "./hold-fields.ts";
import { stripBom } from "./paths.ts";
import { planTextProblem, SHARED_PLAN_REL } from "./plan-share.ts";
import {
  answeringDecision,
  type Hold,
  type HoldState,
  openHoldsFor,
  type Plan,
  type PlanItem,
  type PlanOptions,
  readPlan,
  stampStatus,
  updatePlan,
} from "./plan-store.ts";
import {
  clearUnreadable,
  noteUnreadable,
  UNMERGED_WHY,
  unreadableLine,
} from "./plan-unreadable.ts";
import {
  hasGitHubOrigin,
  keepOutOfGit,
  letIntoGit,
  repoVisibility,
} from "./repo-visibility.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The folder of decision files at a repository's root; tracked by git, unlike `.fleet/`. */
export const DECISIONS_DIR = ".fleet-decisions";
/** The shared plan's folder (task P8.SS1.SH1.T90, src/plan-share.ts): committed and pushed with the decisions. */
export const SHARED_PLAN_DIR = ".fleet-plan";
/** Every folder the background commit carries. */
export const SHARED_DIRS = [DECISIONS_DIR, SHARED_PLAN_DIR] as const;
/** The one option that is approved automatically when it is the recommended one. */
export const UNBLOCK_TEXT =
  "Unblock it: carry on with the recommended next step";
export const AUTO_WORDS =
  "auto-approved: recommended route, owner order 7 Dec 07:45";
/** The words automatic answers were recorded in before task P10.SS1.SH1.T74. */
export const OLD_AUTO_WORDS =
  "Approved automatically: owner standing order (the recommended option is Unblock it)";
/** The prompt of the decision held on a blocked plan task that has none. */
export const BLOCKED_PROMPT = "Blocked in the plan";
/** Outward or publishing work is never approved automatically, whatever is recommended (owner, 7 Dec 20:14). */
const OUTWARD =
  /\b(publish\w*|pull[- ]request|merge\w*|release\w*|deploy\w*|send\w*|post(s|ed|ing)?|email\w*|tweet\w*|announce\w*)\b|\bPRs?\b/i;

/** A decision as its file holds it. */
export interface DecisionRecord extends HoldLevelFields {
  id: string;
  /** The task the decision gates. */
  origin: string;
  /** That task's title when the decision was held, for a machine whose plan lacks the task. */
  origin_title: string;
  title: string;
  prompt: string;
  options: StoredOption[];
  multi?: boolean;
  /** A file without a kind reads as a decision (task P21.SS1.SH1.T2); no file is rewritten for it. */
  kind?: Hold["kind"];
  expires?: string;
  reasons: string;
  state: HoldState;
  until?: string;
  source?: string;
  copyOf?: string;
  answer?: Hold["answer"];
  publish?: Hold["publish"];
  /** The machine that held it: the one that keeps writing its content while its state stays the same. */
  held_on: string;
}

export interface DecisionFileOptions extends PlanOptions {
  /** This machine's name (tests); the host name by default. */
  machine?: string;
}

export const RANK: Record<HoldState, number> = {
  open: 0,
  deferred: 1,
  answered: 2,
};

export function thisMachine(o: DecisionFileOptions = {}): string {
  return o.machine ?? hostname();
}

export function decisionsDir(root: string): string {
  return join(root, DECISIONS_DIR);
}

/** A decision id as a file name: ids are `<task>.D<n>`, safe already; anything else is made safe. */
function fileName(id: string): string {
  return `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

/** The decision files of a repository, by id. A file that does not parse is left out. */
export function readDecisionFiles(root: string): Map<string, DecisionRecord> {
  const out = new Map<string, DecisionRecord>();
  const dir = decisionsDir(root);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    if (!n.endsWith(".json")) continue;
    try {
      const v = JSON.parse(
        stripBom(readFileSync(join(dir, n), "utf8")),
      ) as DecisionRecord;
      if (
        typeof v?.id === "string" &&
        typeof v.origin === "string" &&
        typeof v.prompt === "string" &&
        Array.isArray(v.options) &&
        (v.state === "open" || v.state === "deferred" || v.state === "answered")
      )
        out.set(v.id, v);
    } catch {
      // a file half written by a merge conflict is not a decision; git shows the conflict
    }
  }
  return out;
}

/** The record a hold item becomes; `held_on` stays the one already on file. */
export function recordOf(
  item: PlanItem,
  plan: Plan,
  heldOn: string,
): DecisionRecord {
  const h = item.hold as Hold;
  const origin = plan.items.find((i) => i.id === h.origin);
  return {
    id: item.id,
    origin: h.origin,
    origin_title: origin?.title ?? "",
    title: item.title,
    prompt: h.prompt,
    options: h.options,
    ...(h.multi ? { multi: true } : {}),
    ...(h.kind === undefined || h.kind === "decision" ? {} : { kind: h.kind }),
    ...(h.expires === undefined ? {} : { expires: h.expires }),
    reasons: h.reasons,
    state: h.state,
    ...(h.until === undefined ? {} : { until: h.until }),
    ...(h.source === undefined ? {} : { source: h.source }),
    ...(h.copyOf === undefined ? {} : { copyOf: h.copyOf }),
    ...(h.answer === undefined ? {} : { answer: h.answer }),
    ...(h.publish === undefined ? {} : { publish: h.publish }),
    ...levelFields(h),
    held_on: heldOn,
  };
}

function serialize(r: DecisionRecord): string {
  return `${JSON.stringify(r, null, 1)}\n`;
}

/** What two records say, less who held them and the origin's title (which each plan may word apart). */
function content(r: DecisionRecord): string {
  const { held_on: _h, origin_title: _t, ...rest } = r;
  return JSON.stringify(rest);
}

/** Write a decision's file when its text changes. Returns whether it changed. */
export function writeDecisionFile(root: string, r: DecisionRecord): boolean {
  const dir = decisionsDir(root);
  const file = join(dir, fileName(r.id));
  const text = serialize(r);
  try {
    if (readFileSync(file, "utf8") === text) return false;
  } catch {
    // no file yet
  }
  refuseRealWrite(file, "a real project's decision file");
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  try {
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Auto-approve: the one rule, the same in every repository (no per-repository switch)

/** Off only in tests: the test preload sets it, so only a test about auto-approve sees it (it clears the variable). */
export function autoApproveOn(): boolean {
  return !process.env.FLEETCTL_NO_AUTO_APPROVE;
}

/** The texts of the generic fallback options: a blocked task's three and a bare hold's three. */
const FIXED_TEXTS = new Set(
  [...fallbackOptions("task"), ...fallbackOptions("hold")].map((o) => o.text),
);
const GO_AHEAD = fallbackOptions("hold")[0]?.text;

/** The text of a decision's first recommended option, empty when none is. */
export function recommendedText(options: StoredOption[]): string {
  return normalizeOptions(options).find((o) => o.recommended)?.text ?? "";
}

/**
 * Why a decision is not approved automatically, or undefined when it is. It is approved only when every option
 * is a generic fallback one and the one recommended is Unblock it, or (on a hold nobody gave options, so every
 * option is marked `fallback`) Yes, go ahead; it is not the docs update decision or a question a document
 * records; and neither its question nor the task it gates is about publishing, a pull-request merge or other
 * outward work. A decision with real options waits.
 */
export function autoApproveSkip(
  hold: Pick<Hold, "options" | "prompt" | "source" | "category">,
  originTitle = "",
): string | undefined {
  const all = normalizeOptions(hold.options);
  const rec = all.filter((o) => o.recommended);
  const goAhead =
    rec[0]?.text === GO_AHEAD && all.every((o) => o.fallback === true);
  if (rec.length !== 1 || (rec[0]?.text !== UNBLOCK_TEXT && !goAhead))
    return "the recommended option is not Unblock it";
  if (ownersOnly(hold)) return "only the owner answers it";
  if (all.some((o) => !FIXED_TEXTS.has(o.text))) return "it has real options";
  if (hold.source?.startsWith("docs-publish:"))
    return "it is the docs update decision";
  // A worker's own needs-decision report is held as `fleetctl hold` holds it, so the same rule answers it
  // (task P10.SS1.SH1.T121); any other source is a document that records the question as the owner's.
  if (hold.source !== undefined && !hold.source.startsWith("report:"))
    return "a document records it as the owner's";
  if (OUTWARD.test(hold.prompt) || OUTWARD.test(originTitle))
    return "it is about outward work";
  return undefined;
}

export function autoApprovable(
  hold: Pick<Hold, "options" | "prompt" | "source" | "category">,
  originTitle = "",
): boolean {
  return autoApproveSkip(hold, originTitle) === undefined;
}

// ---------------------------------------------------------------------------
// Sync: files and plan, both ways

export interface SyncResult {
  /** Ids whose file was written. */
  written: string[];
  /** Ids the plan took from a file (held here, or answered elsewhere). */
  applied: string[];
}

/** The plan with the hold item `id` brought to `r` (state, answer and content), and its origin released. */
function applyRecord(plan: Plan, r: DecisionRecord, at: string): Plan {
  const hold: Hold = {
    origin: r.origin,
    prompt: r.prompt,
    options: r.options,
    ...(r.multi ? { multi: true } : {}),
    ...(r.kind === undefined || r.kind === "decision" ? {} : { kind: r.kind }),
    ...(r.expires === undefined ? {} : { expires: r.expires }),
    reasons: r.reasons,
    state: r.state,
    ...(r.source === undefined ? {} : { source: r.source }),
    ...(r.copyOf === undefined ? {} : { copyOf: r.copyOf }),
    ...(r.until === undefined ? {} : { until: r.until }),
    ...(r.answer === undefined ? {} : { answer: r.answer }),
    ...(r.publish === undefined ? {} : { publish: r.publish }),
    ...levelFields(r),
  };
  const had = plan.items.find((i) => i.id === r.id);
  let items: PlanItem[];
  if (had !== undefined)
    items = plan.items.map((i) =>
      i.id === r.id
        ? {
            ...i,
            title: r.title || i.title,
            status: r.state === "answered" ? "done" : i.status,
            hold,
          }
        : i,
    );
  else {
    const origin = plan.items.find((i) => i.id === r.origin) as PlanItem;
    const ref =
      Math.max(
        0,
        ...plan.items.flatMap((i) => (i.ref === undefined ? [] : [i.ref])),
      ) + 1;
    items = [
      ...plan.items,
      {
        id: r.id,
        level: "task",
        parent: origin.parent,
        title: r.title || `Decision: ${r.prompt.slice(0, 77)}`,
        status: r.state === "answered" ? "done" : "blocked",
        desc: r.reasons,
        ref,
        after: [],
        priority: "high",
        hold,
      },
    ];
  }
  if (r.state !== "answered") return { ...plan, items };
  // The answer is what the origin waited for: once no other decision holds it, a blocked origin goes back to work.
  const next = { ...plan, items };
  const origin = items.find((i) => i.id === r.origin);
  if (
    origin === undefined ||
    origin.status !== "blocked" ||
    openHoldsFor(next, origin.id).length > 0
  )
    return next;
  return {
    ...next,
    items: items.map((i) =>
      i.id === origin.id
        ? stampStatus(i, i.started === undefined ? "todo" : "doing", at)
        : i,
    ),
  };
}

/**
 * Bring a repository's decision files and its plan together (see the top of this file). Writes files, updates
 * the plan, and starts a background commit when a file changed. A repository with no plan has nothing to sync.
 */
export async function syncDecisions(
  root: string,
  o: DecisionFileOptions = {},
): Promise<SyncResult> {
  const me = thisMachine(o);
  const result: SyncResult = { written: [], applied: [] };
  const plan = readPlan(root, o);
  if (plan === undefined) return result;
  const files = readDecisionFiles(root);
  // Plan to file: a decision on file that is further along here, or (same state) one this machine held and changed
  // here (a docs publish's outcome, say). A hold from before decisions had files gets one only when it is next
  // held, answered or deferred (`recordDecision`): every machine writing its own copy of the same old ids at once
  // would meet in git as conflicts on the first merge.
  for (const item of plan.items) {
    if (item.hold === undefined) continue;
    const f = files.get(item.id);
    if (f === undefined || !sameDecision(f, item.hold)) continue; // one id, two decisions: leave both
    const mine = recordOf(item, plan, f.held_on);
    const ahead = further(item.hold, f);
    const write =
      ahead > 0 ||
      (ahead === 0 && f.held_on === me && content(f) !== content(mine));
    if (write && writeDecisionFile(root, mine)) {
      result.written.push(item.id);
      files.set(item.id, mine);
    }
  }
  // File to plan: a decision held elsewhere on a task of this plan, one further along elsewhere, or (same state)
  // the content its holder wrote.
  const take: DecisionRecord[] = [];
  for (const f of files.values()) {
    const item = plan.items.find((i) => i.id === f.id);
    if (item === undefined) {
      const origin = plan.items.find((i) => i.id === f.origin);
      if (origin?.level === "task") take.push(f);
      continue;
    }
    const h = item.hold;
    if (h === undefined || !sameDecision(f, h)) continue;
    const ahead = further(f, h);
    if (ahead > 0) take.push(f);
    else if (
      ahead === 0 &&
      f.held_on !== me &&
      content(f) !== content(recordOf(item, plan, f.held_on))
    )
      take.push(f);
  }
  if (take.length > 0) {
    const at = new Date().toISOString();
    const applied = await updatePlan(root, answeringDecision(o), (current) => {
      if (current === undefined) return { plan: undefined, result: [] };
      let p = current;
      const done: string[] = [];
      for (const f of take) {
        const now = p.items.find((i) => i.id === f.id);
        if (now !== undefined && now.hold === undefined) continue;
        if (
          now === undefined &&
          p.items.find((i) => i.id === f.origin)?.level !== "task"
        )
          continue;
        p = applyRecord(p, f, at);
        done.push(f.id);
      }
      return { plan: done.length > 0 ? p : undefined, result: done };
    });
    result.applied.push(...applied);
  }
  if (result.written.length > 0 || pendingCommit(root))
    commitInBackground(root);
  return result;
}

/**
 * Whether `a` is the further copy of a decision: by its state, and while it is not answered by how far it was passed up
 * (task P28.SS5.SH1.T1: a level on any machine passes it up, not only the one that held it). 0 when neither is.
 */
export function further(
  a: Pick<Hold, "state"> & HoldLevelFields,
  b: Pick<Hold, "state"> & HoldLevelFields,
): number {
  return (
    RANK[a.state] - RANK[b.state] ||
    (a.state === "answered" ? 0 : holdProgress(a) - holdProgress(b))
  );
}

/** One id on two machines is one decision only when it gates the same task with the same question. */
export function sameDecision(
  f: DecisionRecord,
  h: Pick<Hold, "origin" | "prompt">,
): boolean {
  return f.origin === h.origin && f.prompt === h.prompt;
}

/** How often bearings tries again to commit decision files a commit left behind (a hook that failed, a merge). */
const RETRY_MS = 10 * 60_000;

/** Decision files git has not committed, when the last try was long enough ago; the try is noted. */
function pendingCommit(root: string): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  const dirs = sharedDirsIn(root);
  if (dirs.length === 0) return false;
  const mark = join(root, ".fleet", "decisions-commit-tried");
  try {
    const at = Number(readFileSync(mark, "utf8"));
    if (Date.now() - at < RETRY_MS) return false;
  } catch {
    // never tried
  }
  const st = runGitHidden(root, ["status", "--porcelain", "--", ...dirs]);
  if (st.code !== 0 || st.out === "") return false;
  try {
    writeFileSync(mark, String(Date.now()));
  } catch {
    // a checkout with no .fleet/ silo: try each time
  }
  return true;
}

/** Write the file of one decision now (after hold, answer, defer or suggest), then commit in the background. */
export async function recordDecision(
  root: string,
  id: string,
  o: DecisionFileOptions = {},
): Promise<boolean> {
  const plan = readPlan(root, o);
  const item = plan?.items.find((i) => i.id === id);
  if (plan === undefined || item?.hold === undefined) return false;
  const f = readDecisionFiles(root).get(id);
  const changed = writeDecisionFile(
    root,
    recordOf(item, plan, f?.held_on ?? thisMachine(o)),
  );
  if (changed) commitInBackground(root);
  return changed;
}

// ---------------------------------------------------------------------------
// Commit: the decision files only, on the checkout's own branch, with the repository's own hooks

export interface CommitResult {
  committed: boolean;
  line: string;
  /** Not committed because a plan or decision file is in conflict or cannot be read (task P30.SS1.SH1.T73). */
  blocked?: true;
}

/**
 * The plan or decision file that must not be added or committed now, and why (task P30.SS1.SH1.T73): one git
 * stopped a merge on, a plan file that cannot be read as a plan, or a changed decision file that is not JSON.
 * `git add` on a file in conflict marks the conflict solved with this side's text; the next commit then drops the
 * other side's Tasks, with nothing said. Undefined when every such file may be committed.
 */
export function sharedFileBlocked(
  root: string,
  dirs: readonly string[] = SHARED_DIRS,
): { file: string; why: string } | undefined {
  const unmerged = runGitHidden(root, ["ls-files", "-u", "--", ...dirs]);
  if (unmerged.code === 0 && unmerged.out !== "") {
    const first = unmerged.out.split(/\r?\n/)[0] as string;
    return { file: first.split("\t").pop() as string, why: UNMERGED_WHY };
  }
  const read = (rel: string): string | undefined => {
    try {
      return stripBom(readFileSync(join(root, rel), "utf8"));
    } catch {
      return undefined;
    }
  };
  // The shared plan, and the copy of it that older builds read and write (src/plan-old.ts).
  if (dirs.includes(SHARED_PLAN_DIR))
    for (const rel of [SHARED_PLAN_REL, `${SHARED_PLAN_DIR}/plan.json`]) {
      const why = planTextProblem(read(rel));
      if (why !== undefined) return { file: rel, why };
    }
  if (dirs.includes(DECISIONS_DIR)) {
    const st = runGitHidden(root, [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      DECISIONS_DIR,
    ]);
    for (const l of st.code === 0 ? st.out.split(/\r?\n/) : []) {
      const rel = l.slice(3).trim().replace(/^"|"$/g, "");
      if (!rel.endsWith(".json")) continue;
      const text = read(rel);
      if (text === undefined || text.trim() === "") continue; // removed, or nothing in it
      try {
        JSON.parse(text);
      } catch (e) {
        return { file: rel, why: `not valid JSON: ${(e as Error).message}` };
      }
    }
  }
  return undefined;
}

/** The shared folders that exist in a checkout. */
function sharedDirsIn(root: string): string[] {
  return SHARED_DIRS.filter((d) => existsSync(join(root, d)));
}

/** The ids of the plan items a commit of the shared plan changes, against the last commit. */
function planChanges(root: string): string[] {
  const file = SHARED_PLAN_REL;
  const ids = (text: string | undefined): Map<string, string> => {
    const out = new Map<string, string>();
    try {
      const v = JSON.parse(stripBom(text ?? "")) as { items?: PlanItem[] };
      for (const i of v.items ?? []) {
        // An Epic, Feature or Sprint whose status only follows its Tasks is not a change of its own (T123).
        if (i.level === "task" || i.level === "item")
          out.set(i.id, JSON.stringify(i));
        else {
          const { status: _s, started: _t, completed: _c, ...rest } = i;
          out.set(i.id, JSON.stringify(rest));
        }
      }
    } catch {
      // no plan there
    }
    return out;
  };
  const head = runGitHidden(root, ["show", `HEAD:${file}`]);
  let now: string | undefined;
  try {
    now = readFileSync(join(root, file), "utf8");
  } catch {
    now = undefined;
  }
  if (head.code !== 0) return ["shared"]; // the first commit of the shared plan
  const a = ids(head.out);
  const b = ids(now);
  const changed: string[] = [];
  for (const [id, v] of b) if (a.get(id) !== v) changed.push(id);
  for (const id of a.keys()) if (!b.has(id)) changed.push(id);
  return changed;
}

/** Commit every change under `.fleet-decisions/` and `.fleet-plan/` and nothing else. Never on a detached HEAD or mid-merge. */
export function commitDecisions(root: string): CommitResult {
  const dirs = sharedDirsIn(root);
  if (dirs.length === 0)
    return { committed: false, line: "no decisions or plan to commit" };
  // Never in a repository that is not private (task P8.SS1.SH1.T91): kept out of git, shared over ssh instead.
  const visibility = repoVisibility(root);
  // No answer from a GitHub origin (no network): it may well be private, so nothing is changed (T92).
  if (visibility === "unknown" && hasGitHubOrigin(root))
    return {
      committed: false,
      line: "skipped: GitHub did not say whether this repository is private; nothing was committed or untracked (tried again at the next change)",
    };
  if (visibility === "private") letIntoGit(root);
  else {
    const did = keepOutOfGit(root, { untrack: visibility === "public" });
    return {
      committed: false,
      line: `kept out of git: this repository is ${visibility === "public" ? "public" : "not known to be private"}, so the plan and decisions are never committed here (fleetctl sync shares them over ssh)${did.length ? `; ${did.join("; ")}` : ""}`,
    };
  }
  const branch = runGitHidden(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  if (branch.code !== 0)
    return {
      committed: false,
      line: "not committed: the checkout is on no branch (detached HEAD)",
    };
  // Never add or commit a plan or decision file in conflict or unreadable (task P30.SS1.SH1.T73): `git add` would
  // mark the conflict solved with this side's text. Both sides stay, and it is recorded for doctor and the First
  // Mate (src/plan-unreadable.ts).
  const stuck = sharedFileBlocked(root, dirs);
  if (stuck !== undefined) {
    const record = { where: "git", file: stuck.file, why: stuck.why };
    noteUnreadable(root, record);
    return {
      committed: false,
      blocked: true,
      line: `not committed: ${unreadableLine({ ...record, at: "" })}`,
    };
  }
  clearUnreadable(root, "git");
  const plan = dirs.includes(SHARED_PLAN_DIR) ? planChanges(root) : [];
  const add = runGitHidden(root, ["add", "-A", "--", ...dirs]);
  if (add.code !== 0)
    return { committed: false, line: `not committed: git add: ${add.err}` };
  const staged = runGitHidden(root, [
    "diff",
    "--cached",
    "--name-only",
    "--",
    ...dirs,
  ]);
  const names = staged.out.split(/\r?\n/).filter(Boolean);
  if (names.length === 0)
    return { committed: false, line: "nothing to commit" };
  const ids = names
    .filter((n) => n.startsWith(`${DECISIONS_DIR}/`))
    .map(
      (n) =>
        n
          .split("/")
          .pop()
          ?.replace(/\.json$/, "") ?? "",
    )
    .filter((n) => n !== "");
  const parts: string[] = [];
  if (names.some((n) => n.startsWith(`${SHARED_PLAN_DIR}/`)))
    parts.push(
      plan.length === 0 || plan[0] === "shared"
        ? "Plan: shared"
        : plan.length <= 3
          ? `Plan: ${plan.join(", ")}`
          : `Plan: ${plan.length} items changed`,
    );
  if (ids.length > 0)
    parts.push(
      ids.length <= 3
        ? `Decisions: ${ids.join(", ")}`
        : `Decisions: ${ids.length} recorded`,
    );
  const subject = parts.join("; ");
  // `--only` commits these paths alone, whatever else is staged; git refuses it during a merge. Another git
  // command holding the index (a second fleetctl committing at the same moment) is waited for, a few times.
  const args = ["commit", "--only", "-m", subject, "--", ...dirs];
  let c = runGitHidden(root, args);
  for (let i = 0; i < 5 && c.code !== 0 && /index\.lock/.test(c.err); i++) {
    Bun.sleepSync(1000);
    c = runGitHidden(root, args);
  }
  if (c.code !== 0)
    return {
      committed: false,
      line: `not committed: ${(c.err || c.out).split(/\r?\n/).slice(-3).join(" ")}`,
    };
  return {
    committed: true,
    line: `committed on ${branch.out}: ${subject}`,
  };
}

/**
 * Commit in a detached `fleetctl hold commit`, so a hold or an answer never waits on the repository's hooks.
 * Off when FLEETCTL_NO_DECISION_COMMIT is set (the test preload sets it).
 */
export function commitInBackground(root: string, delayS = 0): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  try {
    const entry = join(import.meta.dir, "cli.ts");
    const [program, ...lead] = existsSync(entry)
      ? [process.execPath, entry]
      : [process.execPath];
    const kid = spawn(
      program as string,
      [
        ...lead,
        "hold",
        "commit",
        "--root",
        root,
        ...(delayS > 0 ? ["--delay", String(delayS)] : []),
      ],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    kid.on("error", () => {});
    kid.unref();
    return true;
  } catch {
    return false;
  }
}

/** How long a plan change waits before its commit, so a burst of plan writes makes one commit. */
export const PLAN_COMMIT_DELAY_S = 10;

function pendingMark(root: string): string {
  return join(root, ".fleet", "shared-commit-pending");
}

/**
 * Commit the shared plan (and decisions) soon: one detached `fleetctl hold commit --delay` for a burst of plan
 * writes; another is started only when none is waiting (task P8.SS1.SH1.T90).
 */
export function commitSharedSoon(root: string): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  const mark = pendingMark(root);
  try {
    const at = Number(readFileSync(mark, "utf8"));
    if (Date.now() - at < (PLAN_COMMIT_DELAY_S + 50) * 1000) return false;
  } catch {
    // none waiting
  }
  try {
    writeFileSync(mark, String(Date.now()));
  } catch {
    // no silo: start one each time
  }
  return commitInBackground(root, PLAN_COMMIT_DELAY_S);
}

/** The waiting commit is starting: later writes start their own. */
export function clearCommitPending(root: string): void {
  try {
    unlinkSync(pendingMark(root));
  } catch {
    // none
  }
}

/** The decisions on file whose task is not in this plan (held on a machine whose plan has it): listed as they are. */
export function fileOnlyDecisions(
  root: string,
  plan: Plan | undefined,
): DecisionRecord[] {
  const ids = new Set((plan?.items ?? []).map((i) => i.id));
  return [...readDecisionFiles(root).values()].filter((r) => !ids.has(r.id));
}

// ---------------------------------------------------------------------------
// Blocked plan tasks: each gets its decision, so the auto-approve rule reaches it too

/**
 * The blocked tasks of a plan that need a decision held: a task (not itself a decision) that is blocked, has
 * no open decision, and whose last answered decision did not choose to keep it blocked (or anything other
 * than Unblock it), so an owner's "keep it blocked" stands.
 */
export function blockedWithoutDecision(plan: Plan): PlanItem[] {
  return plan.items.filter((i) => {
    if (i.level !== "task" || i.status !== "blocked" || i.hold !== undefined)
      return false;
    if (openHoldsFor(plan, i.id).length > 0) return false;
    const last = plan.items
      .filter((h) => h.hold?.origin === i.id && h.hold.answer !== undefined)
      .sort((a, b) =>
        String(b.hold?.answer?.at).localeCompare(String(a.hold?.answer?.at)),
      )[0];
    return last === undefined || last.hold?.answer?.option === UNBLOCK_TEXT;
  });
}

/** The fixed options a blocked plan task's decision is held with: Unblock it (recommended), keep blocked, drop. */
export function blockedTaskOptions() {
  return fallbackOptions("task");
}
