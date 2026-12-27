// Origin's default branch, read before a Task's branch is judged (task P29.SS2.SH1.T1). On 25 Dec the PC's checkout was
// 41 commits behind and the ROG's 30: a branch that had merged origin's main then seemed to change every file of those
// commits. Which ref a branch is compared with is `newestBase` (src/berth.ts); `originBase` answers only whether work
// has landed, which this machine's own branch cannot say: only the owner or the First Mate moves origin's.
import { defaultBase, fetchBase } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";

/** An origin that does not answer holds a command up this long, once. */
export const FETCH_MS = 5_000;
/** One fetch serves every look at a repository within this time (the watcher looks at many Tasks in a row). */
const FRESH_MS = 30_000;
/** After a fetch that failed, origin is left alone this long: a command asks once, the watcher now and then. */
const FAILED_MS = 5 * 60_000;
const asked = new Map<string, { at: number; ok: boolean }>();

/** The default branch's name, without `origin/`. */
const baseName = (root: string) => defaultBase(root).replace(/^origin\//, "");

/** The branch work lands on: `origin/<default branch>`, or the local one in a repository origin has none of. */
export function originBase(root: string): string {
  const name = baseName(root);
  const ref = `refs/remotes/origin/${name}`;
  return runGitHidden(root, ["rev-parse", "--verify", "--quiet", ref]).code ===
    0
    ? `origin/${name}`
    : name;
}

/**
 * Fetch origin's default branch, which moves no local branch and no file. True when it was fetched now, so a look made
 * before is worth making again; false with no origin, when it cannot be reached, or when it was asked a moment ago.
 */
export function freshenOrigin(root: string): boolean {
  const last = asked.get(root);
  if (
    last !== undefined &&
    Date.now() - last.at < (last.ok ? FRESH_MS : FAILED_MS)
  )
    return false;
  if (runGitHidden(root, ["remote", "get-url", "origin"]).code !== 0)
    return false;
  const name = baseName(root);
  const ok = fetchBase(root, name, FETCH_MS) === undefined;
  asked.set(root, { at: Date.now(), ok });
  return ok;
}

/** What to say when the last fetch of a repository's default branch failed, or undefined when it did not. */
export function originUnreached(root: string): string | undefined {
  return asked.get(root)?.ok === false
    ? `${baseName(root)} could not be fetched from origin, so the branch was compared with the copy already on this machine`
    : undefined;
}
