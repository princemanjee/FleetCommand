// A project run (spec part 5.2): one record of a workflow for one project, with each of its steps,
// written before and after every step. A step that fails stops the run with its reason; `goOn` runs
// from the first step not done. A workflow's module names its steps once with `defineWorkflow`, and
// every step must be safe to run twice: a run may end in the middle of one.
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assertRegistryReadable, getFleetHome } from "./fleet-home.ts";
import { writeAtomic } from "./rename-over.ts";
import { refuseRealWrite } from "./test-guard.ts";

export type StepState =
  | "waiting"
  | "running"
  | "done"
  | "stopped"
  | "passed over";

export interface RunStep {
  name: string;
  state: StepState;
  startedAt: string | null;
  endedAt: string | null;
  /** One line: what the step did, or why it stopped or was passed over. */
  result: string | null;
}

export interface ProjectRun {
  id: string;
  workflow: string;
  project: string;
  /** The project's folder, which may not exist yet. */
  projectPath: string | null;
  askedBy: string;
  createdAt: string;
  /** What the steps need to run again: kept with the run, not listed. */
  input: Record<string, unknown>;
  steps: RunStep[];
}

export interface StepDefinition {
  name: string;
  /** Returns the result line, or why the step had nothing to do. Throwing stops the run. */
  run: (run: ProjectRun) => StepAnswer | Promise<StepAnswer>;
}

export type StepOutcome = string | { passedOver: string };
/** A step with nothing to say returns nothing. */
// biome-ignore lint/suspicious/noConfusingVoidType: so that a step needs no return statement
type StepAnswer = StepOutcome | void;

export class RunError extends Error {}

const workflows = new Map<string, StepDefinition[]>();

export function defineWorkflow(name: string, steps: StepDefinition[]): void {
  workflows.set(name, steps);
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const runsDir = (): string => join(getFleetHome(), "project-runs");
const recordFile = (id: string): string => join(runsDir(), `${id}.json`);
const lockFile = (id: string): string => join(runsDir(), `${id}.lock`);

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const now = (): string => new Date().toISOString();

/** Writes the record to the fleet home, and beside the project when its folder is there. */
export function save(run: ProjectRun): void {
  const text = `${JSON.stringify(run, null, 2)}\n`;
  refuseRealWrite(recordFile(run.id), "the real fleet home");
  mkdirSync(runsDir(), { recursive: true });
  writeAtomic(recordFile(run.id), text);
  if (run.projectPath === null || !existsSync(run.projectPath)) return;
  const dir = join(run.projectPath, ".fleet", "runs");
  refuseRealWrite(dir, "a real project's run record");
  try {
    mkdirSync(dir, { recursive: true });
    // The record is this machine's and never goes into the project's git.
    writeFileSync(join(dir, ".gitignore"), "*\n");
    writeAtomic(join(dir, `${run.id}.json`), text);
  } catch {
    // The fleet home's record is the one read; a project that cannot be written does not stop a run.
  }
}

/** A record, or the runs folder, that is there and cannot be read. */
export interface Unreadable {
  file: string;
  why: string;
}

export class UnreadableError extends RunError {
  readonly unreadable: Unreadable;
  constructor(file: string, cause: unknown) {
    const why = oneLine(cause instanceof Error ? cause.message : String(cause));
    super(`cannot read ${file}: ${why}`);
    this.unreadable = { file, why };
  }
}

const isAbsent = (e: unknown): boolean =>
  (e as NodeJS.ErrnoException).code === "ENOENT";

/** The record of a run, undefined when there is none. */
function read(id: string): ProjectRun | undefined {
  const file = recordFile(id);
  try {
    const run = JSON.parse(readFileSync(file, "utf8")) as ProjectRun | null;
    if (!Array.isArray(run?.steps)) throw new Error("not a run record");
    return run;
  } catch (e) {
    if (isAbsent(e)) return undefined;
    throw new UnreadableError(file, e);
  }
}

/** Whether a living process holds the run. */
function isGoing(id: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(lockFile(id), "utf8"));
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes the run for this process, so that no step runs twice at once. */
function hold(id: string): void {
  refuseRealWrite(lockFile(id), "the real fleet home");
  mkdirSync(runsDir(), { recursive: true });
  for (let tries = 0; tries < 2; tries++) {
    try {
      writeFileSync(lockFile(id), String(process.pid), { flag: "wx" });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (isGoing(id)) break;
      // Left by a process that ended.
      rmSync(lockFile(id), { force: true });
    }
  }
  throw new RunError(`${id} is going already`);
}

const finished = (s: RunStep): boolean =>
  s.state === "done" || s.state === "passed over";

function needsRetry(run: ProjectRun, stepName: string): boolean {
  return (
    Array.isArray(run.input.retrySteps) &&
    run.input.retrySteps.includes(stepName)
  );
}

async function runSteps(run: ProjectRun, retry = false): Promise<ProjectRun> {
  const definitions = workflows.get(run.workflow);
  if (!definitions)
    throw new RunError(`no steps are known for the workflow ${run.workflow}`);
  for (const step of run.steps) {
    if (finished(step) && !(retry && needsRetry(run, step.name))) continue;
    Object.assign(step, {
      state: "running",
      startedAt: now(),
      endedAt: null,
      result: null,
    });
    save(run);
    try {
      // A step clones, makes a repository or moves files before it comes to the list.
      assertRegistryReadable(getFleetHome());
      const definition = definitions.find((d) => d.name === step.name);
      if (!definition)
        throw new Error(`${run.workflow} has no step named ${step.name}`);
      const outcome = await definition.run(run);
      if (typeof outcome === "object") {
        step.state = "passed over";
        step.result = oneLine(outcome.passedOver);
      } else {
        step.state = "done";
        step.result = outcome ? oneLine(outcome) : null;
      }
    } catch (e) {
      step.state = "stopped";
      step.result = oneLine(e instanceof Error ? e.message : String(e));
    }
    step.endedAt = now();
    save(run);
    if (step.state === "stopped") break;
  }
  return run;
}

export interface NewRun {
  workflow: string;
  project: string;
  projectPath: string | null;
  /** Default: the agent running the command, else "not known". Only the owner's own window passes "owner". */
  askedBy?: string;
  input?: Record<string, unknown>;
}

/** Records a new run and runs its steps until one stops or all are done. */
export async function startRun(o: NewRun): Promise<ProjectRun> {
  const definitions = workflows.get(o.workflow);
  if (!definitions)
    throw new RunError(`no steps are known for the workflow ${o.workflow}`);
  const createdAt = now();
  const run: ProjectRun = {
    id: `${o.workflow}-${createdAt.replace(/\D/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`,
    workflow: o.workflow,
    project: o.project,
    projectPath: o.projectPath,
    askedBy: o.askedBy ?? (process.env.FLEET_AGENT?.trim() || "not known"),
    createdAt,
    input: o.input ?? {},
    steps: definitions.map((d) => ({
      name: d.name,
      state: "waiting",
      startedAt: null,
      endedAt: null,
      result: null,
    })),
  };
  hold(run.id);
  try {
    save(run);
    return await runSteps(run);
  } finally {
    rmSync(lockFile(run.id), { force: true });
  }
}

/** Runs a recorded run from its first step not done, after `change` to its record, if given. */
export async function goOn(
  id: string,
  change?: (run: ProjectRun) => void,
): Promise<ProjectRun> {
  if (!RUN_ID.test(id) || !read(id)) throw new RunError(`no run ${id}`);
  hold(id);
  try {
    // Read again now that nothing else can write it.
    const run = read(id);
    if (!run) throw new RunError(`no run ${id}`);
    change?.(run);
    return await runSteps(run, true);
  } finally {
    rmSync(lockFile(id), { force: true });
  }
}

/** A step left "running" by a process that ended is a stopped one. */
function asItStands(run: ProjectRun): ProjectRun {
  if (isGoing(run.id)) return run;
  // Read again: the process may have ended the run between the first read and the look at its lock.
  const last = read(run.id) ?? run;
  for (const s of last.steps)
    if (s.state === "running") {
      s.state = "stopped";
      s.result = "the run ended before the step did";
    }
  return last;
}

export interface RunList {
  /** The oldest first. */
  runs: ProjectRun[];
  unreadable: Unreadable[];
}

/** Every run, and what could not be read. */
export function listRuns(): RunList {
  const list: RunList = { runs: [], unreadable: [] };
  let names: string[] = [];
  try {
    names = readdirSync(runsDir());
  } catch (e) {
    if (!isAbsent(e))
      list.unreadable.push(new UnreadableError(runsDir(), e).unreadable);
  }
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    try {
      const run = read(name.slice(0, -".json".length));
      if (run) list.runs.push(asItStands(run));
    } catch (e) {
      if (!(e instanceof UnreadableError)) throw e;
      list.unreadable.push(e.unreadable);
    }
  }
  list.runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return list;
}

export type RunState = "waiting" | "running" | "stopped" | "done";

export function runState(run: ProjectRun): RunState {
  if (run.steps.some((s) => s.state === "stopped")) return "stopped";
  if (run.steps.every(finished)) return "done";
  return run.steps.some((s) => s.state === "running") ? "running" : "waiting";
}
