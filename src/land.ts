// Landing accepted work automatically (task P2.SS1.SH1.T57, decision D29). The owner's standing
// order was "commit, push and merge when things are done"; it lived only in the supervisor's memory,
// so it failed whenever the supervisor was busy, a merge conflicted or a chain of background merges
// stopped. With the charter's `[land] auto = true`, `fleetctl task accept` queues the Task here and
// runs the spacedock's landing queue at once.
//
// The queue is `.fleet/land/queue.json`; one landing runs at a time per spacedock (the run lock
// `.fleet/land/run.lock`, held by a live process), so two merges never race. Each Task's landing is
// the same steps in order, each one recorded in the ledger as `land.step`:
//   merge     origin's default branch is taken in first (unless push = false), then `ship merge`
//             under the charter's merge policy (with its guards and the check); a branch already in
//             the default branch is not merged again, and a default branch that moved during the
//             check gets the merge run again (task P10.SS1.SH1.T95)
//   done      the Task is done in the plan
//   teardown  its terminals closed and its berth removed (a failure is a warning, never a stop)
//   push      `git push origin <default branch>`, unless `[land] push = false`
//   after:<n> each `[land] after` command, in the repository; `sectors: <cmd>` runs it here and on
//             every other paired Sector
// A conflict, a default branch that moved on under the fast-forward policy, or a failed check never
// just stops: a catch-up worker is dispatched on the same branch with the fixed brief CATCHUP_BRIEF on
// the Ship Class's cheapest model (not when the default branch fails the same step of the check, or the
// machine cannot run it: that is stuck, naming them, task P30.SS1.SH1.T49), and the Task lands when that worker reports done: its own
// `fleetctl report done` starts the queue at once (bug B37), the watcher looks right after any
// report and every minute, and `fleetctl land run` looks at once. Anything else that stops a landing leaves it
// `stuck` with the step and the reason; `fleetctl land status` lists every Task accepted and not
// landed, with how long it has waited, and the watcher wakes the First Mate after 10 minutes.
//
// A landing never waits on a process that is gone (task P30.SS1.SH1.T28): an entry at `landing` with no
// live holder of the run lock had its runner die, and a catch-up worker whose merge is committed and
// quiet for CATCHUP_QUIET_MS finished without a report. `land status` says so and starts a run; the
// watcher's pass and any other run take the entry up too. After MAX_RUNNER_DEATHS it is left stuck.
// A worker seen idle at its prompt without a report is not waited on that long (task P30.SS1.SH1.T46):
// with the default branch merged in and the branch pushed the landing goes on at the next look, and a
// branch that lacks something gets its worker one inbox message naming it (`seeIdleWorkers`).
//
// One machine lands for a spacedock (bug B36, task P2.SS1.SH1.T62): `[land] machine` names it (the
// Sector that can push, which `fleetctl land setup` records). On any other machine accept does not
// queue, the queue never runs and the watcher leaves it alone, so a machine that cannot push never
// merges, pushes or sends catch-up workers for work the owning machine already landed.
// `fleetctl land cancel <task>` drops an entry from the queue.
//
// A Task is landed only on the machine that holds its branch (task P10.SS1.SH1.T103, src/land-branch.ts):
// every machine settles the Tasks in review of the one shared plan, so a machine can queue a Task built on
// another. Before its merge, a Task whose branch is not here leaves this machine's queue with no merge, no
// push, no catch-up worker and no wake (`land.passed`): marked done when its branch is already in origin's
// default branch, left to the machine the plan names for it otherwise. A stuck entry of that kind is
// dropped by the watcher's next landing pass.
//
// Task P10.SS1.SH1.T163: on 19 Dec the PC logged `no branch to merge` for a Task built on the ROG whose
// branch was only on GitHub, marked it done, tore it down and pushed; nothing had been merged. Origin's
// Task branch is now fetched before deciding: a branch only on origin is taken from there and landed
// here; a branch that exists nowhere is a stuck landing, never done; and the Task is done only once the
// branch's tip is in the default branch.
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { withoutAgent } from "./agent-guard.ts";
import { defaultBase, isClean } from "./berth.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { cancelChecks } from "./check-procs.ts";
import { landingClash, passClash } from "./clashes.ts";
import { SILO_DIR } from "./commission.ts";
import { isSelfMachine } from "./director.ts";
import {
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { asRecorded, fromLedger, recordDetail } from "./item-detail.ts";
import {
  type BranchHome,
  branchHome,
  inBase,
  takeOriginBranch,
} from "./land-branch.ts";
import { deleteLandedBranch } from "./land-branch-delete.ts";
import { landingPush } from "./land-push.ts";
import type { SectorRun } from "./land-sectors.ts";
import { failureText } from "./land-update-guard.ts";
import {
  branchLacks,
  lookAtWorker,
  type WorkerLook,
  worktreeOf,
} from "./land-worker.ts";
import {
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import type { LandingRow } from "./livestore-keys.ts";
import { CHECK_CANCELLED } from "./merge-guard.ts";
import { freshenOrigin } from "./origin-base.ts";
import type { Platform } from "./paths.ts";
import {
  findItem,
  findRepoRoot,
  moveItem,
  type PlanOptions,
  requirePlan,
} from "./plan-store.ts";
import { processAlive } from "./proc.ts";
import { entryOfTask, isSyncTask, landSyncRepo } from "./repo-sync.ts";
import { publicPushProblem } from "./repo-visibility.ts";
import { REPORT_KIND } from "./report.ts";
import { localSectorName } from "./sector-names.ts";
import { selfCommand } from "./self-command.ts";
import {
  MainMovedError,
  type MergeResult,
  NotTheBranchError,
  type StepFailure,
  TASK_BRANCH_PREFIX,
  takeOrigin,
} from "./ship-merge.ts";
import { type KeptReport, lastStatus, taskHistory } from "./teardown.ts";
import { testLockPath, testQueueNow } from "./test-lock.ts";
import { enqueueWake, type WakeEntry, wakeQueuePaths } from "./wake-queue.ts";
import { landingGateAnywhere } from "./window-check-fetch.ts";
import {
  branchChange,
  recordRefusal,
  WindowProofError,
} from "./window-proof.ts";
import { lowerPriority } from "./work-priority.ts";

export const LAND_DIR = "land";
export const LAND_QUEUE_FILE = "queue.json";
export const LAND_LOCK_FILE = "run.lock";
/** Where a queue run started by a catch-up worker's report writes what it says. */
export const LAND_RUN_LOG = "run.log";
export const LAND_QUEUED_EVENT = "land.queued";
export const LAND_STEP_EVENT = "land.step";
export const LAND_CATCHUP_EVENT = "land.catchup";
export const LAND_STUCK_EVENT = "land.stuck";
export const LAND_LANDED_EVENT = "land.landed";
/** A machine that does not land pushed an accepted Task's branch to origin for the one that does. */
export const LAND_HANDED_EVENT = "land.handed";
/** A notes-only branch's failed landing check was run again, with no catch-up worker. */
export const LAND_RETRY_EVENT = "land.retry";
/** An idle catch-up worker was told, once, what its branch still lacks. */
export const LAND_TOLD_EVENT = "land.told";

/**
 * When the task landed, its merge commit and the landing's checks, recorded on the task's detail (task
 * P10.SS1.SH1.T84). Never fails the landing.
 */
async function recordLanding(
  root: string,
  task: string,
  o: { platform?: Platform; home?: string },
): Promise<void> {
  try {
    const records = readLedger(ledgerPath(root, o as LedgerOptions)).records;
    const f = fromLedger(task, records);
    const keep = ["landed", "merge_commit", "landing_checks"];
    const values = Object.fromEntries(
      Object.entries(f.values).filter(([k]) => keep.includes(k)),
    );
    await recordDetail(root, task, asRecorded({ values, sources: {} }), {
      platform: o.platform,
      home: o.home,
    });
  } catch {
    // the detail is a record, not a step of the landing
  }
}
export const LAND_CANCELLED_EVENT = "land.cancelled";
/** A Task this machine does not land: its branch is on another machine, or already in origin's main. */
export const LAND_PASSED_EVENT = "land.passed";
/** After this long accepted and not landed, the watcher wakes the First Mate. */
export const LAND_OVERDUE_MS = 10 * 60_000;
/** Catch-up workers dispatched for one Task before its landing is left stuck. */
export const MAX_CATCHUPS = 3;
/** A catch-up worker with its merge committed, no report and no sign of life this long has finished. */
export const CATCHUP_QUIET_MS = 10 * 60_000;
/** A catch-up worker sent less than this ago may not have started on its brief yet. */
export const CATCHUP_START_MS = 30_000;
/** Dead runners a landing is taken up after before it is left stuck. */
export const MAX_RUNNER_DEATHS = 3;
/** The one command a catch-up worker must run at its end; it pushes the branch and starts the landing. */
export const CATCHUP_REPORT =
  'fleetctl report done "main merged in, the check passes"';
/** The catch-up worker's whole brief: the owner's fixed words for it, then the command that ends it. */
export const CATCHUP_BRIEF = `merge main into this branch, keep both sides, run the check, report done. The landing waits for that report, so end by running this one command: ${CATCHUP_REPORT}`;
/** An `[land] after` entry with this prefix runs here and on every other paired Sector. */
export const SECTORS_PREFIX = "sectors:";
/** Landed entries are kept this long for `land status --all`, then dropped. */
const LANDED_KEEP_MS = 7 * 24 * 3600_000;
const AFTER_TIMEOUT_MS = 30 * 60_000;

export type LandState =
  | "queued"
  | "landing"
  | "catching-up"
  | "stuck"
  | "landed";

export interface LandEntry {
  task: string;
  /** When the Task was queued (its acceptance, or the last retry). */
  accepted_at: string;
  state: LandState;
  /** The steps already done, in order: `merge`, `done`, `teardown`, `push`, `after:0`... */
  steps: string[];
  /** The step it stopped at, for `stuck` and `catching-up`. */
  step?: string;
  /** The step of the check that failed the last time the branch was merged; see {@link FailedStep}. */
  failed?: FailedStep;
  /** Why it stopped, or why a catch-up worker was sent. */
  reason?: string;
  /** Catch-up workers sent so far. */
  catchups: number;
  /** When the last catch-up worker was sent. */
  catchup_at?: string;
  /** When the last catch-up worker reported done and the Task went back on the queue. */
  caught_up_at?: string;
  /** The default branch's commit when the last catch-up worker was sent. */
  catchup_main?: string;
  /** The last catch-up worker finished without a report (task P30.SS1.SH1.T28). */
  unseen?: boolean;
  /** When the last catch-up worker was seen idle at its prompt without a report; unset once it is not. */
  worker_idle_since?: string;
  /** What its branch still lacked at that look; unset when nothing. */
  worker_lacks?: string;
  /** When it was told so: once for each worker. */
  worker_told_at?: string;
  /** Runners that died while landing it, since it was last queued. */
  runner_deaths?: number;
  /** Things that went less than perfectly and did not stop the landing. */
  warnings: string[];
  /**
   * Stuck because its branch is on another machine and not on origin (task P10.SS1.SH1.T235): the
   * watcher's pass queues it again once that machine has handed the branch over.
   */
  elsewhere?: boolean;
  /** Check runs retried for a notes-only branch, which never gets a catch-up worker (task P10.SS1.SH1.T235). */
  retries?: number;
  landed_at?: string;
  updated_at: string;
}

interface QueueFile {
  schema_version: 1;
  entries: LandEntry[];
}

/** A step of the landing's check that failed, kept the moment it failed. */
export interface FailedStep {
  step: string;
  code: number;
  /** The failing tests, each led by its file. */
  tests: string[];
  output: string;
  at: string;
  /** The test files main is tried with; absent when main runs the whole step. */
  only?: string[];
}

/** What a step runs; tests pass stand-ins. Every one has a real default. */
export interface LandDeps {
  merge?: (
    root: string,
    task: string,
    /** The merge's `onStepFailed` (src/ship-merge.ts). */
    onStepFailed?: (failure: StepFailure) => Promise<void>,
  ) => Promise<MergeResult>;
  /** Closes the Task's terminals and removes its berth; resolves with one line saying what it did. */
  teardown?: (root: string, task: string) => Promise<string>;
  /** Runs a program to completion; never rejects. */
  run?: (
    cmd: string,
    args: string[],
    o: {
      cwd: string;
      shell?: boolean;
      timeoutMs?: number;
      /** Set on top of this process's environment. */
      env?: Record<string, string>;
    },
  ) => Promise<{ code: number; output: string }>;
  /** Runs one `sectors:` command on every other paired Sector and every other machine herdr-core
   *  knows (B41); one result per Sector, `skipped` with why for one it could not run on. */
  onSectors?: (
    root: string,
    command: string,
    opts?: { guard?: boolean },
  ) => Promise<SectorRun[]>;
  /** Dispatches the catch-up worker on the Task's branch; resolves with one line saying where. */
  dispatchCatchup?: (root: string, task: string) => Promise<string>;
  /** What the catch-up worker of a Task is doing; default `lookAtWorker` in src/land-worker.ts. */
  workerAt?: (root: string, task: string) => Promise<WorkerLook>;
  now?: () => Date;
  log?: (line: string) => void;
  /** This machine's Sector name; default from the fleet settings (`localSectorName`). */
  sector?: string;
  /**
   * Bug B48: the last step of every landing puts the insignia back on the Herdr app of every
   * machine whose app a Herdr update changed. False skips it; default on, except where
   * FLEETCTL_NO_ICON=1 (the test preload sets it, so a test never reaches a real app).
   */
  icon?: boolean;
  /** Where the Task's branch is (task P10.SS1.SH1.T103); default `branchHome` in src/land-branch.ts. */
  branchHome?: typeof branchHome;
}

/** The command the landing's `icon` step runs here and on every other machine (bug B48). */
export const LAND_ICON_COMMAND = "fleetctl icon apply --if-changed";

export interface LandOptions extends PlanOptions, LandDeps {}

/** This machine's Sector name, as the landing owner is recorded. */
export function localLandSector(
  o: { sector?: string; home?: string } = {},
): string {
  if (o.sector !== undefined) return o.sector;
  let settings: ReturnType<typeof readFleetSettings> = null;
  try {
    settings = readFleetSettings(getFleetHome({ home: o.home }));
  } catch {
    settings = null;
  }
  return localSectorName({ settings });
}

/**
 * Why this machine does not land for the spacedock whose charter is `charter`, or undefined when it
 * does: `[land] machine` names another Sector. With no machine recorded, every machine lands.
 */
export function landElsewhere(
  charter: Charter,
  o: { sector?: string; home?: string } = {},
): string | undefined {
  const owner = charter.land.machine;
  if (owner === undefined) return undefined;
  const here = localLandSector(o);
  if (owner === here) return undefined;
  return `${owner} lands for this spacedock, not this machine (${here})`;
}

/** `landElsewhere` for the spacedock at `root`; a charter that does not load says nothing. */
export function landElsewhereAt(
  root: string,
  o: LandOptions = {},
): string | undefined {
  try {
    return landElsewhere(loadCharter(root, o).charter, o);
  } catch {
    return undefined;
  }
}

function popts(o: LandOptions): { platform: Platform; home?: string } {
  return {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
}

const problem = (e: unknown): string =>
  e instanceof CharterError
    ? e.problems.join("; ")
    : e instanceof Error
      ? e.message
      : String(e);

export function landDir(root: string): string {
  return join(root, SILO_DIR, LAND_DIR);
}

function queuePath(root: string): string {
  return join(landDir(root), LAND_QUEUE_FILE);
}

function readQueueFile(root: string): QueueFile {
  const file = queuePath(root);
  if (!existsSync(file)) return { schema_version: 1, entries: [] };
  try {
    const q = JSON.parse(readFileSync(file, "utf8")) as Partial<QueueFile>;
    return {
      schema_version: 1,
      entries: Array.isArray(q.entries) ? q.entries : [],
    };
  } catch {
    // A torn file holds nothing we can trust; the next write replaces it.
    return { schema_version: 1, entries: [] };
  }
}

/** The landing queue of the spacedock at `root`, oldest first. */
export function readLandQueue(root: string): LandEntry[] {
  return readQueueFile(root).entries;
}

/**
 * What waits to land in the spacedock at `root`, as its listing value carries it to every window (task P30.SS1.SH1.T27: the
 * windows counted the landing records, and one with no recorded end stayed counted for good).
 */
export function landingRows(root: string): LandingRow[] {
  return readLandQueue(root)
    .filter((e) => e.state !== "landed")
    .map((e) => ({
      task: e.task,
      state: e.state,
      accepted_at: e.accepted_at,
      ...(e.step !== undefined ? { step: e.step } : {}),
      ...(e.reason !== undefined ? { reason: e.reason.slice(0, 200) } : {}),
    }));
}

/** Change the queue under its lock; the file is replaced whole, so a reader never sees half. */
async function updateQueue<T>(
  root: string,
  fn: (entries: LandEntry[]) => T,
): Promise<T> {
  const file = queuePath(root);
  mkdirSync(landDir(root), { recursive: true });
  return withLedgerLock(file, {}, () => {
    const q = readQueueFile(root);
    const out = fn(q.entries);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(q, null, 2)}\n`);
    renameSync(tmp, file);
    return out;
  });
}

async function patchEntry(
  root: string,
  task: string,
  change: Partial<LandEntry>,
  now: Date,
): Promise<LandEntry | undefined> {
  return updateQueue(root, (entries) => {
    const e = entries.find((x) => x.task === task && x.state !== "landed");
    if (e === undefined) return undefined;
    Object.assign(e, change, { updated_at: now.toISOString() });
    return { ...e };
  });
}

async function record(
  root: string,
  kind: string,
  data: Record<string, unknown>,
  o: LandOptions,
): Promise<void> {
  try {
    await appendEvent(root, { kind, actor: "fleetctl", data }, popts(o));
  } catch (e) {
    o.log?.(`ledger record ${kind} not written: ${problem(e)}`);
  }
}

/** Whether the charter at `root` lands accepted work automatically. */
export function autoLandOn(root: string, o: PlanOptions = {}): boolean {
  try {
    return loadCharter(root, o).charter.land.auto;
  } catch {
    return false;
  }
}

/**
 * The Tasks ahead of `task` in the merge line (task P30.SS1.SH1.T92): where this machine lands, the queue in
 * front of its entry; where it does not, or nothing lands by itself, the accepted Tasks not done, oldest first.
 */
function aheadInLine(root: string, task: string, o: LandOptions): string[] {
  const queue = readLandQueue(root).filter(
    (e) => e.state !== "landed" && !isSyncTask(e.task),
  );
  const at = queue.findIndex((e) => e.task === task);
  const line = (at < 0 ? queue : queue.slice(0, at))
    .filter((e) => !e.steps.includes("merge"))
    .map((e) => e.task);
  if (autoLandOn(root, o) && landElsewhereAt(root, o) === undefined)
    return line;
  const items = requirePlan(root, popts(o)).items;
  const mine = items.find((i) => i.id === task)?.accepted?.at;
  const accepted = items
    .filter(
      (i) =>
        i.level === "task" &&
        i.id !== task &&
        i.status !== "done" &&
        i.accepted !== undefined &&
        (mine === undefined || i.accepted.at < mine),
    )
    .sort((a, b) => (a.accepted?.at ?? "").localeCompare(b.accepted?.at ?? ""));
  return [...new Set([...line, ...accepted.map((i) => i.id)])];
}

/** Why `task` clashes with the default branch or a Task ahead of it in the merge line, or undefined. */
export async function mergeLineClash(
  root: string,
  task: string,
  o: LandOptions = {},
): Promise<string | undefined> {
  if (isSyncTask(task)) return undefined;
  // One that is merged already, or whose catch-up worker is joining the two now, is not held up again.
  const open = readLandQueue(root).find(
    (e) => e.task === task && e.state !== "landed",
  );
  if (open?.state === "catching-up" || open?.steps.includes("merge") === true)
    return undefined;
  return landingClash(root, task, aheadInLine(root, task, o));
}

/**
 * Put `task` on the landing queue. A Task already waiting (stuck, or a crashed run's `landing`)
 * goes back to `queued` and keeps the steps it has done, so a retry resumes where it stopped; a
 * Task waiting on its catch-up worker is left to it.
 */
export async function enqueueLanding(
  root: string,
  task: string,
  o: LandOptions & {
    /** `task accept` has asked about clashes already. */
    clashChecked?: boolean;
    /** The written reason to queue it despite a clash (`land retry --despite-clash`). */
    clashReason?: string;
  } = {},
): Promise<LandEntry> {
  // The window-proof gate on every way into the queue (task P10.SS1.SH1.T235): a FleetView change
  // with no proof on its head is never queued, whoever accepted it. Its merge is gated again.
  const refused = isSyncTask(task)
    ? undefined
    : await landingGateAnywhere(root, task, popts(o));
  if (refused !== undefined) {
    await recordRefusal(root, task, "land", refused, popts(o));
    throw new WindowProofError(`not queued: ${refused.message}`);
  }
  // Nor is one that clashes with main or with a Task ahead of it (task P30.SS1.SH1.T92).
  const clash =
    o.clashChecked === true ? undefined : await mergeLineClash(root, task, o);
  if (clash !== undefined)
    o.log?.(
      await passClash(root, task, "land retry", clash, o.clashReason, popts(o)),
    );
  const now = (o.now ?? (() => new Date()))();
  const at = now.toISOString();
  const e = await updateQueue(root, (entries) => {
    const keep = entries.filter(
      (x) =>
        x.state !== "landed" ||
        now.getTime() - Date.parse(x.landed_at ?? x.updated_at) <
          LANDED_KEEP_MS,
    );
    entries.splice(0, entries.length, ...keep);
    const open = entries.find((x) => x.task === task && x.state !== "landed");
    if (open !== undefined) {
      if (open.state !== "catching-up") {
        open.state = "queued";
        delete open.reason;
        delete open.step;
        delete open.caught_up_at;
        delete open.unseen;
        delete open.runner_deaths;
        delete open.elsewhere;
        delete open.retries;
        open.updated_at = at;
      }
      return { ...open };
    }
    const fresh: LandEntry = {
      task,
      accepted_at: at,
      state: "queued",
      steps: [],
      catchups: 0,
      warnings: [],
      updated_at: at,
    };
    entries.push(fresh);
    return { ...fresh };
  });
  await record(root, LAND_QUEUED_EVENT, { task }, o);
  return e;
}

/**
 * Drop `task`'s open entry from the landing queue (`fleetctl land cancel`): nothing is merged,
 * pushed or undone, and the Task stays as the plan has it. Refused while that very Task is landing
 * under a live run. Resolves with the dropped entry, or undefined when none was open.
 */
export async function cancelLanding(
  root: string,
  task: string,
  o: LandOptions = {},
): Promise<LandEntry | undefined> {
  const dropped = await updateQueue(root, (entries) => {
    const i = entries.findIndex((x) => x.task === task && x.state !== "landed");
    if (i < 0) return undefined;
    const e = entries[i] as LandEntry;
    // A merge check is stopped with all it started: nothing is merged yet. Past the check the
    // landing is moving refs and cannot be stopped safely.
    const stopped = cancelChecks(root, task);
    if (e.state === "landing" && !stopped && lockHeld(root))
      throw new Error(
        `${task} is landing now; wait for it to finish or stop, then cancel`,
      );
    entries.splice(i, 1);
    return e;
  });
  if (dropped !== undefined)
    await record(
      root,
      LAND_CANCELLED_EVENT,
      { task, state: dropped.state, steps: dropped.steps },
      o,
    );
  return dropped;
}

// ---------------------------------------------------------------------------
// The run lock: one landing at a time per spacedock.

function lockPath(root: string): string {
  return join(landDir(root), LAND_LOCK_FILE);
}

function tryLock(root: string): string | undefined {
  mkdirSync(landDir(root), { recursive: true });
  const file = lockPath(root);
  const token = `${process.pid}:${Date.now()}:${Math.random()}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, token }), {
        flag: "wx",
      });
      return token;
    } catch {
      // Held: by a live process it stays; a dead holder's lock is taken over.
      let pid = 0;
      try {
        pid = Number(
          (JSON.parse(readFileSync(file, "utf8")) as { pid?: number }).pid,
        );
      } catch {
        pid = 0;
      }
      if (pid > 0 && pid !== process.pid && processAlive(pid)) return undefined;
      if (pid === process.pid) return undefined;
      rmSync(file, { force: true });
    }
  }
  return undefined;
}

/** Whether a live process other than this one holds the run lock. */
function lockHeld(root: string): boolean {
  const h = lockHolder(root);
  return h !== undefined && h.pid !== process.pid && h.alive;
}

/** The process the run lock names, this one included, and whether it lives; undefined with no lock. */
function lockHolder(root: string): { pid: number; alive: boolean } | undefined {
  try {
    const pid = Number(
      (JSON.parse(readFileSync(lockPath(root), "utf8")) as { pid?: number })
        .pid,
    );
    if (!(pid > 0)) return undefined;
    return { pid, alive: pid === process.pid || processAlive(pid) };
  } catch {
    return undefined;
  }
}

/** Whether any live process, this one included, is running the queue now. */
function landRunning(root: string): boolean {
  return lockHolder(root)?.alive === true;
}

function unlock(root: string, token: string): void {
  const file = lockPath(root);
  try {
    const held = JSON.parse(readFileSync(file, "utf8")) as { token?: string };
    if (held.token === token) rmSync(file, { force: true });
  } catch {
    // already gone
  }
}

// ---------------------------------------------------------------------------
// The steps

/** The merge refusals a catch-up worker can fix by merging the default branch in. */
function catchable(message: string): boolean {
  return (
    message.includes("has moved on since") ||
    message.includes("fails the repository's check")
  );
}

async function defaultMerge(
  root: string,
  task: string,
  onStepFailed?: (failure: StepFailure) => Promise<void>,
): Promise<MergeResult> {
  const { mergeTask } = await import("./ship-merge.ts");
  return mergeTask(root, task, { onStepFailed });
}

/** More than this of a failed step's output, or more failing tests, is not kept on the queue. */
const KEPT_OUTPUT = 20_000;
const KEPT_TESTS = 50;

/**
 * A step of the landing's check failed: keep it on the Task's entry, which `land status` shows while main is still
 * being tried, and wake the First Mate with one line (task P31.SS1.SH1.T32).
 */
async function stepFailed(
  root: string,
  task: string,
  failure: StepFailure,
  o: LandOptions,
): Promise<void> {
  const at = (o.now ?? (() => new Date()))();
  const failed: FailedStep = {
    step: failure.step,
    code: failure.code,
    tests: failure.tests
      .slice(0, KEPT_TESTS)
      .map((t) => t.replace(/ \[[\d.]+ ?m?s\]/, "")),
    output: failure.output.slice(-KEPT_OUTPUT),
    at: at.toISOString(),
    ...(failure.only === undefined ? {} : { only: failure.only }),
  };
  await patchEntry(root, task, { failed }, at);
  const words = `landing of ${task}: ${failedWords(failed)}`;
  o.log?.(words);
  const fleetHome = getFleetHome({ home: o.home });
  const fold = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  const spacedock =
    listSpacedocks({ fleetHome }).find((s) => fold(s.path) === fold(root))
      ?.name ?? basename(root);
  enqueueWake(wakeQueuePaths(fleetHome), {
    id: `land-failed-${spacedock}-${task}-${failed.at}`,
    ts: failed.at,
    spacedock,
    state: "blocked",
    line: `${words}; fleetctl land status`,
    reason: "landing-step-failed",
  });
}

/** A failed step in one line: its name, its first failing tests and what runs on main. */
export function failedWords(f: FailedStep, shown = 3): string {
  const more = f.tests.length - shown;
  const tests =
    f.tests.length === 0
      ? ""
      : `: ${f.tests.slice(0, shown).join("; ")}${more > 0 ? ` (and ${more} more)` : ""}`;
  return `the check failed at step \`${f.step}\` (exit ${f.code})${tests}`;
}

export const realRun: NonNullable<LandDeps["run"]> = (cmd, args, o) =>
  new Promise((done) => {
    let output = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const p = spawn(cmd, args, {
      cwd: o.cwd,
      shell: o.shell === true,
      env: o.env === undefined ? undefined : { ...process.env, ...o.env },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // A landing step (a merge, a build, a step after landing) goes behind the owner's own programs.
    lowerPriority(p.pid);
    p.stdout?.on("data", (d: Buffer) => {
      output += d;
    });
    p.stderr?.on("data", (d: Buffer) => {
      output += d;
    });
    if (o.timeoutMs !== undefined)
      timer = setTimeout(() => {
        output += `\ntimed out after ${Math.round((o.timeoutMs ?? 0) / 1000)} s`;
        p.kill();
      }, o.timeoutMs);
    p.on("error", (e) => {
      if (timer) clearTimeout(timer);
      done({ code: 127, output: `${output}${e.message}` });
    });
    p.on("close", (code) => {
      if (timer) clearTimeout(timer);
      done({ code: code ?? 1, output: output.trim() });
    });
  });

/** How many times one landing runs its merge when the default branch keeps moving under it. */
const MERGE_TRIES = 3;

/**
 * Take origin's default branch in (task P10.SS1.SH1.T95). Resolves with why the landing must
 * stop (a real conflict), or whether the branch moved; an origin that does not answer is a warning.
 */
function takeOriginMain(
  root: string,
  task: string,
  warnings: string[],
): { conflict?: string; moved: boolean } {
  let branch: string;
  try {
    branch = defaultBase(root);
  } catch {
    return { moved: false };
  }
  if (branch.startsWith("origin/")) return { moved: false };
  const t = takeOrigin(root, branch);
  if (t.outcome === "conflict")
    return {
      moved: false,
      conflict: `${branch} and origin's ${branch} conflict in ${t.files.join(", ")}; merge origin/${branch} into ${branch} by hand, then run fleetctl land retry ${task}`,
    };
  if (t.outcome === "unreachable") {
    const w = `origin's ${branch} was not taken: ${tail(t.reason)}`;
    if (!warnings.includes(w)) warnings.push(w);
  }
  return { moved: t.outcome === "taken" };
}

/** The last few lines of a program's output, for a reason or a ledger record. */
function tail(output: string, lines = 6): string {
  return output.trim().split(/\r?\n/).slice(-lines).join("\n");
}

async function defaultTeardown(root: string, task: string): Promise<string> {
  const { createHcClient } = await import("./herdr/client.ts");
  const { connectHc } = await import("./herdr/transport.ts");
  const { teardownTask, TeardownError } = await import("./teardown.ts");
  const { reportFiler } = await import("./memory-filing.ts");
  const session = await connectHc({ timeoutMs: 10_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const deps = { fileReport: reportFiler({}) };
    let r: Awaited<ReturnType<typeof teardownTask>>;
    try {
      r = await teardownTask(client, { task, repo: root }, deps);
    } catch (e) {
      // The owner accepted the work and it is merged: a Commander that never said done is no
      // reason to keep its terminal. Uncommitted changes are, so only that refusal is passed.
      if (
        e instanceof TeardownError &&
        e.kind === "unsafe" &&
        e.refusals.every((x) => x.startsWith("the Commander never reported"))
      )
        r = await teardownTask(client, { task, repo: root, force: true }, deps);
      else throw e;
    }
    return r.action === "nothing"
      ? "no terminal and no berth"
      : `closed ${r.closed.length} terminal(s)${r.berth === null ? "" : `, removed ${r.berth.path}`}`;
  } finally {
    session.close();
  }
}

async function defaultOnSectors(
  root: string,
  command: string,
  run: NonNullable<LandDeps["run"]>,
  opts: { guard?: boolean } = {},
): Promise<SectorRun[]> {
  const { getFleetHome, readFleetSettings } = await import("./fleet-home.ts");
  const { localSectorName, pairedSectors } = await import("./sector-names.ts");
  const {
    configFor,
    DEFAULT_CONFIG_FILE,
    loadConfigSource,
    REMOTE_TIMEOUT_SECONDS,
    remoteArgv,
  } = await import("./verify-sectors.ts");
  const { readUpdateRun, updateArgv } = await import("./land-update-guard.ts");
  const { sectorOsOf } = await import("./sector-names.ts");
  let settings = null;
  try {
    settings = readFleetSettings(getFleetHome());
  } catch {
    settings = null;
  }
  const local = localSectorName({ settings });
  const remotes = pairedSectors(settings).filter((s) => s !== local);
  const file = join(root, DEFAULT_CONFIG_FILE);
  const source = loadConfigSource([], () =>
    existsSync(file) ? readFileSync(file, "utf8") : null,
  );
  const out: SectorRun[] = [];
  const covered = [...remotes];
  for (const s of remotes) {
    try {
      const cfg = configFor(source, s, remotes);
      covered.push(cfg.machine);
      // T142: a machine update runs only in a checkout on main with nothing uncommitted, else in
      // the machine's clean copy, else not at all (degraded, with why).
      const { cmd, args } =
        opts.guard === true
          ? {
              cmd: "hc",
              args: [
                "exec",
                "--on",
                cfg.machine,
                "--timeout",
                String(REMOTE_TIMEOUT_SECONDS),
                "--",
                ...updateArgv(sectorOsOf(s, cfg.os), cfg.remotePath, command),
              ],
            }
          : remoteArgv(s, cfg, [command]);
      const r = await run(cmd, args, {
        cwd: root,
        timeoutMs: AFTER_TIMEOUT_MS,
      });
      out.push(
        opts.guard === true
          ? readUpdateRun(s, r.code, r.output)
          : { sector: s, ...r },
      );
    } catch (e) {
      out.push({ sector: s, code: 1, output: problem(e) });
    }
  }
  // B41: every other machine in the fleet too (a Windows laptop added with `sector add`), each
  // one it could not run on said as not upgraded.
  try {
    const { createHcClient } = await import("./herdr/client.ts");
    const { connectHc } = await import("./herdr/transport.ts");
    const { REMOTE_TIMEOUT, runOnOtherMachines } = await import(
      "./land-sectors.ts"
    );
    const { listSpacedocks } = await import("./fleet-home.ts");
    const { sameFolder } = await import("./clones.ts");
    const dock =
      listSpacedocks().find((d) =>
        sameFolder(d.path, root, process.platform as Platform),
      )?.name ?? (root.split(/[\\/]/).filter(Boolean).pop() as string);
    // Bug B49: the step runs up to REMOTE_TIMEOUT s there; a 10 s wait for the reply gave up first.
    const session = await connectHc({
      timeoutMs: REMOTE_TIMEOUT * 1000 + 20_000,
    });
    try {
      const client = createHcClient(session);
      await client.hello();
      // Without any user and password a remote's address may carry.
      const origin = runGitHidden(root, ["remote", "get-url", "origin"]);
      const cloneUrl =
        origin.code === 0 && origin.out !== ""
          ? origin.out.replace(/^(https?:\/\/)[^@/]*@/, "$1")
          : undefined;
      out.push(
        ...(await runOnOtherMachines(client, {
          command,
          dock,
          covered,
          cloneUrl,
          guard: opts.guard,
        })),
      );
    } finally {
      session.close();
    }
  } catch (e) {
    out.push({
      sector: "other machines",
      code: 0,
      output: `herdr-core did not list them: ${problem(e)}`,
      skipped: true,
    });
  }
  return out;
}

async function defaultDispatchCatchup(
  root: string,
  task: string,
): Promise<string> {
  const { createHcClient } = await import("./herdr/client.ts");
  const { connectHc } = await import("./herdr/transport.ts");
  const { closeAgent, findShipClass } = await import("./adapters.ts");
  const {
    dispatchTask,
    herdrAppWindow,
    LABEL_TASK,
    LABEL_SPACEDOCK,
    spacedockNameOf,
  } = await import("./dispatch.ts");
  const { makeRouting } = await import("./launch-route.ts");
  const { charter } = loadCharter(root);
  const shipClass = findShipClass(charter.ship.default_class);
  const session = await connectHc({ timeoutMs: 10_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    // The Commander that did the work reported done; its terminal gives way to the catch-up worker.
    const spacedock = spacedockNameOf(
      charter,
      root,
      process.platform as Platform,
    );
    const live = await client.call("terminal.list", {
      labels: { [LABEL_TASK]: task, [LABEL_SPACEDOCK]: spacedock },
    });
    for (const t of live.terminals) await closeAgent(client, t.address);
    const r = await dispatchTask(
      client,
      {
        task,
        repo: root,
        kind: "build",
        shipClass,
        model: shipClass.cheapModel,
        brief: CATCHUP_BRIEF,
      },
      {
        window: herdrAppWindow(),
        routing: makeRouting({ client }),
      },
    );
    return `catch-up worker ${r.address} (${r.class}, ${shipClass.cheapModel}) in ${r.berth.path}`;
  } finally {
    session.close();
  }
}

type Outcome =
  | { kind: "landed" }
  | { kind: "passed"; reason: string; merged: boolean }
  | { kind: "stuck"; step: string; reason: string; elsewhere?: boolean }
  | { kind: "catch-up"; step: string; reason: string };

/**
 * Where `task`'s branch is, for this machine (task P10.SS1.SH1.T103). A default branch that cannot be
 * read says nothing (`unknown`): the merge itself then says what is wrong.
 */
function whereBranch(
  root: string,
  task: string,
  _charter: Charter,
  o: LandOptions,
): BranchHome | { kind: "unknown" } {
  let base: string;
  try {
    base = defaultBase(root);
  } catch {
    return { kind: "unknown" };
  }
  if (base.startsWith("origin/")) return { kind: "unknown" };
  let machine: string | undefined;
  let since: number | undefined;
  try {
    const item = findItem(requirePlan(root, popts(o)), task);
    machine = item.machine;
    since = Date.parse(item.started ?? "") || undefined;
  } catch {
    machine = undefined;
  }
  return (o.branchHome ?? branchHome)(root, task, {
    base,
    here: localLandSector(o),
    machine,
    ...(since === undefined ? {} : { since }),
  });
}

/**
 * Take `task` off this machine's queue: its branch is not here (task P10.SS1.SH1.T103). One already in
 * origin's default branch is done in the plan. Recorded as `land.passed`; never throws.
 */
async function passLanding(
  root: string,
  task: string,
  reason: string,
  merged: boolean,
  o: LandOptions,
): Promise<void> {
  if (merged)
    try {
      const item = findItem(requirePlan(root, popts(o)), task);
      if (item.status !== "done") await moveItem(root, task, "done", popts(o));
    } catch (e) {
      o.log?.(`${task}: not marked done: ${problem(e)}`);
    }
  try {
    await updateQueue(root, (entries) => {
      const i = entries.findIndex(
        (x) => x.task === task && x.state !== "landed",
      );
      if (i >= 0) entries.splice(i, 1);
    });
  } catch (e) {
    o.log?.(`${task}: not taken off the queue: ${problem(e)}`);
  }
  await record(root, LAND_PASSED_EVENT, { task, reason, merged }, o);
  o.log?.(`${task} is not landed here: ${reason}`);
}

/**
 * Look again at the stuck entries whose merge has not run (task P10.SS1.SH1.T103, T235): one whose
 * branch is already in origin's default branch, or exists nowhere, is dropped with no wake; one
 * that waited for another machine to hand its branch over (`elsewhere`) is queued again once the
 * branch is on origin or here. One still elsewhere stays stuck and shown. The watcher's landing
 * pass runs it. Resolves with the Tasks dropped.
 */
export async function passStuckElsewhere(
  root: string,
  o: LandOptions = {},
): Promise<string[]> {
  const stuck = readLandQueue(root).filter((e) => e.state === "stuck");
  if (stuck.length === 0) return [];
  let charter: Charter;
  try {
    charter = loadCharter(root, popts(o)).charter;
  } catch {
    return [];
  }
  const passed: string[] = [];
  for (const e of stuck) {
    if (e.steps.includes("merge") || isSyncTask(e.task)) continue;
    const home = whereBranch(root, e.task, charter, o);
    if (home.kind === "in-origin" || home.kind === "none") {
      await passLanding(
        root,
        e.task,
        home.reason,
        home.kind === "in-origin",
        o,
      );
      passed.push(e.task);
    } else if (
      e.elsewhere === true &&
      (home.kind === "origin" || home.kind === "here")
    ) {
      await patchEntry(
        root,
        e.task,
        {
          state: "queued",
          step: undefined,
          reason: undefined,
          elsewhere: undefined,
        },
        (o.now ?? (() => new Date()))(),
      );
      o.log?.(`${e.task}: its branch was handed over; queued again`);
    }
  }
  return passed;
}

/**
 * On a machine that does not land for the spacedock (task P10.SS1.SH1.T235): push to origin the
 * branch of every accepted Task not done whose branch is here and that origin lacks, so the
 * landing machine takes it from there. A report pushes the branch already; this covers one whose
 * push failed or that was committed after. Never throws; resolves with the Tasks handed over.
 */
export async function handOverBranches(
  root: string,
  o: LandOptions = {},
): Promise<string[]> {
  const run = o.run ?? realRun;
  let items: { id: string; status: string; accepted?: unknown }[];
  try {
    items = requirePlan(root, popts(o)).items.filter((i) => i.level === "task");
  } catch {
    return [];
  }
  const handed: string[] = [];
  for (const t of items) {
    if (t.accepted === undefined || t.status === "done") continue;
    const branch = `${TASK_BRANCH_PREFIX}${t.id}`;
    const tip = runGitHidden(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}^{commit}`,
    ]).out;
    if (tip === "") continue;
    const theirs = runGitHidden(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${branch}^{commit}`,
    ]).out;
    if (theirs === tip) continue;
    const refused = publicPushProblem(root, [`refs/heads/${branch}`]);
    if (refused !== undefined) {
      o.log?.(`${t.id}: branch not handed over: ${refused}`);
      continue;
    }
    const { notForPush } = await import("./dereg-stop.ts");
    const held = notForPush(root, [branch]).get(branch);
    if (held !== undefined) {
      o.log?.(`${t.id}: branch not handed over: ${held}`);
      continue;
    }
    const p = await run("git", ["push", "--quiet", "origin", branch], {
      cwd: root,
    });
    if (p.code !== 0) {
      o.log?.(
        `${t.id}: branch not handed over: ${failureText(p.output, p.code)}`,
      );
      continue;
    }
    await record(root, LAND_HANDED_EVENT, { task: t.id, branch, tip }, o);
    handed.push(t.id);
  }
  return handed;
}

/** Run the steps of one Task's landing that are not done yet, recording each. */
async function landOne(
  root: string,
  entry: LandEntry,
  charter: Charter,
  o: LandOptions,
): Promise<Outcome> {
  const now = o.now ?? (() => new Date());
  const run = o.run ?? realRun;
  const task = entry.task;
  const steps = [...entry.steps];
  const warnings = [...entry.warnings];
  const done = async (step: string, detail: string, ok = true) => {
    if (ok) steps.push(step);
    await record(root, LAND_STEP_EVENT, { task, step, ok, detail }, o);
    await patchEntry(
      root,
      task,
      { steps: [...steps], warnings: [...warnings] },
      now(),
    );
  };
  const has = (s: string) => steps.includes(s);

  // A listed repo's sync (task P22.SS3.SH1.T2): merge guard, fast-forward and push of its own
  // repository; no plan Task, branch, berth or catch-up worker is involved.
  if (isSyncTask(task)) {
    const def = entryOfTask(charter, task);
    if (def === undefined)
      return {
        kind: "stuck",
        step: "merge",
        reason: `${task} is no longer listed under [[repo_sync]]; fleetctl land cancel ${task} drops it`,
      };
    const r = await landSyncRepo(def, {
      run,
      push: (repo, branch) => landingPush(repo, branch, { run }),
      done,
      has,
      warnings,
      platform: popts(o).platform,
      home: o.home,
    });
    if (r.kind === "stuck") return r;
    await done("done", `${def.repo} follows ${def.branch}`);
    return { kind: "landed" };
  }

  if (!has("merge")) {
    const home = whereBranch(root, task, charter, o);
    // Task P10.SS1.SH1.T179: a branch whose changes are already in main, or that exists nowhere,
    // leaves the queue quietly: no check, no merge, no repair worker, no retry.
    if (home.kind === "in-origin" || home.kind === "none")
      return {
        kind: "passed",
        reason: home.reason,
        merged: home.kind === "in-origin",
      };
    // Task P10.SS1.SH1.T235: accepted work on another machine and not on origin stays on this
    // queue, stuck and shown, until that machine hands its branch over (`handOverBranches`); the
    // watcher's pass looks again each time. Dropping it left accepted work landed nowhere.
    if (home.kind === "elsewhere")
      return {
        kind: "stuck",
        step: "merge",
        reason: home.reason,
        elsewhere: true,
      };
    if (home.kind === "origin") {
      try {
        takeOriginBranch(root, task, home.tip);
        o.log?.(`${task}: ${home.reason}`);
      } catch (e) {
        const m = problem(e);
        await record(
          root,
          LAND_STEP_EVENT,
          { task, step: "merge", ok: false, detail: m },
          o,
        );
        return { kind: "stuck", step: "merge", reason: m };
      }
    }
    let r: MergeResult | undefined;
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          if (charter.land.push) {
            const t = takeOriginMain(root, task, warnings);
            if (t.conflict !== undefined) throw new Error(t.conflict);
          }
          await patchEntry(root, task, { failed: undefined }, now());
          r = await (o.merge ?? defaultMerge)(root, task, (f) =>
            stepFailed(root, task, f, o),
          );
          break;
        } catch (e) {
          if (!(e instanceof MainMovedError) || attempt >= MERGE_TRIES) throw e;
          o.log?.(`${task}: ${e.message}`);
        }
      }
    } catch (e) {
      // A branch that does not exist is a stuck landing, never done (task P10.SS1.SH1.T163).
      const m = problem(e);
      await record(
        root,
        LAND_STEP_EVENT,
        { task, step: "merge", ok: false, detail: m },
        o,
      );
      // Cancelled meanwhile: no catch-up worker and nothing stuck.
      if (
        !readLandQueue(root).some(
          (x) => x.task === task && x.state !== "landed",
        )
      )
        return { kind: "passed", reason: CHECK_CANCELLED, merged: false };
      // A worker on the branch cannot fix main or the machine (task P30.SS1.SH1.T49).
      if (e instanceof NotTheBranchError)
        return {
          kind: "stuck",
          step: "merge",
          reason: `${m}; no catch-up worker was sent; fleetctl land retry ${task} runs it again`,
        };
      return catchable(m)
        ? { kind: "catch-up", step: "merge", reason: m }
        : { kind: "stuck", step: "merge", reason: m };
    }
    if (r !== undefined) {
      if (r.outcome === "conflict") {
        const m = `conflicts with ${r.branch} in ${r.files.join(", ")}`;
        await record(
          root,
          LAND_STEP_EVENT,
          { task, step: "merge", ok: false, detail: m },
          o,
        );
        return { kind: "catch-up", step: "merge", reason: m };
      }
      // Done only once the branch's tip is in the default branch (task P10.SS1.SH1.T163).
      const tip = runGitHidden(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${TASK_BRANCH_PREFIX}${task}^{commit}`,
      ]).out;
      if (tip === "" || !inBase(root, tip, r.branch)) {
        const m = `${TASK_BRANCH_PREFIX}${task} is not in ${r.branch} after the merge (${r.outcome}); the Task is not done`;
        await record(
          root,
          LAND_STEP_EVENT,
          { task, step: "merge", ok: false, detail: m },
          o,
        );
        return { kind: "stuck", step: "merge", reason: m };
      }
      warnings.push(...r.warnings);
      if (r.older !== undefined) warnings.push(r.older);
      // What the check left out, such as a test run this exact tree already passed (task
      // P30.SS1.SH1.T71), is part of the merge step's own record.
      const left = r.warnings.filter((w) => w.startsWith("the check: "));
      await done(
        "merge",
        [
          r.outcome === "up-to-date"
            ? `already in ${r.branch}`
            : `merged into ${r.branch} (${r.head.slice(0, 12)})`,
          ...left,
        ].join("; "),
      );
    }
  }

  if (!has("done")) {
    try {
      const item = findItem(requirePlan(root, popts(o)), task);
      if (item.status !== "done") await moveItem(root, task, "done", popts(o));
      await done("done", "the Task is done in the plan");
    } catch (e) {
      const m = problem(e);
      await done("done", m, false);
      return { kind: "stuck", step: "done", reason: m };
    }
  }

  if (!has("teardown")) {
    try {
      await done("teardown", await (o.teardown ?? defaultTeardown)(root, task));
    } catch (e) {
      // A berth left behind does not stop the landing; it is said in the warnings.
      warnings.push(`teardown: ${problem(e)}`);
      await done("teardown", `not torn down: ${problem(e)}`);
    }
  }

  if (!has("push")) {
    if (!charter.land.push)
      await done("push", "not pushed: [land] push = false");
    else {
      let branch: string;
      try {
        branch = defaultBase(root);
      } catch (e) {
        const m = problem(e);
        await done("push", m, false);
        return { kind: "stuck", step: "push", reason: m };
      }
      const remote = await run("git", ["remote", "get-url", "origin"], {
        cwd: root,
      });
      // Never the owner's plan or decisions to a public origin (task P8.SS1.SH1.T91).
      const refused =
        remote.code === 0
          ? publicPushProblem(root, [`refs/heads/${branch}`])
          : undefined;
      if (remote.code !== 0) await done("push", "not pushed: no origin remote");
      else if (refused !== undefined) {
        await done("push", refused, false);
        return { kind: "stuck", step: "push", reason: refused };
      } else {
        let p = await landingPush(root, branch, { run });
        if (p.code !== 0) {
          // Origin may have moved since the merge (a hand merge, pushed): take it and push again.
          let t: ReturnType<typeof takeOriginMain>;
          try {
            t = takeOriginMain(root, task, warnings);
          } catch (e) {
            const m = problem(e);
            await done("push", m, false);
            return { kind: "stuck", step: "push", reason: m };
          }
          if (t.conflict !== undefined) {
            await done("push", t.conflict, false);
            return { kind: "stuck", step: "push", reason: t.conflict };
          }
          if (t.moved) p = await landingPush(root, branch, { run });
        }
        if (p.code !== 0) {
          const m = `git push origin ${branch} failed: ${failureText(p.output, p.code)}`;
          await done("push", m, false);
          return { kind: "stuck", step: "push", reason: m };
        }
        await done("push", `pushed ${branch} to origin`);
        // T125: the task's own branch leaves origin once it is in the default branch. Its trouble is a warning.
        if (!has("branch-delete")) {
          try {
            const line = await deleteLandedBranch(
              root,
              `${TASK_BRANCH_PREFIX}${task}`,
              branch,
              run,
            );
            await done("branch-delete", line);
          } catch (e) {
            warnings.push(`branch-delete: ${problem(e)}`);
            await done("branch-delete", `left as it is: ${problem(e)}`);
          }
        }
      }
    }
  }

  for (const [i, command] of charter.land.after.entries()) {
    const step = `after:${i}`;
    if (has(step)) continue;
    const sectors = command.startsWith(SECTORS_PREFIX);
    const cmd = sectors ? command.slice(SECTORS_PREFIX.length).trim() : command;
    const here = await run(cmd, [], {
      cwd: root,
      shell: true,
      timeoutMs: AFTER_TIMEOUT_MS,
    });
    const lines = [`here: exit ${here.code}`];
    let failed = "";
    if (here.code !== 0) {
      const m = `${cmd} failed here (exit ${here.code}): ${failureText(here.output, here.code)}`;
      // T142: a machine update never leaves a landed merge stuck; this machine is degraded.
      if (sectors) {
        lines[0] = `here: degraded (exit ${here.code})`;
        warnings.push(`${command}: this machine is degraded: ${m}`);
      } else failed = m;
    }
    if (sectors) {
      let remote: SectorRun[];
      try {
        remote = await (
          o.onSectors ?? ((r, c, x) => defaultOnSectors(r, c, run, x))
        )(root, cmd, { guard: true });
      } catch (e) {
        remote = [
          {
            sector: "other machines",
            code: 0,
            output: problem(e),
            skipped: true,
          },
        ];
      }
      for (const r of remote) {
        if (r.skipped === true) {
          // Not run there (B41): said in the step and the warnings, never passed over in silence.
          const why = failureText(r.output, r.code);
          lines.push(`${r.sector}: not run (${why})`);
          warnings.push(`${command}: not run on ${r.sector}: ${why}`);
          continue;
        }
        if (r.code === 0) {
          lines.push(`${r.sector}: exit 0`);
          continue;
        }
        // T142: a failed update on another machine marks it degraded with a readable reason; the
        // merge is landed and stays landed.
        lines.push(`${r.sector}: degraded (exit ${r.code})`);
        warnings.push(
          `${command}: ${r.sector} is degraded: ${cmd} failed there (exit ${r.code}): ${failureText(r.output, r.code)}`,
        );
      }
    }
    if (failed !== "") {
      await done(step, `${command}: ${failed}`, false);
      return { kind: "stuck", step: `${step} (${command})`, reason: failed };
    }
    await done(step, `${command}: ${lines.join(", ")}`);
  }

  // Bug B48: a Herdr update puts Herdr's own icon back and nothing restored the insignia. Each
  // landing checks every machine and swaps where the app changed (an open Herdr gets a helper that
  // swaps once it is closed). Its trouble is a warning; it never stops a landing.
  const icon = o.icon ?? process.env.FLEETCTL_NO_ICON !== "1";
  if (icon && !has("icon")) {
    const here = await run(LAND_ICON_COMMAND, [], {
      cwd: root,
      shell: true,
      timeoutMs: AFTER_TIMEOUT_MS,
    });
    const lines = [`here: exit ${here.code}`];
    if (here.code !== 0)
      warnings.push(
        `${LAND_ICON_COMMAND} failed here (exit ${here.code}): ${failureText(here.output, here.code)}`,
      );
    let remote: SectorRun[] = [];
    try {
      remote = await (o.onSectors ?? ((r, c) => defaultOnSectors(r, c, run)))(
        root,
        LAND_ICON_COMMAND,
      );
    } catch (e) {
      warnings.push(`${LAND_ICON_COMMAND}: other machines: ${problem(e)}`);
    }
    for (const r of remote) {
      if (r.skipped === true) {
        lines.push(`${r.sector}: not run (${tail(r.output)})`);
        warnings.push(
          `${LAND_ICON_COMMAND}: not run on ${r.sector}: ${tail(r.output)}`,
        );
        continue;
      }
      lines.push(`${r.sector}: exit ${r.code}`);
      if (r.code !== 0)
        warnings.push(
          `${LAND_ICON_COMMAND} failed on ${r.sector} (exit ${r.code}): ${failureText(r.output, r.code)}`,
        );
    }
    await done("icon", `${LAND_ICON_COMMAND}: ${lines.join(", ")}`);
  }
  return { kind: "landed" };
}

/**
 * The Tasks whose work landed inside `task`'s merge close now, not at the watcher's next look (task
 * P30.SS1.SH1.T126). The landing is over by then; nothing here fails it.
 */
async function closeWhatItCarried(
  root: string,
  task: string,
  o: LandOptions,
): Promise<void> {
  if (isSyncTask(task)) return;
  try {
    const { settleCarried } = await import("./review-close.ts");
    for (const id of (await settleCarried(root, popts(o))).closed)
      o.log?.(`${id}: closed, its work is on the default branch`);
  } catch (e) {
    o.log?.(`${task}: what it carried is not closed yet: ${problem(e)}`);
  }
}

/** Why this machine is marked degraded in the charter's `[director]` machines, or undefined. */
function degradedHere(
  charter: Charter | undefined,
  o: LandOptions,
): string | undefined {
  const self = localLandSector(o);
  return charter?.director?.machines.find(
    (d) => d.degraded !== undefined && isSelfMachine(d, self),
  )?.degraded;
}

/** How many times a notes-only branch's failed landing check is run again before it is left stuck. */
export const MAX_NOTE_RETRIES = 2;

/**
 * Files that are notes: an agent cannot make them pass a check that failed for another reason.
 * Markdown, the issue notes under `.scratch/`, and the plan and decision records fleetctl keeps in
 * git (`.fleet-plan/`, `.fleet-decisions/`), which a branch carries when its copy committed them.
 */
const NOTE_FILE =
  /^(\.scratch|\.fleet-plan|\.fleet-decisions)\/|(^|\/)\.scratch\/|\.(md|markdown)$/i;

/**
 * Whether `task`'s branch changes notes only (task P10.SS1.SH1.T235): every file it changes from
 * where it left the default branch is a note ({@link NOTE_FILE}). A branch that cannot be read is not.
 */
export function notesOnly(root: string, task: string): boolean {
  try {
    freshenOrigin(root);
    const files = branchChange(root, task).files;
    return files.length > 0 && files.every((f) => NOTE_FILE.test(f));
  } catch {
    return false;
  }
}

/**
 * A notes-only branch never gets a catch-up worker (task P10.SS1.SH1.T235): a catch-up agent was
 * started for a test timeout or a flaky test when the branch only added notes. A failed check is
 * run again, up to {@link MAX_NOTE_RETRIES} times; a conflict, a default branch that moved on, or
 * a check that still fails leaves it stuck for `fleetctl land retry`, with no agent started.
 */
async function notesRetry(
  root: string,
  entry: LandEntry,
  out: Extract<Outcome, { kind: "catch-up" }>,
  o: LandOptions,
): Promise<"queued" | "stuck"> {
  const now = (o.now ?? (() => new Date()))();
  const tries = entry.retries ?? 0;
  if (
    out.reason.includes("fails the repository's check") &&
    tries < MAX_NOTE_RETRIES
  ) {
    await patchEntry(
      root,
      entry.task,
      {
        state: "queued",
        retries: tries + 1,
        step: out.step,
        reason: out.reason,
      },
      now,
    );
    await record(
      root,
      LAND_RETRY_EVENT,
      { task: entry.task, attempt: tries + 1, why: out.reason },
      o,
    );
    o.log?.(
      `${entry.task}: notes only; the check is run again (${tries + 1} of ${MAX_NOTE_RETRIES}), no catch-up worker`,
    );
    return "queued";
  }
  const reason = `${out.reason}; the branch changes notes only, so no catch-up worker was sent; fleetctl land retry ${entry.task} runs it again`;
  await patchEntry(
    root,
    entry.task,
    { state: "stuck", step: out.step, reason },
    now,
  );
  await record(
    root,
    LAND_STUCK_EVENT,
    { task: entry.task, step: out.step, reason },
    o,
  );
  return "stuck";
}

/** Send a catch-up worker, or leave the landing stuck when enough have been sent or none can go. */
async function catchUp(
  root: string,
  entry: LandEntry,
  out: Extract<Outcome, { kind: "catch-up" }>,
  o: LandOptions,
  charter?: Charter,
): Promise<void> {
  const now = (o.now ?? (() => new Date()))();
  // Task P10.SS1.SH1.T179: a machine marked degraded starts no repair worker; the landing waits stuck.
  const down = degradedHere(charter, o);
  if (down !== undefined) {
    const reason = `${out.reason}; no catch-up worker was sent: this machine is marked degraded: ${down}`;
    await patchEntry(
      root,
      entry.task,
      { state: "stuck", step: out.step, reason },
      now,
    );
    await record(
      root,
      LAND_STUCK_EVENT,
      { task: entry.task, step: out.step, reason },
      o,
    );
    return;
  }
  if (entry.catchups >= MAX_CATCHUPS) {
    const reason = `${MAX_CATCHUPS} catch-up workers did not make it land; last: ${out.reason}`;
    await patchEntry(
      root,
      entry.task,
      { state: "stuck", step: out.step, reason },
      now,
    );
    await record(
      root,
      LAND_STUCK_EVENT,
      { task: entry.task, step: out.step, reason },
      o,
    );
    return;
  }
  // Noted before the dispatch, so the worker's own dispatch record comes after it.
  const at = now.toISOString();
  let main: string | undefined;
  try {
    const tip = runGitHidden(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${defaultBase(root)}^{commit}`,
    ]);
    main = tip.code === 0 ? tip.out : undefined;
  } catch {
    main = undefined;
  }
  try {
    const where = await (o.dispatchCatchup ?? defaultDispatchCatchup)(
      root,
      entry.task,
    );
    await patchEntry(
      root,
      entry.task,
      {
        state: "catching-up",
        step: out.step,
        reason: out.reason,
        catchups: entry.catchups + 1,
        catchup_at: at,
        catchup_main: main,
        unseen: undefined,
        worker_idle_since: undefined,
        worker_lacks: undefined,
        worker_told_at: undefined,
      },
      now,
    );
    await record(
      root,
      LAND_CATCHUP_EVENT,
      { task: entry.task, why: out.reason, where },
      o,
    );
    o.log?.(`${entry.task}: ${out.reason}; sent ${where}`);
  } catch (e) {
    const reason = `${out.reason}; the catch-up worker could not be sent: ${problem(e)}`;
    await patchEntry(
      root,
      entry.task,
      { state: "stuck", step: out.step, reason },
      now,
    );
    await record(
      root,
      LAND_STUCK_EVENT,
      { task: entry.task, step: out.step, reason },
      o,
    );
  }
}

/**
 * The catch-up worker's latest status report, or null while it has none. Only reports after the
 * worker's own dispatch count, so the Commander's earlier `done` is never taken for the worker's.
 */
function workerReport(
  records: Parameters<typeof taskHistory>[0],
  e: LandEntry,
  platform: Platform,
): KeptReport | null {
  const h = taskHistory(records, e.task, platform);
  if (
    h.dispatch === null ||
    Date.parse(h.dispatch.ts) < Date.parse(e.catchup_at ?? e.updated_at)
  )
    return null;
  return lastStatus(h.reports);
}

/**
 * Whether the catch-up worker of `e` finished without saying so (task P30.SS1.SH1.T28; DeskCam's
 * P1.SS1.SH1.T9 merged main in, committed and never reported, and its landing waited 20 minutes).
 * The branch shows it: committed to since the worker was sent, with the default branch of that moment
 * in it, nothing uncommitted in its isolated copy, and neither a commit nor a turn of the worker's for
 * `CATCHUP_QUIET_MS`. A worker that says it waits (paused, needs-decision) is left to its wait. A
 * wrong guess merges nothing bad: the landing runs the merge's own check. Never throws.
 */
function finishedUnseen(
  root: string,
  e: LandEntry,
  records: Parameters<typeof taskHistory>[0],
  last: KeptReport | null,
  now: Date,
): boolean {
  if (last !== null && last.state !== "working") return false;
  const sent = Date.parse(e.catchup_at ?? e.updated_at);
  const quietSince = now.getTime() - CATCHUP_QUIET_MS;
  if (!(sent <= quietSince)) return false;
  try {
    const branch = `${TASK_BRANCH_PREFIX}${e.task}`;
    const tip = runGitHidden(root, [
      "log",
      "-1",
      "--format=%ct",
      `refs/heads/${branch}`,
      "--",
    ]);
    const committed = Number(tip.out) * 1000;
    if (tip.code !== 0 || !(committed > 0)) return false;
    // git keeps whole seconds
    if (committed < Math.floor(sent / 1000) * 1000 || committed > quietSince)
      return false;
    const main = e.catchup_main ?? `refs/heads/${defaultBase(root)}`;
    if (
      runGitHidden(root, [
        "merge-base",
        "--is-ancestor",
        main,
        `refs/heads/${branch}`,
      ]).code !== 0
    )
      return false;
    if (
      records.some(
        (r) =>
          Date.parse(r.ts) > quietSince &&
          ((r.kind === "usage.tokens" && r.data?.task === e.task) ||
            (r.kind === REPORT_KIND && r.actor === `cmd-${e.task}`)),
      )
    )
      return false;
    const folder = worktreeOf(root, branch);
    return folder === undefined || isClean(folder);
  } catch {
    return false;
  }
}

/**
 * Look at every catch-up worker that has not reported (task P30.SS1.SH1.T46) and note on its entry
 * whether it is idle at its prompt and what its branch still lacks. Resolves with the Tasks whose idle
 * worker's branch lacks nothing: their landings can go on, and the landing's own check decides. With
 * `tell` an idle worker whose branch lacks something gets one inbox message saying what; the watcher
 * types it at its prompt. A worker that says it waits, was only just sent, works or cannot be seen is
 * left alone. Only a run that holds the landing lock tells, so no worker is told twice.
 */
export async function seeIdleWorkers(
  root: string,
  o: LandOptions = {},
  tell = false,
): Promise<Set<string>> {
  const ready = new Set<string>();
  const waiting = readLandQueue(root).filter((e) => e.state === "catching-up");
  if (waiting.length === 0) return ready;
  const records = readLedger(ledgerPath(root, popts(o))).records;
  for (const e of waiting) {
    const now = (o.now ?? (() => new Date()))();
    const change = (c: Partial<LandEntry>) =>
      updateQueue(root, (entries) => {
        const x = entries.find(
          (y) =>
            y.task === e.task &&
            y.state === "catching-up" &&
            y.catchups === e.catchups,
        );
        if (x !== undefined) Object.assign(x, c);
      });
    const last = workerReport(records, e, popts(o).platform);
    const sent = Math.max(
      Date.parse(e.catchup_at ?? e.updated_at),
      Date.parse(
        taskHistory(records, e.task, popts(o).platform).dispatch?.ts ?? "",
      ) || 0,
    );
    let lacks: string[] | undefined;
    if (
      (last === null || last.state === "working") &&
      now.getTime() - sent >= CATCHUP_START_MS
    )
      try {
        if ((await (o.workerAt ?? lookAtWorker)(root, e.task)) === "prompt") {
          const main = defaultBase(root);
          lacks = branchLacks(
            root,
            `${TASK_BRANCH_PREFIX}${e.task}`,
            e.catchup_main ?? `refs/heads/${main}`,
            main,
            loadCharter(root, popts(o)).charter.land.push,
          );
        }
      } catch (err) {
        o.log?.(
          `${e.task}: its catch-up worker not looked at: ${problem(err)}`,
        );
      }
    if (lacks === undefined) {
      if (e.worker_idle_since !== undefined)
        await change({ worker_idle_since: undefined, worker_lacks: undefined });
      continue;
    }
    const text = lacks.length === 0 ? undefined : lacks.join("; ");
    if (e.worker_idle_since === undefined || e.worker_lacks !== text)
      await change({
        worker_idle_since: e.worker_idle_since ?? now.toISOString(),
        worker_lacks: text,
      });
    if (text === undefined) {
      ready.add(e.task);
      continue;
    }
    if (!tell || e.worker_told_at !== undefined) continue;
    try {
      const { sendInbox } = await import("./inbox.ts");
      await sendInbox(
        root,
        e.task,
        `the landing waits for you, and this is missing: ${text}. Put it right, run the check, commit, then end by running this one command: ${CATCHUP_REPORT}`,
        { ...popts(o), from: "landing" },
      );
      await change({ worker_told_at: now.toISOString() });
      await record(root, LAND_TOLD_EVENT, { task: e.task, lacks: text }, o);
      o.log?.(
        `${e.task}: told its idle catch-up worker what is missing: ${text}`,
      );
    } catch (err) {
      o.log?.(`${e.task}: its idle catch-up worker not told: ${problem(err)}`);
    }
  }
  return ready;
}

/**
 * Catch-up workers that have reported: `done` puts the Task back on the queue (first in line);
 * `failed` or `blocked` leaves it stuck with the worker's words. `ready` names Tasks whose worker is
 * idle with nothing missing (`seeIdleWorkers`): they go back on the queue too. Safe to run from several
 * processes at once: an entry changes only while it is still `catching-up`.
 */
async function collectCatchups(
  root: string,
  o: LandOptions,
  ready: ReadonlySet<string> = new Set(),
): Promise<void> {
  const waiting = readLandQueue(root).filter((e) => e.state === "catching-up");
  if (waiting.length === 0) return;
  const records = readLedger(ledgerPath(root, popts(o))).records;
  const now = (o.now ?? (() => new Date()))();
  for (const e of waiting) {
    const last = workerReport(records, e, popts(o).platform);
    const unseen =
      last?.state !== "done" &&
      last?.state !== "failed" &&
      last?.state !== "blocked" &&
      (ready.has(e.task) || finishedUnseen(root, e, records, last, now));
    if (unseen)
      o.log?.(`${e.task}: its catch-up worker finished without a report`);
    if (last?.state === "done" || unseen)
      await updateQueue(root, (entries) => {
        const i = entries.findIndex(
          (x) => x.task === e.task && x.state === "catching-up",
        );
        if (i < 0) return;
        const [x] = entries.splice(i, 1) as [LandEntry];
        x.state = "queued";
        x.caught_up_at = now.toISOString();
        if (unseen) x.unseen = true;
        x.updated_at = now.toISOString();
        const first = entries.findIndex((y) => y.state !== "landed");
        entries.splice(first < 0 ? entries.length : first, 0, x);
      });
    else if (last?.state === "failed" || last?.state === "blocked") {
      const reason = `the catch-up worker reported ${last.state}: ${last.line}`;
      const changed = await updateQueue(root, (entries) => {
        const x = entries.find(
          (y) => y.task === e.task && y.state === "catching-up",
        );
        if (x === undefined) return false;
        Object.assign(x, {
          state: "stuck",
          reason,
          updated_at: now.toISOString(),
        });
        return true;
      });
      if (changed)
        await record(
          root,
          LAND_STUCK_EVENT,
          { task: e.task, step: e.step ?? "merge", reason },
          o,
        );
    }
  }
}

/**
 * Start `fleetctl land run --root <root>` as its own detached process, so the landing goes on after
 * the reporting command returns and after the landing's teardown closes the worker's terminal. What
 * it says goes to `.fleet/land/run.log`; the ledger has every step. Off while FLEETCTL_NO_AUTOLAND=1:
 * resolves with whether a run was started.
 */
export function startLandRun(root: string): boolean {
  if (process.env.FLEETCTL_NO_AUTOLAND === "1") return false;
  const [cmd, ...pre] = selfCommand() as [string, ...string[]];
  mkdirSync(landDir(root), { recursive: true });
  const log = openSync(join(landDir(root), LAND_RUN_LOG), "a");
  try {
    const child = spawn(cmd, [...pre, "land", "run", "--root", root], {
      cwd: root,
      // The landing is the queue's own, also when an agent's report starts it (task P30.SS1.SH1.T47).
      env: withoutAgent(process.env),
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
    // The landing run and all it starts (its checks, builds and steps) go behind the owner's own programs.
    lowerPriority(child.pid);
    child.on("error", () => {});
    child.unref();
    return child.pid !== undefined;
  } finally {
    closeSync(log);
  }
}

export interface CatchupReportOptions extends LandOptions {
  /** Runs the queue once the Task is back on it; default {@link startLandRun}. */
  start?: (root: string) => unknown;
}

/**
 * A report from the berth of `task` (bug B37): when that Task's landing waits on its catch-up
 * worker, take the worker's report now instead of at the watcher's next look. `done` puts the Task
 * back on the queue and starts the queue; `failed` or `blocked` leaves it stuck. Resolves with the
 * landing's state afterwards, or undefined when no landing was waiting on a worker for this Task.
 */
export async function catchupReported(
  root: string,
  task: string,
  o: CatchupReportOptions = {},
): Promise<LandState | undefined> {
  // Also with `[land] auto` off: only an entry somebody queued can wait for a worker (task P30.SS2.SH5.T14).
  const waits = (t: string) =>
    readLandQueue(root).find((e) => e.task === t && e.state !== "landed");
  if (waits(task)?.state !== "catching-up") return undefined;
  await collectCatchups(root, o);
  const after = waits(task);
  if (after?.state === "queued") await (o.start ?? startLandRun)(root);
  return after?.state;
}

/**
 * A `done` report from `task` whose branch is already in the default branch (task P30.SS1.SH1.T47): its
 * open landing goes on now, also a stuck one, and finds nothing left to merge. Resolves with the
 * landing's state afterwards, or undefined when none was open.
 */
export async function landingOnMain(
  root: string,
  task: string,
  o: CatchupReportOptions = {},
): Promise<LandState | undefined> {
  const state = () =>
    readLandQueue(root).find((e) => e.task === task && e.state !== "landed")
      ?.state;
  if (state() === "catching-up") return catchupReported(root, task, o);
  if (!autoLandOn(root, o)) return undefined;
  if (state() === "stuck") {
    await enqueueLanding(root, task, o);
    await (o.start ?? startLandRun)(root);
  }
  return state();
}

export interface LandRun {
  /** True when another process held the spacedock's landing; this run did nothing. */
  busy: boolean;
  landed: string[];
  stuck: { task: string; step: string; reason: string }[];
  catchingUp: { task: string; reason: string }[];
  /** Set when another machine lands for this spacedock: this run did nothing (bug B36). */
  elsewhere?: string;
  /** Tasks taken off this machine's queue: their branch is not here (task P10.SS1.SH1.T103). */
  passed: { task: string; reason: string }[];
}

/**
 * Run the spacedock's landing queue until nothing is queued: one Task at a time, oldest first.
 * Resolves with `busy` when another process is landing here (that run picks up what was queued).
 */
export async function runLandQueue(
  repo: string,
  o: LandOptions = {},
): Promise<LandRun> {
  const root = findRepoRoot(repo, popts(o));
  const result: LandRun = {
    busy: false,
    landed: [],
    stuck: [],
    catchingUp: [],
    passed: [],
  };
  const away = landElsewhereAt(root, o);
  if (away !== undefined) {
    result.elsewhere = away;
    return result;
  }
  for (;;) {
    const token = tryLock(root);
    if (token === undefined) {
      result.busy =
        result.landed.length +
          result.stuck.length +
          result.catchingUp.length +
          result.passed.length ===
        0;
      return result;
    }
    try {
      let charter: Charter;
      try {
        charter = loadCharter(root, popts(o)).charter;
      } catch (e) {
        throw new Error(`the charter does not load: ${problem(e)}`);
      }
      for (;;) {
        await collectCatchups(root, o, await seeIdleWorkers(root, o, true));
        const next = readLandQueue(root).find(
          (e) => e.state === "queued" || e.state === "landing",
        );
        if (next === undefined) break;
        const now = (o.now ?? (() => new Date()))();
        // This run holds the lock, so an entry still at `landing` was left by a runner that died
        // (task P30.SS1.SH1.T28). It is taken up at the step it had reached, a few times at most: a
        // landing that kills its own runner must not start again for ever.
        if (next.state === "landing") {
          const deaths = (next.runner_deaths ?? 0) + 1;
          if (deaths > MAX_RUNNER_DEATHS) {
            const step = "landing";
            const reason = `its runner died ${deaths} times before the landing ended (done so far: ${next.steps.join(", ") || "nothing"}); fleetctl land retry ${next.task} runs it again`;
            await patchEntry(
              root,
              next.task,
              { state: "stuck", step, reason },
              now,
            );
            await record(
              root,
              LAND_STUCK_EVENT,
              { task: next.task, step, reason },
              o,
            );
            result.stuck.push({ task: next.task, step, reason });
            continue;
          }
          await patchEntry(root, next.task, { runner_deaths: deaths }, now);
          const why =
            "the runner died before the landing ended; taken up again";
          await record(root, LAND_QUEUED_EVENT, { task: next.task, why }, o);
          o.log?.(`${next.task}: ${why}`);
        }
        await patchEntry(root, next.task, { state: "landing" }, now);
        o.log?.(`landing ${next.task}`);
        let out: Outcome;
        try {
          out = await landOne(root, next, charter, o);
        } catch (e) {
          out = { kind: "stuck", step: "landing", reason: problem(e) };
        }
        const after = (o.now ?? (() => new Date()))();
        if (out.kind === "passed") {
          await passLanding(root, next.task, out.reason, out.merged, o);
          result.passed.push({ task: next.task, reason: out.reason });
        } else if (out.kind === "landed") {
          await patchEntry(
            root,
            next.task,
            { state: "landed", landed_at: after.toISOString() },
            after,
          );
          await record(root, LAND_LANDED_EVENT, { task: next.task }, o);
          await recordLanding(root, next.task, popts(o));
          result.landed.push(next.task);
          await closeWhatItCarried(root, next.task, o);
        } else if (out.kind === "stuck") {
          await patchEntry(
            root,
            next.task,
            {
              state: "stuck",
              step: out.step,
              reason: out.reason,
              elsewhere: out.elsewhere === true ? true : undefined,
            },
            after,
          );
          await record(
            root,
            LAND_STUCK_EVENT,
            { task: next.task, step: out.step, reason: out.reason },
            o,
          );
          result.stuck.push({
            task: next.task,
            step: out.step,
            reason: out.reason,
          });
        } else {
          const fresh = readLandQueue(root).find(
            (e) => e.task === next.task && e.state !== "landed",
          );
          if (notesOnly(root, next.task)) {
            const r = await notesRetry(root, fresh ?? next, out, o);
            if (r === "stuck")
              result.stuck.push({
                task: next.task,
                step: out.step,
                reason:
                  readLandQueue(root).find(
                    (e) => e.task === next.task && e.state !== "landed",
                  )?.reason ?? out.reason,
              });
            continue;
          }
          await catchUp(root, fresh ?? next, out, o, charter);
          const now2 = readLandQueue(root).find(
            (e) => e.task === next.task && e.state !== "landed",
          );
          if (now2?.state === "stuck")
            result.stuck.push({
              task: next.task,
              step: out.step,
              reason: now2.reason ?? out.reason,
            });
          else result.catchingUp.push({ task: next.task, reason: out.reason });
        }
      }
    } finally {
      unlock(root, token);
    }
    // A Task queued while the lock was being let go is landed now, not at the watcher's next look.
    if (!readLandQueue(root).some((e) => e.state === "queued")) return result;
  }
}

export interface Waiting extends LandEntry {
  /** Milliseconds since it was accepted. */
  waited_ms: number;
  /** For `catching-up`: the state of the worker's latest report, when it has made one. */
  worker?: string;
  /** The process that was landing it is gone (task P30.SS1.SH1.T28); `runner_pid` names it when known. */
  runner_died?: boolean;
  runner_pid?: number;
  /** Ready to go on with no run at work on this queue: `land status` starts one. */
  idle?: boolean;
  /**
   * For `landing`: what its check does in the machine's test queue just now (task
   * P30.SS1.SH1.T71). On 25 Dec a landing waited 28 minutes behind agents' runs while this said
   * only `landing`, so it looked hung.
   */
  tests?: LandTests;
}

/** A landing's check in the machine's test queue. */
export interface LandTests {
  /** `waiting` for a test place, or `testing` once it has one. */
  state: "waiting" | "testing";
  /** Since when it waits, or since when it tests (ISO 8601). */
  since: string;
  /** How long that is, in milliseconds. */
  for_ms: number;
  /** While waiting: its place in the queue, of how many. */
  place?: number;
  of?: number;
  /** While waiting: whose tests run now, each by its Task or else its folder. */
  behind?: string[];
  /** The machine the queue is on. */
  machine: string;
}

/**
 * What the landing of `task` in the repository `root` does in the machine's test queue, or
 * undefined when it neither waits nor tests there (or the queue is off). A run is that landing's
 * when it is a landing's, names the Task, and is for this repository (named by the run, else by
 * its folder).
 */
export function landTests(
  root: string,
  task: string,
  o: {
    /** The machine's lock file; default `testLockPath()`. */
    lock?: string | null;
    now?: number;
    alive?: (pid: number) => boolean;
    machine?: string;
  } = {},
): LandTests | undefined {
  const lock = o.lock === undefined ? testLockPath() : o.lock;
  if (lock === null) return undefined;
  const now = o.now ?? Date.now();
  const fold = (s: string) =>
    s.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const here = fold(root);
  const mine = (r: {
    cwd: string;
    task?: string;
    kind?: string;
    repo?: string;
  }): boolean =>
    r.kind === "landing" &&
    r.task !== undefined &&
    r.task.toLowerCase() === task.toLowerCase() &&
    (r.repo !== undefined
      ? fold(r.repo) === here
      : fold(r.cwd) === here || fold(r.cwd).startsWith(`${here}/`));
  let q: ReturnType<typeof testQueueNow>;
  try {
    q = testQueueNow(lock, o.alive === undefined ? {} : { alive: o.alive });
  } catch {
    return undefined;
  }
  const machine = o.machine ?? hostname();
  const ms = (since: string) => {
    const at = Date.parse(since);
    return Number.isFinite(at) ? Math.max(0, now - at) : 0;
  };
  const running = q.running.find(mine);
  if (running !== undefined)
    return {
      state: "testing",
      since: running.started,
      for_ms: ms(running.started),
      machine,
    };
  const at = q.waiting.findIndex(mine);
  if (at < 0) return undefined;
  const t = q.waiting[at] as (typeof q.waiting)[number];
  return {
    state: "waiting",
    since: t.since,
    for_ms: ms(t.since),
    place: at + 1,
    of: q.waiting.length,
    behind: q.running.map((r) => r.task ?? r.cwd),
    machine,
  };
}

/** A landing's place in the test queue in words, as `land status` says it. */
export function landTestsWords(t: LandTests): string {
  const min = `${Math.floor(t.for_ms / 60_000)} min`;
  if (t.state === "testing")
    return `testing on ${t.machine} since ${t.since} (${min})`;
  const whose =
    t.behind === undefined || t.behind.length === 0
      ? "a test place"
      : `the tests of ${t.behind.join(", ")}`;
  return `waiting for ${whose} on ${t.machine}, place ${t.place} of ${t.of}, for ${min}`;
}

/** Every Task accepted and not landed, oldest first, with how long it has waited. */
export function landStatus(repo: string, o: LandOptions = {}): Waiting[] {
  const root = findRepoRoot(repo, popts(o));
  const now = (o.now ?? (() => new Date()))().getTime();
  const open = readLandQueue(root).filter((e) => e.state !== "landed");
  // A worker's report shows at once, before any queue run has taken it.
  let records: Parameters<typeof taskHistory>[0] | undefined;
  if (open.some((e) => e.state === "catching-up"))
    try {
      records = readLedger(ledgerPath(root, popts(o))).records;
    } catch {
      records = undefined;
    }
  // The lock is read after the queue, and the queue again after the lock: a run that ended between
  // the two has left its entry's last state there, and is not taken for a dead one.
  const holder = open.length === 0 ? undefined : lockHolder(root);
  const fresh =
    holder?.alive === true || !open.some((e) => e.state === "landing")
      ? open
      : readLandQueue(root).filter((e) => e.state !== "landed");
  return fresh.map((e) => {
    const w: Waiting = {
      ...e,
      waited_ms: Math.max(0, now - Date.parse(e.accepted_at)),
    };
    if (e.state === "catching-up" && records !== undefined) {
      const last = workerReport(records, e, popts(o).platform);
      if (last !== null) w.worker = last.state;
      if (finishedUnseen(root, e, records, last, new Date(now)))
        w.unseen = true;
    }
    // A landing whose check waits for the machine's test place, or has it, says so.
    if (e.state === "landing") {
      const tests = landTests(root, e.task, { now });
      if (tests !== undefined) w.tests = tests;
    }
    if (holder?.alive !== true) {
      if (e.state === "landing" || (e.state === "queued" && holder)) {
        w.runner_died = true;
        if (holder !== undefined) w.runner_pid = holder.pid;
      }
      if (
        e.state === "landing" ||
        e.state === "queued" ||
        (e.state === "catching-up" &&
          (w.unseen === true ||
            w.worker === "done" ||
            (workerIdle(w) && w.worker_lacks === undefined)))
      )
        w.idle = true;
    }
    return w;
  });
}

/** The Tasks that have waited longer than `LAND_OVERDUE_MS`. */
export function overdueLandings(
  waiting: Waiting[],
  limitMs = LAND_OVERDUE_MS,
): Waiting[] {
  return waiting.filter((w) => w.waited_ms > limitMs);
}

/** "12m", "3h 5m", "2d 4h": how long, in the largest two units. */
export function waitedText(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Whether a waiting Task's catch-up worker stood idle at its prompt at the last look, with no report since. */
function workerIdle(w: Waiting): boolean {
  return (
    w.state === "catching-up" &&
    w.worker_idle_since !== undefined &&
    (w.worker === undefined || w.worker === "working")
  );
}

/** One line for a waiting Task, as `land status` and the First Mate's wake say it. */
export function waitingLine(w: Waiting): string {
  const why = (w.reason ?? "").split(/\r?\n/)[0];
  const worker = `catch-up worker ${w.catchups} of ${MAX_CATCHUPS}`;
  const finished = w.unseen
    ? `${worker} finished without a report, landing`
    : `${worker}: worker reported done, landing`;
  const died = w.runner_died
    ? `: its runner${w.runner_pid === undefined ? "" : ` (process ${w.runner_pid})`} died`
    : "";
  const where =
    w.state === "stuck"
      ? `stuck at ${w.step ?? "?"}: ${why}`
      : w.state === "catching-up"
        ? w.worker === "done" || w.unseen
          ? finished
          : w.worker === "failed" || w.worker === "blocked"
            ? `${worker} reported ${w.worker} (${why})`
            : !workerIdle(w)
              ? `${worker} working (${why})`
              : w.worker_lacks === undefined
                ? `${worker} idle without a report, its branch is ready: landing`
                : `${worker} idle, ${w.worker_told_at === undefined ? "not told yet" : "told once"} what is missing: ${w.worker_lacks}`
        : `${w.caught_up_at !== undefined ? finished : w.state}${died}${w.tests === undefined ? "" : `: ${landTestsWords(w.tests)}`}`;
  const failed =
    w.failed === undefined || w.state === "queued"
      ? ""
      : w.state === "landing"
        ? `: ${failedWords(w.failed)}; trying ${w.failed.only === undefined ? "the step" : `only ${w.failed.only.join(", ")}`} on main${w.failed.only === undefined ? "" : ", then the step if they pass"}`
        : `; ${failedWords(w.failed)}`;
  return `${w.task}  waited ${waitedText(w.waited_ms)}  ${where}${failed}`;
}

/**
 * The First Mate's wakes for a spacedock's overdue landings (more than `LAND_OVERDUE_MS` accepted
 * and not landed): one per Task and acceptance, so a wake is queued once however often it is asked.
 */
export function landingWakes(
  spacedock: string,
  waiting: Waiting[],
  limitMs = LAND_OVERDUE_MS,
): WakeEntry[] {
  return overdueLandings(waiting, limitMs).map((w) => ({
    id: `land-${spacedock}-${w.task}-${w.accepted_at}`,
    ts: w.updated_at,
    spacedock,
    state: "blocked",
    line: `accepted work not landed: ${waitingLine(w)}; fleetctl land status, fleetctl land retry ${w.task}`,
    reason: "landing-overdue",
  }));
}

/**
 * T167: the First Mate's wakes for machine updates that failed after a landing. The landing keeps
 * the warning (`<command>: <machine> is degraded: ... (exit N): <error>`); one wake per warning
 * names the machine and the error, so a machine left on an older build is never silent. A machine
 * the guard skipped on purpose (`not run on`) is not a failure and raises nothing.
 */
export function machineUpdateWakes(
  spacedock: string,
  entries: LandEntry[],
): WakeEntry[] {
  const out: WakeEntry[] = [];
  for (const e of entries)
    for (const w of e.warnings) {
      if (!w.startsWith(SECTORS_PREFIX) || !/ is degraded: /.test(w)) continue;
      const text = w.slice(SECTORS_PREFIX.length).trim();
      out.push({
        id: `machine-update-${spacedock}-${e.task}-${e.accepted_at}-${Bun.hash(w).toString(36)}`,
        ts: e.updated_at,
        spacedock,
        state: "blocked",
        line: `machine update failed after landing ${e.task}: ${text}; that machine kept its older build`,
        reason: "machine-update-failed",
      });
    }
  return out;
}

/**
 * The watcher's landing pass for one spacedock (every minute): with `[land] auto = true`, run the
 * queue when it has work (a catch-up worker that reported done lands here), then name the overdue
 * Tasks. Never throws.
 */
export async function landPass(
  root: string,
  spacedock: string,
  o: LandOptions = {},
): Promise<WakeEntry[]> {
  if (!autoLandOn(root, o)) return [];
  // Another machine lands here: its queue, its catch-up workers and its wakes are that machine's.
  // This one hands it the branches of accepted work it holds (task P10.SS1.SH1.T235).
  if (landElsewhereAt(root, o) !== undefined) {
    try {
      await handOverBranches(root, o);
    } catch (e) {
      o.log?.(`${spacedock}: landing: ${problem(e)}`);
    }
    return [];
  }
  try {
    await passStuckElsewhere(root, o);
  } catch (e) {
    o.log?.(`${spacedock}: landing: ${problem(e)}`);
  }
  const q = readLandQueue(root);
  // `landing` too: with a live runner the run finds it busy, with a dead one it takes it up again.
  if (q.some((e) => e.state !== "stuck" && e.state !== "landed"))
    try {
      await runLandQueue(root, o);
    } catch (e) {
      o.log?.(`${spacedock}: landing: ${problem(e)}`);
    }
  try {
    // While a run is at work (its check can take 15 minutes), the Task it is landing and the ones
    // queued behind it are not overdue (task P30.SS1.SH1.T20).
    const running = landRunning(root);
    const waiting = landStatus(root, o).filter(
      (w) => !(running && (w.state === "landing" || w.state === "queued")),
    );
    return [
      ...landingWakes(spacedock, waiting),
      ...machineUpdateWakes(spacedock, readLandQueue(root)),
    ];
  } catch {
    return [];
  }
}
