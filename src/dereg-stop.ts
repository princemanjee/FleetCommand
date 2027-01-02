// Step 2, stopping the agents, of `fleetctl project deregister` (spec part 4.6). Wired in by src/project-deregister.ts.
// Each agent is told to commit and stop. After the wait its program is ended, what it left
// uncommitted in its berth is committed on its Task branch, the branch is pushed and its terminal
// is closed. Nothing is merged. An agent whose work could not be kept this way stays listed and
// stops the run, so that go-on takes it up again: the step can be run any number of times.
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
import { spacedockNameOf } from "./dispatch.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { ackInbox, awayOf, inboxHistory, sendInbox } from "./inbox.ts";
import type { Platform } from "./paths.ts";
import type { StepDefinition } from "./project-runs.ts";
import { repoVisibility } from "./repo-visibility.ts";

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
  const berth = awayOf(a.address) === undefined && berthOf(berths, a);
  try {
    return !berth || isClean(berth.path);
  } catch {
    return false;
  }
}

/** Waits until every agent is at rest, or the wait is over. */
async function wait(
  client: Pick<HcClient, "call">,
  project: string,
  root: string,
): Promise<AgentRow[]> {
  const end = Date.now() + waitMs();
  for (;;) {
    const agents = await projectAgents(client, project, root);
    const left = end - Date.now();
    const berths = listBerths(root);
    if (left <= 0 || agents.every((a) => atRest(berths, a))) return agents;
    await new Promise((done) => setTimeout(done, Math.min(POLL_MS, left)));
  }
}

/** Commits what the berth holds uncommitted and pushes its branch; says what was done. */
async function keep(root: string, berth: Berth): Promise<string | undefined> {
  const branch = `fleet/cmd/${berth.task}`;
  const isPublic = repoVisibility(berth.path) === "public";
  let committed = false;
  if (!isClean(berth.path)) {
    // A commit on this machine publishes nothing, so a public repository gets one too.
    const c = await autocommitBerth(berth.path, berth.task, () => "private");
    if ("error" in c) throw new Error(c.error);
    committed = true;
  }
  if ((await branchSha(root, branch)) === "") return undefined;
  const said = (how: string) =>
    `${committed ? "committed for it on " : ""}${branch}${how}`;
  // What no one has looked at is never made public.
  if (isPublic)
    return committed ? said(" (not pushed: public repository)") : undefined;
  const p = await pushBranches(root, [branch]);
  if ("error" in p) throw new Error(`push of ${branch}: ${p.error}`);
  return said("pushed" in p ? " (pushed)" : ` (not pushed: ${p.skipped})`);
}

export const stopAgents: StepDefinition["run"] = async (run) => {
  const root = run.projectPath;
  if (root === null) throw new Error("the run has no project folder");
  const session = await connectHc({ timeoutMs: 30_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const found = await projectAgents(client, run.project, root);
    if (found.length === 0) return "no agent was at work";

    const request = (task: string) => `${run.id}-${task}`;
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

    const agents = await wait(client, run.project, root);
    const problems: string[] = [];
    const done: string[] = [];
    const ours = agents.filter((a) => awayOf(a.address) === undefined);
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
      const berth = berths.find(
        (b) => b.task === task && b.state !== "missing",
      );
      if (!berth || stillRunning.has(task)) continue;
      try {
        const line = await keep(root, berth);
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

    // Its berth is on that machine: nothing here can commit it, so it is not closed unseen.
    for (const a of agents)
      if (awayOf(a.address) !== undefined)
        problems.push(
          `${a.address} is on another machine: close it there once its work is committed`,
        );

    if (problems.length > 0) throw new Error(problems.join("; "));
    return [`${closed} agent terminal(s) closed`, ...done].join("; ");
  } finally {
    session.close();
  }
};
