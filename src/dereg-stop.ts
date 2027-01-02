// Step 2, stopping the agents, of `fleetctl project deregister` (spec part 4.6). Wired in by src/project-deregister.ts.
// Each agent is told to commit and stop. After the wait its program is ended, what it left
// uncommitted in its berth is committed on its Task branch, the branch is pushed (that work only to a
// private repository) and its terminal
// is closed. Nothing is merged. An agent whose work could not be kept this way stays listed and
// stops the run, so that go-on takes it up again: the step can be run any number of times.
// Another machine's agents are stopped by the same step there (`--stop-agents`), through
// `fleetctl --fleet <machine>`.
import { basename } from "node:path";
import {
  type AgentRow,
  closeAgent,
  listAgents,
  stopAgent,
} from "./adapters.ts";
import { type Berth, isClean, listBerths } from "./berth.ts";
import { autocommitBerth, branchSha, pushBranches } from "./berth-push.ts";
import { loadCharter } from "./charter.ts";
import { mainCheckoutOf, sameFolder } from "./clones.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { runInFleet } from "./fleets.ts";
import { runGitHidden } from "./git-run.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { ackInbox, awayOf, inboxHistory, sendInbox } from "./inbox.ts";
import type { Platform } from "./paths.ts";
import {
  listRuns,
  type ProjectRun,
  type StepDefinition,
  save,
} from "./project-runs.ts";
import { repoVisibility, type Visibility } from "./repo-visibility.ts";

/**
 * How long the agents have to commit by themselves (`FLEETCTL_DEREG_WAIT_MS` overrides it). Kept
 * under the two minutes an agent's shell gives `fleetctl project go-on` by default.
 */
const WAIT_MS = 90_000;
const POLL_MS = 2_000;

const TOLD =
  "This project is being de-registered. Stop at a working step now, commit what you have on your own branch, and end your work: your terminal is closed shortly. Merge nothing.";

const why = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The agents of one project, running or ended, on every machine this core reaches. */
export async function projectAgents(
  client: Pick<HcClient, "call">,
  name: string,
  path: string,
): Promise<AgentRow[]> {
  // An agent's terminal is labelled with the charter's name, else the folder's.
  let charter = {};
  try {
    charter = loadCharter(path).charter;
  } catch {
    // no charter
  }
  const docks = new Set([
    name,
    basename(path),
    spacedockNameOf(charter, path, process.platform as Platform),
  ]);
  return (await listAgents(client)).filter((a) => docks.has(a.spacedock ?? ""));
}

function waitMs(): number {
  const set = Number(process.env.FLEETCTL_DEREG_WAIT_MS ?? WAIT_MS);
  return Number.isFinite(set) && set >= 0 ? set : WAIT_MS;
}

const berthOf = (berths: Berth[], a: AgentRow): Berth | undefined =>
  berths.find((b) => b.task === a.task && b.state !== "missing");

/** Nothing more to wait for: its program has ended, or it is at rest with nothing uncommitted. */
function atRest(berths: Berth[], a: AgentRow): boolean {
  if (a.state === "exited") return true;
  if (a.state === "working") return false;
  const berth = berthOf(berths, a);
  try {
    return !berth || isClean(berth.path);
  } catch {
    return false;
  }
}

/** The project's agents whose terminals are on this machine. */
async function ourAgents(
  client: Pick<HcClient, "call">,
  project: string,
  root: string,
): Promise<AgentRow[]> {
  return (await projectAgents(client, project, root)).filter(
    (a) => awayOf(a.address) === undefined,
  );
}

/** Waits until every agent here is at rest, or the wait is over. */
async function wait(
  client: Pick<HcClient, "call">,
  project: string,
  root: string,
): Promise<AgentRow[]> {
  const end = Date.now() + waitMs();
  for (;;) {
    const agents = await ourAgents(client, project, root);
    const left = end - Date.now();
    const berths = listBerths(root);
    if (left <= 0 || agents.every((a) => atRest(berths, a))) return agents;
    await new Promise((done) => setTimeout(done, Math.min(POLL_MS, left)));
  }
}

/**
 * The branches that hold work step 2 committed for a stopped agent and did not push, as the repository is not private:
 * `run.input.heldBack`. No later step makes them public (src/dereg-land.ts).
 */
export function heldBack(run: ProjectRun): string[] {
  const held = run.input.heldBack;
  return Array.isArray(held) ? held.map(String) : [];
}

/**
 * Which of `branches` no background push may take, and why: while the repository at `root` is not known to be
 * private, those a de-register run of this project names in `heldBack`, and those made from one. A held commit
 * that origin has already is public, so what was made after it is not held.
 */
export function notForPush(
  root: string,
  branches: string[],
  visibility: (root: string) => Visibility = repoVisibility,
): Map<string, string> {
  const found = new Map<string, string>();
  const project = mainCheckoutOf(root) ?? root;
  const held = new Set(
    listRuns().runs.flatMap((r) =>
      r.workflow === "deregister" &&
      r.projectPath !== null &&
      sameFolder(r.projectPath, project)
        ? heldBack(r)
        : [],
    ),
  );
  if (held.size === 0) return found;
  const unseen = [...held].filter(
    (b) =>
      runGitHidden(root, [
        "for-each-ref",
        "--count=1",
        `--contains=refs/heads/${b}`,
        "refs/remotes/origin/",
      ]).out === "",
  );
  const carries = branches.filter(
    (branch) =>
      held.has(branch) ||
      unseen.some(
        (b) =>
          runGitHidden(root, [
            "merge-base",
            "--is-ancestor",
            `refs/heads/${b}`,
            `refs/heads/${branch}`,
          ]).code === 0,
      ),
  );
  if (carries.length === 0) return found;
  const seen = visibility(root);
  if (seen === "private") return found;
  const reason = `unfinished work nobody looked at; the repository is ${seen === "public" ? "public" : "not known to be private"}`;
  for (const branch of carries) found.set(branch, reason);
  return found;
}

/** Commits what the berth holds uncommitted and pushes its branch, or tells `hold` of it; says what was done. */
async function keep(
  root: string,
  berth: Berth,
  hold: (branch: string) => void,
): Promise<string | undefined> {
  const branch = `fleet/cmd/${berth.task}`;
  const visibility = repoVisibility(berth.path);
  let committed = false;
  if (!isClean(berth.path)) {
    // Held before it is committed, so that no push in the meantime takes it.
    if (visibility !== "private") hold(branch);
    // A commit on this machine publishes nothing, so a repository that is not private gets one too.
    const c = await autocommitBerth(berth.path, berth.task, () => "private");
    if ("error" in c) throw new Error(c.error);
    committed = true;
  }
  if ((await branchSha(root, branch)) === "") return undefined;
  // A commit of this step's that an earlier try made, and ended before the run's record said so.
  const tip = runGitHidden(root, ["log", "-1", "--format=%s", branch]);
  const unseen = committed || tip.out === `WIP: ${berth.task} autocommit`;
  const said = (how: string) =>
    `${committed ? "committed for it on " : ""}${branch}${how}`;
  // What no one has looked at goes to a private repository only. One that did not say may be public.
  if (visibility !== "private") {
    if (!unseen) return undefined;
    hold(branch);
    return said(
      ` (not pushed: ${visibility === "public" ? "public repository" : "repository not known to be private"})`,
    );
  }
  const p = await pushBranches(root, [branch]);
  if ("error" in p) throw new Error(`push of ${branch}: ${p.error}`);
  return said("pushed" in p ? " (pushed)" : ` (not pushed: ${p.skipped})`);
}

const NONE = "no agent was at work";

async function withCore<T>(fn: (client: HcClient) => Promise<T>): Promise<T> {
  const session = await connectHc({ timeoutMs: 30_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    return await fn(client);
  } finally {
    session.close();
  }
}

/** Stops this machine's own agents of the project; throws with what is not done. */
async function stopOurs(
  client: HcClient,
  name: string,
  root: string,
  runId: string,
  hold: (branch: string) => void = () => {},
): Promise<string> {
  const found = await ourAgents(client, name, root);
  if (found.length === 0) return NONE;

  const request = (task: string) => `${runId}-${task}`;
  const tasks = new Set(found.flatMap((a) => (a.task ? [a.task] : [])));
  for (const a of found) {
    if (a.task === undefined || a.state === "exited") continue;
    try {
      await sendInbox(root, a.task, TOLD, {
        from: "deregister",
        request: request(a.task),
      });
    } catch {
      // It cannot be told; its work is still committed for it below.
    }
  }

  const ours = await wait(client, name, root);
  const problems: string[] = [];
  const done: string[] = [];
  // Every program is ended before any berth is read, so that nothing is writing in it.
  const stillRunning = new Set<string | undefined>();
  for (const a of ours) {
    const s = await stopAgent(client, a.address);
    if (s.terminal.state === "finished" && s.left.length === 0) continue;
    stillRunning.add(a.task);
    problems.push(`${a.address} could not be stopped`);
  }

  const berths = listBerths(root);
  const unkept = new Set(stillRunning);
  for (const task of new Set(ours.map((a) => a.task))) {
    const berth = berths.find((b) => b.task === task && b.state !== "missing");
    if (!berth || stillRunning.has(task)) continue;
    try {
      const line = await keep(root, berth, hold);
      if (line) done.push(line);
    } catch (e) {
      unkept.add(task);
      problems.push(`the work of ${task} is not kept yet: ${why(e)}`);
    }
  }

  let closed = 0;
  for (const a of ours) {
    if (unkept.has(a.task)) continue;
    await closeAgent(client, a.address);
    closed++;
  }
  // Handled, so that no later agent of the same Mission is told to stop.
  for (const task of tasks) {
    if (unkept.has(task)) continue;
    for (const m of inboxHistory(root, task))
      if (m.request === request(task) && !m.handled)
        await ackInbox(root, task, m.num);
  }

  if (problems.length > 0) throw new Error(problems.join("; "));
  return [`${closed} agent terminal(s) closed`, ...done].join("; ");
}

/** The step as another machine's run asks for it here: this machine's own agents only. */
export function stopAgentsHere(
  name: string,
  root: string,
  runId: string,
): Promise<string> {
  return withCore((client) => stopOurs(client, name, root, runId));
}

/**
 * The same step on another machine, by its own fleetctl: the berths and the work in them are
 * there. Throws, naming the machine, when it does not answer or could not finish.
 */
async function stopThere(
  machine: string,
  name: string,
  runId: string,
): Promise<string> {
  const said: string[] = [];
  const failed: string[] = [];
  const text = (to: string[]) => (bytes: Uint8Array) =>
    to.push(Buffer.from(bytes).toString("utf8"));
  const code = await runInFleet(
    machine,
    ["project", "deregister", name, "--stop-agents", runId],
    {
      out: (l) => said.push(l),
      err: (l) => failed.push(l),
      writeOut: text(said),
      writeErr: text(failed),
    },
  );
  const line = (lines: string[]) => lines.join(" ").trim();
  if (code !== 0)
    throw new Error(
      `${machine}: ${line(failed) || line(said) || `fleetctl exited ${code}`}`,
    );
  return `${machine}: ${line(said)}`;
}

export const stopAgents: StepDefinition["run"] = async (run) => {
  const root = run.projectPath;
  if (root === null) throw new Error("the run has no project folder");
  return withCore(async (client) => {
    const away = new Set(
      (await projectAgents(client, run.project, root)).flatMap(
        (a) => awayOf(a.address) ?? [],
      ),
    );
    // At once, so that the waits do not add up.
    const results = await Promise.allSettled([
      stopOurs(client, run.project, root, run.id, (branch) => {
        run.input.heldBack = [...new Set([...heldBack(run), branch])];
        // On record now, not when the step ends: the watcher reads it from there.
        save(run);
      }),
      ...[...away].map((m) => stopThere(m, run.project, run.id)),
    ]);
    const problems = results.flatMap((r) =>
      r.status === "rejected" ? [why(r.reason)] : [],
    );
    if (problems.length > 0) throw new Error(problems.join("; "));
    const done = results.flatMap((r) =>
      r.status === "fulfilled" && r.value !== NONE ? [r.value] : [],
    );
    return done.join("; ") || NONE;
  });
};
