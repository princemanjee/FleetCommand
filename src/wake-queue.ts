// Wake queue and delivery (plan task 50). The watcher classifies each ledger record with the
// rules in src/wake.ts; an actionable one is appended to a durable queue, and delivery drains
// the queue into the First Mate's terminal when that terminal is idle. State lives in
// `<fleet home>/watcher/wake/`:
//   pending/<id>.json  a wake not yet delivered (written to a temp file and renamed, so a
//                      reader never sees half a wake)
//   sent/<id>.json     a wake that has been claimed for delivery
// Claiming is a rename from pending to sent, which only one caller can win, so the stop hook
// and the delivery step can never send the same wake twice. A wake is named after its ledger
// record id, so a record the watcher handles twice (a kill between handling and saving its
// position) is queued once. If a send fails the claimed wakes go back to pending.
// Standard library only.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { agentState, CLASS_LABEL } from "./adapters.ts";
import { DOCS_PUBLISH_FAILED_EVENT } from "./docs-publish-auto.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { LedgerRecord } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { REPORT_KIND } from "./report.ts";
import { SHIP_STATUS_KIND } from "./ship-report.ts";
import { VICE_FINDING_KIND } from "./vice-admiral.ts";
import { classifyWake } from "./wake.ts";

const PLAT = { platform: process.platform as Platform };

/** The `fleet.role` label value that marks the First Mate's terminal. */
export const FIRST_MATE_ROLE = "first-mate";
export const ROLE_LABEL = "fleet.role";
/** The ledger kind of a Ship's used-up budget shield (src/shield.ts). */
export const BUDGET_KIND = "budget.exceeded";
/** The wake reason and state of a timed sweep that found a change (src/change-check.ts). */
export const SWEEP_REASON = "sweep";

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
}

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
}

export interface WakeQueuePaths {
  dir: string;
  pending: string;
  sent: string;
}

export function wakeQueuePaths(fleetHome: string): WakeQueuePaths {
  const dir = joinPath(PLAT, fleetHome, "watcher", "wake");
  return {
    dir,
    pending: joinPath(PLAT, dir, "pending"),
    sent: joinPath(PLAT, dir, "sent"),
  };
}

const safeName = (id: string): string => id.replace(/[^A-Za-z0-9._-]/g, "_");

/** The wake a ledger record calls for, or undefined when the rules absorb it. */
export function wakeFromRecord(
  spacedock: string,
  record: LedgerRecord,
): WakeEntry | undefined {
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
    state,
    line: text,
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
    existsSync(joinPath(PLAT, paths.sent, name))
  )
    return false;
  const final = joinPath(PLAT, paths.pending, name);
  const tmp = joinPath(PLAT, paths.pending, `.${name}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(entry));
  renameSync(tmp, final);
  return true;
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

/** The queued wakes, oldest first. */
export function listPending(paths: WakeQueuePaths): WakeEntry[] {
  const out: WakeEntry[] = [];
  for (const n of names(paths.pending)) {
    const e = readEntry(joinPath(PLAT, paths.pending, n));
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
  mkdirSync(paths.sent, { recursive: true });
  const got: WakeEntry[] = [];
  for (const n of names(paths.pending)) {
    const from = joinPath(PLAT, paths.pending, n);
    const to = joinPath(PLAT, paths.sent, n);
    const e = readEntry(from);
    if (e !== undefined && !take(e)) continue;
    try {
      renameSync(from, to);
    } catch {
      continue; // another caller claimed it
    }
    if (e !== undefined) got.push(e);
  }
  return got.sort(
    (a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id),
  );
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

/** True for a stale-screen wake (id `stale-<address>-<since>`) whose terminal is not live in `terminals`. */
export function staleTerminalGone(
  entry: WakeEntry,
  terminals: readonly { address: string; state: string }[],
): boolean {
  if (entry.reason !== "stale-screen") return false;
  const address = /^stale-(.+)-\d+$/.exec(entry.id)?.[1];
  return (
    address !== undefined &&
    !terminals.some((t) => t.address === address && t.state !== "finished")
  );
}

/** Put claimed wakes back in the queue after a failed send. */
export function releaseClaimed(
  paths: WakeQueuePaths,
  entries: WakeEntry[],
): void {
  for (const e of entries) {
    const n = `${safeName(e.id)}.json`;
    try {
      renameSync(
        joinPath(PLAT, paths.sent, n),
        joinPath(PLAT, paths.pending, n),
      );
    } catch {
      // already gone
    }
  }
}

/** More wakes than this are told as a count, not item by item. */
const SUMMARY_OVER = 5;

/** A backlog as one short line: counts by state, how far back it goes, where to look. */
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
  const answers = entries.filter((e) => e.reason === "owner-answer");
  const told =
    answers.length === 0
      ? ""
      : ` The Fleet Admiral's answers: ${answers.map(wakeItem).join(" | ")}.`;
  return `Fleet wake: ${entries.length} items need you (${by}), the oldest from ${oldest}.${told} Run fleetctl recover and fleetctl events to see where things stand.`;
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

/** The wake message with the lessons block (src/lesson-wake.ts) after it, when there is one. */
export function withLessons(message: string, lessons: string): string {
  return lessons === "" ? message : `${message} ${lessons}`;
}

// ---------------------------------------------------------------------------
// Delivery

export type DeliveryResult =
  | { delivered: number }
  | {
      held:
        | "nothing-queued"
        | "no-first-mate"
        | "first-mate-elsewhere"
        | "not-idle"
        | "hook"
        | "settling"
        | "told-elsewhere";
    };

/** Remembers since when the First Mate has been idle, across the watcher's delivery passes. */
export interface IdleTracker {
  since?: number;
}

/** How long the First Mate must have been idle before the watcher wakes it. */
export const WAKE_IDLE_MS = 60_000;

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
 * identical to an earlier one in the same batch (the same words from the same place).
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
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/**
 * Deliver the queued wakes to the First Mate's terminal (the one labelled
 * `fleet.role=first-mate`) only while its status is idle; otherwise hold them. A failed
 * send puts them back. A First Mate on another machine is never sent this machine's sweep wake,
 * since its own watcher sweeps; that wake stays queued (task P30.SS1.SH1.T35).
 */
export async function deliverWakes(
  client: Pick<HcClient, "call">,
  paths: WakeQueuePaths,
  o: DeliveryOptions = {},
): Promise<DeliveryResult> {
  if (pendingCount(paths) === 0) {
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
  if (elsewhere && !listPending(paths).some(sendable)) {
    if (o.idle !== undefined) o.idle.since = undefined;
    return { held: "first-mate-elsewhere" };
  }
  const state = agentState(mate);
  if (state !== "idle") {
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
    if (now - o.idle.since < (o.idleMs ?? WAKE_IDLE_MS))
      return { held: "settling" };
  }
  // Asked before anything is claimed: another machine may take a while to answer, and a wake that is claimed when
  // this process ends is never sent.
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
    await asked?.settle([]);
    // What is left is being told by another machine: kept until that is certain.
    const waits =
      asked !== undefined && listPending(paths).some((e) => sendable(e));
    return { held: waits ? "told-elsewhere" : "nothing-queued" };
  }
  const block =
    o.lessons === undefined
      ? { text: "", commit: () => {} }
      : await o.lessons();
  try {
    // `if: idle` makes the core refuse the text when the status changed since the check. It matches only the
    // core's raw word "idle": a First Mate in "done" (idle to agentState) was refused with status_mismatch on
    // every pass, so the wakes never left (task P1.SS2.SH1.T10, the Mac watcher's log); "done" is sent unguarded,
    // as the supervisor's nudges are (sendNudgeOptions).
    await createTerminalOps(client).send(
      mate.address,
      withLessons(formatWakeMessage(got), block.text),
      mate.status?.state === "idle" ? { if: "idle" } : {},
    );
  } catch (e) {
    releaseClaimed(paths, got);
    await asked?.settle([]);
    throw e;
  }
  block.commit();
  await asked?.settle(claimed);
  return { delivered: got.length };
}
