// Finished work is picked up or raised, never forgotten (task P30.SS2.SH5.T1). A Task whose agent reported done, blocked or
// failed carries a mark, `unhandled`, in the plan until something happened to it; the Dashboard lists the marked Tasks.
//
//   * Handled is: accepted, done, sent back or given a new order, dispatched again, on the landing queue or merged, tied to
//     a Task that still has to land, put aside in the plan, or a question about it that waits for the owner or was answered.
//   * A done report is looked at by a note on the Task that the supervisor or the owner wrote after it: no reminder and no
//     question until 4 hours after the last such note; then the reminder again, and only then the question. A line of a
//     retro carries no name of who settled or dropped it, so it does not count.
//   * After `unhandled_tell_minutes` the First Mate is told again, once.
//   * After `unhandled_raise_minutes` it goes on the Decisions page and one line goes in the team chat, with no First Mate
//     needed. A First Mate told late (no watcher ran) gets the time between the two first.
//   * The moment it is handled the mark goes, a wake that still waits is taken back, the decision is closed, and one more
//     line in the chat says how it was handled.
//
// A chat line that waited too long for a busy agent is marked and raised the same way (`markUndelivered`).
//
// The mark is in the plan, so no restart and no second watcher tells or raises a thing twice: the decision is found by its
// `source` and a chat line by its `input`. Only a machine whose ledger holds the report acts on it.
import { statSync } from "node:fs";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import type { DecisionOption } from "./decision-options.ts";
import { sameMachine } from "./dispatch-template.ts";
import {
  getFleetHome,
  isHeld,
  listSpacedocks,
  readFleetSettings,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import { branchCommitQuick, defaultBaseQuick } from "./git-refs.ts";
import { runGitHidden } from "./git-run.ts";
import { closeNotNeeded, holdTask } from "./hold.ts";
import { waitsForOwner } from "./hold-fields.ts";
import { INBOX_ACCEPTED } from "./inbox.ts";
import { type LandEntry, readLandQueue } from "./land.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { ACK_KIND, SAY_KIND, say } from "./mailbox.ts";
import { sharedPlanPath } from "./plan-share.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import { REPORT_KIND, REPORT_STATES, RESOLVED } from "./report.ts";
import { commentKind, TASK_REJECTED } from "./task-comments.ts";
import {
  enqueueWake,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

/** What the mark on a Task says: one for its report, and one for a chat line its agent never got. */
export interface Unhandled {
  kind: "done" | "blocked" | "failed" | "message";
  /** The ledger record it is about. */
  id: string;
  /** Since when it waits. */
  at: string;
  /** The Task was in review: out of it again, somebody moved it. */
  review?: true;
  /** When the supervisor or the owner last noted the done Task. */
  looked?: string;
  /** When the First Mate was told again. */
  told?: string;
  /** The decision it was raised as. */
  raised?: string;
}

declare module "./plan-store.ts" {
  // Kept beside the rules for it; the plan's own check passes keys it does not know.
  interface PlanItem {
    unhandled?: Unhandled[];
  }
}

export const UNHANDLED_EVERY_MS = 5_000;
export const UNHANDLED_TELL_MS = 30 * 60_000;
export const UNHANDLED_RAISE_MS = 2 * 60 * 60_000;
/** How long a look at finished work holds the reminder back. */
export const UNHANDLED_LOOKED_MS = 4 * 60 * 60_000;
export const UNHANDLED_REASON = "unhandled";
/** Who writes the lines in the team chat: the main chat shows the Director's. */
const SPEAKER = "director";
/** The fleet's own machinery: a line it puts in an agent's inbox is no new order. */
const MACHINERY = new Set(["watcher", "landing"]);
/** Who a note counts as a look from: the owner's names, and the ones the supervisor signs with. */
const SUPERVISOR = new Set([
  "first-mate",
  "firstmate",
  "orchestrator",
  "supervisor",
]);
const SOURCE_PREFIX = "unhandled:";
const DISPATCH_KIND = "ship.dispatch";
/**
 * Whether a record of this kind can change what is unhandled. A function, not a Set made at load: this module and report.ts
 * and mailbox.ts load each other in a cycle through supervisor.ts, and the names are not set yet then.
 */
const moves = (kind: string): boolean =>
  [
    DISPATCH_KIND,
    REPORT_KIND,
    INBOX_ACCEPTED,
    TASK_REJECTED,
    ACK_KIND,
    SAY_KIND,
  ].includes(kind);

export interface UnhandledLimits {
  tellMs: number;
  raiseMs: number;
}

/** The times set in the fleet's `settings.json`, or the ones above. */
export function unhandledLimits(fleetHome: string): UnhandledLimits {
  const s = readFleetSettings(fleetHome);
  const ms = (m: number | undefined, unset: number) =>
    m === undefined ? unset : Math.round(m * 60_000);
  return {
    tellMs: ms(s?.unhandled_tell_minutes, UNHANDLED_TELL_MS),
    raiseMs: ms(s?.unhandled_raise_minutes, UNHANDLED_RAISE_MS),
  };
}

export const unhandledSource = (id: string): string => `${SOURCE_PREFIX}${id}`;
const wakeId = (spacedock: string, id: string): string =>
  `unhandled-${spacedock}-${id}`;
/** The record, and the look after it: what is told and asked anew after each look is kept apart by this. */
const keyOf = (m: Unhandled): string =>
  m.looked === undefined ? m.id : `${m.id}@${m.looked}`;
/** The record a key, a source's or a wake's, is about. */
const recordOf = (key: string): string => key.split("@")[0] as string;

/** The latest note by the supervisor or the owner written after `since`. */
function lookedAt(item: PlanItem, since: string): string | undefined {
  let last: string | undefined;
  for (const n of item.notes ?? []) {
    const by = n.by.trim().toLowerCase();
    if (commentKind(by) !== "owner" && !SUPERVISOR.has(by)) continue;
    if (Date.parse(n.ts) > Date.parse(last ?? since)) last = n.ts;
  }
  return last;
}

const nameKey = (task: string): string => task.toLowerCase();
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** "40 min", "2 h", "2 h 5 min", "3 days". */
export function agoText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

// ---------------------------------------------------------------------------
// What is unhandled

/** What this machine's ledger says of a Task since its latest dispatch here. */
interface Seen {
  dispatch?: LedgerRecord;
  /** Its latest status report. */
  report?: LedgerRecord;
  /** How that report was handled since. */
  over?: string;
  /** Its latest done report that no order followed: a "working" line with more detail after it does not undo it. */
  finished?: LedgerRecord;
}

function seenIn(records: readonly LedgerRecord[]): Map<string, Seen> {
  const out = new Map<string, Seen>();
  const of = (task: string): Seen => {
    const k = nameKey(task);
    const had = out.get(k);
    if (had !== undefined) return had;
    const made: Seen = {};
    out.set(k, made);
    return made;
  };
  for (const r of records) {
    const task = text(r.data?.task);
    if (r.kind === DISPATCH_KIND && task !== "")
      out.set(nameKey(task), { dispatch: r });
    else if (r.kind === REPORT_KIND && r.actor?.startsWith(BERTH_PREFIX)) {
      const s = of(r.actor.slice(BERTH_PREFIX.length));
      const state = text(r.data?.state);
      if ((REPORT_STATES as readonly string[]).includes(state)) {
        s.report = r;
        s.over = undefined;
        if (state === "done") s.finished = r;
      } else if (
        state === RESOLVED &&
        s.report?.data?.state === "blocked" &&
        s.report.data.key === r.data?.key
      )
        s.over = "its agent closed the report";
    } else if (task !== "" && isOrder(r)) {
      const s = of(task);
      s.finished = undefined;
      if (s.report !== undefined) s.over = "it was given a new order";
    } else if (r.kind === TASK_REJECTED && task !== "") {
      const s = of(task);
      s.finished = undefined;
      if (s.report !== undefined) s.over = "it was sent back";
    }
  }
  return out;
}

const isOrder = (r: LedgerRecord): boolean =>
  r.kind === INBOX_ACCEPTED && !MACHINERY.has(r.actor ?? "");

/** What is asked beside the plan and the ledger. */
export interface UnhandledView {
  here: string;
  queue: readonly Pick<LandEntry, "task">[];
  /** Whether the commit a report was made at is merged, or in a Task that lands (git). */
  carried: (sha: string) => string | undefined;
}

/** How the Task as a whole was handled, by the plan alone. */
function overInPlan(item: PlanItem, v: UnhandledView): string | undefined {
  if (item.accepted !== undefined) return "it was accepted";
  if (item.status === "done") return "it is done";
  if (v.queue.some((e) => nameKey(e.task) === nameKey(item.id)))
    return "it is with the landing";
  return undefined;
}

/** A question about the Task that waits for the owner, or that somebody answered since `at`. */
function askedAbout(plan: Plan, id: string, m: Unhandled): string | undefined {
  for (const i of plan.items) {
    const h = i.hold;
    if (h?.origin !== id) continue;
    const answered = h.state === "answered";
    if (recordOf(h.source ?? "") === unhandledSource(m.id)) {
      // One that a later look closed is not an answer; the owner's always is.
      const counts =
        h.source === unhandledSource(keyOf(m)) ||
        h.answer?.by === "fleet-admiral";
      if (answered && counts) return "its question was answered";
      continue;
    }
    if (!answered && waitsForOwner(h))
      return "a question about it waits for the owner";
    if (
      answered &&
      h.answer?.by !== undefined &&
      Date.parse(h.answer.at) > Date.parse(m.at)
    )
      return "a question about it was answered";
  }
  return undefined;
}

/** What became of a Task's report: its mark while nothing did, else how it was handled. */
function reportMark(
  plan: Plan,
  byId: ReadonlyMap<string, PlanItem>,
  item: PlanItem,
  seen: Seen | undefined,
  v: UnhandledView,
): { mark?: Unhandled; over?: { id: string; how: string } } {
  const last = text(seen?.report?.data?.state);
  const r =
    item.status === "review" && !["done", "blocked", "failed"].includes(last)
      ? seen?.finished
      : seen?.report;
  const kind = r?.data?.state;
  if (
    seen === undefined ||
    r === undefined ||
    (kind !== "done" && kind !== "blocked" && kind !== "failed")
  )
    return {};
  // A loop's run that found nothing asks nobody to look (src/wake-queue.ts).
  if (kind === "done" && /^quiet:/i.test(text(r.data?.line).trim())) return {};
  const over = (how: string) => ({ over: { id: r.id, how } });
  if (seen.over !== undefined) return over(seen.over);
  const settled = overInPlan(item, v);
  if (settled !== undefined) return over(settled);
  if (item.status === "todo" || item.status === "backlog")
    return over("it was put aside in the plan");
  const sent = seen.dispatch?.data;
  if (
    item.machine !== undefined &&
    item.machine !== "" &&
    ![v.here, sent?.machine, sent?.teleported_from].some(
      (m) => typeof m === "string" && sameMachine(m, item.machine as string),
    )
  )
    return over("it runs on another machine now");
  const had = item.unhandled?.find((m) => m.id === r.id);
  if (had?.review === true && item.status !== "review")
    return over("it was moved on in the plan");

  let at = r.ts;
  if (kind === "done") {
    if (item.lands_with !== undefined) {
      const by = byId.get(item.lands_with);
      if (by !== undefined && by.status !== "done")
        return over(`it lands with ${by.id}`);
      // It closes with that Task. One that did not is waiting from then on.
      if (by?.completed !== undefined && by.completed > at) at = by.completed;
    }
    const sha = text(r.data?.sha);
    // A branch nothing was built on is in main from the start: that is no landing.
    if (sha !== "" && sha !== sent?.commit && r.data?.changed !== 0) {
      const by = v.carried(sha);
      if (by !== undefined) return over(by);
    }
  }
  const looked = kind === "done" ? lookedAt(item, r.ts) : undefined;
  // What was told and asked before the last look is over: both come again.
  const kept = had?.looked === looked ? had : undefined;
  const mark: Unhandled = {
    kind,
    id: r.id,
    at,
    ...(item.status === "review" ? { review: true as const } : {}),
    ...(looked === undefined ? {} : { looked }),
    ...(kept?.told === undefined ? {} : { told: kept.told }),
    ...(kept?.raised === undefined ? {} : { raised: kept.raised }),
  };
  const asked = askedAbout(plan, item.id, mark);
  return asked === undefined ? { mark } : over(asked);
}

/** How a chat line its agent never got was handled since. */
function messageOver(
  plan: Plan,
  item: PlanItem,
  m: Unhandled,
  records: readonly LedgerRecord[],
  v: UnhandledView,
): string | undefined {
  const settled = overInPlan(item, v);
  if (settled !== undefined) return settled;
  const me = [nameKey(item.id), nameKey(`${BERTH_PREFIX}${item.id}`)];
  const at = records.findIndex((r) => r.id === m.id);
  for (const r of records.slice(at + 1)) {
    if (r.kind === ACK_KIND && r.data?.message === m.id)
      return "its agent read the line";
    if (r.kind === SAY_KIND && me.includes(nameKey(text(r.data?.from))))
      return "its agent wrote since";
    if (nameKey(text(r.data?.task)) !== me[0]) continue;
    if (r.kind === DISPATCH_KIND) return "its agent was started again";
    if (isOrder(r)) return "its agent was given a new order";
  }
  return askedAbout(plan, item.id, m);
}

export interface UnhandledFound {
  /** The marks each Task should carry. */
  marks: Map<string, Unhandled[]>;
  /** How each handled thing was handled, by its record. */
  over: Map<string, string>;
}

/** Every unhandled thing of one project, from its plan and this machine's ledger. */
export function findUnhandled(
  plan: Plan,
  records: readonly LedgerRecord[],
  v: UnhandledView,
): UnhandledFound {
  const seen = seenIn(records);
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const marks = new Map<string, Unhandled[]>();
  const over = new Map<string, string>();
  for (const item of plan.items) {
    if (item.level !== "task" || item.hold !== undefined) continue;
    const had = item.unhandled ?? [];
    const out: Unhandled[] = [];
    const rep = reportMark(plan, byId, item, seen.get(nameKey(item.id)), v);
    if (rep.mark !== undefined) out.push(rep.mark);
    if (rep.over !== undefined) over.set(rep.over.id, rep.over.how);
    for (const m of had) {
      if (m.id === rep.mark?.id || m.id === rep.over?.id) continue;
      // Another machine's to judge.
      if (!records.some((r) => r.id === m.id)) out.push({ ...m });
      else if (m.kind !== "message") over.set(m.id, "its agent reported again");
      else {
        const how = messageOver(plan, item, m, records, v);
        if (how === undefined) out.push({ ...m });
        else over.set(m.id, how);
      }
    }
    if (out.length > 0 || had.length > 0) marks.set(item.id, out);
  }
  return { marks, over };
}

// ---------------------------------------------------------------------------
// Words

const one = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};
const nameOf = (i: PlanItem): string => `${i.id} "${one(i.title, 120)}"`;

/** "reported done 2 h ago and nobody has looked at it". */
function saysOf(m: Unhandled, now: number): string {
  const ago = agoText(now - Date.parse(m.at));
  if (m.kind === "message")
    return `has a chat line that its busy agent did not get for ${ago}`;
  return m.looked !== undefined
    ? `reported ${m.kind} ${ago} ago, was last looked at ${agoText(now - Date.parse(m.looked))} ago and is still not accepted or sent back`
    : `reported ${m.kind} ${ago} ago and nobody has looked at it`;
}

export function tellLine(i: PlanItem, m: Unhandled, now: number): string {
  const how =
    m.kind === "done"
      ? `Check it, then fleetctl task accept ${i.id} "<words>", or send it back with fleetctl task reject ${i.id} "<words>"`
      : m.kind === "message"
        ? `Pass it on with fleetctl inbox send ${i.id} "<words>"`
        : `Answer it with fleetctl inbox send ${i.id} "<words>", or start it again`;
  return `${nameOf(i)} ${saysOf(m, now)}. ${how}. You are not told again: it goes to the owner next.`;
}

export function raisedQuestion(
  i: PlanItem,
  m: Unhandled,
  now: number,
): { prompt: string; options: DecisionOption[]; reasons: string } {
  const first: Record<Unhandled["kind"], [string, string]> = {
    done: [
      "Have the First Mate check it now",
      "The work says it is finished, so all that is missing is the look that accepts it or sends it back.",
    ],
    blocked: [
      "Have the First Mate unblock it now",
      "Its agent said it cannot go on by itself, and it stands still until somebody answers.",
    ],
    failed: [
      "Have the First Mate find out why and start it again",
      "Its agent gave up, and nothing more happens to it by itself.",
    ],
    message: [
      "Have the First Mate pass the line on now",
      "The agent works on without knowing what was written to it.",
    ],
  };
  const [text0, reason] = first[m.kind];
  return {
    prompt: `${nameOf(i)} ${saysOf(m, now)}. What should happen to it?`,
    options: [
      { text: text0, recommended: true, reason },
      {
        text: "Leave it as it is",
        recommended: false,
        reason: "Nothing waits for it, and it is not raised again.",
      },
    ],
    reasons: `The First Mate was told of it and nothing was done with it. Recommended: ${text0}. ${reason}`,
  };
}

// ---------------------------------------------------------------------------
// The watcher's side

export interface UnhandledRuntime {
  /** Per project: its files at the last pass, the ledger records seen then, and when the next step is due. */
  seen: Map<string, { mark: string; records: number; due: number }>;
  /** `<commit> <tip>`: whether the commit is in it. Two commits never change that. */
  inside: Map<string, boolean>;
}

export const createUnhandledRuntime = (): UnhandledRuntime => ({
  seen: new Map(),
  inside: new Map(),
});

export interface UnhandledOptions {
  fleetHome?: string;
  wakes: WakeQueuePaths;
  now?: number;
  limits?: Partial<UnhandledLimits>;
  log?: (line: string) => void;
}

const filesMark = (root: string): string =>
  [planPath(root), sharedPlanPath(root)]
    .map((f) => {
      try {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "-";
      }
    })
    .join("|");

/** Whether a commit is on the default branch, or on the branch of an accepted Task that still has to land. */
function carriedIn(
  root: string,
  plan: Plan,
  rt: UnhandledRuntime,
): UnhandledView["carried"] {
  let tips: Array<[tip: string, how: string]> | undefined;
  const find = () => {
    const out = new Map<string, string>();
    const add = (branch: string, how: string) => {
      for (const b of [branch, `origin/${branch.replace(/^origin\//, "")}`]) {
        const at = branchCommitQuick(root, b);
        if (typeof at === "string" && !out.has(at)) out.set(at, how);
      }
    };
    const base = defaultBaseQuick(root);
    if (base !== null) add(base, "it is merged");
    for (const i of plan.items)
      if (i.accepted !== undefined && i.status !== "done")
        add(`${BERTH_BRANCH_PREFIX}${i.id}`, `it lands with ${i.id}`);
    return [...out];
  };
  return (sha) => {
    tips ??= find();
    for (const [tip, how] of tips) {
      const k = `${sha} ${tip}`;
      let is = rt.inside.get(k);
      if (is === undefined) {
        const r = runGitHidden(root, ["merge-base", "--is-ancestor", sha, tip]);
        is = r.code === 0;
        // 1 is git's no; anything else (a commit that is not here yet) may change.
        if (r.code <= 1) rt.inside.set(k, is);
      }
      if (is) return how;
    }
    return undefined;
  };
}

/** One look at every project whose plan or ledger changed, or where a time is up. */
export async function unhandledPass(
  rt: UnhandledRuntime,
  o: UnhandledOptions,
): Promise<void> {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const now = o.now ?? Date.now();
  const limits = { ...unhandledLimits(fleetHome), ...o.limits };
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists || isHeld(s.status)) continue;
    try {
      const records = readLedger(ledgerPath(s.path)).records;
      const mark = `${filesMark(s.path)}|${limits.tellMs}|${limits.raiseMs}`;
      const was = rt.seen.get(s.path);
      if (
        was !== undefined &&
        was.mark === mark &&
        now < was.due &&
        records.length >= was.records &&
        !records.slice(was.records).some((r) => moves(r.kind))
      ) {
        was.records = records.length;
        continue;
      }
      const due = await passOver(
        s,
        records,
        rt,
        { ...o, fleetHome, now },
        limits,
      );
      rt.seen.set(s.path, {
        // What the pass wrote itself is looked at once more: what it raised may be answered already.
        mark,
        records: records.length,
        due,
      });
    } catch (e) {
      o.log?.(
        `unhandled ${s.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

/** One project; returns when its next step is due. */
async function passOver(
  s: { name: string; path: string },
  records: readonly LedgerRecord[],
  rt: UnhandledRuntime,
  o: UnhandledOptions & { fleetHome: string; now: number },
  limits: UnhandledLimits,
): Promise<number> {
  const plan = readPlan(s.path);
  if (plan === undefined) return Number.POSITIVE_INFINITY;
  const { now } = o;
  const iso = new Date(now).toISOString();
  const mirror = {
    mirrorDir: spacedockMirrorDir(s.path, { fleetHome: o.fleetHome }),
  };
  const found = findUnhandled(plan, records, {
    here: thisSector({ fleetHome: o.fleetHome }),
    queue: readLandQueue(s.path),
    carried: carriedIn(s.path, plan, rt),
  });
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  let due = Number.POSITIVE_INFINITY;

  // How long the First Mate has after it was told again.
  const grace = Math.max(0, limits.raiseMs - limits.tellMs);
  // A reminder from before a look that still waits is taken back.
  const current = new Map(
    [...found.marks.values()]
      .flat()
      .filter((m) => m.looked !== undefined)
      .map((m) => [wakeId(s.name, m.id), wakeId(s.name, keyOf(m))]),
  );
  if (current.size > 0)
    withdrawWakes(o.wakes, (e) => {
      const now = current.get(recordOf(e.id));
      return e.reason === UNHANDLED_REASON && !!now && now !== e.id;
    });
  for (const [id, marks] of found.marks) {
    const item = byId.get(id) as PlanItem;
    for (const m of marks) {
      if (m.raised !== undefined) continue;
      if (!records.some((r) => r.id === m.id)) continue; // another machine's
      const tellAt = Math.max(
        Date.parse(m.at) + limits.tellMs,
        m.looked === undefined ? 0 : Date.parse(m.looked) + UNHANDLED_LOOKED_MS,
      );
      if (m.told === undefined) {
        if (now < tellAt) {
          due = Math.min(due, tellAt);
          continue;
        }
        enqueueWake(o.wakes, {
          id: wakeId(s.name, keyOf(m)),
          ts: iso,
          spacedock: s.name,
          actor: `${BERTH_PREFIX}${id}`,
          state: m.kind === "message" ? "blocked" : m.kind,
          line: tellLine(item, m, now),
          reason: UNHANDLED_REASON,
        });
        m.told = iso;
        o.log?.(`${s.name}: told the First Mate again: ${id} (${m.kind})`);
      }
      const raiseAt = Math.max(
        Date.parse(m.at) + limits.raiseMs,
        Date.parse(m.told) + grace,
      );
      if (now < raiseAt) {
        due = Math.min(due, raiseAt);
        continue;
      }
      const source = unhandledSource(keyOf(m));
      const held = await holdTask(s.path, {
        origin: id,
        ...raisedQuestion(item, m, now),
        noAuto: true,
        source,
        reuse: (p) => p.items.find((i) => i.hold?.source === source),
      });
      await say(
        s.path,
        SPEAKER,
        "all",
        `${nameOf(item)} ${saysOf(m, now)}. It is on the Decisions page now.`,
        { ...mirror, task: id, input: `unhandled-${keyOf(m)}` },
      );
      m.raised = held.id;
      o.log?.(`${s.name}: raised ${id} (${m.kind}) as ${held.id}`);
    }
  }

  // What was handled leaves the queue and the Decisions page. A decision is found by its source, so one whose mark was
  // lost on the way is closed too.
  if (found.over.size > 0) {
    const gone = new Set(
      [...found.over.keys()].map((id) => wakeId(s.name, id)),
    );
    withdrawWakes(
      o.wakes,
      (e) => e.reason === UNHANDLED_REASON && gone.has(recordOf(e.id)),
    );
  }
  for (const q of plan.items) {
    const source = q.hold?.source;
    if (source?.startsWith(SOURCE_PREFIX) !== true) continue;
    const key = source.slice(SOURCE_PREFIX.length);
    const id = recordOf(key);
    const origin = q.hold?.origin ?? "";
    const task = byId.get(origin);
    if (task === undefined || !records.some((r) => r.id === id)) continue;
    const mark = found.marks.get(origin)?.find((m) => m.id === id);
    if (mark !== undefined && keyOf(mark) === key) continue;
    // Still marked, under another key: somebody looked at it since this was asked.
    if (mark !== undefined) {
      if (q.hold?.state === "answered") continue;
      await closeNotNeeded(s.path, q.id, "it was looked at");
      await say(
        s.path,
        SPEAKER,
        "all",
        `${nameOf(task)} was looked at: its question is closed. It comes back if the work is still not accepted or sent back in 4 h.`,
        { ...mirror, task: origin, input: `unhandled-over-${key}` },
      );
      o.log?.(`${s.name}: ${origin} was looked at`);
      continue;
    }
    const how = found.over.get(id) ?? "something was done with it since";
    if (q.hold?.state !== "answered") await closeNotNeeded(s.path, q.id, how);
    else if (!task.unhandled?.some((m) => m.id === id)) continue; // said and closed before
    await say(s.path, SPEAKER, "all", `${nameOf(task)} is handled: ${how}.`, {
      ...mirror,
      task: origin,
      input: `unhandled-over-${key}`,
    });
    o.log?.(`${s.name}: ${origin} is handled: ${how}`);
  }

  await writeMarks(s.path, plan, found.marks);
  return due;
}

const sameMarks = (a: readonly Unhandled[], b: readonly Unhandled[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Put the marks on the Tasks where they differ; a Task whose marks changed since they were read waits for the next look. */
async function writeMarks(
  root: string,
  read: Plan,
  marks: ReadonlyMap<string, Unhandled[]>,
): Promise<void> {
  const had = new Map(read.items.map((i) => [i.id, i.unhandled ?? []]));
  const moved = [...marks].filter(
    ([id, m]) => !sameMarks(had.get(id) ?? [], m),
  );
  if (moved.length === 0) return;
  const next = new Map(moved);
  await updatePlan(root, {}, (current) => {
    if (current === undefined) return { plan: undefined, result: undefined };
    let changed = false;
    const items = current.items.map((i) => {
      const m = next.get(i.id);
      if (m === undefined || !sameMarks(i.unhandled ?? [], had.get(i.id) ?? []))
        return i;
      changed = true;
      const { unhandled: _, ...rest } = i;
      return m.length === 0 ? rest : { ...rest, unhandled: m };
    });
    return {
      plan: changed ? { ...current, items } : undefined,
      result: undefined,
    };
  });
}

/**
 * A chat line for the agent of a Task waited too long and is given up: it is marked on that Task, and told and raised like
 * finished work. False when `agent` is no open Task of the plan.
 */
export async function markUndelivered(
  root: string,
  agent: string,
  message: { id: string; at: string },
): Promise<boolean> {
  const name = nameKey(agent).replace(/^cmd-/, "");
  const isIt = (i: PlanItem) =>
    i.level === "task" &&
    i.hold === undefined &&
    i.status !== "done" &&
    nameKey(i.id) === name;
  if (readPlan(root)?.items.some(isIt) !== true) return false;
  return updatePlan(root, {}, (current) => {
    const item = current?.items.find(isIt);
    if (current === undefined || item === undefined)
      return { plan: undefined, result: false };
    const had = item.unhandled ?? [];
    if (had.some((m) => m.id === message.id))
      return { plan: undefined, result: true };
    const unhandled: Unhandled[] = [
      ...had,
      { kind: "message", id: message.id, at: message.at },
    ];
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i === item ? { ...i, unhandled } : i)),
      },
      result: true,
    };
  });
}
