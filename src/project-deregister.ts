// `fleetctl project deregister` (spec parts 4.6 to 4.8). Wired in by src/project-cli.ts.
// `--check` says what was found; `--confirm <name>` pauses the project, records the run and starts
// the premade `deregister-project` agent, which goes on with it. The steps and their order are
// fixed here, in code: each later ticket fills its own step's module.
import {
  findShipClass,
  harnessLimits,
  launchAgent,
  probeProgram,
} from "./adapters.ts";
import { loadTemplates, toAgentTemplate } from "./agent-templates.ts";
import { flagString, parseArgs } from "./args.ts";
import { BERTH_BRANCH_PREFIX, defaultBase } from "./berth.ts";
import { landAndPush } from "./dereg-land.ts";
import { takeOffTheLists } from "./dereg-remove.ts";
import { projectAgents, stopAgents, stopAgentsHere } from "./dereg-stop.ts";
import { builtBlockLines } from "./dispatch-template.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
  readSpacedockRegistry,
  type SpacedockRecord,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import {
  type LimitsContext,
  withLimitsEnv,
  writeLimitsFiles,
} from "./harness-limits.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc, type HcSession } from "./herdr/transport.ts";
import { normalizePath, type Platform } from "./paths.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import { archiveChats } from "./project-archive.ts";
import type { ProjectIo } from "./project-cli.ts";
import {
  defineWorkflow,
  listRuns,
  type ProjectRun,
  RunError,
  runState,
  startRun,
} from "./project-runs.ts";
import { hasGitHubOrigin, repoVisibility } from "./repo-visibility.ts";
import { runRetroProject } from "./retro-project.ts";
import { launchFullPack, launchRuleCard } from "./rule-cards.ts";

const WORKFLOW = "deregister";
const here = { platform: process.platform as Platform };

const why = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The entry on this machine's list that the run is for. */
const sameEntry = (e: { path: string }, path: string | null): boolean =>
  path !== null && normalizePath(e.path, here) === normalizePath(path, here);

/** Step 1: the entry says the project is being de-registered, and nothing new starts in it. */
function pause(run: ProjectRun): string {
  const home = getFleetHome();
  const entries = readSpacedockRegistry(home);
  const entry = entries.find((e) => sameEntry(e, run.projectPath));
  if (!entry) throw new Error(`no project named ${run.project} on the list`);
  entry.status = "de-registering";
  writeSpacedockRegistry(home, entries);
  return "the project is de-registering: nothing new starts in it";
}

/** The projects whose `--confirm` is running in this process. */
const confirming = new Set<string>();

/**
 * Step 2. `--confirm` leaves it, and all after it, to the agent: its own pass only says so, and
 * any `go-on` stops the agents, also when `--confirm` ended before it reached this step.
 */
const stoppingAgents: typeof stopAgents = (run) => {
  if (confirming.has(run.project))
    throw new Error("waiting for the de-register agent to go on");
  return stopAgents(run);
};

/** Step 3: the command of tickets 35 and 36, run for this project. */
async function retrospective(run: ProjectRun): Promise<string | undefined> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRetroProject([run.project], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: run.projectPath ?? undefined,
  });
  if (code !== 0) throw new Error(err.join(" ") || "the retrospective failed");
  return out.at(-1);
}

// Spec 4.6, in the owner's order.
defineWorkflow(WORKFLOW, [
  { name: "Start", run: pause },
  { name: "Stopping agents", run: stoppingAgents },
  { name: "Retrospective", run: retrospective },
  { name: "Committing, pushing and merging", run: landAndPush },
  { name: "Archiving the chats", run: archiveChats },
  { name: "Off the lists", run: takeOffTheLists },
]);

/** A list under its count, or why the count is not known. */
function section(title: string, found: string[] | string): string[] {
  return typeof found === "string"
    ? [`${title}: not known (${found})`]
    : [`${title}: ${found.length}`, ...found.map((l) => `  ${l}`)];
}

/** The project's agents whose terminals still run, on every machine this core reaches. */
async function agentsAtWork(
  project: SpacedockRecord,
): Promise<string[] | string> {
  let session: HcSession | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000 });
    const client = createHcClient(session);
    await client.hello();
    return (await projectAgents(client, project.name, project.path))
      .filter((a) => a.state !== "exited")
      .map((a) => `${a.name ?? a.address}  ${a.task ?? "-"}  ${a.state}`);
  } catch (e) {
    return why(e);
  } finally {
    session?.close();
  }
}

/** Task branches, here or on origin, with commits the default branch lacks. */
function unmergedBranches(root: string): { branch: string; task: string }[] {
  const base = defaultBase(root);
  const refs = runGitHidden(root, [
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ]);
  if (refs.code !== 0) throw new Error("git could not list the branches");
  const found = new Map<string, string>();
  for (const ref of refs.out.split("\n").filter(Boolean)) {
    const branch = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (found.has(branch)) continue;
    const ahead = runGitHidden(root, [
      "rev-list",
      "--count",
      `${base}..${ref}`,
    ]);
    if (ahead.code !== 0) throw new Error(`git could not read ${branch}`);
    if (Number(ahead.out) > 0)
      found.set(branch, branch.slice(BERTH_BRANCH_PREFIX.length));
  }
  return [...found].map(([branch, task]) => ({ branch, task }));
}

async function check(
  project: SpacedockRecord,
  out: ProjectIo["out"],
): Promise<void> {
  const agents = await agentsAtWork(project);

  let missions: string[] | string;
  let items: PlanItem[] = [];
  try {
    items = readPlan(project.path)?.items ?? [];
    missions = items
      .filter((i) => i.level === "task" && i.status === "doing")
      .map((i) => `${i.id}  ${i.title}`);
  } catch (e) {
    missions = why(e);
  }

  let branches: string[] | string;
  try {
    // A branch is finished when its Mission is in review or done, or the plan has no such Mission.
    branches = unmergedBranches(project.path)
      .filter(({ task }) => {
        const status = items.find((i) => i.id === task)?.status;
        return status === undefined || status === "review" || status === "done";
      })
      .map(({ branch, task }) => `${branch}  ${task}`);
  } catch (e) {
    branches = why(e);
  }

  const visibility = repoVisibility(project.path);
  const repository =
    visibility !== "unknown"
      ? visibility
      : hasGitHubOrigin(project.path)
        ? "not known to be private (GitHub did not answer)"
        : "not known to be private (no GitHub origin)";

  for (const line of [
    `${project.name}: ${project.path}`,
    `repository: ${repository}`,
    ...section("agents at work", agents),
    ...section("Missions in progress", missions),
    ...section("finished branches not on main", branches),
  ])
    out(line);
}

export interface Carry {
  runId: string;
  project: string;
  projectPath: string;
}

export interface DeregisterDeps {
  /** Starts the agent that goes on with the run and returns its terminal; throws when none can. */
  carry: (request: Carry) => Promise<string>;
}

/**
 * How the premade `deregister-project` agent is started: strictly, as dispatch starts a worker,
 * so that its template's tool list and read-only binds it. Its terminal carries no project
 * label: it is not one of the project's agents, which the run stops.
 */
export function carrierLaunch(
  request: Carry,
  ctx: Pick<LimitsContext, "readText" | "probe"> & {
    /** The Commander's rule card, or the rule pack in its place; null when neither can be read. */
    ruleCard?: () => string[] | null;
  } = {},
) {
  const loaded = loadTemplates({ repoRoot: request.projectPath }).find(
    (t) => t.slug === "deregister-project",
  );
  if (!loaded) throw new Error("no deregister-project template");
  const template = toAgentTemplate(loaded);
  const cls = findShipClass(template.class);
  const card = (
    ctx.ruleCard ??
    (() => launchRuleCard("commander") ?? launchFullPack("commander"))
  )();
  const limits = harnessLimits(
    cls,
    {
      effort: template.effort,
      tools: template.tools.allow,
      mcp: template.tools.mcp,
      readOnly: template.tools.read_only,
    },
    {
      model: template.model,
      probe: ctx.probe ?? probeProgram,
      ...(ctx.readText === undefined ? {} : { readText: ctx.readText }),
      ruleCard: card !== null,
    },
  );
  const model = limits.model ?? template.model;
  const message = [
    ...(card === null ? [] : [...card, ""]),
    ...builtBlockLines({
      template,
      source: "level",
      className: cls.name,
      model,
      title: request.project,
    }),
    "",
    `Your run: ${request.runId}. Start now with: fleetctl project go-on ${request.runId}`,
  ].join("\n");
  return {
    cls,
    limits,
    options: {
      cwd: request.projectPath,
      name: `dereg-${request.runId.slice(-6)}`,
      ...(model === undefined ? {} : { model }),
      extraArgs: limits.extraArgs,
      env: withLimitsEnv({ FLEET_HOME: getFleetHome() }, limits),
      message,
    },
  };
}

async function startCarrier(request: Carry): Promise<string> {
  const { cls, limits, options } = carrierLaunch(request);
  writeLimitsFiles(limits);
  const session = await connectHc({ timeoutMs: 5000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const { address } = await launchAgent(client, cls, options);
    return address;
  } finally {
    session.close();
  }
}

/** Starts the run; one project has one de-registration going at a time. */
async function start(
  project: SpacedockRecord,
  out: ProjectIo["out"],
  deps: DeregisterDeps,
): Promise<number> {
  const open = listRuns().runs.find(
    (r) =>
      r.workflow === WORKFLOW &&
      sameEntry(project, r.projectPath) &&
      runState(r) !== "done",
  );
  if (open)
    throw new RunError(
      `${project.name} is being de-registered already: fleetctl project go-on ${open.id}`,
    );
  confirming.add(project.name);
  const run = await startRun({
    workflow: WORKFLOW,
    project: project.name,
    projectPath: project.path,
  }).finally(() => confirming.delete(project.name));
  const goOn = `go on with: fleetctl project go-on ${run.id}`;
  if (run.steps[0]?.state !== "done") {
    out(`run ${run.id}: the project could not be marked de-registering`);
    out(goOn);
    return 1;
  }
  out(`${project.name} is de-registering; run ${run.id} is recorded`);
  try {
    const address = await deps.carry({
      runId: run.id,
      project: project.name,
      projectPath: project.path,
    });
    out(`the de-register agent goes on with it (${address})`);
    return 0;
  } catch (e) {
    out(`no de-register agent was started: ${why(e)}`);
    out(goOn);
    return 1;
  }
}

export async function runProjectDeregister(
  args: string[],
  io: ProjectIo,
  deps: DeregisterDeps = { carry: startCarrier },
): Promise<number> {
  const fail = (reason: string): number => {
    io.err(`fleetctl project deregister: ${reason}`);
    return 1;
  };
  // `--stop-agents <run>` is for a run on another machine, which asks for its step 2 here.
  const p = parseArgs(args, ["confirm", "stop-agents"], ["check"]);
  if (p.error) return fail(p.error);
  const name = p.positional[0];
  const confirm = flagString(p.flags, "confirm");
  const runId = flagString(p.flags, "stop-agents");
  const asked = [p.flags.has("check"), confirm, runId].filter(Boolean);
  if (name === undefined || p.positional.length !== 1 || asked.length !== 1)
    return fail("takes a project's name and --check or --confirm <name>");
  try {
    assertRegistryReadable(getFleetHome());
  } catch (e) {
    return fail(why(e));
  }

  const all = listSpacedocks();
  let hits = all.filter((s) => s.name === name);
  if (hits.length === 0)
    hits = all.filter((s) => s.path === normalizePath(name, here));
  const [project, second] = hits;
  if (!project) return fail(`no project named ${name}`);
  if (second)
    return fail(
      `${name} is ambiguous: name one by its path (${hits.map((h) => h.path).join(", ")})`,
    );
  if (!project.exists)
    return fail(
      `the folder of ${project.name} is not there: ${project.path} (fleetctl spacedock rm takes it off the list)`,
    );

  if (runId !== undefined) {
    try {
      io.out(await stopAgentsHere(project.name, project.path, runId));
      return 0;
    } catch (e) {
      return fail(why(e));
    }
  }
  if (confirm === undefined) {
    await check(project, io.out);
    return 0;
  }
  if (confirm !== project.name)
    return fail(
      `nothing was changed: to confirm, type the project's name, "${project.name}"`,
    );
  try {
    return await start(project, io.out, deps);
  } catch (e) {
    if (e instanceof RunError) return fail(e.message);
    throw e;
  }
}
