// `fleetctl status` (plan task P1.SS2.SH1.T8): where everything is, read in one call from what
// is already surfaced, so a status question is answered in a second and a few hundred tokens
// instead of by opening berths, terminals and branches. It reads only files: the plan, the
// ledger (`ship.report`, `ship.merge`) and the steering inbox. For each Task in flight it gives
// the last report and how long ago, the decisions, blockers and waits still open, and the last
// order sent down; for the spacedock it gives the decisions waiting on the Fleet Admiral, the
// decisions made and the work finished in the window. `--task <id>` is one Task's timeline.
//
// The same digest is kept in `.fleet/status.md` (ignored by git with the rest of `.fleet/`):
// every `fleetctl report` rewrites it, best effort, so the owner can open one file to see where
// things are without asking. It starts no core and calls no agent. Standard library only.

import { existsSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { SILO_DIR } from "./commission.ts";
import { openQuestionsOf } from "./director-handoff.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import {
  answeredHolds,
  type BearingHold,
  heldByName,
  openHolds,
} from "./hold.ts";
import { answeredByLevel, waitsForOwner } from "./hold-fields.ts";
import { inboxHistory } from "./inbox.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import {
  type LiveStoreSummary,
  liveStoreSummary,
  monitorUp,
  type SummaryOptions,
} from "./livestore-health.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { planGateOf } from "./plan-gate.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import { countedPriority } from "./plan-order.ts";
import {
  findPlanRoot,
  lentPlanLine,
  type Plan,
  PlanError,
  type PlanItem,
  readPlan,
} from "./plan-store.ts";
import { KEYED_OPEN, RESOLVED, shownState } from "./report.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const STATUS_FILE = "status.md";
/** The window, in hours, for decisions made and work finished. */
export const DEFAULT_SINCE_HOURS = 24;
/** A text line is cut here so the whole digest stays small; `--json` is never cut. */
export const LINE_LIMIT = 160;
/** Decided and finished lines the text shows per spacedock, newest first; `--full` shows all. */
export const RECENT_LIMIT = 10;
/** Entries a `--task` timeline shows by default. */
export const TIMELINE_LIMIT = 20;

const IN_FLIGHT = ["doing", "review", "blocked"];

export interface StatusOptions {
  platform?: Platform;
  home?: string;
  /** The time "now" is read at; tests pin it. */
  now?: Date;
  sinceHours?: number;
  /** Where the Director keeps its questions for the Orchestrator; default: this machine's fleet home. */
  fleetHome?: string;
}

export interface Said {
  at: string;
  line: string;
}

export interface LastReport extends Said {
  state: string;
}

export interface OpenItem extends Said {
  state: string;
  key: string;
}

export interface Order extends Said {
  from: string;
  /** Whether the Commander acknowledged it. */
  handled: boolean;
}

export interface TaskStatus {
  id: string;
  title: string;
  status: string;
  priority: string;
  /** Why the plan has it blocked, when it says. */
  blockedReason?: string;
  last?: LastReport;
  open: OpenItem[];
  lastOrder?: Order;
}

export interface Decided extends Said {
  task: string;
  /** `owner` for an answered hold, `level` for one a level below him held, `resolved` for a Commander closing its key. */
  by: "owner" | "level" | "resolved";
  /** Who that level is: "the Captain of P1.SS1.SH1". */
  level?: string;
}

export interface Finished extends Said {
  task: string;
  /** `done` for a done report, `merged` for a merge. */
  how: "done" | "merged";
}

/** A question the Director holds for the Orchestrator about Tasks of this project. */
export interface HeldQuestion {
  id: string;
  with: string;
  prompt: string;
  /** The Tasks of this project it names. */
  tasks: string[];
  at: string;
}

function heldQuestions(root: string, o: StatusOptions): HeldQuestion[] {
  try {
    const fleetHome =
      o.fleetHome ??
      getFleetHome({
        ...(o.home === undefined ? {} : { home: o.home }),
        ...(o.platform === undefined ? {} : { platform: o.platform }),
      });
    const p = { platform: o.platform ?? (process.platform as Platform) };
    const here = normalizePath(root, p).toLowerCase();
    return openQuestionsOf(fleetHome, root).map((q) => ({
      id: q.id,
      with: q.with,
      prompt: q.prompt,
      tasks: q.tasks
        .filter((t) => normalizePath(t.root, p).toLowerCase() === here)
        .map((t) => t.task),
      at: q.asked,
    }));
  } catch {
    return []; // no fleet home to read: nothing is held
  }
}

export interface DockStatus {
  spacedock: string;
  path: string;
  asOf: string;
  sinceHours: number;
  inFlight: TaskStatus[];
  queued: number;
  /** The decisions that wait for the owner. */
  waiting: BearingHold[];
  /** The questions a level below the owner holds (task P28.SS5.SH1.T1). */
  questions: BearingHold[];
  /**
   * The Director's open questions that name a Task here (task P28.SS1.SH1.T2): held for the Orchestrator, never
   * the owner's to answer, so they are not in `waiting`.
   */
  held: HeldQuestion[];
  decided: Decided[];
  finished: Finished[];
  /** Whether build Tasks wait for an approved spec and a real breakdown, and the line that says so (task P30.SS1.SH1.T40). */
  planGate?: { held: boolean; line: string };
}

export interface TimelineEntry extends Said {
  kind: "report" | "order";
  who: string;
  state?: string;
  key?: string;
}

export interface TaskTimeline {
  spacedock: string;
  task: TaskStatus;
  desc: string;
  entries: TimelineEntry[];
}

/** The Task a ledger actor speaks for: `cmd-<task>` (any case) is that Task's berth. */
export function taskOfActor(
  actor: string | undefined,
  ids: readonly string[],
): string | undefined {
  if (actor === undefined) return undefined;
  const bare = actor.replace(/^cmd-/i, "").toLowerCase();
  return ids.find((id) => id.toLowerCase() === bare);
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

function reportsByTask(
  records: LedgerRecord[],
  ids: readonly string[],
): Map<string, LedgerRecord[]> {
  const out = new Map<string, LedgerRecord[]>();
  for (const r of records) {
    if (r.kind !== "ship.report") continue;
    const id = taskOfActor(r.actor, ids);
    if (id === undefined) continue;
    const list = out.get(id) ?? [];
    list.push(r);
    out.set(id, list);
  }
  return out;
}

/** The keyed decisions, blockers and waits a Task's reports left open, oldest first. */
export function openItems(reports: LedgerRecord[]): OpenItem[] {
  const open = new Map<string, OpenItem>();
  for (const r of reports) {
    const state = text(r.data?.state);
    const key = text(r.data?.key);
    if (key === "") continue;
    if (state === RESOLVED) open.delete(key);
    else if (KEYED_OPEN.includes(state))
      open.set(key, {
        key,
        state: shownState(r.data),
        line: text(r.data?.line),
        at: r.ts,
      });
  }
  return [...open.values()];
}

function lastOrder(
  root: string,
  id: string,
  o: StatusOptions,
): Order | undefined {
  try {
    const h = inboxHistory(root, id, { platform: o.platform, home: o.home });
    const m = h[h.length - 1];
    if (m === undefined) return undefined;
    return { at: m.sent, line: m.line, from: m.from, handled: m.handled };
  } catch {
    return undefined; // an unreadable inbox has no order to show
  }
}

function taskStatus(
  root: string,
  plan: Plan,
  i: PlanItem,
  reports: LedgerRecord[],
  o: StatusOptions,
): TaskStatus {
  const r = reports[reports.length - 1];
  const order = lastOrder(root, i.id, o);
  return {
    id: i.id,
    title: i.title,
    status: i.status,
    priority: countedPriority(plan, i).priority,
    ...(i.blocked_reason ? { blockedReason: i.blocked_reason } : {}),
    ...(r === undefined
      ? {}
      : {
          last: {
            state: shownState(r.data),
            line: text(r.data?.line),
            at: r.ts,
          },
        }),
    open: openItems(reports),
    ...(order === undefined ? {} : { lastOrder: order }),
  };
}

function nameOf(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root;
}

/** Everything `fleetctl status` shows for one spacedock. */
export function readStatus(
  root: string,
  o: StatusOptions = {},
  name: string = nameOf(root),
): DockStatus {
  const now = o.now ?? new Date();
  const sinceHours = o.sinceHours ?? DEFAULT_SINCE_HOURS;
  const since = new Date(now.getTime() - sinceHours * 3_600_000).toISOString();
  const po = { platform: o.platform, home: o.home };
  const plan = readPlan(root, po);
  const tasks = (plan?.items ?? []).filter(
    (i) => i.level === "task" && i.hold === undefined,
  );
  const ids = tasks.map((t) => t.id);
  const file = ledgerPath(root, po);
  const records = existsSync(file) ? readLedger(file).records : [];
  const byTask = reportsByTask(records, ids);
  const inFlight = tasks
    .filter((t) => IN_FLIGHT.includes(t.status))
    .sort((a, b) => (a.ref ?? 0) - (b.ref ?? 0))
    .map((t) => taskStatus(root, plan as Plan, t, byTask.get(t.id) ?? [], o));
  const queued = tasks.filter(
    (t) => t.status === "todo" || t.status === "backlog",
  ).length;

  const decided: Decided[] = [];
  for (const a of plan === undefined ? [] : answeredHolds(root, po))
    if (a.at >= since)
      decided.push({
        task: a.id,
        at: a.at,
        ...(answeredByLevel(a, a.by)
          ? { by: "level", level: heldByName(a) }
          : { by: "owner" }),
        line: `${a.prompt} -> ${a.option}${a.words && a.words !== a.option ? ` (${a.words})` : ""}`,
      });
  const finished: Finished[] = [];
  // Newest first, so equal times keep the later ledger line first.
  for (const r of [...records].reverse()) {
    if (r.ts < since) continue;
    if (r.kind === "ship.merge") {
      const task = text(r.data?.task);
      if (task !== "")
        finished.push({
          task,
          at: r.ts,
          how: "merged",
          line: `merged into ${text(r.data?.branch) || "the default branch"}`,
        });
      continue;
    }
    if (r.kind !== "ship.report") continue;
    const task = taskOfActor(r.actor, ids);
    if (task === undefined) continue;
    const state = text(r.data?.state);
    if (state === RESOLVED)
      decided.push({
        task,
        at: r.ts,
        by: "resolved",
        line: text(r.data?.line),
      });
    else if (state === "done")
      finished.push({ task, at: r.ts, how: "done", line: text(r.data?.line) });
  }
  const newest = (a: Said, b: Said) => b.at.localeCompare(a.at);
  const holds = plan === undefined ? [] : openHolds(root, po);
  return {
    spacedock: name,
    path: root,
    asOf: now.toISOString(),
    sinceHours,
    inFlight,
    queued,
    waiting: holds.filter(waitsForOwner),
    questions: holds.filter((h) => !waitsForOwner(h)),
    held: heldQuestions(root, o),
    ...planGateOf(root, plan),
    decided: decided.sort(newest),
    finished: finished
      .sort(newest)
      .filter(
        (f, n, all) =>
          all.findIndex((g) => g.task === f.task && g.how === f.how) === n,
      ),
  };
}

/** One Task's reports and orders, newest last. */
export function readTimeline(
  root: string,
  id: string,
  o: StatusOptions = {},
): TaskTimeline {
  const po = { platform: o.platform, home: o.home };
  const plan = readPlan(root, po);
  const item = plan?.items.find((i) => i.id.toLowerCase() === id.toLowerCase());
  if (item === undefined)
    throw new PlanError(`no task ${id} in ${nameOf(root)}`);
  const file = ledgerPath(root, po);
  const records = existsSync(file) ? readLedger(file).records : [];
  const reports = reportsByTask(records, [item.id]).get(item.id) ?? [];
  const entries: TimelineEntry[] = reports.map((r) => ({
    kind: "report",
    who: r.actor ?? "",
    at: r.ts,
    line: text(r.data?.line),
    state: shownState(r.data),
    ...(text(r.data?.key) === "" ? {} : { key: text(r.data?.key) }),
  }));
  try {
    for (const m of inboxHistory(root, item.id, po))
      entries.push({ kind: "order", who: m.from, at: m.sent, line: m.line });
  } catch {
    // an unreadable inbox has no orders to show
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  return {
    spacedock: nameOf(root),
    task: taskStatus(root, plan as Plan, item, reports, o),
    desc: item.desc,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Text

/** "just now", "5m ago", "3h ago", "2d ago": how long ago `at` was. */
export function ago(at: string, now: Date): string {
  const ms = now.getTime() - Date.parse(at);
  if (!Number.isFinite(ms)) return "?";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function clip(s: string, n: number = LINE_LIMIT): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length <= n ? one : `${one.slice(0, n - 1)}…`;
}

/** The compact text of one spacedock's status. */
export function renderStatus(s: DockStatus, now: Date, full = false): string[] {
  const c = (x: string) => (full ? x.replace(/\s+/g, " ").trim() : clip(x));
  const out: string[] = [];
  const parts = [`${s.inFlight.length} in flight`, `${s.queued} queued`];
  if (s.waiting.length > 0) parts.push(`${s.waiting.length} waiting on you`);
  if (s.questions.length > 0)
    parts.push(`${s.questions.length} held by other levels`);
  if (s.held.length > 0)
    parts.push(`${s.held.length} held for the Orchestrator`);
  const opens = s.inFlight.reduce((n, t) => n + t.open.length, 0);
  if (opens > 0) parts.push(`${opens} open in tasks`);
  out.push(`${s.spacedock}: ${parts.join(", ")}`);
  for (const h of s.waiting)
    out.push(
      `  WAITING ON YOU ${h.id} (gates ${h.gates.id}): ${c(h.prompt)}${h.recommendation ? ` [recommended: ${c(h.recommendation)}]` : ""}`,
    );
  for (const h of s.questions)
    out.push(
      `  HELD BY ${heldByName(h).toUpperCase()} ${h.id} (gates ${h.gates.id}${h.since === undefined ? "" : `; ${ago(h.since, now)}`}): ${c(h.prompt)}${h.category === undefined || h.category === "routine" ? "" : ` [${h.category}: the owner answers it]`}`,
    );
  for (const q of s.held)
    out.push(
      `  HELD FOR THE ORCHESTRATOR ${q.id} (${q.tasks.slice(0, 5).join(", ")}${q.tasks.length > 5 ? ", ..." : ""}; ${ago(q.at, now)}): ${c(q.prompt)}`,
    );
  for (const t of s.inFlight) {
    const last =
      t.last === undefined
        ? "no report yet"
        : `${t.last.state} ${ago(t.last.at, now)}: ${c(t.last.line)}`;
    out.push(`  ${t.id} [${t.status}] ${last}`);
    if (t.blockedReason !== undefined)
      out.push(`    blocked because: ${c(t.blockedReason)}`);
    for (const k of t.open)
      out.push(
        `    OPEN ${k.state} ${k.key} (${ago(k.at, now)}): ${c(k.line)}`,
      );
    if (
      t.lastOrder !== undefined &&
      (t.last === undefined || t.lastOrder.at > t.last.at)
    )
      out.push(
        `    last order ${ago(t.lastOrder.at, now)} from ${t.lastOrder.from}${t.lastOrder.handled ? "" : " (not yet read)"}: ${c(t.lastOrder.line)}`,
      );
  }
  const cap = <T>(xs: T[]) => (full ? xs : xs.slice(0, RECENT_LIMIT));
  const more = (xs: unknown[]) => {
    if (!full && xs.length > RECENT_LIMIT)
      out.push(`    (${xs.length - RECENT_LIMIT} more; --full shows them)`);
  };
  if (s.decided.length > 0) {
    out.push(`  decided (last ${s.sinceHours}h):`);
    for (const d of cap(s.decided))
      out.push(
        `    ${d.at.slice(11, 16)} ${d.task} ${d.by === "owner" ? "you decided" : d.by === "level" ? `${d.level} decided` : "resolved"}: ${c(d.line)}`,
      );
    more(s.decided);
  }
  if (s.finished.length > 0) {
    out.push(`  finished (last ${s.sinceHours}h):`);
    for (const f of cap(s.finished))
      out.push(`    ${f.at.slice(11, 16)} ${f.task} ${f.how}: ${c(f.line)}`);
    more(s.finished);
  }
  return out;
}

export function renderTimeline(
  t: TaskTimeline,
  now: Date,
  limit: number = TIMELINE_LIMIT,
): string[] {
  const s = t.task;
  const out = [
    `${t.spacedock} ${s.id} [${s.status}, ${s.priority}] ${s.title}`,
  ];
  for (const k of s.open)
    out.push(`  OPEN ${k.state} ${k.key} (${ago(k.at, now)}): ${clip(k.line)}`);
  if (s.blockedReason !== undefined)
    out.push(`  blocked because: ${clip(s.blockedReason)}`);
  const shown = t.entries.slice(-limit);
  if (shown.length < t.entries.length)
    out.push(`  (${t.entries.length - shown.length} earlier entries left out)`);
  for (const e of shown) {
    const head =
      e.kind === "report"
        ? `${e.state}${e.key ? ` ${e.key}` : ""}`
        : `order from ${e.who}`;
    out.push(
      `  ${e.at.slice(5, 16).replace("T", " ")} ${head}: ${clip(e.line, 300)}`,
    );
  }
  if (t.entries.length === 0) out.push("  no reports or orders yet");
  return out;
}

/** The digest kept in `.fleet/status.md`. */
export function statusMarkdown(s: DockStatus, now: Date): string {
  return [
    `# ${s.spacedock}: where things are`,
    "",
    `As of ${s.asOf.slice(0, 16).replace("T", " ")} UTC, rewritten on every report (\`fleetctl status\` reads it fresh).`,
    "",
    "```",
    ...renderStatus(s, now, true),
    "```",
    "",
  ].join("\n");
}

/** Rewrite `.fleet/status.md` for `root`; returns the file. Written by rename, so a reader never sees half. */
export function writeStatusFile(root: string, o: StatusOptions = {}): string {
  const now = o.now ?? new Date();
  const p = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  const s = readStatus(root, { ...o, now });
  const file = joinPath(p, normalizePath(root, p), SILO_DIR, STATUS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, statusMarkdown(s, now));
  renameSync(tmp, file);
  return file;
}

// ---------------------------------------------------------------------------
// Command line

export const STATUS_USAGE =
  "Usage: fleetctl status [--root <repo>] [--task <id>] [--since <hours>] [--full] [--write] [--json]";

export interface StatusCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  fleetHome?: string;
  now?: Date;
  /**
   * The live store's state for `--json` (task P26.SS1.SH1.T3); tests pass stand-ins. Defaults to the real check
   * unless FLEETCTL_NO_LIVESTORE_CHECK=1 (the test preload sets it), and then the answer has no `livestore`.
   */
  liveStore?: () => Promise<LiveStoreSummary>;
  /** Merges the project's plan with the plan home's first; tests pass a stand-in. */
  homePull?: (root: string) => Promise<HomePullResult>;
}

function summaryOptions(o: StatusCommandOptions, home: string): SummaryOptions {
  return {
    fleetHome: o.fleetHome ?? getFleetHome({ home }),
    monitorUp,
  };
}

/** Run `fleetctl status`; returns the exit code. */
export async function runStatusCommand(
  args: string[],
  o: StatusCommandOptions,
): Promise<number> {
  let json = false;
  let full = false;
  let write = false;
  let root: string | undefined;
  let task: string | undefined;
  let since = DEFAULT_SINCE_HOURS;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (): string | undefined => {
      const v = args[++i];
      return v === undefined || v.startsWith("--") ? undefined : v;
    };
    if (a === "--json") json = true;
    else if (a === "--full") full = true;
    else if (a === "--write") write = true;
    else if (a === "--root" || a === "--task" || a === "--since") {
      const v = value();
      if (v === undefined) {
        o.err(`fleetctl status: ${a} needs a value`);
        return 2;
      }
      if (a === "--root") root = v;
      else if (a === "--task") task = v;
      else {
        since = Number(v);
        if (!Number.isFinite(since) || since <= 0) {
          o.err("fleetctl status: --since needs a number of hours above 0");
          return 2;
        }
      }
    } else {
      o.err(STATUS_USAGE);
      return 2;
    }
  }
  const platform = o.platform ?? (process.platform as Platform);
  const home = o.home ?? homedir();
  const now = o.now ?? new Date();
  const so: StatusOptions = {
    platform,
    home,
    now,
    sinceHours: since,
    ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
  };
  try {
    const docks: { name: string; path: string }[] = [];
    if (root !== undefined || task !== undefined) {
      const from = findPlanRoot(root ?? ".", { platform, home });
      const top = from.root;
      const lent = lentPlanLine(from);
      if (lent !== undefined) o.err(`fleetctl status: ${lent}`);
      docks.push({ name: nameOf(top), path: top });
      // Not the plan home: the home's plan first, as `task show` reads it (task P30.SS1.SH1.T87). The
      // whole-fleet read stays files only; the watcher keeps those copies fresh.
      const pulled = await (
        o.homePull ??
        ((r) =>
          pullFromHome(
            r,
            o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome },
          ))
      )(top);
      if (pulled.state === "timed-out" || pulled.state === "failed")
        o.err(`fleetctl status: ${pulled.line}`);
    } else
      for (const d of listSpacedocks({
        platform,
        home,
        fleetHome: o.fleetHome,
      }))
        if (d.exists) docks.push({ name: d.name, path: d.path });
    if (task !== undefined) {
      const t = readTimeline((docks[0] as { path: string }).path, task, so);
      if (json) o.out(JSON.stringify(t, null, 2));
      else
        for (const l of renderTimeline(
          t,
          now,
          full ? Number.MAX_SAFE_INTEGER : TIMELINE_LIMIT,
        ))
          o.out(l);
      return 0;
    }
    const all: DockStatus[] = [];
    for (const d of docks) {
      try {
        const s = readStatus(d.path, so, d.name);
        if (
          s.inFlight.length +
            s.queued +
            s.waiting.length +
            s.questions.length +
            s.held.length >
            0 ||
          root !== undefined
        )
          all.push(s);
        if (write) writeStatusFile(d.path, so);
      } catch (e) {
        if (e instanceof PlanError) {
          o.err(`fleetctl status: ${d.name}: ${e.message}`);
          continue; // one unreadable plan never hides the others
        }
        throw e;
      }
    }
    if (json) {
      // A whole-fleet read is `{ spacedocks, livestore }` (P26.SS1.SH1.T3); `--root` stays the list of one.
      const ls =
        root !== undefined
          ? undefined
          : (o.liveStore ??
            (process.env.FLEETCTL_NO_LIVESTORE_CHECK === "1"
              ? undefined
              : () => liveStoreSummary(summaryOptions(o, home))));
      o.out(
        JSON.stringify(
          ls === undefined ? all : { spacedocks: all, livestore: await ls() },
          null,
          2,
        ),
      );
    } else if (all.length === 0) o.out("nothing in flight, queued or waiting");
    else
      for (const s of all) for (const l of renderStatus(s, now, full)) o.out(l);
    return 0;
  } catch (e) {
    if (e instanceof PlanError) {
      o.err(`fleetctl status: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
