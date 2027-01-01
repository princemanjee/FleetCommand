// Where a branch left the default branch (task P32.SS1.SH2.T16). `git merge-base` names one commit, and a branch
// holding another branch that was merged into the default branch by itself has two: a diff from either one lists
// what came in with the other as the branch's own. Here several merge bases are merged into one commit first (git's
// own merge does the same), so a diff from it lists the branch's work alone. That commit is on no branch.
import { runGitFree, runGitHidden } from "./git-run.ts";
import { readMergeTree } from "./merge-tree.ts";

/** What a step reads of git's answer. */
interface Answer {
  code: number | null;
  out: string;
}

/** The git calls, one at a time: what to run next, given what the last one said. */
function* steps(
  base: string,
  tip: string,
): Generator<string[], string | undefined, Answer> {
  const all = yield ["merge-base", "--all", base, tip];
  if (all.code !== 0) return undefined;
  const [first, ...rest] = all.out.split(/\s+/).filter(Boolean);
  let fork = first;
  for (const next of rest) {
    const from = fork as string;
    // Exit 1 is two bases that conflict: the markers stay in the tree, so such a file reads as changed.
    const merged = yield [
      "merge-tree",
      "--write-tree",
      "--no-messages",
      from,
      next,
    ];
    if (merged.code !== 0 && merged.code !== 1) return undefined;
    const made = yield [
      "-c",
      "user.name=fleetctl",
      "-c",
      "user.email=fleetctl@localhost",
      "commit-tree",
      readMergeTree(merged.out).tree,
      "-p",
      from,
      "-p",
      next,
      "-m",
      "merged merge bases",
    ];
    if (made.code !== 0) return undefined;
    fork = made.out.trim();
  }
  return fork;
}

/** The commit to compare `tip` with for what it changed since it left `base`; undefined when git cannot tell. */
export function forkPoint(
  dir: string,
  base: string,
  tip: string,
): string | undefined {
  const s = steps(base, tip);
  let step = s.next();
  while (!step.done) step = s.next(runGitHidden(dir, step.value));
  return step.value;
}

/** Whether `tip` changed no file since it left `base`; false when git cannot tell. */
export function changesNothing(
  dir: string,
  base: string,
  tip: string,
): boolean {
  const from = forkPoint(dir, base, tip);
  return (
    from !== undefined &&
    runGitHidden(dir, ["diff", "--quiet", from, tip]).code === 0
  );
}

/** {@link forkPoint} for a caller that must not hold up the process while git runs. */
export async function forkPointAsync(
  dir: string,
  base: string,
  tip: string,
  timeoutMs: number,
): Promise<string | undefined> {
  const s = steps(base, tip);
  let step = s.next();
  while (!step.done)
    step = s.next(await runGitFree(dir, step.value, timeoutMs));
  return step.value;
}
