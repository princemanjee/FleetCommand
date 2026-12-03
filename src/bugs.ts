// Bugs (plan task P8.SS1.SH1.T71): a bug the owner reports becomes, at once, a fix Task in that
// project's plan, and the two stay linked.
//   - The bug's record lives beside the plan, in `<project>/.fleet/ledger/bugs.json`.
//   - Its fix Task goes in the project's standing Bugs Ship (Planet "Bugs" > Space Station "Bugs" >
//     Ship "Bugs"), made on first use and found again by those titles.
//   - The Task's description is the bug's words as written; the First Mate dispatches it on the
//     normal path like any other Task.
//   - A bug's state is read from its Task: open while the Task waits, fixing while it is worked or
//     reviewed, closed once the Task is done.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { listSpacedocks } from "./fleet-home.ts";
import { withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform, stripBom } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import {
  nextId,
  type Plan,
  type PlanItem,
  type Priority,
  readPlan,
  type Status,
  standingShip,
  updatePlan,
} from "./plan-store.ts";

export const BUGS_FILE = "bugs.json";

/** The titles of the standing Planet, Space Station and Ship that hold every bug's fix Task. */
export const BUGS_TITLE = "Bugs";

export const SEVERITIES = ["critical", "high", "normal", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The fix Task's priority for each severity. */
export const SEVERITY_PRIORITY: Record<Severity, Priority> = {
  critical: "urgent",
  high: "high",
  normal: "normal",
  low: "low",
};

export const BUG_STATES = ["open", "fixing", "closed"] as const;
export type BugState = (typeof BUG_STATES)[number];

export interface BugRecord {
  /** `B1`, `B2`, ... within the project. */
  id: string;
  project: string;
  title: string;
  happens: string;
  should: string;
  steps: string;
  severity: Severity;
  /** A path to a screenshot, as the owner gave it; "" for none. */
  screenshot: string;
  /** The fix Task's id in the project's plan. */
  task: string;
  /** The Bugs Ship the Task sits in. */
  ship: string;
  created: string;
  /**
   * The creation order: epoch milliseconds with a sub-millisecond part, strictly increasing within a
   * process, so bugs made in the same millisecond (in one project or across projects) still sort in
   * the order they were made. Records written before it existed have none; `created` stands in.
   */
  order?: number;
}

interface Store {
  bugs: BugRecord[];
}

export class BugError extends Error {}

const P = () => ({ platform: process.platform as Platform });

export function bugsPath(root: string): string {
  return joinPath(P(), root, ".fleet", "ledger", BUGS_FILE);
}

export function readBugs(root: string): BugRecord[] {
  const file = bugsPath(root);
  if (!existsSync(file)) return [];
  try {
    const v = JSON.parse(stripBom(readFileSync(file, "utf8"))) as Store;
    return Array.isArray(v.bugs) ? v.bugs : [];
  } catch (e) {
    throw new BugError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
}

async function updateBugs<T>(
  root: string,
  fn: (list: BugRecord[]) => { list: BugRecord[]; result: T },
): Promise<T> {
  const file = bugsPath(root);
  return withLedgerLock(file, {}, () => {
    const { list, result } = fn(readBugs(root));
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(
      tmp,
      `${JSON.stringify({ bugs: list } satisfies Store, null, 1)}\n`,
    );
    renameSync(tmp, file);
    return result;
  });
}

let lastOrder = 0;

/**
 * A creation order for a bug made at `at`: the high-resolution clock's reading when it falls in the
 * same millisecond as `at` (so separate processes still order finely), else `at` itself, and always
 * past the last order this process gave.
 */
export function nextOrder(at: string): number {
  const ms = Date.parse(at);
  const fine = performance.timeOrigin + performance.now();
  const base = Math.floor(fine) === ms ? fine : ms;
  lastOrder = Math.max(base, lastOrder + 0.001);
  return lastOrder;
}

/** A bug's place in creation order: its `order`, or its `created` time for older records. */
function orderOf(b: BugRecord): number {
  return b.order ?? (Date.parse(b.created) || 0);
}

/** The fix Task's description: the bug's words, as written. */
export function taskDescription(b: Omit<BugRecord, "task" | "ship">): string {
  const lines = [
    `Bug ${b.id} (${b.severity}), reported ${b.created.slice(0, 10)}.`,
    "",
    "What happens:",
    b.happens,
    "",
    "What should happen:",
    b.should,
  ];
  if (b.steps.trim() !== "") lines.push("", "Steps:", b.steps);
  if (b.screenshot.trim() !== "") lines.push("", `Screenshot: ${b.screenshot}`);
  lines.push(
    "",
    `Fix it so what should happen does. The bug closes when this Task is done (fleetctl bug show ${b.id} --project ${b.project}).`,
  );
  return lines.join("\n");
}

/** What the standing Bugs Ship says it is for. */
const BUGS_SHIP_DESC =
  "The standing Ship for bug fixes: every bug reported with fleetctl bug add gets its fix Task here.";

export interface NewBug {
  root: string;
  project: string;
  title: string;
  happens: string;
  should: string;
  steps?: string;
  severity?: Severity;
  screenshot?: string;
}

/** Record the bug and, in one plan write, its fix Task in the Bugs Ship; returns the record. */
export async function addBug(
  input: NewBug,
  now: () => Date = () => new Date(),
): Promise<BugRecord> {
  const title = input.title.replace(/\s+/g, " ").trim();
  if (title === "") throw new BugError("--title needs the words");
  if (input.happens.trim() === "")
    throw new BugError("--happens needs the words: what happens");
  if (input.should.trim() === "")
    throw new BugError("--should needs the words: what should happen");
  const severity = input.severity ?? "normal";
  if (!SEVERITIES.includes(severity))
    throw new BugError(
      `--severity must be one of ${SEVERITIES.join(", ")}, got "${severity}"`,
    );
  const at = now().toISOString();
  const order = nextOrder(at);
  const taken = readBugs(input.root);
  const n = Math.max(0, ...taken.map((b) => Number(b.id.slice(1)) || 0)) + 1;
  const base = {
    id: `B${n}`,
    project: input.project,
    title,
    happens: input.happens.trim(),
    should: input.should.trim(),
    steps: (input.steps ?? "").trim(),
    severity,
    screenshot: (input.screenshot ?? "").trim(),
    created: at,
  };
  const link = await updatePlan(input.root, {}, (stored) => {
    const plan: Plan = stored ?? emptyPlan(input.project);
    const made: PlanItem[] = [];
    const ship = standingShip(plan, made, at, BUGS_TITLE, BUGS_SHIP_DESC);
    const items = [...plan.items, ...made];
    const ref = Math.max(0, ...items.map((i) => i.ref ?? 0)) + 1;
    const task: PlanItem = {
      id: nextId({ ...plan, items }, "task", ship),
      level: "task",
      parent: ship,
      title: `Fix bug ${base.id}: ${title}`.slice(0, 120),
      status: "todo",
      desc: taskDescription(base),
      created: at,
      ref,
      after: [],
      priority: SEVERITY_PRIORITY[severity],
    };
    items.push(task);
    return { plan: { ...plan, items }, result: { task: task.id, ship } };
  });
  const record: BugRecord = { ...base, ...link, order };
  await updateBugs(input.root, (list) => ({
    list: [...list, record],
    result: null,
  }));
  return record;
}

/** A bug as list and show give it: the record with its Task's live status and the bug's state. */
export interface BugView extends BugRecord {
  /** The Task's status, or "missing" when the Task is no longer in the plan. */
  task_status: Status | "missing";
  task_title: string | null;
  state: BugState;
  /** When the Task was done: when the bug closed. */
  closed: string | null;
}

export function stateOf(status: Status | "missing"): BugState {
  if (status === "done") return "closed";
  if (status === "doing" || status === "review") return "fixing";
  return "open";
}

export function viewOf(b: BugRecord, plan: Plan | undefined): BugView {
  const t = plan?.items.find((i) => i.id === b.task);
  const task_status = t?.status ?? "missing";
  return {
    ...b,
    task_status,
    task_title: t?.title ?? null,
    state: stateOf(task_status),
    closed: t?.status === "done" ? (t.completed ?? null) : null,
  };
}

/** The bugs of one project, newest first. */
export function projectBugs(root: string): BugView[] {
  const list = readBugs(root);
  if (list.length === 0) return [];
  let plan: Plan | undefined;
  try {
    plan = readPlan(root);
  } catch {
    plan = undefined;
  }
  return list.map((b) => viewOf(b, plan)).sort(newestFirst);
}

/** Newest first by creation order, then by `created`, then by the bug number. */
export function newestFirst(a: BugRecord, b: BugRecord): number {
  return (
    orderOf(b) - orderOf(a) ||
    b.created.localeCompare(a.created) ||
    (Number(b.id.slice(1)) || 0) - (Number(a.id.slice(1)) || 0)
  );
}

export interface ProjectRoot {
  name: string;
  path: string;
}

/** The registered projects of this machine's fleet that are on disk. */
export function projectRoots(): ProjectRoot[] {
  return listSpacedocks()
    .filter((s) => s.exists)
    .map((s) => ({ name: s.name, path: s.path }));
}

/** Every bug of this machine's projects (or only `project`'s), newest first. */
export function allBugs(
  roots: ProjectRoot[],
  f: { project?: string; state?: BugState } = {},
): BugView[] {
  const out: BugView[] = [];
  for (const r of roots) {
    if (f.project !== undefined && r.name !== f.project) continue;
    try {
      out.push(...projectBugs(r.path));
    } catch {}
  }
  return out
    .filter((b) => f.state === undefined || b.state === f.state)
    .sort(newestFirst);
}

export function findProject(roots: ProjectRoot[], name: string): ProjectRoot {
  const hit = roots.find((r) => r.name === name);
  if (hit === undefined)
    throw new BugError(
      `no project ${name} on this machine (list them with fleetctl spacedock ls)`,
    );
  return hit;
}
