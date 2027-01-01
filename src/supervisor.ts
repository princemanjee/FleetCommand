// Supervisor rules in the watcher (plan task 80): automatic restart, nudging and stuck
// detection moved out of the FleetView screens' timers so they work with the Herdr window
// closed on Windows and macOS. The screens only display the state and actions written here.
//
// Timers and thresholds (kept identical to mods/fleet-view/supervisor.js and chat.js):
//   - Main supervisor pass: every 30 s (initial delay 8 s)
//       * Auto-restart stopped agents with open active work (todo/doing) or fresh unanswered
//         human messages (< 30 min): at most 3 restarts in 15 min, then give up and wake the
//         First Mate; hold while provider has < 10% left (warned once per 30 min); cache last
//         40 terminal lines as handoff context.
//       * Dependency unblocked nudge: when a non-done task's `after` dependencies transition
//         from waiting to all done, nudge its live non-working agent.
//       * Expired task lease check: release claim if owner will not be restarted, else nudge
//         an idle live owner to renew or release.
//       * Quiet working agent check: after 20 min with no normalized screen/task change, ask
//         the agent if it is stuck; after 15 min more without change, escalate; after 5 min more save
//         its work, end what is stuck and restart it once, and the next time ask the First Mate
//         (task P10.SS1.SH1.T239, src/stuck.ts). The three times are fleet settings.
//       * New task assignment nudge: an idle agent with a newly active assigned task is nudged.
//       * Idle ready/assigned work nudge: an agent idle for >= 2 min with ready or assigned
//         active work is nudged (at most once per 10 min when the work set changes).
//   - Owner task-change nudges flush: check every 2.5 s; flush queued edits older than 5 s
//     and nudge the idle owner.
//   - Chat/mailbox nudges: check every 3 s; nudge idle recipients for direct messages,
//     @mentions, and human team messages (lead), throttled to once per 20 s per agent.
// Each machine's watcher supervises the agents of its own core only: another machine's (`mac/t7`) are left to
// the watcher there. Words a person wrote (owner nudges, chat) still go to an agent wherever it runs. What it gave
// up on and already said is kept in `<fleet home>/watcher/supervisor-memory.json` (task P30.SS2.SH5.T3).
// Standard library only.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  type AgentState,
  agentMissing,
  agentMissingHere,
  agentState,
  closeAgent,
  closeIfAgentMissing,
  findShipClass,
  launchAgent,
  type ShipClass,
} from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import {
  agentsInWindow,
  placementLabels,
  spaceLabel,
  tabLabel,
} from "./agent-window.ts";
import { getBerth, listBerths } from "./berth.ts";
import {
  type BerthBoundary,
  berthBoundary,
  readSandboxSetting,
  sandboxUnavailable,
} from "./berth-sandbox.ts";
import { loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  commanderLabels,
  herdrTabName,
  herdrTabOf,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  terminalNameOf,
} from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import {
  fleetCommandRepo,
  getFleetHome,
  listSpacedocks,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { HeldError, heldAt, promptOn } from "./herdr/held.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { closeNotNeeded, holdTask } from "./hold.ts";
import { asleepOf } from "./idle-sleep.ts";
import { readLandQueue } from "./land.ts";
import { makeRouting } from "./launch-route.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import { ACK_KIND, ADMIRAL, SAY_KIND, say } from "./mailbox.ts";
import { waitsOnOpenReport } from "./outside-block.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { countedPriority, pickOrder, priorityRank } from "./plan-order.ts";
import { type Plan, type PlanItem, readPlan } from "./plan-store.ts";
import { withoutPromptText } from "./prompt-idle.ts";
import { PROOF_SENDER } from "./proof-source.ts";
import { isCommanderQuotaHeld } from "./quota-continue.ts";
import { REPORT_KIND } from "./report.ts";
import {
  lastDispatch,
  type Resumed,
  type ResumeInput,
  ranOnLocalRoute,
  resumeMessage,
  resumeTask,
  sameTaskOn,
} from "./resume.ts";
import { type RosterAgent, readRoster } from "./roster.ts";
import { dispatchSession, type PreflightDeps } from "./session-preflight.ts";
import {
  ASK_WORDS,
  type CpuSample,
  endStuck,
  lookAtStuck,
  openStuckHold,
  restartNote,
  type Saved,
  type StuckLook,
  SUPERVISOR_STUCK_KIND,
  savedCopies,
  saveWork,
  screenProgress,
  screenTokens,
  showsQuestion,
  stuckDecision,
  stuckHistory,
  stuckLimits,
  stuckSource,
  whatIsStuck,
  withoutSecrets,
} from "./stuck.ts";
import {
  SUPERVISOR_RETRIED_KIND,
  SUPERVISOR_SKIPPED_KIND,
} from "./supervisor-log.ts";
import { TASK_REJECTED } from "./task-comments.ts";
import {
  lastNotStarted,
  lastStatus,
  lastStatusEver,
  taskHistory,
} from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { markUndelivered } from "./unhandled-work.ts";
import {
  enqueueWake,
  FIRST_MATE_ROLE,
  type WakeQueuePaths,
  wakeQueuePaths,
} from "./wake-queue.ts";

const PLAT = { platform: process.platform as Platform };

// ---------------------------------------------------------------------------
// Thresholds (identical to the screen timers they replace)

/** Main supervisor pass interval (was EVERY = 30000 in supervisor.js). */
export const SUPERVISOR_EVERY_MS = 30_000;
/** Initial delay before the first supervisor pass (was 8000 in supervisor.js). */
export const SUPERVISOR_INITIAL_DELAY_MS = 8_000;
/** Restart rate-limit window (was WINDOW = 15 * 60 * 1000). */
export const RESTART_WINDOW_MS = 15 * 60 * 1000;
/** Maximum auto-restarts per agent in RESTART_WINDOW_MS (was MAX_RESTARTS = 3). */
export const MAX_RESTARTS = 3;
/** Age window for unanswered human messages waking a stopped agent (was ASK_FRESH = 30 min). */
export const ASK_FRESH_MS = 30 * 60 * 1000;
/** Idle time before nudging about ready or assigned work (was IDLE_READY = 2 min). */
export const IDLE_READY_MS = 2 * 60 * 1000;
/** Minimum gap between repeated ready-work nudges (was READY_EVERY = 10 min). */
export const READY_EVERY_MS = 10 * 60 * 1000;
/** Quiet working time before asking an agent if it is stuck (was STUCK = 20 min). */
export const STUCK_MS = 20 * 60 * 1000;
/** Wait after asking a stuck agent before escalating (was STUCK_TELL = 15 min). */
export const STUCK_TELL_MS = 15 * 60 * 1000;
/** Wait after the First Mate was woken before the stuck agent's work is saved and it is ended (P10.SS1.SH1.T239). */
export const STUCK_END_MS = 5 * 60 * 1000;
/** Minimum provider window percentage left to allow auto-restart (was LIMIT_MIN = 10). */
export const LIMIT_MIN_PCT = 10;
/** Cooldown between low-limit warnings per provider (was LIMIT_EVERY = 30 min). */
export const LIMIT_WARN_EVERY_MS = 30 * 60 * 1000;
/** Owner task-change nudge file check interval (was 2500 in supervisor.js). */
export const NUDGE_POLL_MS = 2_500;
/** Debounce delay before flushing owner task-change nudges (was NUDGE_WAIT = 5000). */
export const NUDGE_WAIT_MS = 5_000;
/** Chat/mailbox nudge check interval (was watchData 3000 in chat.js). */
export const CHAT_POLL_MS = 3_000;
/** Per-agent chat nudge throttle (was NUDGE_EVERY = 20000 in chat.js). */
export const CHAT_NUDGE_EVERY_MS = 20_000;

export const SUPERVISOR_NUDGE_KIND = "supervisor.nudge";
export const SUPERVISOR_RESTART_KIND = "supervisor.restart";
export const SUPERVISOR_GAVE_UP_KIND = "supervisor.gave_up";
export { SUPERVISOR_STUCK_KIND };
export const SUPERVISOR_LIMIT_HOLD_KIND = "supervisor.limit_hold";
export const SUPERVISOR_LEASE_KIND = "supervisor.lease";

export const LABEL_AGENT = "fleet.agent";

const ACTIVE_TASK_STATUSES = new Set(["todo", "doing"]);
// Functions, not Sets made at load: this module and mailbox.ts and wake-queue.ts import each other in a
// cycle (through report.ts, inbox.ts, land.ts, director.ts), and a run that loaded this one first read
// ADMIRAL and FIRST_MATE_ROLE before they were set (task P10.SS1.SH1.T236: orchestrator.test.ts and
// wake-queue.test.ts failed on their own). Read imported values only inside functions here.
const isNonSupervisedRole = (role: string): boolean =>
  role === FIRST_MATE_ROLE ||
  ["starfleet-command", "tunnel", "memory-hub", "fighter"].includes(role);
const isHumanSender = (name: string): boolean =>
  name === ADMIRAL || name === "ty";
const MAX_ACTIONS = 100;
const HANDOFF_READ_LINES = 40;
/** What was said longer ago than this is forgotten, so the kept file does not grow for ever. */
const MEMORY_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Types

export interface SupervisorThresholds {
  restartWindowMs: number;
  maxRestarts: number;
  askFreshMs: number;
  idleReadyMs: number;
  readyEveryMs: number;
  stuckMs: number;
  stuckTellMs: number;
  /** 0: a stuck agent is asked and escalated, and nothing is ended. */
  stuckEndMs: number;
  limitMinPct: number;
  limitWarnEveryMs: number;
  nudgeWaitMs: number;
  chatNudgeEveryMs: number;
}

export const DEFAULT_THRESHOLDS: SupervisorThresholds = {
  restartWindowMs: RESTART_WINDOW_MS,
  maxRestarts: MAX_RESTARTS,
  askFreshMs: ASK_FRESH_MS,
  idleReadyMs: IDLE_READY_MS,
  readyEveryMs: READY_EVERY_MS,
  stuckMs: STUCK_MS,
  stuckTellMs: STUCK_TELL_MS,
  stuckEndMs: STUCK_END_MS,
  limitMinPct: LIMIT_MIN_PCT,
  limitWarnEveryMs: LIMIT_WARN_EVERY_MS,
  nudgeWaitMs: NUDGE_WAIT_MS,
  chatNudgeEveryMs: CHAT_NUDGE_EVERY_MS,
};

export type SupervisorActionKind =
  | "new_task"
  | "ready_work"
  | "unblocked"
  | "owner_nudge"
  | "chat_nudge"
  | "stuck_nudge"
  | "stuck_escalate"
  | "stuck_saved"
  | "stuck_ended"
  | "stuck_decision"
  | "held_back"
  | "lease_nudge"
  | "lease_released"
  | "restart"
  | "gave_up"
  | "limit_hold"
  | "not_started";

export interface SupervisorAction {
  ts: string;
  spacedock: string;
  agent: string;
  task?: string;
  kind: SupervisorActionKind;
  detail: string;
}

export interface AgentSupervisorStatus {
  status: string;
  since: string;
  open: number;
  restarts: number;
  gaveUp: boolean;
  manualStop: boolean;
  lastAction?: SupervisorAction;
}

export interface SupervisorStateSnapshot {
  updated: string;
  status: Record<string, Record<string, AgentSupervisorStatus>>;
  actions: SupervisorAction[];
}

export interface SupervisorControl {
  manualStops: Record<string, string>;
  resetAt: Record<string, number>;
}

export interface OwnerNudgeEntry {
  task: string;
  agent: string;
  text: string;
  ts: number;
}

export interface TaskLease {
  by: string;
  until: string;
}

export interface SupervisorPaths {
  dir: string;
  stateFile: string;
  controlFile: string;
  /** What the supervisor gave up on and already said, for the next watcher. */
  memoryFile: string;
  handoffDir: string;
}

/** One quiet spell of a working agent, forgotten as soon as it shows progress. */
interface StuckState {
  asked?: number;
  told?: number;
  /** The question itself was seen on the agent's screen. */
  shown?: boolean;
  /** The token counts on its screen, and when they last changed. */
  tokens?: { text: string; ts: number };
  /** It was noted that its command is inside its own longer limit. */
  leftRunning?: boolean;
  /** The First Mate was told that it waits for remote or container work. */
  remoteTold?: boolean;
  /** How its work was saved, and when that was over: what the save wrote is not the agent's output. */
  saved?: Saved;
  savedAt?: number;
  /** When its processes were last seen in full. */
  seenAt?: number;
  /** When its processes last used the processor with nothing to show for it. */
  busyAt?: number;
}

/** When the supervisor stopped starting an agent again, and the dispatch that was for: a later one starts afresh. */
interface GaveUp {
  ts: number;
  dispatch?: string;
}

export interface SupervisorRuntime {
  bootAt: number;
  /** The fleet home whose kept memory was read into this runtime, and the text last written there. */
  memoryOf?: string;
  memoryText?: string;
  restarts: Map<string, number[]>;
  gaveUp: Map<string, GaveUp>;
  seen: Map<string, { status: string; since: number }>;
  knownTasks: Map<string, Set<string>>;
  tails: Map<string, string>;
  waiting: Map<string, boolean>;
  limitWarned: Map<string, number>;
  wokeMessage: Map<string, string>;
  readyNudged: Map<string, { sig: string; ts: number; terminal: string }>;
  /** `sig` is a hash: it is kept on disk, and an agent's screen is not. */
  activity: Map<string, { sig: string; ts: number }>;
  stuck: Map<string, StuckState>;
  /** The processor times of a quiet agent's processes at the last look. */
  cpu: Map<string, CpuSample>;
  leaseSeen: Map<string, string>;
  ownerNudgedAt: Map<string, number>;
  chatNudgedAt: Map<string, number>;
  chatSeenCount: Map<string, number>;
  /** Chat nudges not delivered yet (recipient busy, gone or throttled), by `<spacedock>/<agent>`; retried each scan. */
  chatPending: Map<string, PendingChatTarget>;
  /** What the log was last told about why a line waits, by the same key. */
  chatWaitSaid: Map<string, string>;
  /** Since when each agent's screen could not be read (task P30.SS2.SH5.T19). */
  blankSince: Map<string, number>;
  /** The fleet home whose kept chat nudges were read into this runtime, and the text last written there. */
  chatOf?: string;
  chatText?: string;
  actions: SupervisorAction[];
  status: Record<string, Record<string, AgentSupervisorStatus>>;
}

export interface SupervisorPassOptions {
  fleetHome?: string;
  now?: number;
  thresholds?: Partial<SupervisorThresholds>;
  wakes?: WakeQueuePaths;
  /** Optional provider limit reader (0..100 or null when unknown). */
  getProviderLeftPct?: (provider: string) => number | null;
  /** Optional Ship Class resolver for tests; defaults to `findShipClass`. */
  resolveShipClass?: (name: string) => ShipClass;
  /** Optional override for launching a woken roster agent, one with no Task (for unit tests). */
  restartLaunch?: (
    client: Pick<HcClient, "call">,
    req: {
      spacedock: string;
      repo: string;
      agent: string;
      shipClass: ShipClass;
      cwd: string;
      name: string;
      labels: Record<string, string>;
      message: string;
    },
  ) => Promise<void>;
  /** How a Commander's native session is checked before a restart; tests pass fakes. */
  preflight?: PreflightDeps;
  /** Optional override for starting a stopped Commander again, resumed or fresh (for unit tests). */
  resumeLaunch?: (
    client: Pick<HcClient, "call">,
    input: ResumeInput,
  ) => Promise<Pick<Resumed, "how" | "reason">>;
  /** How a stuck agent's processes are looked at and ended; tests pass fakes. */
  stuckDeps?: {
    look?: typeof lookAtStuck;
    end?: (look: StuckLook) => unknown;
  };
  log?: (line: string) => void;
}

// ---------------------------------------------------------------------------
// Paths and persistence

export function supervisorPaths(fleetHome: string): SupervisorPaths {
  const dir = joinPath(PLAT, fleetHome, "watcher");
  return {
    dir,
    stateFile: joinPath(PLAT, dir, "supervisor-state.json"),
    controlFile: joinPath(PLAT, dir, "supervisor-control.json"),
    memoryFile: joinPath(PLAT, dir, "supervisor-memory.json"),
    handoffDir: joinPath(PLAT, dir, "handoff"),
  };
}

export function nudgesFilePath(
  repoRoot: string,
  platform: Platform = process.platform as Platform,
): string {
  const p = { platform };
  return joinPath(
    p,
    normalizePath(repoRoot, p),
    SILO_DIR,
    "ledger",
    "nudges.json",
  );
}

export function leasesFilePath(
  repoRoot: string,
  platform: Platform = process.platform as Platform,
): string {
  const p = { platform };
  return joinPath(
    p,
    normalizePath(repoRoot, p),
    SILO_DIR,
    "ledger",
    "leases.json",
  );
}

const safeSegment = (s: string): string =>
  s.replace(/[^A-Za-z0-9._-]/g, "_") || "item";

function handoffFile(
  paths: SupervisorPaths,
  spacedock: string,
  agent: string,
): string {
  return joinPath(
    PLAT,
    paths.handoffDir,
    safeSegment(spacedock),
    `${safeSegment(agent)}.txt`,
  );
}

/**
 * The handoff text the watcher kept for an agent (its terminal's last lines), for a launch made
 * outside a supervisor pass (`fleetctl resume`, task P16.SS1.SH1.T3); empty when none was kept.
 */
export function readHandoffText(
  fleetHome: string,
  spacedock: string,
  agent: string,
  doingTask?: PlanItem,
): string {
  const hf = handoffFile(supervisorPaths(fleetHome), spacedock, agent);
  let tail = "";
  try {
    if (existsSync(hf)) tail = readFileSync(hf, "utf8");
  } catch {
    // no tail kept
  }
  return buildHandoffText(tail, doingTask);
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

export function createSupervisorRuntime(
  bootAt: number = Date.now() - 60_000,
): SupervisorRuntime {
  return {
    bootAt,
    restarts: new Map(),
    gaveUp: new Map(),
    seen: new Map(),
    knownTasks: new Map(),
    tails: new Map(),
    waiting: new Map(),
    limitWarned: new Map(),
    wokeMessage: new Map(),
    readyNudged: new Map(),
    activity: new Map(),
    stuck: new Map(),
    cpu: new Map(),
    leaseSeen: new Map(),
    ownerNudgedAt: new Map(),
    chatNudgedAt: new Map(),
    chatSeenCount: new Map(),
    chatPending: new Map(),
    chatWaitSaid: new Map(),
    blankSince: new Map(),
    actions: [],
    status: {},
  };
}

export function readSupervisorState(
  fleetHome: string = getFleetHome(),
): SupervisorStateSnapshot {
  const file = supervisorPaths(fleetHome).stateFile;
  if (!existsSync(file)) return { updated: "", status: {}, actions: [] };
  try {
    const raw = JSON.parse(
      readFileSync(file, "utf8"),
    ) as Partial<SupervisorStateSnapshot>;
    return {
      updated: typeof raw.updated === "string" ? raw.updated : "",
      status:
        raw.status !== null &&
        typeof raw.status === "object" &&
        !Array.isArray(raw.status)
          ? raw.status
          : {},
      actions: Array.isArray(raw.actions) ? raw.actions : [],
    };
  } catch {
    return { updated: "", status: {}, actions: [] };
  }
}

export function writeSupervisorState(
  paths: SupervisorPaths,
  snapshot: SupervisorStateSnapshot,
): void {
  writeAtomic(paths.stateFile, `${JSON.stringify(snapshot, null, 2)}\n`);
}

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const fieldsOf = (v: unknown): Fields => (isFields(v) ? v : {});

/** How a stuck agent's work was saved, as kept on disk; undefined for anything else. */
function savedOf(v: unknown): Saved | undefined {
  if (!isFields(v)) return undefined;
  const ok =
    v.how === "none" ||
    (typeof v.files === "number" &&
      ((v.how === "commit" &&
        typeof v.sha === "string" &&
        typeof v.branch === "string") ||
        (v.how === "folder" &&
          typeof v.dir === "string" &&
          Array.isArray(v.leftOut))));
  return ok ? (v as Saved) : undefined;
}

/**
 * Read once what an earlier watcher kept. Each entry is checked by itself, so a file that is missing, broken or
 * from another version costs only what cannot be read; what it gave up on then comes from the state file, which
 * every version wrote. A time ahead of this clock counts as now.
 */
function recallMemory(
  runtime: SupervisorRuntime,
  fleetHome: string,
  now: number,
): void {
  if (runtime.memoryOf === fleetHome) return;
  runtime.memoryOf = fleetHome;
  let kept: Fields = {};
  try {
    kept = fieldsOf(
      JSON.parse(readFileSync(supervisorPaths(fleetHome).memoryFile, "utf8")),
    );
  } catch {
    // missing or broken
  }
  const time = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(v, now) : undefined;
  const each = (name: string, take: (key: string, v: unknown) => void) => {
    for (const [key, v] of Object.entries(fieldsOf(kept[name]))) take(key, v);
  };

  const state = readSupervisorState(fleetHome);
  runtime.actions.unshift(
    ...state.actions
      .filter(
        (a) =>
          isFields(a) &&
          [a.ts, a.spacedock, a.agent, a.kind, a.detail].every(
            (x) => typeof x === "string",
          ),
      )
      .slice(-MAX_ACTIONS),
  );
  if (isFields(kept.gaveUp))
    each("gaveUp", (key, v) => {
      const g = fieldsOf(v);
      const ts = time(g.ts);
      if (ts !== undefined)
        runtime.gaveUp.set(key, {
          ts,
          ...(typeof g.dispatch === "string" ? { dispatch: g.dispatch } : {}),
        });
    });
  else
    for (const [dock, agents] of Object.entries(state.status))
      for (const [agent, info] of Object.entries(fieldsOf(agents)))
        if (fieldsOf(info).gaveUp === true)
          runtime.gaveUp.set(`${dock}/${agent}`, {
            ts: time(Date.parse(state.updated)) ?? now,
          });

  each("restarts", (key, v) => {
    const at = (Array.isArray(v) ? v : [])
      .map(time)
      .filter((ts) => ts !== undefined);
    if (at.length > 0) runtime.restarts.set(key, at);
  });
  each("limitWarned", (key, v) => {
    const ts = time(v);
    if (ts !== undefined) runtime.limitWarned.set(key, ts);
  });
  each("wokeMessage", (key, v) => {
    if (typeof v === "string") runtime.wokeMessage.set(key, v);
  });
  each("leaseSeen", (key, v) => {
    if (typeof v === "string") runtime.leaseSeen.set(key, v);
  });
  each("readyNudged", (key, v) => {
    const { sig, ts: at, terminal } = fieldsOf(v);
    const ts = time(at);
    if (
      typeof sig === "string" &&
      typeof terminal === "string" &&
      ts !== undefined
    )
      runtime.readyNudged.set(key, { sig, ts, terminal });
  });
  each("quiet", (key, v) => {
    const q = fieldsOf(v);
    const ts = time(q.ts);
    if (typeof q.sig !== "string" || ts === undefined) return;
    runtime.activity.set(key, { sig: q.sig, ts });
    // What was seen of its processes and token counts is not kept: this watcher first looks for the whole
    // wait itself before it ends anything.
    const spell: StuckState = {};
    for (const k of ["asked", "told", "savedAt"] as const) {
      const at = time(q[k]);
      if (at !== undefined) spell[k] = at;
    }
    for (const k of ["shown", "leftRunning", "remoteTold"] as const)
      if (q[k] === true) spell[k] = true;
    const saved = savedOf(q.saved);
    if (saved !== undefined) spell.saved = saved;
    runtime.stuck.set(key, spell);
  });
}

/** Keep what `recallMemory` reads. A failed write is logged and never stops a pass. */
function keepMemory(
  runtime: SupervisorRuntime,
  paths: SupervisorPaths,
  now: number,
  restartWindowMs: number,
  log?: (line: string) => void,
): void {
  const recent = (ts: number) => now - ts < MEMORY_KEEP_MS;
  const quiet: Fields = {};
  for (const [key, act] of runtime.activity) {
    if (!recent(act.ts)) continue;
    const {
      tokens: _t,
      seenAt: _s,
      busyAt: _b,
      ...said
    } = runtime.stuck.get(key) ?? {};
    quiet[key] = { ...said, ...act };
  }
  const text = `${JSON.stringify(
    {
      version: 1,
      gaveUp: Object.fromEntries(runtime.gaveUp),
      restarts: Object.fromEntries(
        [...runtime.restarts].filter(([, at]) =>
          at.some((ts) => now - ts < restartWindowMs),
        ),
      ),
      limitWarned: Object.fromEntries(runtime.limitWarned),
      wokeMessage: Object.fromEntries(runtime.wokeMessage),
      leaseSeen: Object.fromEntries(
        [...runtime.leaseSeen].filter(([, until]) => recent(Date.parse(until))),
      ),
      readyNudged: Object.fromEntries(
        [...runtime.readyNudged].filter(([, n]) => recent(n.ts)),
      ),
      quiet,
    },
    null,
    2,
  )}\n`;
  if (text === runtime.memoryText) return;
  try {
    writeAtomic(paths.memoryFile, text);
    runtime.memoryText = text;
  } catch (e) {
    log?.(
      `supervisor memory not kept: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

export function readSupervisorControl(
  fleetHome: string = getFleetHome(),
): SupervisorControl {
  const file = supervisorPaths(fleetHome).controlFile;
  if (!existsSync(file)) return { manualStops: {}, resetAt: {} };
  try {
    const raw = JSON.parse(
      readFileSync(file, "utf8"),
    ) as Partial<SupervisorControl>;
    return {
      manualStops:
        raw.manualStops !== null &&
        typeof raw.manualStops === "object" &&
        !Array.isArray(raw.manualStops)
          ? raw.manualStops
          : {},
      resetAt:
        raw.resetAt !== null &&
        typeof raw.resetAt === "object" &&
        !Array.isArray(raw.resetAt)
          ? raw.resetAt
          : {},
    };
  } catch {
    return { manualStops: {}, resetAt: {} };
  }
}

/** Mark an agent as manually stopped so the watcher leaves it stopped until started again. */
export async function markManualStop(
  key: string,
  fleetHome: string = getFleetHome(),
  now: number = Date.now(),
): Promise<void> {
  const paths = supervisorPaths(fleetHome);
  mkdirSync(paths.dir, { recursive: true });
  await withLedgerLock(paths.controlFile, {}, () => {
    const ctrl = readSupervisorControl(fleetHome);
    ctrl.manualStops[key] = new Date(now).toISOString();
    writeAtomic(paths.controlFile, `${JSON.stringify(ctrl, null, 2)}\n`);
  });
}

/** Clear manual-stop and restart limits after a manual Start so the watcher may supervise again. */
export async function resetRestarts(
  key: string,
  fleetHome: string = getFleetHome(),
  now: number = Date.now(),
): Promise<void> {
  const paths = supervisorPaths(fleetHome);
  mkdirSync(paths.dir, { recursive: true });
  await withLedgerLock(paths.controlFile, {}, () => {
    const ctrl = readSupervisorControl(fleetHome);
    delete ctrl.manualStops[key];
    ctrl.resetAt[key] = now;
    writeAtomic(paths.controlFile, `${JSON.stringify(ctrl, null, 2)}\n`);
  });
}

/** Queue an owner task-change nudge for a spacedock; flushed after NUDGE_WAIT_MS. */
export async function queueOwnerNudge(
  repoRoot: string,
  entry: Omit<OwnerNudgeEntry, "ts"> & { ts?: number },
): Promise<void> {
  const file = nudgesFilePath(repoRoot);
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  await withLedgerLock(file, {}, () => {
    let q: Record<string, OwnerNudgeEntry> = {};
    if (existsSync(file)) {
      try {
        q = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) ?? {};
      } catch {
        q = {};
      }
    }
    q[entry.task] = {
      task: entry.task,
      agent: entry.agent,
      text: entry.text,
      ts: entry.ts ?? Date.now(),
    };
    writeAtomic(file, `${JSON.stringify(q, null, 2)}\n`);
  });
}

function readLeases(repoRoot: string): Record<string, TaskLease> {
  const file = leasesFilePath(repoRoot);
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, TaskLease>)
      : {};
  } catch {
    return {};
  }
}

async function releaseLeaseFile(
  repoRoot: string,
  taskId: string,
): Promise<void> {
  const file = leasesFilePath(repoRoot);
  if (!existsSync(file)) return;
  await withLedgerLock(file, {}, () => {
    const leases = readLeases(repoRoot);
    delete leases[taskId];
    writeAtomic(file, `${JSON.stringify(leases, null, 2)}\n`);
  });
}

// ---------------------------------------------------------------------------
// Pure helpers (direct ports of supervisor.js and chat.js helpers)

export const clip = (s: string, n: number): string =>
  s.length > n ? `…${s.slice(s.length - n)}` : s;

export function buildHandoffText(tail: string, doingTask?: PlanItem): string {
  const parts: string[] = [];
  // What stands unsent in the prompt (a draft, or Claude Code's own suggested line) was said by nobody.
  const lines = withoutSecrets(withoutPromptText(String(tail ?? "")))
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(-20);
  if (lines.length > 0)
    parts.push(
      `Your terminal before it stopped (last lines): ${clip(lines.join(" | "), 1000)}`,
    );
  if (doingTask !== undefined)
    parts.push(
      `In Progress task ${doingTask.id}: ${clip(doingTask.title, 200)}`,
    );
  return parts.length > 0 ? ` Handoff: ${clip(parts.join(" "), 1500)}` : "";
}

/**
 * Tasks in `todo` whose `after` dependencies are all `done`: the most urgent first, a Task counting with the most
 * urgent of its own priority and those of its Ship, Space Station and Planet, then in the owner's order from the
 * Planet down (src/plan-order.ts). Of equally urgent ones, `preferredTaskId` goes first.
 */
export function readyTasksFor(
  plan: Plan,
  preferredTaskId?: string,
): PlanItem[] {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const depDone = (dep: string): boolean => {
    const target = byId.get(dep);
    return target === undefined || target.status === "done";
  };
  const ready = plan.items
    .filter(
      (i) =>
        i.level === "task" &&
        i.status === "todo" &&
        (i.after ?? []).every(depDone),
    )
    .sort(pickOrder(plan));
  const mine = ready.find((i) => i.id === preferredTaskId);
  if (mine === undefined) return ready;
  const counts = (i: PlanItem) => countedPriority(plan, i, byId).priority;
  const rest = ready.filter((i) => i !== mine);
  const at = rest.findIndex(
    (i) => priorityRank(counts(i)) >= priorityRank(counts(mine)),
  );
  rest.splice(at === -1 ? rest.length : at, 0, mine);
  return rest;
}

/** Team lead from the agent roster: flagged lead, else lead/architect/coordinator, else first. */
export function leadOfRoster(roster: readonly RosterAgent[]): string | null {
  return (
    (
      roster.find((a) => a.lead === true) ??
      roster.find((a) =>
        /lead|architect|coordinator/i.test(`${a.name} ${a.role ?? ""}`),
      ) ??
      roster[0]
    )?.name ?? null
  );
}

/** Agent names `@mentioned` in text (matched case-insensitively against known names). */
export function mentionsOf(
  agentNames: readonly string[],
  text: string,
): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(
    /(?<![\w@])@([A-Za-z0-9][A-Za-z0-9_-]*)/g,
  )) {
    const raw = (m[1] as string).toLowerCase();
    const hit = agentNames.find((n) => n.toLowerCase() === raw);
    if (hit !== undefined && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/** A terminal of this machine's own core; another machine's has its name in front (`mac/t7`). */
const isHere = (t: Terminal): boolean => !t.address.includes("/");

/**
 * Whether the plan has a Task on another machine than this one, whatever this ledger says of an earlier run here.
 * A teleport leaves the plan's machine as it was, so a Task that came from there is this machine's.
 */
function runsElsewhere(
  item: PlanItem,
  records: readonly LedgerRecord[],
  here: string,
): boolean {
  if (item.machine === undefined || item.machine === "") return false;
  const at = item.machine;
  const last = lastDispatch(records, item.id, PLAT.platform)?.dispatch.data;
  return ![here, last?.machine, last?.teleported_from].some(
    (m) => typeof m === "string" && sameMachine(m, at),
  );
}

function isSupervisedTerminal(t: Terminal): boolean {
  const role = t.labels?.[LABEL_ROLE];
  if (role !== undefined && isNonSupervisedRole(role)) return false;
  return true;
}

function terminalSpacedock(t: Terminal): string | undefined {
  return t.labels?.[LABEL_SPACEDOCK] ?? spaceLabel(t.labels);
}

/**
 * The terminal's tab (`herdr.tab`, or `fleet.tab` for a headless agent, task P10.SS1.SH1.T171)
 * without the spacedock it carries since task P2.SS1.SH1.T74.
 */
function terminalTab(t: Terminal): string | undefined {
  const tab = tabLabel(t.labels);
  return tab === undefined
    ? undefined
    : herdrTabName(tab, terminalSpacedock(t));
}

function terminalAgentName(t: Terminal): string {
  return (
    t.labels?.[LABEL_AGENT] ??
    terminalTab(t) ??
    t.labels?.[LABEL_TASK] ??
    t.name ??
    t.address
  );
}

function findLiveTerminal(
  terminals: readonly Terminal[],
  spacedock: string,
  agentOrTask: string,
): Terminal | undefined {
  return terminals.find((t) => {
    if (t.state === "finished" || agentMissing(t) || !isSupervisedTerminal(t))
      return false;
    const dock = terminalSpacedock(t);
    if (dock !== undefined && dock !== spacedock) return false;
    return (
      t.labels?.[LABEL_TASK] === agentOrTask ||
      t.labels?.[LABEL_AGENT] === agentOrTask ||
      terminalTab(t) === agentOrTask ||
      t.name === agentOrTask ||
      t.name === terminalNameOf(agentOrTask)
    );
  });
}

/**
 * The First Mate's terminal, for a chat message to it. The First Mate is left out of every other nudge (it takes
 * its orders from the owner, not from the watcher), and it serves every spacedock of its fleet from its own space,
 * so `findLiveTerminal` never finds it; but a message the owner writes to it in the chat must reach it.
 */
export function findFirstMateTerminal(
  terminals: readonly Terminal[],
  agent: string,
): Terminal | undefined {
  return terminals.find(
    (t) =>
      t.state !== "finished" &&
      !onlyShellIn(t) &&
      t.labels?.[LABEL_ROLE] === FIRST_MATE_ROLE &&
      (agent === FIRST_MATE_ROLE ||
        t.name === agent ||
        t.labels?.[LABEL_AGENT] === agent ||
        tabLabel(t.labels) === agent),
  );
}

/**
 * The Orchestrator's terminal, for a chat message to it (task P30.SS2.SH5.T13): it serves the whole mesh from the
 * First Mate's space, so `findLiveTerminal` never finds it. This machine's only, never one that has ended.
 */
function findOrchestratorTerminal(
  terminals: readonly Terminal[],
  agent: string,
): Terminal | undefined {
  if (agent !== "orchestrator") return undefined;
  return terminals.find(
    (t) =>
      isHere(t) &&
      t.state !== "finished" &&
      !onlyShellIn(t) &&
      t.labels?.[LABEL_ROLE] === "orchestrator",
  );
}

function sendNudgeOptions(t: Terminal): { if?: "idle"; guard: "program" } {
  // Only guard with `if: "idle"` when the core's raw status word is "idle" (a harness in
  // "done" is also idle to agentState(), while herdr-core's `if: "idle"` matches "idle").
  return {
    ...(t.status?.state === "idle" ? { if: "idle" as const } : {}),
    guard: "program",
  };
}

function pushAction(
  runtime: SupervisorRuntime,
  action: SupervisorAction,
): void {
  runtime.actions.push(action);
  if (runtime.actions.length > MAX_ACTIONS)
    runtime.actions.splice(0, runtime.actions.length - MAX_ACTIONS);
}

async function recordSupervisorLedger(
  repoRoot: string,
  kind: string,
  actor: string,
  data: Record<string, unknown>,
  fleetHome?: string,
): Promise<void> {
  try {
    await appendEvent(
      repoRoot,
      { kind, actor, data },
      fleetHome === undefined
        ? {}
        : { mirrorDir: spacedockMirrorDir(repoRoot, { fleetHome }) },
    );
  } catch {
    // A spacedock whose silo disappeared is skipped cleanly.
  }
}

const remoteWords = (remote: string): string =>
  `has been quiet while it waits for remote or container work (${remote}): a hang there looks the same as a slow step, so it is never ended; look at that work, and end it yourself if it hangs`;

/** What was done about a stuck Task since its latest dispatch. */
const stuckSoFar = (records: readonly LedgerRecord[], task: string) =>
  stuckHistory(lastDispatch(records, task, PLAT.platform)?.after ?? [], task);

/** Whether this dispatch of a Task waits for the answer to its Decisions item. */
const waitsOnStuckHold = (
  plan: Plan | undefined,
  records: readonly LedgerRecord[],
  task: string,
): boolean =>
  stuckSoFar(records, task).decision !== null &&
  openStuckHold(plan, task) !== undefined;

/**
 * Whether the Task was reported done before its latest dispatch and not rejected since: that dispatch is a repair (after a
 * refused merge, say), not the Task again.
 */
function sentForRepair(
  records: readonly LedgerRecord[],
  task: string,
): boolean {
  const last = lastDispatch(records, task, PLAT.platform);
  if (last === null) return false;
  const same = sameTaskOn(PLAT.platform);
  for (let i = last.index - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind === TASK_REJECTED && same(r.data?.task, task)) return false;
    if (
      r.kind === REPORT_KIND &&
      r.data?.state === "done" &&
      same(r.actor, `cmd-${task}`)
    )
      return true;
  }
  return false;
}

/** The session file of a Task's agent, where its program keeps one. */
function transcriptOf(
  records: readonly LedgerRecord[],
  task: string,
  berth: string,
): { transcript?: string } {
  const last = lastDispatch(records, task, PLAT.platform);
  const rec =
    last === null
      ? null
      : dispatchSession(records, last.index, task, sameTaskOn(PLAT.platform));
  if (rec === null || rec.class !== "claude-code") return {};
  const at = findShipClass(rec.class).transcripts?.({
    home: homedir(),
    cwd: berth,
    platform: PLAT.platform,
  });
  return at === undefined
    ? {}
    : { transcript: joinPath(PLAT, at.dir, `${rec.session}.jsonl`) };
}

/** Unanswered human message in the ledger that should wake a stopped agent. */
function findHumanAsk(
  records: readonly LedgerRecord[],
  agent: string,
  lead: string | null,
  rosterNames: readonly string[],
  bootAt: number,
  lastWokeId: string | undefined,
  now: number,
  askFreshMs: number,
): { id: string; to: string; text: string } | null {
  let scanned = 0;
  for (let i = records.length - 1; i >= 0 && scanned < 200; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind !== SAY_KIND) continue;
    scanned++;
    const from =
      typeof r.data?.from === "string" ? r.data.from : (r.actor ?? "");
    const to = typeof r.data?.to === "string" ? r.data.to : "";
    const text = typeof r.data?.text === "string" ? r.data.text : "";
    if (from === agent) return null; // already answered
    if (!isHumanSender(from)) continue;
    const isTeam = to === "" || to === "all";
    const matches =
      to === agent ||
      (isTeam && agent === lead && mentionsOf(rosterNames, text).length === 0);
    if (!matches) continue;
    const ts = Date.parse(r.ts);
    if (
      !Number.isFinite(ts) ||
      now - ts > askFreshMs ||
      ts < bootAt ||
      lastWokeId === r.id
    )
      return null;
    return { id: r.id, to, text };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Agents nothing may be typed into are put before the owner (task P30.SS2.SH5.T19). The send itself holds the lines
// (src/herdr/held.ts); this look says so, for every path, once for what the screen or the session file says.

export const SUPERVISOR_HELD_KIND = "supervisor.held_back";
/** A permission prompt's notice closed, its prompt gone (task P32.SS1.SH2.T27). */
export const SUPERVISOR_PROMPT_CLOSED_KIND = "supervisor.prompt_closed";
/** How long a screen may be unreadable before the First Mate is woken. */
export const BLANK_WAKE_MS = 10 * 60 * 1000;

/** As far up as the send's own look reads (src/herdr/held.ts). */
const PROMPT_READ_LINES = 200;
/** Claude Code's heading over what a permission prompt asks, and the plain words for it. */
const ASKED_HEADINGS: readonly (readonly [RegExp, string])[] = [
  [/^(?:Bash|PowerShell) command\b/, "run the command"],
  [/^Edit file\b/, "change the file"],
  [/^(?:Create|Write) file\b/, "write the file"],
  [/^Read file\b/, "read"],
  [/^Fetch\b/, "open the web page"],
  [/^Web Search\b/, "search the web for"],
  [/^Tool use\b/, "use the tool"],
];
const ASKED_TOOLS: Record<string, string> = {
  Bash: "run the command",
  PowerShell: "run the command",
  Edit: "change the file",
  Update: "change the file",
  Write: "write the file",
  Read: "read",
  Fetch: "open the web page",
  WebFetch: "open the web page",
};

/**
 * What the permission prompt on the screen asks leave for, in plain words with secrets removed: the action, and what
 * it acts on as the prompt or the step above it names it. Undefined when the screen does not say (a question of the
 * agent's own, or a prompt not read).
 */
export function askedAtPrompt(screen: string): string | undefined {
  if (promptOn(screen) === undefined) return undefined;
  const lines = screen
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s│|]+|[\s│|]+$/g, ""))
    .filter((l) => l !== "")
    .slice(-40);
  const answer = lines.reduce(
    (at, l, i) => (/^(?:[❯›>●]\s*)?1\.\s+(?:Yes|Allow)\b/.test(l) ? i : at),
    -1,
  );
  const above = lines.slice(Math.max(0, answer - 30), Math.max(0, answer));
  const say = (verb: string, what: string) =>
    `${verb} \`${clip(withoutSecrets(what).replace(/`/g, "'"), 160)}\``;
  for (let i = above.length - 2; i >= 0; i--) {
    const verb = ASKED_HEADINGS.find(([h]) => h.test(above[i] as string))?.[1];
    if (verb !== undefined) return say(verb, above[i + 1] as string);
  }
  for (let i = above.length - 1; i >= 0; i--) {
    const step = /^[●⏺]\s*([A-Za-z_][\w:.-]*)\((.*?)\)?$/.exec(
      above[i] as string,
    );
    if (step === null) continue;
    const verb = ASKED_TOOLS[step[1] as string];
    return verb === undefined
      ? say("use the tool", step[1] as string)
      : say(verb, step[2] as string);
  }
  const file = /Do you want to (?:make this edit to|create) (.+?)\?/.exec(
    above.join("\n"),
  )?.[1];
  return file === undefined ? undefined : say("change the file", file);
}

/** Whether two looks at a prompt can be the same one: one that is not named is taken for the same. */
const samePrompt = (a: unknown, b: string | undefined): boolean =>
  typeof a !== "string" || b === undefined || a === b;

/** The permission prompt notices of a Task list's ledger that are not closed yet, the newest of each source. */
function openPromptNotices(records: readonly LedgerRecord[]): LedgerRecord[] {
  const open = new Map<string, LedgerRecord>();
  for (const r of records) {
    const source = r.data?.source;
    if (typeof source !== "string") continue;
    if (r.kind === SUPERVISOR_PROMPT_CLOSED_KIND) open.delete(source);
    else if (r.kind === SUPERVISOR_HELD_KIND && r.data?.why === "permission")
      open.set(source, r);
  }
  return [...open.values()];
}

/**
 * Closes each notice whose prompt is gone (task P32.SS1.SH2.T27): its question on the Decisions page, or, for a
 * chat line, a line that says so. A screen that cannot be read says nothing, so its notice stays.
 */
async function closeGonePrompts(
  client: Pick<HcClient, "call">,
  docks: ReturnType<typeof listSpacedocks>,
  terminals: readonly Terminal[],
  o: { fleetHome: string; log: Log },
): Promise<void> {
  const sector = thisSector({ fleetHome: o.fleetHome });
  for (const dock of docks)
    for (const r of openPromptNotices(
      readLedger(ledgerPath(dock.path)).records,
    ))
      try {
        const source = String(r.data?.source);
        const t = terminals.find((x) => x.address === r.data?.terminal);
        if (t === undefined) {
          // Not listed: gone only when it was this machine's. A notice from before the sector was recorded says so by
          // its address, which names a machine (`mac/t7`) only for another's.
          const theirs =
            r.data?.sector === undefined
              ? String(r.data?.terminal).includes("/")
              : r.data.sector !== sector;
          if (theirs) continue;
        } else if (t.state !== "finished") {
          const held = await heldAt(client, t);
          if (held?.why === "unreadable") continue;
          if (held?.why === "permission") {
            const screen = await client.call("terminal.read", {
              terminal: t.address,
              lines: PROMPT_READ_LINES,
            });
            if (samePrompt(r.data?.asked, askedAtPrompt(screen.text ?? "")))
              continue;
          }
        }
        const own = readPlan(dock.path)?.items.find(
          (i) => i.hold?.state === "open" && i.hold.source === source,
        );
        if (own !== undefined)
          await closeNotNeeded(
            dock.path,
            own.id,
            "the permission prompt it was about has closed",
            {},
          );
        if (r.data?.told === "chat")
          await say(
            dock.path,
            "supervisor",
            ADMIRAL,
            `The permission prompt of ${r.actor} has closed. Nothing is needed for it.`,
            {
              mirrorDir: spacedockMirrorDir(dock.path, {
                fleetHome: o.fleetHome,
              }),
            },
          );
        await recordSupervisorLedger(
          dock.path,
          SUPERVISOR_PROMPT_CLOSED_KIND,
          r.actor ?? "supervisor",
          { source },
          o.fleetHome,
        );
      } catch (e) {
        o.log?.(
          `a closed prompt's notice stays: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
}

/** Whether `cwd` is `dir` or a folder in it. */
function isWithin(cwd: string, dir: string): boolean {
  const real = (p: string) => {
    let out = p;
    try {
      out = realpathSync(p);
    } catch {
      // Gone: compared as written.
    }
    const slashed = out.replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "linux" ? slashed : slashed.toLowerCase();
  };
  return `${real(cwd)}/`.startsWith(`${real(dir)}/`);
}

/**
 * The agent's own project: the one its terminal names, else the one its folder is in, else, for a lead,
 * FleetCommand's, whose chat is the First Mate's (task P32.SS1.SH2.T27: its notice went to the first one listed).
 */
function ownDock(
  docks: ReturnType<typeof listSpacedocks>,
  t: Terminal,
  lead: boolean,
  fleetHome: string,
): ReturnType<typeof listSpacedocks>[number] | undefined {
  const named = docks.find((d) => d.name === terminalSpacedock(t));
  if (named !== undefined) return named;
  const cwd = t.cwd;
  const around =
    cwd === undefined
      ? undefined
      : docks
          .filter((d) => isWithin(cwd, d.path))
          .sort((a, b) => b.path.length - a.path.length)[0];
  if (around !== undefined || !lead) return around;
  const home = fleetCommandRepo(fleetHome);
  return home === null
    ? undefined
    : docks.find((d) => isWithin(d.path, home) && isWithin(home, d.path));
}

/** The Task the agent works on, else the one its latest record names, in one of the fleet's spacedocks. */
function taskFor(
  docks: ReturnType<typeof listSpacedocks>,
  t: Terminal,
  agent: string,
  fleetHome: string,
): { dock: (typeof docks)[number]; task: string | undefined } | undefined {
  const role = t.labels?.[LABEL_ROLE];
  const lead = role === FIRST_MATE_ROLE || role === "orchestrator";
  const own = ownDock(docks, t, lead, fleetHome);
  const task = t.labels?.[LABEL_TASK];
  if (own !== undefined && task !== undefined) return { dock: own, task };
  // A lead works on no Task of its own: one its records name is another agent's, and a question there blocks it.
  for (const dock of lead ? [] : own === undefined ? docks : [own]) {
    const last = [...readLedger(ledgerPath(dock.path)).records]
      .reverse()
      .find((r) => r.actor === agent && typeof r.data?.task === "string");
    if (last !== undefined) return { dock, task: String(last.data?.task) };
  }
  const dock = own ?? docks[0];
  return dock === undefined ? undefined : { dock, task: undefined };
}

const holdNumber = (id: string): number =>
  Number(/\.D(\d+)$/.exec(id)?.[1] ?? 0);

/**
 * Task P31.SS1.SH1.T19: the supervisor's own open question about a refused step closes (as not needed) when a question
 * the First Mate raised by hand (`raisedBy`) was asked NEWER on the same Task (a higher D number): that one covers it. An agent's question, or an older one,
 * closes nothing, so the owner still sees both. Returns the ids it closed.
 */
export async function closeSupersededHeld(root: string): Promise<string[]> {
  const plan = readPlan(root);
  const open = (plan?.items ?? []).filter((i) => i.hold?.state === "open");
  const closed: string[] = [];
  for (const own of open) {
    const hold = own.hold;
    if (hold === undefined || hold.source?.startsWith("held-back:") !== true)
      continue;
    const newer = open.some(
      (o) =>
        o.hold !== undefined &&
        o.hold.origin === hold.origin &&
        o.hold.raisedBy === "first-mate" &&
        holdNumber(o.id) > holdNumber(own.id),
    );
    if (!newer) continue;
    try {
      await closeNotNeeded(
        root,
        own.id,
        "the First Mate asked a newer question about this task, which covers the refused step",
        {},
      );
      closed.push(own.id);
    } catch {
      // Answered meanwhile, or the plan is busy: the next pass looks again.
    }
  }
  return closed;
}

async function tellOwnerOfHeld(
  client: Pick<HcClient, "call">,
  runtime: SupervisorRuntime,
  terminals: readonly Terminal[],
  o: {
    fleetHome: string;
    now: number;
    wakes: WakeQueuePaths;
    emit: (action: SupervisorAction) => void;
    log: Log;
  },
): Promise<void> {
  const isoNow = new Date(o.now).toISOString();
  const docks = listSpacedocks({ fleetHome: o.fleetHome }).filter(
    (d) => d.exists && d.status !== "paused",
  );
  for (const d of docks)
    try {
      await closeSupersededHeld(d.path);
    } catch {
      // No plan here: nothing to close.
    }
  await closeGonePrompts(client, docks, terminals, o);
  for (const t of terminals) {
    const role = t.labels?.[LABEL_ROLE];
    const lead = role === FIRST_MATE_ROLE || role === "orchestrator";
    if (!lead && !isSupervisedTerminal(t)) continue;
    if (t.state === "finished" || agentState(t) === "working") continue;
    const agent = lead ? (role as string) : terminalAgentName(t);
    const at = taskFor(docks, t, agent, o.fleetHome);
    if (at === undefined) continue;
    const { dock, task } = at;
    const key = `${dock.name}/${agent}`;
    const held = await heldAt(client, t);
    if (held?.why !== "unreadable") runtime.blankSince.delete(key);
    if (held === undefined) continue;
    if (held.why === "unreadable") {
      const since = runtime.blankSince.get(key) ?? o.now;
      runtime.blankSince.set(key, since);
      if (o.now - since > BLANK_WAKE_MS)
        enqueueWake(o.wakes, {
          id: `supervisor-blank-${dock.name}-${agent}-${since}`,
          ts: isoNow,
          spacedock: dock.name,
          actor: agent,
          state: "blocked",
          line: `the screen of ${agent} has not been readable for over 10 minutes, so nothing is typed to it`,
          reason: "supervisor-stuck",
        });
      continue;
    }
    let asked: string | undefined;
    if (held.why === "permission")
      try {
        const screen = await client.call("terminal.read", {
          terminal: t.address,
          lines: PROMPT_READ_LINES,
        });
        asked = askedAtPrompt(screen.text ?? "");
      } catch {
        // Not named this time.
      }
    const mark = createHash("sha256")
      .update((asked ?? held.said).replace(/\s+/g, ""))
      .digest("hex")
      .slice(0, 16);
    const source = `held-back:${agent}:${t.address}:${mark}`;
    const records = readLedger(ledgerPath(dock.path)).records;
    if (
      held.why === "refused"
        ? records.some(
            (r) => r.kind === SUPERVISOR_HELD_KIND && r.data?.source === source,
          )
        : openPromptNotices(records).some(
            (r) =>
              r.actor === agent &&
              r.data?.terminal === t.address &&
              samePrompt(r.data?.asked, asked),
          )
    )
      continue;
    const on = task === undefined ? "" : ` on ${task}`;
    const waits =
      asked === undefined
        ? `${agent}${on} waits at a permission prompt or a question, and its screen does not say what is asked`
        : `${agent}${on} waits at a permission prompt to ${asked}`;
    const line =
      held.why === "refused"
        ? `The safety check refused the last step of ${agent}${on}, so nothing is typed to it automatically.`
        : `${waits}. Nothing is typed to it.`;
    const said = clip(withoutSecrets(held.said), 200);
    const wanted =
      held.why !== "refused"
        ? ""
        : held.step === undefined
          ? "Wanted: (not readable from its screen)\n"
          : `Wanted: ${clip(withoutSecrets(held.step), 160)}\n`;
    try {
      let heldTask = false;
      if (task !== undefined)
        try {
          await holdTask(dock.path, {
            origin: task,
            prompt: line,
            options: [
              "I will look at its terminal and tell it what to do",
              "Leave it waiting",
            ],
            reasons: `A typed line would look like your own words and could be taken as leave to go on.\n${wanted}It says: ${said}`,
            noAuto: true,
            source,
            reuse: (p) =>
              p.items.find(
                (i) =>
                  i.hold?.source === source &&
                  (held.why === "refused" || i.hold.state === "open"),
              ),
          });
          heldTask = true;
        } catch {
          // No Task that can be held (done, or itself a question): the chat line below says it.
        }
      if (!heldTask)
        await say(
          dock.path,
          "supervisor",
          ADMIRAL,
          // No screen text under a prompt's notice: its question would put Approve under it, which answers nothing.
          held.why === "refused"
            ? `${line} ${wanted.replace("\n", ". ")}It says: ${said}`
            : `${line} It is answered in its own terminal.`,
          {
            mirrorDir: spacedockMirrorDir(dock.path, {
              fleetHome: o.fleetHome,
            }),
          },
        );
      o.emit({
        ts: isoNow,
        spacedock: dock.name,
        agent,
        ...(task === undefined ? {} : { task }),
        kind: "held_back",
        detail: line,
      });
      await recordSupervisorLedger(
        dock.path,
        SUPERVISOR_HELD_KIND,
        agent,
        {
          why: held.why,
          terminal: t.address,
          source,
          line,
          ...(asked === undefined ? {} : { asked }),
          told: heldTask ? "hold" : "chat",
          sector: thisSector({ fleetHome: o.fleetHome }),
        },
        o.fleetHome,
      );
    } catch (e) {
      o.log?.(
        `held back ${key}: the owner could not be told: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Main supervisor pass (30 s timer)

export async function runSupervisorPass(
  client: Pick<HcClient, "call">,
  runtime: SupervisorRuntime,
  o: SupervisorPassOptions = {},
): Promise<SupervisorAction[]> {
  const now = o.now ?? Date.now();
  const isoNow = new Date(now).toISOString();
  const fleetHome = o.fleetHome ?? getFleetHome();
  const paths = supervisorPaths(fleetHome);
  const wakes = o.wakes ?? wakeQueuePaths(fleetHome);
  const t: SupervisorThresholds = {
    ...DEFAULT_THRESHOLDS,
    ...stuckLimits(fleetHome),
    ...o.thresholds,
  };
  const ops = createTerminalOps(client);
  const actionsThisPass: SupervisorAction[] = [];

  recallMemory(runtime, fleetHome, now);
  const keep = () => keepMemory(runtime, paths, now, t.restartWindowMs, o.log);
  // Kept at every action, not only at the end: a watcher that ends mid-pass has still said it.
  const emit = (action: SupervisorAction) => {
    pushAction(runtime, action);
    actionsThisPass.push(action);
    keep();
  };

  // Sync manual-stop and reset commands from the UI / CLI.
  const control = readSupervisorControl(fleetHome);
  // A reset stays in its file, so it counts only for what was before it.
  for (const [key, resetTs] of Object.entries(control.resetAt)) {
    const at = runtime.restarts.get(key);
    if (at !== undefined)
      runtime.restarts.set(
        key,
        at.filter((ts) => ts > resetTs),
      );
    if ((runtime.gaveUp.get(key)?.ts ?? Number.POSITIVE_INFINITY) <= resetTs)
      runtime.gaveUp.delete(key);
  }

  const listed = await client.call("terminal.list", { all: true });
  const allTerminals = listed.terminals;
  // A terminal of this machine that lost its agent and holds only a shell is not live: its Task is
  // restarted below. Another machine's stays listed, so the Task is not started here as well.
  const liveTerminals = allTerminals.filter(
    (term) => term.state !== "finished" && !agentMissingHere(term),
  );
  // Only these are acted on; the others only count as running.
  const ownTerminals = liveTerminals.filter(isHere);
  const machine = thisSector({ fleetHome });
  const roster = readRoster(fleetHome);
  const rosterByName = new Map(roster.map((a) => [a.name, a]));
  const rosterNames = roster.map((a) => a.name);
  const lead = leadOfRoster(roster);

  for (const dock of listSpacedocks({ fleetHome })) {
    if (!dock.exists) continue;
    const dockStatus: Record<string, AgentSupervisorStatus> = {};
    runtime.status[dock.name] = dockStatus;

    let plan: Plan | undefined;
    try {
      plan = readPlan(dock.path);
    } catch {
      plan = undefined;
    }
    const records = readLedger(ledgerPath(dock.path)).records;
    const paused = dock.status === "paused";
    const byId = new Map((plan?.items ?? []).map((i) => [i.id, i]));
    const leases = readLeases(dock.path);

    // A new dispatch of a Task, or its end, ends the giving up on it.
    for (const [key, gave] of runtime.gaveUp) {
      if (!key.startsWith(`${dock.name}/`)) continue;
      const task = key.slice(dock.name.length + 1);
      const last = lastDispatch(records, task, PLAT.platform)?.dispatch.id;
      if (gave.dispatch === undefined) gave.dispatch = last;
      if (
        (last !== undefined && gave.dispatch !== last) ||
        byId.get(task)?.status === "done"
      )
        runtime.gaveUp.delete(key);
    }

    // --- Rule A: Dependency unblocked nudge & Rule E: Expired claim leases
    if (plan !== undefined) {
      for (const item of plan.items) {
        if (item.level !== "task") continue;
        const wk = `${dock.name}#${item.id}`;
        const deps = item.after ?? [];
        const isWaiting =
          item.status !== "done" &&
          deps.some((d) => {
            const dep = byId.get(d);
            return dep !== undefined && dep.status !== "done";
          });
        if (
          runtime.waiting.get(wk) === true &&
          !isWaiting &&
          deps.length > 0 &&
          item.status !== "done" &&
          !paused
        ) {
          const live = findLiveTerminal(ownTerminals, dock.name, item.id);
          if (live !== undefined && agentState(live) !== "working") {
            const agent = terminalAgentName(live);
            const msg = `Task ${item.id} (${item.title}) is unblocked (all dependencies done). Run: fleetctl task show ${item.id}`;
            try {
              await ops.send(live.address, msg, sendNudgeOptions(live));
              const act: SupervisorAction = {
                ts: isoNow,
                spacedock: dock.name,
                agent,
                task: item.id,
                kind: "unblocked",
                detail: `nudged ${agent}: ${item.id} is unblocked`,
              };
              emit(act);
              await recordSupervisorLedger(
                dock.path,
                SUPERVISOR_NUDGE_KIND,
                agent,
                { kind: "unblocked", task: item.id, terminal: live.address },
                fleetHome,
              );
            } catch {
              // terminal busy or gone
            }
          }
        }
        runtime.waiting.set(wk, isWaiting);

        // Rule E: Expired claim lease
        const lease = leases[item.id];
        const until =
          item.status === "doing" && lease?.until ? Date.parse(lease.until) : 0;
        if (
          until > 0 &&
          until < now &&
          runtime.leaseSeen.get(wk) !== lease?.until &&
          !paused &&
          lease !== undefined
        ) {
          const ownerName = lease.by;
          const ownerRoster = rosterByName.get(ownerName);
          const ownerKey = `${dock.name}/${ownerName}`;
          const find = (among: readonly Terminal[]) =>
            findLiveTerminal(among, dock.name, item.id) ??
            findLiveTerminal(among, dock.name, ownerName);
          const live = find(ownTerminals);
          const elsewhere =
            live === undefined &&
            (find(liveTerminals) !== undefined ||
              runsElsewhere(item, records, machine));
          if (
            !elsewhere &&
            (live === undefined || agentState(live) !== "working")
          ) {
            runtime.leaseSeen.set(wk, lease.until);
            const willNotRestart =
              ownerRoster?.autorestart === false ||
              runtime.gaveUp.has(ownerKey) ||
              Boolean(control.manualStops[ownerKey]) ||
              (live === undefined && ownerRoster === undefined);
            if (willNotRestart) {
              await releaseLeaseFile(dock.path, item.id);
              const act: SupervisorAction = {
                ts: isoNow,
                spacedock: dock.name,
                agent: ownerName,
                task: item.id,
                kind: "lease_released",
                detail: `released expired claim on ${item.id} (${ownerName} not running)`,
              };
              emit(act);
              await recordSupervisorLedger(
                dock.path,
                SUPERVISOR_LEASE_KIND,
                ownerName,
                { action: "released", task: item.id, expiredAt: lease.until },
                fleetHome,
              );
            } else if (live !== undefined) {
              const msg = `Your claim on ${item.id} (${item.title}) expired. Renew it if you are still working on it, or release it.`;
              try {
                await ops.send(live.address, msg, sendNudgeOptions(live));
                const act: SupervisorAction = {
                  ts: isoNow,
                  spacedock: dock.name,
                  agent: ownerName,
                  task: item.id,
                  kind: "lease_nudge",
                  detail: `nudged ${ownerName}: claim on ${item.id} expired`,
                };
                emit(act);
                await recordSupervisorLedger(
                  dock.path,
                  SUPERVISOR_LEASE_KIND,
                  ownerName,
                  { action: "nudged", task: item.id, expiredAt: lease.until },
                  fleetHome,
                );
              } catch {
                // terminal busy or gone
              }
            }
          }
        }
      }
    }

    // Tasks whose work is with the landing queue, not with an agent.
    const landing = (() => {
      try {
        return new Set(
          readLandQueue(dock.path)
            .filter((e) => e.state !== "landed")
            .map((e) => e.task),
        );
      } catch {
        return new Set<string>();
      }
    })();

    // Collect live terminals belonging to this spacedock.
    const dockLive = liveTerminals.filter(
      (term) =>
        isSupervisedTerminal(term) && terminalSpacedock(term) === dock.name,
    );

    /**
     * The last steps on an agent still stuck after the First Mate was woken: save its work, then end it
     * for its one restart, or ask the First Mate. True when it was ended.
     */
    const wakeRemote = (agent: string, remote: string, sk: StuckState) => {
      sk.remoteTold = true;
      enqueueWake(wakes, {
        id: `supervisor-remote-${dock.name}-${agent}-${sk.asked}`,
        ts: isoNow,
        spacedock: dock.name,
        actor: agent,
        state: "blocked",
        line: `${agent} ${remoteWords(remote)}`,
        reason: "supervisor-stuck",
      });
    };
    const endOrAsk = async (a: {
      task: PlanItem;
      agent: string;
      mins: number;
      sk: StuckState;
      look: StuckLook | undefined;
      lookNow: () => StuckLook | undefined;
      address: string;
      className: string;
      berth: string;
      sig: string;
      off: boolean;
      /** The latest report of the Task over all its dispatches is done, so Rule B never starts it again. */
      doneBefore: boolean;
    }): Promise<boolean> => {
      const task = a.task.id;
      const step = async (
        stage: string,
        line: string,
        kind?: SupervisorActionKind,
        more: Record<string, unknown> = {},
      ): Promise<void> => {
        if (kind !== undefined) {
          const act: SupervisorAction = {
            ts: isoNow,
            spacedock: dock.name,
            agent: a.agent,
            task,
            kind,
            detail: line,
          };
          emit(act);
          const shown = dockStatus[a.agent];
          if (shown !== undefined) shown.lastAction = act;
        }
        await recordSupervisorLedger(
          dock.path,
          SUPERVISOR_STUCK_KIND,
          a.agent,
          { stage, task, quietMinutes: a.mins, line, ...more },
          fleetHome,
        );
      };
      const what = whatIsStuck(a.look);
      const until = a.look?.limitUntil ?? 0;
      if (until > now) {
        if (a.sk.leftRunning !== true) {
          a.sk.leftRunning = true;
          await step(
            "left_running",
            `left ${task} alone: ${what} may run until ${new Date(until).toISOString()} by its own limit`,
          );
        }
        return false;
      }
      if (a.look?.remote !== undefined) {
        // Quiet, but nothing of that work shows here: it is no hang, and the First Mate can look.
        if (a.sk.remoteTold !== true) wakeRemote(a.agent, a.look.remote, a.sk);
        if (a.sk.leftRunning !== true) {
          a.sk.leftRunning = true;
          await step(
            "left_running",
            `left ${task} alone: ${what} waits for remote or container work (${a.look.remote})`,
          );
        }
        return false;
      }
      const last = lastDispatch(records, task, PLAT.platform);
      const { ended: again, endFailed } = stuckSoFar(records, task);
      // It may be working, or nobody can say: it is left alone, its files too, and the First Mate is asked.
      const unseen =
        a.look === undefined
          ? "its processes could not be read"
          : (a.look.unseen ??
            (a.className === "claude-code"
              ? undefined
              : `what an agent on ${a.className} does cannot be seen well enough`));
      // One failed look says nothing: only when none worked for the whole wait.
      if (
        (a.look === undefined || a.look.unseen !== undefined) &&
        now - Math.max(a.sk.seenAt ?? 0, a.sk.told ?? 0) < t.stuckEndMs
      )
        return false;
      const busy =
        a.sk.busyAt !== undefined && now - a.sk.busyAt < t.stuckEndMs;
      const alone =
        unseen ??
        (busy
          ? "it writes nothing but still uses the processor, so it may be working"
          : undefined);
      const notEnded =
        alone ??
        (again
          ? undefined
          : endFailed !== null
            ? endFailed
            : a.off
              ? "its automatic restart is turned off"
              : last === null || !existsSync(a.berth)
                ? "its isolated copy is gone"
                : a.doneBefore
                  ? "the Task reported done before, so it would not be restarted"
                  : ranOnLocalRoute(last)
                    ? "it ran on a local model, which only a new dispatch starts again"
                    : undefined);
      if (!again && notEnded === undefined) {
        // It could not be restarted now, so it is not ended now.
        const left = o.getProviderLeftPct?.("claude");
        if (left != null && left < t.limitMinPct) return false;
      }

      const copiesDir = joinPath(
        PLAT,
        fleetHome,
        "stuck-work",
        safeSegment(dock.name),
        safeSegment(task),
      );
      // Saved once: until it shows progress its work is the same.
      let saved = alone === undefined ? a.sk.saved : undefined;
      if (alone === undefined && saved === undefined) {
        saved = await saveWork({
          berth: a.berth,
          task,
          dir: joinPath(PLAT, copiesDir, isoNow.replace(/[:.]/g, "-")),
        }).catch(
          (e: unknown): Saved => ({
            how: "failed",
            why: e instanceof Error ? e.message : String(e),
          }),
        );
        if (saved.how !== "failed") a.sk.saved = saved;
        // The commit hook may have written files too; a file's time is finer than this clock.
        a.sk.savedAt = Date.now() + 2;
        if (saved.how === "failed")
          await step(
            "save_failed",
            `could not save ${task}'s work: ${saved.why}`,
          );
        else
          await step(
            "saved",
            saved.how === "none"
              ? `${task} had no uncommitted work to save`
              : `saved ${task}'s uncommitted work (${saved.files} file${saved.files === 1 ? "" : "s"}) ${saved.how === "commit" ? `on ${saved.branch}` : `in ${saved.dir}`}`,
            "stuck_saved",
            saved.how === "commit"
              ? { sha: saved.sha }
              : saved.how === "folder"
                ? {
                    folder: saved.dir,
                    ...(saved.leftOut.length === 0
                      ? {}
                      : { left_out: saved.leftOut.slice(0, 20) }),
                  }
                : {},
          );
      }

      if (
        !again &&
        notEnded === undefined &&
        saved !== undefined &&
        saved.how !== "failed"
      ) {
        // Saving took a moment: look once more before anything is ended.
        const look = a.lookNow();
        const text = await ops
          .read(a.address, HANDOFF_READ_LINES)
          .then((r) => r.text ?? "")
          .catch(() => "");
        if (
          look === undefined ||
          look.unseen !== undefined ||
          look.remote !== undefined ||
          (look.limitUntil ?? 0) > now ||
          (look.outputAt ?? 0) > now ||
          !a.sig.startsWith(`${screenProgress(text)}|`)
        )
          return false;
        const note = restartNote({ what, minutes: a.mins, saved });
        try {
          await (o.stuckDeps?.end ?? endStuck)(look);
          await closeAgent(client, a.address);
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          await step(
            "end_failed",
            `could not end ${task}'s agent: ${why.slice(0, 300)}`,
          );
          return false;
        }
        const line = `ended ${what} of ${task}, stuck for ${a.mins} min, to restart its agent once`;
        await step("ended", line, "stuck_ended", { note });
        return true;
      }

      try {
        const source = stuckSource(task);
        const copies = savedCopies(copiesDir);
        const item = await holdTask(dock.path, {
          origin: task,
          ...stuckDecision({
            task: a.task,
            what,
            minutes: a.mins,
            again,
            ...(notEnded === undefined ? {} : { notEnded }),
            ...(saved === undefined ? {} : { saved }),
            ...(copies === undefined ? {} : { copies }),
            busy: unseen === undefined && busy,
          }),
          noAuto: true,
          // The First Mate decides, or passes it up to the owner (task P30.SS1.SH1.T82): `questionPass` wakes it.
          levels: {
            with: "orchestrator",
            category: "routine",
            asked: isoNow,
          },
          source,
          reuse: (p) => openStuckHold(p, task),
        });
        await step(
          "decision",
          `${task} is stuck${again ? " again after its one restart" : ""} (${what}, ${a.mins} min): asked the First Mate what to do (${item.id})`,
          "stuck_decision",
          { decision: item.id },
        );
      } catch (e) {
        a.sk.told = now; // tried again after the same wait
        o.log?.(
          `stuck ${task}: no Decisions item: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      return false;
    };

    // Track which task/agent ids already have a live terminal.
    const liveTaskIds = new Set<string>();
    const liveAgentNames = new Set<string>();

    // --- Live terminals: handoff cache, working/stuck check, new-task & ready-work nudges
    for (const live of dockLive) {
      const taskId = live.labels?.[LABEL_TASK];
      const agent = terminalAgentName(live);
      if (taskId !== undefined) liveTaskIds.add(taskId);
      liveAgentNames.add(agent);
      const key = `${dock.name}/${agent}`;
      const st: AgentState = agentState(live);
      const here = isHere(live);

      // An agent of the same name may run on another machine too.
      const seenKey = here ? key : `${key}@${live.address}`;
      if (runtime.seen.get(seenKey)?.status !== st)
        runtime.seen.set(seenKey, { status: st, since: now });

      // Assigned active tasks for this terminal.
      const assignedTask = taskId !== undefined ? byId.get(taskId) : undefined;
      const history =
        taskId !== undefined ? taskHistory(records, taskId) : undefined;
      const lastRep = history ? lastStatus(history.reports) : null;
      const terminalBlockedOrDone =
        lastRep !== null &&
        (lastRep.state === "done" ||
          lastRep.state === "blocked" ||
          lastRep.state === "paused" ||
          lastRep.state === "needs-decision" ||
          lastRep.state === "unknown");

      const mine: PlanItem[] =
        assignedTask !== undefined &&
        assignedTask.level === "task" &&
        ACTIVE_TASK_STATUSES.has(assignedTask.status) &&
        !terminalBlockedOrDone
          ? [assignedTask]
          : [];

      const existingStatus: AgentSupervisorStatus = {
        status: st,
        since: new Date(runtime.seen.get(seenKey)?.since ?? now).toISOString(),
        open: mine.length,
        restarts: here
          ? (runtime.restarts.get(key) ?? []).filter(
              (ts) => now - ts < t.restartWindowMs,
            ).length
          : 0,
        gaveUp: here && runtime.gaveUp.has(key),
        manualStop: here && Boolean(control.manualStops[key]),
      };
      if (!here) {
        // Shown, and left to its own machine's supervisor, which has its reports and its Task's records.
        dockStatus[agent] ??= existingStatus;
        continue;
      }
      dockStatus[agent] = existingStatus;

      if (paused) continue;
      if (isCommanderQuotaHeld(fleetHome, live.address) !== undefined) continue;

      // Cache terminal tail for handoff and stuck detection.
      try {
        const read = await ops.read(live.address, HANDOFF_READ_LINES);
        const text = read.text ?? "";
        if (text.trim() !== "" && text !== runtime.tails.get(key)) {
          runtime.tails.set(key, text);
          const hf = handoffFile(paths, dock.name, agent);
          mkdirSync(joinPath(PLAT, hf, ".."), { recursive: true });
          refuseRealWrite(hf, "the real fleet home");
          writeFileSync(hf, withoutSecrets(text));
        }
      } catch {
        // unreadable now: keep last cached tail
      }

      if (st === "working") {
        runtime.gaveUp.delete(key);
        runtime.restarts.delete(key);
      }

      // --- Rule D: Quiet/stuck working agent nudge (20 min), escalation (+15 min), then its work is
      // saved, what is stuck ended and the agent restarted once (+5 min); the next time the First Mate is asked.
      const doing = mine.filter((x) => x.status === "doing");
      const screen = runtime.tails.get(key) ?? "";
      const actText = `${screenProgress(screen)}|${doing.map((x) => `${x.id}:${x.status}`).join(",")}`;
      const actSig = createHash("sha256").update(actText).digest("hex");
      let prevAct = runtime.activity.get(key);
      const spell = runtime.stuck.get(key);
      if (
        prevAct !== undefined &&
        prevAct.sig !== actSig &&
        spell?.asked !== undefined &&
        spell.shown !== true &&
        showsQuestion(screen)
      ) {
        // What changed is the question itself, now on the agent's screen.
        spell.shown = true;
        prevAct = { ...prevAct, sig: actSig };
        runtime.activity.set(key, prevAct);
      }
      // A command of a Commander here: its processes can be looked at, and it may be ended.
      const own =
        st === "working" &&
        taskId !== undefined &&
        history?.dispatch != null &&
        live.labels?.[LABEL_ROLE] === "commander";
      const berthOf = (): string =>
        typeof history?.dispatch?.data?.berth === "string"
          ? history.dispatch.data.berth
          : live.cwd;
      const lookNow = (
        since: number,
        before?: CpuSample,
      ): StuckLook | undefined =>
        live.pid == null
          ? undefined
          : (o.stuckDeps?.look ?? lookAtStuck)({
              pid: live.pid,
              screen,
              berth: berthOf(),
              since,
              ...(before === undefined ? {} : { before }),
              now,
              ...transcriptOf(records, taskId as string, berthOf()),
            });
      let look: StuckLook | undefined;
      let firstLook = false;
      if (
        own &&
        prevAct !== undefined &&
        prevAct.sig === actSig &&
        now - prevAct.ts >= t.stuckMs
      ) {
        const before = runtime.cpu.get(key);
        look = lookNow(
          Math.max(prevAct.ts, runtime.stuck.get(key)?.savedAt ?? 0),
          before,
        );
        // Whether it uses the processor shows from the second look on, so nothing is said before that.
        firstLook = look?.cpu !== undefined && before === undefined;
        if (look?.cpu !== undefined) runtime.cpu.set(key, look.cpu);
        if (look?.outputAt != null && look.outputAt > prevAct.ts) {
          // Its command writes to a file: that is progress too.
          prevAct = { sig: actSig, ts: Math.min(now, look.outputAt) };
          runtime.activity.set(key, prevAct);
          runtime.stuck.delete(key);
        }
        const state = runtime.stuck.get(key);
        if (state !== undefined && look !== undefined) {
          if (look.unseen === undefined) state.seenAt = now;
          if (look.busy === true) state.busyAt = now;
        }
      }
      if (prevAct === undefined || prevAct.sig !== actSig || st !== "working") {
        runtime.activity.set(key, { sig: actSig, ts: now });
        runtime.stuck.delete(key);
      } else if (
        taskId === undefined ||
        !waitsOnStuckHold(plan, records, taskId)
      ) {
        const quiet = now - prevAct.ts;
        const sk = runtime.stuck.get(key) ?? {};
        runtime.stuck.set(key, sk);
        const tokens = screenTokens(screen);
        if (sk.tokens?.text !== tokens) sk.tokens = { text: tokens, ts: now };
        if (quiet >= t.stuckMs && sk.asked === undefined && !firstLook) {
          sk.asked = now;
          const mins = Math.max(1, Math.round(quiet / 60_000));
          const msg = `${ASK_WORDS} for ${mins} min. If you are stuck, report it with fleetctl report blocked "<reason>"; if a long command is running, carry on and report progress when it ends.`;
          try {
            await ops.send(live.address, msg, { guard: "program" });
            const act: SupervisorAction = {
              ts: isoNow,
              spacedock: dock.name,
              agent,
              ...(taskId === undefined ? {} : { task: taskId }),
              kind: "stuck_nudge",
              detail: `asked ${agent} if stuck (${mins} min quiet)`,
            };
            emit(act);
            existingStatus.lastAction = act;
            await recordSupervisorLedger(
              dock.path,
              SUPERVISOR_STUCK_KIND,
              agent,
              {
                stage: "asked",
                quietMinutes: mins,
                ...(taskId === undefined ? {} : { task: taskId }),
              },
              fleetHome,
            );
          } catch {
            // send failed; try again next pass
            sk.asked = undefined;
          }
        } else if (
          sk.asked !== undefined &&
          sk.told === undefined &&
          now - sk.asked >= t.stuckTellMs
        ) {
          sk.told = now;
          const mins = Math.max(1, Math.round(quiet / 60_000));
          const askedMins = Math.max(1, Math.round((now - sk.asked) / 60_000));
          const remote = own ? look?.remote : undefined;
          if (remote !== undefined) sk.remoteTold = true;
          const line = `${agent} has looked stuck for ${mins} min (working, no output or task change; asked ${askedMins} min ago without effect)${doing[0] ? ` on ${doing[0].id} (${doing[0].title})` : ""}${remote === undefined ? "" : `; it ${remoteWords(remote)}`}`;
          enqueueWake(wakes, {
            id: `supervisor-stuck-${dock.name}-${agent}-${prevAct.ts}`,
            ts: isoNow,
            spacedock: dock.name,
            actor: agent,
            state: "blocked",
            line,
            reason: "supervisor-stuck",
          });
          const act: SupervisorAction = {
            ts: isoNow,
            spacedock: dock.name,
            agent,
            ...(taskId === undefined ? {} : { task: taskId }),
            kind: "stuck_escalate",
            detail: `escalated ${agent} as stuck after ${mins} min`,
          };
          emit(act);
          existingStatus.lastAction = act;
          await recordSupervisorLedger(
            dock.path,
            SUPERVISOR_STUCK_KIND,
            agent,
            {
              stage: "escalated",
              quietMinutes: mins,
              ...(taskId === undefined ? {} : { task: taskId }),
              line,
            },
            fleetHome,
          );
        } else if (
          sk.told !== undefined &&
          t.stuckEndMs > 0 &&
          now - sk.told >= t.stuckEndMs &&
          // The model still writes: its token count grew since the First Mate was woken.
          now - sk.tokens.ts >= t.stuckEndMs &&
          own &&
          taskId !== undefined &&
          assignedTask !== undefined &&
          mine.length > 0 &&
          assignedTask.accepted === undefined &&
          !landing.has(taskId) &&
          stuckSoFar(records, taskId).decision === null
        ) {
          const ended = await endOrAsk({
            task: assignedTask,
            agent,
            mins: Math.max(1, Math.round(quiet / 60_000)),
            sk,
            look,
            lookNow: () => lookNow(Math.max(now, sk.savedAt ?? 0)),
            address: live.address,
            className:
              typeof history?.dispatch?.data?.class === "string"
                ? history.dispatch.data.class
                : "claude-code",
            berth: berthOf(),
            sig: actText,
            off:
              rosterByName.get(taskId)?.autorestart === false ||
              Boolean(control.manualStops[key]),
            doneBefore: lastStatusEver(records, taskId) === "done",
          });
          if (ended) {
            // Rule B starts it again below, with the note.
            liveTaskIds.delete(taskId);
            runtime.activity.delete(key);
            runtime.stuck.delete(key);
            continue;
          }
        }
      }

      // --- Rule C1 (new task nudge) & Rule C2 (idle with ready / assigned work nudge)
      // A Task finished once is with its landing: the agent on it now was sent for a repair, and told what to repair. Told
      // of the Task, it started the whole finished Task again (task P30.SS2.SH5.T1).
      if (
        taskId !== undefined &&
        (assignedTask?.accepted !== undefined ||
          landing.has(taskId) ||
          sentForRepair(records, taskId))
      ) {
        runtime.knownTasks.set(key, new Set([taskId]));
        continue;
      }
      const ids = mine.map((x) => x.id);
      const known = runtime.knownTasks.get(key);
      if (known === undefined) {
        runtime.knownTasks.set(key, new Set(ids));
        continue;
      }
      // A Task its agent reported on since it was sent is not new to it: one that waited for an answer and went on was
      // told "New task for you" for its own Task (task P30.SS2.SH5.T1, 28 Dec).
      if (taskId !== undefined && lastRep !== null) known.add(taskId);
      if (st === "idle") {
        const fresh = ids.filter((id) => !known.has(id));
        if (fresh.length > 0) {
          for (const id of fresh) known.add(id);
          const taskSummaries = fresh
            .map((id) => {
              const it = byId.get(id);
              return it ? `${it.id} (${it.title})` : id;
            })
            .join(", ");
          const msg = `New task${fresh.length > 1 ? "s" : ""} for you: ${taskSummaries}. Run: fleetctl task show ${fresh[0]}`;
          try {
            await ops.send(live.address, msg, sendNudgeOptions(live));
            const readyList =
              plan !== undefined ? readyTasksFor(plan, taskId) : [];
            runtime.readyNudged.set(key, {
              sig: readyList.map((x) => x.id).join(","),
              ts: now,
              terminal: live.address,
            });
            const act: SupervisorAction = {
              ts: isoNow,
              spacedock: dock.name,
              agent,
              task: fresh[0],
              kind: "new_task",
              detail: `nudged ${agent} about new task ${fresh.join(", ")}`,
            };
            emit(act);
            existingStatus.lastAction = act;
            await recordSupervisorLedger(
              dock.path,
              SUPERVISOR_NUDGE_KIND,
              agent,
              {
                kind: "new_task",
                tasks: fresh,
                terminal: live.address,
              },
              fleetHome,
            );
          } catch {
            for (const id of fresh) known.delete(id);
          }
        } else if (
          plan !== undefined &&
          now - (runtime.seen.get(key)?.since ?? now) >= t.idleReadyMs
        ) {
          // Idle for >= IDLE_READY_MS: nudge about an assigned active task (todo/doing whose
          // dependencies are met) or, when nothing is doing and no specific task is bound,
          // ready `todo` tasks from the plan.
          const assignedReady = mine.filter((x) =>
            (x.after ?? []).every((dep) => {
              const target = byId.get(dep);
              return target === undefined || target.status === "done";
            }),
          );
          const candidates =
            assignedReady.length > 0
              ? assignedReady
              : taskId === undefined && doing.length === 0
                ? readyTasksFor(plan).slice(0, 3)
                : [];
          const sig = candidates.map((x) => x.id).join(",");
          const last = runtime.readyNudged.get(key);
          if (
            candidates.length > 0 &&
            (last === undefined ||
              last.terminal !== live.address ||
              (last.sig !== sig && now - last.ts >= t.readyEveryMs))
          ) {
            const summary = candidates
              .map((x) => `${x.id} (${x.title})`)
              .join("; ");
            const msg =
              assignedReady.length > 0
                ? `You are idle with assigned task ${summary}. Continue working on it and report progress with fleetctl report.`
                : `You are idle and there is ready work: ${summary}. Run: fleetctl task show ${candidates[0]?.id}`;
            try {
              await ops.send(live.address, msg, sendNudgeOptions(live));
              runtime.readyNudged.set(key, {
                sig,
                ts: now,
                terminal: live.address,
              });
              const act: SupervisorAction = {
                ts: isoNow,
                spacedock: dock.name,
                agent,
                task: candidates[0]?.id,
                kind: "ready_work",
                detail: `nudged idle ${agent} about ${candidates.map((x) => x.id).join(", ")}`,
              };
              emit(act);
              existingStatus.lastAction = act;
              await recordSupervisorLedger(
                dock.path,
                SUPERVISOR_NUDGE_KIND,
                agent,
                {
                  kind: "ready_work",
                  tasks: candidates.map((x) => x.id),
                  terminal: live.address,
                },
                fleetHome,
              );
            } catch {
              // terminal busy or gone
            }
          }
        }
      }
    }

    if (paused) continue;

    // --- Rule B: Auto-restart stopped agents with active work or fresh human messages
    // Candidate 1: Open dispatched Commanders whose terminal is gone/finished while task is todo/doing.
    const restartCandidates: Array<{
      agent: string;
      task?: string;
      className: string;
      cwd: string;
      labels: Record<string, string>;
      openTasks: PlanItem[];
      ask: { id: string; to: string; text: string } | null;
      autorestart: boolean;
    }> = [];

    const dispatchedTasks = new Set<string>();
    for (const r of records) {
      if (r.kind === "ship.dispatch" && typeof r.data?.task === "string")
        dispatchedTasks.add(r.data.task);
    }

    let charterDefaultClass = "claude-code";
    try {
      charterDefaultClass = loadCharter(dock.path).charter.ship.default_class;
    } catch {
      // default fallback
    }

    const berths = (() => {
      try {
        return new Map(listBerths(dock.path).map((b) => [b.task, b]));
      } catch {
        return new Map();
      }
    })();

    for (const taskId of dispatchedTasks) {
      if (liveTaskIds.has(taskId)) continue;
      const history = taskHistory(records, taskId);
      if (history.dispatch === null || history.tornDown) continue;
      // Asleep (task P16.SS2.SH1.T1): its terminal was closed on purpose; the next inbox message wakes it.
      if (asleepOf(records, taskId) !== null) continue;
      const lastRep = lastStatus(history.reports);
      if (lastRep?.state === "done") continue;
      // Stuck twice: nothing starts it again until its question is answered (task P10.SS1.SH1.T239).
      if (waitsOnStuckHold(plan, records, taskId)) continue;
      // Its worker said it waits for something: a new one could do nothing until that key is resolved (T87).
      if (waitsOnOpenReport(history.reports)) continue;
      const item = byId.get(taskId);
      if (
        item === undefined ||
        item.level !== "task" ||
        !ACTIVE_TASK_STATUSES.has(item.status)
      )
        continue;
      // It runs on another machine now, which may only be out of reach.
      if (runsElsewhere(item, records, machine)) continue;
      // Task P10.SS1.SH1.T235: an accepted Task, one on the landing queue, or one whose own last
      // report (across every dispatch, a catch-up worker's included) is done belongs to its landing
      // now, never to an agent to resume.
      if (
        item.accepted !== undefined ||
        landing.has(taskId) ||
        lastStatusEver(records, taskId) === "done"
      )
        continue;
      const className =
        typeof history.dispatch.data?.class === "string"
          ? history.dispatch.data.class
          : charterDefaultClass;
      const ship =
        typeof history.dispatch.data?.ship === "string"
          ? history.dispatch.data.ship
          : null;
      const kind = history.dispatch.data?.kind === "scout" ? "scout" : "build";
      const berth = berths.get(taskId);
      const cwd =
        berth !== undefined && existsSync(berth.path)
          ? berth.path
          : (() => {
              try {
                return getBerth(dock.path, taskId, {
                  ...(ship === null ? {} : { ship }),
                }).berth.path;
              } catch {
                return dock.path;
              }
            })();
      const rosterEntry = rosterByName.get(taskId);
      restartCandidates.push({
        agent: taskId,
        task: taskId,
        className,
        cwd,
        labels: commanderLabels({
          task: taskId,
          ship,
          spacedock: dock.name,
          kind,
          space: dock.name,
          tab: herdrTabOf(dock.name, taskId),
          show: agentsInWindow(),
        }),
        openTasks: [item],
        ask: null,
        autorestart: rosterEntry?.autorestart !== false,
      });
    }

    // Candidate 2: Roster agents with autorestart enabled and an unanswered human message.
    for (const ra of roster) {
      if (liveAgentNames.has(ra.name)) continue;
      if (restartCandidates.some((c) => c.agent === ra.name)) continue;
      const key = `${dock.name}/${ra.name}`;
      if (
        !ra.autorestart ||
        runtime.gaveUp.has(key) ||
        Boolean(control.manualStops[key])
      )
        continue;
      const ask = findHumanAsk(
        records,
        ra.name,
        lead,
        rosterNames,
        runtime.bootAt,
        runtime.wokeMessage.get(key),
        now,
        t.askFreshMs,
      );
      if (ask === null) continue;
      restartCandidates.push({
        agent: ra.name,
        className: ra.class ?? charterDefaultClass,
        cwd: dock.path,
        labels: {
          [LABEL_AGENT]: ra.name,
          [LABEL_SPACEDOCK]: dock.name,
          ...placementLabels(
            dock.name,
            herdrTabOf(dock.name, ra.name),
            agentsInWindow(),
          ),
        },
        openTasks: [],
        ask,
        autorestart: true,
      });
    }

    for (const c of restartCandidates) {
      const key = `${dock.name}/${c.agent}`;
      const manualStop = Boolean(control.manualStops[key]);
      const gaveUp = runtime.gaveUp.has(key);
      const recent = (runtime.restarts.get(key) ?? []).filter(
        (ts) => now - ts < t.restartWindowMs,
      );
      dockStatus[c.agent] = {
        status: "stopped",
        since: new Date(runtime.seen.get(key)?.since ?? now).toISOString(),
        open: c.openTasks.length,
        restarts: recent.length,
        gaveUp,
        manualStop,
      };
      if (!c.autorestart || manualStop || gaveUp) continue;

      if (recent.length >= t.maxRestarts) {
        const dispatch =
          c.task === undefined
            ? undefined
            : lastDispatch(records, c.task, PLAT.platform)?.dispatch.id;
        runtime.gaveUp.set(key, {
          ts: now,
          ...(dispatch === undefined ? {} : { dispatch }),
        });
        dockStatus[c.agent] = {
          ...(dockStatus[c.agent] as AgentSupervisorStatus),
          gaveUp: true,
        };
        const refused =
          c.task === undefined ? null : lastNotStarted(records, c.task);
        const mins = Math.round(t.restartWindowMs / 60_000);
        const what =
          refused === null
            ? `keeps stopping (${t.maxRestarts} restarts in ${mins} min)`
            : `was not started again (${t.maxRestarts} tries in ${mins} min: ${refused})`;
        const line = `${c.agent} ${what} and still has ${c.openTasks.length} open task${c.openTasks.length === 1 ? "" : "s"}. Auto-restart paused; start it manually when fixed.`;
        enqueueWake(wakes, {
          id: `supervisor-gaveup-${dock.name}-${c.agent}-${recent[recent.length - 1] ?? now}`,
          ts: isoNow,
          spacedock: dock.name,
          actor: c.agent,
          state: "blocked",
          line,
          reason: "supervisor-gave-up",
        });
        const act: SupervisorAction = {
          ts: isoNow,
          spacedock: dock.name,
          agent: c.agent,
          ...(c.task === undefined ? {} : { task: c.task }),
          kind: "gave_up",
          detail: `paused auto-restart for ${c.agent} after ${t.maxRestarts} restarts`,
        };
        emit(act);
        (dockStatus[c.agent] as AgentSupervisorStatus).lastAction = act;
        await recordSupervisorLedger(
          dock.path,
          SUPERVISOR_GAVE_UP_KIND,
          c.agent,
          {
            restarts: recent.length,
            windowMs: t.restartWindowMs,
            open: c.openTasks.length,
            ...(c.task === undefined ? {} : { task: c.task }),
            line,
          },
          fleetHome,
        );
        continue;
      }

      // Limits guard: hold auto-restart while provider has < LIMIT_MIN_PCT left.
      const provider = c.className === "codex" ? "codex" : "claude";
      const leftPct = o.getProviderLeftPct?.(provider) ?? null;
      if (leftPct !== null && leftPct < t.limitMinPct) {
        const lastWarn = runtime.limitWarned.get(provider);
        if (lastWarn === undefined || now - lastWarn > t.limitWarnEveryMs) {
          runtime.limitWarned.set(provider, now);
          const provName = provider === "codex" ? "Codex" : "Claude";
          const line = `${provName} has only ${Math.round(leftPct)}% left in its main window. Auto-restart of ${c.agent} (and other ${provName} agents) is on hold until the limit resets.`;
          const act: SupervisorAction = {
            ts: isoNow,
            spacedock: dock.name,
            agent: c.agent,
            ...(c.task === undefined ? {} : { task: c.task }),
            kind: "limit_hold",
            detail: line,
          };
          emit(act);
          (dockStatus[c.agent] as AgentSupervisorStatus).lastAction = act;
          await recordSupervisorLedger(
            dock.path,
            SUPERVISOR_LIMIT_HOLD_KIND,
            c.agent,
            { provider, leftPct: Math.round(leftPct), line },
            fleetHome,
          );
        }
        continue;
      }

      // Load cached handoff tail if not in memory yet.
      if (!runtime.tails.has(key)) {
        const hf = handoffFile(paths, dock.name, c.agent);
        if (existsSync(hf)) {
          try {
            runtime.tails.set(key, readFileSync(hf, "utf8"));
          } catch {
            // ignore
          }
        }
      }
      const doingTask = c.openTasks.find((x) => x.status === "doing");
      // Ended because it was stuck: it is told so, resumed or fresh (task P10.SS1.SH1.T239).
      const note =
        c.task === undefined
          ? null
          : stuckSoFar(readLedger(ledgerPath(dock.path)).records, c.task).note;
      const handoff = `${note === null ? "" : ` ${note}`}${buildHandoffText(runtime.tails.get(key) ?? "", doingTask)}`;

      // A roster agent's program; a Commander's is its dispatch's (`resumeTask`).
      let shipClass: ShipClass | undefined;
      if (c.task === undefined)
        try {
          shipClass = (o.resolveShipClass ?? findShipClass)(c.className);
        } catch (e) {
          o.log?.(
            `supervisor restart ${key}: ${e instanceof Error ? e.message : String(e)}`,
          );
          continue;
        }

      const termName =
        c.task !== undefined
          ? terminalNameOf(c.task)
          : c.agent
              .toLowerCase()
              .replace(/[^a-z0-9._-]/g, "-")
              .slice(0, 32);

      // Remove any finished terminal holding the same name before relaunching, and close one that
      // lost its agent and holds only a shell (task P30.SS1.SH1.T25).
      for (const old of allTerminals) {
        if (
          old.state === "finished" &&
          isHere(old) &&
          (old.name === termName ||
            (c.task !== undefined && old.labels?.[LABEL_TASK] === c.task))
        ) {
          await ops.remove(old.address).catch(() => {});
        } else if (
          agentMissingHere(old) &&
          terminalSpacedock(old) === dock.name &&
          (old.name === termName ||
            (c.task !== undefined && old.labels?.[LABEL_TASK] === c.task))
        ) {
          await closeIfAgentMissing(client, old.address).catch(() => {});
        }
      }

      runtime.restarts.set(key, [...recent, now]);
      if (c.ask !== null) runtime.wokeMessage.set(key, c.ask.id);
      keep(); // before it starts: an attempt counts however it ends

      // A Commander is started by `resumeTask` alone (task P30.SS1.SH1.T31): into its own
      // conversation when its native session is ready (task P16.SS1.SH1.T3), else fresh with handoff
      // text, both with its dispatch's limits, mode, model and route. What it refuses is not started
      // any other way: that would have more access than the dispatch gave. `fleetctl recover` says why.
      let how: "resume" | "fresh" = "fresh";
      let notResumed: string | null = null;
      if (c.task !== undefined) {
        try {
          const r = await (
            o.resumeLaunch ??
            ((cl: Pick<HcClient, "call">, input: ResumeInput) =>
              resumeTask(cl, input, {
                routing: makeRouting({ client: cl as HcClient }),
                sandbox: { fleetHome },
                ...(o.preflight === undefined
                  ? {}
                  : { preflight: o.preflight }),
              }))
          )(client, {
            task: c.task,
            repo: dock.path,
            handoff,
            by: "supervisor",
            knownMode: true,
            ...(note === null
              ? {}
              : {
                  message: (task: string, uncertain: readonly number[]) =>
                    `${resumeMessage(task, uncertain)} ${note}`,
                }),
          });
          how = r.how;
          notResumed = r.reason;
          if (note !== null)
            await recordSupervisorLedger(
              dock.path,
              SUPERVISOR_STUCK_KIND,
              c.agent,
              {
                stage: "restarted",
                task: c.task,
                how,
                line: `restarted ${c.task} once after it was stuck${how === "resume" ? ", into its own conversation" : ""}`,
              },
              fleetHome,
            );
        } catch (e) {
          const why = (e instanceof Error ? e.message : String(e))
            .replace(/\s+/g, " ")
            .slice(0, 1000);
          const act: SupervisorAction = {
            ts: isoNow,
            spacedock: dock.name,
            agent: c.agent,
            task: c.task,
            kind: "not_started",
            detail: `did not start ${c.agent} again (try ${recent.length + 1}/${t.maxRestarts}): ${why}`,
          };
          emit(act);
          dockStatus[c.agent] = {
            ...(dockStatus[c.agent] as AgentSupervisorStatus),
            restarts: recent.length + 1,
            lastAction: act,
          };
          await recordSupervisorLedger(
            dock.path,
            SUPERVISOR_SKIPPED_KIND,
            "supervisor",
            {
              task: c.task,
              why: `stopped with open task ${c.task}: not started again because ${why}`,
              not_started: why,
            },
            fleetHome,
          );
          continue;
        }
      }

      try {
        if (shipClass !== undefined) {
          const message = `You were started because the human wrote ${c.ask?.to === c.agent ? "to you" : "to the whole team and you are the team lead (you answer for the team)"} and is waiting for an answer. Check: fleetctl mailbox inbox ${c.agent} --unread.${handoff}`;
          if (o.restartLaunch !== undefined) {
            await o.restartLaunch(client, {
              spacedock: dock.name,
              repo: dock.path,
              agent: c.agent,
              shipClass,
              cwd: c.cwd,
              name: termName,
              labels: c.labels,
              message,
            });
          } else {
            // It keeps the Berth sandbox when that is on (task P9.SS2.SH3.T1).
            let sandbox: BerthBoundary | undefined;
            if (readSandboxSetting({ fleetHome }) === "on") {
              const why = sandboxUnavailable(process.platform as Platform);
              if (why !== null)
                throw new Error(`the Berth sandbox is on but ${why}`);
              sandbox = berthBoundary({
                berth: c.cwd,
                repo: dock.path,
                className: shipClass.name,
              });
            }
            await launchAgent(client, shipClass, {
              cwd: c.cwd,
              name: termName,
              labels: c.labels,
              message,
              ...(sandbox === undefined ? {} : { sandbox }),
            });
          }
        }
        const act: SupervisorAction = {
          ts: isoNow,
          spacedock: dock.name,
          agent: c.agent,
          ...(c.task === undefined ? {} : { task: c.task }),
          kind: "restart",
          detail:
            c.ask !== null
              ? `restarted ${c.agent} for human message`
              : how === "resume"
                ? `resumed ${c.agent} into its own conversation (attempt ${recent.length + 1}/${t.maxRestarts})`
                : `restarted ${c.agent} (attempt ${recent.length + 1}/${t.maxRestarts})${notResumed === null ? "" : `; not resumed: ${notResumed}`}`,
        };
        emit(act);
        dockStatus[c.agent] = {
          status: "starting",
          since: isoNow,
          open: c.openTasks.length,
          restarts: recent.length + 1,
          gaveUp: false,
          manualStop: false,
          lastAction: act,
        };
        await recordSupervisorLedger(
          dock.path,
          SUPERVISOR_RESTART_KIND,
          c.agent,
          {
            attempt: recent.length + 1,
            maxRestarts: t.maxRestarts,
            reason: c.ask !== null ? "human-message" : "open-tasks",
            ...(c.task === undefined ? {} : { task: c.task, how }),
            ...(notResumed === null ? {} : { not_resumed: notResumed }),
          },
          fleetHome,
        );
        // The Ship's Log's retry line says whether it was resumed, and why not when it was not.
        if (c.task !== undefined && c.ask === null)
          await recordSupervisorLedger(
            dock.path,
            SUPERVISOR_RETRIED_KIND,
            "supervisor",
            {
              task: c.task,
              how,
              why:
                how === "resume"
                  ? `stopped with open task ${c.task}: resumed into its own conversation`
                  : `stopped with open task ${c.task}: started fresh with handoff text, not resumed because ${notResumed ?? "it cannot be"}`,
              ...(notResumed === null ? {} : { reason: notResumed }),
            },
            fleetHome,
          );
      } catch (e) {
        o.log?.(
          `supervisor restart ${key} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  await tellOwnerOfHeld(client, runtime, ownTerminals, {
    fleetHome,
    now,
    wakes,
    emit,
    log: o.log,
  });

  keep();
  writeSupervisorState(paths, {
    updated: isoNow,
    status: runtime.status,
    actions: runtime.actions,
  });

  return actionsThisPass;
}

// ---------------------------------------------------------------------------
// Owner task-change nudges flush (2.5 s poll, 5 s debounce)

/** True when at least one active spacedock has a due owner nudge waiting. */
export function hasDueOwnerNudges(
  fleetHome: string = getFleetHome(),
  now: number = Date.now(),
  nudgeWaitMs: number = NUDGE_WAIT_MS,
): boolean {
  for (const dock of listSpacedocks({ fleetHome })) {
    if (!dock.exists || dock.status === "paused") continue;
    const file = nudgesFilePath(dock.path);
    if (!existsSync(file)) continue;
    try {
      const q = JSON.parse(
        readFileSync(file, "utf8").replace(/^\uFEFF/, ""),
      ) as Record<string, OwnerNudgeEntry>;
      if (
        Object.values(q ?? {}).some(
          (e) => e && now - Number(e.ts) >= nudgeWaitMs,
        )
      )
        return true;
    } catch {
      // ignore malformed file
    }
  }
  return false;
}

/** Flush queued owner task-change nudges older than `nudgeWaitMs` and nudge idle owners. */
export async function flushOwnerNudges(
  client: Pick<HcClient, "call">,
  runtime: SupervisorRuntime,
  o: Pick<SupervisorPassOptions, "fleetHome" | "now" | "thresholds"> = {},
): Promise<SupervisorAction[]> {
  const now = o.now ?? Date.now();
  const isoNow = new Date(now).toISOString();
  const fleetHome = o.fleetHome ?? getFleetHome();
  const nudgeWaitMs = o.thresholds?.nudgeWaitMs ?? NUDGE_WAIT_MS;
  const actions: SupervisorAction[] = [];

  if (!hasDueOwnerNudges(fleetHome, now, nudgeWaitMs)) return actions;
  recallMemory(runtime, fleetHome, now);

  const { terminals } = await client.call("terminal.list", {});
  const ops = createTerminalOps(client);
  const paths = supervisorPaths(fleetHome);

  for (const dock of listSpacedocks({ fleetHome })) {
    if (!dock.exists || dock.status === "paused") continue;
    const file = nudgesFilePath(dock.path);
    if (!existsSync(file)) continue;

    const due = await withLedgerLock(file, {}, () => {
      let q: Record<string, OwnerNudgeEntry> = {};
      try {
        q = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) ?? {};
      } catch {
        return [] as OwnerNudgeEntry[];
      }
      const ready: OwnerNudgeEntry[] = [];
      const keep: Record<string, OwnerNudgeEntry> = {};
      for (const [k, e] of Object.entries(q)) {
        if (e && now - Number(e.ts) >= nudgeWaitMs) ready.push(e);
        else if (e) keep[k] = e;
      }
      if (ready.length > 0)
        writeAtomic(file, `${JSON.stringify(keep, null, 2)}\n`);
      return ready;
    });

    for (const m of due) {
      const key = `${dock.name}/${m.agent}`;
      runtime.ownerNudgedAt.set(key, now);
      const live =
        findLiveTerminal(terminals, dock.name, m.agent) ??
        findLiveTerminal(terminals, dock.name, m.task);
      if (live !== undefined && agentState(live) === "idle") {
        try {
          await ops.send(live.address, `Task update from admiral: ${m.text}`, {
            ...sendNudgeOptions(live),
            guard: "person",
          });
          const act: SupervisorAction = {
            ts: isoNow,
            spacedock: dock.name,
            agent: m.agent,
            task: m.task,
            kind: "owner_nudge",
            detail: `nudged ${m.agent} about task update on ${m.task}`,
          };
          pushAction(runtime, act);
          actions.push(act);
          await recordSupervisorLedger(
            dock.path,
            SUPERVISOR_NUDGE_KIND,
            m.agent,
            {
              kind: "owner_nudge",
              task: m.task,
              text: m.text,
              terminal: live.address,
            },
            fleetHome,
          );
        } catch (e) {
          // terminal busy or gone; held words wait for a later look, unless newer ones are queued already
          if (e instanceof HeldError)
            await withLedgerLock(file, {}, () => {
              const q = JSON.parse(readFileSync(file, "utf8")) as Record<
                string,
                OwnerNudgeEntry
              >;
              q[m.task] ??= m;
              writeAtomic(file, `${JSON.stringify(q, null, 2)}\n`);
            });
        }
      }
    }
  }

  if (actions.length > 0) {
    writeSupervisorState(paths, {
      updated: isoNow,
      status: runtime.status,
      actions: runtime.actions,
    });
  }
  return actions;
}

// ---------------------------------------------------------------------------
// Chat / mailbox message nudges (3 s poll, 20 s per-agent throttle)

interface PendingChatTarget {
  dockName: string;
  dockPath: string;
  agent: string;
  why: "direct" | "mention" | "lead";
  /**
   * The team messages that named this agent and were not handed over yet, oldest first (a team message is in no one's
   * inbox, so the nudge carries them; task P30.SS1.SH1.T96: only the newest was kept).
   */
  text?: string[];
  /** The direct messages not handed over yet (ledger ids): one the agent has acknowledged is not told. */
  direct?: string[];
  /** Why the team messages in `text` are for this agent. */
  team?: "mention" | "lead";
  /** A person wrote one of the messages waiting (task P30.SS2.SH5.T19). */
  person?: boolean;
  /** When it was first queued; dropped undelivered after ASK_FRESH_MS, except for the First Mate. */
  since: number;
  /** The newest message's ledger record id (names its wake when it goes to a busy First Mate). */
  id?: string;
  ts?: string;
}

/**
 * Who answers a human's team message that @mentions no one: the roster's lead, or, in a fleet with no roster
 * (its work is done by Commanders the First Mate dispatches), the First Mate (task P8.SS1.SH1.T34: with an
 * empty roster nobody was told, so the chat never got an answer).
 */
export function teamAnswerer(lead: string | null): string {
  return lead ?? FIRST_MATE_ROLE;
}

type Log = ((line: string) => void) | undefined;

/** Where what was seen and what is still to be told is kept (task P30.SS2.SH5.T11). */
const chatFile = (fleetHome: string) =>
  joinPath(PLAT, supervisorPaths(fleetHome).dir, "chat-nudges.json");

/** A kept waiting nudge, or undefined when the entry is of another shape. */
function pendingOf(v: unknown, now: number): PendingChatTarget | undefined {
  const t = fieldsOf(v);
  const { dockName, dockPath, agent, why, team, id, ts } = t;
  const strings = (x: unknown) =>
    Array.isArray(x) && x.every((s) => typeof s === "string")
      ? (x as string[])
      : undefined;
  if (
    typeof dockName !== "string" ||
    typeof dockPath !== "string" ||
    typeof agent !== "string" ||
    (why !== "direct" && why !== "mention" && why !== "lead")
  )
    return undefined;
  return {
    dockName,
    dockPath,
    agent,
    why,
    // The wait before a drop counts only while a watcher runs: it starts again here.
    since: now,
    text: strings(t.text),
    direct: strings(t.direct),
    team: team === "mention" || team === "lead" ? team : undefined,
    id: typeof id === "string" ? id : undefined,
    ts: typeof ts === "string" ? ts : undefined,
    person: t.person === true,
  };
}

/** Read once what an earlier watcher kept; a missing or broken file is empty, and a broken one is logged. */
function recallChat(
  runtime: SupervisorRuntime,
  fleetHome: string,
  now: number,
  log: Log,
): void {
  if (runtime.chatOf === fleetHome) return;
  runtime.chatOf = fleetHome;
  const file = chatFile(fleetHome);
  if (!existsSync(file)) return;
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // broken
  }
  if (!isFields(kept)) {
    log?.(`chat nudges: ${file} cannot be read; starting empty`);
    return;
  }
  for (const [dock, n] of Object.entries(fieldsOf(kept.seen)))
    if (typeof n === "number" && Number.isInteger(n) && n >= 0)
      runtime.chatSeenCount.set(dock, n);
  for (const [key, ts] of Object.entries(fieldsOf(kept.nudgedAt)))
    if (typeof ts === "number" && Number.isFinite(ts))
      runtime.chatNudgedAt.set(key, Math.min(ts, now));
  for (const [key, v] of Object.entries(fieldsOf(kept.pending))) {
    const target = pendingOf(v, now);
    if (target !== undefined) runtime.chatPending.set(key, target);
  }
}

/** Keep what `recallChat` reads, written whole and swapped in. A failed write is logged and stops nothing. */
function keepChat(
  runtime: SupervisorRuntime,
  fleetHome: string,
  log: Log,
): void {
  const text = `${JSON.stringify(
    {
      version: 1,
      seen: Object.fromEntries(runtime.chatSeenCount),
      pending: Object.fromEntries(runtime.chatPending),
      nudgedAt: Object.fromEntries(runtime.chatNudgedAt),
    },
    null,
    2,
  )}\n`;
  if (text === runtime.chatText) return;
  try {
    writeAtomic(chatFile(fleetHome), text);
    runtime.chatText = text;
  } catch (e) {
    log?.(
      `chat nudges not kept: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** Take out of the waiting nudges the direct messages their agent has acknowledged since. */
function dropRead(runtime: SupervisorRuntime): void {
  const acked = new Map<string, Set<string>>();
  for (const [key, target] of runtime.chatPending) {
    if (target.direct === undefined || target.direct.length === 0) continue;
    let read = acked.get(target.dockPath);
    if (read === undefined) {
      read = new Set(
        readLedger(ledgerPath(target.dockPath))
          .records.filter((r) => r.kind === ACK_KIND)
          .map((r) => String(r.data?.message)),
      );
      acked.set(target.dockPath, read);
    }
    target.direct = target.direct.filter((id) => !read.has(id));
    if (target.direct.length > 0) continue;
    if (target.text === undefined) runtime.chatPending.delete(key);
    else if (target.why === "direct") target.why = target.team ?? "lead";
  }
}

/** Collect newly seen mailbox messages that should nudge an idle recipient. */
function collectPendingChatTargets(
  runtime: SupervisorRuntime,
  fleetHome: string,
  now: number,
): void {
  const roster = readRoster(fleetHome);
  const rosterNames = roster.map((a) => a.name);
  const lead = leadOfRoster(roster);

  for (const dock of listSpacedocks({ fleetHome })) {
    if (!dock.exists || dock.status === "paused") continue;
    const sayRecords = readLedger(ledgerPath(dock.path)).records.filter(
      (r) => r.kind === SAY_KIND,
    );
    const seen = runtime.chatSeenCount.get(dock.name);
    if (seen === undefined) {
      // Seed on first sight so historical messages never trigger stale nudges.
      runtime.chatSeenCount.set(dock.name, sayRecords.length);
      continue;
    }
    if (sayRecords.length <= seen) {
      if (sayRecords.length < seen)
        runtime.chatSeenCount.set(dock.name, sayRecords.length);
      continue;
    }
    const fresh = sayRecords.slice(seen);
    runtime.chatSeenCount.set(dock.name, sayRecords.length);

    const who = new Map<
      string,
      {
        why: "direct" | "mention" | "lead";
        text?: string[];
        direct?: string[];
        team?: "mention" | "lead";
        id: string;
        ts: string;
      }
    >();
    // Whom a person wrote to in this look.
    const people = new Set<string>();
    // A team message goes behind the ones of the same look that are not handed over yet.
    const told = (n: string, text: string) => [
      ...(who.get(n)?.text ?? []),
      text,
    ];
    for (const r of fresh) {
      const from =
        typeof r.data?.from === "string" ? r.data.from : (r.actor ?? "");
      const to = typeof r.data?.to === "string" ? r.data.to : "";
      const text = typeof r.data?.text === "string" ? r.data.text : "";
      // Typed into the reader's terminal already (FleetView's First Mate conversation, task P10.SS1.SH1.T132):
      // kept for the history, never nudged, or the First Mate would get the line twice.
      if (typeof r.data?.delivered === "string" && r.data.delivered !== "")
        continue;
      // A proof window's line on a real project wakes nobody (task P30.SS1.SH1.T21).
      if (from === PROOF_SENDER) continue;
      if (to !== "" && to !== "all") {
        if (isHumanSender(from)) people.add(to);
        if (to !== from && !isHumanSender(to))
          who.set(to, {
            why: "direct",
            text: who.get(to)?.text,
            direct: [...(who.get(to)?.direct ?? []), r.id],
            team: who.get(to)?.team,
            id: r.id,
            ts: r.ts,
          });
        continue;
      }
      const ms = mentionsOf(rosterNames, text).filter((n) => n !== from);
      if (isHumanSender(from))
        for (const n of ms.length === 0 ? [teamAnswerer(lead)] : ms)
          people.add(n);
      for (const n of ms)
        who.set(n, {
          why: "mention",
          text: told(n, text),
          direct: who.get(n)?.direct,
          team: "mention",
          id: r.id,
          ts: r.ts,
        });
      if (ms.length === 0 && isHumanSender(from)) {
        const answerer = teamAnswerer(lead);
        if (answerer !== from)
          who.set(answerer, {
            why: "lead",
            text: told(answerer, text),
            direct: who.get(answerer)?.direct,
            team: "lead",
            id: r.id,
            ts: r.ts,
          });
      }
    }

    for (const [agent, w] of who) {
      const key = `${dock.name}/${agent}`;
      const had = runtime.chatPending.get(key);
      runtime.chatPending.set(key, {
        dockName: dock.name,
        dockPath: dock.path,
        agent,
        // A direct message stays "direct" (its inbox lists it); every team text not handed over yet is carried.
        why: had?.why === "direct" && w.why !== "direct" ? "direct" : w.why,
        text:
          had?.text === undefined && w.text === undefined
            ? undefined
            : [...(had?.text ?? []), ...(w.text ?? [])],
        direct: [...(had?.direct ?? []), ...(w.direct ?? [])],
        team: w.team ?? had?.team,
        since: had?.since ?? now,
        person: had?.person === true || people.has(agent),
        id: w.id,
        ts: w.ts,
      });
    }
  }
}

/** True when a spacedock has new mailbox messages, or a nudge is still waiting to be delivered. */
export function hasPendingChatMessages(
  runtime: SupervisorRuntime,
  fleetHome: string = getFleetHome(),
  log?: (line: string) => void,
): boolean {
  recallChat(runtime, fleetHome, Date.now(), log);
  let any = runtime.chatPending.size > 0;
  let seeded = false;
  for (const dock of listSpacedocks({ fleetHome })) {
    if (!dock.exists || dock.status === "paused") continue;
    const count = readLedger(ledgerPath(dock.path)).records.filter(
      (r) => r.kind === SAY_KIND,
    ).length;
    const seen = runtime.chatSeenCount.get(dock.name);
    if (seen === undefined) {
      // Seed on first sight without needing a core connection.
      runtime.chatSeenCount.set(dock.name, count);
      seeded = true;
      continue;
    }
    if (count > seen) any = true;
    if (count < seen) runtime.chatSeenCount.set(dock.name, count);
  }
  // What was there at the first look is kept too, or a restart before the next message would skip that one.
  if (seeded) keepChat(runtime, fleetHome, log);
  return any;
}

/**
 * The line typed into the recipient's terminal. A team message is addressed to "all", so it is in no one's
 * `mailbox inbox`: the line carries the words and the command that answers in the chat.
 */
export function chatNudgeText(target: {
  dockName: string;
  dockPath: string;
  agent: string;
  why: "direct" | "mention" | "lead";
  /** The words, or several messages oldest first. */
  text?: string | readonly string[];
}): string {
  const n = target.agent;
  const texts = [target.text ?? []].flat();
  const inbox = `You have new messages from the team. Check: fleetctl mailbox inbox ${n} --unread`;
  if (texts.length === 0) return inbox;
  // The team messages are in no one's inbox: beside a direct message they are said too.
  if (target.why === "direct")
    return `${inbox} ${chatNudgeText({ ...target, why: "lead" })}`;
  const said = texts
    .map((x) => x.replace(/\s+/g, " ").trim())
    .join('" and then "');
  const reply = `fleetctl say ${ADMIRAL} "<your answer>" --from ${n} --root "${target.dockPath}"`;
  // Files the Admiral attached (task P4.SS1.SH1.T21) were copied to this machine; each "[attached]" line names one.
  const files = texts.some((x) => /(^|\s)\[attached\] /.test(x))
    ? " The [attached] files are on this machine: read each at its path (pictures too) before you answer."
    : "";
  if (target.why === "mention")
    return `You were @mentioned in the ${target.dockName} team chat by the Fleet Admiral: "${said}"${files} Answer with: ${reply}`;
  return `The Fleet Admiral wrote to the ${target.dockName} team chat: "${said}" You answer for the team.${files} Answer with: ${reply}`;
}

/**
 * Nudge idle recipients of new mailbox messages (calm protocol, 20 s throttle). A recipient that is busy, not
 * running or throttled keeps its nudge until a later scan delivers it, for up to ASK_FRESH_MS.
 */
export async function scanChatNudges(
  client: Pick<HcClient, "call">,
  runtime: SupervisorRuntime,
  o: Pick<
    SupervisorPassOptions,
    "fleetHome" | "now" | "thresholds" | "log"
  > = {},
): Promise<SupervisorAction[]> {
  const now = o.now ?? Date.now();
  const isoNow = new Date(now).toISOString();
  const fleetHome = o.fleetHome ?? getFleetHome();
  const throttleMs = o.thresholds?.chatNudgeEveryMs ?? CHAT_NUDGE_EVERY_MS;
  recallChat(runtime, fleetHome, now, o.log);
  const keep = () => keepChat(runtime, fleetHome, o.log);
  collectPendingChatTargets(runtime, fleetHome, now);
  keep();
  const actions: SupervisorAction[] = [];

  // Spacedocks paused since a nudge was queued hold it back; stale ones are dropped.
  const paused = new Set(
    listSpacedocks({ fleetHome })
      .filter((d) => d.status === "paused")
      .map((d) => d.name),
  );
  // What was read meanwhile is not dropped unread below.
  dropRead(runtime);
  // A First Mate that was away for longer still gets the owner's lines when it is back (task P30.SS1.SH1.T96).
  for (const [key, target] of runtime.chatPending)
    if (now - target.since > ASK_FRESH_MS && target.agent !== FIRST_MATE_ROLE) {
      // Somebody is told: a Task's agent has it on its Task, like finished work nobody looked at (task P30.SS2.SH5.T1);
      // for any other agent the First Mate is woken once.
      const id = target.id ?? target.direct?.at(-1);
      try {
        if (
          id !== undefined &&
          !(await markUndelivered(target.dockPath, target.agent, {
            id,
            at: new Date(target.since).toISOString(),
          }))
        )
          enqueueWake(wakeQueuePaths(fleetHome), {
            id: `chat-dropped-${id}`,
            ts: isoNow,
            spacedock: target.dockName,
            actor: target.agent,
            state: "blocked",
            line: `a chat line for ${target.agent} waited more than 30 minutes and was not handed over${target.text === undefined ? "" : `: "${clip(target.text.join(" / "), 200)}"`}. Pass it on when ${target.agent} is free`,
            reason: "chat-dropped",
          });
      } catch (e) {
        o.log?.(
          `chat nudges: the line for ${target.agent} waits on: ${e instanceof Error ? e.message : String(e)}`,
        );
        continue; // tried again at the next scan
      }
      runtime.chatPending.delete(key);
      o.log?.(
        `chat nudges: dropped the line for ${target.agent} in ${target.dockName}: it waited more than 30 minutes`,
      );
    }
  keep();
  const targets = [...runtime.chatPending.entries()].filter(
    ([, t]) => !paused.has(t.dockName),
  );
  if (targets.length === 0) return actions;
  recallMemory(runtime, fleetHome, now);

  const { terminals } = await client.call("terminal.list", {});
  const ops = createTerminalOps(client);
  const paths = supervisorPaths(fleetHome);

  for (const key of runtime.chatWaitSaid.keys())
    if (!runtime.chatPending.has(key)) runtime.chatWaitSaid.delete(key);
  // Once for each line and reason, not at every scan.
  const waits = (key: string, target: PendingChatTarget, why: string) => {
    const line = `chat nudges: the line for ${target.agent} in ${target.dockName} waits: ${why}`;
    if (runtime.chatWaitSaid.get(key) === line) return;
    runtime.chatWaitSaid.set(key, line);
    o.log?.(line);
  };
  const failed = (e: unknown) =>
    `typing into its terminal failed: ${e instanceof Error ? e.message : String(e)}`;

  for (const [key, target] of targets) {
    const lastChat = runtime.chatNudgedAt.get(key);
    const lastOwner = runtime.ownerNudgedAt.get(key);
    if (lastChat !== undefined && now - lastChat < throttleMs) continue;
    if (lastOwner !== undefined && now - lastOwner < throttleMs) continue;
    const live =
      findLiveTerminal(terminals, target.dockName, target.agent) ??
      findFirstMateTerminal(terminals, target.agent) ??
      findOrchestratorTerminal(terminals, target.agent);
    if (live === undefined) {
      waits(key, target, "no terminal was found for it");
      continue;
    }
    // The First Mate is busy nearly all the time (it supervises, and waits in a loop while Commanders run). A Claude
    // Code terminal takes typed input mid-turn and shows it as a new message, so the line is typed at once, busy or
    // not (task P8.SS1.SH1.T38: on the wake queue alone, which its stop hook hands over only at a turn's end, the
    // owner's line sat unanswered 10+ minutes). The wake queue is kept only for when the type fails.
    // The Orchestrator (decision D18) is as busy as a First Mate and takes a typed line the same way.
    if (
      (target.agent === FIRST_MATE_ROLE || target.agent === "orchestrator") &&
      agentState(live) !== "idle"
    ) {
      runtime.chatNudgedAt.set(key, now);
      const line = chatNudgeText(target);
      let detail: string;
      try {
        await ops.send(live.address, line, {
          guard: target.person ? "person" : "program",
        });
        detail = `typed to ${target.agent} (${target.why} message; it is busy)`;
      } catch (e) {
        // Held is no failed type: the line stays here, not on the wake queue.
        if (e instanceof HeldError || target.id === undefined) {
          waits(key, target, failed(e)); // no record id to name a wake by: retried next scan
          continue;
        }
        enqueueWake(wakeQueuePaths(fleetHome), {
          id: `chat-${target.id}`,
          ts: target.ts ?? isoNow,
          spacedock: target.dockName,
          actor: ADMIRAL,
          state: "message",
          line,
          reason: "chat-message",
        });
        detail = `queued a wake for ${target.agent} (${target.why} message; typing into its busy terminal failed)`;
      }
      runtime.chatPending.delete(key);
      keep();
      const act: SupervisorAction = {
        ts: isoNow,
        spacedock: target.dockName,
        agent: target.agent,
        kind: "chat_nudge",
        detail,
      };
      pushAction(runtime, act);
      actions.push(act);
      continue;
    }
    if (agentState(live) !== "idle") continue;
    runtime.chatNudgedAt.set(key, now);
    try {
      await ops.send(live.address, chatNudgeText(target), {
        ...sendNudgeOptions(live),
        guard: target.person ? "person" : "program",
      });
      runtime.chatPending.delete(key);
      // Kept at once: a watcher that ends now does not type the line again.
      keep();
      const act: SupervisorAction = {
        ts: isoNow,
        spacedock: target.dockName,
        agent: target.agent,
        kind: "chat_nudge",
        detail: `nudged ${target.agent} (${target.why} message)`,
      };
      pushAction(runtime, act);
      actions.push(act);
      await recordSupervisorLedger(
        target.dockPath,
        SUPERVISOR_NUDGE_KIND,
        target.agent,
        {
          kind: "chat_nudge",
          why: target.why,
          terminal: live.address,
        },
        fleetHome,
      );
    } catch (e) {
      // terminal busy or gone: the nudge stays queued for the next scan
      waits(key, target, failed(e));
    }
  }
  keep();

  if (actions.length > 0) {
    writeSupervisorState(paths, {
      updated: isoNow,
      status: runtime.status,
      actions: runtime.actions,
    });
  }
  return actions;
}
