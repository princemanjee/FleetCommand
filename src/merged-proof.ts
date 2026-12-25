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
// then comes from the machine that landed it, through the shared plan. Standard library only.
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";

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
  /** This machine's ledger records; read from the spacedock when left out. */
  records?: readonly LedgerRecord[];
  /** When the Task was last started, ms (the plan's `started`): an older commit naming the Task is not its work. */
  since?: number;
  /** How long origin may take to answer. */
  timeoutMs?: number;
}

const NET_MS = 60_000;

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

function ancestor(root: string, a: string, b: string): boolean {
  return git(root, ["merge-base", "--is-ancestor", a, b]).ok;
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
  const fork = git(root, ["merge-base", base, tip]);
  if (!fork.ok || fork.out === "") return undefined;
  const d = git(
    root,
    ["diff", "--no-ext-diff", "--no-color", "-U0", fork.out, tip],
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
  const name = input.base ?? defaultBranchName(root);
  if (name === undefined)
    return no(true, "this repository's default branch cannot be found");
  const bases = (): string[] => {
    const out: string[] = [];
    for (const ref of [
      ...(input.originOnly === true ? [] : [`refs/heads/${name}`]),
      `refs/remotes/origin/${name}`,
    ]) {
      const sha = commitOf(root, ref);
      if (sha !== undefined && !out.includes(sha)) out.push(sha);
    }
    return out;
  };
  let known = bases();
  /** The base `tip` is on, and whether it is in it (not only squashed into it). */
  const on = (tip: string): { base: string; inIt: boolean } | undefined => {
    if (commitOf(root, tip) === undefined) return undefined;
    for (const b of known)
      if (ancestor(root, tip, b)) return { base: b, inIt: true };
    for (const b of known)
      if (nothingToMerge(root, tip, b)) return { base: b, inIt: false };
    return undefined;
  };
  const notOn = (tip: string, what: string, origin = "none") =>
    no(false, `${what} ${short(tip)} is not on ${name}`, origin);

  let records: readonly LedgerRecord[];
  try {
    records = input.records ?? readLedger(ledgerPath(root)).records;
  } catch {
    records = [];
  }
  const sent = lastSent(records, task);
  const reported = lastReportedCommit(records, task, sent);
  const local = commitOf(root, `refs/heads/${branch}`);
  const tracking = commitOf(root, `refs/remotes/origin/${branch}`);

  // What this machine holds already says no, with no word from origin needed.
  if (known.length > 0 && input.askOrigin !== true) {
    if (reported !== undefined && on(reported) === undefined)
      return notOn(reported, "the commit its agent last reported,");
    if (local !== undefined && on(local) === undefined)
      return notOn(local, `${branch} here, at`);
    if (
      reported === undefined &&
      local === undefined &&
      (tracking === undefined || on(tracking) === undefined)
    )
      return no(
        false,
        tracking === undefined
          ? `${branch} is not on this machine and no commit is reported for it here`
          : `${branch} as origin last showed it, at ${short(tracking)}, is not on ${name}`,
      );
  }

  // Origin's branch as origin has it now, never the name left here from an earlier fetch.
  let origin = "none";
  let remote: string | undefined;
  if (git(root, ["remote", "get-url", "origin"]).ok) {
    const net = input.timeoutMs ?? NET_MS;
    const ls = git(root, ["ls-remote", "origin", `refs/heads/${branch}`], net);
    if (!ls.ok) origin = "unreachable";
    else if (ls.out === "") origin = "gone";
    else {
      remote = ls.out.split(/\s+/)[0] as string;
      origin = remote;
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
      if (commitOf(root, remote) === undefined || tracking !== remote)
        fetch(branch);
      if (commitOf(root, remote) === undefined)
        return no(
          true,
          `${branch} on origin is at ${short(remote)}, which could not be fetched`,
          origin,
        );
      // The default branch may have moved on origin too.
      if (on(remote) === undefined) {
        fetch(name);
        known = bases();
      }
    }
  }
  if (known.length === 0)
    return no(true, `the default branch ${name} is not here`, origin);
  if (origin === "unreachable" && reported === undefined)
    return no(
      true,
      `origin could not be reached and no commit is reported for it here, so where ${branch} stands is not known`,
      origin,
    );

  const tips: Array<{ sha: string; what: string }> = [];
  if (reported !== undefined)
    tips.push({ sha: reported, what: "the commit its agent last reported," });
  if (local !== undefined)
    tips.push({ sha: local, what: `${branch} here, at` });
  if (remote !== undefined)
    tips.push({ sha: remote, what: `${branch} on origin, at` });
  // Only work since the Task was last started counts: an earlier merge of it proves nothing about this round.
  const from = Math.max(sent, input.since ?? 0);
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
  for (const t of at)
    if (t.at === undefined) return notOn(t.sha, t.what, origin);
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
