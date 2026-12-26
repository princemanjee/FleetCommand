// The change check (task P15.SS1.SH1.T1; spec .scratch/cloudroom-integration/spec.md, "Change check (watcher)").
// Cloudroom's Director wakes its supervisor only when something it watches has changed. FleetCommand's First Mate
// now works the same way: besides the event wakes (terminal reports, budget, Vice Admiral findings, which still wake
// at once), the watcher runs a timed sweep every `supervisor_sweep_minutes` (fleet settings, default 30) so a stuck
// Commander is never forgotten, but the sweep wakes the First Mate only when the watched state changed since the last
// wake it was given. A sweep with nothing new costs no tokens: it appends `supervisor.sweep_skipped` with a running
// count to each registered spacedock's ledger instead.
//
// What is watched, per registered spacedock: the state of every open Task in its plan, the state of every Commander
// terminal the core shows, its open held decisions and its unacknowledged inbox messages; and, fleet-wide, the wakes
// still queued for the First Mate (sweep wakes left out, so a sweep never sees its own wake as a change).
// `watchedState` gathers it with file reads only (the Commanders' terminals are passed in by the caller, which holds
// the core connection); `fingerprint` is a pure hash of it.
//
// The baseline (`<fleet home>/watcher/sweep.json`) is the watched state at the last wake the First Mate was given: set
// when the watcher delivers wakes and when a sweep queues one, and taken silently the first time a watcher runs on a
// fleet home. Standard library only.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { agentState } from "./adapters.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import { readFleetSettings, spacedockMirrorDir } from "./fleet-home.ts";
import type { Terminal } from "./herdr/types.ts";
import { openHolds } from "./hold.ts";
import { inboxTasks, listInbox } from "./inbox.ts";
import { appendEvent } from "./ledger.ts";
import { readPlan } from "./plan-store.ts";
import {
  enqueueWake,
  FIRST_MATE_ROLE,
  listPending,
  SWEEP_REASON,
  type WakeEntry,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The ledger kind of a sweep the change check skipped. */
export const SWEEP_SKIPPED_KIND = "supervisor.sweep_skipped";
export { SWEEP_REASON };
/** The default sweep interval, in minutes (the fleet setting `supervisor_sweep_minutes`). */
export const DEFAULT_SWEEP_MINUTES = 30;

/** What the First Mate watches. Every map is keyed so the same state always serialises the same way. */
export interface WatchedState {
  /** `<spacedock>/<task>` → plan status, for every Task not done. */
  tasks: Record<string, string>;
  /** `<spacedock>/<task>` → agent state, for every Commander terminal the core shows. */
  commanders: Record<string, string>;
  /** `<spacedock>/<decision>` → hold state, for every open held decision. */
  holds: Record<string, string>;
  /** `<spacedock>/<task>` → unacknowledged inbox message numbers, for every inbox with any. */
  inbox: Record<string, string>;
  /** Ids of the wakes still queued for the First Mate, sweep wakes left out. */
  queue: string[];
}

export const PARTS = [
  "tasks",
  "commanders",
  "holds",
  "inbox",
  "queue",
] as const;
export type Part = (typeof PARTS)[number];

const PART_WORDS: Record<Part, string> = {
  tasks: "Task state",
  commanders: "Commander state",
  holds: "held decision",
  inbox: "inbox",
  queue: "queued wake",
};

const plural = (word: string): string =>
  word.endsWith("x") ? `${word}es` : `${word}s`;

/** Sorted keys, so two equal states give the same text whatever order they were gathered in. */
function sortedRecord(r: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(r).sort()) out[k] = r[k] as string;
  return out;
}

/** The canonical text of a watched state. */
export function canonical(s: WatchedState): string {
  return JSON.stringify({
    tasks: sortedRecord(s.tasks),
    commanders: sortedRecord(s.commanders),
    holds: sortedRecord(s.holds),
    inbox: sortedRecord(s.inbox),
    queue: [...s.queue].sort(),
  });
}

/** The fingerprint of a watched state: a hash of its canonical text. Pure. */
export function fingerprint(s: WatchedState): string {
  return createHash("sha256").update(canonical(s)).digest("hex").slice(0, 16);
}

/** How many entries of each part differ between two states (added, removed or changed). Pure. */
export function changedParts(
  before: WatchedState,
  after: WatchedState,
): Partial<Record<Part, number>> {
  const out: Partial<Record<Part, number>> = {};
  for (const p of PARTS) {
    let n = 0;
    if (p === "queue") {
      const a = new Set(before.queue);
      const b = new Set(after.queue);
      for (const x of a) if (!b.has(x)) n++;
      for (const x of b) if (!a.has(x)) n++;
    } else {
      const a = before[p];
      const b = after[p];
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (a[k] !== b[k]) n++;
    }
    if (n > 0) out[p] = n;
  }
  return out;
}

/** "2 Commander states, 1 held decision" for a change. */
export function describeChange(c: Partial<Record<Part, number>>): string {
  return PARTS.filter((p) => (c[p] ?? 0) > 0)
    .map((p) => {
      const n = c[p] as number;
      return `${n} ${n === 1 ? PART_WORDS[p] : plural(PART_WORDS[p])}`;
    })
    .join(", ");
}

export interface Spacedock {
  name: string;
  path: string;
}

/** Gather the watched state from the registered spacedocks, the core's terminals and the wake queue. */
export function watchedState(
  spacedocks: readonly Spacedock[],
  terminals: readonly Terminal[],
  wakes: WakeQueuePaths,
): WatchedState {
  const s: WatchedState = {
    tasks: {},
    commanders: {},
    holds: {},
    inbox: {},
    queue: [],
  };
  for (const d of spacedocks) {
    try {
      // A held decision is a Task-level item too; it is watched under `holds`.
      for (const i of readPlan(d.path)?.items ?? [])
        if (i.level === "task" && i.status !== "done" && i.hold === undefined)
          s.tasks[`${d.name}/${i.id}`] = i.status;
    } catch {
      // an unreadable plan is watched as empty
    }
    try {
      for (const h of openHolds(d.path)) s.holds[`${d.name}/${h.id}`] = h.state;
    } catch {
      // no plan, no holds
    }
    try {
      for (const t of inboxTasks(d.path)) {
        const nums = listInbox(d.path, t).map((m) => m.num);
        if (nums.length > 0) s.inbox[`${d.name}/${t}`] = nums.join(",");
      }
    } catch {
      // an inbox that cannot be read is watched as empty
    }
  }
  // The core lists its own terminals and each connected machine's (`machine/t7`). A Commander seen from two
  // Sectors (or listed twice) is one Commander: one entry per spacedock/task, a live one over a finished one,
  // the lowest address on a tie, so the choice does not depend on list order.
  const picked = new Map<string, Terminal>();
  for (const t of terminals) {
    if (t.labels?.[LABEL_ROLE] !== "commander") continue;
    const task = t.labels?.[LABEL_TASK];
    if (task === undefined) continue;
    const key = `${t.labels?.[LABEL_SPACEDOCK] ?? "?"}/${task}`;
    const cur = picked.get(key);
    const live = (x: Terminal) => x.state !== "finished";
    if (
      cur === undefined ||
      (live(t) && !live(cur)) ||
      (live(t) === live(cur) && t.address < cur.address)
    )
      picked.set(key, t);
  }
  for (const [key, t] of picked) s.commanders[key] = agentState(t);
  s.queue = listPending(wakes)
    .filter((e) => e.reason !== SWEEP_REASON)
    .map((e) => e.id);
  return s;
}

// ---------------------------------------------------------------------------
// The baseline and the running count

export interface SweepRecord {
  /** The watched state at the last wake the First Mate was given. */
  state: WatchedState;
  fingerprint: string;
  /** When the baseline was taken. */
  at: string;
  /** Sweeps skipped on this fleet home, all told. */
  skipped: number;
  /** Sweeps skipped since the last sweep wake. */
  sinceWake: number;
}

export function sweepFile(fleetHome: string): string {
  return join(fleetHome, "watcher", "sweep.json");
}

export function readSweep(fleetHome: string): SweepRecord | undefined {
  try {
    const v = JSON.parse(
      readFileSync(sweepFile(fleetHome), "utf8"),
    ) as SweepRecord;
    return typeof v.fingerprint === "string" && v.state !== undefined
      ? {
          ...v,
          skipped: Number(v.skipped) || 0,
          sinceWake: Number(v.sinceWake) || 0,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

function writeSweep(fleetHome: string, r: SweepRecord): void {
  const file = sweepFile(fleetHome);
  mkdirSync(join(fleetHome, "watcher"), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(r)}\n`);
  renameSync(tmp, file);
}

/** Make `state` the baseline: the First Mate was just given a wake. Keeps the running count. */
export function setBaseline(
  fleetHome: string,
  state: WatchedState,
  now: Date = new Date(),
): void {
  const old = readSweep(fleetHome);
  writeSweep(fleetHome, {
    state,
    fingerprint: fingerprint(state),
    at: now.toISOString(),
    skipped: old?.skipped ?? 0,
    sinceWake: 0,
  });
}

/** Take wakes that left the queue untold out of the baseline, so a sweep does not tell their going as a change. */
export function forgetQueued(fleetHome: string, ids: readonly string[]): void {
  const old = readSweep(fleetHome);
  if (old === undefined || !old.state.queue.some((id) => ids.includes(id)))
    return;
  const state = {
    ...old.state,
    queue: old.state.queue.filter((id) => !ids.includes(id)),
  };
  writeSweep(fleetHome, { ...old, state, fingerprint: fingerprint(state) });
}

/** Take a baseline only when this fleet home has none: a first start tells no backlog. */
export function ensureBaseline(
  fleetHome: string,
  state: () => WatchedState,
  now: Date = new Date(),
): boolean {
  if (existsSync(sweepFile(fleetHome)) && readSweep(fleetHome) !== undefined)
    return false;
  setBaseline(fleetHome, state(), now);
  return true;
}

/**
 * True when a live First Mate runs on this watcher's own core (its address has no `machine/`). Only that watcher
 * sweeps. A list with no First Mate in it says nothing about where it is: a machine whose link to the First Mate's
 * is down sees none, and must not sweep, or its wake waits in its queue and is sent when the link is back (task
 * P30.SS1.SH1.T35: seven containers sent the same sweep that way).
 */
export function firstMateIsHere(terminals: readonly Terminal[]): boolean {
  return terminals.some(
    (t) =>
      t.labels?.[LABEL_ROLE] === FIRST_MATE_ROLE &&
      t.state !== "finished" &&
      !t.address.includes("/"),
  );
}

/**
 * True when the list shows the First Mate on another machine than this watcher's core (its address is `machine/t7`).
 * False when the list shows none, so it does not say the First Mate is here: `firstMateIsHere` does.
 */
export function firstMateIsRemote(terminals: readonly Terminal[]): boolean {
  const mate = terminals.find(
    (t) => t.labels?.["fleet.role"] === "first-mate" && t.state !== "finished",
  );
  return mate !== undefined && mate.address.includes("/");
}

/** The sweep interval in ms from the fleet settings; `null` when the setting turns the sweep off (0). */
export function sweepEveryMs(fleetHome: string): number | null {
  const m =
    readFleetSettings(fleetHome)?.supervisor_sweep_minutes ??
    DEFAULT_SWEEP_MINUTES;
  return m <= 0 ? null : m * 60_000;
}

// ---------------------------------------------------------------------------
// One sweep

export type SweepResult =
  | { woke: true; fingerprint: string; change: string; wake: WakeEntry }
  | { woke: false; fingerprint: string; skipped: number; sinceWake: number };

export interface SweepOptions {
  fleetHome: string;
  spacedocks: readonly Spacedock[];
  terminals: readonly Terminal[];
  wakes: WakeQueuePaths;
  /** The interval, for the record. */
  everyMinutes?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

/**
 * One timed sweep: gather the watched state and compare it with the baseline. Changed: queue one sweep wake (a sweep
 * wake still waiting is replaced, so the First Mate is told once) and make this state the baseline. Unchanged: queue
 * nothing and append `supervisor.sweep_skipped` with the running count to every registered spacedock's ledger.
 */
export async function sweepPass(o: SweepOptions): Promise<SweepResult> {
  const now = (o.now ?? (() => new Date()))();
  const state = watchedState(o.spacedocks, o.terminals, o.wakes);
  const fp = fingerprint(state);
  const base = readSweep(o.fleetHome);
  if (base === undefined || base.fingerprint !== fp) {
    const change =
      base === undefined
        ? "no earlier sweep on record"
        : describeChange(changedParts(base.state, state));
    withdrawWakes(o.wakes, (e) => e.reason === SWEEP_REASON);
    const wake: WakeEntry = {
      id: `sweep-${now.getTime()}-${fp}`,
      ts: now.toISOString(),
      spacedock: "fleet",
      state: SWEEP_REASON,
      line: `timed sweep: what you watch changed since your last wake (${change})`,
      reason: SWEEP_REASON,
    };
    enqueueWake(o.wakes, wake);
    setBaseline(o.fleetHome, state, now);
    return { woke: true, fingerprint: fp, change, wake };
  }
  const skipped = base.skipped + 1;
  const sinceWake = base.sinceWake + 1;
  writeSweep(o.fleetHome, { ...base, skipped, sinceWake });
  for (const d of o.spacedocks) {
    try {
      await appendEvent(
        d.path,
        {
          kind: SWEEP_SKIPPED_KIND,
          actor: "watcher",
          data: {
            fingerprint: fp,
            count: skipped,
            since_wake: sinceWake,
            baseline_at: base.at,
            ...(o.everyMinutes === undefined
              ? {}
              : { every_minutes: o.everyMinutes }),
          },
        },
        { mirrorDir: spacedockMirrorDir(d.path, { fleetHome: o.fleetHome }) },
      );
    } catch (e) {
      o.log?.(
        `sweep record ${d.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return { woke: false, fingerprint: fp, skipped, sinceWake };
}
