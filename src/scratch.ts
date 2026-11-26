// Scratch and test copies live outside every git repository (ticket 06): an agent started
// inside a folder that sits in another repo would load that repo's contract, because Claude
// Code reads `CLAUDE.md` in every folder above the one it starts in.
// Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { topLevelQuick } from "./git-disk.ts";

export class ScratchError extends Error {}

/** The top folder of the git repository that holds `dir` (or its nearest existing parent), or null. */
export function enclosingRepo(dir: string): string | null {
  let start = dir;
  while (!existsSync(start)) {
    const up = dirname(start);
    if (up === start) return null;
    start = up;
  }
  const quick = topLevelQuick(start);
  if (quick !== null) return quick;
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: start,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return null;
  const top = r.stdout.trim();
  return top === "" ? null : top;
}

/** Throw when `dir` would be inside a git repository. */
export function assertOutsideRepos(dir: string): void {
  const repo = enclosingRepo(dir);
  if (repo !== null)
    throw new ScratchError(
      `${dir} is inside the git repository ${repo}; scratch copies must be outside every repository`,
    );
}

/** Make a scratch folder under `parent` (default: the system temp folder), refusing one inside a repository. */
export function scratchDir(prefix: string, parent: string = tmpdir()): string {
  assertOutsideRepos(parent);
  const dir = mkdtempSync(join(parent, prefix));
  try {
    assertOutsideRepos(dir);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return dir;
}
