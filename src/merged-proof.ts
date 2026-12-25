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
//   * and the branch once had a commit of its own: a commit the default branch lacks (the squash case), a
//     merge of the branch on the default branch with that commit as a parent, a `ship.merge` record or a commit
//     in the branch's own reflog since the dispatch, or a commit under it that names the Task.
//
// A machine that cannot know this (origin not reached and nothing recorded here, the branch gone from origin
// and not here, a tip on main with no sign of a commit of its own) says so (`unknown`, with why) and the Task
// is left as it is. Standard library only.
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

/** Whether the branch's own reflog here holds a commit made on it since `sent` (a plain update from main is none). */
function committedHere(root: string, branch: string, sent: number): boolean {
  const log = git(root, [
    "reflog",
    "show",
    "--date=unix",
    "--format=%gd %gs",
    `refs/heads/${branch}`,
    "--",
  ]);
  if (!log.ok) return false;
  return log.out.split("\n").some((l) => {
    const m = /@\{(\d+)\} (?:commit|cherry-pick)\b/.exec(l);
    // git keeps whole seconds
    return m !== null && Number(m[1]) >= Math.floor(sent / 1000);
  });
}

/** What shows that the branch, whose tip `tip` is in `base`, once had a commit of its own; undefined when nothing does. */
function ownCommit(
  root: string,
  task: string,
  tip: string,
  base: string,
  records: readonly LedgerRecord[],
  sent: number,
  since: number,
): string | undefined {
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  const from = Math.max(sent, since);
  // A merge of the branch (git's words, or `fleetctl ship merge`'s) with this tip as a parent, or, where it is
  // known when the Task started, one made since then (the branch may have taken the default branch in after it).
  const merges = git(
    root,
    [
      "log",
      "--format=%H %ct %P",
      "--fixed-strings",
      `--grep=Merge branch '${branch}'`,
      `--grep=Merge ${branch} into `,
      base,
    ],
    60_000,
  );
  if (merges.ok)
    for (const l of merges.out.split("\n")) {
      const [commit, at, ...parents] = l.split(" ");
      if (commit === undefined || commit === "") continue;
      if (
        parents.includes(tip) ||
        (from > 0 && Number(at) >= Math.floor(from / 1000))
      )
        return `${short(commit)} merges ${branch}`;
    }
  if (
    records.some(
      (r) =>
        r.kind === "ship.merge" &&
        r.data?.task === task &&
        (Date.parse(r.ts) || 0) >= sent,
    )
  )
    return "fleetctl merged it here";
  if (committedHere(root, branch, sent))
    return "its branch here has a commit of its own";
  // A commit under the tip that names the Task (the branch's commits do), made since the Task started.
  const id = task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = git(
    root,
    [
      "log",
      "--no-merges",
      "--extended-regexp",
      `--grep=(^|[^0-9A-Za-z.])${id}([^0-9]|$)`,
      "--format=%H",
      "-n",
      "1",
      ...(from > 0 ? [`--since=@${Math.floor(from / 1000)}`] : []),
      tip,
    ],
    60_000,
  );
  if (named.ok && named.out !== "")
    return `its commit ${short(named.out.split("\n")[0] as string)} names the Task`;
  return undefined;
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
  if (tips.length === 0)
    return no(
      true,
      `${branch} is gone from origin, is not on this machine and no commit is reported for it here, so what was merged is not known`,
      origin,
    );
  let proof: string | undefined;
  for (const t of tips) {
    const at = on(t.sha);
    if (at === undefined) return notOn(t.sha, t.what, origin);
    if (proof !== undefined) continue;
    proof = at.inIt
      ? ownCommit(root, task, t.sha, at.base, records, sent, input.since ?? 0)
      : `its changes are in ${name} (merging ${short(t.sha)} would change nothing)`;
    if (proof !== undefined && at.inIt)
      proof = `${short(t.sha)} is in ${name} and ${proof}`;
  }
  if (proof === undefined)
    return no(
      true,
      `${branch} is at ${short((tips[0] as { sha: string }).sha)}, which is in ${name}, but nothing shows the branch ever had a commit of its own (no merge of it, no commit naming the Task, no record here), so it is not counted as merged`,
      origin,
    );
  return { merged: true, why: proof, origin };
}
