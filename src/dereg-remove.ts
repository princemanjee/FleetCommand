// Step 6, taking the project off the lists, of `fleetctl project deregister` (spec parts 4.6 and
// 4.8). Wired in by src/project-deregister.ts.
//
// In order: every branch another reachable machine alone holds is pushed there; isolated copies
// whose work is on main are put away; the project leaves this machine's list, and the mark of that
// (src/project-marks.ts) is sent to the other machines; the two lists of branches go into the run's
// record and into the run's last message. No folder, plan or branch is deleted. Each part looks at
// what is already so, so the step can be run again.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  BERTH_BRANCH_PREFIX,
  berthRootOf,
  berthTaskOfWorktree,
  isClean,
  listWorktrees,
  newestBase,
  removeWorktree,
} from "./berth.ts";
import { emptyRoster } from "./fleet-roster.ts";
import { onThisMachine } from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import {
  getFleetHome,
  readSpacedockRegistry,
  registryKey,
  setAsideUnreadableRegistry,
  type SpacedockRecord,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import type { Platform } from "./paths.ts";
import { readPlan } from "./plan-store.ts";
import {
  markDeregistered,
  type OwnBranches,
  ownBranchPush,
} from "./project-marks.ts";
import type { ProjectRun, StepDefinition } from "./project-runs.ts";
import { repoVisibility } from "./repo-visibility.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { execSender } from "./sector-members.ts";

const platform = process.platform as Platform;
const GIT_MS = 120_000;

const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0] ?? "";
const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** A git read that must work. */
function git(cwd: string, args: string[]): string {
  const r = runGitHidden(cwd, args, GIT_MS, { GIT_TERMINAL_PROMPT: "0" });
  if (r.code !== 0)
    throw new Error(`git ${args[0]} failed: ${why(r.err) || r.code}`);
  return r.out.trim();
}

// ---------------------------------------------------------------------------
// The other machines

/** Runs a program on one machine: what it printed, and whether it ended well. */
async function there(
  client: HcClient,
  machine: string,
  argv: string[],
): Promise<{ out: string; err: string; ok: boolean }> {
  const r = await execOnSector(client, argv, { on: machine, timeout: 120 });
  const text = (b: Uint8Array) => Buffer.from(b).toString("utf8").trim();
  return { out: text(r.stdout), err: text(r.stderr), ok: r.code === 0 };
}

/** The project's folder on another machine, undefined when that machine does not list it. */
async function folderThere(
  client: HcClient,
  machine: string,
  run: ProjectRun,
  root: string,
): Promise<string | undefined> {
  const program = await fleetctlOn(client, machine, remoteProgram(process.env));
  const r = await there(client, machine, [
    program,
    "spacedock",
    "ls",
    "--json",
  ]);
  if (!r.ok) throw new Error(why(r.err) || "its list could not be read");
  const list = JSON.parse(r.out) as SpacedockRecord[];
  const folder = (p: string) => p.split(/[\\/]/).filter(Boolean).pop();
  return list.find(
    (s) =>
      s.exists && s.name === run.project && folder(s.path) === basename(root),
  )?.path;
}

/** `ownBranchPush` run in `path` on another machine. */
async function pushThere(
  client: HcClient,
  machine: string,
  path: string,
  o: { isPrivate: () => boolean; publicPush: boolean },
): Promise<OwnBranches> {
  const push = ownBranchPush(o);
  try {
    let step = push.next();
    while (!step.done)
      step = push.next(
        await there(client, machine, ["git", "-C", path, ...step.value]),
      );
    return step.value;
  } catch (e) {
    throw new Error(`${machine} ${why(e)}`);
  }
}

interface Others {
  /** The machines that answered. */
  reached: string[];
  /** `name (why)` for each that did not. */
  missed: string[];
  /** `branch on machine` for each not pushed to a repository that is not private. */
  kept: string[];
}

/** Runs `work` with the core, or says why no other machine could be asked. */
async function withCore<T>(work: (client: HcClient) => Promise<T>) {
  const session = await connectHc({ timeoutMs: 5000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    return await work(client);
  } finally {
    session.close();
  }
}

/** Whether the run recorded a yes to pushing to a repository that is not private. */
const publicPushAllowed = (run: ProjectRun): boolean =>
  run.input.publicPush === true;

/** Step 1 of this step: what another machine alone holds goes to origin. A failed push stops it. */
async function pushFromOthers(run: ProjectRun, root: string): Promise<Others> {
  const others: Others = { reached: [], missed: [], kept: [] };
  let pushing = false;
  try {
    await withCore(async (client) => {
      for (const m of (await listSectors(client)).machines) {
        if (m.temporary === true || onThisMachine(m.target)) continue;
        if (m.state !== "connected") {
          others.missed.push(`${m.name} (${m.state})`);
          continue;
        }
        let path: string | undefined;
        try {
          path = await folderThere(client, m.name, run, root);
        } catch (e) {
          others.missed.push(`${m.name} (${why(e)})`);
          continue;
        }
        others.reached.push(m.name);
        if (path === undefined) continue;
        pushing = true;
        const own = await pushThere(client, m.name, path, {
          isPrivate: () => repoVisibility(root) === "private",
          publicPush: publicPushAllowed(run),
        });
        others.kept.push(...own.kept.map((b) => `${b} on ${m.name}`));
        pushing = false;
      }
    });
  } catch (e) {
    if (pushing) throw e;
    others.missed.push(`the other machines (${why(e)})`);
  }
  return others;
}

/** The removal's mark goes to each machine that answered, which takes the project off its list. */
async function sendMarks(others: Others): Promise<void> {
  if (others.reached.length === 0) return;
  await withCore(async (client) => {
    const send = execSender(client);
    for (const machine of others.reached) {
      let failed: string | undefined;
      try {
        const answer = await send(machine, emptyRoster());
        if ("reason" in answer) failed = answer.reason;
      } catch (e) {
        failed = why(e);
      }
      if (failed !== undefined) others.missed.push(`${machine} (${failed})`);
    }
  });
}

// ---------------------------------------------------------------------------
// This machine

/** A Mission and the branch that holds its work; null where there is none. */
interface Entry {
  mission: string;
  title: string | null;
  branch: string | null;
  commit: string | null;
}

/** The two lists of spec 4.6, read from the plan and from git. */
function lists(root: string): { unfinished: Entry[]; unmerged: Entry[] } {
  const base = newestBase(root);
  const ahead = new Map<string, string>();
  const refs = git(root, [
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ]);
  // Local branches come first, so a branch's commit is this machine's where it has one.
  for (const ref of refs.split("\n").filter(Boolean)) {
    const branch = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (ahead.has(branch)) continue;
    if (git(root, ["rev-list", "--count", `${base}..${ref}`]) === "0") continue;
    ahead.set(branch, git(root, ["rev-parse", "--short=8", ref]));
  }

  const missions = (readPlan(root)?.items ?? []).filter(
    (i) => i.level === "task",
  );
  const unfinished: Entry[] = missions
    .filter((i) => i.status === "doing")
    .map((i) => {
      const branch = `${BERTH_BRANCH_PREFIX}${i.id}`;
      const commit = ahead.get(branch) ?? null;
      ahead.delete(branch);
      return {
        mission: i.id,
        title: i.title,
        branch: commit === null ? null : branch,
        commit,
      };
    });
  const unmerged: Entry[] = [...ahead].map(([branch, commit]) => {
    const mission = branch.slice(BERTH_BRANCH_PREFIX.length);
    const title = missions.find((i) => i.id === mission)?.title ?? null;
    return { mission, title, branch, commit };
  });
  return { unfinished, unmerged };
}

/** Puts away each isolated copy that holds nothing main does not; returns how many. */
function putAwayLanded(root: string): number {
  const base = newestBase(root);
  const berthRoot = berthRootOf(root, platform);
  let gone = 0;
  for (const w of listWorktrees(root)) {
    if (berthTaskOfWorktree(w.path, berthRoot, platform) === null) continue;
    if (!existsSync(w.path) || !isClean(w.path)) continue;
    const landed = runGitHidden(w.path, [
      "merge-base",
      "--is-ancestor",
      "HEAD",
      base,
    ]);
    if (landed.code !== 0) continue;
    removeWorktree({ platform, root }, w.path);
    gone++;
  }
  return gone;
}

function takeOffThisList(run: ProjectRun, root: string): void {
  const home = getFleetHome();
  const key = registryKey(root, { platform });
  setAsideUnreadableRegistry(home);
  const entries = readSpacedockRegistry(home);
  const isIt = (e: { path: string }) =>
    registryKey(String(e.path), { platform }) === key;
  const kept = entries.filter((e) => !isIt(e));
  if (kept.length !== entries.length) writeSpacedockRegistry(home, kept);
  // Also on a second go: the entry is gone, and its mark may not say this yet.
  markDeregistered(
    home,
    entries.find(isIt) ?? { name: run.project, path: root },
    { publicPush: publicPushAllowed(run) },
  );
}

/** The newest archive folder of the project and the retrospective in it; null where there is none. */
function archiveOf(root: string): {
  archive: string | null;
  retrospective: string | null;
} {
  const dir = join(root, ".fleet-archive");
  const dates = existsSync(dir) ? readdirSync(dir).sort() : [];
  const newest = dates.at(-1);
  if (newest === undefined) return { archive: null, retrospective: null };
  const archive = join(dir, newest);
  const report = readdirSync(archive).find((f) => /retro.*\.md$/i.test(f));
  return {
    archive,
    retrospective: report === undefined ? null : join(archive, report),
  };
}

function named(e: Entry): string {
  const mission = `Mission ${e.mission}${e.title === null ? "" : ` ${e.title}`}`;
  return e.branch === null
    ? `${mission} (no commits of its own)`
    : `${e.branch} (${mission}, at ${e.commit})`;
}

export const takeOffTheLists: StepDefinition["run"] = async (run) => {
  const root = run.projectPath;
  if (root === null || !existsSync(root))
    throw new Error(`the folder of ${run.project} is not there`);

  const others = await pushFromOthers(run, root);
  // What was just pushed there is listed here from origin.
  if (runGitHidden(root, ["remote", "get-url", "origin"]).code === 0)
    git(root, [
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${BERTH_BRANCH_PREFIX}*:refs/remotes/origin/${BERTH_BRANCH_PREFIX}*`,
    ]);
  const { unfinished, unmerged } = lists(root);
  const putAway = putAwayLanded(root);
  takeOffThisList(run, root);
  await sendMarks(others);

  const { archive, retrospective } = archiveOf(root);
  // Kept with the run, in the fleet home and in the project's .fleet/runs (spec 4.8).
  run.input.record = {
    date: new Date().toISOString(),
    askedBy: run.askedBy,
    unfinished,
    unmerged,
    archive,
    retrospective,
    copiesPutAway: putAway,
    notReached: others.missed,
    notPushed: others.kept,
  };

  const left =
    unfinished.length + unmerged.length === 0
      ? "All finished work is on main."
      : `${count(unfinished.length, "Mission", "Missions")} left unfinished, ${count(unmerged.length, "finished branch", "finished branches")} not on main: ${[...unfinished, ...unmerged].map(named).join("; ")}.`;
  const missed =
    others.missed.length === 0
      ? ""
      : ` The removal has not reached: ${others.missed.join(", ")}.`;
  const keptThere =
    others.kept.length === 0
      ? ""
      : ` Not pushed, as the repository is not known to be private: ${others.kept.join(", ")}.`;
  return `De-registered ${run.project}. ${left}${keptThere}${missed} Retrospective: ${retrospective ?? "none was written"}`;
};
