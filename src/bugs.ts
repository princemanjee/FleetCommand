// Bugs (plan task P8.SS1.SH1.T71): a bug the owner reports gets, at once, its work in that project's
// plan, and the two stay linked.
//   - The bug's record lives beside the plan, in `<project>/.fleet/ledger/bugs.json`.
//   - It is an ask like any other (D32, task P29.SS1.SH1.T1, src/ask.ts): a Space Station of its own under the
//     project's standing Bugs Planet, which starts with an Intake Ship. Its fix Tasks come from the Intake's tickets.
//   - The Intake Task's description holds the bug's words as written.
//   - A bug's state is read from the Tasks of its Space Station: open while they wait, fixing while one is worked or
//     reviewed, closed once they are done. A bug from before that has one fix Task, in the Bugs Ship.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ASK_KEYS, detailText, recordAsk } from "./ask.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform, stripBom } from "./paths.ts";
import {
  type Plan,
  type PlanItem,
  type Priority,
  readPlan,
  type Status,
} from "./plan-store.ts";

export const BUGS_FILE = "bugs.json";

/** The title of the standing Planet that holds every bug. */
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
  /** Its Intake Task's id in the project's plan; the fix Task's for a bug from before asks had an Intake. */
  task: string;
  /** The Ship that Task sits in. */
  ship: string;
  /** Its Space Station; none for a bug from before asks had an Intake. */
  station?: string;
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

/** The ask a bug is: its words, as written. */
export function bugAsk(
  b: Omit<BugRecord, "task" | "ship" | "station">,
): string {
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
    `Fix it so what should happen does. The bug closes when its fix Tasks are done (fleetctl bug show ${b.id} --project ${b.project}).`,
  );
  return lines.join("\n");
}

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

/** Record the bug and, as an ask under the Bugs Planet, its Intake; returns the record. */
export async function addBug(
  input: NewBug,
  now: () => Date = () => new Date(),
  err?: (line: string) => void,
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
  const { task, ship, station } = await recordAsk(
    input.root,
    {
      ask: bugAsk(base),
      title: `Fix bug ${base.id}: ${title}`,
      place: { standing: BUGS_TITLE },
      priority: SEVERITY_PRIORITY[severity],
    },
    { project: input.project, now, err },
  );
  const record: BugRecord = { ...base, task, ship, station, order };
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

/** The Tasks the Intake of a bug led to: every other Task of its Space Station. */
function fixTasks(b: BugRecord, plan: Plan | undefined): PlanItem[] {
  if (b.station === undefined || plan === undefined) return [];
  const ships = new Set(
    plan.items.filter((i) => i.parent === b.station).map((i) => i.id),
  );
  return plan.items.filter(
    (i) =>
      i.level === "task" &&
      i.hold === undefined &&
      i.id !== b.task &&
      ships.has(i.parent ?? ""),
  );
}

/** A bug with its live state. Once its fix Tasks exist, the Task it shows is the one being fixed, else the next. */
export function viewOf(b: BugRecord, plan: Plan | undefined): BugView {
  const own = plan?.items.find((i) => i.id === b.task);
  const fixes = fixTasks(b, plan);
  const open = fixes.filter((i) => i.status !== "done");
  const t =
    open.find((i) => stateOf(i.status) === "fixing") ??
    open[0] ??
    fixes.at(-1) ??
    own;
  const task_status = t?.status ?? "missing";
  let state = stateOf(task_status);
  // Some of its fix Tasks are done and the next waits: it is still being fixed.
  if (state === "open" && open.length < fixes.length) state = "fixing";
  // A finished Intake is no fix: it closes the bug only when it found nothing to build.
  if (
    state === "closed" &&
    b.station !== undefined &&
    fixes.length === 0 &&
    detailText(own, ASK_KEYS.nothing) === undefined
  )
    state = "fixing";
  const done = (fixes.length > 0 ? fixes : [own])
    .map((i) => i?.completed ?? "")
    .sort()
    .at(-1);
  return {
    ...b,
    ...(t === undefined ? {} : { task: t.id, ship: t.parent ?? b.ship }),
    task_status,
    task_title: t?.title ?? null,
    state,
    closed: state === "closed" ? done || null : null,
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
