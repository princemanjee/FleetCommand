// Wake queue and delivery (plan task 50). The watcher classifies each ledger record with the
// rules in src/wake.ts; an actionable one is appended to a durable queue, and delivery drains
// the queue into the First Mate's terminal when that terminal is idle. State lives in
// `<fleet home>/watcher/wake/`:
//   pending/<id>.json  a wake not yet delivered (written to a temp file and renamed, so a
//                      reader never sees half a wake)
//   sending/<pid>-<ms>/<id>.json  a wake that process claimed for delivery then, and has not sent yet
//   handed/<id>.json   a wake the queue on the First Mate's own machine took over, until that machine says it was sent
//   sent/<id>.json     a wake that was sent, or left the queue untold because it was over
// Claiming is a rename out of pending, which only one caller can win, so the stop hook
// and the delivery step can never send the same wake twice. A wake is named after its ledger
// record id, so a record the watcher handles twice (a kill between handling and saving its
// position) is queued once. If a send fails the claimed wakes go back to pending, and so do those of a
// process that ended before it sent them (task P30.SS1.SH1.T66).
//
// A machine that is not the First Mate's does not send: it hands each wake, with its id, to the queue on the First
// Mate's machine (`fleetctl wake hand`, run there through herdr-core), at once and whatever the First Mate is doing.
// That machine's watcher and Stop hook deliver it. Without a receipt the wake stays pending here and is handed again;
// the same id is taken once.
// Standard library only.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { agentState, CLASS_LABEL } from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import { DIRECTOR_SENDER } from "./director-handoff.ts";
import { DOCS_PUBLISH_FAILED_EVENT } from "./docs-publish-auto.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { INBOX_ACCEPTED } from "./inbox.ts";
import type { LedgerRecord } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { STILL_RUNNING } from "./prompt-idle.ts";
import { REPORT_KIND, shownState } from "./report.ts";
import { SHIP_STATUS_KIND } from "./ship-report.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { VICE_FINDING_KIND } from "./vice-admiral.ts";
import { classifyWake } from "./wake.ts";

const PLAT = { platform: process.platform as Platform };

/** The `fleet.role` label value that marks the First Mate's terminal. */
export const FIRST_MATE_ROLE = "first-mate";
export const ROLE_LABEL = "fleet.role";
/** The ledger kind of a Ship's used-up budget shield (src/shield.ts). */
export const BUDGET_KIND = "budget.exceeded";
/** The wake reason and state of a timed sweep that found something untold (src/change-check.ts). */
export const SWEEP_REASON = "sweep";
/** The wake reason of an owner's answer (src/answer-wakes.ts). */
export const ANSWER_REASON = "owner-answer";
/** The wake reason of a question of the Director's (task P28.SS1.SH1.T3). */
export const DIRECTOR_QUESTION_REASON = "director-question";

/**
 * The wake a new question of the Director's calls for, from the record its inbox line leaves on the machine
 * whose First Mate reads that inbox, so that machine's own watcher wakes it. Any other message wakes no one.
 */
function questionWake(
  spacedock: string,
  record: LedgerRecord,
): WakeEntry | undefined {
  const { task, text } = record.data ?? {};
  if (
    record.actor !== DIRECTOR_SENDER ||
    typeof task !== "string" ||
    !task.startsWith("mate-") ||
    typeof text !== "string"
  )
    return undefined;
  return {
    id: record.id,
    ts: record.ts,
    spacedock,
    actor: record.actor,
    state: "question",
    line: text,
    reason: DIRECTOR_QUESTION_REASON,
  };
}

export interface WakeEntry {
  id: string;
  ts: string;
  spacedock: string;
  /** Who reported (the Commander's berth), when known. */
  actor?: string;
  state: string;
  line: string;
  /** The Ship, for a status report of a Ship as a whole. */
  ship?: string;
  /** Why the classifier woke: a `WakeReason`. */
  reason: string;
  /** The ledger kind of the record behind it, and that record's key: what names the thing on every machine (src/wake-told.ts). */
  kind?: string;
  key?: string;
  /** The machine that handed it to this one, and how often its finding was resolved before it, by that machine's ledger. */
  from?: string;
  count?: number;
  /** When it came into this machine's queue, by this machine's clock; `ts` is by the clock of the machine it is from. */
  received?: string;
}

/** Since when a wake waits here (ms), by this machine's clock; one queued by an older fleetctl has only `ts`. */
export const waitsSince = (e: WakeEntry): number =>
  Date.parse(e.received ?? e.ts);

/** What to do with the queued wakes: told once, whichever machine tells it, and only while open (src/wake-told.ts). */
export interface WakeGate {
  /** `machine` is the First Mate's when it is not this one. A wake in neither list stays queued. */
  ask(
    entries: readonly WakeEntry[],
    machine?: string,
  ): Promise<{
    tell: WakeEntry[];
    drop: WakeEntry[];
    /** Called once after the delivery, with the wakes that were sent. */
    settle(sent: readonly WakeEntry[]): Promise<void>;
  }>;
  /**
   * Hands `entries` to the queue on the First Mate's machine, asks after those it took before (`handed`) and takes back
   * `back`. Undefined when the fleetctl there is too old to take them; throws when there is no receipt.
   */
  hand?(
    machine: string,
    entries: readonly WakeEntry[],
    handed: readonly WakeEntry[],
    back: readonly WakeEntry[],
  ): Promise<HandReceipt | undefined>;
}

export interface HandReceipt {
  /** Not handed, or taken back there: over by this machine's ledger. */
  over: WakeEntry[];
  /** For each id asked about: waiting there, or gone from its queue. An id that is missing never came there. */
  states: Record<string, "queued" | "sent">;
}

export interface WakeQueuePaths {
  dir: string;
  pending: string;
  sending: string;
  handed: string;
  sent: string;
}

/** How often the First Mate's machine is asked after the wakes it took. */
export const HANDED_CHECK_MS = 30_000;
/** How long a hand-over without a receipt waits before the next, and one that a too old fleetctl refused. */
export const HAND_RETRY_MS = 10_000;
const HAND_OLD_MS = 5 * 60_000;
/** Wakes in one hand-over; the rest goes with the next pass. */
const HAND_MAX = 100;

/** A claim older than this is given back even when its process id is in use: the send itself takes seconds. */
export const CLAIM_MS = 10 * 60_000;

export function wakeQueuePaths(fleetHome: string): WakeQueuePaths {
  const dir = joinPath(PLAT, fleetHome, "watcher", "wake");
  return {
    dir,
    pending: joinPath(PLAT, dir, "pending"),
    sending: joinPath(PLAT, dir, "sending"),
    handed: joinPath(PLAT, dir, "handed"),
    sent: joinPath(PLAT, dir, "sent"),
  };
}

const safeName = (id: string): string => id.replace(/[^A-Za-z0-9._-]/g, "_");

/** The wake a ledger record calls for, or undefined when the rules absorb it. */
export function wakeFromRecord(
  spacedock: string,
  record: LedgerRecord,
): WakeEntry | undefined {
  if (record.kind === INBOX_ACCEPTED) return questionWake(spacedock, record);
  if (
    record.kind !== REPORT_KIND &&
    record.kind !== SHIP_STATUS_KIND &&
    record.kind !== VICE_FINDING_KIND &&
    record.kind !== BUDGET_KIND &&
    record.kind !== DOCS_PUBLISH_FAILED_EVENT
  )
    return undefined;
  const state = record.data?.state;
  const text = record.data?.line;
  if (typeof state !== "string" || typeof text !== "string") return undefined;
  // A loop run that found nothing reports done as "quiet: ..." and wakes no one (task P19.SS1.SH1.T1).
  if (state === "done" && /^quiet:/i.test(text.trim())) return undefined;
  const d = classifyWake({ type: "status", line: `${state}: ${text}` });
  if (d.action !== "wake") return undefined;
  return {
    id: record.id,
    ts: record.ts,
    spacedock,
    ...(record.actor === undefined ? {} : { actor: record.actor }),
    ...(record.kind === SHIP_STATUS_KIND &&
    typeof record.data?.ship === "string"
      ? { ship: record.data.ship }
      : {}),
    ...(record.kind === BUDGET_KIND && typeof record.data?.ship === "string"
      ? { ship: record.data.ship }
      : {}),
    ...(record.kind === VICE_FINDING_KIND &&
    typeof record.data?.item === "string"
      ? { ship: record.data.item }
      : {}),
    state: shownState(record.data),
    line:
      record.data?.unknown === true
        ? `${text} (yours to answer: fleetctl hold list names it, then fleetctl answer <id> --option <number>)`
        : text,
    reason: d.reason,
    kind: record.kind,
    ...(typeof record.data?.key === "string" ? { key: record.data.key } : {}),
  };
}

/** Append a wake to the queue. Returns false when that wake is already queued or sent. */
export function enqueueWake(paths: WakeQueuePaths, entry: WakeEntry): boolean {
  mkdirSync(paths.pending, { recursive: true });
  mkdirSync(paths.sent, { recursive: true });
  const name = `${safeName(entry.id)}.json`;
  if (
    existsSync(joinPath(PLAT, paths.pending, name)) ||
    claimFile(paths, name) !== undefined ||
    existsSync(joinPath(PLAT, paths.handed, name)) ||
    existsSync(joinPath(PLAT, paths.sent, name))
  )
    return false;
  const final = joinPath(PLAT, paths.pending, name);
  const tmp = joinPath(PLAT, paths.pending, `.${name}.${process.pid}.tmp`);
  refuseRealWrite(tmp, "the real fleet home");
  const received = new Date().toISOString();
  writeFileSync(tmp, JSON.stringify({ ...entry, received }));
  renameSync(tmp, final);
  return true;
}

/** A wake this machine handed over that is handed back: the First Mate is here now. */
export function wakeComesHome(paths: WakeQueuePaths, entry: WakeEntry): void {
  moveWakes(paths.handed, paths.pending, [entry]);
  enqueueWake(paths, entry);
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".json") && !n.startsWith("."))
      .sort();
  } catch {
    return [];
  }
}

function readEntry(file: string): WakeEntry | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as WakeEntry;
  } catch {
    return undefined;
  }
}

/** Whether this machine's queue has a wake: waiting (or being sent), or gone from it. */
export function wakeState(
  paths: WakeQueuePaths,
  id: string,
): "queued" | "sent" | undefined {
  const n = `${safeName(id)}.json`;
  const pending = () => existsSync(joinPath(PLAT, paths.pending, n));
  // In the order a wake moves, and pending once more: a failed send puts it back.
  if (pending() || claimFile(paths, n) !== undefined) return "queued";
  if (existsSync(joinPath(PLAT, paths.sent, n))) return "sent";
  return pending() ? "queued" : undefined;
}

/** The queued wakes, oldest first. */
export const listPending = (paths: WakeQueuePaths): WakeEntry[] =>
  listIn(paths.pending);

/** The wakes the First Mate's machine took over and has not sent yet, as far as is known here. */
export const listHanded = (paths: WakeQueuePaths): WakeEntry[] =>
  listIn(paths.handed);

/** Every wake this machine keeps: waiting, being sent, handed over, or gone from the queue. */
export const listWakes = (paths: WakeQueuePaths): WakeEntry[] =>
  [
    paths.pending,
    ...claimDirs(paths).map((d) => joinPath(PLAT, paths.sending, d)),
    paths.handed,
    paths.sent,
  ].flatMap(listIn);

function listIn(dir: string): WakeEntry[] {
  const out: WakeEntry[] = [];
  for (const n of names(dir)) {
    const e = readEntry(joinPath(PLAT, dir, n));
    if (e !== undefined) out.push(e);
  }
  return out.sort(
    (a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id),
  );
}

export function pendingCount(paths: WakeQueuePaths): number {
  return names(paths.pending).length;
}

/** Take the queued wakes (all, or those `take` picks) for delivery; only the caller that renames a file gets it. */
export function claimPending(
  paths: WakeQueuePaths,
  take: (entry: WakeEntry) => boolean = () => true,
): WakeEntry[] {
  const waiting = names(paths.pending);
  if (waiting.length === 0) return [];
  const dir = joinPath(PLAT, paths.sending, `${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const got: WakeEntry[] = [];
  for (const n of waiting) {
    const from = joinPath(PLAT, paths.pending, n);
    const to = joinPath(PLAT, dir, n);
    const e = readEntry(from);
    if (e !== undefined && !take(e)) continue;
    try {
      renameSync(from, to);
    } catch {
      continue; // another caller claimed it
    }
    if (e !== undefined) got.push(e);
  }
  dropEmpty(dir);
  return got.sort(
    (a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id),
  );
}

function claimDirs(paths: WakeQueuePaths): string[] {
  try {
    return readdirSync(paths.sending).filter((d) => /^\d+-\d+$/.test(d));
  } catch {
    return [];
  }
}

/** Removes a claim's folder once nothing is in it. */
function dropEmpty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // not empty, or gone
  }
}

/** Where a claimed wake's file is, when it is claimed. */
function claimFile(paths: WakeQueuePaths, name: string): string | undefined {
  return claimDirs(paths)
    .map((d) => joinPath(PLAT, paths.sending, d, name))
    .find((f) => existsSync(f));
}

function moveClaimed(
  paths: WakeQueuePaths,
  entries: readonly WakeEntry[],
  to: string,
): void {
  mkdirSync(to, { recursive: true });
  for (const e of entries) {
    const n = `${safeName(e.id)}.json`;
    const from = claimFile(paths, n);
    if (from === undefined) continue; // given back already
    try {
      renameSync(from, joinPath(PLAT, to, n));
    } catch {
      continue;
    }
    dropEmpty(joinPath(PLAT, from, ".."));
  }
}

/** Claimed wakes that were sent, or that nobody has to be told of. */
export function finishClaimed(
  paths: WakeQueuePaths,
  entries: readonly WakeEntry[],
): void {
  moveClaimed(paths, entries, paths.sent);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

/** Put wakes back in the queue whose process ended between claiming and sending them. Returns how many. */
export function giveBackClaims(
  paths: WakeQueuePaths,
  now: number = Date.now(),
): number {
  let n = 0;
  for (const d of claimDirs(paths)) {
    const [pid, at] = d.split("-").map(Number) as [number, number];
    if (alive(pid) && now - at < CLAIM_MS) continue;
    const dir = joinPath(PLAT, paths.sending, d);
    for (const f of names(dir))
      try {
        renameSync(joinPath(PLAT, dir, f), joinPath(PLAT, paths.pending, f));
        n++;
      } catch {
        // another process gave it back
      }
    dropEmpty(dir);
  }
  return n;
}

/** Take queued wakes that no longer hold out of the queue, without telling anyone. */
export function withdrawWakes(
  paths: WakeQueuePaths,
  drop: (entry: WakeEntry) => boolean,
): void {
  for (const n of names(paths.pending)) {
    const from = joinPath(PLAT, paths.pending, n);
    const e = readEntry(from);
    if (e === undefined || !drop(e)) continue;
    try {
      renameSync(from, joinPath(PLAT, paths.sent, n));
    } catch {
      // another caller claimed it
    }
  }
}

function moveWakes(
  from: string,
  to: string,
  entries: readonly WakeEntry[],
): void {
  if (entries.length === 0) return;
  mkdirSync(to, { recursive: true });
  for (const e of entries) {
    const n = `${safeName(e.id)}.json`;
    try {
      renameSync(joinPath(PLAT, from, n), joinPath(PLAT, to, n));
    } catch {
      // another process moved it
    }
  }
}

/** True for a stale-screen wake (id `stale-<address>-<since>`) whose terminal is not live in `terminals`. */
export function staleTerminalGone(
  entry: WakeEntry,
  terminals: readonly { address: string; state: string }[],
): boolean {
  // A handed one names a terminal of the machine it came from, which takes it back itself.
  if (entry.reason !== "stale-screen" || entry.from !== undefined) return false;
  const address = /^stale-(.+)-\d+$/.exec(entry.id)?.[1];
  return (
    address !== undefined &&
    !terminals.some((t) => t.address === address && t.state !== "finished")
  );
}

/** Put claimed wakes back in the queue after a failed send. */
export function releaseClaimed(
  paths: WakeQueuePaths,
  entries: readonly WakeEntry[],
): void {
  moveClaimed(paths, entries, paths.pending);
}

/** More wakes than this are told as a count, not item by item. */
const SUMMARY_OVER = 5;

/** How many of them are named: the newest. */
const SUMMARY_NAMES = 10;

/** A backlog as one short line: counts by state, how far back it goes, whose the newest are, where to look. */
function summariseWakes(entries: WakeEntry[]): string {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.state, (counts.get(e.state) ?? 0) + 1);
  const by = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${n} ${s}`)
    .join(", ");
  const oldest = entries.reduce(
    (m, e) => (e.ts < m ? e.ts : m),
    entries[0]?.ts ?? "",
  );
  // The owner's answers are never counted away: each is told with his words (task P10.SS1.SH1.T129).
  const answers = entries.filter((e) => e.reason === ANSWER_REASON);
  const told =
    answers.length === 0
      ? ""
      : ` The Fleet Admiral's answers: ${answers.map(wakeItem).join(" | ")}.`;
  const newest = entries
    .filter((e) => e.reason !== ANSWER_REASON)
    .reverse() // the queue is oldest first, so of wakes received in the same moment the later one comes first
    .sort((a, b) => waitsSince(b) - waitsSince(a))
    .slice(0, SUMMARY_NAMES)
    .map((e) => `${wakeWho(e)} (${e.state})`);
  const names =
    newest.length === 0
      ? ""
      : ` ${newest.length < entries.length - answers.length ? `The newest ${newest.length}` : "They are"}: ${newest.join(", ")}.`;
  return `Fleet wake: ${entries.length} items need you (${by}), the oldest from ${oldest}.${names}${told} Run fleetctl recover and fleetctl events to see where things stand.`;
}

/** The Task (or sender) a wake is about, short: `project/P1.SS1.SH1.T1`, without the berth's prefix. */
function wakeWho(e: WakeEntry): string {
  const who = e.ship ?? e.actor?.replace(/^cmd-/, "");
  return who === undefined ? e.spacedock : `${e.spacedock}/${who}`;
}

function wakeItem(e: WakeEntry): string {
  const who = e.actor === undefined ? e.spacedock : `${e.spacedock}/${e.actor}`;
  return `${e.ship === undefined ? "" : `Ship ${e.ship} `}${e.state} from ${who}: ${e.line}`;
}

/** One message for a batch of wakes, on a single line. */
export function formatWakeMessage(entries: WakeEntry[]): string {
  if (entries.length > SUMMARY_OVER) return summariseWakes(entries);
  const items = entries.map(wakeItem);
  const head =
    entries.length === 1
      ? "Fleet wake: 1 item needs you."
      : `Fleet wake: ${entries.length} items need you.`;
  return `${head} ${items.join(" | ")} Run fleetctl recover and fleetctl events to see where things stand.`;
}

// ---------------------------------------------------------------------------
// The stop hook (Claude Code)

/**
 * What `fleetctl wake hook` prints for a Claude Code Stop hook: when wakes are queued it
 * claims them and answers `{"decision":"block","reason":...}`, which makes Claude Code carry
 * on with that text instead of stopping, so nothing is typed into the terminal. With nothing
 * queued it prints nothing and the stop goes ahead.
 */
export function stopHookOutput(
  paths: WakeQueuePaths,
  closed?: (spacedock: string, task: string | undefined) => boolean,
  lessons = "",
  take?: (entry: WakeEntry) => boolean,
): string {
  const got = pruneWakes(claimPending(paths, take), closed);
  if (got.length === 0) return "";
  return JSON.stringify({
    decision: "block",
    reason: withLessons(formatWakeMessage(got), lessons),
  });
}

/** The hook events that end a step of a turn, not the turn. */
export const STEP_EVENTS: readonly string[] = [
  "PostToolUse",
  "PostToolUseFailure",
];
/** Claude Code cuts a hook's text at 10,000 characters. */
const STEP_MAX = 9_000;

/**
 * What `fleetctl wake hook` prints after a step of a working First Mate (task P30.SS2.SH5.T2): the wakes in `tell`,
 * claimed, as text Claude Code adds to the step's result. Before, they waited for the end of the turn. A batch too long
 * for one step stays queued for the Stop hook. `claimed` is what the caller finishes once the text is out.
 */
export function stepHookOutput(
  paths: WakeQueuePaths,
  event: string,
  tell: readonly WakeEntry[],
  closed?: (spacedock: string, task: string | undefined) => boolean,
): { text: string; claimed: WakeEntry[] } {
  const none = { text: "", claimed: [] };
  if (tell.length === 0) return none;
  if (formatWakeMessage([...tell]).length > STEP_MAX) return none;
  const ids = new Set(tell.map((e) => e.id));
  const claimed = claimPending(paths, (e) => ids.has(e.id));
  const got = pruneWakes(claimed, closed);
  if (got.length === 0) return { text: "", claimed };
  return {
    text: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: formatWakeMessage(got),
      },
    }),
    claimed,
  };
}

/** The wake message with the lessons block (src/lesson-wake.ts) after it, when there is one. */
export function withLessons(message: string, lessons: string): string {
  return lessons === "" ? message : `${message} ${lessons}`;
}

// ---------------------------------------------------------------------------
// Delivery

export type DeliveryResult =
  | { delivered: number }
  /** Taken over by the queue on the First Mate's machine. */
  | { handed: number }
  | {
      held:
        | "nothing-queued"
        | "no-first-mate"
        | "first-mate-elsewhere"
        | "not-idle"
        | "hook"
        | "settling"
        | "told-elsewhere"
        /** The First Mate's machine gave no receipt; tried again. */
        | "not-taken";
    };

/** Remembers since when the First Mate has been idle, across the watcher's delivery passes. */
export interface IdleTracker {
  since?: number;
  /** No hand-over is tried before this time, and whether that is because the fleetctl there is too old for one. */
  handAt?: number;
  handOld?: boolean;
  /** When the First Mate's machine was last asked after the wakes it took. */
  handedAt?: number;
}

const handedDue = (
  paths: WakeQueuePaths,
  idle: IdleTracker | undefined,
  now: number,
): boolean =>
  now - (idle?.handedAt ?? 0) >= HANDED_CHECK_MS &&
  names(paths.handed).length > 0;

/** Whether a delivery pass has anything to do: a wake waits here, or it is time to ask after the handed ones. */
export const deliveryDue = (
  paths: WakeQueuePaths,
  idle?: IdleTracker,
  now: number = Date.now(),
): boolean => pendingCount(paths) > 0 || handedDue(paths, idle, now);

/** How long the First Mate must have been idle before the watcher wakes it. */
export const WAKE_IDLE_MS = 60_000;
/**
 * The same for an owner's answer or a question of the Director's, which must reach it within a minute: only long
 * enough that the gap between two turns is not taken for idle. What else is queued goes with it, in the one message.
 */
export const SOON_IDLE_MS = 10_000;

export interface DeliveryOptions {
  /**
   * Leave wakes to the Stop hook while a Claude Code First Mate is working: its hook fires
   * when the turn ends. Default true. An idle Claude Code session has no turn to end, so it
   * is typed to like any other harness.
   */
  useStopHook?: boolean;
  /**
   * The long-lived watcher passes one so a wake is sent only once the First Mate has been idle
   * for `idleMs`. Without it (the `wake deliver` command) an idle First Mate is sent at once.
   */
  idle?: IdleTracker;
  idleMs?: number;
  now?: () => number;
  /** True for a task that is done: its queued stale-screen wakes are dropped, not sent. */
  closed?: (spacedock: string, task: string | undefined) => boolean;
  /** The lessons block to add to the wake (src/lesson-wake.ts); committed only once the wake is sent. */
  lessons?: () => Promise<{ text: string; commit: () => void }>;
  /** Leaves out what is over or was told already (src/wake-told.ts). */
  gate?: WakeGate;
}

/**
 * Drop what must not be told: a stale-screen wake for a task that is now done, and an item
 * identical to an earlier one in the same batch (the same words from the same place). What the
 * owner wrote is never dropped as identical: two answers with the same words are two answers.
 */
export function pruneWakes(
  entries: WakeEntry[],
  closed?: (spacedock: string, task: string | undefined) => boolean,
): WakeEntry[] {
  const seen = new Set<string>();
  const out: WakeEntry[] = [];
  for (const e of entries) {
    if (e.reason === "stale-screen" && closed?.(e.spacedock, e.actor)) continue;
    const key = JSON.stringify([e.spacedock, e.actor, e.ship, e.state, e.line]);
    if (seen.has(key) && e.reason !== ANSWER_REASON) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/**
 * One hand-over to the queue on the First Mate's machine. Undefined when the fleetctl there is too old for it: then
 * this machine sends by itself, as it did before.
 */
async function handOver(
  paths: WakeQueuePaths,
  machine: string,
  terminals: readonly { address: string; state: string }[],
  sendable: (e: WakeEntry) => boolean,
  o: DeliveryOptions,
): Promise<DeliveryResult | undefined> {
  const hand = o.gate?.hand;
  if (hand === undefined) return undefined;
  const now = (o.now ?? Date.now)();
  const idle: IdleTracker = o.idle ?? {};
  if (now < (idle.handAt ?? 0))
    return idle.handOld ? undefined : { held: "not-taken" };
  const stale = (e: WakeEntry) =>
    staleTerminalGone(e, terminals) ||
    (e.reason === "stale-screen" && o.closed?.(e.spacedock, e.actor) === true);
  withdrawWakes(paths, stale);
  const waiting = listPending(paths).filter(sendable).slice(0, HAND_MAX);
  const asking = handedDue(paths, idle, now) ? listHanded(paths) : [];
  const back = asking.filter(stale);
  const handed = asking.filter((e) => !stale(e));
  if (waiting.length === 0 && asking.length === 0)
    return { held: "nothing-queued" };
  let r: HandReceipt | undefined;
  try {
    r = await hand(machine, waiting, handed, back);
  } catch (e) {
    idle.handAt = now + HAND_RETRY_MS;
    idle.handOld = false;
    throw e;
  }
  if (r === undefined) {
    idle.handAt = now + HAND_OLD_MS;
    idle.handOld = true;
    return undefined;
  }
  if (asking.length > 0) idle.handedAt = now;
  const over = new Set(r.over.map((e) => e.id));
  const { states } = r;
  const at = (s: "queued" | "sent" | undefined) => (e: WakeEntry) =>
    !over.has(e.id) && states[e.id] === s;
  const isOver = (e: WakeEntry) => over.has(e.id);
  moveWakes(paths.pending, paths.sent, waiting.filter(isOver));
  moveWakes(paths.pending, paths.sent, waiting.filter(at("sent")));
  moveWakes(paths.pending, paths.handed, waiting.filter(at("queued")));
  moveWakes(paths.handed, paths.sent, [...back, ...handed.filter(isOver)]);
  moveWakes(paths.handed, paths.sent, handed.filter(at("sent")));
  // One that machine does not know (the First Mate moved, or the queue there was lost) waits here again.
  moveWakes(paths.handed, paths.pending, handed.filter(at(undefined)));
  if (waiting.some(at(undefined))) {
    idle.handAt = now + HAND_RETRY_MS;
    idle.handOld = false;
    return { held: "not-taken" };
  }
  const taken = waiting.filter((e) => !isOver(e)).length;
  return taken > 0 ? { handed: taken } : { held: "nothing-queued" };
}

/** The line Claude Code ends a turn with while an agent runs in the background, right above the prompt. */
const WAITS_FOR_AGENT =
  /Waiting for \d+ background agents? to finish\s*\n\s*─{10,}[^\n]*\n\s*❯/;

/**
 * Whether a Claude Code session that reports `working` has ended its turn (task P30.SS1.SH1.T113): it keeps that word
 * while anything it started runs in the background, and its Stop hook has fired already, so nothing else would tell it.
 * With shells and monitors it says so in the status ("1 shell still running"), and takes that back when a turn starts.
 * With an agent only the screen says it. A screen that cannot be read counts as a turn in progress.
 */
export async function turnEnded(
  client: Pick<HcClient, "call">,
  t: Terminal,
): Promise<boolean> {
  if (t.status?.app !== "claude-code") return false;
  if (STILL_RUNNING.test(t.status.msg ?? "")) return true;
  if (!Object.values(t.records ?? {}).some((r) => r.state === "working"))
    return false;
  try {
    const { text } = await createTerminalOps(client).read(t.address);
    return WAITS_FOR_AGENT.test(text);
  } catch {
    return false;
  }
}

/**
 * Deliver the queued wakes to the First Mate's terminal (the one labelled
 * `fleet.role=first-mate`) only while it is idle or its turn has ended (`turnEnded`); otherwise hold them. A failed
 * send puts them back. A First Mate on another machine gets them through the queue there
 * (`handOver`), whatever it is doing. It is never sent this machine's sweep wake, since its own watcher sweeps; that wake stays queued (task P30.SS1.SH1.T35).
 */
export async function deliverWakes(
  client: Pick<HcClient, "call">,
  paths: WakeQueuePaths,
  o: DeliveryOptions = {},
): Promise<DeliveryResult> {
  giveBackClaims(paths);
  if (!deliveryDue(paths, o.idle, (o.now ?? Date.now)())) {
    if (o.idle !== undefined) o.idle.since = undefined;
    return { held: "nothing-queued" };
  }
  const { terminals } = await client.call("terminal.list", {});
  const mate = terminals.find(
    (t) => t.labels?.[ROLE_LABEL] === FIRST_MATE_ROLE && t.state !== "finished",
  );
  if (mate === undefined) {
    if (o.idle !== undefined) o.idle.since = undefined;
    return { held: "no-first-mate" };
  }
  const elsewhere = mate.address.includes("/");
  const sendable = (e: WakeEntry) => !elsewhere || e.reason !== SWEEP_REASON;
  if (elsewhere) {
    const r = await handOver(
      paths,
      mate.address.slice(0, mate.address.indexOf("/")),
      terminals,
      sendable,
      o,
    );
    if (r !== undefined) return r;
  } else if (pendingCount(paths) === 0) {
    // Only handed ones, and the First Mate is here now: the machine that has them hands them on.
    if (o.idle !== undefined) {
      o.idle.since = undefined;
      o.idle.handedAt = (o.now ?? Date.now)();
    }
    return { held: "nothing-queued" };
  }
  if (elsewhere && !listPending(paths).some(sendable)) {
    if (o.idle !== undefined) o.idle.since = undefined;
    return { held: "first-mate-elsewhere" };
  }
  // An agent that ended in a shell leaves its last status there: such a shell is never typed into (P30.SS1.SH1.T96).
  const state = onlyShellIn(mate) ? "exited" : agentState(mate);
  if (
    state !== "idle" &&
    !(state === "working" && (await turnEnded(client, mate)))
  ) {
    if (o.idle !== undefined) o.idle.since = undefined;
    const hook =
      (o.useStopHook ?? true) &&
      state === "working" &&
      mate.labels?.[CLASS_LABEL] === "claude-code";
    return { held: hook ? "hook" : "not-idle" };
  }
  if (o.idle !== undefined) {
    const now = (o.now ?? Date.now)();
    o.idle.since ??= now;
    const full = o.idleMs ?? WAKE_IDLE_MS;
    const soon = listPending(paths).some(
      (e) =>
        e.reason === DIRECTOR_QUESTION_REASON || e.reason === ANSWER_REASON,
    );
    if (now - o.idle.since < (soon ? Math.min(full, SOON_IDLE_MS) : full))
      return { held: "settling" };
  }
  // Asked before anything is claimed: another machine may take a while to answer.
  const asked = await o.gate?.ask(
    listPending(paths).filter(sendable),
    elsewhere ? mate.address.slice(0, mate.address.indexOf("/")) : undefined,
  );
  if (asked !== undefined && asked.drop.length > 0) {
    const drop = new Set(asked.drop.map((e) => e.id));
    withdrawWakes(paths, (e) => drop.has(e.id));
  }
  const tell = asked && new Set(asked.tell.map((e) => e.id));
  const claimed = claimPending(
    paths,
    (e) => sendable(e) && (tell === undefined || tell.has(e.id)),
  );
  const got = pruneWakes(
    claimed.filter((e) => !staleTerminalGone(e, terminals)),
    o.closed,
  );
  if (got.length === 0) {
    finishClaimed(paths, claimed);
    await asked?.settle([]);
    // What is left is being told by another machine: kept until that is certain.
    const waits =
      asked !== undefined && listPending(paths).some((e) => sendable(e));
    return { held: waits ? "told-elsewhere" : "nothing-queued" };
  }
  let block = { text: "", commit: () => {} };
  try {
    if (o.lessons !== undefined) block = await o.lessons();
    // `if: idle` makes the core refuse the text when the status changed since the check. It matches only the
    // core's raw word "idle": a First Mate in "done" (idle to agentState) was refused with status_mismatch on
    // every pass, so the wakes never left (task P1.SS2.SH1.T10, the Mac watcher's log); "done" is sent unguarded,
    // as the supervisor's nudges are (sendNudgeOptions).
    await createTerminalOps(client).send(
      mate.address,
      withLessons(formatWakeMessage(got), block.text),
      {
        ...(mate.status?.state === "idle" ? { if: "idle" as const } : {}),
        guard: "program",
      },
    );
  } catch (e) {
    releaseClaimed(paths, claimed);
    await asked?.settle([]);
    throw e;
  }
  finishClaimed(paths, claimed);
  block.commit();
  await asked?.settle(claimed);
  return { delivered: got.length };
}
