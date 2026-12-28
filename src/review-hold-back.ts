// Work that waits for the owner is never accepted automatically (task P4.SS1.SH1.T11). On 10 Dec `settleReviews`
// accepted GambitFighters' Queen in the words of the 7 Dec standing order and queued it for landing, though its
// Task said "the owner signs off" and its ticket asked for the owner's dated sign-off. `ownerWait` says why a
// Task in review is left for the owner, or nothing when the standing order may settle it:
//
//   * its desc, or the ticket it names, asks for the owner's sign-off, play, approval or check-in;
//   * a decision on it is open, or was answered by the owner (not by the standing order or a level below);
//   * its branch carries commits of another Task that is not done (a stacked branch lands that work too);
//   * its desc says never land on main (integration-branch work).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { RANKS } from "./chain.ts";
import { runGitHidden } from "./git-run.ts";
import { ownersOnly } from "./hold-fields.ts";
import type { Hold, Plan, PlanItem } from "./plan-store.ts";

/** Words that ask for the owner's own sign-off, play, approval or check-in. */
const OWNER_GATE = [
  /\bowner(?:['’]s)?\s+(?:(?:has|must|will|to|should|needs? to)\s+)?(?:sign(?:s|ed)?[\s-]?offs?|signs?\s+(?:it\s+)?off|signed\s+(?:it\s+)?off|sign(?:ing)?\s+(?:it\s+)?off|plays?|played|playtests?|play[\s-]?tests?|approves?|approved|approval|check(?:s|ed)?[\s-]?ins?|checks?\s+in)\b/i,
  /\b(?:sign[\s-]?off|approval|check[\s-]?in|play[\s-]?test)\s+(?:by|from|of)\s+the\s+owner\b/i,
  /\bowner[\s-]+(?:sign[\s-]?off|approval|check[\s-]?in|playtest)\b/i,
  // "the owner has seen the clip and signs off": the owner's sign-off later in the same sentence.
  /\bowner\b[^.;\n]{0,60}?\b(?:signs?|signed)\s+(?:it\s+|them\s+)?off\b/i,
];

/** Words that keep the work off the default branch (integration-branch work). */
const NEVER_MAIN =
  /\b(?:never|not|do\s+not|don['’]t|must\s+not|mustn['’]t|nothing)\s+(?:to\s+)?(?:be\s+)?(?:land(?:s|ed|ing)?|merg(?:e|es|ed|ing)|push(?:es|ed|ing)?)\s+(?:it\s+|this\s+|them\s+)?(?:on|onto|into|to|in)\s+(?:main|master|the\s+default\s+branch)\b/i;

/** The first owner-gate phrase in `text`, if any. */
export function ownerGatePhrase(text: string): string | undefined {
  for (const re of OWNER_GATE) {
    const m = re.exec(text);
    if (m !== null) return m[0];
  }
  return undefined;
}

/** Whether `text` says the work must never land on the default branch. */
export function saysNeverMain(text: string): boolean {
  return NEVER_MAIN.test(text);
}

function inside(root: string, p: string): boolean {
  const r = relative(resolve(root), resolve(p));
  return r !== "" && !r.startsWith("..") && !r.startsWith(sep);
}

function readText(p: string): string | undefined {
  try {
    return statSync(p).isFile() ? readFileSync(p, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

const WORD = /[a-z]{3,}/g;

/**
 * A ticket's path in the repo (docs/agents/issue-tracker.md): a numbered file in a feature's `issues` folder, or
 * in an `issues-<name>` one. CHANGELOG.md, a spec or a doc holds words about many Tasks and is no Task's ticket
 * (task P30.SS1.SH1.T99).
 */
const TICKET = /^\.scratch\/[^/]+\/issues(?:-[^/]+)?\/\d+-[^/]+\.md$/i;

const slashed = (p: string) => p.replace(/\\/g, "/");

/**
 * The ticket files task `t` names, from the repo at `root`: paths of tickets (`TICKET`) in its title or desc,
 * and the issue numbered like the Task ("14: The Queen", "ticket 14" in its title or desc) under
 * `.scratch/<feature>/issues/`. When several features have that number, the one whose file name shares most
 * words with the Task is taken; when none shares a word, all of them are (reading one too many only leaves the
 * work for the owner).
 */
export function ticketFiles(root: string, t: PlanItem): string[] {
  const out = new Set<string>();
  const own = `${t.title}\n${t.desc}`;
  for (const m of own.matchAll(/[-\w./\\]+\.md\b/g)) {
    const p = join(root, slashed(m[0]));
    if (
      inside(root, p) &&
      TICKET.test(slashed(relative(root, p))) &&
      existsSync(p)
    )
      out.add(p);
  }
  const numbers = new Set<number>();
  const lead = /^\s*(\d{1,3})\s*[:.]/.exec(t.title);
  if (lead?.[1] !== undefined) numbers.add(Number(lead[1]));
  // Only the Task's own words: a Ship named for a ticket holds parts of it that are not each signed off.
  for (const m of own.matchAll(/\b(?:ticket|issue)s?\s+#?(\d{1,3})\b/gi))
    numbers.add(Number(m[1]));
  if (numbers.size === 0) return [...out];
  const scratch = join(root, ".scratch");
  let features: string[] = [];
  try {
    features = readdirSync(scratch);
  } catch {
    return [...out];
  }
  const words = new Set(own.toLowerCase().match(WORD) ?? []);
  for (const n of numbers) {
    const found: Array<{ path: string; score: number }> = [];
    for (const f of features) {
      const dir = join(scratch, f, "issues");
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const m = /^(\d+)-(.*)\.md$/i.exec(name);
        if (m === null || Number(m[1]) !== n) continue;
        const slug = (m[2] ?? "").toLowerCase().match(WORD) ?? [];
        found.push({
          path: join(dir, name),
          score: slug.filter((w) => words.has(w)).length,
        });
      }
    }
    const best = Math.max(0, ...found.map((x) => x.score));
    for (const x of found) if (x.score === best) out.add(x.path);
  }
  return [...out];
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = runGitHidden(root, args, 15000);
  return { ok: r.code === 0, out: r.out.trim() };
}

function refSha(root: string, ref: string): string | undefined {
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok && r.out !== "" ? r.out : undefined;
}

/** The tips of task `id`'s branch (local and origin's), whichever exist. */
export function branchTips(root: string, id: string): string[] {
  const branch = `${BERTH_BRANCH_PREFIX}${id}`;
  return [
    refSha(root, `refs/heads/${branch}`),
    refSha(root, `refs/remotes/origin/${branch}`),
  ].filter((x): x is string => x !== undefined);
}

/** Whether `other` is `id` itself, one of its parts (`<id>.TG3`) or one of its parents. */
function related(id: string, other: string): boolean {
  return (
    other === id || other.startsWith(`${id}.`) || id.startsWith(`${other}.`)
  );
}

const TASK_ID = /\b[A-Z]+\d+(?:\.[A-Z]+\d+)+\b/g;

/**
 * Another Task that is not done whose work rides on task `t`'s branch: its id is in a commit message the default
 * branch does not have, or its own branch's tip is in `t`'s branch but not in the default branch. Landing `t`
 * would land that work too, unreviewed.
 */
export function stackedOn(
  root: string,
  plan: Plan,
  t: PlanItem,
  bases: string[],
): string | undefined {
  if (bases.length === 0) return undefined;
  // Every branch in one listing (task P30.SS1.SH1.T90): two questions for each open Task took seconds on Windows.
  // A listing that fails is never read as "no branch": git is then asked for each one, as before.
  const listed = listBranches(root, []);
  const tipsOf = (id: string): string[] => {
    if (listed === undefined) return branchTips(root, id);
    const branch = `${BERTH_BRANCH_PREFIX}${id}`;
    return [
      listed.get(`refs/heads/${branch}`),
      listed.get(`refs/remotes/origin/${branch}`),
    ].filter((x): x is string => x !== undefined);
  };
  const tips = tipsOf(t.id);
  if (tips.length === 0) return undefined;
  const open = new Map(
    plan.items
      .filter(
        (i) =>
          i.level === "task" &&
          i.hold === undefined &&
          i.status !== "done" &&
          !related(t.id, i.id),
      )
      .map((i) => [i.id, i]),
  );
  const notBase = bases.map((b) => `^${b}`);
  const log = git(root, ["log", "--format=%B", ...tips, ...notBase]);
  if (log.ok)
    for (const m of log.out.matchAll(TASK_ID)) if (open.has(m[0])) return m[0];
  // The branches whose tip is in `t`'s branch and in no default branch.
  const carried =
    listed === undefined
      ? undefined
      : listBranches(root, [
          ...tips.map((tip) => `--merged=${tip}`),
          ...bases.map((b) => `--no-merged=${b}`),
        ]);
  for (const id of open.keys()) {
    const branch = `${BERTH_BRANCH_PREFIX}${id}`;
    if (carried !== undefined) {
      if (
        carried.has(`refs/heads/${branch}`) ||
        carried.has(`refs/remotes/origin/${branch}`)
      )
        return id;
      continue;
    }
    for (const other of tipsOf(id)) {
      if (bases.some((b) => isAncestor(root, other, b))) continue;
      if (tips.some((tip) => isAncestor(root, other, tip))) return id;
    }
  }
  return undefined;
}

/** The Task branches, local and origin's, that pass `filters`, with their tips; undefined when git cannot say. */
function listBranches(
  root: string,
  filters: string[],
): Map<string, string> | undefined {
  const r = git(root, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...filters,
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ]);
  if (!r.ok) return undefined;
  return new Map(
    r.out
      .split(/\r?\n/)
      .filter((line) => line !== "")
      .map((line) => {
        const [sha = "", ref = ""] = line.split(" ");
        return [ref, sha];
      }),
  );
}

function isAncestor(root: string, a: string, b: string): boolean {
  return git(root, ["merge-base", "--is-ancestor", a, b]).ok;
}

/** Whether `words` were written by the standing order rather than the owner. */
export type IsAutomatic = (words: string | undefined) => boolean;

export interface OwnerWaitInput {
  root: string;
  plan: Plan;
  task: PlanItem;
  /** The default branch's tips; with none, stacked branches are not looked for. */
  bases: string[];
  isAutomatic: IsAutomatic;
}

/** Why task `t` waits for the owner's sign-off, play, approval or check-in (its desc or ticket asks for it). */
export function ownerGate(root: string, t: PlanItem): string | undefined {
  const phrase = ownerGatePhrase(`${t.title}\n${t.desc}`);
  if (phrase !== undefined) return `its task says "${tidy(phrase)}"`;
  for (const f of ticketFiles(root, t)) {
    const text = readText(f);
    const p = text === undefined ? undefined : ownerGatePhrase(text);
    if (p !== undefined) return `its ticket ${basename(f)} says "${tidy(p)}"`;
  }
  return undefined;
}

/** Why task `task` is left for the owner, or undefined when the standing order may settle it. */
export function ownerWait(o: OwnerWaitInput): string | undefined {
  const { root, plan, task: t } = o;
  const gate = ownerGate(root, t);
  if (gate !== undefined) return gate;
  const holds = plan.items.filter((i) => i.hold?.origin === t.id);
  if (holds.some((h) => h.hold?.state !== "answered"))
    return "a decision on it is open";
  const answered = holds
    .map((h) => h.hold as Hold)
    .filter((h) => h.answer !== undefined && !o.isAutomatic(h.answer.words));
  if (answered.some((h) => ownersWord(plan, h)))
    return "the owner answered a decision on it";
  if (answered.some((h) => ownersOnly(h)))
    return "a decision on it that only the owner answers was answered by another";
  // A level below holds nothing back; where something else does, it is named.
  const levels = [...new Set(answered.map(levelName))];
  const said =
    levels.length === 0
      ? ""
      : `; ${levels.join(" and ")} answered a decision on it`;
  if (saysNeverMain(t.desc)) return `it never lands on main${said}`;
  const other = stackedOn(root, plan, t, o.bases);
  if (other !== undefined)
    return `its branch carries ${other}, which is not done${said}`;
  return undefined;
}

/**
 * Whether an answered hold carries the owner's own word: by them, from before `by` was recorded, or their words
 * recorded by another (`quoted`). A copy (`copyOf`) is signed by the First Mate, so its original says whose it is;
 * with the original not here, it is taken for the owner's. A proof window's answer is no level's, so it counts too.
 */
function ownersWord(plan: Plan, h: Hold): boolean {
  if (h.answer?.by !== "first-mate" || h.answer.quoted === true) return true;
  if (h.copyOf === undefined) return false;
  const from = plan.items.find((i) => i.id === h.copyOf)?.hold;
  return from?.answer === undefined || ownersWord(plan, from);
}

/** The level below the owner that answered: the one that held the question, else the First Mate. */
function levelName(h: Hold): string {
  const at = h.with;
  return at === undefined || at === "owner" || at === "orchestrator"
    ? "the First Mate"
    : `the ${RANKS[at].title}`;
}

function tidy(phrase: string): string {
  return phrase.replace(/\s+/g, " ").trim();
}
