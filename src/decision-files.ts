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
// The plan stays the gate (a held task cannot be finished); the file is what the machines share. Which side wins:
// a further state wins (open < deferred < answered); at the same state the machine that held the decision keeps
// writing its content (options a model suggested, a docs publish's outcome) and every other machine takes it, so
// two machines never rewrite one file back and forth.
//
// Auto-approve (owner's standing order, 7 Dec): a decision whose one recommended option is the literal
// "Unblock it: carry on with the recommended next step" is answered with it when it is held, inside fleetctl
// (`holdTask`), not by an outside cron job. Never the docs update decision, never anything about publishing,
// merging a pull request, releasing or sending, and never in a repository whose `.fleet-decisions/settings.json`
// says `"auto_approve": false` (`fleetctl hold auto-approve off`).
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
import { stripBom } from "./paths.ts";

/** The folder of decision files at a repository's root; tracked by git, unlike `.fleet/`. */
export const DECISIONS_DIR = ".fleet-decisions";
export const SETTINGS_FILE = "settings.json";
/** The one option that is approved automatically when it is the recommended one. */
export const UNBLOCK_TEXT =
  "Unblock it: carry on with the recommended next step";
export const AUTO_WORDS =
  "Approved automatically: owner standing order (the recommended option is Unblock it)";
/** The prompt of the decision held on a blocked plan task that has none. */
export const BLOCKED_PROMPT = "Blocked in the plan";
/** Outward or publishing work is never approved automatically, whatever is recommended (owner, 7 Dec 20:14). */
const OUTWARD =
  /\b(publish\w*|pull[- ]request|merge\w*|release\w*|deploy\w*|send\w*|post(s|ed|ing)?|email\w*|tweet\w*|announce\w*)\b|\bPRs?\b/i;

/** A decision as its file holds it. */
export interface DecisionRecord {
  id: string;
  /** The task the decision gates. */
  origin: string;
  /** That task's title when the decision was held, for a machine whose plan lacks the task. */
  origin_title: string;
  title: string;
  prompt: string;
  options: StoredOption[];
  multi?: boolean;
  reasons: string;
  state: HoldState;
  until?: string;
  source?: string;
  answer?: Hold["answer"];
  publish?: Hold["publish"];
  /** The machine that held it: the one that keeps writing its content while its state stays the same. */
  held_on: string;
}

export interface DecisionFileOptions extends PlanOptions {
  /** This machine's name (tests); the host name by default. */
  machine?: string;
}

const RANK: Record<HoldState, number> = { open: 0, deferred: 1, answered: 2 };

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
    if (!n.endsWith(".json") || n === SETTINGS_FILE) continue;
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
    reasons: h.reasons,
    state: h.state,
    ...(h.until === undefined ? {} : { until: h.until }),
    ...(h.source === undefined ? {} : { source: h.source }),
    ...(h.answer === undefined ? {} : { answer: h.answer }),
    ...(h.publish === undefined ? {} : { publish: h.publish }),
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
// Settings: auto-approve on (the default) or off for one repository

export function autoApproveOn(root: string): boolean {
  // The test preload sets it, so only a test about auto-approve sees it (it clears the variable).
  if (process.env.FLEETCTL_NO_AUTO_APPROVE) return false;
  try {
    const v = JSON.parse(
      stripBom(readFileSync(join(decisionsDir(root), SETTINGS_FILE), "utf8")),
    ) as { auto_approve?: unknown };
    return v?.auto_approve !== false;
  } catch {
    return true;
  }
}

export function setAutoApprove(root: string, on: boolean): boolean {
  const dir = decisionsDir(root);
  const file = join(dir, SETTINGS_FILE);
  let v: Record<string, unknown> = {};
  try {
    v = JSON.parse(stripBom(readFileSync(file, "utf8"))) as Record<
      string,
      unknown
    >;
  } catch {
    // no settings yet
  }
  if ((v.auto_approve !== false) === on && existsSync(file)) return false;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ ...v, auto_approve: on }, null, 1)}\n`,
  );
  return true;
}

/**
 * Whether a decision is approved automatically: its one recommended option is the literal Unblock it, it is
 * not the docs update decision, and neither its question nor the task it gates is about outward work.
 */
export function autoApprovable(
  hold: Pick<Hold, "options" | "prompt" | "source">,
  originTitle = "",
): boolean {
  const rec = normalizeOptions(hold.options).filter((o) => o.recommended);
  if (rec.length !== 1 || rec[0]?.text !== UNBLOCK_TEXT) return false;
  if (hold.source?.startsWith("docs-publish:")) return false;
  return !OUTWARD.test(hold.prompt) && !OUTWARD.test(originTitle);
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
    reasons: r.reasons,
    state: r.state,
    ...(r.source === undefined ? {} : { source: r.source }),
    ...(r.until === undefined ? {} : { until: r.until }),
    ...(r.answer === undefined ? {} : { answer: r.answer }),
    ...(r.publish === undefined ? {} : { publish: r.publish }),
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
    const write =
      RANK[item.hold.state] > RANK[f.state] ||
      (RANK[item.hold.state] === RANK[f.state] &&
        f.held_on === me &&
        content(f) !== content(mine));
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
    if (RANK[f.state] > RANK[h.state]) take.push(f);
    else if (
      RANK[f.state] === RANK[h.state] &&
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

/** One id on two machines is one decision only when it gates the same task with the same question. */
function sameDecision(f: DecisionRecord, h: Hold): boolean {
  return f.origin === h.origin && f.prompt === h.prompt;
}

/** How often bearings tries again to commit decision files a commit left behind (a hook that failed, a merge). */
const RETRY_MS = 10 * 60_000;

/** Decision files git has not committed, when the last try was long enough ago; the try is noted. */
function pendingCommit(root: string): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  if (!existsSync(decisionsDir(root))) return false;
  const mark = join(root, ".fleet", "decisions-commit-tried");
  try {
    const at = Number(readFileSync(mark, "utf8"));
    if (Date.now() - at < RETRY_MS) return false;
  } catch {
    // never tried
  }
  const st = runGitHidden(root, ["status", "--porcelain", "--", DECISIONS_DIR]);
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
}

/** Commit every change under `.fleet-decisions/` and nothing else. Never on a detached HEAD or mid-merge. */
export function commitDecisions(root: string): CommitResult {
  if (!existsSync(decisionsDir(root)))
    return { committed: false, line: "no decisions to commit" };
  const branch = runGitHidden(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  if (branch.code !== 0)
    return {
      committed: false,
      line: "not committed: the checkout is on no branch (detached HEAD)",
    };
  const add = runGitHidden(root, ["add", "-A", "--", DECISIONS_DIR]);
  if (add.code !== 0)
    return { committed: false, line: `not committed: git add: ${add.err}` };
  const staged = runGitHidden(root, [
    "diff",
    "--cached",
    "--name-only",
    "--",
    DECISIONS_DIR,
  ]);
  const names = staged.out.split(/\r?\n/).filter(Boolean);
  if (names.length === 0)
    return { committed: false, line: "nothing to commit" };
  const ids = names
    .map(
      (n) =>
        n
          .split("/")
          .pop()
          ?.replace(/\.json$/, "") ?? "",
    )
    .filter((n) => n !== "" && n !== "settings");
  const subject =
    ids.length === 0
      ? "Decisions: settings"
      : ids.length <= 3
        ? `Decisions: ${ids.join(", ")}`
        : `Decisions: ${ids.length} recorded`;
  // `--only` commits these paths alone, whatever else is staged; git refuses it during a merge. Another git
  // command holding the index (a second fleetctl committing at the same moment) is waited for, a few times.
  let c = runGitHidden(root, [
    "commit",
    "--only",
    "-m",
    subject,
    "--",
    DECISIONS_DIR,
  ]);
  for (let i = 0; i < 5 && c.code !== 0 && /index\.lock/.test(c.err); i++) {
    Bun.sleepSync(1000);
    c = runGitHidden(root, [
      "commit",
      "--only",
      "-m",
      subject,
      "--",
      DECISIONS_DIR,
    ]);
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
 * Push the checkout's branch to its upstream when every commit the upstream lacks changes decision files only
 * (so nobody's other work is pushed by it) and the push is a fast-forward; else leave it to the normal push.
 */
export function pushDecisions(root: string): CommitResult {
  const up = runGitHidden(root, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  const branch = runGitHidden(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  if (up.code !== 0 || branch.code !== 0)
    return { committed: false, line: "not pushed: the branch has no upstream" };
  const slash = up.out.indexOf("/");
  const remote = up.out.slice(0, slash);
  const target = up.out.slice(slash + 1);
  const ahead = runGitHidden(root, ["rev-list", "@{u}..HEAD"]);
  const commits = ahead.out.split(/\r?\n/).filter(Boolean);
  if (ahead.code !== 0 || commits.length === 0)
    return { committed: false, line: "not pushed: nothing to push" };
  for (const c of commits) {
    const parents = runGitHidden(root, ["rev-list", "--parents", "-n", "1", c])
      .out.split(" ")
      .filter(Boolean);
    const files = runGitHidden(root, [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      c,
    ]).out.split(/\r?\n/);
    if (
      parents.length !== 2 ||
      files.some((f) => f !== "" && !f.startsWith(`${DECISIONS_DIR}/`))
    )
      return {
        committed: false,
        line: `not pushed: ${branch.out} has other unpushed work; the normal push carries the decisions`,
      };
  }
  const p = runGitHidden(
    root,
    ["push", "--quiet", remote, `HEAD:refs/heads/${target}`],
    60_000,
  );
  if (p.code !== 0)
    return {
      committed: false,
      line: `not pushed: ${(p.err || p.out).split(/\r?\n/).slice(-2).join(" ")}`,
    };
  return { committed: true, line: `pushed to ${up.out}` };
}

/**
 * Commit in a detached `fleetctl hold commit`, so a hold or an answer never waits on the repository's hooks.
 * Off when FLEETCTL_NO_DECISION_COMMIT is set (the test preload sets it).
 */
export function commitInBackground(root: string): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  try {
    const entry = join(import.meta.dir, "cli.ts");
    const [program, ...lead] = existsSync(entry)
      ? [process.execPath, entry]
      : [process.execPath];
    const kid = spawn(
      program as string,
      [...lead, "hold", "commit", "--root", root],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    kid.on("error", () => {});
    kid.unref();
    return true;
  } catch {
    return false;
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
