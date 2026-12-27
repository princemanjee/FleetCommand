// The live store's keys and values (task P26.SS2.SH1.T1; spec .scratch/live-store/spec.md, "Keys and values").
//
// Pure functions only: a ledger record, a plan, or what the watcher read in one pass goes in; the key changes
// it makes come out. Nothing here reads a file, opens a connection or keeps state of its own. The feed
// (P26.SS2.SH1.T2) and the rebuild (P26.SS2.SH1.T3) call these and put what they return.
//
// - One bucket per kind of thing, one key per thing: `<machine>.<spacedock>.<id>`. A machine-wide thing uses
//   the spacedock token `_`.
// - A value is that one thing's fields, never a whole fleet; every value is meant to stay under VALUE_LIMIT
//   (64 KB), far below the store's 1 MB message limit. `scripts/livestore-measure.ts` measures the largest.
// - A record sent twice changes nothing: values that count records (spend, activity) remember the last record
//   they took (its time and the ids at that time) and skip a record at or before it.
// - A function that updates a value is given the value the store holds now (`Current`); it never searches.

import {
  type HoldLevelFields,
  heldSince,
  waitsForOwner,
} from "./hold-fields.ts";
import type { LedgerRecord } from "./ledger.ts";
import type { MachineStats } from "./stats.ts";

export const BUCKETS = [
  "fleet",
  "agents",
  "decisions",
  "tasks",
  "spacedocks",
  "spend",
  "bugs",
  "assimilations",
  "log",
] as const;
export type Bucket = (typeof BUCKETS)[number];

/** The largest value one key may hold, in bytes of its JSON (the store allows 1 MB per message). */
export const VALUE_LIMIT = 64 * 1024;
/**
 * The store's own limit per message: max_payload in containers/live-store/nats.conf, NATS's ceiling (task P10.SS1.SH1.T231:
 * the owner ordered no size limit that drops data; it was 1 MB, and a 1.24 MB report was left out).
 */
export const STORE_LIMIT = 64 * 1024 * 1024;
/**
 * The largest value a writer sends (task P10.SS1.SH1.T224): the store's limit less room for the subject and headers.
 * Only a value the store would refuse (and drop the connection for) is left out.
 */
export const PUT_LIMIT = STORE_LIMIT - 4 * 1024;
/** The spacedock token of a machine-wide key. */
export const MACHINE_WIDE = "_";
/** The owner's names in records: `ty` (FleetView's HUMAN_NAME), and the rank words the First Mate and fleetctl write to. */
export const OWNER_NAMES = ["ty", "admiral", "fleet-admiral"];
/** Days of activity a spacedock's activity value keeps (the Dashboard's chart shows 30). */
export const ACTIVITY_DAYS = 31;

export interface Where {
  machine: string;
  spacedock: string;
}

export type KeyChange =
  | { bucket: Bucket; key: string; op: "put"; value: unknown }
  | { bucket: Bucket; key: string; op: "delete" }
  /** The Ship's Log is a capped stream, not a bucket: each line is appended under its own subject. */
  | { bucket: "log"; key: string; op: "append"; value: LogLine };

/** The value a key holds in the store now, or undefined. */
export type Current = (bucket: Bucket, key: string) => unknown;
export const nothing: Current = () => undefined;

// ------------------------------------------------------------------ keys

/** A machine or spacedock name as one key token: letters, digits, `-` and `_`; anything else becomes `_`. */
export function nameToken(s: string): string {
  const t = String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  return t === "" ? MACHINE_WIDE : t;
}

/** An id as the key's tail: dots kept (plan ids are dotted), other characters NATS keys refuse become `_`. */
export function idToken(s: string): string {
  const t = String(s ?? "")
    .replace(/[^A-Za-z0-9_.=/-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+|\.+$/g, "");
  return t === "" ? MACHINE_WIDE : t;
}

export function liveKey(w: Where, id: string): string {
  return `${nameToken(w.machine)}.${nameToken(w.spacedock)}.${idToken(id)}`;
}

export function machineKey(machine: string, id: string): string {
  return liveKey({ machine, spacedock: MACHINE_WIDE }, id);
}

export function parseLiveKey(
  key: string,
): { machine: string; spacedock: string; id: string } | null {
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.(.+)$/.exec(key);
  return m
    ? { machine: m[1] as string, spacedock: m[2] as string, id: m[3] as string }
    : null;
}

/** Bytes of a value as the store holds it (its JSON in UTF-8). */
export function valueBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

// ------------------------------------------------------------------ helpers

const str = (x: unknown): string | undefined =>
  typeof x === "string" ? x : undefined;
const num = (x: unknown): number =>
  typeof x === "number" && Number.isFinite(x) ? x : 0;
const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : {};
const dayOf = (ts: string) => String(ts).slice(0, 10);
const PLAN_ID = /^P\d+(\.[A-Z]+\d+)*$/i;

/**
 * The plan Task an agent record is about: `data.task`, else the actor's or name's tail after its rank
 * (`cmd-P1.SS1.SH1.T1`, `cmd-p1.ss2.sh1.t16`), upper-cased as plan ids are written.
 */
export function taskOfRecord(r: LedgerRecord): string | undefined {
  const d = obj(r.data);
  const t = str(d.task);
  if (t) return t;
  for (const who of [str(d.name), r.actor]) {
    const tail = who ? /^[a-z]+-(.+)$/i.exec(who)?.[1] : undefined;
    if (tail && PLAN_ID.test(tail)) return tail.toUpperCase();
    if (who && PLAN_ID.test(who)) return who.toUpperCase();
  }
  return undefined;
}

/** Whether a record at (ts, id) was already taken by a value that remembers its last record. */
interface Seen {
  ts: string;
  ids: string[];
}
function already(seen: Seen | undefined, r: LedgerRecord): boolean {
  if (!seen) return false;
  return r.ts < seen.ts || (r.ts === seen.ts && seen.ids.includes(r.id));
}
function after(seen: Seen | undefined, r: LedgerRecord): Seen {
  return seen && seen.ts === r.ts
    ? { ts: r.ts, ids: [...seen.ids, r.id] }
    : { ts: r.ts, ids: [r.id] };
}

// ------------------------------------------------------------------ values

export interface ProofValue {
  state: "made" | "held" | "refused" | "passed over";
  commit?: string;
  why?: string;
  /** Set for a proof that is not of the usual kind: of documents, or of a refactor. */
  of?: "text" | "refactor";
  at: string;
}

/** What a `task.proof_*` record says of its Task's proof; undefined for any other record. */
export function proofValue(r: LedgerRecord): ProofValue | undefined {
  if (!r.kind.startsWith("task.proof_")) return undefined;
  const d = (r.data ?? {}) as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? x : undefined);
  const good = r.kind === "task.proof_run" ? d.passes : d.held;
  const commit = text(d.commit);
  const why = text(d.why);
  return {
    state:
      r.kind === "task.proof_passed_over"
        ? "passed over"
        : good !== true
          ? "refused"
          : r.kind === "task.proof_run"
            ? "made"
            : "held",
    ...(commit === undefined ? {} : { commit }),
    ...(why === undefined ? {} : { why }),
    ...(d.shows === "text" || d.shows === "refactor" ? { of: d.shows } : {}),
    at: r.ts,
  };
}

export interface AgentValue {
  task: string;
  name?: string;
  ship?: string;
  rank?: string;
  class?: string;
  model?: string;
  terminal?: string;
  branch?: string;
  session?: string;
  dispatchedAt?: string;
  /** The agent's last report: its state and line. */
  state?: string;
  line?: string;
  reportAt?: string;
  asleep?: boolean;
  sleptAt?: string;
  wokeAt?: string;
  quota?: { held: boolean; resetsAt?: string; line?: string; at: string };
  pushed?: { sha?: string; at: string };
  autocommit?: { files: number; at: string };
  merged?: { to?: string; at: string };
  /** How the Task's proof went last (task P29.SS2.SH1.T1): made, held or refused when run again, or passed over. */
  proof?: ProofValue;
  failed?: { stage?: string; error?: string; at: string };
  localModel?: { model?: string; route?: string };
  /** Set by the watcher's pass, not by a record: the terminal's live status and what it is doing. */
  live?: { status: string; app?: string; doing?: string; at: string };
  /** Torn down: its berth closed, with the last report it left. */
  gone?: { at: string; state?: string; line?: string };
  at: string;
  /** The last report said something could not be found out; its `state` is then `needs-decision`. */
  unknown?: boolean;
}

export interface DockValue {
  /** Tasks waiting to land, in order, with their last step. */
  landing: Array<{
    task: string;
    queuedAt: string;
    step?: string;
    ok?: boolean;
    stuck?: boolean;
    at: string;
  }>;
  /** Each sector's route as last seen. */
  routes: Record<string, { reachable: boolean; cause?: string; at: string }>;
  supervisor?: { kind: string; task?: string; at: string };
  guardRefused: number;
  ready: Record<string, boolean>;
  at: string;
  seen?: Seen;
}

export interface ActivityValue {
  /** Records per UTC day per kind, the last ACTIVITY_DAYS days. */
  days: Record<string, Record<string, number>>;
  seen?: Seen;
}

export interface SpendTotals {
  n: number;
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
}
export interface SpendDayValue {
  day: string;
  total: SpendTotals;
  byTask: Record<string, SpendTotals>;
  byModel: Record<string, SpendTotals>;
  byClass: Record<string, SpendTotals>;
  seen?: Seen;
}

export interface LogLine {
  id: string;
  ts: string;
  kind: string;
  from?: string;
  to?: string;
  state?: string;
  task?: string;
  text?: string;
  /** The message a reply belongs to, and the approval a decision closes: what joins the lines in a window's chat. */
  thread?: string;
  request?: string;
}

export interface ApprovalValue {
  kind: "approval";
  id: string;
  ts: string;
  from?: string;
  to?: string;
  prompt?: string;
  task?: string;
  cmd?: string;
  reasons?: string;
  hold?: string;
  status: "pending" | "approved" | "rejected";
  answer?: { decision: string; by?: string; words?: string; at: string };
}

/** Questions one sender asked the owner that he has not answered yet (the Mailbox's "needs you"). */
export interface AsksValue {
  kind: "asks";
  from: string;
  open: Array<{
    id: string;
    ts: string;
    to: string;
    text?: string;
    task?: string;
  }>;
}

const emptyTotals = (): SpendTotals => ({
  n: 0,
  input: 0,
  cached: 0,
  cacheWrite: 0,
  output: 0,
});
const emptyDock = (at: string): DockValue => ({
  landing: [],
  routes: {},
  guardRefused: 0,
  ready: {},
  at,
});

// ------------------------------------------------------------------ records -> key changes

/** The record kinds each bucket takes, for the spec's table and for the feed to skip the rest cheaply. */
export const RECORD_KINDS: Record<string, Bucket[]> = {
  "ship.dispatch": ["agents"],
  "ship.dispatch_failed": ["agents"],
  "ship.session": ["agents"],
  "ship.report": ["agents", "log"],
  "ship.sleep": ["agents"],
  "ship.wake": ["agents"],
  "ship.resume": ["agents"],
  "ship.teardown": ["agents"],
  "task.proof_run": ["agents"],
  "task.proof_checked": ["agents"],
  "task.proof_passed_over": ["agents"],
  "ship.merge": ["agents", "spacedocks"],
  "ship.merge-refused": ["spacedocks"],
  "berth.push": ["agents"],
  "berth.autocommit": ["agents"],
  "quota.held": ["agents"],
  "quota.resumed": ["agents"],
  "agent.local_model": ["agents"],
  "approval.ask": ["decisions", "log"],
  "approval.decide": ["decisions", "log"],
  "message.say": ["decisions", "log"],
  "message.ack": ["log"],
  "question.up": ["log"],
  "usage.tokens": ["spend"],
  "workflow.run": ["spend"],
  "workflow.call": ["spend"],
  "land.queued": ["spacedocks"],
  "land.step": ["spacedocks"],
  "land.stuck": ["spacedocks"],
  "land.catchup": ["spacedocks"],
  "land.landed": ["spacedocks"],
  "land.cancelled": ["spacedocks"],
  "route.reachable": ["spacedocks"],
  "route.unreachable": ["spacedocks"],
  "supervisor.nudge": ["spacedocks", "log"],
  "supervisor.retried": ["spacedocks", "log"],
  "supervisor.stuck": ["spacedocks", "log"],
  "supervisor.gave_up": ["spacedocks", "log"],
  "supervisor.restart": ["spacedocks", "log"],
  "guard.refused": ["spacedocks"],
  "vice.ready": ["spacedocks"],
  "vice.finding": ["log"],
  "inbox.delivered": ["log"],
  "inbox.accepted": ["log"],
  "inbox.completed": ["log"],
  "inbox.moved": ["log"],
  "inbox.cancelled": ["log"],
};

/** Every record of any kind also counts in its spacedock's activity (the Dashboard's 30-day chart). */
export const ACTIVITY_ID = "activity";
export const DOCK_ID = "dock";

/**
 * The key changes one ledger record of spacedock `w` makes. `current` answers what a key holds now; the
 * changes returned are put in order. Unknown kinds change only the activity count.
 */
export function recordChanges(
  w: Where,
  r: LedgerRecord,
  current: Current = nothing,
): KeyChange[] {
  if (!r || typeof r.kind !== "string" || typeof r.ts !== "string") return [];
  const out: KeyChange[] = [];
  const kinds = RECORD_KINDS[r.kind] ?? [];
  if (kinds.includes("agents")) out.push(...agentChange(w, r, current));
  if (kinds.includes("decisions")) out.push(...decisionChange(w, r, current));
  if (kinds.includes("spend")) out.push(...spendChange(w, r, current));
  if (kinds.includes("spacedocks")) out.push(...dockChange(w, r, current));
  if (kinds.includes("log")) {
    const line = logLine(r);
    out.push({
      bucket: "log",
      key: liveKey(w, r.id),
      op: "append",
      value: line,
    });
  }
  out.push(...activityChange(w, r, current));
  return out;
}

/**
 * Every key a whole ledger makes, applied in order onto `start` (default: an empty store): what the rebuild
 * puts. Returns the final value of each key (deleted keys left out) and the log lines.
 */
export function replayLedger(
  w: Where,
  records: LedgerRecord[],
  start: Map<string, unknown> = new Map(),
): { values: Map<string, unknown>; log: LogLine[] } {
  const values = new Map(start);
  const log: LogLine[] = [];
  const cur: Current = (b, k) => values.get(`${b}/${k}`);
  for (const r of records)
    for (const c of recordChanges(w, r, cur)) applyChange(values, log, c);
  return { values, log };
}

/** Applies one change to a map keyed `<bucket>/<key>` (a stand-in store for tests and the rebuild). */
export function applyChange(
  values: Map<string, unknown>,
  log: LogLine[],
  c: KeyChange,
): void {
  if (c.op === "append") log.push(c.value);
  else if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  else values.delete(`${c.bucket}/${c.key}`);
}

function agentChange(w: Where, r: LedgerRecord, current: Current): KeyChange[] {
  const task = taskOfRecord(r);
  if (!task) return [];
  const key = liveKey(w, task);
  const d = obj(r.data);
  const was = obj(current("agents", key)) as Partial<AgentValue>;
  const v: AgentValue = { ...was, task, at: r.ts } as AgentValue;
  if (r.kind === "ship.teardown") {
    // Kept, marked gone: the Map lists past ships (FleetView's pastShipsDays). The rebuild may drop old ones.
    const rep = obj(d.report);
    v.gone = { at: r.ts, state: str(rep.state), line: str(rep.line) };
    delete v.live;
    return [{ bucket: "agents", key, op: "put", value: v }];
  }
  const set = <K extends keyof AgentValue>(
    k: K,
    x: AgentValue[K] | undefined,
  ) => {
    if (x !== undefined) v[k] = x;
  };
  switch (r.kind) {
    case "ship.dispatch":
      set("name", str(d.name));
      set("ship", str(d.ship));
      set("rank", str(d.kind));
      set("class", str(d.class));
      set("model", str(d.model));
      set("terminal", str(d.terminal));
      set("branch", str(d.branch));
      v.dispatchedAt = r.ts;
      delete v.failed;
      break;
    case "ship.dispatch_failed":
      set("ship", str(d.ship));
      set("class", str(d.class));
      v.failed = { stage: str(d.stage), error: str(d.error), at: r.ts };
      break;
    case "ship.session":
      set("session", str(d.session));
      set("class", str(d.class));
      break;
    case "ship.report":
      set("state", str(d.state));
      // The state stays the stored one, which every version counts as open; this says how to show it.
      if (d.unknown === true) v.unknown = true;
      else delete v.unknown;
      set("line", str(d.line));
      v.reportAt = r.ts;
      break;
    case "ship.sleep":
      v.asleep = true;
      v.sleptAt = r.ts;
      set("session", str(d.session));
      set("terminal", str(d.terminal));
      break;
    case "ship.wake":
    case "ship.resume":
      v.asleep = false;
      v.wokeAt = r.ts;
      set("session", str(d.session));
      set("terminal", str(d.terminal));
      break;
    case "berth.push":
      v.pushed = { sha: str(d.sha), at: r.ts };
      set("branch", str(d.branch));
      break;
    case "berth.autocommit":
      v.autocommit = {
        files: Array.isArray(d.files) ? d.files.length : 0,
        at: r.ts,
      };
      break;
    case "task.proof_run":
    case "task.proof_checked":
    case "task.proof_passed_over":
      v.proof = proofValue(r);
      break;
    case "ship.merge":
      v.merged = { to: str(d.to), at: r.ts };
      break;
    case "quota.held":
      v.quota = {
        held: true,
        resetsAt: str(d.resets_at),
        line: str(d.line),
        at: r.ts,
      };
      break;
    case "quota.resumed":
      v.quota = { held: false, at: r.ts };
      break;
    case "agent.local_model":
      v.localModel = { model: str(d.model), route: str(d.route) };
      break;
  }
  return [{ bucket: "agents", key, op: "put", value: v }];
}

const isOwner = (who: string | undefined) =>
  who !== undefined && OWNER_NAMES.includes(who.toLowerCase());

function decisionChange(
  w: Where,
  r: LedgerRecord,
  current: Current,
): KeyChange[] {
  const d = obj(r.data);
  if (r.kind === "approval.ask") {
    const v: ApprovalValue = {
      kind: "approval",
      id: r.id,
      ts: r.ts,
      from: str(d.from) ?? r.actor,
      to: str(d.to),
      prompt: str(d.prompt),
      task: str(d.task),
      cmd: str(d.cmd),
      reasons: str(d.reasons),
      hold: str(d.hold),
      status: "pending",
    };
    return [
      {
        bucket: "decisions",
        key: liveKey(w, `approval-${r.id}`),
        op: "put",
        value: v,
      },
    ];
  }
  if (r.kind === "approval.decide") {
    const req = str(d.request);
    const dec = str(d.decision);
    if (!req || (dec !== "approved" && dec !== "rejected")) return [];
    const key = liveKey(w, `approval-${req}`);
    const was = obj(current("decisions", key)) as Partial<ApprovalValue>;
    // Only a pending request takes an answer (as `approvalsFrom` in approvals.ts reads them).
    if (was.status && was.status !== "pending") return [];
    const v: ApprovalValue = {
      ...(was as ApprovalValue),
      kind: "approval",
      id: req,
      ts: was.ts ?? r.ts,
      status: dec,
      answer: {
        decision: dec,
        by: str(d.by) ?? r.actor,
        words: str(d.words) ?? "",
        at: r.ts,
      },
    };
    return [{ bucket: "decisions", key, op: "put", value: v }];
  }
  if (r.kind === "message.say") {
    const from = str(d.from) ?? r.actor ?? "";
    const to = str(d.to) ?? "all";
    if (isOwner(from)) {
      // The owner's message answers every open question its addressee asked him (counts.js answeredLater).
      if (to === "all") return [];
      const key = liveKey(w, `asks-${to}`);
      const was = current("decisions", key) as AsksValue | undefined;
      if (!was || was.open.length === 0) return [];
      return [{ bucket: "decisions", key, op: "delete" }];
    }
    if (!isOwner(to)) return [];
    const key = liveKey(w, `asks-${from}`);
    const was = (current("decisions", key) as AsksValue | undefined) ?? {
      kind: "asks",
      from,
      open: [],
    };
    if (was.open.some((x) => x.id === r.id)) return [];
    const v: AsksValue = {
      ...was,
      open: [
        ...was.open,
        { id: r.id, ts: r.ts, to, text: str(d.text), task: str(d.task) },
      ],
    };
    return [{ bucket: "decisions", key, op: "put", value: v }];
  }
  return [];
}

function addTotals(
  t: SpendTotals | undefined,
  d: Record<string, unknown>,
): SpendTotals {
  const x = t ?? emptyTotals();
  return {
    n: x.n + 1,
    input: x.input + num(d.input),
    cached: x.cached + num(d.cached),
    cacheWrite: x.cacheWrite + num(d.cacheWrite),
    output: x.output + num(d.output),
  };
}

export interface WorkflowValue {
  id: string;
  name?: string;
  status?: string;
  budget_usd?: number;
  spent_usd?: number;
  calls: number;
  at: string;
  seen?: Seen;
}

function workflowChange(
  w: Where,
  r: LedgerRecord,
  current: Current,
): KeyChange[] {
  const d = obj(r.data);
  const id = r.kind === "workflow.call" ? str(d.run) : str(d.id);
  if (!id) return [];
  const key = liveKey(w, `workflow.${id}`);
  const was = (current("spend", key) as WorkflowValue | undefined) ?? {
    id,
    calls: 0,
    at: r.ts,
  };
  if (already(was.seen, r)) return [];
  const v: WorkflowValue = { ...was, at: r.ts, seen: after(was.seen, r) };
  if (r.kind === "workflow.call") v.calls = was.calls + 1;
  else {
    for (const k of ["name", "status"] as const)
      if (str(d[k]) !== undefined) v[k] = str(d[k]);
    for (const k of ["budget_usd", "spent_usd"] as const)
      if (typeof d[k] === "number") v[k] = d[k] as number;
  }
  return [{ bucket: "spend", key, op: "put", value: v }];
}

function spendChange(w: Where, r: LedgerRecord, current: Current): KeyChange[] {
  if (r.kind.startsWith("workflow.")) return workflowChange(w, r, current);
  const d = obj(r.data);
  const day = dayOf(r.ts);
  const key = liveKey(w, `day.${day}`);
  const was = (current("spend", key) as SpendDayValue | undefined) ?? {
    day,
    total: emptyTotals(),
    byTask: {},
    byModel: {},
    byClass: {},
  };
  if (already(was.seen, r)) return [];
  const task = str(d.task) ?? "(none)";
  const model = str(d.model) ?? "(unknown)";
  const cls = str(d.class) ?? str(d.source) ?? "(unknown)";
  const v: SpendDayValue = {
    day,
    total: addTotals(was.total, d),
    byTask: { ...was.byTask, [task]: addTotals(was.byTask[task], d) },
    byModel: { ...was.byModel, [model]: addTotals(was.byModel[model], d) },
    byClass: { ...was.byClass, [cls]: addTotals(was.byClass[cls], d) },
    seen: after(was.seen, r),
  };
  return [{ bucket: "spend", key, op: "put", value: v }];
}

function dockChange(w: Where, r: LedgerRecord, current: Current): KeyChange[] {
  const key = liveKey(w, DOCK_ID);
  const d = obj(r.data);
  const was =
    (current("spacedocks", key) as DockValue | undefined) ?? emptyDock(r.ts);
  // It counts (guard.refused) and marks (a refused merge): a record sent twice must not count twice.
  if (already(was.seen, r)) return [];
  const v: DockValue = {
    ...was,
    landing: [...was.landing],
    routes: { ...was.routes },
    ready: { ...was.ready },
    at: r.ts,
    seen: after(was.seen, r),
  };
  const task = str(d.task);
  const at = (t: string) => v.landing.findIndex((x) => x.task === t);
  switch (r.kind) {
    case "land.queued":
      if (task && at(task) < 0)
        v.landing.push({ task, queuedAt: r.ts, at: r.ts });
      break;
    case "land.step":
    case "land.stuck":
    case "land.catchup": {
      if (!task) break;
      const i = at(task);
      const row =
        i >= 0 ? { ...v.landing[i] } : { task, queuedAt: r.ts, at: r.ts };
      if (r.kind === "land.step") {
        row.step = str(d.step);
        row.ok = d.ok === true;
      }
      if (r.kind === "land.stuck") row.stuck = true;
      row.at = r.ts;
      if (i >= 0) v.landing[i] = row as DockValue["landing"][number];
      else v.landing.push(row as DockValue["landing"][number]);
      break;
    }
    case "land.landed":
    case "land.cancelled":
      if (task) v.landing = v.landing.filter((x) => x.task !== task);
      break;
    case "ship.merge":
    case "ship.merge-refused":
      // A merge ends the Task's wait to land; a refused merge leaves it waiting, marked stuck.
      if (task && r.kind === "ship.merge")
        v.landing = v.landing.filter((x) => x.task !== task);
      else if (task && at(task) >= 0)
        v.landing[at(task)] = {
          ...(v.landing[at(task)] as DockValue["landing"][number]),
          stuck: true,
          at: r.ts,
        };
      break;
    case "route.reachable":
    case "route.unreachable": {
      const sector = str(d.sector) ?? "(default)";
      v.routes[sector] = {
        reachable: r.kind === "route.reachable",
        cause: str(d.cause),
        at: r.ts,
      };
      break;
    }
    case "guard.refused":
      v.guardRefused = was.guardRefused + 1;
      break;
    case "vice.ready": {
      const id = str(d.id);
      if (id) v.ready[id] = d.ready === true;
      break;
    }
    default:
      if (r.kind.startsWith("supervisor."))
        v.supervisor = {
          kind: str(d.kind) ?? r.kind.slice("supervisor.".length),
          task: str(d.task),
          at: r.ts,
        };
  }
  return [{ bucket: "spacedocks", key, op: "put", value: v }];
}

function activityChange(
  w: Where,
  r: LedgerRecord,
  current: Current,
): KeyChange[] {
  const key = liveKey(w, ACTIVITY_ID);
  const was = (current("spacedocks", key) as ActivityValue | undefined) ?? {
    days: {},
  };
  if (already(was.seen, r)) return [];
  const day = dayOf(r.ts);
  const cut = new Date(
    Date.parse(`${day}T00:00:00Z`) - (ACTIVITY_DAYS - 1) * 86400000,
  )
    .toISOString()
    .slice(0, 10);
  const days: ActivityValue["days"] = {};
  for (const [k, v] of Object.entries(was.days)) if (k >= cut) days[k] = v;
  const today = { ...(days[day] ?? {}) };
  today[r.kind] = (today[r.kind] ?? 0) + 1;
  days[day] = today;
  return [
    {
      bucket: "spacedocks",
      key,
      op: "put",
      value: { days, seen: after(was.seen, r) },
    },
  ];
}

/** A record as the Ship's Log shows it: who, what, to whom, and its words. */
export function logLine(r: LedgerRecord): LogLine {
  const d = obj(r.data);
  const line: LogLine = { id: r.id, ts: r.ts, kind: r.kind };
  const from = str(d.from) ?? r.actor;
  const to = str(d.to) ?? str(d.agent);
  const text = str(d.text) ?? str(d.line) ?? str(d.prompt) ?? str(d.words);
  const state = str(d.state) ?? str(d.decision) ?? str(d.kind);
  const task = taskOfRecord(r);
  if (from !== undefined) line.from = from;
  if (to !== undefined) line.to = to;
  if (state !== undefined) line.state = d.unknown === true ? "unknown" : state;
  if (task !== undefined) line.task = task;
  if (text !== undefined) line.text = text;
  const thread = str(d.thread);
  const request = str(d.request);
  if (thread !== undefined) line.thread = thread;
  if (request !== undefined) line.request = request;
  return line;
}

// ------------------------------------------------------------------ the plan -> key changes

export interface PlanItem {
  id: string;
  level?: string;
  parent?: string | null;
  title?: string;
  status?: string;
  hold?: Record<string, unknown>;
  [k: string]: unknown;
}

/**
 * A plan item's `tasks` value: every field but its hold, which is the `decisions` bucket's. With `counts` (the comments
 * of each Task that has any, task P21.SS2.SH1.T2) a Task also says how many comments its card has; without, it says
 * nothing of them.
 */
export function taskValue(
  it: PlanItem,
  counts?: Record<string, number>,
): Record<string, unknown> {
  const { hold, ...item } = it;
  const rest =
    counts !== undefined && it.level === "task"
      ? { ...item, comments: counts[it.id] ?? 0 }
      : item;
  if (!hold) return rest;
  const h = obj(hold) as HoldLevelFields & { state?: unknown };
  const state = str(h.state) ?? "open";
  if (state === "answered" || waitsForOwner(h)) return { ...rest, held: state };
  // A level below the owner holds it: which one, since when and whether it was told, so that no page counts it as
  // waiting on the owner (counts.js `heldBelow`).
  const since = heldSince(h);
  return {
    ...rest,
    held: state,
    with: h.with,
    ...(h.holder === undefined ? {} : { holder: h.holder }),
    ...(since === undefined ? {} : { since }),
    ...(h.woken === undefined ? {} : { woken: h.woken }),
  };
}

/** A held plan item's `decisions` value: what the Decisions page shows for it. */
export function holdValue(it: PlanItem): Record<string, unknown> {
  return {
    kind: "hold",
    id: it.id,
    title: it.title,
    status: it.status,
    priority: it.priority,
    parent: it.parent,
    ...obj(it.hold),
  };
}

const itemsOf = (plan: unknown): PlanItem[] => {
  const items = obj(plan).items;
  return Array.isArray(items)
    ? items.filter(
        (x): x is PlanItem =>
          Boolean(x) && typeof (x as PlanItem).id === "string",
      )
    : [];
};

/**
 * The key changes between two versions of a spacedock's plan (`before` null: the first put). Only items whose
 * value differs are put; items gone are deleted; a hold that went away deletes its decision.
 */
export function planChanges(
  w: Where,
  before: unknown,
  afterPlan: unknown,
  counts?: Record<string, number>,
): KeyChange[] {
  const old = new Map(itemsOf(before).map((it) => [it.id, it]));
  const now = itemsOf(afterPlan);
  const out: KeyChange[] = [];
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const seen = new Set<string>();
  for (const it of now) {
    seen.add(it.id);
    const was = old.get(it.id);
    const key = liveKey(w, it.id);
    const tv = taskValue(it, counts);
    if (!was || !same(taskValue(was), tv))
      out.push({ bucket: "tasks", key, op: "put", value: tv });
    if (it.hold) {
      const hv = holdValue(it);
      if (!was?.hold || !same(holdValue(was), hv))
        out.push({ bucket: "decisions", key, op: "put", value: hv });
    } else if (was?.hold) out.push({ bucket: "decisions", key, op: "delete" });
  }
  for (const [id, was] of old)
    if (!seen.has(id)) {
      const key = liveKey(w, id);
      out.push({ bucket: "tasks", key, op: "delete" });
      if (was.hold) out.push({ bucket: "decisions", key, op: "delete" });
    }
  // The plan's own name and labels: one value per spacedock.
  const head = obj(afterPlan);
  const meta = {
    title: head.title,
    project: head.project,
    labels: head.labels ?? [],
  };
  if (
    !before ||
    !same(
      {
        title: obj(before).title,
        project: obj(before).project,
        labels: obj(before).labels ?? [],
      },
      meta,
    )
  )
    out.push({
      bucket: "tasks",
      key: liveKey(w, "plan"),
      op: "put",
      value: meta,
    });
  return out;
}

// ------------------------------------------------------------------ the watcher's pass -> key changes

/** What the watcher reads of one spacedock each pass (no ledger record says these). */
export interface DockPass {
  name: string;
  path: string;
  /** The folder as every machine writes it (`~/<rest>`). */
  portable?: string;
  /** The project's git remote, from the last stray scan: what makes copies on two machines one project. */
  remote?: string;
  label?: string;
  /** When plan.json was last written (ms since 1970), as `screen snapshot` planAt. */
  planAt?: number;
  /** What the project lacks of an approved spec and a real breakdown, and whether its build Tasks wait (src/plan-gate.ts). */
  planGate?: { held: boolean; line: string };
  health?: unknown;
  berths?: unknown;
  ships?: unknown;
  reservations?: unknown;
  /** The Director's numbers (`director show --json`), in the project whose charter has them: other machines draw them. */
  director?: unknown;
  missing?: boolean;
  /** Answers recorded here that origin does not have yet (bearings `unsynced`). */
  unsynced?: unknown;
  /** The landing queue as `fleetctl land status` gives it, landed ones left out: [] when nothing waits. */
  landing?: LandingRow[];
  /** Why the plan could not be read, when it could not. */
  error?: string;
}

/** One accepted Task that has not landed (src/land.ts LandEntry, what a page shows of it). */
export interface LandingRow {
  task: string;
  state: string;
  accepted_at: string;
  step?: string;
  reason?: string;
}

/** The spacedock's listing value (`<machine>.<spacedock>.listing`): put only when it changed. */
export function dockPassChanges(
  w: Where,
  pass: DockPass,
  current: Current = nothing,
): KeyChange[] {
  const key = liveKey(w, "listing");
  const value = { ...pass };
  return JSON.stringify(current("spacedocks", key)) === JSON.stringify(value)
    ? []
    : [{ bucket: "spacedocks", key, op: "put", value }];
}

/** One agent's terminal as the watcher's pass sees it. */
export interface AgentPass {
  /** Its plan Task, or its name when it has none (`first-mate`, a Captain). */
  task: string;
  status: string;
  terminal?: string;
  app?: string;
  doing?: string;
}

/** Each agent's live status into its value; only a status that moved is put. */
export function agentPassChanges(
  w: Where,
  pass: AgentPass[],
  at: string,
  current: Current = nothing,
): KeyChange[] {
  const out: KeyChange[] = [];
  for (const a of pass) {
    const key = liveKey(w, a.task);
    const was = obj(current("agents", key)) as Partial<AgentValue>;
    if (
      was.live?.status === a.status &&
      was.live?.app === a.app &&
      was.live?.doing === a.doing &&
      (a.terminal === undefined || was.terminal === a.terminal)
    )
      continue;
    const live: AgentValue["live"] = { status: a.status, at };
    if (a.app !== undefined) live.app = a.app;
    if (a.doing !== undefined) live.doing = a.doing;
    const v = { ...was, task: a.task, live, at } as AgentValue;
    if (a.terminal !== undefined) v.terminal = a.terminal;
    out.push({ bucket: "agents", key, op: "put", value: v });
  }
  return out;
}

/** A machine's state as its watcher reads it each pass. */
export interface MachinePass {
  version?: string;
  os?: string;
  reachable: boolean;
  watcher?: { pid?: number; startedAt?: string; lastPassAt?: string };
  stats?: MachineStats;
  sectors?: unknown;
  supervisor?: unknown;
  planHome?: unknown;
  feed?: { position?: number; lagMs?: number };
  /** Each Ship's budget (the Spend page's shields), from the fleet's settings. */
  budgets?: unknown;
}

/** The machine's value (`<machine>._.machine`); put only when it changed. */
export function machinePassChanges(
  machine: string,
  pass: MachinePass,
  current: Current = nothing,
): KeyChange[] {
  const key = machineKey(machine, "machine");
  return JSON.stringify(current("fleet", key)) === JSON.stringify(pass)
    ? []
    : [{ bucket: "fleet", key, op: "put", value: pass }];
}

/**
 * One day's Claude Code and Codex usage from this machine's session logs (`<machine>._.sessions.<day>`), which
 * the Spend page sets beside the ledger's own usage; put only when it changed.
 */
export function sessionUsageChanges(
  machine: string,
  day: string,
  usage: unknown,
  current: Current = nothing,
): KeyChange[] {
  const key = machineKey(machine, `sessions.${day}`);
  return JSON.stringify(current("spend", key)) === JSON.stringify(usage)
    ? []
    : [{ bucket: "spend", key, op: "put", value: usage }];
}

/**
 * What `spend panel`, `spend --period history` and `usage` printed on this machine (`<machine>._.panel`, `._.history`,
 * `._.usage`) and `waste --json` (`._.waste`): the dollars, shields and gateway split that no ledger record carries
 * (task P26.SS4.SH1.T3). One whole answer per key; put only when it changed.
 *
 * Task P10.SS1.SH1.T224: an answer over VALUE_LIMIT (the PC's failure-log report reached 1.24 MB, over the store's 1 MB
 * message limit) is put as parts: its JSON text cut into `<key>.part.<i>` values of at most SPEND_PART_CHARS characters,
 * each `{ rev, i, text }`, then the head `{ ok, parts, rev, chars }` at the key itself, last, so a reader that sees the
 * head finds its parts. `rev` names the whole text; a reader joins the parts only when every one carries the head's
 * rev (mods/fleet-view/livepages.js spendReadOf). Parts a smaller answer no longer needs are deleted.
 */
export function spendReadChanges(
  machine: string,
  id: "panel" | "history" | "usage" | "waste",
  read: unknown,
  current: Current = nothing,
  /** Never in parts: for a store that takes a value of any size. */
  whole = false,
): KeyChange[] {
  const key = machineKey(machine, id);
  const text = JSON.stringify(read) ?? "null";
  const held = current("spend", key);
  const heldParts = spendPartsOf(held);
  const out: KeyChange[] = [];
  let head: unknown = read;
  if (!whole && new TextEncoder().encode(text).length > VALUE_LIMIT) {
    const rev = textRev(text);
    const parts = Math.ceil(text.length / SPEND_PART_CHARS);
    // Task P30.SS1.SH1.T13: the report without its list, so a page that shows only its totals (the Dashboard's Dollars
    // wasted) needs no part.
    const { entries: _list, ...brief } = obj(obj(read).json);
    head = {
      ok: obj(read).ok === true,
      parts,
      rev,
      chars: text.length,
      ...(id === "waste" ? { brief } : {}),
    };
    if (JSON.stringify(held) === JSON.stringify(head)) return [];
    for (let i = 0; i < parts; i++)
      out.push({
        bucket: "spend",
        key: `${key}.part.${i}`,
        op: "put",
        value: {
          rev,
          i,
          text: text.slice(i * SPEND_PART_CHARS, (i + 1) * SPEND_PART_CHARS),
        },
      });
  } else if (JSON.stringify(held) === text) return [];
  const now = spendPartsOf(head);
  for (let i = now; i < heldParts; i++)
    out.push({ bucket: "spend", key: `${key}.part.${i}`, op: "delete" });
  out.push({ bucket: "spend", key, op: "put", value: head });
  return out;
}

/**
 * Characters of a spend answer's JSON text in one part. A UTF-16 unit is at most 3 bytes of UTF-8, and the text's own
 * quotes come back escaped, so a part stays well under VALUE_LIMIT.
 */
export const SPEND_PART_CHARS = 16 * 1024;

/** How many parts a head held in the store says it has (0 for a whole answer or nothing). */
function spendPartsOf(v: unknown): number {
  const o = obj(v);
  return typeof o.rev === "string" && typeof o.parts === "number" ? o.parts : 0;
}

/** A short name for one text: its length and a 32-bit FNV-1a hash, both in base 36. */
function textRev(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}-${h.toString(36)}`;
}

// ------------------------------------------------------------------ files beside the plan

/** Bugs from `.fleet/ledger/bugs.json` (an array of bug records): one key per bug; gone bugs deleted. */
export function bugChanges(
  w: Where,
  before: unknown,
  afterBugs: unknown,
): KeyChange[] {
  const list = (x: unknown) =>
    (Array.isArray(x)
      ? x
      : Array.isArray(obj(x).bugs)
        ? (obj(x).bugs as unknown[])
        : []
    ).filter(
      (b): b is Record<string, unknown> => typeof obj(b).id === "string",
    );
  const old = new Map(list(before).map((b) => [b.id as string, b]));
  const out: KeyChange[] = [];
  const seen = new Set<string>();
  for (const b of list(afterBugs)) {
    seen.add(b.id as string);
    if (JSON.stringify(old.get(b.id as string)) !== JSON.stringify(b))
      out.push({
        bucket: "bugs",
        key: liveKey(w, b.id as string),
        op: "put",
        value: b,
      });
  }
  for (const id of old.keys())
    if (!seen.has(id))
      out.push({ bucket: "bugs", key: liveKey(w, id), op: "delete" });
  return out;
}

/**
 * Suggested options for decisions (`<fleet home>/decision-suggestions.json`, `hold suggest`'s cache), one key per
 * hold beside the hold's own: `<m>.<sd>.suggest.<hold id>`. `before` and `afterCache` map a hold id to its entry.
 */
export function suggestionChanges(
  w: Where,
  before: Record<string, unknown>,
  afterCache: Record<string, unknown>,
): KeyChange[] {
  const out: KeyChange[] = [];
  for (const [id, v] of Object.entries(afterCache ?? {}))
    if (JSON.stringify(before?.[id]) !== JSON.stringify(v))
      out.push({
        bucket: "decisions",
        key: liveKey(w, `suggest.${id}`),
        op: "put",
        value: v,
      });
  for (const id of Object.keys(before ?? {}))
    if (!(id in (afterCache ?? {})))
      out.push({
        bucket: "decisions",
        key: liveKey(w, `suggest.${id}`),
        op: "delete",
      });
  return out;
}

/** Assimilations as `assimilation list --json` gives them for this machine: one key per assimilation. */
export function assimilationChanges(
  machine: string,
  before: unknown[],
  afterList: unknown[],
): KeyChange[] {
  const key = (a: Record<string, unknown>) =>
    liveKey(
      { machine, spacedock: String(a.project ?? MACHINE_WIDE) },
      String(a.id),
    );
  const ok = (x: unknown[]) =>
    (Array.isArray(x) ? x : []).filter(
      (a): a is Record<string, unknown> => typeof obj(a).id === "string",
    );
  const old = new Map(ok(before).map((a) => [key(a), a]));
  const out: KeyChange[] = [];
  const seen = new Set<string>();
  for (const a of ok(afterList)) {
    const k = key(a);
    seen.add(k);
    if (JSON.stringify(old.get(k)) !== JSON.stringify(a))
      out.push({ bucket: "assimilations", key: k, op: "put", value: a });
  }
  for (const k of old.keys())
    if (!seen.has(k))
      out.push({ bucket: "assimilations", key: k, op: "delete" });
  return out;
}

/** The largest value per bucket in a set of values keyed `<bucket>/<key>` (log lines measured as one bucket). */
export function largestPerBucket(
  values: Map<string, unknown>,
  log: LogLine[] = [],
): Record<string, { key: string; bytes: number; count: number }> {
  const out: Record<string, { key: string; bytes: number; count: number }> = {};
  const note = (bucket: string, key: string, v: unknown) => {
    const b = valueBytes(v);
    const o = out[bucket] ?? { key: "", bytes: 0, count: 0 };
    out[bucket] = o;
    o.count++;
    if (b > o.bytes) {
      o.bytes = b;
      o.key = key;
    }
  };
  for (const [k, v] of values) {
    const i = k.indexOf("/");
    note(k.slice(0, i), k.slice(i + 1), v);
  }
  for (const l of log) note("log", l.id, l);
  return out;
}
