// Step 2 of `fleetctl project new` (spec part 4.2): the private GitHub repository, then a push of
// main. Called by src/project-new.ts only when --no-github was not given.
//
// GitHub is asked through its command line (`gh`, or `$FLEETCTL_GH`). The repository is always
// private. A refusal stops the step in GitHub's own words. The step can be run again: the repository
// it made is kept with the run, and `origin` stays only once main is pushed.
// `fleetctl project go-on <run> --without-github` passes the step over.
import { spawnSync } from "node:child_process";
import { runGitHidden } from "./git-run.ts";
import { type Platform, programInvocation } from "./paths.ts";
import type { ProjectRun, StepOutcome } from "./project-runs.ts";
import { findGh, githubSlug } from "./repo-visibility.ts";
import { runningTest } from "./test-guard.ts";

const GH_MS = 60_000;
const PUSH_MS = 10 * 60_000;

/** `gh`'s answer; throws with what it said when it refuses. */
function gh(args: string[]): string {
  const standIn = process.env.FLEETCTL_GH;
  // A test that reaches this step without a stand-in would make a repository on the real account.
  if (!standIn && runningTest() !== null)
    throw new Error("a test asks GitHub only through a stand-in (FLEETCTL_GH)");
  // A `.cmd` shim is started through cmd.exe.
  const call = programInvocation(
    standIn || findGh(),
    args,
    process.platform as Platform,
  );
  const r = spawnSync(call.command, call.args, {
    encoding: "utf8",
    windowsHide: true,
    windowsVerbatimArguments: call.windowsVerbatimArguments,
    timeout: GH_MS,
  });
  if (r.error) throw new Error(`gh could not be run: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(
      r.stderr.trim() || r.stdout.trim() || `gh ended with ${r.status}`,
    );
  return r.stdout.trim();
}

/** Makes the repository once; its address is kept with the run. */
function repository(run: ProjectRun): string {
  const made = run.input.githubRepository;
  if (typeof made === "string") return made;
  const said = gh(["repo", "create", run.project, "--private"]);
  const url = said.match(/https:\/\/github\.com\/\S+/)?.[0];
  if (!url) throw new Error(`gh gave no address for the repository: ${said}`);
  run.input.githubRepository = url;
  return url;
}

export function createGithubRepository(run: ProjectRun): StepOutcome {
  const dir = run.projectPath;
  if (dir === null) throw new Error("the run names no folder");
  const git = (args: string[], timeoutMs?: number) =>
    runGitHidden(dir, args, timeoutMs, { GIT_TERMINAL_PROMPT: "0" });
  const must = (args: string[], timeoutMs?: number): void => {
    const r = git(args, timeoutMs);
    if (r.code !== 0) throw new Error(r.err || `git ${args[0]} failed`);
  };

  if (run.input.withoutGithub === true) {
    const why = "--without-github was given";
    const made = run.input.githubRepository;
    if (typeof made !== "string") return { passedOver: why };
    // `origin` is still there only when a run ended in the middle of the push.
    git(["remote", "remove", "origin"]);
    return {
      passedOver: `${why}; the private repository ${githubSlug(made) ?? made} was made, kept on GitHub, not connected`,
    };
  }

  const url = repository(run);
  const slug = githubSlug(url);
  if (slug === undefined) throw new Error(`not a GitHub address: ${url}`);
  const address =
    gh(["config", "get", "git_protocol"]) === "ssh"
      ? `git@github.com:${slug}.git`
      : `https://github.com/${slug}.git`;

  const has = git(["config", "--get", "remote.origin.url"]).code === 0;
  must(["remote", has ? "set-url" : "add", "origin", address]);
  try {
    must(["push", "-q", "-u", "origin", "main"], PUSH_MS);
  } catch (e) {
    git(["remote", "remove", "origin"]);
    throw e;
  }
  return `made the private repository ${slug} and pushed main`;
}
