// `fleetctl watch` (plan task 48): one background process that subscribes to herdr-core
// events and follows the ledger of every registered spacedock, resuming from a saved
// position. State lives in `<fleet home>/watcher/`:
//   watch.pid       the single-instance lock: JSON {pid, token, started}; its mtime is the
//                   heartbeat. A holder whose process is gone, or whose heartbeat is older
//                   than BUSY_MS, no longer holds it. Taking it runs under the ledger's own
//                   lock helper, so two starts at once cannot both win.
//   position.json   for each ledger, the byte offset just past the last record handled.
//   records.jsonl   each handled ledger record, {spacedock, record}.
//   core-events.jsonl  each herdr-core change the watcher saw.
// A record is handled (appended to records.jsonl) before its position is saved, so a stop at
// any moment, killed included, loses no record; only a kill between the two steps can repeat
// one. A ledger that shrank (restored from its mirror) is read again from the start.
// Standard library only.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, uptime } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { agentState } from "./adapters.ts";
import {
  ANSWER_EVERY_MS,
  type AnswerSeen,
  answerWakePass,
} from "./answer-wakes.ts";
import {
  autoUnblockPass,
  looksDoneLine,
  looksKey,
  realDeps,
  unprovenLine,
} from "./auto-unblock.ts";
import {
  autocommitAfterMs,
  BERTH_PUSH_EVERY_MS,
  berthPushPass,
  type DirtyTracker,
} from "./berth-push.ts";
import {
  describeNeeds,
  ensureBaseline,
  firstMateIsHere,
  firstMateIsRemote,
  setBaseline,
  sweepEveryMs,
  sweepPass,
  watchedState,
} from "./change-check.ts";
import { loadCharter } from "./charter.ts";
import { scanAllSpacedockStrays } from "./clones.ts";
import { dropTemporaryProjects } from "./commission.ts";
import {
  createDirectorRuntime,
  DIRECTOR_EVERY_MS,
  type DirectorRuntime,
  passLines,
  runDirectorPass,
} from "./director.ts";
import {
  answerOf,
  type DirectorAnswer,
  passAsked,
  writeAnswer,
} from "./director-now.ts";
import { workerOps } from "./director-workers.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import { startFeeds } from "./feeds.ts";
import { ORCHESTRATOR_BACK } from "./orchestrator.ts";
import {
  type BackDeps,
  bringFirstMateBack,
  FIRST_MATE_EVERY_MS,
} from "./first-mate-back.ts";
import {
  getFleetHome,
  isTemporaryProject,
  listSpacedocks,
  thisSector,
} from "./fleet-home.ts";
import { FLEET_MAIN_EVERY_MS, syncFleetMain } from "./fleet-main-ref.ts";
import { createNewsRuntime, NEWS_EVERY_MS, newsPass } from "./fleet-news.ts";
import {
  containerSelf,
  look,
  PRESENCE_EVERY_MS,
  readPresence,
  worthWriting,
  writePresence,
} from "./fleet-presence.ts";
import {
  emptyRoster,
  localAddresses,
  readRoster,
  selfCore,
  syncFleet,
  writeRoster,
} from "./fleet-roster.ts";
import { createHcClient, type HcClient, HcError } from "./herdr/client.ts";
import { subscribeEvents } from "./herdr/events.ts";
import { readPaint } from "./herdr/paint.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { type ConnectOptions, connectHc } from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import {
  asleepOf,
  openMessages,
  type SleepPassOptions,
  type SleepSpacedock,
  sleepAfterMs,
  sleepPass,
  wakeTask,
} from "./idle-sleep.ts";
import {
  commanderAmong,
  hasOpenMessage,
  type InboxTracker,
  inboxPass,
  inboxTasks,
  newInboxTracker,
  readReceipts,
  typedFor,
} from "./inbox.ts";
import {
  type CarryCall,
  type CarryRuntime,
  carriedTasks,
  carryStep,
  fleetCall,
  newCarryRuntime,
} from "./inbox-carry.ts";
import { tellUnread } from "./inbox-unread.ts";
import { keepBrand } from "./insignia-cli.ts";
import { kernelTick } from "./kernel-watch.ts";
import { landPass } from "./land.ts";
import { lookAtWorker } from "./land-worker.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  parseLedgerLine,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import { lessonsWakeBlock } from "./lesson-wake.ts";
import type { FeedOptions } from "./livestore-feed.ts";
import { GUARD_EVERY_MS, guardLiveStore } from "./livestore-guard.ts";
import { feedUser, SECRET_FEED, storeNow, tcpUrl } from "./livestore-health.ts";
import { BUCKETS, nameToken } from "./livestore-keys.ts";
import { connectNats, kvDelete, streamSubjects } from "./livestore-nats.ts";
import { type LoopPassDeps, loopPass, realLoopDeps } from "./loops.ts";
import {
  type MacSecurityState,
  macSecurityTick,
} from "./mac-security-watch.ts";
import {
  type Answer,
  readServices,
  SERVICES_EVERY_MS,
  SERVICES_FIRST_MS,
  type WatchMemory,
  watchLines,
} from "./mac-services.ts";
import { memoryTick } from "./memory-remote-cli.ts";
import { ORIGIN_READ_EVERY_MS, readOrigin } from "./origin-read.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  HOME_PULL_EVERY_MS,
  HOME_PULL_WATCHER_TIMEOUT_MS,
  type HomePullResult,
  pullFromHome,
} from "./plan-home.ts";
import { readPlan } from "./plan-store.ts";
import {
  syncTaskVerifications,
  VERIFY_KIND,
  verifySpacedock,
} from "./pr-verify.ts";
import { processAlive, processEnd, processTreeEnd } from "./proc.ts";
import { retryProposalWakes } from "./project-new-plan.ts";
import { probeAll, recordProviderHealth } from "./providers.ts";
import {
  heldByLevels,
  QUESTION_EVERY_MS,
  type QuestionRuntime,
  questionTick,
} from "./question-wakes.ts";
import {
  DEFAULT_QUOTA_SCAN_MS,
  isCommanderQuotaHeld,
  quotaContinuePass,
} from "./quota-continue.ts";
import { listRepoSync, syncName } from "./repo-sync.ts";
import { runRepoSync } from "./repo-sync-cli.ts";
import { readSecret } from "./secret-store.ts";
import { REPORT_KIND } from "./report.ts";
import { reportedElsewhere } from "./reported-elsewhere.ts";
import { type AskRetro, retroPass } from "./retro.ts";
import { EPIC_EVERY_MS, epicWakePass } from "./retro-epic.ts";
import { routeCheckPass } from "./route-watch.ts";
import { replicateLines, replicateSecrets } from "./secret-sync.ts";
import { execSender } from "./sector-members.ts";
import { selfCommand } from "./self-command.ts";
import { localServices } from "./services.ts";
import { postToOwner } from "./services-cli.ts";
import { resumeExpiredShips } from "./shield.ts";
import {
  DEFAULT_STALE_MS,
  DEFAULT_STALE_SCAN_MS,
  type StaleTracker,
  scanStale,
  staleAgainMs,
  taskIsDone,
} from "./stale.ts";
import {
  type CoreView,
  STANDING_DELIVER_MS,
  STANDING_EVERY_MS,
  type StandingSeen,
  standingDeliveryTick,
  standingTick,
} from "./standing-orchestrators.ts";
import {
  createStandstillRuntime,
  noteMove,
  STANDSTILL_EVERY_MS,
  standstillPass,
} from "./standstill-alarm.ts";
import {
  CHAT_POLL_MS,
  createSupervisorRuntime,
  flushOwnerNudges,
  hasDueOwnerNudges,
  hasPendingChatMessages,
  NUDGE_POLL_MS,
  NUDGE_WAIT_MS,
  readHandoffText,
  runSupervisorPass,
  SUPERVISOR_EVERY_MS,
  SUPERVISOR_INITIAL_DELAY_MS,
  type SupervisorPassOptions,
  type SupervisorRuntime,
  type SupervisorThresholds,
  scanChatNudges,
} from "./supervisor.ts";
import { withMissing } from "./task-ready.ts";
import { REPEAT_EVERY_MS, repeatTick } from "./template-repeats.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { writeTokenRecords } from "./token-ledger.ts";
import {
  createUnhandledRuntime,
  UNHANDLED_EVERY_MS,
  unhandledPass,
} from "./unhandled-work.ts";
import { getVersion } from "./version.ts";
import { monitorSpacedock } from "./vice-admiral.ts";
import { noteWakes, wakesWaiting, whyWaiting } from "./wake-late.ts";
import {
  type DeliveryResult,
  deliverWakes,
  deliveryDue,
  enqueueWake,
  giveBackClaims,
  type IdleTracker,
  pendingCount,
  wakeFromRecord,
  wakeQueuePaths,
} from "./wake-queue.ts";
import { createWakeGate } from "./wake-told.ts";
import {
  BEAT_EVERY_MS,
  clearStopping,
  endOutage,
  markBeat,
  markEnded,
  markStopping,
  memoryMb,
  type Outage,
  outageWake,
  recordEnd,
  silentEnd,
  type WatcherEnd,
  wasStopping,
} from "./watch-outage.ts";

const PLAT = { platform: process.platform as Platform };
/**
 * How long a watcher whose process is there may go without a heartbeat before another may take its place. It was 30 s:
 * on 25 Dec 2026 the Mac's was 36 s in one pass and the timer's `--ensure` started a second beside it (task
 * P30.SS1.SH1.T44). One whose process is gone holds nothing from that moment.
 */
export const BUSY_MS = 3 * 60_000;
/** The heartbeat goes on by itself while a pass waits, but not past this: a loop that hangs must be found. */
const HUNG_MS = 5 * 60_000;
/** How often the Vice Admiral check (the only one that reads git) runs: about once a minute. */
export const MONITOR_EVERY_MS = 60_000;
/** How often the watcher runs each spacedock's listed repos (`[[repo_sync]]`, P22.SS3.SH1.T2). */
export const REPO_SYNC_EVERY_MS = 10 * 60_000;
/** When each spacedock's listed repos were last synced by the watcher. */
const lastRepoSync = new Map<string, number>();
export const TOKENS_EVERY_MS = 60_000;
/** How often registered spacedocks are scanned for stray clones (reads disk only, no git starts). */
export const CLONE_SCAN_EVERY_MS = 5 * 60_000;
/** How often the fleet's member list is shared with every reachable machine (task P2.SS1.SH1.T65). */
export const ROSTER_SYNC_EVERY_MS = 5 * 60_000;
/** How often the watcher checks Herdr still shows FleetCommand's name and insignia (task P4.SS1.SH1.T2). */
export const BRAND_EVERY_MS = 2 * 60_000;

export interface WatcherPaths {
  dir: string;
  pid: string;
  position: string;
  records: string;
  coreEvents: string;
}

export function watcherPaths(fleetHome: string): WatcherPaths {
  const dir = joinPath(PLAT, fleetHome, "watcher");
  const f = (n: string) => joinPath(PLAT, dir, n);
  return {
    dir,
    pid: f("watch.pid"),
    position: f("position.json"),
    records: f("records.jsonl"),
    coreEvents: f("core-events.jsonl"),
  };
}

// ---------------------------------------------------------------------------
// Single-instance lock

export interface PidBody {
  pid: number;
  token: string;
  started: string;
  /** The build (`getVersion()`) of the code this watcher runs; absent in a lock an older build wrote. */
  build?: string;
}

function readPid(file: string): PidBody | undefined {
  try {
    const b = JSON.parse(readFileSync(file, "utf8")) as PidBody;
    return typeof b.pid === "number" && typeof b.token === "string"
      ? b
      : undefined;
  } catch {
    return undefined;
  }
}

/** The running watcher, or undefined when none holds the lock. */
export function runningWatcher(paths: WatcherPaths): PidBody | undefined {
  const b = readPid(paths.pid);
  if (b === undefined) return undefined;
  const beat = lastBeat(paths);
  // A heartbeat from before the machine was started is another process's pid by now.
  const fresh =
    beat !== undefined &&
    Date.now() - beat < BUSY_MS &&
    beat > Date.now() - uptime() * 1000;
  return fresh && processAlive(b.pid) ? b : undefined;
}

/**
 * Take the lock; returns its token, or the holder when another watcher runs. `outage`: how long none ran before,
 * when that is worth telling (task P30.SS1.SH1.T38). A stop given by hand ends here: this watcher was started.
 */
export async function acquireWatcher(
  paths: WatcherPaths,
): Promise<{ token: string; outage?: Outage } | { heldBy: PidBody }> {
  mkdirSync(paths.dir, { recursive: true });
  return withLedgerLock(paths.pid, {}, () => {
    const holder = runningWatcher(paths);
    if (holder !== undefined) return { heldBy: holder };
    const beat = lastBeat(paths);
    const left = beat === undefined ? undefined : readPid(paths.pid);
    const now = Date.now();
    const booted = now - uptime() * 1000;
    const there =
      left !== undefined && Number(beat) > booted && processAlive(left.pid);
    // A stop by fleetctl that has not put the end on record yet: this watcher does it (task P30.SS1.SH1.T58).
    const asked =
      left !== undefined &&
      beat !== undefined &&
      !there &&
      wasStopping(paths.dir, left.token, beat);
    clearStopping(paths.dir);
    if (left !== undefined && beat !== undefined)
      recordEnd(paths.dir, {
        ...silentEnd(paths.dir, left, beat, there, now, booted),
        ...(asked ? FORCED_END : {}),
      });
    if (asked) markEnded(paths.dir, beat);
    const outage = endOutage(
      paths.dir,
      asked ? undefined : beat,
      now,
      booted,
      there,
    );
    const token = randomUUID();
    const body: PidBody = {
      pid: process.pid,
      token,
      started: new Date().toISOString(),
      build: getVersion(),
    };
    refuseRealWrite(paths.pid, "the real fleet home");
    writeFileSync(paths.pid, JSON.stringify(body));
    return { token, ...(outage === undefined ? {} : { outage }) };
  });
}

/** The time (ms) of the heartbeat in the lock file, held or left behind; undefined when there is none. */
function lastBeat(paths: WatcherPaths): number | undefined {
  try {
    return statSync(paths.pid).mtimeMs;
  } catch {
    return undefined;
  }
}

function ownsLock(paths: WatcherPaths, token: string): boolean {
  return readPid(paths.pid)?.token === token;
}

/** The end of a watcher that `stopWatcher` ended by force. */
const FORCED_END: Pick<WatcherEnd, "by" | "why"> = {
  by: "fleetctl watch stop",
  why: "stopped or restarted with fleetctl; it was ended by force, for it did not end when asked",
};

/** Give the lock back and put the end on record; `failed`: it ended on an error. */
function releaseWatcher(
  paths: WatcherPaths,
  token: string,
  end: Pick<WatcherEnd, "by" | "why" | "memoryMb"> & { failed?: boolean },
): void {
  const b = readPid(paths.pid);
  const { failed, ...rest } = end;
  const holds = b?.token === token;
  if (!holds && end.by !== "itself") return;
  recordEnd(paths.dir, {
    at: new Date().toISOString(),
    pid: holds ? b.pid : process.pid,
    ...(holds
      ? {
          started: b.started,
          ...(b.build === undefined ? {} : { build: b.build }),
        }
      : {}),
    ...rest,
  });
  if (!holds) return;
  try {
    markEnded(paths.dir, Date.now(), failed);
    unlinkSync(paths.pid);
  } catch {
    // already gone
  }
}

/**
 * Put on record that this process's watcher ends on an error nothing caught, and give its lock back, so the next one
 * starts at once and the reason is known. For the program's own last handler (src/watch-cli.ts).
 */
export function endOnError(fleetHome: string, e: unknown): void {
  const paths = watcherPaths(fleetHome);
  const b = readPid(paths.pid);
  if (b?.pid !== process.pid) return;
  const said = e instanceof Error ? (e.stack ?? e.message) : String(e);
  releaseWatcher(paths, b.token, {
    by: "itself",
    why: `an error nothing caught: ${said.split("\n").slice(0, 4).join(" ").slice(0, 600)}`,
    memoryMb: memoryMb(),
    failed: true,
  });
}

// ---------------------------------------------------------------------------
// Saved position

type Positions = Record<string, number>;

export function readPositions(file: string): Positions {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Positions = {};
    for (const [k, n] of Object.entries(v as Record<string, unknown>))
      if (typeof n === "number" && n >= 0) out[k] = n;
    return out;
  } catch {
    return {};
  }
}

function writePositions(file: string, p: Positions): void {
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(p, null, 1));
  renameSync(tmp, file);
}

function readFrom(file: string, offset: number, size: number): Buffer {
  const buf = Buffer.alloc(size - offset);
  const fd = openSync(file, "r");
  try {
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// The watcher

export interface WatchOptions {
  fleetHome?: string;
  /** How often the ledgers are read. Default 500 ms. */
  pollMs?: number;
  /** How often the lock's heartbeat is renewed, also while a pass waits. Default 2 s. */
  beatMs?: number;
  /** How often beat.json is written. Default BEAT_EVERY_MS. */
  showBeatMs?: number;
  /** Called for each ledger record handled, before its position is saved. */
  onRecord?: (spacedock: string, record: LedgerRecord) => void;
  /** Raise a notification for a blocked Commander or an opened decision (plan task 94); default none. */
  alerts?: (spacedock: string, record: LedgerRecord) => void;
  /** Called with a line of progress; default none. */
  log?: (line: string) => void;
  /** How to reach the core for events; `null` follows the ledgers only. */
  connect?: ConnectOptions | null;
  /** Wait between attempts to reach the core. Default 3000 ms. */
  coreRetryMs?: number;
  /** How long the First Mate must be idle before queued wakes are sent to it. Default 60 s. */
  wakeIdleMs?: number;
  /** How long a working Commander's screen may stay unchanged before one wake. Default 10 min. */
  staleMs?: number;
  /** Called at the end of every pass of the loop; lets a test wait for passes, not for time. */
  onPass?: () => void;
  /** How often the Commanders' screens are read. Default 30 s. */
  staleScanMs?: number;
  /** How often open pull requests are verified on both machines; `null` never. Default 60 s. */
  verifyMs?: number | null;
  /**
   * How often the landing queues are run and overdue landings wake the First Mate (task
   * P2.SS1.SH1.T57); null turns it off. Default 60 s. Off while FLEETCTL_NO_AUTOLAND=1.
   */
  landMs?: number | null;
  /** How often the Vice Admiral monitors run (no model); `null` never. Default 60 s (MONITOR_EVERY_MS). */
  monitorMs?: number | null;
  /**
   * How often each spacedock's sessions are read for new turns and `usage.tokens` records written
   * (task P20.SS2.SH1.T1); `null` never. Default 60 s (TOKENS_EVERY_MS). Off while FLEETCTL_NO_TOKENS=1.
   */
  tokensMs?: number | null;
  /**
   * How often the fleet's member list is applied here and shared with every reachable machine, so a
   * machine that was offline catches up (task P2.SS1.SH1.T65); `null` never. Default 5 min
   * (ROSTER_SYNC_EVERY_MS). Off while FLEETCTL_NO_ROSTER_SYNC=1.
   */
  rosterMs?: number | null;
  /**
   * How often this core's connections are looked at, for "not heard from since" and the announcement of a machine that is
   * back (task P30.SS1.SH1.T37, src/fleet-presence.ts); `null` never. Default 10 s (PRESENCE_EVERY_MS).
   */
  presenceMs?: number | null;
  /** How often registered spacedocks are scanned for stray clones (no git starts); `null` never. Default 5 min (CLONE_SCAN_EVERY_MS). */
  clonesMs?: number | null;
  /** How often the inference providers are checked and a change written to provider-health.jsonl; `null` never. Default 60 s. */
  providerMs?: number | null;
  /** How often StarFleet Command is checked and its Ships held or resumed (no model); `null` never. Default 10 s. */
  routeMs?: number | null;
  /** How often waiting Memory Alpha entries are sent and the scheduled backup is checked; `null` never. Default 5 min. */
  memoryMs?: number | null;
  /** How often the Windows kernel handle and pool sizes are sampled (no process starts); `null` never. Default 60 s. */
  kernelMs?: number | null;
  /** How often the Mac's `security` service is probed, and the owner told when it stops answering (task P10.SS1.SH1.T117); `null` never. Mac only. Default 5 min. */
  macSecurityMs?: number | null;
  /**
   * How often the live store's container is looked at and, when it is down and `fleetctl livestore down` was not given,
   * started again (task P30.SS1.SH1.T54, src/livestore-guard.ts); `null` never. Only on the Mac, in a fleet home where
   * `fleetctl livestore up` has run. Default 15 s (GUARD_EVERY_MS).
   */
  liveStoreMs?: number | null;
  /** The container it looks at; a test names its own. Default: the live store's. */
  liveStoreContainer?: string;
  /**
   * How often Herdr's name and icon are checked and, when a Herdr update put its own back, applied
   * again with Herdr open (task P4.SS1.SH1.T2); `null` never. Default 2 min (BRAND_EVERY_MS). Off
   * while FLEETCTL_NO_ICON=1.
   */
  brandMs?: number | null;
  /**
   * The Mac's services (task P10.SS1.SH1.T116, src/mac-services.ts): checked first this long after the watcher
   * starts (at login), then every SERVICES_EVERY_MS; what is down is posted to the owner's team chat. `null`
   * never. Only on a Mac with `<fleet home>/mac-services.json`. Default 5 min (SERVICES_FIRST_MS).
   */
  servicesMs?: number | null;
  /**
   * How often the Mac keeps `refs/fleet/main` at origin's main in its FleetCommand checkout, which is what the Linux
   * containers' keepers install (task P10.SS1.SH1.T216, src/fleet-main-ref.ts). `null` never. Only on a Mac.
   */
  fleetMainMs?: number | null;
  /**
   * How often the standing order runs on every spacedock: fallback decisions answered, their workers steered,
   * ready Tasks queued for the First Mate (task P10.SS1.SH1.T74); `null` never. Default 30 s.
   */
  unblockMs?: number | null;
  /**
   * The live store feed (P26.SS2.SH1.T2): ledger records, plan changes and machine state put into the store
   * from where they were. Runs only on a machine that joined (`fleetctl livestore join`); `null` never.
   */
  liveFeed?: Partial<FeedOptions> | null;
  /** Tests: the stores' password for the feeds' thread, in place of the ones in the secret store. */
  feedPassword?: string;
  /**
   * The delta sync (task P30.SS1.SH1.T15): this machine's full copy, kept in step with the master. Runs only on a machine
   * that joined (`fleetctl delta join`); `null` never.
   */
  deltaSync?: null;
  /** How often the charters' `[[loops]]` are checked and the due ones run (task P19.SS1.SH1.T1); `null` never. Default 60 s. Tests pass `loopDeps`. */
  loopsMs?: number | null;
  loopDeps?: LoopPassDeps;
  /**
   * How often every spacedock's answered decisions are read and each answer the owner gave wakes the First Mate
   * with the decision id, the project and his words (task P10.SS1.SH1.T129, src/answer-wakes.ts); `null` never.
   * Default 5 s (ANSWER_EVERY_MS).
   */
  answerMs?: number | null;
  /**
   * How often the steering inboxes are looked at: an accepted message is typed into its Commander
   * once it is idle, and a delivered one is completed (task P18.SS1.SH1.T1); `null` never. Default 5 s.
   */
  inboxMs?: number | null;
  /** How another machine's inbox is reached (task P30.SS1.SH1.T85); tests pass a stand-in. */
  carry?: CarryCall;
  /**
   * How long a Commander may stay idle (nothing queued, native session ready) before its terminal is closed and it
   * is asleep (task P16.SS2.SH1.T1, src/idle-sleep.ts); `null` never. Default: the fleet setting
   * `sleep_after_minutes` (30 when unset, 0 off), read again each minute. The pass runs every minute (`sleepScanMs`).
   */
  sleepAfterMs?: number | null;
  /** How often the sleep pass runs. Default 60 s. */
  sleepScanMs?: number;
  /** Overrides for the sleep pass (tests): the preflight's machine and program runner, the clock, the close. */
  sleepDeps?: Partial<Omit<SleepPassOptions, "afterMs">>;
  /** Wakes an asleep Task for its inbox; default `wakeTask` (tests pass a fake). */
  wake?: typeof wakeTask;
  /**
   * How often each project's plan is refreshed from the plan home on a machine that is not the home (task
   * P10.SS1.SH1.T97); `null` never. Default 60 s (HOME_PULL_EVERY_MS). Off in tests (FLEETCTL_NO_SHARED_PLAN).
   */
  homePullMs?: number | null;
  /** The pull itself; tests pass a stand-in. Default: pullFromHome (src/plan-home.ts). */
  homePull?: (root: string) => Promise<HomePullResult>;
  /** How often held Ships are checked for budget window resets (no model); `null` never. Default 30 s. */
  budgetCheckMs?: number | null;
  /** How often Claude Code and Antigravity Commander screens are checked for usage-limit holds and resets; `null` never. Default 30 s. */
  quotaCheckMs?: number | null;
  /** How often moved `fleet/cmd/*` branches are pushed to origin and berths checked for uncommitted work (P8.SS1.SH1.T67); `null` never. Default 5 min. */
  berthPushMs?: number | null;
  /** How long a berth may hold uncommitted changes before its Commander is told to commit. Default 30 min. */
  uncommittedWarnMs?: number;
  /** Idle time before a Commander's leftover work is committed for it (P22.SS3.SH1.T1); `null` off. Default: the fleet setting `autocommit_after_minutes` (30). */
  autocommitAfterMs?: number | null;
  /** How often the supervisor rules run (restart, nudges, stuck check); `null` never. Default 30 s. */
  supervisorMs?: number | null;
  /** How often a First Mate whose program was lost is looked for and started again (task P30.SS1.SH1.T95); `null` never. Default 5 s. */
  firstMateMs?: number | null;
  /** Its program and session files (tests). */
  firstMateDeps?: BackDeps;
  /** Delay before the first supervisor pass. Default 8 s (or `supervisorMs` when shorter). */
  supervisorInitialDelayMs?: number;
  /** How often queued owner task-change nudges are checked; `null` never. Default 2.5 s. */
  nudgePollMs?: number | null;
  /** How long owner task-change nudges wait before flushing. Default 5 s. */
  nudgeWaitMs?: number;
  /** How often mailbox/chat nudges are checked; `null` never. Default 3 s. */
  chatPollMs?: number | null;
  /**
   * How often the timed sweep runs (task P15.SS1.SH1.T1, src/change-check.ts): it wakes the First Mate only when
   * something needs it that no wake has told, and otherwise appends `supervisor.sweep_skipped`. `null` never. Default:
   * the fleet setting `supervisor_sweep_minutes` (30 when unset, 0 off), read again each minute.
   */
  sweepMs?: number | null;
  /** The terminals the sweep reads Commander states from; tests pass a stand-in. Default: the core's terminal.list. */
  sweepTerminals?: () => Promise<readonly Terminal[]>;
  /** Threshold and resolver overrides for supervisor rules (mainly for tests). */
  supervisor?: Partial<SupervisorThresholds>;
  supervisorDeps?: Pick<
    SupervisorPassOptions,
    "getProviderLeftPct" | "resolveShipClass" | "restartLaunch" | "resumeLaunch"
  >;
  /**
   * How often the Director starts ready Tasks within the charter's `[director]` caps (task P10.SS1.SH1.T165,
   * src/director.ts); `null` never. Default 60 s. It runs only on the First Mate's machine.
   */
  directorMs?: number | null;
  /**
   * How often the orchestrators each plan needs are compared with those that run, and the level above is woken for a
   * difference (task P28.SS3.SH1.T2, src/standing-orchestrators.ts); `null` never. Default 30 s. It starts no agent.
   */
  standingMs?: number | null;
  /**
   * How often the level that holds a question is looked for and woken (task P28.SS5.SH1.T1, src/question-wakes.ts);
   * `null` never, and then every needs-decision report wakes the First Mate. Default 5 s.
   */
  questionMs?: number | null;
  /**
   * How often finished work that nobody handled is looked for, told and raised (task P30.SS2.SH5.T1,
   * src/unhandled-work.ts); `null` never. Default 5 s. Its times are the fleet settings `unhandled_tell_minutes` and
   * `unhandled_raise_minutes`.
   */
  unhandledMs?: number | null;
  /**
   * How often the team chat is told what is going on (task P30.SS2.SH5.T7, src/fleet-news.ts); `null` never. Default
   * 10 s. The fleet setting `team_news` turns it off. It wakes no agent.
   */
  newsMs?: number | null;
  /**
   * How often it is looked whether ordered work stands still (task P32.SS1.SH2.T1, src/standstill-alarm.ts); `null`
   * never. Default 30 s. How long is the fleet setting `standstill_minutes`.
   */
  standstillMs?: number | null;
  /**
   * How often accepted Tasks are counted by kind and a template is proposed for work that repeats (task P29.SS3.SH1.T1,
   * src/template-repeats.ts); `null` never. Default 60 s. It starts no agent.
   */
  repeatMs?: number | null;
  /**
   * How often a finished agent's owed retro is looked for and made, one at a time (task P29.SS3.SH1.T2,
   * src/retro.ts); `null` never. Default 10 s. Off while FLEETCTL_NO_RETRO=1.
   */
  retroMs?: number | null;
  /**
   * How often a Planet just finished is looked for, so its Admiral is woken once for the epic retro (task
   * P29.SS3.SH1.T3, src/retro-epic.ts); `null` never. Default 30 s. Off while FLEETCTL_NO_RETRO=1.
   */
  epicMs?: number | null;
  /** The retro's model call; tests pass a stand-in. */
  retroAsk?: AskRetro;
  /** What that pass compares with; tests pass a stand-in. Default: the core's terminal.list. */
  standingCore?: () => Promise<CoreView>;
  signal?: AbortSignal;
}

export type WatchResult = { ok: true } | { ok: false; heldBy: number };

/** This machine's part of the live store, as the sweep of temporary projects needs it. */
export interface SweptStore {
  machine: string;
  /** The keys of this machine in a bucket. */
  keys(bucket: string): Promise<string[]>;
  delete(bucket: string, key: string): Promise<void>;
  close(): void;
}

/** How often the watcher looks for temporary projects that the live store or its own files still hold. */
const TEMP_SWEEP_EVERY_MS = 60_000;

/** The live store this machine joined, or null when it joined none. */
async function sweptStore(
  fleetHome: string,
  o: Partial<FeedOptions> = {},
): Promise<SweptStore | null> {
  const joined = storeNow(fleetHome);
  if (joined === null) return null;
  const pass = await (o.password?.() ??
    readSecret(SECRET_FEED, o.secrets ?? {}));
  const c = await (o.connect ?? connectNats)(tcpUrl(joined), {
    user: feedUser(joined.machine),
    pass,
  });
  const machine = nameToken(joined.machine);
  return {
    machine,
    keys: async (bucket) => {
      const prefix = `$KV.${bucket}.`;
      const stream = `KV_${bucket}`;
      const found = await Promise.all(
        [machine, `${machine}.>`].map((f) =>
          streamSubjects(c, stream, `${prefix}${f}`),
        ),
      );
      return found.flat().map((s) => s.slice(prefix.length));
    },
    delete: async (bucket, key) => {
      await kvDelete(c, bucket, key);
    },
    close: () => c.close(),
  };
}

function readObject(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Takes every temporary project out of the registry, the live store and the files that name it (task P30.SS2.SH5.T16);
 * its folder stays. A store that does not answer throws, and the files keep their traces for the next pass.
 */
export async function sweepTemporaryProjects(o: {
  fleetHome: string;
  tempRoots?: string[];
  /** The live store, or null when this machine has none. */
  open: () => Promise<SweptStore | null>;
  log?: (line: string) => void;
}): Promise<void> {
  const temporary = (path: string) =>
    isTemporaryProject(path, o.fleetHome, o.tempRoots);
  for (const e of dropTemporaryProjects(o.fleetHome, o.tempRoots))
    o.log?.(`temporary project taken out of the list: ${e.name} (${e.path})`);

  const live = join(o.fleetHome, "live-store");
  const files = [
    join(live, "plan-hashes.json"),
    join(live, "positions.json"),
    watcherPaths(o.fleetHome).position,
    join(o.fleetHome, "strays.json"),
  ];
  const traced = files.map((file) => Object.keys(readObject(file)));
  if (!traced.flat().some(temporary)) return;

  // The names the store knows them by: in the keys the feed kept, else the folder's.
  const names = new Set<string>();
  const hashes = readObject(files[0] as string) as Record<
    string,
    { keys?: Record<string, string> }
  >;
  for (const path of traced.flat().filter(temporary)) {
    const root = path.replace(/[\\/]\.fleet[\\/]ledger[\\/][^\\/]+$/, "");
    const keys = Object.keys(hashes[path]?.keys ?? {});
    if (keys.length === 0) names.add(nameToken(basename(root)));
    for (const id of keys) {
      const name = id.split(".")[1];
      if (name !== undefined) names.add(name);
    }
  }
  // A real project of the same name keeps its values.
  for (const s of listSpacedocks({ fleetHome: o.fleetHome }))
    names.delete(nameToken(s.name));

  const store = names.size > 0 ? await o.open() : null;
  if (store !== null)
    try {
      for (const bucket of BUCKETS) {
        if (bucket === "log") continue; // a log is only ever added to
        for (const key of await store.keys(bucket)) {
          const [machine, name] = key.split(".");
          if (machine === store.machine && names.has(name ?? ""))
            await store.delete(bucket, key);
        }
      }
    } finally {
      store.close();
    }

  for (const file of files) {
    // Read again: the feed and the ledger pass write these while the store is asked.
    const had = readObject(file);
    const kept = Object.entries(had).filter(([path]) => !temporary(path));
    if (kept.length === Object.keys(had).length) continue;
    refuseRealWrite(file, "the real fleet home");
    writeFileSync(file, JSON.stringify(Object.fromEntries(kept), null, 2));
  }
}

/** One pass over every registered spacedock's ledger. Returns how many records were handled. */
export function pollLedgers(
  paths: WatcherPaths,
  o: Pick<WatchOptions, "fleetHome" | "onRecord" | "log"> & {
    onSpacedockRecord?: (spacedockPath: string, record: LedgerRecord) => void;
  },
): number {
  const positions = readPositions(paths.position);
  let handled = 0;
  for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
    const file = ledgerPath(s.path);
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      continue;
    }
    let offset = positions[file] ?? 0;
    if (size < offset) {
      o.log?.(`ledger ${file} shrank; reading it again from the start`);
      offset = 0;
    }
    if (size === offset) continue;
    const chunk = readFrom(file, offset, size);
    // Only whole lines: a record still being written is picked up next time.
    const end = chunk.lastIndexOf(0x0a) + 1;
    if (end === 0) continue;
    let at = 0;
    while (at < end) {
      const nl = chunk.indexOf(0x0a, at);
      const line = chunk.subarray(at, nl).toString("utf8");
      at = nl + 1;
      if (line.trim() !== "") {
        const r = parseLedgerLine(line);
        if (r.ok) {
          o.onRecord?.(s.name, r.record);
          o.onSpacedockRecord?.(s.path, r.record);
          handled += 1;
        } else o.log?.(`skipped an invalid line in ${file}: ${r.reason}`);
      }
      positions[file] = offset + at;
      writePositions(paths.position, positions);
    }
  }
  return handled;
}

async function followCore(
  paths: WatcherPaths,
  o: WatchOptions,
  signal: AbortSignal,
): Promise<void> {
  if (o.connect === null) return;
  while (!signal.aborted) {
    try {
      const gen = subscribeEvents({
        connect: () => connectHc(o.connect ?? undefined),
        signal,
      });
      for await (const item of gen) {
        refuseRealWrite(paths.coreEvents, "the real fleet home");
        appendFileSync(
          paths.coreEvents,
          `${JSON.stringify({ ts: new Date().toISOString(), item })}\n`,
        );
      }
    } catch (e) {
      o.log?.(
        `core events: ${e instanceof Error ? e.message : String(e)}; retrying`,
      );
      if (!(e instanceof HcError) && !(e instanceof Error)) throw e;
    }
    if (signal.aborted) return;
    await sleep(o.coreRetryMs ?? 3000, undefined, { signal }).catch(() => {});
  }
}

/** One delivery pass when wakes are queued; a core that cannot be reached leaves them queued. */
async function deliverQueued(
  wakes: ReturnType<typeof wakeQueuePaths>,
  o: WatchOptions,
  idle: IdleTracker,
): Promise<void> {
  const back = giveBackClaims(wakes);
  if (back > 0)
    o.log?.(`${back} wake(s) back in the queue: claimed and never sent`);
  if (pendingCount(wakes) === 0) idle.since = undefined;
  /** How many wait and why, for doctor and FleetView's bar; never stops a delivery. */
  const note = (r: DeliveryResult | Error): void => {
    try {
      const home = o.fleetHome ?? getFleetHome();
      noteWakes(home, wakesWaiting(home, whyWaiting(r)));
    } catch (e) {
      o.log?.(`wakes.json: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (o.connect === null) return;
  if (!deliveryDue(wakes, idle)) {
    note({ held: "nothing-queued" });
    return;
  }
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const r = await deliverWakes(client, wakes, {
      idle,
      closed: (dock, task) => taskIsDone(dock, task, homeOpt(o)),
      lessons: () => lessonsWakeBlock(homeOpt(o)),
      gate: createWakeGate(client, { ...homeOpt(o), log: o.log }),
      ...(o.wakeIdleMs === undefined ? {} : { idleMs: o.wakeIdleMs }),
    });
    note(r);
    if ("handed" in r)
      o.log?.(`handed ${r.handed} wake(s) to the First Mate's machine`);
    if ("delivered" in r) {
      o.log?.(`delivered ${r.delivered} wake(s)`);
      // The state at this wake, for the sweep's records and log. It marks nothing as told (task P15.SS1.SH1.T1).
      try {
        const { terminals } = await client.call("terminal.list", {});
        setBaseline(
          o.fleetHome ?? getFleetHome(),
          watchedState(
            listSpacedocks({ fleetHome: o.fleetHome }),
            terminals,
            wakes,
          ),
        );
      } catch (e) {
        o.log?.(
          `sweep baseline: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  } catch (e) {
    note(e instanceof Error ? e : new Error(String(e)));
    o.log?.(
      `wake delivery: ${e instanceof Error ? e.message : String(e)}; will retry`,
    );
  } finally {
    session?.close();
  }
}

const homeOpt = (o: WatchOptions): { fleetHome?: string } =>
  o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };

const INBOX_EVERY_MS = 5_000;

/** One pass over every registered spacedock's steering inboxes (receipts, idle-only delivery). */
export async function inboxDeliverPass(
  o: WatchOptions,
  tracker: InboxTracker,
  wakeTried: Map<string, number> = new Map(),
  carrying: CarryRuntime = newCarryRuntime(),
): Promise<void> {
  const work: { root: string; task: string; spacedock: string }[] = [];
  for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
    let tasks: string[];
    let receipts: ReturnType<typeof readReceipts>;
    try {
      tasks = inboxTasks(s.path);
      if (tasks.length === 0) continue;
      // Read once for all of them (task P30.SS1.SH1.T44): the Mac has 130 inboxes, looked at every 5 s.
      receipts = readReceipts(s.path);
    } catch {
      continue;
    }
    const away = carriedTasks(receipts);
    for (const task of tasks) {
      try {
        if (away.has(task) || hasOpenMessage(s.path, task, receipts)) {
          let name = s.name;
          try {
            name = spacedockNameOf(
              loadCharter(s.path).charter,
              s.path,
              process.platform as Platform,
            );
          } catch {
            // the registered name stands
          }
          work.push({ root: s.path, task, spacedock: name });
        }
      } catch (e) {
        o.log?.(
          `inbox ${s.name}/${task}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
  if (work.length === 0 || o.connect === null) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const ops = createTerminalOps(client);
    // Each project's plan is read at most once a pass, and only for a message whose agent is not in sight.
    const plans = new Map<string, ReturnType<typeof readPlan>>();
    const call =
      o.carry ??
      fleetCall({
        ...(o.connect === undefined ? {} : { connect: o.connect }),
        ...homeOpt(o),
      });
    for (const w of work) {
      const { terminals, machines } = await client.call("terminal.list", {
        labels: {
          [LABEL_TASK]: w.task,
          [LABEL_SPACEDOCK]: w.spacedock,
          [LABEL_ROLE]: "commander",
        },
      });
      const agent = commanderAmong(terminals);
      // An agent on another machine is given its messages by that machine's inbox (task P30.SS1.SH1.T85).
      carryStep(w, agent, machines ?? [], carrying, {
        call,
        plan: () => {
          if (!plans.has(w.root)) plans.set(w.root, readPlan(w.root));
          return plans.get(w.root);
        },
        ...(o.log === undefined ? {} : { log: o.log }),
      });
      // A message to an asleep Commander resumes it first (task P16.SS2.SH1.T1); the message is typed on a later
      // pass, once the woken Commander is idle.
      if (agent === undefined) await wakeForInbox(client, w, o, wakeTried);
      const r = await inboxPass(
        w.root,
        w.task,
        agent,
        async (address, text, guard) => {
          await ops.send(address, text, {
            ...(guard ? { if: "idle" as const } : {}),
            guard: typedFor(text),
          });
        },
        tracker,
        // A Commander at its prompt behind a background shell gets its messages (task P10.SS1.SH1.T162).
        {
          readScreen: async (address) => (await ops.read(address)).text,
          readPaint: (address) => readPaint(address, o.connect ?? {}),
        },
      );
      for (const n of await tellUnread(
        w.root,
        w.task,
        w.spacedock,
        agent,
        wakeQueuePaths(o.fleetHome ?? getFleetHome()),
      ))
        o.log?.(
          `${w.spacedock}/${w.task}: told the First Mate message ${n} is unread`,
        );
      for (const n of r.delivered)
        o.log?.(`${w.spacedock}/${w.task}: delivered message ${n}`);
      for (const n of r.completed)
        o.log?.(`${w.spacedock}/${w.task}: completed message ${n}`);
    }
  } catch (e) {
    o.log?.(`inbox: ${e instanceof Error ? e.message : String(e)}; will retry`);
  } finally {
    session?.close();
  }
}

/** How long a wake that failed waits before it is tried again. */
const WAKE_RETRY_MS = 60_000;

/** Wake an asleep Task that has open inbox messages and no live Commander (task P16.SS2.SH1.T1). */
async function wakeForInbox(
  client: Pick<HcClient, "call">,
  w: { root: string; task: string; spacedock: string },
  o: WatchOptions,
  tried: Map<string, number>,
): Promise<void> {
  const ledger = ledgerPath(w.root);
  if (!existsSync(ledger)) return;
  if (asleepOf(readLedger(ledger).records, w.task) === null) return;
  const key = `${w.root}|${w.task}`;
  const last = tried.get(key);
  if (last !== undefined && Date.now() - last < WAKE_RETRY_MS) return;
  tried.set(key, Date.now());
  const messages = openMessages(w.root, w.task);
  try {
    const fleetHome = o.fleetHome ?? getFleetHome();
    const r = await (o.wake ?? wakeTask)(client, w.root, w.task, messages, {
      fleetHome,
      handoff: (spacedock, task) => readHandoffText(fleetHome, spacedock, task),
    });
    tried.delete(key);
    o.log?.(
      `${w.spacedock}/${w.task}: woke from sleep (${r.how}) as ${r.address} for message${messages.length === 1 ? "" : "s"} ${messages.join(", ")}`,
    );
  } catch (e) {
    o.log?.(
      `${w.spacedock}/${w.task}: wake failed: ${e instanceof Error ? e.message : String(e)}; will retry`,
    );
  }
}

/** How often the sleep pass runs. */
const SLEEP_EVERY_MS = 60_000;

/** One sleep pass over every registered spacedock (task P16.SS2.SH1.T1). */
async function idleSleepPass(o: WatchOptions, afterMs: number): Promise<void> {
  if (o.connect === null) return;
  const docks: SleepSpacedock[] = [];
  for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
    try {
      const ledger = ledgerPath(s.path);
      if (!existsSync(ledger)) continue;
      docks.push({
        root: s.path,
        name: spacedockNameOf(
          loadCharter(s.path).charter,
          s.path,
          process.platform as Platform,
        ),
        records: readLedger(ledger).records,
      });
    } catch {
      // a spacedock without a charter or ledger has no Commanders to sleep
    }
  }
  if (docks.length === 0) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const fleetHome = o.fleetHome ?? getFleetHome();
    const slept = await sleepPass(client, docks, {
      afterMs,
      held: (addr) => isCommanderQuotaHeld(fleetHome, addr) !== undefined,
      // An agent with a run left in the background is not idle (task P30.SS1.SH1.T71).
      readScreen: async (address) =>
        (await createTerminalOps(client).read(address)).text,
      log: o.log,
      ...o.sleepDeps,
    });
    for (const s of slept)
      o.log?.(
        `${s.spacedock}/${s.task}: asleep after ${Math.round(s.idleMs / 60_000)} min idle (closed ${s.address}; session ${s.session} kept)`,
      );
  } catch (e) {
    o.log?.(`sleep: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/**
 * How long each Task's Commander has been idle, for the autocommit (P22.SS3.SH1.T1): 0 while it works, the time since
 * it went idle otherwise, null when it has no live terminal. Returns undefined (so nothing is committed) when the core
 * cannot be reached or the watcher has no core.
 */
async function commanderIdleLookup(
  o: WatchOptions,
  spacedockName: string,
): Promise<
  { lookup: (task: string) => number | null; close: () => void } | undefined
> {
  if (o.connect === null) return undefined;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const { terminals } = await client.call("terminal.list", {
      labels: { [LABEL_ROLE]: "commander" },
    });
    const now = Date.now();
    const idle = new Map<string, number>();
    for (const t of terminals) {
      if (t.state === "finished") continue;
      if (t.labels?.[LABEL_SPACEDOCK] !== spacedockName) continue;
      const task = t.labels?.[LABEL_TASK];
      if (typeof task !== "string" || task === "") continue;
      const since = t.status_ms ?? null;
      idle.set(
        task,
        agentState(t) === "idle" && since !== null
          ? Math.max(0, now - since)
          : 0,
      );
    }
    const s = session;
    return { lookup: (task) => idle.get(task) ?? null, close: () => s.close() };
  } catch {
    session?.close();
    return undefined;
  }
}

/** One screen scan for wedged Commanders and silent Fighters; a core that cannot be reached is tried next time. */
async function scanScreens(
  wakes: ReturnType<typeof wakeQueuePaths>,
  tracker: StaleTracker,
  o: WatchOptions,
): Promise<void> {
  if (o.connect === null) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const fleetHome = o.fleetHome ?? getFleetHome();
    const woken = await scanStale(client, tracker, wakes, {
      staleMs: o.staleMs ?? DEFAULT_STALE_MS,
      closed: (dock, task) => taskIsDone(dock, task, homeOpt(o)),
      ...homeOpt(o),
      held: (addr) => isCommanderQuotaHeld(fleetHome, addr) !== undefined,
      againMs: staleAgainMs(fleetHome),
      keptFile: joinPath(PLAT, fleetHome, "watcher", "quiet.json"),
    });
    if (woken.length > 0) o.log?.(`stale agent(s): ${woken.join(", ")}`);
  } catch (e) {
    o.log?.(`screen scan: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/** One quota-continue pass: hold Commanders showing usage-limit text and resume them at reset. */
async function quotaPass(o: WatchOptions): Promise<void> {
  if (o.connect === null) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const r = await quotaContinuePass(client, {
      fleetHome: o.fleetHome,
      closed: (dock, task) => taskIsDone(dock, task, homeOpt(o)),
      checkBudgetResets: false,
      log: o.log,
    });
    for (const h of r.held)
      o.log?.(
        `quota hold: ${h.task ?? h.terminal} (${h.ship_class}) resets ${h.resets_at}`,
      );
    for (const x of r.resumed)
      o.log?.(
        `quota resumed: ${x.task ?? x.terminal} (${x.reason}${x.messaged ? "" : ", already messaged"})`,
      );
  } catch (e) {
    o.log?.(`quota check: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/**
 * One look at which machines this core is connected to. A machine that came back is written into the member list and the
 * watcher's log; true asks for a sync now, so every machine has it. It wakes nobody.
 */
export async function presencePass(
  o: Pick<WatchOptions, "connect" | "fleetHome" | "log">,
): Promise<boolean> {
  if (o.connect === null) return false;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const self = await selfCore(client);
    if (self === null) return false;
    const { machines } = await client.call("machine.list", {});
    const roster = readRoster(o.fleetHome);
    const prev = readPresence(o.fleetHome);
    const { presence, returned } = look(prev, machines, {
      now: Date.now(),
      self,
      online: localAddresses().length > 0,
      hosted: containerSelf(roster, self.id),
      removed: new Set(
        roster.members.filter((m) => m.removed).map((m) => m.id),
      ),
    });
    // The return first: a watcher that ends between the two writes it again, and the merge keeps one.
    if (returned.length > 0)
      writeRoster({ ...emptyRoster(), returns: returned }, o.fleetHome);
    if (presence !== null && worthWriting(prev, presence))
      writePresence(presence, o.fleetHome);
    for (const r of returned)
      o.log?.(
        `members: ${r.name} is online again, away since ${new Date(r.heard_ms ?? r.since_ms).toISOString()}`,
      );
    return returned.length > 0;
  } catch (e) {
    o.log?.(`members: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  } finally {
    session?.close();
  }
}

/** One sync of the fleet's member list: applied here, then shared with every connected machine. */
async function rosterPass(o: WatchOptions): Promise<void> {
  if (o.connect === null) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const self = await selfCore(client);
    if (self === null) return;
    const s = await syncFleet(client, self, execSender(client), {
      fleetHome: o.fleetHome,
    });
    for (const l of [...s.done, ...s.failed]) o.log?.(`members: ${l}`);
    const secrets = await replicateSecrets(client, { fleetHome: o.fleetHome });
    for (const l of replicateLines(secrets)) o.log?.(l);
  } catch (e) {
    o.log?.(`members: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/** The terminals the core shows; none when there is no core to reach. */
async function coreTerminals(o: WatchOptions): Promise<readonly Terminal[]> {
  if (o.sweepTerminals !== undefined) return o.sweepTerminals();
  if (o.connect === null) return [];
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    return (await client.call("terminal.list", {})).terminals;
  } finally {
    session?.close();
  }
}

/**
 * One timed sweep (task P15.SS1.SH1.T1): wakes the First Mate only when something needs it that no wake has told.
 * A core that cannot be reached skips the sweep (Commander states unknown) rather than reporting them all gone.
 */
async function sweepOnce(
  wakes: ReturnType<typeof wakeQueuePaths>,
  everyMs: number,
  o: WatchOptions,
): Promise<void> {
  let terminals: readonly Terminal[];
  try {
    terminals = await coreTerminals(o);
  } catch (e) {
    o.log?.(
      `sweep: the core did not answer (${e instanceof Error ? e.message : String(e)}); trying at the next sweep`,
    );
    return;
  }
  if (!firstMateIsHere(terminals)) {
    // Nothing is marked as told, so on the First Mate's own machine the next sweep once it is back tells it.
    o.log?.(
      "sweep: no First Mate on this machine; the watcher beside it sweeps",
    );
    return;
  }
  const r = await sweepPass({
    fleetHome: o.fleetHome ?? getFleetHome(),
    spacedocks: listSpacedocks({ fleetHome: o.fleetHome }),
    terminals,
    wakes,
    everyMinutes: everyMs / 60_000,
    log: o.log,
  });
  o.log?.(
    r.woke
      ? `sweep: woke the First Mate (${describeNeeds(r.told)})`
      : `sweep: nothing new needs the First Mate${r.change === "" ? "" : ` (changed: ${r.change})`}; skipped (${r.skipped} skipped in all)`,
  );
}

/** One supervisor pass (auto-restart, task/ready/unblocked nudges, stuck check, leases). */
async function supervisePass(
  wakes: ReturnType<typeof wakeQueuePaths>,
  runtime: SupervisorRuntime,
  o: WatchOptions,
): Promise<void> {
  if (o.connect === null) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 10_000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const actions = await runSupervisorPass(client, runtime, {
      fleetHome: o.fleetHome,
      wakes,
      thresholds: o.supervisor,
      ...o.supervisorDeps,
      log: o.log,
    });
    for (const a of actions) o.log?.(`supervisor [${a.kind}]: ${a.detail}`);
  } catch (e) {
    o.log?.(`supervisor: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/** Starts this machine's First Mate again when its program was lost (task P30.SS1.SH1.T95). */
async function firstMatePass(dir: string, o: WatchOptions): Promise<void> {
  if (o.connect === null) return;
  // Long enough for a first message the core holds while the screen is still drawn.
  const session = await connectHc({ timeoutMs: 90_000, ...o.connect });
  try {
    const client = createHcClient(session);
    await client.hello();
    const r = await bringFirstMateBack(client, dir, o.firstMateDeps);
    if (r.did === "started")
      o.log?.(
        `first mate: started again as ${r.terminal.address}, ${r.how === "resume" ? `in its conversation ${r.session}` : "in a new conversation: none was found to go on with"}${r.warnings.map((w) => `; ${w}`).join("")}`,
      );
    else if (r.did !== "nothing")
      o.log?.(`first mate: not started again: ${r.why}`);
    // And the Orchestrator, also when its program ended by itself (task P30.SS2.SH1.T18).
    const top = await bringFirstMateBack(client, dir, {
      ...o.firstMateDeps,
      who: ORCHESTRATOR_BACK,
    });
    if (top.did === "started")
      o.log?.(`orchestrator: started again as ${top.terminal.address}`);
    else if (top.did !== "nothing")
      o.log?.(`orchestrator: not started again: ${top.why}`);
  } finally {
    session.close();
  }
}

/** The longest a start of the First Mate holds the alarm back. */
const MATE_START_MS = 4 * 60_000;

/**
 * Starts this machine's First Mate for the standstill alarm, as `fleetctl hq` does, but takes no window to the front.
 * Resolves with why it could not, or undefined.
 */
async function startFirstMate(o: WatchOptions): Promise<string | undefined> {
  if (o.connect === null) return "this watcher has no core to start it in";
  // `hq` works in the fleet home of this process: never start one for another.
  if (o.fleetHome !== undefined && o.fleetHome !== getFleetHome())
    return "this watcher runs for another fleet home";
  // Loaded here: it loads this module.
  const { runHqCommand } = await import("./hq.ts");
  const said: string[] = [];
  const run = runHqCommand(["--json"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    connectOptions: { timeoutMs: 90_000, ...o.connect },
    window: null,
    focus: () => undefined,
    watcher: async () => undefined,
    ...(o.firstMateDeps?.home === undefined
      ? {}
      : { home: o.firstMateDeps.home }),
    ...(o.firstMateDeps?.harness === undefined
      ? {}
      : { harness: o.firstMateDeps.harness, install: false as const }),
  }).then((code) =>
    code === 0
      ? // Its shell was left alone: a person's program runs in it.
        (JSON.parse(said[0] ?? "{}") as { left_alone?: string }).left_alone
      : said.join(" ") || "no reason was given",
  );
  return Promise.race([
    run,
    sleep(MATE_START_MS, "it did not start in time", { ref: false }),
  ]);
}

/**
 * One Director pass (task P10.SS1.SH1.T165): start ready Tasks within the charter's caps. Only the First
 * Mate's machine runs it, so two watchers never start the same Task.
 */
async function directorOnce(
  runtime: DirectorRuntime,
  o: WatchOptions,
  /** Somebody asked for this pass (`task authorize --now`, task P33.SS1.SH2.T2) and is told what it does. */
  answer?: (done: boolean, a: DirectorAnswer) => void,
): Promise<void> {
  if (o.connect === null) return;
  const r = await runDirectorPass(runtime, {
    fleetHome: o.fleetHome,
    log: o.log,
    ...workerOps(o.connect),
    ...(answer === undefined
      ? {}
      : { planned: (words) => answer(false, { words: [...words] }) }),
    list: async () => {
      const session = await connectHc({ timeoutMs: 10_000, ...o.connect });
      try {
        const client = createHcClient(session);
        await client.hello();
        const listed = await client.call("terminal.list", { all: true });
        if (firstMateIsRemote(listed.terminals)) throw new DirectorElsewhere();
        return { terminals: listed.terminals, machines: listed.machines ?? [] };
      } finally {
        session.close();
      }
    },
  }).catch((e) => {
    const elsewhere = e instanceof DirectorElsewhere;
    answer?.(true, {
      words: [],
      problem: elsewhere
        ? "the First Mate, and so the Director, runs on another machine"
        : `its pass failed: ${e instanceof Error ? e.message : String(e)}`,
    });
    if (elsewhere) return undefined;
    throw e;
  });
  if (r !== undefined) answer?.(true, answerOf(r));
  if (
    r !== undefined &&
    (r.started.length > 0 ||
      r.failed.length > 0 ||
      r.unblocked.length > 0 ||
      r.raised.length > 0)
  )
    for (const l of passLines(r, false)) o.log?.(`director: ${l}`);
}

class DirectorElsewhere extends Error {}

/** One owner task-change nudge flush pass; only connects to the core when nudges are due. */
async function ownerNudgePass(
  runtime: SupervisorRuntime,
  o: WatchOptions,
): Promise<void> {
  if (o.connect === null) return;
  const waitMs = o.nudgeWaitMs ?? o.supervisor?.nudgeWaitMs ?? NUDGE_WAIT_MS;
  if (!hasDueOwnerNudges(o.fleetHome, Date.now(), waitMs)) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const actions = await flushOwnerNudges(client, runtime, {
      fleetHome: o.fleetHome,
      thresholds: { ...o.supervisor, nudgeWaitMs: waitMs },
    });
    for (const a of actions) o.log?.(`supervisor [${a.kind}]: ${a.detail}`);
  } catch (e) {
    o.log?.(`owner nudges: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/** One mailbox/chat nudge pass; only connects to the core when new messages arrived. */
async function chatNudgePass(
  runtime: SupervisorRuntime,
  o: WatchOptions,
): Promise<void> {
  if (o.connect === null) return;
  if (!hasPendingChatMessages(runtime, o.fleetHome, o.log)) return;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...o.connect });
    const client = createHcClient(session);
    await client.hello();
    const actions = await scanChatNudges(client, runtime, {
      fleetHome: o.fleetHome,
      thresholds: o.supervisor,
      log: o.log,
    });
    for (const a of actions) o.log?.(`supervisor [${a.kind}]: ${a.detail}`);
  } catch (e) {
    o.log?.(`chat nudges: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    session?.close();
  }
}

/** Run the watcher until `signal` aborts or another watcher takes over the lock. */
export async function runWatcher(o: WatchOptions = {}): Promise<WatchResult> {
  const paths = watcherPaths(o.fleetHome ?? getFleetHome());
  const got = await acquireWatcher(paths);
  if ("heldBy" in got) return { ok: false, heldBy: got.heldBy.pid };
  const { token } = got;
  if (got.outage !== undefined) {
    const wake = outageWake(got.outage, hostname());
    o.log?.(wake.line);
    enqueueWake(wakeQueuePaths(o.fleetHome ?? getFleetHome()), wake);
  }
  const stop = new AbortController();
  o.signal?.addEventListener("abort", () => stop.abort(), { once: true });
  const questions: QuestionRuntime = {
    seen: new Map(),
    open: new Set(),
    asked: [],
  };
  const standstill = createStandstillRuntime();
  let lastStandstill = 0;
  let standstillRun: Promise<void> | undefined;
  const sink = (name: string, record: LedgerRecord) => {
    noteMove(standstill, record);
    refuseRealWrite(paths.records, "the real fleet home");
    appendFileSync(
      paths.records,
      `${JSON.stringify({ spacedock: name, record })}\n`,
    );
    // An actionable record is queued before its position is saved, like the record itself.
    const wake = withMissing(
      wakeFromRecord(name, record),
      record,
      () =>
        listSpacedocks({ fleetHome: o.fleetHome }).find((s) => s.name === name)
          ?.path,
    );
    // A question that a level holds wakes that level, through the question pass, and no one else.
    if (wake !== undefined)
      if (o.questionMs !== null && heldByLevels(o.fleetHome, name, record))
        questions.asked.push({ spacedock: name, record, wake });
      else enqueueWake(wakeQueuePaths(o.fleetHome ?? getFleetHome()), wake);
    try {
      o.alerts?.(name, record);
    } catch (e) {
      o.log?.(`alerts: ${e instanceof Error ? e.message : String(e)}`);
    }
    o.onRecord?.(name, record);
  };
  const wakes = wakeQueuePaths(o.fleetHome ?? getFleetHome());
  const core = followCore(paths, o, stop.signal);
  let beatAt = 0;
  let lastShownBeat = 0;
  let passedAt = Date.now();
  let lost = false;
  /** Renews the heartbeat, or finds that the lock is another's now. */
  const beat = () => {
    if (lost) return;
    if (!ownsLock(paths, token)) {
      lost = true;
      return;
    }
    const now = new Date();
    try {
      utimesSync(paths.pid, now, now);
    } catch {
      return; // taken away this moment: the next one sees whose it is
    }
    beatAt = now.getTime();
    if (beatAt - lastShownBeat < (o.showBeatMs ?? BEAT_EVERY_MS)) return;
    lastShownBeat = beatAt;
    try {
      markBeat(paths.dir, beatAt);
    } catch (e) {
      // Windows refuses the rename while a reader holds the file; the next one is seconds away.
      o.log?.(`beat: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // A pass can wait a minute for a core, a machine or git: the heartbeat does not wait with it (task P30.SS1.SH1.T44).
  const beating = setInterval(
    () => {
      if (Date.now() - passedAt < HUNG_MS) beat();
    },
    Math.max(50, o.beatMs ?? 2000),
  );
  // Beside the loop too, so a long pass does not leave the live store down past its minute (task P30.SS1.SH1.T54).
  let guarding = false;
  const guard =
    o.liveStoreMs === null // on a machine that never started one it does nothing
      ? undefined
      : setInterval(async () => {
          if (guarding || stop.signal.aborted) return;
          guarding = true;
          try {
            await guardLiveStore({
              fleetHome: o.fleetHome ?? getFleetHome(),
              wakes,
              container: o.liveStoreContainer,
              log: o.log,
            });
          } catch (e) {
            o.log?.(
              `live store: ${e instanceof Error ? e.message : String(e)}`,
            );
          } finally {
            guarding = false;
          }
        }, o.liveStoreMs ?? GUARD_EVERY_MS);
  let failure: unknown;
  let lastDeliver = 0;
  let lastScan = Date.now();
  const tracker: StaleTracker = new Map();
  const wakeIdle: IdleTracker = {};
  const supervisorRuntime = createSupervisorRuntime();
  const supEvery = o.supervisorMs ?? SUPERVISOR_EVERY_MS;
  const supDelay =
    o.supervisorInitialDelayMs ??
    Math.min(SUPERVISOR_INITIAL_DELAY_MS, supEvery);
  let lastSupervisor = Date.now() - supEvery + supDelay;
  let lastNudgePoll = 0;
  let lastChatPoll = 0;
  const directorRuntime = createDirectorRuntime();
  const directorEvery = o.directorMs ?? DIRECTOR_EVERY_MS;
  let lastDirector = Date.now() - directorEvery + supDelay;
  let directorRun: Promise<void> | undefined;
  /** When the last pass somebody asked for began. */
  let directorAnswered = 0;
  // The first pass is one interval after the start, when the other machines have had time to connect.
  let lastStanding = Date.now();
  let lastQuestions = 0;
  let lastUnhandled = 0;
  const unhandledRuntime = createUnhandledRuntime();
  let lastNews = 0;
  const newsRuntime = createNewsRuntime();
  let lastStandingDelivery = 0;
  const standingSeen: StandingSeen = new Map();
  let lastRepeats = Date.now();
  let lastRetro = 0;
  let lastEpic = 0;
  let retroRun: Promise<void> | undefined;
  let lastFirstMate = 0;
  let firstMateRun: Promise<void> | undefined;
  // The timed sweep (task P15.SS1.SH1.T1): the first runs one interval after start; the interval comes from the
  // fleet settings, read again each minute, unless `sweepMs` sets it.
  const sweepHome = o.fleetHome ?? getFleetHome();
  let sweepEvery: number | null =
    o.sweepMs === undefined ? sweepEveryMs(sweepHome) : o.sweepMs;
  let lastSweepSettings = Date.now();
  let lastSweep = Date.now();
  let sweepBaselined = false;
  let lastVerify = 0;
  let lastMonitor = 0;
  let lastTokens = 0;
  let lastClones = 0;
  let lastRoster = 0;
  let lastPresence = 0;
  let presenceRun: Promise<void> | undefined;
  let rosterRun: Promise<void> | undefined;
  let lastHomePull = 0;
  let homePulling: Promise<void> | undefined;
  let lastBerthPush = 0;
  let berthPushing: Promise<void> | undefined;
  let lastLand = 0;
  let landing: Promise<void> | undefined;
  const dirty = new Map<string, DirtyTracker>();
  let lastProviders = 0;
  let lastMemory = 0;
  let memoryRun: Promise<void> | undefined;
  let lastBudgetCheck = 0;
  let lastQuotaCheck = 0;
  let lastUnblock = 0;
  let lastLoops = 0;
  let looping: Promise<void> | undefined;
  let unblocking: Promise<void> | undefined;
  let lastOriginRead = 0;
  let originReading: Promise<void> | undefined;
  let lastAnswers = 0;
  let lastInbox = 0;
  const inboxTracker = newInboxTracker();
  const carrying = newCarryRuntime();
  const wakeTried = new Map<string, number>();
  const sleepHome = o.fleetHome ?? getFleetHome();
  let sleepAfter: number | null =
    o.sleepAfterMs === undefined ? sleepAfterMs(sleepHome) : o.sleepAfterMs;
  let lastSleepSettings = Date.now();
  let lastSleep = 0;
  const answersSeen: AnswerSeen = new Map();
  let lastKernel = 0;
  // The first probe is one interval after start, so a short run never starts one.
  let lastMacSecurity = Date.now();
  let macSecurityRun: Promise<void> | undefined;
  const macSecurityState: MacSecurityState = { stalled: 0 };
  let lastBrand = 0;
  const servicesStart = Date.now();
  let lastServices = 0;
  let lastFleetMain = 0;
  let fleetMainRun: Promise<void> | undefined;
  let servicing: Promise<void> | undefined;
  const servicesMem: WatchMemory = { down: {}, first: false };
  let verifying: Promise<void> | undefined;
  let lastRoute = 0;
  let routing: Promise<void> | undefined;
  const verifySyncPaths = new Set<string>();
  // The live store's and the delta sync's feeds: nothing until this machine joined one. They run in their own thread, woken
  // by each write, so neither this loop nor an unreachable store holds up a change (task P10.SS1.SH1.T225).
  // A temporary project is out of the list before anything reads it (task P30.SS2.SH5.T16).
  const sweptHome = o.fleetHome ?? getFleetHome();
  let lastTempSweep = 0;
  let sweeping: Promise<void> | undefined;
  dropTemporaryProjects(sweptHome);
  const feeds = startFeeds({
    fleetHome: o.fleetHome ?? getFleetHome(),
    ...(o.connect !== undefined ? { connect: o.connect } : {}),
    ...(o.log !== undefined ? { log: o.log } : {}),
    ...(o.liveFeed !== undefined ? { liveFeed: o.liveFeed } : {}),
    ...(o.deltaSync !== undefined ? { deltaSync: o.deltaSync } : {}),
    ...(o.feedPassword !== undefined ? { password: o.feedPassword } : {}),
  });
  try {
    while (!stop.signal.aborted) {
      // The containers' keepers install refs/fleet/main: keep it at origin's main (task P10.SS1.SH1.T216).
      if (
        o.fleetMainMs !== null &&
        fleetMainRun === undefined &&
        Date.now() - lastFleetMain >= (o.fleetMainMs ?? FLEET_MAIN_EVERY_MS) &&
        (process.platform === "darwin" ||
          hostsLinux(o.fleetHome ?? getFleetHome()))
      ) {
        lastFleetMain = Date.now();
        const dock = listSpacedocks({ fleetHome: o.fleetHome }).find(
          (s) => s.name === "FleetCommand" && s.exists,
        );
        if (dock !== undefined)
          fleetMainRun = Promise.resolve()
            .then(() => syncFleetMain(dock.path))
            .then((r) => {
              if (r.state !== "same") o.log?.(`fleet main: ${r.detail}`);
            })
            .catch((e) =>
              o.log?.(
                `fleet main: ${e instanceof Error ? e.message : String(e)}`,
              ),
            )
            .finally(() => {
              fleetMainRun = undefined;
            });
      }
      dropTemporaryProjects(sweptHome);
      if (
        sweeping === undefined &&
        Date.now() - lastTempSweep >= TEMP_SWEEP_EVERY_MS
      ) {
        lastTempSweep = Date.now();
        sweeping = sweepTemporaryProjects({
          fleetHome: sweptHome,
          open: async () =>
            o.liveFeed === null
              ? null
              : sweptStore(sweptHome, o.liveFeed ?? {}),
          ...(o.log ? { log: o.log } : {}),
        })
          .catch((e) =>
            o.log?.(
              `temporary projects: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            sweeping = undefined;
          });
      }
      pollLedgers(paths, {
        ...o,
        onRecord: sink,
        onSpacedockRecord: (spacedockPath, record) => {
          if (record.kind === VERIFY_KIND) verifySyncPaths.add(spacedockPath);
          // A berth's done, failed or blocked may be a catch-up worker's: look at the landing
          // queues on this turn, not up to a minute later (bug B37).
          const state = String(record.data?.state ?? "");
          if (
            record.kind === REPORT_KIND &&
            String(record.actor ?? "").startsWith("cmd-") &&
            (state === "done" || state === "failed" || state === "blocked")
          )
            lastLand = 0;
        },
      });
      if (verifySyncPaths.size > 0) {
        const dirty = [...verifySyncPaths];
        verifySyncPaths.clear();
        for (const p of dirty) {
          await syncTaskVerifications(p).catch((e) =>
            o.log?.(
              `verification sync ${p}: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
        }
      }
      if (Date.now() - lastScan >= (o.staleScanMs ?? DEFAULT_STALE_SCAN_MS)) {
        lastScan = Date.now();
        await scanScreens(wakes, tracker, o);
      }
      // Usage-limit screen detection and resume at reset (task P15.SS4.SH1.T1).
      if (
        o.quotaCheckMs !== null &&
        Date.now() - lastQuotaCheck >= (o.quotaCheckMs ?? DEFAULT_QUOTA_SCAN_MS)
      ) {
        lastQuotaCheck = Date.now();
        await quotaPass(o);
      }
      // An answer the owner gave on the Decisions page, in any project and on any machine, wakes the First Mate
      // like a done report (task P10.SS1.SH1.T129): queued here, delivered just below. Automatic answers do not.
      if (
        o.answerMs !== null &&
        Date.now() - lastAnswers >= (o.answerMs ?? ANSWER_EVERY_MS)
      ) {
        lastAnswers = Date.now();
        try {
          for (const w of answerWakePass(
            o.fleetHome ?? getFleetHome(),
            listSpacedocks({ fleetHome: o.fleetHome }),
            { seen: answersSeen, log: o.log },
          ))
            o.log?.(`${w.spacedock}: woke the First Mate: ${w.line}`);
        } catch (e) {
          o.log?.(`answers: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (
        o.inboxMs !== null &&
        Date.now() - lastInbox >= (o.inboxMs ?? INBOX_EVERY_MS)
      ) {
        lastInbox = Date.now();
        await inboxDeliverPass(o, inboxTracker, wakeTried, carrying);
      }
      // Idle sleep (task P16.SS2.SH1.T1): the setting is read again each minute unless `sleepAfterMs` sets it.
      if (
        o.sleepAfterMs === undefined &&
        Date.now() - lastSleepSettings >= 60_000
      ) {
        lastSleepSettings = Date.now();
        sleepAfter = sleepAfterMs(sleepHome);
      }
      if (
        sleepAfter !== null &&
        Date.now() - lastSleep >= (o.sleepScanMs ?? SLEEP_EVERY_MS)
      ) {
        lastSleep = Date.now();
        await idleSleepPass(o, sleepAfter);
      }
      if (Date.now() - lastDeliver >= 1000) {
        lastDeliver = Date.now();
        await deliverQueued(wakes, o, wakeIdle);
      }
      // The change check (task P15.SS1.SH1.T1). A fleet home with no baseline takes one on the first pass; then every
      // sweep interval wakes the First Mate only for what needs it and was not told.
      if (o.sweepMs === undefined && Date.now() - lastSweepSettings >= 60_000) {
        lastSweepSettings = Date.now();
        sweepEvery = sweepEveryMs(sweepHome);
      }
      if (sweepEvery !== null && !sweepBaselined) {
        sweepBaselined = true;
        try {
          const terminals = await coreTerminals(o);
          ensureBaseline(sweepHome, () =>
            watchedState(
              listSpacedocks({ fleetHome: o.fleetHome }),
              terminals,
              wakes,
            ),
          );
        } catch (e) {
          // No core yet: the first sweep takes it.
          o.log?.(
            `sweep baseline: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      if (sweepEvery !== null && Date.now() - lastSweep >= sweepEvery) {
        lastSweep = Date.now();
        await sweepOnce(wakes, sweepEvery, o).catch((e) =>
          o.log?.(`sweep: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      // Supervisor rules moved from the screens' timers (plan task 80): automatic restart,
      // task/ready/unblocked nudges, quiet-working stuck check, owner task-change nudges
      // and chat nudges run here so they work with the Herdr window closed.
      if (o.supervisorMs !== null && Date.now() - lastSupervisor >= supEvery) {
        lastSupervisor = Date.now();
        await supervisePass(wakes, supervisorRuntime, o);
      }
      // An orchestrator at every active level (task P28.SS3.SH1.T2): asked for here, never started here.
      if (
        o.standingMs !== null &&
        Date.now() - lastStanding >= (o.standingMs ?? STANDING_EVERY_MS)
      ) {
        lastStanding = Date.now();
        await standingTick({
          fleetHome: sweepHome,
          connect: o.connect,
          view: o.standingCore,
          seen: standingSeen,
          log: o.log,
        }).catch((e) =>
          o.log?.(
            `orchestrators: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      }
      // A retro on each finished agent (task P29.SS3.SH1.T2), in the background: the call takes a while.
      if (
        o.retroMs !== null &&
        process.env.FLEETCTL_NO_RETRO !== "1" &&
        retroRun === undefined &&
        Date.now() - lastRetro >= (o.retroMs ?? 10_000)
      ) {
        lastRetro = Date.now();
        retroRun = retroPass({
          fleetHome: sweepHome,
          ask: o.retroAsk,
          log: o.log,
        })
          .catch((e) =>
            o.log?.(`retro: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            retroRun = undefined;
          });
      }
      // A Planet just finished wakes its Admiral once for the epic retro (task P29.SS3.SH1.T3).
      if (
        o.epicMs !== null &&
        process.env.FLEETCTL_NO_RETRO !== "1" &&
        Date.now() - lastEpic >= (o.epicMs ?? EPIC_EVERY_MS)
      ) {
        lastEpic = Date.now();
        await epicWakePass({
          fleetHome: sweepHome,
          connect: o.connect,
          view: o.standingCore,
          log: o.log,
        }).catch((e) =>
          o.log?.(`epic retro: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      // Work that repeats gets a specialized template proposed (task P29.SS3.SH1.T1).
      if (
        o.repeatMs !== null &&
        Date.now() - lastRepeats >= (o.repeatMs ?? REPEAT_EVERY_MS)
      ) {
        lastRepeats = Date.now();
        await repeatTick({
          fleetHome: sweepHome,
          connect: o.connect,
          view: o.standingCore,
          log: o.log,
        }).catch((e) =>
          o.log?.(`templates: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      if (
        o.questionMs !== null &&
        Date.now() - lastQuestions >= (o.questionMs ?? QUESTION_EVERY_MS)
      ) {
        lastQuestions = Date.now();
        await questionTick(questions, {
          fleetHome: sweepHome,
          connect: o.connect,
          view: o.standingCore,
          log: o.log,
        }).catch((e) =>
          o.log?.(`questions: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      if (
        o.unhandledMs !== null &&
        Date.now() - lastUnhandled >= (o.unhandledMs ?? UNHANDLED_EVERY_MS)
      ) {
        lastUnhandled = Date.now();
        await unhandledPass(unhandledRuntime, {
          fleetHome: sweepHome,
          wakes,
          log: o.log,
        }).catch((e) =>
          o.log?.(`unhandled: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      if (
        o.newsMs !== null &&
        Date.now() - lastNews >= (o.newsMs ?? NEWS_EVERY_MS)
      ) {
        lastNews = Date.now();
        await newsPass(newsRuntime, {
          fleetHome: sweepHome,
          log: o.log,
        }).catch((e) =>
          o.log?.(`news: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      if (
        (o.standingMs !== null ||
          o.questionMs !== null ||
          o.epicMs !== null ||
          o.repeatMs !== null) &&
        Date.now() - lastStandingDelivery >= STANDING_DELIVER_MS
      ) {
        lastStandingDelivery = Date.now();
        await standingDeliveryTick({
          fleetHome: sweepHome,
          connect: o.connect,
          log: o.log,
        }).catch((e) =>
          o.log?.(
            `orchestrators: ${e instanceof Error ? e.message : String(e)}; will retry`,
          ),
        );
      }
      // In the background too: a long conversation takes a while to load.
      if (
        o.firstMateMs !== null &&
        o.connect !== null &&
        firstMateRun === undefined &&
        Date.now() - lastFirstMate >= (o.firstMateMs ?? FIRST_MATE_EVERY_MS)
      ) {
        firstMateRun = firstMatePass(paths.dir, o)
          .catch((e) =>
            o.log?.(
              `first mate: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            lastFirstMate = Date.now();
            firstMateRun = undefined;
          });
      }
      // Ordered work that stands still (task P32.SS1.SH2.T1). In the background: starting the First Mate takes a while.
      if (
        o.standstillMs !== null &&
        standstillRun === undefined &&
        Date.now() - lastStandstill >= (o.standstillMs ?? STANDSTILL_EVERY_MS)
      ) {
        lastStandstill = Date.now();
        standstillRun = standstillPass(standstill, {
          fleetHome: sweepHome,
          wakes,
          list: () => coreTerminals(o),
          startMate: async () => {
            await firstMateRun;
            return startFirstMate(o);
          },
          log: o.log,
          ...(o.feedPassword === undefined
            ? {}
            : { password: async () => o.feedPassword as string }),
        })
          .then(() => {})
          .catch((e) =>
            o.log?.(
              `standstill: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            standstillRun = undefined;
          });
      }
      // The Director (task P10.SS1.SH1.T165) runs in the background: a start can take a minute.
      if (
        o.directorMs !== null &&
        directorRun === undefined &&
        (Date.now() - lastDirector >= directorEvery ||
          passAsked(sweepHome, directorAnswered))
      ) {
        // Asked for by `task authorize --now` (task P33.SS1.SH2.T2): not after the minute, and with an answer.
        const asked = passAsked(sweepHome, directorAnswered);
        const began = Date.now();
        lastDirector = began;
        if (asked) directorAnswered = began;
        directorRun = directorOnce(
          directorRuntime,
          o,
          asked
            ? (done, a) => {
                try {
                  writeAnswer(sweepHome, began, done, a);
                } catch (e) {
                  o.log?.(`director: could not answer: ${e}`);
                }
              }
            : undefined,
        )
          .catch((e) =>
            o.log?.(`director: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            directorRun = undefined;
          });
      }
      if (
        o.nudgePollMs !== null &&
        Date.now() - lastNudgePoll >= (o.nudgePollMs ?? NUDGE_POLL_MS)
      ) {
        lastNudgePoll = Date.now();
        await ownerNudgePass(supervisorRuntime, o);
      }
      if (
        o.chatPollMs !== null &&
        Date.now() - lastChatPoll >= (o.chatPollMs ?? CHAT_POLL_MS)
      ) {
        lastChatPoll = Date.now();
        await chatNudgePass(supervisorRuntime, o);
      }
      // Pull request verification runs in the background and never blocks the ledger loop;
      // it uses no model. A spacedock without a charter check command is skipped.
      if (
        o.verifyMs !== null &&
        verifying === undefined &&
        Date.now() - lastVerify >= (o.verifyMs ?? 60_000)
      ) {
        lastVerify = Date.now();
        verifying = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted) break;
            await verifySpacedock(s.path, {
              fleetHome: o.fleetHome,
              log: o.log,
            }).catch((e) =>
              o.log?.(
                `verify ${s.name}: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })().finally(() => {
          lastVerify = Date.now();
          verifying = undefined;
        });
      }
      // Accepted work lands automatically (P2.SS1.SH1.T57): queues with work are run (a catch-up
      // worker that reported done lands here) and a Task accepted more than 10 minutes ago and not
      // landed wakes the First Mate once. In the background, so a landing's check never stalls this.
      if (
        o.landMs !== null &&
        process.env.FLEETCTL_NO_AUTOLAND !== "1" &&
        landing === undefined &&
        Date.now() - lastLand >= (o.landMs ?? 60_000)
      ) {
        lastLand = Date.now();
        landing = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            try {
              await retryProposalWakes(s.path, {
                project: s.name,
                fleetHome: o.fleetHome,
                err: (l) => o.log?.(`${s.name}: ${l}`),
              });
            } catch (e) {
              o.log?.(
                `${s.name}: proposal wakes: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
            const due = await landPass(s.path, s.name, {
              // An idle catch-up worker that did not report (task P30.SS1.SH1.T46), seen on this watcher's core.
              workerAt: async (root, task) =>
                o.connect === null
                  ? "unknown"
                  : lookAtWorker(root, task, o.connect),
              log: (l) => o.log?.(`${s.name}: ${l}`),
            });
            for (const w of due)
              if (enqueueWake(wakes, w))
                o.log?.(`${s.name}: woke the First Mate: ${w.line}`);
            // Listed repos follow their main (P22.SS3.SH1.T2): each run commits on a sync branch
            // and lands through this same queue and the merge guard; a refusal is a wake.
            if (
              Date.now() - (lastRepoSync.get(s.path) ?? 0) >=
              REPO_SYNC_EVERY_MS
            ) {
              lastRepoSync.set(s.path, Date.now());
              if (listRepoSync(s.path).length > 0) {
                const results = await runRepoSync(s.path, undefined, {
                  log: (l) => o.log?.(`${s.name}: ${l}`),
                });
                for (const r of results)
                  if (r.outcome === "refused" || r.outcome === "error") {
                    const line = `repo sync of ${r.repo} did not land: ${r.reason ?? r.outcome}`;
                    if (
                      enqueueWake(wakes, {
                        id: `reposync-${s.name}-${syncName(r.repo)}-${r.commit ?? r.outcome}`,
                        ts: new Date().toISOString(),
                        spacedock: s.name,
                        state: "blocked",
                        line,
                        reason: "reposync",
                      })
                    )
                      o.log?.(`${s.name}: woke the First Mate: ${line}`);
                  }
              }
            }
          }
        })()
          .catch((e) =>
            o.log?.(`landing: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            lastLand = Date.now();
            landing = undefined;
          });
      }
      // The Vice Admiral monitors are plain code: readiness, gates and drift, written to the
      // ledger only when something changed; the next ledger pass classifies what they wrote.
      if (
        o.monitorMs !== null &&
        Date.now() - lastMonitor >= (o.monitorMs ?? MONITOR_EVERY_MS)
      ) {
        lastMonitor = Date.now();
        for (const s of listSpacedocks({ fleetHome: o.fleetHome }))
          await monitorSpacedock(s.path).catch((e) =>
            o.log?.(
              `vice admiral ${s.name}: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
      }
      // Token counts (task P20.SS2.SH1.T1): each live session's new turns become `usage.tokens` records.
      // Reads transcripts and appends to the ledger; a session already counted writes nothing.
      if (
        o.tokensMs !== null &&
        process.env.FLEETCTL_NO_TOKENS !== "1" &&
        Date.now() - lastTokens >= (o.tokensMs ?? TOKENS_EVERY_MS)
      ) {
        lastTokens = Date.now();
        for (const s of listSpacedocks({ fleetHome: o.fleetHome }))
          if (s.exists)
            await writeTokenRecords(s.path, {
              home: homedir(),
              mode: "watch",
            }).catch((e) =>
              o.log?.(
                `tokens ${s.name}: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
      }
      // Stray clones: refresh strays.json in the fleet home so the screens always see duplicate
      // clones on this machine without running a scan on every spacedock listing. Reads .git/config
      // from disk (no git starts) and never removes a clone.
      if (
        o.clonesMs !== null &&
        Date.now() - lastClones >= (o.clonesMs ?? CLONE_SCAN_EVERY_MS)
      ) {
        lastClones = Date.now();
        try {
          const found = scanAllSpacedockStrays({ fleetHome: o.fleetHome });
          for (const entry of found)
            if (entry.strays.length > 0)
              o.log?.(
                `stray clones of ${entry.name} (registered ${entry.path}): ${entry.strays.join(", ")}`,
              );
        } catch (e) {
          o.log?.(`clones: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // The plan home's plan comes here on a timer (task P10.SS1.SH1.T97), so the plans page and the standing order
      // on a machine that is not the home see what the home holds. In the background: an away home never stalls this.
      if (
        o.homePullMs !== null &&
        homePulling === undefined &&
        Date.now() - lastHomePull >= (o.homePullMs ?? HOME_PULL_EVERY_MS)
      ) {
        lastHomePull = Date.now();
        homePulling = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            const r = await (
              o.homePull ??
              ((root) =>
                pullFromHome(root, {
                  force: true,
                  timeoutMs: HOME_PULL_WATCHER_TIMEOUT_MS,
                  ...(o.fleetHome === undefined
                    ? {}
                    : { fleetHome: o.fleetHome }),
                }))
            )(s.path);
            if (r.state === "timed-out" || r.state === "failed")
              o.log?.(`${s.name}: ${r.line}`);
          }
        })()
          .catch((e) =>
            o.log?.(`home pull: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            lastHomePull = Date.now();
            homePulling = undefined;
          });
      }
      // Never lose work (P8.SS1.SH1.T67): every fleet/cmd/* branch that moved goes to origin,
      // and a berth with uncommitted changes older than 30 minutes gets an inbox line to
      // commit. Runs in the background so a slow push never stalls the ledger loop.
      if (
        o.berthPushMs !== null &&
        berthPushing === undefined &&
        Date.now() - lastBerthPush >= (o.berthPushMs ?? BERTH_PUSH_EVERY_MS)
      ) {
        lastBerthPush = Date.now();
        berthPushing = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            const tracker = dirty.get(s.path) ?? new Map();
            dirty.set(s.path, tracker);
            const home = o.fleetHome ?? getFleetHome();
            const afterMs =
              o.autocommitAfterMs === undefined
                ? autocommitAfterMs(home)
                : o.autocommitAfterMs;
            let idle: Awaited<ReturnType<typeof commanderIdleLookup>>;
            // Asked even with autocommit off: a closed agent is never nagged (P30.SS1.SH1.T20).
            try {
              idle = await commanderIdleLookup(
                o,
                spacedockNameOf(
                  loadCharter(s.path).charter,
                  s.path,
                  process.platform as Platform,
                ),
              );
            } catch {
              idle = undefined;
            }
            try {
              const r = await berthPushPass(s.path, tracker, {
                ...(o.uncommittedWarnMs === undefined
                  ? {}
                  : { warnMs: o.uncommittedWarnMs }),
                autocommitAfterMs: afterMs,
                ...(idle === undefined
                  ? {}
                  : { idleMs: async (task: string) => idle?.lookup(task) }),
                record: async (kind, data) => {
                  await appendEvent(s.path, { kind, actor: "watcher", data });
                },
                log: (l) => o.log?.(`${s.name}: ${l}`),
              });
              if (r.pushed.length > 0)
                o.log?.(`${s.name}: pushed ${r.pushed.join(", ")} to origin`);
              for (const t of r.committed)
                o.log?.(`${s.name}: committed ${t}'s idle work (autocommit)`);
              for (const t of r.warned)
                o.log?.(`${s.name}: told ${t} to commit its uncommitted work`);
            } finally {
              idle?.close();
            }
          }
        })()
          .catch((e) =>
            o.log?.(
              `berth push: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            lastBerthPush = Date.now();
            berthPushing = undefined;
          });
      }
      // A provider that stops answering (the Mac or the server is off) is written down once.
      if (
        o.providerMs !== null &&
        Date.now() - lastProviders >= (o.providerMs ?? 60_000)
      ) {
        lastProviders = Date.now();
        const home = o.fleetHome ?? getFleetHome();
        await probeAll({ fleetHome: home })
          .then((r) => {
            for (const c of recordProviderHealth(home, r))
              o.log?.(
                `provider ${c.name} ${c.reachable ? "reachable" : "unreachable"}: ${c.detail}`,
              );
          })
          .catch((e) =>
            o.log?.(`providers: ${e instanceof Error ? e.message : String(e)}`),
          );
      }
      // StarFleet Command is read in the background so a slow answer never stalls the ledger
      // loop; a fleet that names none is skipped. It uses no model.
      if (
        o.routeMs !== null &&
        o.connect !== null &&
        routing === undefined &&
        Date.now() - lastRoute >= (o.routeMs ?? 10_000)
      ) {
        routing = routeCheckPass({
          out: () => {},
          err: () => {},
          fleetHome: o.fleetHome ?? getFleetHome(),
          connectOptions: o.connect,
        })
          .then((r) => {
            if (r.changed !== undefined)
              o.log?.(`StarFleet Command: ${r.changed}`);
          })
          .catch((e) =>
            o.log?.(
              `StarFleet Command check: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            lastRoute = Date.now();
            routing = undefined;
          });
      }
      // Which machines are connected, and the return of one (task P30.SS1.SH1.T37): never blocks the loop.
      if (
        o.presenceMs !== null &&
        presenceRun === undefined &&
        Date.now() - lastPresence >= (o.presenceMs ?? PRESENCE_EVERY_MS)
      ) {
        lastPresence = Date.now();
        presenceRun = presencePass(o)
          .then((back) => {
            if (back) lastRoster = 0; // shared at once, not at the next sync
          })
          .finally(() => {
            presenceRun = undefined;
          });
      }
      // Shared fleet membership (task P2.SS1.SH1.T65): never blocks the loop.
      if (
        o.rosterMs !== null &&
        process.env.FLEETCTL_NO_ROSTER_SYNC === undefined &&
        rosterRun === undefined &&
        Date.now() - lastRoster >= (o.rosterMs ?? ROSTER_SYNC_EVERY_MS)
      ) {
        lastRoster = Date.now();
        rosterRun = rosterPass(o).finally(() => {
          rosterRun = undefined;
        });
      }
      // Memory Alpha upkeep (plan task 116): the filed-entry queue and the scheduled backup. It
      // does nothing when the queue is empty and no schedule is set, and never blocks the loop.
      if (
        o.memoryMs !== null &&
        memoryRun === undefined &&
        Date.now() - lastMemory >= (o.memoryMs ?? 300_000)
      ) {
        lastMemory = Date.now();
        memoryRun = memoryTick(
          { fleetHome: o.fleetHome, out: () => {}, err: () => {} },
          o.log,
        )
          .catch((e) =>
            o.log?.(`memory: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            memoryRun = undefined;
          });
      }
      // Windows kernel handle and pool growth: one cheap API read a minute, a rolling log, and a
      // wake when the System handle count grows by more than 20,000 in an hour.
      if (
        o.kernelMs !== null &&
        process.platform === "win32" &&
        Date.now() - lastKernel >= (o.kernelMs ?? 60_000)
      ) {
        lastKernel = Date.now();
        try {
          kernelTick({
            fleetHome: o.fleetHome ?? getFleetHome(),
            wakes,
            log: o.log,
          });
        } catch (e) {
          o.log?.(`kernel: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // The Mac's security services (task P10.SS1.SH1.T117): when `security` stops answering, a
      // wake tells the owner chat which service is blocking and what to do.
      if (
        o.macSecurityMs !== null &&
        process.platform === "darwin" &&
        macSecurityRun === undefined &&
        Date.now() - lastMacSecurity >= (o.macSecurityMs ?? 300_000)
      ) {
        lastMacSecurity = Date.now();
        macSecurityRun = macSecurityTick({
          wakes,
          state: macSecurityState,
          log: o.log,
        })
          .then(() => {})
          .catch((e) =>
            o.log?.(
              `mac security: ${e instanceof Error ? e.message : String(e)}`,
            ),
          )
          .finally(() => {
            macSecurityRun = undefined;
          });
      }
      // FleetCommand's name and insignia on Herdr (task P4.SS1.SH1.T2): a few file reads when
      // nothing changed; after a Herdr update put its own back, applied again with Herdr open.
      if (
        o.brandMs !== null &&
        Date.now() - lastBrand >= (o.brandMs ?? BRAND_EVERY_MS)
      ) {
        lastBrand = Date.now();
        try {
          const line = keepBrand({
            out: () => {},
            err: (l) => o.log?.(l),
            env:
              o.fleetHome === undefined
                ? process.env
                : { ...process.env, FLEET_HOME: o.fleetHome },
            srcDir: import.meta.dir,
            execPath: process.execPath,
          });
          if (line !== undefined) o.log?.(line);
        } catch (e) {
          o.log?.(`icon: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // This machine's services (the ones services.json says it hosts) after a login and every five minutes (tasks T116, P27.SS1.SH1.T1).
      if (
        o.servicesMs !== null &&
        servicing === undefined &&
        Date.now() - servicesStart >= (o.servicesMs ?? SERVICES_FIRST_MS) &&
        Date.now() - lastServices >= SERVICES_EVERY_MS
      ) {
        lastServices = Date.now();
        servicing = servicesPass(
          o.fleetHome ?? getFleetHome(),
          servicesMem,
          o.log,
        )
          .then(() => {})
          .catch((e) =>
            o.log?.(`services: ${e instanceof Error ? e.message : String(e)}`),
          )
          .finally(() => {
            servicing = undefined;
          });
      }
      // Origin is read for the Tasks in review here, never by `fleetctl bearings` (task P30.SS1.SH1.T67): in
      // the background, a few branches at a time, each finished group kept.
      if (
        o.unblockMs !== null &&
        originReading === undefined &&
        Date.now() - lastOriginRead >= ORIGIN_READ_EVERY_MS
      ) {
        lastOriginRead = Date.now();
        originReading = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            const r = await readOrigin(s.path);
            if (!r.ok || r.left.length > 0)
              o.log?.(
                `${s.name}: origin read for ${r.read.length} Task branches, ${r.left.length} left for the next pass`,
              );
          }
        })()
          .catch(() => {})
          .finally(() => {
            lastOriginRead = Date.now();
            originReading = undefined;
          });
      }
      // The recommended route never waits on the owner (task P10.SS1.SH1.T74). In the background: telling a
      // worker waits on the core.
      if (
        o.unblockMs !== null &&
        unblocking === undefined &&
        Date.now() - lastUnblock >= (o.unblockMs ?? 30_000)
      ) {
        lastUnblock = Date.now();
        unblocking = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            const log = (l: string) => o.log?.(`${s.name}: ${l}`);
            const tell = (id: string, line: string) => {
              const sent = enqueueWake(wakes, {
                id: `review-queue-${s.name}-${id}`,
                ts: new Date().toISOString(),
                spacedock: s.name,
                state: "done",
                line,
                reason: "review",
              });
              if (sent) log(`to the First Mate: ${line}`);
            };
            await autoUnblockPass(s.path, {
              ...realDeps(
                (task, title, why) =>
                  tell(
                    task,
                    `${task} is ready for review${title ? `: ${title}` : ""} (${why})`,
                  ),
                log,
              ),
              reportedOn: (task) =>
                reportedElsewhere(s.name, task, {
                  fleetHome: o.fleetHome,
                  secrets: o.liveFeed?.secrets,
                  connect: o.liveFeed?.connect,
                  password: o.liveFeed?.password,
                }),
              unproven: (tasks) =>
                tell(
                  `no-proof-${Bun.hash(tasks.join()).toString(36)}`,
                  unprovenLine(tasks),
                ),
              looksDone: (l, title) =>
                tell(
                  `looks-done-${looksKey(l).replaceAll(" ", "-")}`,
                  looksDoneLine(l, title),
                ),
            }).catch((e) =>
              log(
                `auto-unblock: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })().finally(() => {
          lastUnblock = Date.now();
          unblocking = undefined;
        });
      }
      // Loops that are due run in the standing Loops Ship (task P19.SS1.SH1.T1); no model is used here.
      if (
        o.loopsMs !== null &&
        looping === undefined &&
        Date.now() - lastLoops >= (o.loopsMs ?? 60_000)
      ) {
        lastLoops = Date.now();
        looping = (async () => {
          for (const s of listSpacedocks({ fleetHome: o.fleetHome })) {
            if (stop.signal.aborted || !s.exists) continue;
            const log = (l: string) => o.log?.(`${s.name}: ${l}`);
            await loopPass(s.path, o.loopDeps ?? realLoopDeps(log)).catch((e) =>
              log(`loops: ${e instanceof Error ? e.message : String(e)}`),
            );
          }
        })().finally(() => {
          lastLoops = Date.now();
          looping = undefined;
        });
      }
      // Held Ships whose budget window has reset are resumed automatically with no model.
      if (
        o.budgetCheckMs !== null &&
        Date.now() - lastBudgetCheck >= (o.budgetCheckMs ?? 30_000)
      ) {
        lastBudgetCheck = Date.now();
        await resumeExpiredShips({
          fleetHome: o.fleetHome,
          ...(o.connect === null
            ? { connect: null }
            : { connectOptions: o.connect }),
        })
          .then((resumed) => {
            for (const r of resumed)
              o.log?.(
                `resumed Ship ${r.ship} (${r.reason}; messaged ${r.resumedAgents.length} agent(s))`,
              );
          })
          .catch((e) =>
            o.log?.(
              `budget hold check: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
      }
      passedAt = Date.now();
      if (passedAt - beatAt >= (o.beatMs ?? 2000)) beat();
      if (lost) {
        o.log?.("the watcher lock was taken over; stopping");
        break;
      }
      o.onPass?.();
      await sleep(o.pollMs ?? 500, undefined, { signal: stop.signal }).catch(
        () => {},
      );
    }
  } catch (e) {
    failure = e;
    throw e;
  } finally {
    const asked = o.signal?.aborted === true;
    stop.abort();
    await core.catch(() => {});
    await feeds.stop();
    await berthPushing?.catch(() => {});
    await unblocking?.catch(() => {});
    await originReading?.catch(() => {});
    // A start of the First Mate can take minutes: the end of the watcher does not wait for it.
    await Promise.race([standstillRun, sleep(2000, undefined, { ref: false })]);
    clearInterval(beating);
    clearInterval(guard);
    const reason = o.signal?.reason;
    releaseWatcher(paths, token, {
      by: "itself",
      why:
        failure !== undefined
          ? `an error in a pass: ${failure instanceof Error ? failure.message : String(failure)}`
          : lost
            ? "another watcher took the lock over"
            : asked && typeof reason === "string"
              ? reason
              : "it was asked to stop",
      memoryMb: memoryMb(),
      failed: failure !== undefined,
    });
  }
  return { ok: true };
}

/**
 * How a watcher that did not end when asked is ended (task P30.SS2.SH1.T13). Windows: its whole tree, each process alone
 * (`processTreeEnd`), where `taskkill` by parent number missed some. macOS and Linux: the watcher alone (`processEnd`,
 * `SIGKILL`): a landing or a core it started goes on, as before.
 */
export function endWatcherProcess(
  pid: number,
  system: NodeJS.Platform = process.platform,
  ends: { tree: (pid: number) => void; alone: (pid: number) => void } = {
    tree: (p) => processTreeEnd(p),
    alone: (p) => processEnd(p),
  },
): void {
  if (system === "win32") ends.tree(pid);
  else ends.alone(pid);
}

/**
 * Ask the running watcher to stop and wait until its process is gone; returns
 * false when none was running. The signal asks, `endWatcherProcess` (win32: its tree,
 * POSIX: `SIGKILL` on the watcher alone) ends it when the signal did not reach the detached process,
 * and the lock is released only once the pid is dead, so a stop never reports
 * success while the watcher is still running.
 */
export async function stopWatcher(
  fleetHome: string,
  timeoutMs = 10_000,
): Promise<boolean> {
  const paths = watcherPaths(fleetHome);
  const holder = runningWatcher(paths);
  if (holder === undefined) return false;
  // Before the kill: the next watcher can find the lock before this stop is done with it (task P30.SS1.SH1.T58).
  markStopping(paths.dir, holder);
  try {
    process.kill(holder.pid, "SIGTERM");
  } catch {
    // already gone
  }
  const deadline = Date.now() + timeoutMs;
  while (processAlive(holder.pid) && Date.now() < deadline) await sleep(50);
  if (processAlive(holder.pid)) {
    endWatcherProcess(holder.pid);
    const end = Date.now() + 5_000;
    while (processAlive(holder.pid) && Date.now() < end) await sleep(50);
  }
  // A killed watcher cannot remove its lock; its process is gone, so the lock is stale.
  // Under the lock's own lock, as a watcher that starts takes it: one of the two puts the end on record, never both.
  await withLedgerLock(paths.pid, {}, () => {
    releaseWatcher(paths, holder.token, FORCED_END);
    clearStopping(paths.dir, holder.token);
  });
  return true;
}

/** One check of the Mac's services; posts what watchLines says to the owner's team chat (task P10.SS1.SH1.T116).
 * The probes run in a child `fleetctl services check --json`, so a Docker that does not answer never holds the loop. */
export async function servicesPass(
  fleetHome: string,
  mem: WatchMemory,
  log?: (line: string) => void,
  check: () => Promise<Answer[]> = () => childCheck(fleetHome),
): Promise<string[]> {
  const all = readServices(fleetHome);
  if (all === undefined) return [];
  // Only the services this machine hosts: a PC's watcher never probes the Mac's.
  const file = localServices(all, fleetHome);
  if (file.services.length === 0) return [];
  const sector = thisSector({ fleetHome });
  const lines = watchLines(
    mem,
    await check(),
    sector === "macos" ? "Mac" : sector,
  );
  for (const l of lines) {
    log?.(`services: ${l}`);
    const why = await postToOwner(file, l, fleetHome);
    if (why) log?.(`services: ${why}`);
  }
  return lines;
}

/** Whether the fleet's Linux containers were moved to this machine, so their repository is this one's. */
function hostsLinux(fleetHome: string): boolean {
  try {
    const all = readServices(fleetHome);
    return (
      all !== undefined &&
      localServices(all, fleetHome).services.some((s) => s.fleet_user)
    );
  } catch {
    return false;
  }
}

/** Runs `fleetctl <args>` on this machine (this same program) and gives what it printed; never rejects. */
function childCheck(fleetHome: string): Promise<Answer[]> {
  const [cmd, ...args] = selfCommand();
  return new Promise((res, rej) => {
    execFile(
      cmd as string,
      // On a Mac launchd starts a program that is down; elsewhere this check does (task P27.SS1.SH2.T3).
      [
        ...args,
        ...["services", "check", "--json"],
        ...(process.platform === "darwin" ? [] : ["--start"]),
      ],
      {
        env: { ...process.env, FLEET_HOME: fleetHome },
        timeout: 180_000,
        windowsHide: true,
      },
      (_e, stdout) => {
        try {
          res((JSON.parse(String(stdout)) as { services: Answer[] }).services);
        } catch {
          rej(new Error("fleetctl services check gave no answer"));
        }
      },
    );
  });
}
