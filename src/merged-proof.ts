// Proof that a Task's work is on the default branch (task P30.SS1.SH1.T67). On 25 Dec 2026 P28.SS1.SH1.T1 was
// set done as "already merged" 24 s after its agent reported, while its commit was on no main: the ROG had only
// an old `origin/fleet/cmd/<task>` from dispatch time, which was main itself, and one tip that main contains was
// taken as a merge. A false done starts the Tasks that wait on it. A Task now counts as merged only when
//
//   * every commit known for it is on the default branch: the commit its agent last reported or pushed (the
//     `ship.report` and `berth.push` records of this machine's ledger since its latest dispatch), its branch
//     here, and its branch on origin as origin has it now (asked with `git ls-remote`, then fetched; the
//     remote-tracking name left from dispatch time is never read as origin's branch). "On" is: the commit is in
//     the default branch (a merge commit or a fast-forward), or merging it would change nothing (a squash);
//   * and, since the Task was last started (its latest dispatch here, the plan's `started`, which a reopened
//     Task gets anew), the branch had a commit of its own that holds a change. One of: commits the default
//     branch lacks, made since then, that change files and change more than the branch did before (the squash
//     case); a merge commit of the branch on the default branch made since then whose merged side holds a
//     change; here, a `ship.merge` record that moved the default branch to other files, or a `ship.report`
//     from a branch that changed files (`changed`), at a commit the tip holds.
//
// What is no proof: a merge from before the last start (the Task was merged, then started again with nothing
// new), a commit message that names the Task (another Task's may), an empty commit, a commit and its revert.
// A fast-forward leaves nothing in the commits to tell it from a branch moved up to the default branch, so it
// is proven only where a record is: on the machine that built or landed it. A machine that cannot know (origin
// not reached and nothing recorded here, the branch gone from origin and not here, no start time, a tip on main
// with no sign of work of its own) says so (`unknown`, with why) and the Task is left as it is; its done status
// then comes from the machine that landed it, through the shared plan.
//
// Two more rules. The landing's own merge record (`ship.merge` here, since the start, to a commit on the default
// branch) stands for every commit reported or pushed before it: a reported commit that was rebased with a solved
// conflict and then merged is itself on no branch for ever, and must not keep the Task open. And nothing is
// called "not on the default branch" against an old origin/<default>: it is fetched first, and a machine that
// cannot reach origin says it cannot know.
//
// Three more, from the review of 57ef4036. The default branch is origin's wherever there is an origin: a merge
// that is only on this machine's own main, never pushed, is on no other machine and closes nothing. A commit
// that is not in the default branch, while a commit made straight on the default branch since the start changes
// every file it changes, may be a squash of it that the default branch changed afterwards: that is "cannot
// prove" (`unknown`), not "not on main". And a sweep over many Tasks never asks origin: the watcher reads it
// (src/origin-read.ts) and the sweep passes `fresh`, what that reading allows it to go by. Standard library only.
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { PLAN_FILE } from "./plan-store.ts";

export type MergedProof = (
  | {
      merged: true;
      /** What shows it. */
      why: string;
    }
  | {
      merged: false;
      /** True when this machine cannot tell; false when it knows the work is not on the default branch. */
      unknown: boolean;
      why: string;
      /** The merge since the start that took in an earlier part of the branch: a commit made after it is not on. */
      partly?: string;
    }
) & {
  /** Origin's branch as origin has it now: its tip, `gone`, `unreachable`, or `none` (no origin, or not asked). */
  origin: string;
};

export interface MergedProofInput {
  /** The default branch's name; found from `origin/HEAD`, else main or master, when left out. */
  base?: string;
  /** Count only origin's default branch (a landing asks whether origin has the work), not the local one. */
  originOnly?: boolean;
  /**
   * Ask origin where the branch stands even when what is here already says it is not merged (a landing needs
   * `origin` in the answer). Left out, origin is asked only for a Task that looks merged from here.
   */
  askOrigin?: boolean;
  /**
   * What a sweep knows of origin without asking it (`originFresh` in src/origin-read.ts): true when origin's
   * default branch and the Task's branch were read a short while ago (the names here are as origin has them),
   * false when they were not. Either way origin is not asked here. Left out, this call asks origin itself, and
   * fetches the default branch before anything is said to be not on it.
   */
  fresh?: boolean;
  /** With `fresh: false`, why origin is not known, in place of "origin could not be reached". */
  unreached?: string;
  /** This machine's ledger records; read from the spacedock when left out. */
  records?: readonly LedgerRecord[];
  /** When the Task was last started, ms (the plan's `started`): an older commit naming the Task is not its work. */
  since?: number;
  /** How long origin may take to answer. */
  timeoutMs?: number;
  /** A sweep's one look at the repository (`repoSnapshot`), so each Task does not start git for the same names. */
  snap?: RepoSnapshot;
}

/** The branch names a sweep needs, read once for all its Tasks. */
export interface RepoSnapshot {
  /** The default branch's name. */
  name: string;
  hasOrigin: boolean;
  /** The default branch and every Task branch, here and as origin's names stand here: full name to commit. */
  refs: Map<string, string>;
  /** The commits among those that are in the default branch (origin's where there is an origin). */
  inDefault: Set<string>;
  /** Filled as the sweep goes: where the Task branches in `refs` stand. */
  tips?: Set<string>;
  /** Filled as the sweep goes: the commits made straight on a default branch commit, read once. */
  direct?: Map<string, DirectCommit[]>;
  /** Filled as the sweep goes: the subjects of the merge commits on a default branch commit, read once. */
  merges?: Map<string, string>;
}

/** How long origin may take to answer: a hung origin must not hold `fleetctl bearings` up for longer. */
const NET_MS = 10_000;

function git(root: string, args: string[], timeoutMs = 15_000) {
  const r = runGitHidden(root, args, timeoutMs, { GIT_TERMINAL_PROMPT: "0" });
  return { ok: r.code === 0, out: r.out.trim() };
}

function commitOf(root: string, ref: string): string | undefined {
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok && r.out !== "" ? r.out : undefined;
}

const short = (sha: string) => sha.slice(0, 8);

/** The default branch's name: what `origin/HEAD` names, else whichever of main and master exists. */
export function defaultBranchName(root: string): string | undefined {
  const head = git(root, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ]);
  if (head.ok && head.out.startsWith("refs/remotes/origin/"))
    return head.out.slice("refs/remotes/origin/".length);
  return ["main", "master"].find(
    (n) =>
      commitOf(root, `refs/heads/${n}`) !== undefined ||
      commitOf(root, `refs/remotes/origin/${n}`) !== undefined,
  );
}

/**
 * Fetch origin's default branch alone: true when it was fetched, false when origin could not be reached,
 * undefined when there is no origin or no default branch.
 */
export function fetchDefaultBranch(
  root: string,
  timeoutMs = NET_MS,
): boolean | undefined {
  if (!git(root, ["remote", "get-url", "origin"]).ok) return undefined;
  const name = defaultBranchName(root);
  if (name === undefined) return undefined;
  return git(
    root,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${name}:refs/remotes/origin/${name}`,
    ],
    timeoutMs,
  ).ok;
}

/**
 * How many files the branch checked out at `top` changes by commits of its own: commits that are no merge and
 * are not on origin's default branch, fetched just now (the machine's own copy of it trails, and a branch that
 * only took origin's in would then seem to change files). A file counts when one of those commits touches it
 * and the branch still differs in it from the place it left the default branch, so a commit and its revert
 * count nothing. plan.json is left out. Undefined when this cannot be known: origin could not be reached, or
 * there is no default branch. A repository with no origin is held to its own default branch.
 */
export function ownChangedFiles(
  top: string,
  timeoutMs = NET_MS,
): number | undefined {
  return ownChangedFileNames(top, timeoutMs)?.length;
}

/**
 * The files `ownChangedFiles` counts, by name. Commits reachable from one of `without` are not the branch's own:
 * a branch it was ordered to merge (src/branch-scope.ts).
 */
export function ownChangedFileNames(
  top: string,
  timeoutMs = NET_MS,
  without: readonly string[] = [],
): string[] | undefined {
  const name = defaultBranchName(top);
  if (name === undefined) return undefined;
  const fetched = fetchDefaultBranch(top, timeoutMs);
  if (fetched === false) return undefined;
  const base =
    fetched === true ? `refs/remotes/origin/${name}` : `refs/heads/${name}`;
  if (commitOf(top, base) === undefined) return undefined;
  const fork = git(top, ["merge-base", base, "HEAD"]);
  if (!fork.ok || fork.out === "") return undefined;
  const names = (args: string[]): Set<string> | undefined => {
    const r = git(top, args, 60_000);
    if (!r.ok) return undefined;
    return new Set(
      r.out
        .split("\0")
        .map((f) => f.trim())
        .filter((f) => f !== "" && (f.split("/").pop() ?? f) !== PLAN_FILE),
    );
  };
  const own = names([
    "log",
    "--no-merges",
    "--format=",
    "--name-only",
    "-z",
    "HEAD",
    "--not",
    base,
    ...without,
  ]);
  const now = names(["diff", "--name-only", "-z", fork.out, "HEAD"]);
  if (own === undefined || now === undefined) return undefined;
  return [...now].filter((f) => own.has(f));
}

/** One look at the repository for a sweep over many Tasks: two git calls in place of several per Task. */
export function repoSnapshot(root: string): RepoSnapshot | undefined {
  const name = defaultBranchName(root);
  if (name === undefined) return undefined;
  const hasOrigin = git(root, ["remote", "get-url", "origin"]).ok;
  const task = [
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ];
  const all = git(
    root,
    [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      `refs/heads/${name}`,
      `refs/remotes/origin/${name}`,
      ...task,
    ],
    60_000,
  );
  if (!all.ok) return undefined;
  const refs = new Map<string, string>();
  for (const l of all.out.split("\n")) {
    const at = l.indexOf(" ");
    if (at > 0) refs.set(l.slice(at + 1).trim(), l.slice(0, at));
  }
  const inDefault = new Set<string>();
  const base = hasOrigin ? `refs/remotes/origin/${name}` : `refs/heads/${name}`;
  if (refs.has(base)) {
    const merged = git(
      root,
      ["for-each-ref", `--merged=${base}`, "--format=%(objectname)", ...task],
      60_000,
    );
    if (!merged.ok) return undefined;
    for (const l of merged.out.split("\n")) if (l !== "") inDefault.add(l);
  }
  return { name, hasOrigin, refs, inDefault };
}

function ancestor(root: string, a: string, b: string): boolean {
  return git(root, ["merge-base", "--is-ancestor", a, b]).ok;
}

// ---------------------------------------------------------------------------
// Which merge brought a commit in (task P30.SS1.SH1.T126): work built in another Task's branch lands with that Task.

/** One commit on the default branch's own line (its first parents). */
interface LineCommit {
  commit: string;
  /** When it was committed, ms. */
  at: number;
  /** The Task whose branch it merged into the default branch, by its message. */
  task?: string;
}

/** The default branch's own line, newest first: origin's where there is an origin. Read once for a sweep. */
export interface MainLine {
  name: string;
  tip: string;
  commits: LineCommit[];
  on: Set<string>;
}

/** A merge of a Task's branch in git's words or the landing's. Made when asked: berth.ts and this file import each other. */
const taskMerge = () =>
  new RegExp(
    `^Merge (?:remote-tracking )?(?:branch )?'?(?:origin/)?${BERTH_BRANCH_PREFIX}([^'\\s]+)'?(?: into '?([^'\\s]+)'?)?$`,
  );

/** The commit the default branch stands at in `snap`: origin's where there is an origin. */
function defaultTip(snap: RepoSnapshot): string | undefined {
  return snap.refs.get(
    snap.hasOrigin
      ? `refs/remotes/origin/${snap.name}`
      : `refs/heads/${snap.name}`,
  );
}

export function mainLine(
  root: string,
  snap: RepoSnapshot,
): MainLine | undefined {
  const tip = defaultTip(snap);
  if (tip === undefined) return undefined;
  const log = git(
    root,
    ["log", "--first-parent", "--format=%H%x09%ct%x09%P%x09%s", tip],
    60_000,
  );
  if (!log.ok) return undefined;
  const merged = taskMerge();
  const commits = log.out.split("\n").map((l): LineCommit => {
    const [commit = "", at, parents = "", ...subject] = l.split("\t");
    const m = parents.includes(" ") ? merged.exec(subject.join("\t")) : null;
    const task =
      m !== null && (m[2] === undefined || m[2] === snap.name)
        ? m[1]
        : undefined;
    return {
      commit,
      at: (Number(at) || 0) * 1000,
      ...(task === undefined ? {} : { task }),
    };
  });
  return {
    name: snap.name,
    tip,
    commits,
    on: new Set(commits.map((c) => c.commit)),
  };
}

/** The newest merge of `task`'s branch on `line` made since `from` (ms; git keeps whole seconds). */
export function mergeOfTask(
  line: MainLine,
  task: string,
  from: number,
): string | undefined {
  return line.commits.find((c) => c.task === task && c.at + 999 >= from)
    ?.commit;
}

/** When `commit` was made, ms; undefined when it is not here. */
export function madeAt(root: string, commit: string): number | undefined {
  const r = git(root, ["show", "-s", "--format=%ct", `${commit}^{commit}`]);
  return r.ok && r.out !== "" ? Number(r.out) * 1000 : undefined;
}

/** Whether `commit` is in the default branch as `snap` has it. */
export function inDefaultBranch(
  root: string,
  snap: RepoSnapshot,
  commit: string,
): boolean {
  if (snap.inDefault.has(commit)) return true;
  // A branch the snapshot has and does not list as in it is not: git need not be asked.
  snap.tips ??= new Set(
    [...snap.refs]
      .filter(([ref]) => ref.includes(`/${BERTH_BRANCH_PREFIX}`))
      .map(([, at]) => at),
  );
  if (snap.tips.has(commit)) return false;
  const tip = defaultTip(snap);
  return (
    tip !== undefined &&
    commitOf(root, commit) !== undefined &&
    ancestor(root, commit, tip)
  );
}

/**
 * The merge on the default branch that brought `commit` (which is in it) in. Undefined for a commit made on the
 * default branch's own line: that is where a branch starts, and no sign of work on it.
 */
export function broughtInBy(
  root: string,
  line: MainLine,
  commit: string,
): { merge: string; at: number; task?: string } | undefined {
  if (line.on.has(commit)) return undefined;
  const after = git(
    root,
    ["rev-list", "--ancestry-path", `${commit}..${line.tip}`],
    60_000,
  );
  if (!after.ok) return undefined;
  const holds = new Set(after.out.split("\n"));
  let first: LineCommit | undefined;
  for (const c of line.commits) {
    if (!holds.has(c.commit)) break;
    first = c;
  }
  if (first === undefined) return undefined;
  const { commit: merge, ...rest } = first;
  return { merge, ...rest };
}

/**
 * The merge that took in an earlier part of the branch at `tip`, which is itself not in the default branch: the newest
 * commit the two share is one the branch made itself since `from` (ms), not one it started at or took in.
 */
export function partBroughtInBy(
  root: string,
  line: MainLine,
  tip: string,
  from: number,
): { merge: string; at: number; task?: string } | undefined {
  const shared = git(root, ["merge-base", tip, line.tip]);
  if (!shared.ok || shared.out === "" || line.on.has(shared.out))
    return undefined;
  if ((madeAt(root, shared.out) ?? 0) + 999 < from) return undefined;
  const own = git(
    root,
    ["rev-list", "--first-parent", `${shared.out}^..${tip}`],
    60_000,
  );
  if (!own.ok || !own.out.split("\n").includes(shared.out)) return undefined;
  return broughtInBy(root, line, shared.out);
}

/** Whether merging `tip` into `base` would change nothing: its changes are there already (a squash merge). */
function nothingToMerge(root: string, tip: string, base: string): boolean {
  const merged = git(
    root,
    ["merge-tree", "--write-tree", "--no-messages", base, tip],
    60_000,
  );
  if (!merged.ok) return false;
  const tree = git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${base}^{tree}`,
  ]);
  return tree.ok && tree.out !== "" && merged.out.split("\n")[0] === tree.out;
}

/** A commit made straight on the default branch (no merge): when (s), and the files it changes. */
interface DirectCommit {
  commit: string;
  at: number;
  files: Set<string>;
}

/** The newest 300 commits made straight on `range` that are no merge, newest first. */
function directCommits(root: string, range: string): DirectCommit[] {
  const log = git(
    root,
    [
      "log",
      "--first-parent",
      "--no-merges",
      "-n",
      "300",
      "--format=%x01%H %ct",
      "--name-only",
      range,
    ],
    60_000,
  );
  if (!log.ok) return [];
  const out: DirectCommit[] = [];
  for (const entry of log.out.split("\x01")) {
    const [head, ...touched] = entry
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
    const [commit, at] = (head ?? "").split(" ");
    if (commit === undefined || commit === "") continue;
    out.push({ commit, at: Number(at) || 0, files: new Set(touched) });
  }
  return out;
}

/**
 * A commit made straight on `base` since `from` (ms), not on `tip` and no merge, that changes every file `tip`
 * changes against the place it left `base`: it may be a squash of `tip` (one commit holding all its files)
 * whose files `base` changed afterwards, which merging `tip` again can no longer show. Undefined when there is
 * none, so `tip` is plainly not on `base`.
 */
function squashedThenChanged(
  root: string,
  tip: string,
  base: string,
  from: number,
  snap?: RepoSnapshot,
): string | undefined {
  // The commits made straight on `base`: read once for a sweep, else those `tip` lacks.
  let direct: DirectCommit[] | undefined;
  if (snap !== undefined) {
    snap.direct ??= new Map();
    direct = snap.direct.get(base);
    if (direct === undefined) {
      direct = directCommits(root, base);
      snap.direct.set(base, direct);
    }
  } else direct = directCommits(root, `${tip}..${base}`);
  const since = Math.floor(from / 1000);
  const made = direct.filter((c) => c.at >= since);
  if (made.length === 0) return undefined;
  // What the branch changes against the place it left `base`.
  const fork = forkPoint(root, base, tip);
  if (fork === undefined) return undefined;
  const mine = git(root, ["diff", "--name-only", fork, tip], 60_000);
  if (!mine.ok || mine.out === "") return undefined;
  const files = mine.out.split("\n");
  for (const { commit, files: has } of made) {
    // A squash leaves the branch's files as the branch had them: where they differ, it is another commit
    // that touched the same files, and the branch is plainly not merged.
    if (
      files.every((f) => has.has(f)) &&
      git(root, ["diff", "--quiet", commit, tip, "--", ...files], 60_000).ok
    )
      return commit;
  }
  return undefined;
}

/** The latest dispatch of `task` in `records`, ms; 0 when there is none. */
function lastSent(records: readonly LedgerRecord[], task: string): number {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind === "ship.dispatch" && r.data?.task === task)
      return Date.parse(r.ts) || 0;
  }
  return 0;
}

/** The commit `task`'s agent last reported or pushed since `sent`, from this machine's ledger. */
export function lastReportedCommit(
  records: readonly LedgerRecord[],
  task: string,
  sent = lastSent(records, task),
): string | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    const mine =
      (r.kind === "berth.push" && r.data?.task === task) ||
      (r.kind === "ship.report" && r.actor === `${BERTH_PREFIX}${task}`);
    if (!mine) continue;
    if ((Date.parse(r.ts) || 0) < sent) return undefined;
    const sha = r.data?.sha;
    if (typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
  }
  return undefined;
}

function treeOf(root: string, commit: string): string | undefined {
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]);
  return r.ok && r.out !== "" ? r.out : undefined;
}

/** Whether `a` and `b` are both readable and hold different files. */
function differ(root: string, a: string, b: string): boolean {
  const x = treeOf(root, a);
  const y = treeOf(root, b);
  return x !== undefined && y !== undefined && x !== y;
}

/**
 * What `tip` changes against the place it left `base`, as the changed lines alone (no positions, no object
 * names), so the same work reads the same after the default branch was taken in. Undefined when git cannot say.
 */
function ownChange(
  root: string,
  tip: string,
  base: string,
): string | undefined {
  const fork = forkPoint(root, base, tip);
  if (fork === undefined) return undefined;
  const d = git(
    root,
    ["diff", "--no-ext-diff", "--no-color", "-U0", fork, tip],
    60_000,
  );
  if (!d.ok) return undefined;
  return d.out
    .split("\n")
    .filter((l) => !l.startsWith("index ") && !l.startsWith("@@"))
    .join("\n");
}

/**
 * Whether the commits `tip` has and `base` lacks hold a change made since `from` (ms): one of them, not a merge,
 * was committed since then and changes a file; together they change something against the place the branch left
 * `base`; and that is not what the branch already changed before `from` (a Task started again with nothing new,
 * an empty commit, a commit and its revert).
 */
function changedSince(
  root: string,
  tip: string,
  base: string,
  from: number,
): boolean {
  const at = `@${Math.floor(from / 1000)}`;
  const fresh = git(
    root,
    [
      "rev-list",
      "--no-merges",
      `--since=${at}`,
      "-n",
      "200",
      tip,
      "--not",
      base,
    ],
    60_000,
  );
  if (!fresh.ok || fresh.out === "") return false;
  if (!fresh.out.split("\n").some((c) => differ(root, `${c}^`, c)))
    return false;
  const now = ownChange(root, tip, base);
  if (now === undefined || now === "") return false;
  // Where the branch stood before the start, if it had commits of its own then.
  const before = git(
    root,
    [
      "rev-list",
      "--first-parent",
      `--until=@${Math.floor(from / 1000) - 1}`,
      "-n",
      "1",
      tip,
      "--not",
      base,
    ],
    60_000,
  );
  if (
    before.ok &&
    before.out !== "" &&
    ownChange(root, before.out, base) === now
  )
    return false;
  return true;
}

/**
 * A merge of the branch into `base` made since `from` (ms) that brought a change in: a merge commit in git's
 * words or `fleetctl ship merge`'s, committed since then, whose merged side holds files the side it was merged
 * into did not have at the place they parted. An earlier merge (the Task was merged, then started again) and
 * a merge of a side with no change are not one.
 */
function mergeSince(
  root: string,
  branch: string,
  base: string,
  from: number,
): string | undefined {
  const merges = git(
    root,
    [
      "log",
      "--merges",
      "--format=%H %P",
      `--since=@${Math.floor(from / 1000)}`,
      "--fixed-strings",
      `--grep=Merge branch '${branch}'`,
      `--grep=Merge ${branch} into `,
      base,
    ],
    60_000,
  );
  if (!merges.ok) return undefined;
  for (const l of merges.out.split("\n")) {
    const [commit, first, ...others] = l.split(" ");
    if (commit === undefined || commit === "" || first === undefined) continue;
    for (const p of others) {
      const change = ownChange(root, p, first);
      if (change !== undefined && change !== "") return commit;
    }
  }
  return undefined;
}

/** Whether any merge commit on `base` names `branch`: one look for a whole sweep, before `mergeSince` is asked. */
function mergeNamed(
  root: string,
  branch: string,
  base: string,
  snap: RepoSnapshot,
): boolean {
  snap.merges ??= new Map();
  let subjects = snap.merges.get(base);
  if (subjects === undefined) {
    subjects = git(root, ["log", "--merges", "--format=%s", base], 60_000).out;
    snap.merges.set(base, subjects);
  }
  return (
    subjects.includes(`Merge branch '${branch}'`) ||
    subjects.includes(`Merge ${branch} into `)
  );
}

/**
 * What shows that the branch, whose tip `tip` is in `base`, had a commit of its own holding a change since the
 * Task's last start `from` (ms); undefined when nothing does. Only a merge and this machine's own records count:
 * a commit message that names the Task proves nothing (another Task's may), and a branch moved up to the
 * default branch looks the same as one fast-forwarded into it.
 */
function ownWork(
  root: string,
  task: string,
  tip: string,
  base: string,
  records: readonly LedgerRecord[],
  from: number,
): string | undefined {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  const merge = mergeSince(root, branch, base, from);
  if (merge !== undefined)
    return `${short(merge)} merged ${branch} with its changes`;
  for (const r of records) {
    if ((Date.parse(r.ts) || 0) < from) continue;
    // `fleetctl ship merge` here moved the default branch to other files for this Task.
    if (
      r.kind === "ship.merge" &&
      r.data?.task === task &&
      typeof r.data.from === "string" &&
      typeof r.data.to === "string" &&
      differ(root, r.data.from, r.data.to) &&
      ancestor(root, r.data.to, base)
    )
      return "fleetctl merged it here";
    // Its agent reported from a branch that changed files, at a commit this tip holds.
    if (
      r.kind === "ship.report" &&
      r.actor === `${BERTH_PREFIX}${task}` &&
      typeof r.data?.changed === "number" &&
      r.data.changed > 0 &&
      typeof r.data.sha === "string" &&
      commitOf(root, r.data.sha) !== undefined &&
      ancestor(root, r.data.sha, tip)
    )
      return `its agent reported ${r.data.changed} changed file${r.data.changed === 1 ? "" : "s"} at ${short(r.data.sha)}`;
  }
  const here = committedHere(root, branch, tip, from);
  if (here !== undefined)
    return `${short(here)} was committed on ${branch} here and changes files`;
  return undefined;
}

/**
 * A commit made on `branch` on this machine since `from` (ms) that `tip` holds and that changes files: the
 * branch's own reflog says which commits were made on it (a plain update from the default branch is none).
 * Commits that follow one another and together change nothing (a commit and its revert) are not one.
 */
function committedHere(
  root: string,
  branch: string,
  tip: string,
  from: number,
): string | undefined {
  const log = git(root, [
    "reflog",
    "show",
    "--date=unix",
    "--format=%H %gd %gs",
    `refs/heads/${branch}`,
    "--",
  ]);
  if (!log.ok) return undefined;
  // Newest first, as the reflog gives them.
  const own: string[] = [];
  for (const l of log.out.split("\n")) {
    const m =
      /^([0-9a-f]{40,64}) \S*@\{(\d+)\} (commit|cherry-pick|revert)\b/.exec(l);
    if (m === null) continue;
    // git keeps whole seconds
    if (Number(m[2]) < Math.floor(from / 1000)) continue;
    const c = m[1] as string;
    if (
      commitOf(root, c) !== undefined &&
      ancestor(root, c, tip) &&
      differ(root, `${c}^`, c)
    )
      own.push(c);
  }
  if (own.length === 0) return undefined;
  const newest = own[0] as string;
  const oldest = own[own.length - 1] as string;
  // One line of commits, each on the one before: what they change together is what counts.
  let chained = true;
  for (let i = 0; i + 1 < own.length; i++)
    if (commitOf(root, `${own[i]}^`) !== own[i + 1]) chained = false;
  if (chained && !differ(root, `${oldest}^`, newest)) return undefined;
  return newest;
}

/** Whether `task`'s work is on the default branch of the repository at `root` (see the head of this file). Never throws. */
export function mergedProof(
  root: string,
  task: string,
  input: MergedProofInput = {},
): MergedProof {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  const no = (unknown: boolean, why: string, origin = "none"): MergedProof => ({
    merged: false,
    unknown,
    why,
    origin,
  });
  const snap = input.snap;
  const name = input.base ?? snap?.name ?? defaultBranchName(root);
  if (name === undefined)
    return no(true, "this repository's default branch cannot be found");
  const hasOrigin =
    snap?.hasOrigin ?? git(root, ["remote", "get-url", "origin"]).ok;
  /** The commit a branch name stands at: from the sweep's one look when there is one. */
  const tipOf = (ref: string): string | undefined =>
    snap !== undefined ? snap.refs.get(ref) : commitOf(root, ref);
  const seen = new Set(snap?.refs.values() ?? []);
  // Done needs origin's default branch: a merge that is only on this machine's own, never pushed, is on no
  // other machine. A repository with no origin has its own default branch alone.
  const baseRef =
    hasOrigin || input.originOnly === true
      ? `refs/remotes/origin/${name}`
      : `refs/heads/${name}`;
  const bases = (): string[] => {
    const sha = tipOf(baseRef);
    return sha === undefined ? [] : [sha];
  };
  let known = bases();
  /** The base `tip` is on, and whether it is in it (not only squashed into it). */
  const on = (tip: string): { base: string; inIt: boolean } | undefined => {
    if (!seen.has(tip) && commitOf(root, tip) === undefined) return undefined;
    for (const b of known)
      if (
        snap !== undefined && seen.has(tip) && b === snap.refs.get(baseRef)
          ? snap.inDefault.has(tip)
          : ancestor(root, tip, b)
      )
        return { base: b, inIt: true };
    for (const b of known)
      if (nothingToMerge(root, tip, b)) return { base: b, inIt: false };
    return undefined;
  };
  const notOn = (tip: string, what: string, origin = "none") => {
    // A squash of it that the default branch changed afterwards reads the same as work never merged.
    for (const b of known) {
      const later = squashedThenChanged(root, tip, b, from, snap);
      if (later !== undefined)
        return no(
          true,
          `${what} ${short(tip)} is not in ${name}, but ${short(later)} on ${name} changes every file it changes and may be a squash of it that ${name} changed afterwards, so this machine cannot prove it merged or not merged`,
          origin,
        );
    }
    const p = no(false, `${what} ${short(tip)} is not on ${name}`, origin);
    // A merge of the branch since the start says the Task was merged and a commit came after it.
    if (from > 0 && !p.merged)
      for (const b of known) {
        if (snap !== undefined && !mergeNamed(root, branch, b, snap)) continue;
        const merge = mergeSince(root, branch, b, from);
        if (merge !== undefined)
          return {
            ...p,
            partly: merge,
            why: `${p.why} (${short(merge)} merged an earlier part of the branch)`,
          };
      }
    return p;
  };

  let records: readonly LedgerRecord[];
  try {
    records = input.records ?? readLedger(ledgerPath(root)).records;
  } catch {
    records = [];
  }
  const sent = lastSent(records, task);
  const reported = lastReportedCommit(records, task, sent);
  const local = tipOf(`refs/heads/${branch}`);
  const tracking = tipOf(`refs/remotes/origin/${branch}`);

  // Only work since the Task was last started counts: an earlier merge of it proves nothing about this round.
  const from = Math.max(sent, input.since ?? 0);
  const net = input.timeoutMs ?? NET_MS;
  const fetch = (b: string) =>
    git(
      root,
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "origin",
        `+refs/heads/${b}:refs/remotes/origin/${b}`,
      ],
      net,
    );
  // "Not on the default branch" is only true of the default branch as origin has it now. A machine whose
  // origin/<default> is old fetches it before it says so; one that cannot says it cannot know.
  let fresh: boolean | undefined = hasOrigin ? input.fresh : true;
  const refresh = (): boolean => {
    if (fresh === undefined) {
      fresh = fetch(name).ok;
      known = bases();
    }
    return fresh;
  };
  const unreached = input.unreached ?? "origin could not be reached";
  const stale = (p: MergedProof): MergedProof =>
    p.merged || p.unknown
      ? p
      : {
          ...p,
          unknown: true,
          why: `${p.why} as this machine last saw ${name}, and ${unreached}, so this machine cannot know`,
        };

  // The landing's own merge record (`ship.merge`, written here by the landing or `fleetctl ship merge`): what
  // the agent reported or pushed before it is what that merge took in, whatever became of those commits (a
  // rebase with a solved conflict leaves the reported commit on no branch for ever).
  const landing = (): { to: string; taken: Set<string> } | undefined => {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i] as LedgerRecord;
      const at = Date.parse(r.ts) || 0;
      if (at < from) break;
      const d = r.data;
      if (r.kind !== "ship.merge" || d?.task !== task) continue;
      if (typeof d.from !== "string" || typeof d.to !== "string") continue;
      const to = d.to;
      if (!differ(root, d.from, to)) continue;
      if (!known.some((b) => ancestor(root, to, b))) continue;
      const taken = new Set<string>();
      for (const x of records) {
        const t = Date.parse(x.ts) || 0;
        if (t < from || t > at) continue;
        const mine =
          (x.kind === "berth.push" && x.data?.task === task) ||
          (x.kind === "ship.report" && x.actor === `${BERTH_PREFIX}${task}`);
        if (mine && typeof x.data?.sha === "string") taken.add(x.data.sha);
      }
      return { to, taken };
    }
    return undefined;
  };
  /** Whether `tip` is on the default branch, or is what the landing's merge here took in. */
  const stands = (tip: string): boolean =>
    on(tip) !== undefined || landing()?.taken.has(tip) === true;

  if (
    known.length > 0 &&
    input.askOrigin !== true &&
    reported === undefined &&
    local === undefined &&
    tracking === undefined
  ) {
    if (hasOrigin && input.fresh === true) {
      // The sweep's fetch found no such branch on origin either: a merge of it since the start is what is left.
      if (from > 0)
        for (const b of known) {
          const merge = mergeSince(root, branch, b, from);
          if (merge !== undefined)
            return {
              merged: true,
              why: `${branch} has left origin and ${short(merge)} merged it with its changes`,
              origin: "gone",
            };
        }
      return no(
        false,
        `${branch} is not on origin or on this machine and no commit is reported for it here`,
        "gone",
      );
    }
    // Origin was not read for it: whether it has the branch is not known here.
    if (hasOrigin && input.fresh === false)
      return no(
        true,
        `${unreached} and no commit is reported for it here, so where ${branch} stands is not known`,
        "unreachable",
      );
    return no(
      false,
      `${branch} is not on this machine and no commit is reported for it here`,
    );
  }
  // What this machine holds already says no, with no word from origin about the branch needed.
  const early = (): MergedProof | undefined => {
    if (reported !== undefined && !stands(reported))
      return notOn(reported, "the commit its agent last reported,");
    if (local !== undefined && !stands(local))
      return notOn(local, `${branch} here, at`);
    if (
      reported === undefined &&
      local === undefined &&
      tracking !== undefined &&
      !stands(tracking)
    )
      return notOn(tracking, `${branch} as origin last showed it, at`);
    return undefined;
  };
  if (input.askOrigin !== true) {
    let e = known.length > 0 ? early() : undefined;
    if (e !== undefined && fresh === undefined) {
      refresh();
      e = known.length > 0 ? early() : undefined;
    }
    if (e !== undefined) return fresh === false ? stale(e) : e;
  }

  // Origin's branch as origin has it now, never the name left here from an earlier fetch.
  let origin = "none";
  let remote: string | undefined;
  if (hasOrigin && input.fresh === true) {
    // The watcher read origin a short while ago: the name here is as origin has the branch, or is dropped.
    remote = tracking;
    origin = remote ?? "gone";
  } else if (hasOrigin && input.fresh === false) origin = "unreachable";
  else if (hasOrigin) {
    const ls = git(root, ["ls-remote", "origin", `refs/heads/${branch}`], net);
    if (!ls.ok) {
      origin = "unreachable";
      if (fresh === undefined) fresh = false;
    } else if (ls.out === "") origin = "gone";
    else {
      remote = ls.out.split(/\s+/)[0] as string;
      origin = remote;
      if (commitOf(root, remote) === undefined || tracking !== remote)
        fetch(branch);
      if (commitOf(root, remote) === undefined)
        return no(
          true,
          `${branch} on origin is at ${short(remote)}, which could not be fetched`,
          origin,
        );
      // The default branch may have moved on origin too.
      if (!stands(remote)) refresh();
    }
  }
  if (known.length === 0)
    return no(true, `the default branch ${name} is not here`, origin);
  if (origin === "unreachable" && reported === undefined)
    return no(
      true,
      `${unreached} and no commit is reported for it here, so where ${branch} stands is not known`,
      origin,
    );

  const all: Array<{ sha: string; what: string }> = [];
  if (reported !== undefined)
    all.push({ sha: reported, what: "the commit its agent last reported," });
  if (local !== undefined) all.push({ sha: local, what: `${branch} here, at` });
  if (remote !== undefined)
    all.push({ sha: remote, what: `${branch} on origin, at` });
  // Every one of them is on the default branch, or is what the landing's merge here took in.
  let missing = all.find((t) => !stands(t.sha));
  if (missing !== undefined && fresh === undefined) {
    refresh();
    missing = all.find((t) => !stands(t.sha));
  }
  if (missing !== undefined) {
    const p = notOn(missing.sha, missing.what, origin);
    return fresh === false ? stale(p) : p;
  }
  const merge = landing();
  const tips = all.filter((t) => on(t.sha) !== undefined);
  if (merge !== undefined && from > 0 && all.length > 0)
    return {
      merged: true,
      why: `fleetctl merged it here: ${name} holds ${short(merge.to)}, the merge of its work`,
      origin,
    };
  if (tips.length === 0) {
    // A landed branch is deleted on origin: a merge of it since the start, with its changes, is what is left.
    if (origin === "gone" && from > 0)
      for (const b of known) {
        const merge = mergeSince(root, branch, b, from);
        if (merge !== undefined)
          return {
            merged: true,
            why: `${branch} has left origin and ${short(merge)} merged it with its changes`,
            origin,
          };
      }
    return no(
      true,
      `${branch} is gone from origin, is not on this machine and no commit is reported for it here, so what was merged is not known`,
      origin,
    );
  }
  const at = tips.map((t) => ({ ...t, at: on(t.sha) }));
  const first = at[0] as { sha: string };
  if (from <= 0)
    return no(
      true,
      `${branch} is at ${short(first.sha)}, which is on ${name}, but when the Task was last started is not known here (no started time in the plan, no dispatch recorded), so its work cannot be told from an earlier round's`,
      origin,
    );
  let proof: string | undefined;
  let empty: string | undefined;
  for (const t of at) {
    const where = t.at as { base: string; inIt: boolean };
    if (!where.inIt) {
      // Squashed: its own commits are not in the default branch, their changes are.
      if (changedSince(root, t.sha, where.base, from))
        proof = `its changes are in ${name} (merging ${short(t.sha)} would change nothing)`;
      else {
        const merge = mergeSince(root, branch, where.base, from);
        if (merge !== undefined)
          proof = `${short(merge)} merged ${branch} with its changes`;
        else empty = t.sha;
      }
    } else {
      const own = ownWork(root, task, t.sha, where.base, records, from);
      if (own !== undefined) proof = `${short(t.sha)} is in ${name} and ${own}`;
    }
    if (proof !== undefined) break;
  }
  if (proof !== undefined) return { merged: true, why: proof, origin };
  if (empty !== undefined)
    return no(
      true,
      `${branch} is at ${short(empty)}, whose own commits hold no change made since the Task was last started (an empty commit, a change taken back, or work from an earlier round), so there is nothing of it to be merged`,
      origin,
    );
  return no(
    true,
    `${branch} is at ${short(first.sha)}, which is in ${name}, but nothing shows the branch had a commit of its own with a change since the Task was last started (no merge of it since then, no report or merge recorded here), so it is not counted as merged`,
    origin,
  );
}
