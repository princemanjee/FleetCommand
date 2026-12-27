// The change check (task P15.SS1.SH1.T1) and what a timed sweep tells (task P30.SS1.SH1.T77).
// Besides the event wakes (reports, budget, Vice Admiral findings), which go at once, the watcher runs a timed sweep
// every `supervisor_sweep_minutes` (fleet settings, default 30), so nothing that waits is forgotten.
//
// A sweep used to wake the First Mate whenever anything it watches had changed ("3 Commander states"), so it was woken
// all day by agents at work and by its own orders. Now a sweep wakes it only for something that needs it (`needsNow`):
//   - a Task ready to start;
//   - an open question;
//   - an agent that ended without a report;
//   - a landing that stopped.
// The line names each. Each is told once: `watcher/sweep.json` keeps what a sweep told and in which wake, and what
// another wake told already is left out. A thing that ends and comes back is told again, and so is everything when the
// file is lost: a repeat costs less than a lost wake. A sweep with nothing to tell appends `supervisor.sweep_skipped`
// with a running count to each registered spacedock's ledger instead.
//
// The watched state (`watchedState`, its hash `fingerprint`) stays on record as it was at the last wake the First Mate
// was given, for the skipped record and the watcher's log. It wakes no one. Standard library only.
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
import { onlyShellIn } from "./agent-here.ts";
import {
  DISPATCH_EVENT,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "./dispatch.ts";
import { readFleetSettings, spacedockMirrorDir } from "./fleet-home.ts";
import type { Terminal } from "./herdr/types.ts";
import { openHolds } from "./hold.ts";
import { asleepOf, WAKE_EVENT } from "./idle-sleep.ts";
import { inboxTasks, listInbox } from "./inbox.ts";
import { LAND_OVERDUE_MS, readLandQueue } from "./land.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { type Plan, readPlan } from "./plan-store.ts";
import { isQuestionWake } from "./question-wakes.ts";
import { REPORT_KIND, RESOLVED } from "./report.ts";
import { REPORT_SOURCE } from "./reported-decisions.ts";
import { RESUME_EVENT } from "./resume.ts";
import {
  readSupervisorControl,
  readyTasksFor,
  SUPERVISOR_GAVE_UP_KIND,
} from "./supervisor.ts";
import { taskHistory } from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";
import {
  enqueueWake,
  FIRST_MATE_ROLE,
  listPending,
  listWakes,
  SWEEP_REASON,
  type WakeEntry,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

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
  /** What sweeps told and is still so: the thing's id, and the wake it was told in (`other`: not a sweep's). */
  told?: Record<string, string>;
  /** The agents the last sweep saw that have no start on record on this machine, by `<spacedock>/<task>`. */
  agents?: Record<string, SeenAgent>;
}

/** An agent's terminal and when it was opened (ms). */
export interface SeenAgent {
  address: string;
  since: number;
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
    ...(old?.told === undefined ? {} : { told: old.told }),
    ...(old?.agents === undefined ? {} : { agents: old.agents }),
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

/** Take a baseline only when this fleet home has none. */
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
// What needs the First Mate

export type NeedKind = "ready" | "question" | "ended" | "landing";

/** One thing that needs the First Mate. */
export interface Need {
  /** The same for as long as it is the same thing; another start, landing or question has another. */
  id: string;
  spacedock: string;
  kind: NeedKind;
  /** How the wake names it. */
  text: string;
}

const NEED_WORDS: Record<NeedKind, string> = {
  ready: "ready to start",
  question: "open question",
  ended: "agent ended without a report",
  landing: "landing stopped",
};

/** The watcher's own wake for a landing comes at `LAND_OVERDUE_MS`; the sweep names one that wake did not. */
const LANDING_GRACE_MS = LAND_OVERDUE_MS + 2 * 60_000;
const MAX_TEXT = 100;
/** In `told`: another wake than a sweep's told it. */
const TOLD_BY_OTHER = "other";

const short = (text: string): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT - 3)}...` : one;
};
const same = (a: unknown, b: string): boolean =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

function lastIndex<T>(list: readonly T[], is: (x: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (is(list[i] as T)) return i;
  return -1;
}

/** The record a Task's agent was last started by: a dispatch, a resume or a wake from sleep. */
function lastStart(records: readonly LedgerRecord[], task: string): number {
  return lastIndex(
    records,
    (r) =>
      (r.kind === DISPATCH_EVENT ||
        r.kind === RESUME_EVENT ||
        r.kind === WAKE_EVENT) &&
      same(r.data?.task, task),
  );
}

/** Whether the latest report says how the Task stands. A `working`, or a question answered since, does not. */
function reported(records: readonly LedgerRecord[], task: string): boolean {
  const { reports } = taskHistory(records, task);
  const at = lastIndex(reports, (r) => r.state !== RESOLVED);
  const last = reports[at];
  if (last === undefined || last.state === "working") return false;
  return !reports
    .slice(at + 1)
    .some((r) => last.key !== undefined && r.key === last.key);
}

/** An agent's program runs in it. Where that cannot be told it counts as running. */
const runs = (t: Terminal): boolean =>
  t.state !== "finished" && !onlyShellIn(t);

const isCommander = (t: Terminal, dock: string, task: string): boolean =>
  t.labels?.[LABEL_ROLE] === "commander" &&
  same(t.labels?.[LABEL_SPACEDOCK], dock) &&
  same(t.labels?.[LABEL_TASK], task);

const needId = (kind: NeedKind, dock: string, key: string): string =>
  `${kind}:${dock}/${key}`;

/** `mac` for `mac/t7`; empty for a terminal of this machine. */
const machineOf = (t: { address: string }): string =>
  t.address.slice(0, Math.max(0, t.address.indexOf("/")));

export interface NeedsInput {
  fleetHome: string;
  spacedocks: readonly Spacedock[];
  terminals: readonly Terminal[];
  wakes: WakeQueuePaths;
  now?: Date;
  /** The agents the last sweep saw (`Needs.agents`). */
  agents?: Record<string, SeenAgent>;
}

export interface Needs {
  needs: Need[];
  /** The agents without a start on record here, by `<spacedock>/<task>`, for the next sweep. */
  agents: Record<string, SeenAgent>;
  /** Ids of those another wake than a sweep's told, or is about to tell. Reads every kept wake. */
  toldElsewhere: (among: readonly Need[]) => Set<string>;
  /** Spacedocks of which something could not be read: what was told of them stays told. */
  unread: Set<string>;
  /** Ids of agents whose machine cannot be seen now: one told stays told. */
  unsure: Set<string>;
}

/** Everything that needs the First Mate now, told or not. */
export function needsNow(o: NeedsInput): Needs {
  const now = (o.now ?? new Date()).getTime();
  const needs: Need[] = [];
  const unread = new Set<string>();
  const unsure = new Set<string>();
  /** How to know a need in another wake. */
  const inWake = new Map<string, (e: WakeEntry) => boolean>();
  const { manualStops } = readSupervisorControl(o.fleetHome);
  const agents: Record<string, SeenAgent> = {};
  /** The machines the list shows; this one always. */
  const machines = new Set(["", ...o.terminals.map(machineOf)]);

  for (const d of o.spacedocks) {
    const add = (
      kind: NeedKind,
      key: string,
      text: string,
      known?: (e: WakeEntry) => boolean,
    ) => {
      const id = needId(kind, d.name, key);
      needs.push({ id, spacedock: d.name, kind, text });
      if (known !== undefined) inWake.set(id, known);
    };
    const look = (what: () => void) => {
      try {
        what();
      } catch {
        unread.add(d.name);
      }
    };

    let plan: Plan | undefined;
    look(() => {
      plan = readPlan(d.path);
      if (plan === undefined) return;
      for (const i of readyTasksFor(plan))
        if (i.hold === undefined) add("ready", i.id, i.id);
    });

    look(() => {
      for (const h of openHolds(d.path)) {
        if (h.state !== "open") continue;
        // A level below the First Mate holds it, or it was passed up to the owner: the First Mate has nothing to do.
        if (h.with !== undefined && h.with !== "orchestrator") continue;
        const source = plan?.items.find((i) => i.id === h.id)?.hold?.source;
        add(
          "question",
          h.id,
          `${h.id} (${short(h.prompt)})`,
          // The needs-decision report it was made from woke the First Mate by itself.
          (e) =>
            isQuestionWake(e, d.name, h.id) ||
            (source !== undefined &&
              e.kind === REPORT_KIND &&
              e.state === "needs-decision" &&
              e.line === h.prompt &&
              (source === `${REPORT_SOURCE}${e.id}` ||
                source === `${REPORT_SOURCE}${e.actor}#${e.key}`)),
        );
      }
    });

    const landing = new Set<string>();
    look(() => {
      for (const e of readLandQueue(d.path)) {
        if (e.state === "landed") continue;
        landing.add(e.task.toLowerCase());
        if (
          e.state !== "stuck" ||
          now - Date.parse(e.accepted_at) < LANDING_GRACE_MS
        )
          continue;
        add(
          "landing",
          `${e.task}@${e.accepted_at}`,
          `${e.task} at ${e.step ?? "?"} (${short(e.reason ?? "no reason given")})`,
          // The overdue wake is one for each acceptance, and may have gone before the landing stopped.
          (w) =>
            w.id === `land-${d.name}-${e.task}-${e.accepted_at}` &&
            w.line.includes("stuck at"),
        );
      }
    });

    look(() => {
      const records = readLedger(ledgerPath(d.path)).records;
      const open = (plan?.items ?? []).filter(
        (i) =>
          i.level === "task" &&
          i.status !== "done" &&
          i.hold === undefined &&
          !landing.has(i.id.toLowerCase()),
      );
      for (const i of open) {
        const its = o.terminals.filter((t) => isCommander(t, d.name, i.id));
        const at = lastStart(records, i.id);
        if (at < 0) {
          // No start on record here, as for an agent of another machine: its terminal is all that shows, and one that
          // was killed leaves the list. So the last one seen is kept.
          const key = `${d.name}/${i.id}`;
          const now =
            its.find(runs) ??
            [...its].sort((a, b) => b.created_ms - a.created_ms)[0];
          const last =
            now === undefined
              ? o.agents?.[key]
              : { address: now.address, since: now.created_ms };
          if (last === undefined) continue;
          agents[key] = last;
          if (now !== undefined && runs(now)) continue;
          if (now === undefined && !machines.has(machineOf(last))) {
            unsure.add(needId("ended", d.name, `${i.id}@${last.address}`));
            continue;
          }
          add(
            "ended",
            `${i.id}@${last.address}`,
            `${i.id} (${last.address})`,
            (e) =>
              e.kind === REPORT_KIND &&
              same(e.actor, `cmd-${i.id}`) &&
              Date.parse(e.ts) >= last.since,
          );
          continue;
        }
        const h = taskHistory(records, i.id);
        const names = [i.id, h.dispatch?.data?.name].map(
          (n) => `${d.name}/${n}`,
        );
        if (
          h.tornDown ||
          reported(records, i.id) ||
          asleepOf(records, i.id) !== null ||
          // The First Mate stopped it, or the supervisor's own wake said that it keeps stopping.
          names.some((n) => manualStops[n] !== undefined) ||
          records
            .slice(at + 1)
            .some(
              (r) =>
                r.kind === SUPERVISOR_GAVE_UP_KIND &&
                names.includes(`${d.name}/${r.actor}`),
            ) ||
          its.some(runs)
        )
          continue;
        add("ended", `${i.id}@${records[at]?.id}`, i.id);
      }
    });
    if (unread.has(d.name))
      for (const [key, seen] of Object.entries(o.agents ?? {}))
        if (key.startsWith(`${d.name}/`)) agents[key] ??= seen;
  }
  return {
    needs,
    unread,
    unsure,
    agents,
    toldElsewhere(among) {
      const asked = among.filter((n) => inWake.has(n.id));
      if (asked.length === 0) return new Set();
      const all = listWakes(o.wakes).filter((e) => e.reason !== SWEEP_REASON);
      return new Set(
        asked
          .filter((n) => all.some((e) => inWake.get(n.id)?.(e)))
          .map((n) => n.id),
      );
    },
  };
}

/** "proj: ready to start: T1, T2; landing stopped: T3 at merge (conflict)" */
export function describeNeeds(needs: readonly Need[]): string {
  const docks = [...new Set(needs.map((n) => n.spacedock))];
  return docks
    .map((d) => {
      const parts = (Object.keys(NEED_WORDS) as NeedKind[])
        .map((k) => [k, needs.filter((n) => n.spacedock === d && n.kind === k)])
        .filter(([, list]) => list?.length)
        .map(
          ([k, list]) =>
            `${NEED_WORDS[k as NeedKind]}: ${(list as Need[]).map((n) => n.text).join(", ")}`,
        );
      return `${d}: ${parts.join("; ")}`;
    })
    .join(". ");
}

// ---------------------------------------------------------------------------
// One sweep

export type SweepResult =
  | { woke: true; fingerprint: string; told: Need[]; wake: WakeEntry }
  | {
      woke: false;
      fingerprint: string;
      /** What changed since the last wake, for the log. */
      change: string;
      skipped: number;
      sinceWake: number;
    };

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
 * One timed sweep: one wake that names what needs the First Mate and was not told, or none and a
 * `supervisor.sweep_skipped` with the running count in every registered spacedock's ledger. A sweep wake that still
 * waits is replaced by one that names what of it still holds and what is new, so at most one waits.
 */
export async function sweepPass(o: SweepOptions): Promise<SweepResult> {
  const now = (o.now ?? (() => new Date()))();
  const state = watchedState(o.spacedocks, o.terminals, o.wakes);
  const fp = fingerprint(state);
  const old = readSweep(o.fleetHome);
  const base: SweepRecord = old ?? {
    state,
    fingerprint: fp,
    at: now.toISOString(),
    skipped: 0,
    sinceWake: 0,
  };
  const { needs, unread, unsure, agents, toldElsewhere } = needsNow({
    ...o,
    now,
    agents: base.agents,
  });
  const ids = new Set(needs.map((n) => n.id));
  const told: Record<string, string> = {};
  for (const [id, wake] of Object.entries(base.told ?? {})) {
    const dock = id.slice(id.indexOf(":") + 1);
    if (
      ids.has(id) ||
      unsure.has(id) ||
      [...unread].some((d) => dock.startsWith(`${d}/`))
    )
      told[id] = wake;
  }
  const fresh = needs.filter((n) => told[n.id] === undefined);
  for (const id of toldElsewhere(fresh)) told[id] = TOLD_BY_OTHER;
  const untold = fresh.filter((n) => told[n.id] === undefined);

  const waiting = listPending(o.wakes)
    .filter((e) => e.reason === SWEEP_REASON)
    .map((e) => e.id);
  // A waiting one that names something over, or (from an older fleetctl) nothing at all.
  const outdated = waiting.some((w) => {
    const said = Object.entries(base.told ?? {}).filter(([, x]) => x === w);
    return said.length === 0 || said.some(([id]) => told[id] === undefined);
  });
  let wake: WakeEntry | undefined;
  if (untold.length > 0 || outdated) {
    const tell = needs.filter(
      (n) => untold.includes(n) || waiting.includes(told[n.id] ?? ""),
    );
    if (tell.length > 0) {
      const hash = createHash("sha256")
        .update(JSON.stringify(tell.map((n) => n.id)))
        .digest("hex")
        .slice(0, 16);
      wake = {
        id: `sweep-${now.getTime()}-${hash}`,
        ts: now.toISOString(),
        spacedock: "fleet",
        state: SWEEP_REASON,
        line: `timed sweep: ${describeNeeds(tell)}`,
        reason: SWEEP_REASON,
      };
      // Queued before the old one goes and before it is on record: a stop in between repeats, and loses nothing.
      enqueueWake(o.wakes, wake);
      for (const n of tell) told[n.id] = wake.id;
    }
  }
  if (wake !== undefined && untold.length > 0) {
    writeSweep(o.fleetHome, {
      state,
      fingerprint: fp,
      at: now.toISOString(),
      skipped: base.skipped,
      sinceWake: 0,
      told,
      agents,
    });
    withdrawWakes(
      o.wakes,
      (e) => e.reason === SWEEP_REASON && e.id !== wake.id,
    );
    return { woke: true, fingerprint: fp, told: untold, wake };
  }
  const skipped = base.skipped + 1;
  const sinceWake = base.sinceWake + 1;
  writeSweep(o.fleetHome, { ...base, skipped, sinceWake, told, agents });
  if (outdated)
    withdrawWakes(
      o.wakes,
      (e) => e.reason === SWEEP_REASON && e.id !== wake?.id,
    );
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
  return {
    woke: false,
    fingerprint: fp,
    change: describeChange(changedParts(base.state, state)),
    skipped,
    sinceWake,
  };
}
