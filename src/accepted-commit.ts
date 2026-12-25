// The commit an accept was given for (task P29.SS2.SH1.T1). A commit made after the accept landed with nobody having
// proved or accepted it. The accept now keeps the branch's commit, and a landing takes only that commit, or it with
// merges of the default branch on top. Anything newer needs a new proof and a new accept.
import { defaultBase } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { readMergeTree } from "./merge-tree.ts";
import { originBase } from "./origin-base.ts";

const short = (sha: string) => sha.slice(0, 7);

/** The default branch as this machine and as origin have it, whichever are here. */
function mains(root: string): string[] {
  const out = new Set<string>();
  for (const name of [defaultBase, originBase])
    try {
      const r = runGitHidden(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${name(root)}^{commit}`,
      ]);
      if (r.code === 0 && r.out !== "") out.add(r.out);
    } catch {
      // no default branch by that name here
    }
  return [...out];
}

/** The files a merge commit changes beyond what git's own merge of its parents gives, conflicted files left out. */
function changedByHand(
  root: string,
  commit: string,
  parents: string[],
): string[] | undefined {
  const m = runGitHidden(root, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    ...parents,
  ]);
  if (m.code !== 0 && m.code !== 1) return undefined;
  const { tree, rest } = readMergeTree(m.out);
  const d = runGitHidden(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--no-renames",
    tree,
    commit,
  ]);
  if (d.code !== 0) return undefined;
  const conflicted = new Set(rest);
  return d.out.split(/\r?\n/).filter((f) => f !== "" && !conflicted.has(f));
}

/** The commit of a Task's branch this machine's ledger last saw pushed at or before `at`. */
function pushedBefore(
  root: string,
  task: string,
  at: string,
): string | undefined {
  const until = Date.parse(at);
  const sha = readLedger(ledgerPath(root))
    .records.filter(
      (r) =>
        r.kind === "berth.push" &&
        r.data?.task === task &&
        Date.parse(r.ts) <= until,
    )
    .at(-1)?.data?.sha;
  return typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha)
    ? sha
    : undefined;
}

/**
 * Why `head` holds work an accept does not cover, or undefined when it is the accepted commit, alone or with
 * merges of the default branch on top. A merge may settle a file that conflicted; a change to any other file is work.
 */
export function newerThanAccepted(
  root: string,
  task: string,
  accept: { at: string; commit?: string },
  head: string,
): string | undefined {
  const again = `it needs a new proof and a new accept: fleetctl proof run and fleetctl report done --proof in its isolated copy, then fleetctl task accept ${task} "<words>"`;
  // An accept with no commit (from an older fleetctl, or given before the branch was here) is for what was pushed last
  // before it. A commit's own date says nothing: whoever makes the commit writes it.
  const accepted = accept.commit ?? pushedBefore(root, task, accept.at);
  if (accepted === undefined)
    return `the accept of ${task} on ${accept.at} names no commit, and no push before it is on record here, so nobody can say what was accepted; ${again}`;
  if (head === accepted) return undefined;
  if (
    runGitHidden(root, ["merge-base", "--is-ancestor", accepted, head]).code !==
    0
  )
    return `the branch of ${task} is on ${short(head)}, which does not hold the accepted commit ${short(accepted)}; ${again}`;
  const on = short(accepted);
  const newer = runGitHidden(root, [
    "rev-list",
    "--parents",
    "--reverse",
    head,
    `^${accepted}`,
    ...mains(root).map((m) => `^${m}`),
  ]);
  if (newer.code !== 0)
    return `git could not say what is newer than the accept of ${task} on ${on} (${newer.err}); ${again}`;
  // A parent that is not in this list is in the accepted commit or in the default branch, as the list leaves those out.
  for (const line of newer.out.split(/\r?\n/).filter(Boolean)) {
    const [commit = "", ...parents] = line.split(" ");
    const by =
      parents.length === 2 ? changedByHand(root, commit, parents) : undefined;
    if (by?.length === 0) continue;
    const what =
      by === undefined
        ? "came after it"
        : `is a merge that also changes ${by.slice(0, 3).join(", ")}${by.length > 3 ? ` and ${by.length - 3} more` : ""}`;
    return `${task} was accepted on ${on}, and ${short(commit)} ${what}; ${again}`;
  }
  return undefined;
}
