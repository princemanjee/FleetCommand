// Step 4, committing, pushing and merging, of `fleetctl project deregister` (spec part 4.6). Wired in
// by src/project-deregister.ts. Every branch is pushed, and every accepted Mission that is not on the
// default branch goes through the landing queue once. One that cannot merge stays pushed and unmerged,
// noted in the run's input with the landing's own reason, and the run goes on. What step 2 committed for a
// stopped agent and held back stays unpushed and unmerged unless the repository is private. Nothing is
// forced, no branch is deleted and no agent is started. What a later try can mend, such as an origin out of reach,
// stops the run.
import { BERTH_BRANCH_PREFIX, defaultBase } from "./berth.ts";
import { hasOrigin, pushBranches } from "./berth-push.ts";
import { loadCharter } from "./charter.ts";
import { openBranches } from "./clashes.ts";
import { heldBack } from "./dereg-stop.ts";
import { runGitFree } from "./git-run.ts";
import {
  cancelLanding,
  enqueueLanding,
  type LandOptions,
  landElsewhereAt,
  readLandQueue,
  realRun,
  runLandQueue,
} from "./land.ts";
import { readMergeTree } from "./merge-tree.ts";
import { mergedProof } from "./merged-proof.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import type { ProjectRun } from "./project-runs.ts";
import { publicPushProblem, repoVisibility } from "./repo-visibility.ts";

/** A finished Mission that could not be merged: `run.input.unmerged`. */
export interface Unmerged {
  mission: string;
  branch: string;
  /** The branch's last commit; null when neither this machine nor origin has the branch. */
  commit: string | null;
  /** The landing's own words. */
  reason: string;
}

/**
 * A branch left unpushed: it needs force, holds a private file or work nobody looked at, or is the default branch where the
 * charter's `land.push` is off. Kept in `run.input.unpushed`.
 */
export interface Unpushed {
  branch: string;
  reason: string;
}

export interface LandingDeps extends LandOptions {
  /** How long another process's landing is waited for. */
  waitMs?: number;
  pollMs?: number;
}

const NET_MS = 5 * 60_000;
/** Branches in one push, so that the command line stays short enough for Windows. */
const CHUNK = 40;
const WAIT_MS = 2 * 3600_000;
const POLL_MS = 5000;
/** What a landing adds to its reason when it wanted a catch-up worker; none is started here. */
const NO_WORKER = "; the catch-up worker could not be sent";

const git = (root: string, args: string[], timeoutMs?: number) =>
  runGitFree(root, args, timeoutMs, { GIT_TERMINAL_PROMPT: "0" });

const isIn = async (root: string, commit: string, other: string) =>
  (await git(root, ["merge-base", "--is-ancestor", commit, other])).code === 0;

/** Branch name to commit, from lines of a commit and a full ref name. */
function heads(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const [commit, ref] = line.split(/\s+/);
    if (commit && ref?.startsWith("refs/heads/"))
      found.set(ref.slice("refs/heads/".length), commit);
  }
  return found;
}

/** Branches whose work no one has looked at, and why they are not made public. */
interface Held {
  branches: string[];
  reason: string;
}

/** What step 2 held back, while the repository is not known to be private. */
function stillHeld(run: ProjectRun, root: string): Held {
  const none = { branches: [], reason: "" };
  const branches = heldBack(run);
  if (branches.length === 0) return none;
  const visibility = repoVisibility(root);
  if (visibility === "private") return none;
  return {
    branches,
    reason: `unfinished work nobody looked at; the repository is ${visibility === "public" ? "public" : "not known to be private"}`,
  };
}

/** Whether pushing `branch` would carry held work: it is such a branch, or was made from one. */
async function carriesHeld(
  root: string,
  branch: string,
  tip: string,
  held: Held,
): Promise<boolean> {
  if (held.branches.includes(branch)) return true;
  for (const b of held.branches)
    if (await isIn(root, `refs/heads/${b}`, tip)) return true;
  return false;
}

/** Push the branches `wanted` picks that origin lacks. Throws when origin cannot be read or refuses. */
async function pushAll(
  root: string,
  wanted: (branch: string) => boolean,
  held: Held,
): Promise<{ pushed: number; unpushed: Unpushed[] }> {
  const ask = async (args: string[]): Promise<string> => {
    const r = await git(root, args, NET_MS);
    if (r.code === 0) return r.out;
    const said = r.err.replace(/(:\/\/)[^@/\s'"]+@/g, "$1***@");
    throw new Error(
      `origin could not be read: ${said || `git exited ${r.code}`}`,
    );
  };
  // Every commit of origin's branches, so that each can be compared; no name here is taken away.
  await ask([
    "fetch",
    "--quiet",
    "--no-prune",
    "origin",
    "+refs/heads/*:refs/remotes/origin/*",
  ]);
  const theirs = heads(await ask(["ls-remote", "--heads", "origin"]));
  const here = await git(root, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    "refs/heads/",
  ]);
  if (here.code !== 0)
    throw new Error(`git could not list the branches: ${here.err}`);

  const push: string[] = [];
  const unpushed: Unpushed[] = [];
  for (const [branch, tip] of heads(here.out)) {
    if (!wanted(branch)) continue;
    const there = theirs.get(branch);
    if (there !== undefined) {
      if (await isIn(root, tip, there)) continue;
      if (!(await isIn(root, there, tip))) {
        unpushed.push({
          branch,
          reason: `origin's ${branch} has commits this one lacks; nothing was forced`,
        });
        continue;
      }
    }
    const refused = (await carriesHeld(root, branch, tip, held))
      ? held.reason
      : publicPushProblem(root, [`refs/heads/${branch}`]);
    if (refused === undefined) push.push(branch);
    else unpushed.push({ branch, reason: refused });
  }
  for (let i = 0; i < push.length; i += CHUNK) {
    const r = await pushBranches(root, push.slice(i, i + CHUNK), NET_MS);
    if ("error" in r) throw new Error(`the push failed: ${r.error}`);
  }
  return { pushed: push.length, unpushed };
}

/** The tip of a Mission's branch, here or else on origin. */
async function tipOf(root: string, branch: string): Promise<string | null> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const r = await git(root, ["rev-parse", "--verify", "--quiet", ref]);
    if (r.code === 0) return r.out;
  }
  return null;
}

/** Whether merging `tip` into the default branch, here or as origin has it, would change nothing. */
async function isOnMain(
  root: string,
  main: string,
  tip: string,
): Promise<boolean> {
  for (const ref of [`refs/heads/${main}`, `refs/remotes/origin/${main}`]) {
    if (await isIn(root, tip, ref)) return true;
    // A squash leaves the branch's commits off the default branch, and its content on it.
    const tree = await git(root, ["rev-parse", "--verify", `${ref}^{tree}`]);
    if (tree.code !== 0) continue;
    const merged = await git(root, ["merge-tree", "--write-tree", ref, tip]);
    if (merged.code === 0 && readMergeTree(merged.out).tree === tree.out)
      return true;
  }
  return false;
}

/** The accepted Missions whose work is not known to be on the default branch, in the order accepted. */
async function toLand(root: string): Promise<string[]> {
  const waiting = new Set(
    readLandQueue(root)
      .filter((e) => e.state !== "landed")
      .map((e) => e.task),
  );
  const open = (await openBranches(root, { landing: true })).branches;
  const notLanded = (i: PlanItem): boolean => {
    if (i.status !== "done" || waiting.has(i.id)) return true;
    if (!open.has(i.id)) return false;
    // A done Mission whose branch has commits of its own may have been squashed: only a sure no counts.
    const since = Date.parse(i.started ?? "") || undefined;
    const proof = mergedProof(root, i.id, { since });
    return !proof.merged && !proof.unknown;
  };
  return (
    (readPlan(root)?.items ?? [])
      .filter((i) => i.level === "task" && i.accepted && !i.withdrawn)
      .filter(notLanded)
      // One that another Mission's merge carries comes after it.
      .sort(
        (a, b) =>
          Number(a.lands_with !== undefined) -
            Number(b.lands_with !== undefined) ||
          (a.accepted?.at ?? "").localeCompare(b.accepted?.at ?? ""),
      )
      .map((i) => i.id)
  );
}

/** The landing queue as this step runs it: no branch leaves origin and no agent is started. */
function queueOptions(deps: LandingDeps): LandOptions {
  const run = deps.run ?? realRun;
  return {
    ...deps,
    run: async (cmd, args, o) =>
      cmd === "git" && args[0] === "push" && args.includes("--delete")
        ? { code: 1, output: "de-registering a project deletes no branch" }
        : run(cmd, args, o),
    dispatchCatchup: async () => {
      throw new Error("the project is being de-registered");
    },
  };
}

/** Run the queue until nothing waits in it; resolves with the Missions this process tried. */
async function runQueue(
  root: string,
  deps: LandingDeps,
  o: LandOptions,
): Promise<Set<string>> {
  const tried = new Set<string>();
  const until = Date.now() + (deps.waitMs ?? WAIT_MS);
  for (;;) {
    const r = await runLandQueue(root, o);
    for (const id of r.landed) tried.add(id);
    for (const { task } of [...r.stuck, ...r.passed]) tried.add(task);
    const left = readLandQueue(root).some(
      (e) => e.state === "queued" || e.state === "landing",
    );
    if (!r.busy && !left) return tried;
    if (Date.now() >= until)
      throw new Error("another landing of this project has not ended");
    await Bun.sleep(deps.pollMs ?? POLL_MS);
  }
}

/** Put each Mission through the queue once; resolves with why some were never let on it. */
async function landOnce(
  root: string,
  missions: string[],
  deps: LandingDeps,
): Promise<Map<string, string>> {
  const o = queueOptions(deps);
  // The agents are stopped, so an entry that waits for its catch-up worker would wait for ever.
  for (const e of readLandQueue(root))
    if (e.state === "catching-up") await cancelLanding(root, e.task, o);
  // What waits already goes first, so that no other process is at work on the queue when ours join it.
  const tried = await runQueue(root, deps, o);
  const refused = new Map<string, string>();
  for (const id of missions) {
    if (tried.has(id)) continue;
    try {
      // The merge itself says what conflicts. Asked here, a clean Mission would be refused over one
      // ahead of it that stays unmerged.
      await enqueueLanding(root, id, { ...o, clashChecked: true });
    } catch (e) {
      refused.set(id, e instanceof Error ? e.message : String(e));
    }
  }
  await runQueue(root, deps, o);
  return refused;
}

const some = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export async function landAndPush(
  run: ProjectRun,
  deps: LandingDeps = {},
): Promise<string> {
  const root = run.projectPath;
  if (root === null) throw new Error("the run names no folder");
  const main = defaultBase(root).replace(/^origin\//, "");
  const origin = await hasOrigin(root);

  // First, so that whatever a landing does its branch is on origin.
  let pushed = 0;
  const unpushed: Unpushed[] = [];
  const held = stillHeld(run, root);
  const push = async (wanted: (branch: string) => boolean) => {
    const r = await pushAll(root, wanted, held);
    pushed += r.pushed;
    unpushed.push(...r.unpushed);
  };
  if (origin) await push((b) => b !== main);

  // What this run has tried before is not tried again; one that reached main since is no longer noted.
  const unmerged: Unmerged[] = [];
  for (const u of (run.input.unmerged ?? []) as Unmerged[])
    if (u.commit === null || !(await isOnMain(root, main, u.commit)))
      unmerged.push(u);
  const noted = new Set(unmerged.map((u) => u.mission));
  let missions = (await toLand(root)).filter((id) => !noted.has(id));
  // A landing pushes main, and the held work with it.
  if (origin)
    for (const branch of held.branches) {
      const mission = branch.slice(BERTH_BRANCH_PREFIX.length);
      if (!missions.includes(mission)) continue;
      await cancelLanding(root, mission, queueOptions(deps));
      missions = missions.filter((id) => id !== mission);
      const commit = await tipOf(root, branch);
      unmerged.push({ mission, branch, commit, reason: held.reason });
    }

  const away = landElsewhereAt(root, deps);
  if (away !== undefined) {
    const waiting: string[] = [];
    for (const id of missions) {
      const tip = await tipOf(root, `${BERTH_BRANCH_PREFIX}${id}`);
      if (tip === null || !(await isOnMain(root, main, tip))) waiting.push(id);
    }
    if (waiting.length > 0)
      throw new Error(
        `${waiting.join(", ")} ${waiting.length === 1 ? "waits" : "wait"} to land: ${away}; go on once that is done`,
      );
    missions = [];
  }

  const refused =
    missions.length > 0
      ? await landOnce(root, missions, deps)
      : new Map<string, string>();
  const left = new Map(
    readLandQueue(root)
      .filter((e) => e.state !== "landed")
      .map((e) => [e.task, e]),
  );
  const noBranch: string[] = [];
  const troubles: string[] = [];
  let landed = 0;
  for (const id of missions) {
    const branch = `${BERTH_BRANCH_PREFIX}${id}`;
    const commit = await tipOf(root, branch);
    const entry = left.get(id);
    const said = refused.get(id) ?? entry?.reason?.split(NO_WORKER)[0];
    if (commit !== null && (await isOnMain(root, main, commit))) {
      landed++;
      if (said !== undefined && entry?.step !== "merge")
        troubles.push(
          `${id} is on ${main}, but its landing stopped after the merge: ${said}`,
        );
    } else if (commit === null && said === undefined) noBranch.push(id);
    else
      unmerged.push({
        mission: id,
        branch,
        commit,
        reason: said ?? `its landing ended without putting it on ${main}`,
      });
  }
  // Noted before the last push, which may stop the run.
  run.input.unmerged = unmerged;

  if (origin) {
    if (loadCharter(root, deps).charter.land.push)
      await push((b) => b === main);
    else if (
      !(await isIn(root, `refs/heads/${main}`, `refs/remotes/origin/${main}`))
    )
      unpushed.push({
        branch: main,
        reason: "land.push is off in the project's charter",
      });
  }
  run.input.unpushed = unpushed;

  const lines = [
    origin
      ? `${some(pushed, "branch", "branches")} pushed`
      : "nothing pushed: no origin",
  ];
  if (landed > 0) lines.push(`${some(landed, "finished Mission")} landed`);
  if (noBranch.length > 0)
    lines.push(`no branch to merge for ${noBranch.join(", ")}`);
  if (unmerged.length > 0)
    lines.push(
      `${unmerged.length} left unmerged: ${unmerged.map((u) => `${u.mission} (${u.branch}): ${u.reason}`).join("; ")}`,
    );
  for (const u of unpushed) lines.push(`not pushed: ${u.branch} (${u.reason})`);
  return [...lines, ...troubles].join("; ");
}
