// The test queue (task P30.SS1.SH1.T71): who runs next, and how many runs a machine carries.
//
// Seen on the Mac on 25 Dec, 09:43: twelve agents waited for the one machine-wide test lock, some
// for 30 minutes, while a run takes 10 to 25. Whoever looked first got it, so the owner's top
// priority could come last. The owner, 25 Dec: priorities decide what goes first; never stop work
// already started.
//
// This file holds the parts with no waiting in them: who a run is (its Task, that Task's priority,
// a landing or an agent), the order of the queue, and whether one more run fits on the machine
// just now. The waiting itself is src/test-lock.ts.
//
// Standard library only, and nothing heavy: the preload of every `bun test` loads this.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, freemem, loadavg } from "node:os";
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";

/** The priorities of a plan, the most urgent first (the same words as src/plan-store.ts). */
export const RUN_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type RunPriority = (typeof RUN_PRIORITIES)[number];
export type RunKind = "landing" | "agent";

/** Who asks for a test run. */
export interface RunIdentity {
  /** The Task the run is for, when the folder or the caller names one. */
  task?: string;
  priority: RunPriority;
  kind: RunKind;
}

/** A run waiting in the queue: one file a waiter keeps fresh while it waits. */
export interface QueueTicket extends RunIdentity {
  pid: number;
  cwd: string;
  /** When it started to wait (ISO 8601). */
  since: string;
  /**
   * When its process started, as the system names it (src/check-procs.ts `processStarted`): with
   * the process number it names one process for good, so a later process that got the same
   * number never stands in for it.
   */
  born?: string;
  /** The repository the run is for, when the caller named it (a landing does). */
  repo?: string;
  /** When the waiter last looked (its file's time, ms); set by the reader, never written. */
  looked?: number;
}

/**
 * Waiting raises a run's turn: for each this long it has waited, it goes as if one priority
 * higher, past urgent too. So no run waits for ever behind more urgent ones that keep coming,
 * and the most urgent still goes first among runs that came together.
 */
export const WAIT_RAISES_MS = 30 * 60_000;
/** After this many landings started in a row, an agent's run that has waited long enough goes next. */
export const LANDINGS_IN_A_ROW = 2;
/** How long an agent's run must have waited for that. */
export const AGENT_TURN_AFTER_MS = 15 * 60_000;

/**
 * The most runs at once when neither the machine's settings (`test_runs`) nor FLEET_TEST_RUNS says.
 * 2: on the Mac two at once took 291 s each against 254 s alone with no new failure, and three at
 * once brought a failure from load (scripts/test-runs-measure.ts; the numbers are in
 * docs/development.md).
 */
export const DEFAULT_MOST_RUNS = 2;
/** The hard upper end of `test_runs`, and how many run places are ever looked at. */
export const RUN_PLACES = 8;
/** Idle cores one more run needs: a run is PARALLEL (4) test processes at once, each busy. */
export const RUN_NEEDS_CORES = 6;
/** Free memory one more run needs, in GB. */
export const RUN_NEEDS_GB = 6;
/** How long after a run started before another may start beside it: its load must show first. */
export const RUN_SETTLE_MS = 60_000;
/** How long the machine must have had room, at every look, before a run starts beside another. */
export const RUN_STEADY_MS = 20_000;

function priorityOf(v: unknown): RunPriority | undefined {
  return RUN_PRIORITIES.find((p) => p === v);
}

/** The Task a folder belongs to: a berth (`cmd-<task>`) or a landing check (`merge-check/<task>+...`). */
export function taskOfFolder(
  cwd: string,
): { task: string; kind: RunKind } | undefined {
  const dir = cwd.replaceAll("\\", "/");
  const check = /\/\.fleet\/merge-check\/([^/+]+)(?:\+[^/]*)?(?:\/|$)/.exec(
    dir,
  );
  if (check) return { task: check[1] as string, kind: "landing" };
  const berth = /\/\.fleet\/spacedock\/cmd-([^/]+)(?:\/|$)/.exec(dir);
  if (berth) return { task: berth[1] as string, kind: "agent" };
  return undefined;
}

/** The repository a berth or a landing check belongs to, from its folder; undefined elsewhere. */
export function repoOfFolder(cwd: string): string | undefined {
  const dir = cwd.replaceAll("\\", "/");
  const at = dir.search(/\/\.fleet\/(?:spacedock|merge-check)\//);
  return at < 0 ? undefined : dir.slice(0, at);
}

interface PlanLine {
  id?: unknown;
  parent?: unknown;
  priority?: unknown;
}

/**
 * A Task's priority from plan items: its own, else its nearest ancestor's that has one. Undefined
 * when the plan does not know the Task or nothing up the line has a priority. Ids match without
 * regard to capitals, as a berth's folder name may differ.
 */
export function priorityFromItems(
  items: readonly PlanLine[],
  task: string,
): RunPriority | undefined {
  const byId = new Map<string, PlanLine>();
  for (const it of items)
    if (typeof it.id === "string") byId.set(it.id.toLowerCase(), it);
  let at = byId.get(task.toLowerCase());
  for (let depth = 0; at !== undefined && depth < 16; depth++) {
    const p = priorityOf(at.priority);
    if (p !== undefined) return p;
    at =
      typeof at.parent === "string"
        ? byId.get(at.parent.toLowerCase())
        : undefined;
  }
  return undefined;
}

/**
 * A Task's priority in the plan of the repository at `root`. Reads the plan file as it is, changes
 * nothing, and never throws: a run with no readable plan waits as `normal`.
 */
export function taskPriority(
  root: string,
  task: string,
): RunPriority | undefined {
  try {
    const plan = JSON.parse(
      readFileSync(join(root, ".fleet", "ledger", "plan.json"), "utf8").replace(
        /^\uFEFF/,
        "",
      ),
    ) as { items?: unknown };
    return Array.isArray(plan.items)
      ? priorityFromItems(plan.items as PlanLine[], task)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Who a run is. What the caller says wins (`given`), then FLEET_TEST_TASK, FLEET_TEST_KIND and
 * FLEET_TEST_PRIORITY, then the folder: a berth is its Task's agent, a landing check its Task's
 * landing. The priority is the Task's in the plan (own, else nearest ancestor's), else `normal`.
 */
export function runIdentity(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
  given: {
    task?: string;
    kind?: RunKind;
    priority?: RunPriority;
    root?: string;
  } = {},
): RunIdentity {
  const folder = taskOfFolder(cwd);
  const task =
    given.task ?? (env.FLEET_TEST_TASK?.trim() || undefined) ?? folder?.task;
  const kind: RunKind =
    given.kind ??
    (env.FLEET_TEST_KIND === "landing" || env.FLEET_TEST_KIND === "agent"
      ? env.FLEET_TEST_KIND
      : (folder?.kind ?? "agent"));
  const root = given.root ?? repoOfFolder(cwd);
  const priority =
    given.priority ??
    priorityOf(env.FLEET_TEST_PRIORITY?.trim()) ??
    (task !== undefined && root !== undefined
      ? taskPriority(root, task)
      : undefined) ??
    "normal";
  return { ...(task === undefined ? {} : { task }), priority, kind };
}

const sinceMs = (t: QueueTicket): number => {
  const ms = Date.parse(t.since);
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * A waiting run's turn as a number, the lowest first. Landings stand ahead of agents' own runs
 * (0 to 3 for urgent to low, against 4 to 7): a landing is the one whole run every Task needs,
 * and no agent runs the whole check before it reports done. Each WAIT_RAISES_MS a run has waited
 * takes one off, with no lower end, so a run that waits long enough goes before any that has just
 * come: nothing waits for ever.
 */
export function queueTurn(t: QueueTicket, now: number): number {
  const i = RUN_PRIORITIES.indexOf(t.priority);
  const rank = i < 0 ? RUN_PRIORITIES.indexOf("normal") : i;
  const waited = Math.max(0, now - sinceOr(now, t));
  return (
    rank +
    (t.kind === "landing" ? 0 : RUN_PRIORITIES.length) -
    Math.floor(waited / WAIT_RAISES_MS)
  );
}

/** When the run began to wait; a ticket with no readable time counts as just come. */
function sinceOr(now: number, t: QueueTicket): number {
  const ms = Date.parse(t.since);
  return Number.isFinite(ms) ? ms : now;
}

/**
 * The queue's order: by turn (`queueTurn`: landings first, then the most urgent Task, each raised
 * by its waiting), then the longest waiting. The process number settles a tie, so every waiter
 * sees the same order.
 *
 * One rule over that, so a stream of landings never holds an agent's run for hours: when the last
 * LANDINGS_IN_A_ROW runs that started (`lastStarted`, the newest last) were all landings, the first
 * agent's run that has waited over AGENT_TURN_AFTER_MS goes next, ahead of every landing.
 */
export function queueOrder<T extends QueueTicket>(
  tickets: readonly T[],
  now: number = Date.now(),
  lastStarted: readonly RunKind[] = [],
): T[] {
  const order = [...tickets].sort(
    (a, b) =>
      queueTurn(a, now) - queueTurn(b, now) ||
      sinceMs(a) - sinceMs(b) ||
      a.pid - b.pid,
  );
  const last = lastStarted.slice(-LANDINGS_IN_A_ROW);
  if (last.length === LANDINGS_IN_A_ROW && last.every((k) => k === "landing")) {
    const at = order.findIndex(
      (t) =>
        t.kind !== "landing" && now - sinceOr(now, t) > AGENT_TURN_AFTER_MS,
    );
    if (at > 0) order.unshift(...order.splice(at, 1));
  }
  return order;
}

/** What a machine has to spare this moment. */
export interface MachineNow {
  cores: number;
  /** Cores' worth of work running or waiting to run: the one-minute load, or busy cores on Windows. */
  load: number;
  freeGb: number;
}

function cpuTimes(): { busy: number; total: number } {
  let busy = 0;
  let total = 0;
  for (const c of cpus()) {
    const t = c.times;
    busy += t.user + t.nice + t.sys + t.irq;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  return { busy, total };
}

/** Free memory in GB. On macOS free + inactive + speculative pages, as `freeGbHere` in src/director.ts counts it. */
export function freeGbNow(): number {
  if (process.platform === "darwin") {
    const out =
      spawnSync("vm_stat", {
        encoding: "utf8",
        timeout: 10_000,
        windowsHide: true,
      }).stdout ?? "";
    const size = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 16384);
    const pages = (name: string) =>
      Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
    const free = pages("free") + pages("inactive") + pages("speculative");
    if (free > 0) return (free * size) / 1024 ** 3;
  }
  return freemem() / 1024 ** 3;
}

/**
 * Measure the machine now. Windows keeps no load average, so there the busy share of the cores is
 * sampled over `sampleMs`.
 */
export async function machineNow(sampleMs = 500): Promise<MachineNow> {
  const cores = cpus().length;
  let load = loadavg()[0] ?? 0;
  if (process.platform === "win32") {
    const before = cpuTimes();
    await new Promise((r) => setTimeout(r, sampleMs));
    const after = cpuTimes();
    const total = after.total - before.total;
    load = total > 0 ? (cores * (after.busy - before.busy)) / total : 0;
  }
  return { cores, load, freeGb: freeGbNow() };
}

/**
 * Whether one more run may start beside the `running` ones. With none running one always may, so
 * the queue never stands still. Otherwise there must be a place left under `most`, and the machine
 * must have the idle cores and the free memory a run needs, measured just before.
 */
export function oneMoreFits(
  running: number,
  most: number,
  m: MachineNow,
): boolean {
  if (running <= 0) return true;
  if (running >= most) return false;
  return m.cores - m.load >= RUN_NEEDS_CORES && m.freeGb >= RUN_NEEDS_GB;
}

/** Why one more run does not fit, in words for a waiting line; undefined when it fits. */
export function whyNotOneMore(
  running: number,
  most: number,
  m: MachineNow | undefined,
): string | undefined {
  if (running <= 0) return undefined;
  if (running >= most) return `${running} running, the most at once is ${most}`;
  if (m === undefined || oneMoreFits(running, most, m)) return undefined;
  return m.cores - m.load < RUN_NEEDS_CORES
    ? `the machine is busy: load ${m.load.toFixed(1)} on ${m.cores} cores, a run needs ${RUN_NEEDS_CORES} idle`
    : `the machine is short of memory: ${m.freeGb.toFixed(1)} GB free, a run needs ${RUN_NEEDS_GB}`;
}

/** A whole number from 1 to RUN_PLACES, or undefined. */
export function runsSetting(v: unknown): number | undefined {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= RUN_PLACES
    ? n
    : undefined;
}

/**
 * `test_runs` of the machine's own settings (the fleet's `settings.json`), read straight from the
 * file. The number belongs to the machine, not to a copy of a repository: were it read from each
 * copy, two waiting runs could each count with another most, and the lower one would never get
 * the place the higher one sees free. Undefined when it is not set.
 */
export function machineTestRuns(
  env: Record<string, string | undefined> = process.env,
  home?: string,
): number | undefined {
  try {
    const dir = home ?? getFleetHome({ env });
    const v = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as {
      test_runs?: unknown;
    };
    return typeof v.test_runs === "number"
      ? runsSetting(v.test_runs)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The most runs at once: FLEET_TEST_RUNS, else the machine's `test_runs`, else the default. */
export function mostRuns(
  env: Record<string, string | undefined> = process.env,
  home?: string,
): number {
  return (
    runsSetting(env.FLEET_TEST_RUNS) ??
    machineTestRuns(env, home) ??
    DEFAULT_MOST_RUNS
  );
}

/** One ticket in words: `P30.SS1.SH1.T63 (urgent, landing)`. */
export function ticketWords(t: RunIdentity & { cwd?: string }): string {
  return `${t.task ?? t.cwd ?? "a run"} (${t.priority}, ${t.kind})`;
}
