// The commit a Task's branch is on (task P29.SS2.SH1.T1). On its own, so the plan store can ask without an import circle.
import { runGitHidden } from "./git-run.ts";

/** What an accept names as its commit when the Task had no branch there. */
export const NO_BRANCH = "none";

/** The head of a Task's branch: the local branch, else origin's copy of it; undefined when neither is here. */
export function branchHead(root: string, task: string): string | undefined {
  for (const ref of [
    `refs/heads/fleet/cmd/${task}`,
    `refs/remotes/origin/fleet/cmd/${task}`,
  ]) {
    const r = runGitHidden(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${ref}^{commit}`,
    ]);
    if (r.code === 0 && r.out !== "") return r.out;
  }
  return undefined;
}
