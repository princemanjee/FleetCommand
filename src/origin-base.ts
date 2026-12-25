// What a Task's branch is compared with (task P29.SS2.SH1.T1): origin's default branch, never this machine's local
// one. On 25 Dec the PC's checkout was 41 commits behind and the ROG's 30: a branch that had merged origin's main then
// seemed to change every file of those commits, and an honest accept was refused for window proof it did not need.
import { defaultBase } from "./berth.ts";
import { runGitHidden } from "./git-run.ts";

const FETCH_MS = 30_000;
/** One fetch serves every look at a repository within this time (the watcher looks at many Tasks in a row). */
const FRESH_MS = 30_000;
const fetched = new Map<string, number>();

/** The default branch's name, without `origin/`. */
const baseName = (root: string) => defaultBase(root).replace(/^origin\//, "");

/** The ref a branch is compared with: `origin/<default branch>`, or the local one in a repository origin has none of. */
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
 * before is worth making again; false with no origin, when it cannot be reached, or when it was fetched a moment ago.
 */
export function freshenOrigin(root: string, now = Date.now()): boolean {
  if (now - (fetched.get(root) ?? Number.NEGATIVE_INFINITY) < FRESH_MS)
    return false;
  if (runGitHidden(root, ["remote", "get-url", "origin"]).code !== 0)
    return false;
  const name = baseName(root);
  const r = runGitHidden(
    root,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${name}:refs/remotes/origin/${name}`,
    ],
    FETCH_MS,
    { GIT_TERMINAL_PROMPT: "0" },
  );
  if (r.code !== 0) return false;
  fetched.set(root, now);
  return true;
}
