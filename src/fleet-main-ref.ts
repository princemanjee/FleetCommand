// `refs/fleet/main`: what the Linux containers' keepers install (task P10.SS1.SH1.T216).
//
// The keepers (containers/linux/fleet-install.sh) used to install the Mac checkout's LOCAL `main`, which moved only
// when someone ran `git fetch origin main:main` there, and the clone they made followed whatever branch the owner
// had checked out (fc-kali sat on feat/kali-desktop). Now the Mac's watcher keeps one ref, `refs/fleet/main`, at
// origin's `main`; the keepers read that ref and nothing else. The fetch writes only refs/fleet/main and
// refs/remotes/origin/main: it never touches a local branch, the index or the working tree, so the owner's working
// branch is left alone.
import { spawnSync } from "node:child_process";

/** The ref the keepers install. */
export const FLEET_MAIN_REF = "refs/fleet/main";
/** How often the watcher moves the ref. The keepers look every 2 minutes, so a push reaches them within about 5. */
export const FLEET_MAIN_EVERY_MS = 120_000;

export type GitRun = (args: string[]) => {
  status: number | null;
  stdout: string;
  stderr: string;
};

export interface FleetMainResult {
  /** `moved`: the ref changed; `same`: already at origin's main; `failed`: the fetch did not work. */
  state: "moved" | "same" | "failed";
  sha?: string;
  detail: string;
}

function realGit(repo: string): GitRun {
  return (args) => {
    const r = spawnSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
    });
    return {
      status: r.status,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? (r.error ? String(r.error.message) : ""),
    };
  };
}

/** Fetch origin's main into refs/fleet/main (forced: it mirrors origin) and say whether it moved. */
export function syncFleetMain(
  repo: string,
  git: GitRun = realGit(repo),
): FleetMainResult {
  const read = () => {
    const r = git([
      "rev-parse",
      "--verify",
      "-q",
      `${FLEET_MAIN_REF}^{commit}`,
    ]);
    return r.status === 0 ? r.stdout.trim() : undefined;
  };
  const before = read();
  const f = git([
    "fetch",
    "--quiet",
    "--no-tags",
    "origin",
    `+refs/heads/main:${FLEET_MAIN_REF}`,
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  if (f.status !== 0)
    return {
      state: "failed",
      detail: `git fetch origin main failed: ${(f.stderr || f.stdout).trim().split("\n").pop() ?? ""}`,
    };
  const after = read();
  if (after === undefined)
    return {
      state: "failed",
      detail: `${FLEET_MAIN_REF} is not there after the fetch`,
    };
  return after === before
    ? {
        state: "same",
        sha: after,
        detail: `${FLEET_MAIN_REF} is at ${after.slice(0, 8)}`,
      }
    : {
        state: "moved",
        sha: after,
        detail: `${FLEET_MAIN_REF} ${before ? before.slice(0, 8) : "(new)"} -> ${after.slice(0, 8)}`,
      };
}
