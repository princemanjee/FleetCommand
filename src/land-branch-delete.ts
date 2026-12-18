// Task P10.SS1.SH1.T125: a landed task's branch leaves origin. Every landing pushed the task branch (each
// `fleetctl report` does), so 266 `fleet/cmd/*` branches stayed on the public origin after their work was in main.
// A remote branch is deleted only when its tip is already in origin's default branch; one not merged is never
// touched. The bulk clean (`fleetctl land clean-branches`) goes further: it deletes only a branch that a merge
// commit in origin's default branch names, so a fresh branch that has no commits yet is never mistaken for a merged one.
type Ran = { code: number; output: string };
type Run = (
  cmd: string,
  args: string[],
  o: { cwd: string; timeoutMs?: number },
) => Promise<Ran>;

const TIMEOUT_MS = 2 * 60_000;
const CHUNK = 40;
export const TASK_BRANCH_GLOB = "fleet/cmd/";

const tail = (s: string): string => s.trim().split("\n").slice(-3).join(" | ");

/** Delete one task's remote branch when it is merged into origin's `base`. Returns the line to print. */
export async function deleteLandedBranch(
  root: string,
  branch: string,
  base: string,
  run: Run,
): Promise<string> {
  const git = (args: string[]) =>
    run("git", args, { cwd: root, timeoutMs: TIMEOUT_MS });
  const tip = await git(["ls-remote", "--heads", "origin", branch]);
  if (tip.code !== 0)
    return `origin branch ${branch} left as it is: ls-remote failed: ${tail(tip.output)}`;
  if (tip.output.trim() === "")
    return `origin has no ${branch}; nothing to delete`;
  const f = await git([
    "fetch",
    "origin",
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    `+refs/heads/${base}:refs/remotes/origin/${base}`,
  ]);
  if (f.code !== 0)
    return `origin branch ${branch} left as it is: fetch failed: ${tail(f.output)}`;
  const merged = await git([
    "merge-base",
    "--is-ancestor",
    `refs/remotes/origin/${branch}`,
    `refs/remotes/origin/${base}`,
  ]);
  if (merged.code !== 0)
    return `origin branch ${branch} left as it is: not merged into origin/${base}`;
  const d = await git(["push", "origin", "--delete", branch]);
  return d.code === 0
    ? `deleted origin branch ${branch} (merged into ${base})`
    : `origin branch ${branch} left as it is: delete failed: ${tail(d.output)}`;
}

export interface CleanResult {
  deleted: string[];
  kept: number;
  problems: string[];
}

/** Delete every `fleet/cmd/*` branch on origin that a merge commit in origin's `base` names. */
export async function cleanMergedBranches(
  root: string,
  base: string,
  run: Run,
  o: { dryRun?: boolean } = {},
): Promise<CleanResult> {
  const git = (args: string[]) =>
    run("git", args, { cwd: root, timeoutMs: TIMEOUT_MS });
  const out: CleanResult = { deleted: [], kept: 0, problems: [] };
  const f = await git([
    "fetch",
    "origin",
    `+refs/heads/${base}:refs/remotes/origin/${base}`,
    `+refs/heads/${TASK_BRANCH_GLOB}*:refs/remotes/origin/${TASK_BRANCH_GLOB}*`,
  ]);
  if (f.code !== 0) {
    out.problems.push(`fetch failed: ${tail(f.output)}`);
    return out;
  }
  const merged = await git([
    "for-each-ref",
    "--format=%(refname:strip=3)",
    `--merged=refs/remotes/origin/${base}`,
    `refs/remotes/origin/${TASK_BRANCH_GLOB}`,
  ]);
  const all = await git([
    "for-each-ref",
    "--format=%(refname:strip=3)",
    `refs/remotes/origin/${TASK_BRANCH_GLOB}`,
  ]);
  const log = await git([
    "log",
    "--merges",
    "--format=%s",
    `refs/remotes/origin/${base}`,
  ]);
  if (merged.code !== 0 || all.code !== 0 || log.code !== 0) {
    out.problems.push(
      `could not list branches: ${tail(merged.output + all.output + log.output)}`,
    );
    return out;
  }
  const named = new Set<string>();
  for (const m of log.output.matchAll(/Merge branch '([^']+)'/g))
    named.add(m[1] as string);
  const mergedSet = new Set(
    merged.output
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean),
  );
  const names = all.output
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const doomed = names.filter((n) => mergedSet.has(n) && named.has(n));
  out.kept = names.length - doomed.length;
  if (o.dryRun === true) {
    out.deleted = doomed;
    return out;
  }
  for (let i = 0; i < doomed.length; i += CHUNK) {
    const chunk = doomed.slice(i, i + CHUNK);
    const d = await git(["push", "origin", "--delete", ...chunk]);
    if (d.code === 0) out.deleted.push(...chunk);
    else {
      out.problems.push(
        `delete of ${chunk.length} branches failed: ${tail(d.output)}`,
      );
      out.kept += chunk.length;
    }
  }
  return out;
}
