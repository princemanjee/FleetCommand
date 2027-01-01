// Plan merge (task P8.SS1.SH1.T90): one plan for a project on every machine. The plan travels with the project in
// git as `.fleet-plan/v2/plan.json` (src/plan-share.ts), so two machines can each change it before they meet. This is
// the one merge used everywhere the two meet: git's merge of the file (`fleetctl plan merge-driver`), a machine
// taking in a pulled plan, and the first meeting of two plans made apart before the plan was shared (the
// migration, with no common base). Pure: no files, no git.
//
//   * Items are matched by id. A field changed on one side only takes that side's value; a field changed on both
//     sides to different values is a conflict: it is settled by a fixed rule (below) and listed for the First Mate
//     with the value that was not kept, so nothing is lost.
//   * A title, description, priority or order carries the time it was last edited (`edited`, src/plan-order.ts): of
//     two values the later edit wins, so an older copy of the plan never puts back what the owner changed.
//   * The owner's authorization of a Task (`authorized`) carries its own time: the later press or take back stands.
//   * So does what a Task was prepared with (`prepared`): the later one stands, with the template it was made for
//     (`agent`), since its model is one of that template's.
//   * An id both sides added for different items (two machines each made the next task under one Ship, or the
//     PC's P3 and the Mac's P3 are different Planets) is a collision: the item with the smaller subtree (ties: the
//     incoming side) moves to the next free id, with its whole subtree and every reference to it, and the move is
//     listed. Ids that both sides already shared never change.
//   * An item removed on one side and changed on the other is kept and listed; one removed on one side and left
//     alone on the other goes, but only when the side that lacks it recorded the removal (`recordGone`, task
//     P30.SS1.SH1.T76): missing with no record means a save wrote an old copy over it, and it is kept and listed. The
//     same holds for an acceptance, an answer and a status that stepped back. A parent, an `after` task or a
//     decision's task that one side removed while the other still needs it is brought back and listed.
//   * With no common base (the migration), every item of each side is kept, and items of the same level and title
//     under different ids are listed as possible duplicates (the FleetCommand docs work is P3 on one machine and
//     P12 on the other).
//   * A side an older FleetCommand wrote last has no such records (src/plan-seal.ts tells). What it changed counts and
//     is listed; what it only wrote over, from an old copy, is put back and listed (`caughtUp`).
//   * A Task one side added under a Planet the other has closed for new Tasks is kept and marked as an exception.

import { holdProgress } from "./hold-fields.ts";
import {
  EDIT_FIELDS,
  type Edited,
  type EditField,
  mergeEdited,
  sameButRetitled,
  tidyKeys,
} from "./plan-order.ts";
import {
  covers,
  isSealed,
  joinSeals,
  meet,
  sealOf,
  sealRecord,
  type Version,
  versionOf,
} from "./plan-seal.ts";
import type {
  Authorization,
  HoldState,
  Plan,
  PlanItem,
  Status,
  TaskNote,
} from "./plan-store.ts";
import { closedFor, EXCEPTION_KEY, OTHER_MACHINE } from "./planet-closed.ts";

/** One thing the merge settled by rule that the First Mate should look at. */
export interface PlanConflict {
  /** When the merge found it (ISO 8601). */
  at: string;
  /** The machine that merged. */
  on: string;
  kind:
    | "field"
    | "renumbered"
    | "removed"
    | "duplicate"
    | "restored"
    | "gone"
    | "seal"
    | "copy";
  /** The item (its id after the merge). */
  id: string;
  /** The field, for kind "field". */
  field?: string;
  /** The value the plan keeps (the new id, for "renumbered"). */
  kept?: unknown;
  /** The value it did not keep (the old id, for "renumbered"; the other item's id, for "duplicate"). */
  other?: unknown;
  /** One line that says it all. */
  line: string;
  /**
   * The First Mate has seen it and nothing needs doing (task P10.SS1.SH1.T123). The record stays, so the same fold
   * or merge run again does not list it afresh; it is left out of the list and the count.
   */
  acknowledged?: true;
}

/** A conflict record as the merges compare it: acknowledging one does not make it another record. */
export function conflictKey(c: PlanConflict): string {
  const { acknowledged: _a, ...rest } = c;
  return stable(rest);
}

// ---------------------------------------------------------------------------
// What a machine took away on purpose (task P30.SS1.SH1.T76)
//
// A merge used to read "missing there, unchanged here" as a removal, so a Task, an acceptance or an answer that a
// save had written over vanished from every copy with nothing listed. Now the write that takes one away records it
// (kind "gone"), and a merge follows a removal only when the side that made it holds that record. The records sit in
// the shared plan's `conflicts`, marked acknowledged, because a fleetctl from before T73 refuses a plan with a key it
// does not know but carries this list along untouched. One record per item and field, the newest.

/** What can go from an item that stays: a status that steps back, an acceptance, a decision's answer or state. */
export type GoneField = "status" | "accepted" | "hold";
export const GONE_FIELDS: GoneField[] = ["status", "accepted", "hold"];

export const goneKey = (id: string, field?: string) =>
  `${id}\u0000${field ?? ""}`;

/** The "gone" records of a list, by item and field; the newest of each. */
export function goneRecords(
  list: PlanConflict[] | undefined,
): Map<string, PlanConflict> {
  const out = new Map<string, PlanConflict>();
  for (const c of list ?? []) {
    if (c.kind !== "gone") continue;
    const k = goneKey(c.id, c.field);
    const had = out.get(k);
    if (had === undefined || c.at > had.at) out.set(k, c);
  }
  return out;
}

/** Whether `after` lacks what `before` had in `field`. An Epic's, Feature's or Sprint's status only follows its Tasks. */
function wentBack(
  before: PlanItem,
  after: PlanItem,
  field: GoneField,
): boolean {
  if (field === "status")
    return (
      (after.level === "task" || after.level === "item") &&
      STATUS_RANK[after.status] < STATUS_RANK[before.status]
    );
  if (field === "accepted")
    return (
      before.accepted !== undefined &&
      (after.accepted === undefined || after.accepted.at < before.accepted.at)
    );
  if (before.hold === undefined) return false;
  if (after.hold === undefined) return true;
  return (
    HOLD_RANK[after.hold.state] < HOLD_RANK[before.hold.state] ||
    (before.hold.answer !== undefined &&
      (after.hold.answer?.at ?? "") < before.hold.answer.at)
  );
}

/** When what `i` says in `field` was set, where the item tells. */
function setAt(i: PlanItem, field: GoneField): string {
  if (field === "accepted") return i.accepted?.at ?? "";
  if (field === "hold") return i.hold?.answer?.at ?? "";
  return i.completed ?? "";
}

/**
 * `conflicts` with a record of everything the change from `before` to `after` took away: an item, an acceptance, an
 * answer, a status that steps back. Only for a change this machine made itself. Returns the same list when nothing
 * went. A record is always later than the one it replaces, whatever the machines' clocks say.
 */
export function recordGone(
  before: Plan | undefined,
  after: Plan,
  conflicts: PlanConflict[],
  o: {
    machine: string;
    now?: string;
    /** What not to record (a change that has its record, an item that moved). */
    skip?: (item: PlanItem, field?: GoneField) => boolean;
  },
): PlanConflict[] {
  if (before === undefined) return conflicts;
  const now = new Map(after.items.map((i) => [i.id, i]));
  const had = goneRecords(conflicts);
  const fresh = new Map<string, PlanConflict>();
  const stamp = o.now ?? new Date().toISOString();
  const note = (item: PlanItem, field: GoneField | undefined, what: string) => {
    if (o.skip?.(item, field) === true) return;
    const k = goneKey(item.id, field);
    const last = had.get(k)?.at;
    fresh.set(k, {
      at:
        last !== undefined && last >= stamp
          ? new Date(Date.parse(last) + 1).toISOString()
          : stamp,
      on: o.machine,
      kind: "gone",
      id: item.id,
      ...(field === undefined ? {} : { field }),
      // The edits it had when it was removed: one made before them elsewhere does not bring it back.
      ...(field === undefined && item.edited !== undefined
        ? { kept: item.edited }
        : {}),
      ...(item.created === undefined ? {} : { other: item.created }),
      line: `${item.id} "${short(item.title)}": ${what} on ${o.machine}`,
      acknowledged: true,
    });
  };
  for (const was of before.items) {
    const is = now.get(was.id);
    // Removed, also when its id went to a new item in the same change.
    if (is === undefined || isStranger(was, is)) {
      note(was, undefined, "removed");
      continue;
    }
    for (const f of GONE_FIELDS)
      if (wentBack(was, is, f))
        note(
          was,
          f,
          f === "status"
            ? `set back from ${was.status} to ${is.status}`
            : f === "accepted"
              ? "acceptance cleared"
              : "decision reopened",
        );
  }
  if (fresh.size === 0) return conflicts;
  return [
    ...conflicts.filter(
      (c) => c.kind !== "gone" || !fresh.has(goneKey(c.id, c.field)),
    ),
    ...fresh.values(),
  ];
}

/** Whether `c` records the removal of an item that `items` has: that very item, not a new one under its id. */
export function isBack(
  c: PlanConflict,
  items: ReadonlyMap<string, PlanItem>,
): boolean {
  if (c.kind !== "gone" || c.field !== undefined) return false;
  const is = items.get(c.id);
  return is !== undefined && (c.other === undefined || c.other === is.created);
}

/** An id a merge or a fold gave an item in place of another: `join` when it was folded into an item already there. */
interface Move {
  from: string;
  to: string;
  join: boolean;
}

/** The moves a conflict list names ("renumbered") and the joins of a fold ("duplicate"). */
function movesOf(list: PlanConflict[] | undefined): Move[] {
  return (list ?? []).flatMap((c) =>
    (c.kind === "renumbered" || c.kind === "duplicate") &&
    typeof c.other === "string"
      ? [{ from: c.other, to: c.id, join: c.kind === "duplicate" }]
      : [],
  );
}

/** Where `item` went in a plan that no longer has it under its id, by the moves that plan lists. */
function wentTo(
  item: PlanItem,
  moves: Move[],
  there: Map<string, PlanItem>,
): { item: PlanItem; join: boolean } | undefined {
  for (const m of moves) {
    const id = moved(item.id, m.from, m.to);
    if (id === item.id) continue;
    const x = there.get(id);
    if (x !== undefined && sameIdentity(x, item))
      return { item: x, join: m.join };
  }
  return undefined;
}

/** Whether `next` lacks anything `prev` holds that a merge must not lose, recorded or not. */
export function dropsAnything(prev: Plan, next: SharedPlan): boolean {
  const is = new Map(next.items.map((i) => [i.id, i]));
  const moves = movesOf(next.conflicts);
  return prev.items.some((was) => {
    let now = is.get(was.id);
    if (now === undefined || !sameIdentity(now, was)) {
      const went = wentTo(was, moves, is);
      if (went?.join) return false; // folded into the plan's own item, which is kept as it is
      now = went?.item ?? now;
    }
    return (
      now === undefined ||
      GONE_FIELDS.some((f) => wentBack(was, now, f)) ||
      (was.notes ?? []).length > (now.notes ?? []).length
    );
  });
}

/** One side of a merge as its records see it, against what both sides last agreed. */
interface Side {
  /** The side took this away itself since the base. */
  took(item: PlanItem, field?: GoneField): boolean;
  /**
   * The time of a record the base holds and the side lacks: an old copy was written over it, so what it says there is
   * old too, unless it was set later than that. Undefined when the side lacks none.
   */
  behind(id: string, field?: GoneField): string | undefined;
  /** The edit times `item` had when this side removed it. */
  saw(item: PlanItem): Edited;
}

/** The texts of `x` that differ from the base's `b`, when each is an edit older than the one the remover saw. */
function olderTexts(
  b: PlanItem,
  x: PlanItem,
  saw: Edited,
): EditField[] | undefined {
  const [B, X] = [b, x] as unknown as Record<string, unknown>[];
  const out: EditField[] = [];
  for (const k of new Set([...Object.keys(b), ...Object.keys(x)])) {
    if (k === "edited" || same(B?.[k], X?.[k])) continue;
    const f = EDIT_FIELDS.find((e) => e === k);
    const at = f === undefined ? undefined : x.edited?.[f];
    if (f === undefined || at === undefined || at > (saw[f] ?? ""))
      return undefined;
    out.push(f);
  }
  return out;
}

function sideOf(
  base: Map<string, PlanConflict>,
  list: PlanConflict[] | undefined,
): Side {
  const mine = goneRecords(list);
  return {
    took: (item, field) => {
      const r = mine.get(goneKey(item.id, field));
      if (r === undefined || r.other !== item.created) return false;
      return r.at > (base.get(goneKey(item.id, field))?.at ?? "");
    },
    behind: (id, field) => {
      const b = base.get(goneKey(id, field));
      if (b === undefined) return undefined;
      return (mine.get(goneKey(id, field))?.at ?? "") < b.at ? b.at : undefined;
    },
    saw: (item) => (mine.get(goneKey(item.id))?.kept ?? {}) as Edited,
  };
}

/**
 * `x`, one side's copy of an item, with what an overwritten copy lost put back from `b`: a status, acceptance or
 * answer that went with no record of it, or that came back over a recorded step.
 */
function repaired(
  b: PlanItem,
  x: PlanItem,
  side: Side,
  name: string,
  ctx: Ctx,
): PlanItem {
  let out = x;
  const lost: string[] = [];
  for (const f of GONE_FIELDS) {
    if (same(b[f], x[f])) continue;
    const back = wentBack(b, x, f) && !side.took(b, f);
    const since = side.behind(b.id, f);
    if (!back && (since === undefined || setAt(x, f) > since)) continue;
    out = { ...out };
    const from = b as unknown as Record<string, unknown>;
    const to = out as unknown as Record<string, unknown>;
    for (const k of f === "status"
      ? ["status", "started", "completed", "blocked_reason"]
      : [f])
      if (from[k] === undefined) delete to[k];
      else to[k] = from[k];
    lost.push(f === "accepted" ? "acceptance" : f === "hold" ? "decision" : f);
  }
  if (lost.length > 0)
    conflict(ctx, {
      kind: "restored",
      id: b.id,
      line: `${b.id} "${short(b.title)}": its ${lost.join(" and ")} had gone on ${name} with no record of it (a save wrote an older copy over it); kept`,
    });
  // A note is only ever added, so one that is missing was lost.
  if ((b.notes ?? []).some((n) => !(x.notes ?? []).some((m) => same(n, m))))
    out = { ...out, notes: mergeNotes(b.notes, x.notes) };
  return out;
}

/** The shared plan file: a plan plus the conflicts listed for the First Mate. */
export interface SharedPlan extends Plan {
  conflicts?: PlanConflict[];
}

export interface MergeOptions {
  /** The time stamped on new conflicts (tests). */
  now?: string;
  /** The machine merging (its host name by default; tests). */
  machine: string;
  /** Names for the two sides in conflict lines; default "this side" and "merged in". */
  oursName?: string;
  theirsName?: string;
  /** The newest sealed copy kept that a plan at version `v` has seen all of (src/plan-seal.ts). */
  ancestor?: (v: Version) => SharedPlan | undefined;
}

/** What a person wrote in an item, which an old copy can write over unseen. */
const TEXT_FIELDS = ["title", "desc", "priority"] as const;

/** How a side of a merge was written: by this build, by an older one, or by either from an old copy. */
interface Seen {
  plan: SharedPlan;
  /** This build wrote it last, so all it took away has a record. */
  sealed: boolean;
  /** It lacks something the base has seen, and no kept copy tells what it was made from. */
  behind: boolean;
  /** What had been written over and is put back. */
  put: Omit<PlanConflict, "at" | "on">[];
}

/**
 * `side` as a side of a merge from `base`. An old copy written over a newer one is first merged with the base from
 * the copy it was made from: what that machine changed stays, what it only wrote over comes back and is listed.
 */
export function caughtUp(
  base: SharedPlan | undefined,
  side: SharedPlan,
  opts: MergeOptions,
): Seen {
  if (base === undefined)
    return { plan: side, sealed: true, behind: false, put: [] };
  const sealed = isSealed(side);
  const vb = versionOf(base);
  const vs = versionOf(side);
  if (covers(vs, vb)) return { plan: side, sealed, behind: false, put: [] };
  const from = opts.ancestor?.(meet(vb, vs));
  // Two sealed copies that had not met are an ordinary merge: nothing was written over.
  const old = !sealed || covers(vb, vs);
  if (from === undefined) return { plan: side, sealed, behind: old, put: [] };
  const plan = mergePlans(from, base, side, opts).plan;
  const put: Seen["put"] = [];
  if (old) {
    const was = new Map(side.items.map((i) => [i.id, i]));
    const is = new Map(plan.items.map((i) => [i.id, i]));
    const moves = movesOf(side.conflicts);
    for (const b of base.items) {
      const y = is.get(b.id);
      if (y === undefined) continue;
      const x = was.get(b.id);
      if (x === undefined && wentTo(b, moves, was) !== undefined) continue;
      const lost =
        x === undefined
          ? []
          : [...TEXT_FIELDS, ...GONE_FIELDS].filter(
              (f) => !same(x[f], b[f]) && same(y[f], b[f]),
            );
      if (x !== undefined && lost.length === 0) continue;
      const names = lost.map((f) =>
        f === "desc" ? "description" : f === "hold" ? "decision" : f,
      );
      put.push({
        kind: "restored",
        id: b.id,
        line: `${b.id} "${short(b.title)}": ${x === undefined ? "it" : `its ${names.join(", ")}`} had gone: an old copy was written over the plan; put back`,
      });
    }
  }
  return { plan, sealed: true, behind: false, put };
}

export interface MergeResult {
  plan: SharedPlan;
  /** The conflicts this merge found (also in `plan.conflicts`). */
  added: PlanConflict[];
  /** Ids this merge moved, on whichever side they were. */
  renamed: Array<{ from: string; to: string; side: "ours" | "theirs" }>;
}

export const STATUS_RANK: Record<Status, number> = {
  backlog: 0,
  todo: 1,
  blocked: 2,
  doing: 3,
  review: 4,
  done: 5,
};
export const HOLD_RANK: Record<HoldState, number> = {
  open: 0,
  deferred: 1,
  answered: 2,
};

/** JSON with object keys sorted, so two equal values always print the same. */
export function stable(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(",")}}`;
}

function same(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

function norm(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

/** One item, as two sides made it, is the same item: same level and same title, or one side changed its title. */
function sameIdentity(a: PlanItem, b: PlanItem): boolean {
  return (
    (a.level === b.level && norm(a.title) === norm(b.title)) ||
    sameButRetitled(a, b)
  );
}

export function short(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (s === undefined) return "(none)";
  const one = s.replace(/\s+/g, " ");
  return one.length > 80 ? `${one.slice(0, 77)}...` : one;
}

/** `id` with its prefix `from` (the id itself or an ancestor) replaced by `to`. */
function moved(id: string, from: string, to: string): string {
  if (id === from) return to;
  if (id.startsWith(`${from}.`)) return to + id.slice(from.length);
  return id;
}

/** Every id of `plan` that is `from` or under it, moved to `to`, with parents, `after` and decision origins. */
function renameIn<P extends Plan>(
  plan: P,
  from: string,
  to: string,
  keep: (id: string) => boolean,
): P {
  const m = (id: string) => (keep(id) ? id : moved(id, from, to));
  // What was taken away from an item that moves is still recorded for it, under its new id.
  const made = new Map(plan.items.map((i) => [i.id, i.created]));
  const { conflicts } = plan as SharedPlan;
  const follows = (c: PlanConflict) =>
    c.kind === "gone" &&
    c.field !== undefined &&
    m(c.id) !== c.id &&
    made.has(c.id) &&
    c.other === made.get(c.id);
  return {
    ...plan,
    ...(conflicts?.some(follows)
      ? {
          conflicts: conflicts.map((c) =>
            follows(c) ? { ...c, id: m(c.id) } : c,
          ),
        }
      : {}),
    items: plan.items.map((i) => {
      const out: PlanItem = { ...i, id: m(i.id) };
      if (i.parent !== null) out.parent = m(i.parent);
      if (i.after !== undefined) out.after = i.after.map(m);
      if (i.lands_with !== undefined) out.lands_with = m(i.lands_with);
      if (i.hold !== undefined)
        out.hold = {
          ...i.hold,
          origin: m(i.hold.origin),
          ...(i.hold.holder === undefined ? {} : { holder: m(i.hold.holder) }),
        };
      return out;
    }),
  };
}

/** The next free id beside `id`: `P3` gives `P<max+1>`, `P1.SS1.SH1.T5` gives `P1.SS1.SH1.T<max+1>`. */
function freeId(id: string, taken: Set<string>): string {
  const dot = id.lastIndexOf(".");
  const head = dot < 0 ? "" : id.slice(0, dot + 1);
  const last = id.slice(dot + 1);
  const m = /^([A-Za-z]+)(\d+)$/.exec(last);
  const busy = (c: string) =>
    taken.has(c) || [...taken].some((t) => t.startsWith(`${c}.`));
  if (m === null) {
    let n = 2;
    while (busy(`${id}-${n}`)) n++;
    return `${id}-${n}`;
  }
  const letters = m[1] as string;
  const re = new RegExp(
    `^${(head + letters).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`,
  );
  let n = 0;
  for (const t of taken) {
    const x = re.exec(t);
    if (x) n = Math.max(n, Number(x[1]));
  }
  let c = `${head}${letters}${n + 1}`;
  while (busy(c)) c = `${head}${letters}${++n + 1}`;
  return c;
}

/** The next free id beside `id` among `taken` (exported for the fold, src/plan-fold.ts). */
export function freeIdBeside(id: string, taken: Set<string>): string {
  return freeId(id, taken);
}

function subtreeSize(plan: Plan, id: string): number {
  return plan.items.filter((i) => i.id === id || i.id.startsWith(`${id}.`))
    .length;
}

interface Ctx {
  now: string;
  machine: string;
  ours: string;
  theirs: string;
  added: PlanConflict[];
}

function conflict(ctx: Ctx, c: Omit<PlanConflict, "at" | "on">): void {
  ctx.added.push({ at: ctx.now, on: ctx.machine, ...c });
}

/** Three-way merge of a list of notes: every note either side has, oldest first. */
function mergeNotes(o: TaskNote[] = [], t: TaskNote[] = []): TaskNote[] {
  const seen = new Map<string, TaskNote>();
  for (const n of [...o, ...t]) seen.set(stable(n), n);
  return [...seen.values()].sort((a, b) => a.ts.localeCompare(b.ts));
}

/** Three-way set merge: what either side added stays; what either side removed from the base goes. */
function mergeSet(
  b: string[] | undefined,
  o: string[] = [],
  t: string[] = [],
): string[] {
  const base = new Set(b ?? []);
  const os = new Set(o);
  const ts = new Set(t);
  const out: string[] = [];
  for (const x of [...o, ...t]) {
    if (out.includes(x)) continue;
    if (base.has(x) && (!os.has(x) || !ts.has(x))) continue;
    out.push(x);
  }
  return out;
}

function earlier(a?: string, b?: string): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a <= b ? a : b;
}

function later(a?: string, b?: string): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a >= b ? a : b;
}

/**
 * Of two copies of an owner's authorization (task P30.SS1.SH1.T109) the later press or take back stands, whatever the
 * base says: a take back is a mark of its own, so a copy with none is an older copy. Of one press, the Director's later
 * word on it; the press itself was Start work NOW when either copy says so, for an older build's Director writes its
 * word without that (task P33.SS1.SH2.T2). A Task's preparation (task P28.SS4.SH1.T1) is never taken off either, and
 * follows the same rule.
 */
export function laterMark<
  T extends Pick<Authorization, "at" | "checked" | "off" | "first">,
>(a: T | undefined, b: T | undefined): T | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const when = (x: T) => [x.at, x.checked ?? "", stable(x)];
  const [p, q] = [when(a), when(b)];
  const i = p.findIndex((x, n) => x !== q[n]);
  const [mark, other] =
    i < 0 || (p[i] as string) > (q[i] as string) ? [a, b] : [b, a];
  return mark.at === other.at &&
    other.first === true &&
    mark.first !== true &&
    mark.off !== true
    ? { ...mark, first: true }
    : mark;
}

/**
 * Three-way merge key by key: what one side changed stands. Where both did, the retro's two keys and the records of the
 * proof and of the whole-app check take the later text (each begins with its time: `["<time>",…]`, `{"state":…,"at":"<time>"` and `{"at":"<time>"`), every
 * other key this side's.
 */
function mergeKeys(b: unknown, o: unknown, t: unknown): unknown {
  const [B, O, T] = [b, o, t].map((x) => (x ?? {}) as Record<string, unknown>);
  const out: Record<string, unknown> = {};
  const when = (x: unknown) =>
    /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(JSON.stringify(x ?? ""))?.[0] ?? "";
  for (const k of new Set([...Object.keys(O ?? {}), ...Object.keys(T ?? {})])) {
    const [vb, vo, vt] = [B?.[k], O?.[k], T?.[k]];
    let v: unknown;
    if (same(vo, vt)) v = vo;
    else if (same(vo, vb)) v = vt;
    else if (same(vt, vb)) v = vo;
    // Orders are added by either machine, and each one's stay (task P32.SS1.SH2.T13).
    else if (k === "branch_orders")
      v = mergeSet(vb as string[], vo as string[], vt as string[]);
    else if (
      k === "retro" ||
      k === "retro_due" ||
      k === "proof" ||
      k === "window_check" ||
      k === "whole_test"
    )
      v = when(vt) > when(vo) ? vt : vo;
    else v = vo ?? vt;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Fields whose difference is bookkeeping, settled by rule and never listed. */
const QUIET = new Set([
  "created",
  "started",
  "completed",
  "verification",
  "ref",
  "notes",
  "after",
  "skills",
  "accepted",
  "blocked_reason",
  "order",
]);

function mergeItem(
  b: PlanItem | undefined,
  o: PlanItem,
  t: PlanItem,
  ctx: Ctx,
): PlanItem {
  const keys: string[] = [];
  for (const k of [
    ...Object.keys(o),
    ...Object.keys(t),
    ...(b === undefined ? [] : Object.keys(b)),
  ])
    if (!keys.includes(k)) keys.push(k);
  const out: Record<string, unknown> = {};
  const O = o as unknown as Record<string, unknown>;
  const T = t as unknown as Record<string, unknown>;
  const B = b as unknown as Record<string, unknown> | undefined;
  let statusFrom: "o" | "t" | "both" = "both";
  for (const k of keys) {
    const vo = O[k];
    const vt = T[k];
    const vb = B?.[k];
    let v: unknown;
    const so = o.edited?.[k as EditField] ?? "";
    const st = t.edited?.[k as EditField] ?? "";
    if (k === "edited") v = mergeEdited(o.edited, t.edited);
    else if (same(vo, vt)) v = vo;
    else if (
      (k === "detail" || k === "detail_sources") &&
      [o, t].some(
        (i) =>
          i.detail?.retro_due ??
          i.detail?.retro ??
          i.detail?.proof ??
          i.detail?.branch_orders ??
          i.detail?.window_check ??
          i.detail?.[EXCEPTION_KEY],
      )
    )
      v = mergeKeys(vb, vo, vt);
    else if (k === "authorized") v = laterMark(o.authorized, t.authorized);
    else if (k === "prepared") v = laterMark(o.prepared, t.prepared);
    else if (
      k === "agent" &&
      o.prepared !== undefined &&
      t.prepared !== undefined &&
      !same(o.prepared, t.prepared)
    )
      v = laterMark(o.prepared, t.prepared) === o.prepared ? vo : vt;
    else if ((EDIT_FIELDS as readonly string[]).includes(k) && so !== st) {
      // The later edit wins, whatever the base says.
      const keepT = st > so;
      v = keepT ? vt : vo;
      const lost = keepT ? vo : vt;
      // Two real edits: the one not kept is listed.
      if ((keepT ? so : st) !== "" && !same(lost, vb) && !QUIET.has(k))
        conflict(ctx, {
          kind: "field",
          id: o.id,
          field: k,
          kept: v,
          other: lost,
          line: `${o.id} ${k}: kept ${short(v)} (${keepT ? ctx.theirs : ctx.ours}, the later edit) over ${short(lost)} (${keepT ? ctx.ours : ctx.theirs})`,
        });
    } else if (k === "order" && (vo === undefined || vt === undefined))
      // An order is changed, never taken off: a copy without one is an older copy.
      v = vo ?? vt;
    else if (B !== undefined && same(vo, vb)) {
      v = vt;
      if (k === "status") statusFrom = "t";
    } else if (B !== undefined && same(vt, vb)) {
      v = vo;
      if (k === "status") statusFrom = "o";
    } else if (B === undefined && vo === undefined) v = vt;
    else if (B === undefined && vt === undefined) v = vo;
    else
      v = settle(k, vb, vo, vt, o, ctx, (s) => {
        statusFrom = s;
      });
    if (v !== undefined) out[k] = v;
  }
  // The reason a task is blocked goes with the status that was kept.
  if (statusFrom !== "both") {
    const from = statusFrom === "o" ? O : T;
    if (from.blocked_reason === undefined) delete out.blocked_reason;
    else out.blocked_reason = from.blocked_reason;
  }
  if (out.status !== "blocked") delete out.blocked_reason;
  return tidyKeys(out as unknown as PlanItem);
}

/** A field both sides changed to different values: the rule for it, and a listed conflict unless it is quiet. */
function settle(
  k: string,
  vb: unknown,
  vo: unknown,
  vt: unknown,
  o: PlanItem,
  ctx: Ctx,
  statusFrom: (s: "o" | "t") => void,
): unknown {
  switch (k) {
    case "notes":
      return mergeNotes(vo as TaskNote[], vt as TaskNote[]);
    case "after":
      return mergeSet(vb as string[], vo as string[], vt as string[]);
    case "skills": {
      const merged = mergeSet(vb as string[], vo as string[], vt as string[]);
      return merged.length > 0 ? merged : undefined;
    }
    case "created":
    case "started":
      return earlier(vo as string, vt as string);
    case "completed":
      return later(vo as string, vt as string);
    case "verification": {
      const a = (vo as { updated_at?: string } | undefined)?.updated_at ?? "";
      const z = (vt as { updated_at?: string } | undefined)?.updated_at ?? "";
      return z > a ? vt : vo;
    }
    case "accepted": {
      if (vo === undefined) return vt;
      if (vt === undefined) return vo;
      return (vt as { at: string }).at > (vo as { at: string }).at ? vt : vo;
    }
    case "ref":
    case "blocked_reason":
      return vo ?? vt;
    case "status": {
      const keepT = STATUS_RANK[vt as Status] > STATUS_RANK[vo as Status];
      statusFrom(keepT ? "t" : "o");
      const kept = keepT ? vt : vo;
      const other = keepT ? vo : vt;
      conflict(ctx, {
        kind: "field",
        id: o.id,
        field: k,
        kept,
        other,
        line: `${o.id} status: kept ${String(kept)} (${keepT ? ctx.theirs : ctx.ours}, the further one) over ${String(other)} (${keepT ? ctx.ours : ctx.theirs})`,
      });
      return kept;
    }
    case "hold": {
      const ho = vo as PlanItem["hold"];
      const ht = vt as PlanItem["hold"];
      if (ho === undefined) return ht;
      if (ht === undefined) return ho;
      if (HOLD_RANK[ht.state] !== HOLD_RANK[ho.state])
        return HOLD_RANK[ht.state] > HOLD_RANK[ho.state] ? ht : ho;
      // Passed up on one side only (task P28.SS5.SH1.T1): the further copy, and nothing to report.
      const ahead = holdProgress(ht) - holdProgress(ho);
      if (ahead !== 0 && ho.state !== "answered") return ahead > 0 ? ht : ho;
      conflict(ctx, {
        kind: "field",
        id: o.id,
        field: k,
        kept: ho,
        other: ht,
        line: `${o.id} decision: both sides changed it while ${ho.state}; kept ${ctx.ours}'s, ${ctx.theirs}'s is listed here`,
      });
      return ho;
    }
    default: {
      // A value only one side has wins over none; else this side's is kept and the other listed.
      const keepT = vo === undefined && vt !== undefined;
      const kept = keepT ? vt : vo;
      const other = keepT ? vo : vt;
      if (!QUIET.has(k))
        conflict(ctx, {
          kind: "field",
          id: o.id,
          field: k,
          kept,
          other,
          line: `${o.id} ${k}: kept ${short(kept)} (${keepT ? ctx.theirs : ctx.ours}) over ${short(other)} (${keepT ? ctx.ours : ctx.theirs})`,
        });
      return kept;
    }
  }
}

/** What makes an item itself whatever its id is: its level, its title and the moment it was made. */
function selfKey(i: PlanItem): string | undefined {
  return i.created === undefined
    ? undefined
    : `${i.level}\u0000${norm(i.title)}\u0000${i.created}`;
}

/** The items of `plan` by {@link selfKey}, without any key two of them share. */
function bySelf(plan: Plan): Map<string, PlanItem> {
  const out = new Map<string, PlanItem>();
  const twice = new Set<string>();
  for (const i of plan.items) {
    const k = selfKey(i);
    if (k === undefined) continue;
    if (out.has(k)) twice.add(k);
    out.set(k, i);
  }
  for (const k of twice) out.delete(k);
  return out;
}

/**
 * `mine` (and the base) with the ids `other` already gave its items (task P30.SS1.SH1.T76). A merge that moved this
 * side's T5 to T6 may have reached the other side before this one, and another merge may have moved it on: matched by
 * id alone, it stood in the plan twice and a change made here to T5 went to whatever T5 means there. An item of this
 * side in the way moves to a free id.
 */
function followMoves(
  base: Plan | undefined,
  mine: SharedPlan,
  other: SharedPlan,
  side: "ours" | "theirs",
  ctx: Ctx,
  renamed: MergeResult["renamed"],
): { base: Plan | undefined; mine: SharedPlan } {
  const there = new Map(other.items.map((i) => [i.id, i]));
  const isAt = (i: PlanItem, id: string) => {
    const x = there.get(id);
    return x !== undefined && selfKey(x) === selfKey(i);
  };
  let b = base;
  let m = mine;
  // Only an item the other side does not hold under its id can have moved: none, in most merges.
  const away = (p: Plan) =>
    p.items.filter((i) => i.created !== undefined && !isAt(i, i.id));
  if (away(m).length === 0) return { base: b, mine: m };
  // And only one the other side lists as moved, in a record this side has not seen: this side is the one behind.
  const known = new Set((mine.conflicts ?? []).map(conflictKey));
  const movedTo = (other.conflicts ?? [])
    .filter((c) => c.kind === "renumbered" && !known.has(conflictKey(c)))
    .map((c) => c.id);
  if (movedTo.length === 0) return { base: b, mine: m };
  const theirs = bySelf(other);
  const all = () => false;
  const passed = new Set<string>();
  for (let guard = 0; guard < 10_000; guard++) {
    const own = bySelf(m);
    const it = away(m)
      .filter((i) => {
        const k = selfKey(i) as string;
        return !passed.has(k) && own.has(k) && theirs.has(k);
      })
      .sort((x, y) => x.id.split(".").length - y.id.split(".").length)[0];
    if (it === undefined) break;
    const key = selfKey(it) as string;
    passed.add(key);
    const from = it.id;
    const to = (theirs.get(key) as PlanItem).id;
    // An id both sides agreed on means what it meant.
    if (b?.items.some((i) => i.id === to)) continue;
    if (!movedTo.some((id) => to === id || to.startsWith(`${id}.`))) continue;
    const inWay = m.items.find((i) => i.id === to);
    if (inWay !== undefined) {
      const free = freeId(
        to,
        new Set(
          [...m.items, ...other.items, ...(b?.items ?? [])].map((i) => i.id),
        ),
      );
      m = renameIn(m, to, free, all);
      renamed.push({ from: to, to: free, side });
      conflict(ctx, {
        kind: "renumbered",
        id: free,
        kept: free,
        other: to,
        line: `${to} "${short(inWay.title)}" (${side === "ours" ? ctx.ours : ctx.theirs}) is now ${free}: ${to} is "${short(it.title)}" on the other side`,
      });
    }
    m = renameIn(m, from, to, all);
    const inBase = b?.items.find((i) => i.id === from);
    if (b !== undefined && inBase !== undefined && selfKey(inBase) === key)
      b = renameIn(b, from, to, all);
  }
  return { base: b, mine: m };
}

/** Whether `x`, under the id of `b`, is another item made at another time, not `b` with a new title. */
function isStranger(b: PlanItem, x: PlanItem): boolean {
  return (
    b.created !== undefined &&
    x.created !== undefined &&
    b.created !== x.created &&
    !sameIdentity(b, x)
  );
}

/**
 * `mine` with each item moved to a free id that stands under an id of the base, where the other side still has the
 * base's own item. An old copy written over a newer one can hold another Task there; read as a new title, it took
 * the newer Task's place on every copy (task P30.SS1.SH1.T76). Not where this side recorded removing the base's item:
 * then its id was free to give away.
 */
function moveStrangers(
  base: SharedPlan,
  mine: SharedPlan,
  other: SharedPlan,
  name: string,
  side: "ours" | "theirs",
  ctx: Ctx,
  renamed: MergeResult["renamed"],
): SharedPlan {
  const bm = new Map(base.items.map((i) => [i.id, i]));
  const there = new Map(other.items.map((i) => [i.id, i]));
  const { took } = sideOf(goneRecords(base.conflicts), mine.conflicts);
  const strange = (i: PlanItem) => {
    const b = bm.get(i.id);
    const x = there.get(i.id);
    return (
      b !== undefined &&
      x !== undefined &&
      isStranger(b, i) &&
      !isStranger(b, x) &&
      // Removed there and changed on the other side: that one is kept, so the two need two ids.
      (!took(b) || !same(b, x))
    );
  };
  let m = mine;
  for (let guard = 0; guard < 10_000; guard++) {
    const it = m.items
      .filter(strange)
      .sort((a, b) => a.id.split(".").length - b.id.split(".").length)[0];
    if (it === undefined) break;
    const from = it.id;
    const to = freeId(
      from,
      new Set([...bm.keys(), ...there.keys(), ...m.items.map((i) => i.id)]),
    );
    // What the base has under that id stays there; what is new under it goes along.
    const stays = new Set(
      m.items
        .filter((i) => i.id !== from && bm.has(i.id) && !strange(i))
        .map((i) => i.id),
    );
    m = renameIn(m, from, to, (id) => stays.has(id));
    renamed.push({ from, to, side });
    conflict(ctx, {
      kind: "renumbered",
      id: to,
      kept: to,
      other: from,
      line: `${from} meant two things: "${short(bm.get(from)?.title)}" and "${short(it.title)}" (${name}, in a copy made before the newest one); "${short(it.title)}" is now ${to}, with everything under it`,
    });
  }
  return m;
}

/**
 * The removals `mine` records, under the ids `other` gave those items meanwhile, with the base alike: a Task removed
 * here as T5 while a merge made it T9 there was missing here with no record, and came back.
 */
function followRemovals(
  base: SharedPlan | undefined,
  mine: SharedPlan,
  other: SharedPlan,
): { base: SharedPlan | undefined; mine: SharedPlan } {
  const made = new Map<string, PlanItem[]>();
  for (const i of other.items)
    if (i.created !== undefined)
      made.set(i.created, [...(made.get(i.created) ?? []), i]);
  const here = new Set(mine.items.map((i) => i.created));
  const known = goneRecords(base?.conflicts);
  let b = base;
  let conflicts = mine.conflicts ?? [];
  for (const c of conflicts) {
    if (c.kind !== "gone" || c.field !== undefined) continue;
    if (typeof c.other !== "string" || here.has(c.other)) continue;
    // Both knew of it when they last met: the other side has the item back because somebody had changed it.
    if (known.get(goneKey(c.id))?.at === c.at) continue;
    const there = made.get(c.other) ?? [];
    const to = there[0];
    if (to === undefined || there.length > 1 || to.id === c.id) continue;
    const was = b?.items.find((i) => i.id === c.id && i.created === c.other);
    if (was !== undefined && !sameIdentity(was, to)) continue;
    conflicts = conflicts.map((x) => (x === c ? { ...c, id: to.id } : x));
    if (
      b !== undefined &&
      was !== undefined &&
      !b.items.some((i) => i.id === to.id)
    )
      b = renameIn(b, c.id, to.id, () => false);
  }
  return conflicts === mine.conflicts || mine.conflicts === undefined
    ? { base: b, mine }
    : { base: b, mine: { ...mine, conflicts } };
}

/**
 * Without the items of the base whose id a side gave to a new item after removing them. Compared under that id, the
 * new Task took the removed one's status and acceptance.
 */
function reused(
  base: SharedPlan | undefined,
  ours: SharedPlan,
  theirs: SharedPlan,
): { base: SharedPlan | undefined; ours: SharedPlan; theirs: SharedPlan } {
  if (base === undefined) return { base, ours, theirs };
  const om = new Map(ours.items.map((i) => [i.id, i]));
  const tm = new Map(theirs.items.map((i) => [i.id, i]));
  const goneB = goneRecords(base.conflicts);
  const byO = sideOf(goneB, ours.conflicts);
  const byT = sideOf(goneB, theirs.conflicts);
  const above = new Set(base.items.map((i) => i.parent));
  const out = new Set<string>();
  const outO = new Set<string>();
  const outT = new Set<string>();
  for (const b of base.items) {
    if (above.has(b.id)) continue;
    const o = om.get(b.id);
    const t = tm.get(b.id);
    const newO = o !== undefined && isStranger(b, o);
    const newT = t !== undefined && isStranger(b, t);
    if ((newO && (newT || t === undefined)) || (newT && o === undefined))
      out.add(b.id);
    else if (newO && same(t, b) && byO.took(b)) {
      out.add(b.id);
      outT.add(b.id);
    } else if (newT && same(o, b) && byT.took(b)) {
      out.add(b.id);
      outO.add(b.id);
    }
  }
  const less = (p: SharedPlan, ids: Set<string>) =>
    ids.size === 0 ? p : { ...p, items: p.items.filter((i) => !ids.has(i.id)) };
  return {
    base: less(base, out),
    ours: less(ours, outO),
    theirs: less(theirs, outT),
  };
}

/** Move colliding ids apart (see the top of this file); returns both sides with no id meaning two things. */
function separate(
  base: SharedPlan | undefined,
  ours: SharedPlan,
  theirs: SharedPlan,
  ctx: Ctx,
  renamed: MergeResult["renamed"],
): { ours: Plan; theirs: Plan } {
  const inBase = new Set((base?.items ?? []).map((i) => i.id));
  let [o, t] = [ours, theirs];
  if (base !== undefined) {
    o = moveStrangers(base, o, t, ctx.ours, "ours", ctx, renamed);
    t = moveStrangers(base, t, o, ctx.theirs, "theirs", ctx, renamed);
  }
  for (let guard = 0; guard < 10_000; guard++) {
    const om = new Map(o.items.map((i) => [i.id, i]));
    const depth = (id: string) => id.split(".").length;
    const clash = t.items
      .filter((i) => !inBase.has(i.id))
      .filter((i) => {
        const mine = om.get(i.id);
        return mine !== undefined && !sameIdentity(mine, i);
      })
      .sort((a, b) => depth(a.id) - depth(b.id))[0];
    if (clash === undefined) break;
    const id = clash.id;
    const taken = new Set([
      ...inBase,
      ...o.items.map((i) => i.id),
      ...t.items.map((i) => i.id),
    ]);
    const to = freeId(id, taken);
    // The smaller subtree moves (a Planet with 57 tasks keeps its id over one with 3); a tie moves the incoming one.
    const moveOurs = subtreeSize(o, id) < subtreeSize(t, id);
    const side = moveOurs ? "ours" : "theirs";
    const keep = (x: string) => inBase.has(x);
    if (moveOurs) o = renameIn(o, id, to, keep);
    else t = renameIn(t, id, to, keep);
    renamed.push({ from: id, to, side });
    const item = (moveOurs ? om.get(id) : clash) as PlanItem;
    conflict(ctx, {
      kind: "renumbered",
      id: to,
      kept: to,
      other: id,
      line: `${id} meant two things: "${short(om.get(id)?.title)}" (${ctx.ours}) and "${short(clash.title)}" (${ctx.theirs}); ${moveOurs ? ctx.ours : ctx.theirs}'s "${short(item.title)}" is now ${to}, with everything under it`,
    });
  }
  return { ours: o, theirs: t };
}

function mergeConflicts(
  b: PlanConflict[] = [],
  o: PlanConflict[] = [],
  t: PlanConflict[] = [],
): PlanConflict[] {
  const base = new Set(b.map(conflictKey));
  const os = new Set(o.map(conflictKey));
  const ts = new Set(t.map(conflictKey));
  const out = new Map<string, PlanConflict>();
  // What was taken away on purpose is never cleared by a side that lacks it; the newest record of each stays.
  const gone = goneRecords([...b, ...o, ...t]);
  for (const c of [...o, ...t, ...b.filter((x) => x.kind === "gone")]) {
    if (c.kind === "seal") continue; // the merge writes its own
    if (c.kind === "gone") {
      const k = goneKey(c.id, c.field);
      const newest = gone.get(k) as PlanConflict;
      if (!out.has(k)) out.set(k, newest);
      continue;
    }
    const k = conflictKey(c);
    // Cleared on one side. A mark is not (src/plan-old.ts): the merge is made from both copies.
    if (c.kind !== "copy" && base.has(k) && (!os.has(k) || !ts.has(k)))
      continue;
    // Acknowledged on either side stays acknowledged.
    if (out.get(k)?.acknowledged === true) continue;
    out.set(k, c);
  }
  return [...out.values()];
}

function pick<T>(b: T | undefined, o: T, t: T): T {
  if (same(o, t)) return o;
  if (b !== undefined && same(o, b)) return t;
  return o;
}

/**
 * One Task under two ids becomes one again (task P30.SS1.SH1.T76): an older FleetCommand, or a stopped save, moved it
 * where the other side had moved it elsewhere. Only the same level, title and creation time, only when a merge listed
 * a move to one of the ids (an import can make two alike), and only a copy nothing hangs under is dropped.
 *
 * Kept is the copy that got furthest, then the one an agent worked on under that very id, then one with something
 * under it, then the lowest number: the same on every machine. Its own acceptance, dates, status and decision are
 * never replaced; what a dropped copy said there goes on it as a note, or fills what it has none of.
 */
const OWN_RECORD = [
  "status",
  "blocked_reason",
  "started",
  "completed",
  "accepted",
  "hold",
] as const;

/** Whether an agent or a branch is named after the item's own id: the work was done under it. */
function workedOn(i: PlanItem): boolean {
  const id = i.id.toLowerCase();
  return [i.detail?.agent, i.detail?.branch].flat().some((v) => {
    const s = String(v ?? "").toLowerCase();
    return (
      s === id ||
      (s.endsWith(id) && !/[a-z0-9.]/.test(s.at(-id.length - 1) ?? ""))
    );
  });
}

/** `keep` with the copy `drop` of it joined in. */
function joined(keep: PlanItem, drop: PlanItem, ctx: Ctx): PlanItem {
  const rest: Record<string, unknown> = { ...drop, id: keep.id, ref: keep.ref };
  for (const k of OWN_RECORD) delete rest[k];
  const out = mergeItem(undefined, keep, rest as unknown as PlanItem, ctx);
  if (out.started === undefined && drop.started !== undefined)
    out.started = drop.started;
  if (out.accepted === undefined && drop.accepted !== undefined)
    out.accepted = drop.accepted;
  if (out.hold === undefined && drop.hold !== undefined) out.hold = drop.hold;
  if (out.status === drop.status) {
    if (out.completed === undefined && drop.completed !== undefined)
      out.completed = drop.completed;
    if (out.blocked_reason === undefined && drop.blocked_reason !== undefined)
      out.blocked_reason = drop.blocked_reason;
  }
  const said: string[] = [];
  if (drop.status !== out.status) said.push(`status ${drop.status}`);
  if (drop.blocked_reason && drop.blocked_reason !== out.blocked_reason)
    said.push(`blocked: ${drop.blocked_reason}`);
  if (drop.accepted !== undefined && !same(drop.accepted, out.accepted))
    said.push(`accepted ${drop.accepted.at}: "${drop.accepted.words}"`);
  if (drop.completed !== undefined && drop.completed !== out.completed)
    said.push(`completed ${drop.completed}`);
  if (drop.hold !== undefined && !same(drop.hold, out.hold))
    said.push(
      `decision ${drop.hold.state}${drop.hold.answer === undefined ? "" : `: ${JSON.stringify(drop.hold.answer)}`}`,
    );
  if (said.length === 0) return out;
  // The time is the copy's own, so every machine that joins it writes the same note.
  const ts =
    drop.completed ??
    drop.accepted?.at ??
    drop.started ??
    (drop.created as string);
  const text = `${drop.id} was this Task under a second id and is joined to it. It said: ${said.join("; ")}`;
  return tidyKeys({
    ...out,
    notes: mergeNotes(out.notes, [{ ts, by: "system", text }]),
  });
}

function joinDoubles(items: PlanItem[], sides: SharedPlan[], ctx: Ctx): void {
  const movedTo = new Set(
    [...sides.flatMap((s) => s.conflicts ?? []), ...ctx.added]
      .filter((c) => c.kind === "renumbered")
      .map((c) => c.id),
  );
  if (movedTo.size === 0) return;
  const groups = new Map<string, PlanItem[]>();
  for (const i of items) {
    if (i.level !== "task" || i.created === undefined) continue;
    const k = `${i.parent}\u0000${selfKey(i)}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const number = (i: PlanItem) => Number(/(\d+)$/.exec(i.id)?.[1] ?? 0);
  const rank = (i: PlanItem) =>
    i.hold === undefined ? -1 : HOLD_RANK[i.hold.state];
  for (const g of groups.values()) {
    if (g.length < 2 || !g.some((i) => movedTo.has(i.id))) continue;
    const needed = (i: PlanItem) =>
      items.some((x) => x.parent === i.id || x.hold?.origin === i.id);
    g.sort(
      (a, b) =>
        STATUS_RANK[b.status] - STATUS_RANK[a.status] ||
        Number(workedOn(b)) - Number(workedOn(a)) ||
        rank(b) - rank(a) ||
        Number(needed(b)) - Number(needed(a)) ||
        number(a) - number(b),
    );
    const keep = g[0] as PlanItem;
    for (const drop of g.slice(1)) {
      if (needed(drop)) continue;
      const at = items.findIndex((i) => i.id === keep.id);
      items[at] = joined(items[at] as PlanItem, drop, ctx);
      items.splice(items.indexOf(drop), 1);
      for (const i of items)
        if (i.after?.includes(drop.id))
          i.after = [
            ...new Set(i.after.map((a) => (a === drop.id ? keep.id : a))),
          ].filter((a) => a !== i.id);
      conflict(ctx, {
        kind: "duplicate",
        id: keep.id,
        other: drop.id,
        line: `${drop.id} "${short(drop.title)}" was ${keep.id} under a second id (two merges each moved it); it is one Task again`,
      });
      ctx.added.push({
        at: ctx.now,
        on: ctx.machine,
        kind: "gone",
        id: drop.id,
        other: drop.created,
        line: `${drop.id} "${short(drop.title)}": joined to ${keep.id}`,
        acknowledged: true,
      });
    }
  }
}

/**
 * Marks each Task that came into a closed Planet through this merge, as a fold does (task P32.SS1.SH2.T28): a merge is
 * not a save, so the check on saves never saw it. A Task the side that closed the Planet already had is left alone.
 */
function markClosed(
  plan: Plan,
  base: Plan | undefined,
  ours: Plan,
  theirs: Plan,
): void {
  const all = new Map(plan.items.map((i) => [i.id, i]));
  const ids = (p?: Plan) => new Set((p?.items ?? []).map((i) => i.id));
  const [inBase, inOurs, inTheirs] = [ids(base), ids(ours), ids(theirs)];
  for (const [n, i] of plan.items.entries()) {
    if (inBase.has(i.id)) continue;
    const words = closedFor(plan, all, i);
    if (words === undefined) continue;
    const closedIn = (p: Plan) => closedFor(p, all, i) !== undefined;
    const late =
      (base !== undefined && closedIn(base)) ||
      (!inTheirs.has(i.id) && closedIn(theirs) && !closedIn(ours)) ||
      (!inOurs.has(i.id) && closedIn(ours) && !closedIn(theirs));
    if (!late) continue;
    plan.items[n] = tidyKeys({
      ...i,
      detail: { ...i.detail, [EXCEPTION_KEY]: OTHER_MACHINE },
      detail_sources: { ...i.detail_sources, [EXCEPTION_KEY]: "recorded" },
      notes: mergeNotes(i.notes, [
        {
          // The Task's own time, or a fixed one, and no machine's name: every machine that merges writes the same note.
          ts: i.created ?? new Date(0).toISOString(),
          by: "fleetctl",
          text: `Exception: another machine put this Task under a closed Planet; it is kept. ${words}.`,
        },
      ]),
    });
  }
}

/**
 * Merge two plans that share the base `given` (undefined: they share nothing yet, the migration). `mine` is the side
 * doing the merge ("ours" below); its values win a tie. The result keeps the conflicts both sides had listed, less any one side cleared, plus
 * those this merge found.
 */
export function mergePlans(
  given: SharedPlan | undefined,
  mine: SharedPlan,
  yours: SharedPlan,
  opts: MergeOptions,
): MergeResult {
  const ctx: Ctx = {
    now: opts.now ?? new Date().toISOString(),
    machine: opts.machine,
    ours: opts.oursName ?? "this side",
    theirs: opts.theirsName ?? "merged in",
    added: [],
  };
  const renamed: MergeResult["renamed"] = [];
  // An old copy written over a newer one is brought up to date first (task P30.SS1.SH1.T76).
  const seenO = caughtUp(given, mine, opts);
  const seenT = caughtUp(given, yours, opts);
  for (const c of [...seenO.put, ...seenT.put]) conflict(ctx, c);
  // Then the ids a merge that reached one side only has given the other side's items.
  const one = followMoves(given, seenO.plan, seenT.plan, "ours", ctx, renamed);
  const two = followMoves(
    one.base,
    seenT.plan,
    one.mine,
    "theirs",
    ctx,
    renamed,
  );
  const three = followRemovals(two.base, one.mine, two.mine);
  const four = followRemovals(three.base, two.mine, three.mine);
  const apart = reused(four.base, three.mine, four.mine);
  let ours = apart.ours;
  let theirs = apart.theirs;
  const base = apart.base;
  const sides = separate(base, ours, theirs, ctx, renamed);
  const o = sides.ours;
  const t = sides.theirs;
  const bm = new Map((base?.items ?? []).map((i) => [i.id, i]));
  const om = new Map(o.items.map((i) => [i.id, i]));
  const tm = new Map(t.items.map((i) => [i.id, i]));

  // Task P30.SS1.SH1.T76: what each side took away itself, and where a side is an old copy written over a newer one.
  const goneB = goneRecords(base?.conflicts);
  // An older build records nothing it takes away. What it changed counts, and is recorded for it here and listed:
  // undoing it showed a rejected Task as accepted again. An item missing from an old copy is still kept.
  const oldSteps: { was: PlanItem; field?: GoneField }[] = [];
  const recorded = (
    side: SharedPlan,
    seen: Seen,
    has: Map<string, PlanItem>,
  ): SharedPlan => {
    if (base === undefined || seen.sealed) return side;
    const before = sideOf(goneB, side.conflicts);
    const moves = movesOf(side.conflicts);
    const conflicts = recordGone(
      base,
      { ...side, items: [...has.values()] },
      side.conflicts ?? [],
      {
        machine: "an older FleetCommand",
        now: ctx.now,
        skip: (was, field) => {
          if (before.took(was, field)) return true;
          if (before.behind(was.id, field) !== undefined) return true;
          // An acceptance or answer from before the one it replaces was not given now: it is old, and does not count.
          const is = has.get(was.id);
          if (field !== undefined && field !== "status" && is !== undefined) {
            const set = setAt(is, field);
            if (set !== "" && set < setAt(was, field)) return true;
          }
          if (
            field === undefined &&
            (seen.behind || wentTo(was, moves, has) !== undefined)
          )
            return true;
          // Another Task stood under its id, and no seal tells whether that machine ever saw this one.
          if (
            field === undefined &&
            sealOf(base) === undefined &&
            renamed.some((r) => r.from === was.id)
          )
            return true;
          oldSteps.push({ was, ...(field === undefined ? {} : { field }) });
          return false;
        },
      },
    );
    return conflicts.length === 0 ? side : { ...side, conflicts };
  };
  ours = recorded(ours, seenO, om);
  theirs = recorded(theirs, seenT, tm);
  const sideO = sideOf(goneB, ours.conflicts);
  const sideT = sideOf(goneB, theirs.conflicts);

  const items: PlanItem[] = [];
  const emit = (i: PlanItem) => items.push(i);
  /** An item only one side has: `it` as `has` holds it, missing on the side `lacks`. */
  const onlyOne = (
    it: PlanItem,
    lacks: { side: Side; name: string; moved: (i: PlanItem) => boolean },
    has: { side: Side; name: string; knew: boolean },
  ) => {
    const bi = bm.get(it.id);
    if (bi === undefined) {
      if (it.created === undefined) return emit(it);
      // A recorded removal wins even where the text both last agreed on was lost.
      if (base === undefined) return lacks.side.took(it) ? undefined : emit(it);
      // The very item both sides agreed was removed, back from an old copy: it stays removed.
      // Not from a side that has seen the removal: it kept the item, because somebody had changed it meanwhile.
      const agreed = goneB.get(goneKey(it.id));
      if (
        agreed?.other === it.created &&
        has.side.behind(it.id) !== undefined &&
        !has.knew
      )
        return;
      if (lacks.side.took(it)) return; // added and removed since these two last met
      return emit(it); // added there
    }
    const older = lacks.side.took(bi)
      ? olderTexts(bi, it, lacks.side.saw(bi))
      : undefined;
    if (older !== undefined) {
      // Untouched, or only a text that the one who removed it saw a later edit of: it goes, and that text is listed.
      for (const f of older)
        conflict(ctx, {
          kind: "field",
          id: it.id,
          field: f,
          other: it[f],
          line: `${it.id} "${short(it.title)}": removed on ${lacks.name} after a later edit of its ${f}; ${has.name}'s older ${short(it[f])} went with it`,
        });
    } else if (!same(it, bi)) {
      emit(repaired(bi, it, has.side, has.name, ctx));
      conflict(ctx, {
        kind: "removed",
        id: it.id,
        line: `${it.id} "${short(it.title)}": removed on ${lacks.name} but changed on ${has.name}; kept`,
      });
    } else if (!lacks.side.took(bi) && !lacks.moved(bi)) {
      emit(it);
      conflict(ctx, {
        kind: "restored",
        id: it.id,
        line: `${it.id} "${short(it.title)}": missing on ${lacks.name} with no record that it was removed there; kept`,
      });
    } // else removed there and untouched here: it goes
  };
  // Under another id there, by a move or a join that side lists: not missing.
  const movesO = movesOf(ours.conflicts);
  const movesT = movesOf(theirs.conflicts);
  /** The side has seen all the base has, its removals too, and this build wrote it. */
  const knew = (p: SharedPlan) =>
    base !== undefined &&
    sealOf(base) !== undefined &&
    isSealed(p) &&
    covers(versionOf(p), versionOf(base));
  const O_ = {
    knew: knew(mine),
    side: sideO,
    name: ctx.ours,
    moved: (i: PlanItem) => wentTo(i, movesO, om) !== undefined,
  };
  const T_ = {
    knew: knew(yours),
    side: sideT,
    name: ctx.theirs,
    moved: (i: PlanItem) => wentTo(i, movesT, tm) !== undefined,
  };
  for (const oi of o.items) {
    const ti = tm.get(oi.id);
    const bi = bm.get(oi.id);
    if (ti === undefined) onlyOne(oi, T_, O_);
    else if (bi === undefined) emit(mergeItem(bi, oi, ti, ctx));
    else
      emit(
        mergeItem(
          bi,
          repaired(bi, oi, sideO, ctx.ours, ctx),
          repaired(bi, ti, sideT, ctx.theirs, ctx),
          ctx,
        ),
      );
  }
  for (const ti of t.items) if (!om.has(ti.id)) onlyOne(ti, O_, T_);

  joinDoubles(items, [ours, theirs], ctx);
  // Bring back what one side removed and the other still needs: a parent, an `after` task, a decision's task.
  for (let guard = 0; guard < 1000; guard++) {
    const have = new Set(items.map((i) => i.id));
    const need: string[] = [];
    for (const i of items) {
      if (i.parent !== null && !have.has(i.parent)) need.push(i.parent);
      for (const a of i.after ?? []) if (!have.has(a)) need.push(a);
      if (i.hold !== undefined && !have.has(i.hold.origin))
        need.push(i.hold.origin);
    }
    const back = [...new Set(need)]
      .map((id) => om.get(id) ?? tm.get(id) ?? bm.get(id))
      .filter((i): i is PlanItem => i !== undefined);
    if (back.length === 0) break;
    for (const i of back) {
      items.push(i);
      conflict(ctx, {
        kind: "restored",
        id: i.id,
        line: `${i.id} "${short(i.title)}": removed on one side but still needed on the other (a parent, an after task or a decision's task); brought back`,
      });
    }
  }
  // An `after` task nobody has any more is dropped, so the plan stays valid.
  const have = new Set(items.map((i) => i.id));
  for (const i of items)
    if (i.after?.some((a) => !have.has(a)))
      i.after = i.after.filter((a) => have.has(a));

  // With no base, the same work under two ids is listed (both are kept).
  if (base === undefined) {
    const fromO = new Set(o.items.map((i) => i.id));
    const fromT = new Set(t.items.map((i) => i.id));
    const groups = new Map<string, PlanItem[]>();
    for (const i of items) {
      if (i.hold !== undefined) continue;
      const k = `${i.level}\u0000${norm(i.title)}`;
      groups.set(k, [...(groups.get(k) ?? []), i]);
    }
    for (const g of groups.values()) {
      const onlyO = g.filter((i) => fromO.has(i.id) && !fromT.has(i.id));
      const onlyT = g.filter((i) => fromT.has(i.id) && !fromO.has(i.id));
      for (const a of onlyO)
        for (const z of onlyT)
          conflict(ctx, {
            kind: "duplicate",
            id: a.id,
            other: z.id,
            line: `${a.id} (${ctx.ours}) and ${z.id} (${ctx.theirs}) are both ${a.level}s titled "${short(a.title)}": possibly the same work under two ids; both kept`,
          });
    }
  }

  const plan: SharedPlan = {
    title: pick(base?.title, o.title, t.title),
    project: pick(base?.project, o.project, t.project),
    labels: pick(base?.labels, o.labels, t.labels),
    items,
  };
  markClosed(plan, base, o, t);
  // Keys this fleetctl does not know (a newer one's) are kept (task P30.SS1.SH1.T73): a value one side changed
  // is taken, one a side removed goes, and where both changed it this side's stays.
  const known = new Set(["title", "project", "labels", "items", "conflicts"]);
  const O = ours as unknown as Record<string, unknown>;
  const T = theirs as unknown as Record<string, unknown>;
  const B = (base ?? {}) as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(O), ...Object.keys(T)])) {
    if (known.has(k)) continue;
    const v = same(O[k], T[k])
      ? O[k]
      : same(O[k], B[k])
        ? T[k]
        : same(T[k], B[k])
          ? O[k]
          : (O[k] ?? T[k]);
    if (v !== undefined) (plan as unknown as Record<string, unknown>)[k] = v;
  }
  // What an older build changed with no record, and stands.
  const final = new Map(items.map((i) => [i.id, i]));
  const open = new Set(
    [...(ours.conflicts ?? []), ...(theirs.conflicts ?? [])]
      .filter((c) => c.acknowledged !== true)
      .map((c) => c.line),
  );
  const list = (c: Omit<PlanConflict, "at" | "on">) => {
    if (open.has(c.line)) return;
    open.add(c.line);
    conflict(ctx, c);
  };
  for (const { was, field } of oldSteps) {
    const is = final.get(was.id);
    const name = `${was.id} "${short(was.title)}"`;
    const by =
      "by an older FleetCommand, which keeps no record of it; taken as meant";
    if (field === undefined) {
      if (is === undefined)
        list({ kind: "removed", id: was.id, line: `${name}: removed ${by}` });
    } else if (is !== undefined && wentBack(was, is, field))
      list({
        kind: "field",
        id: was.id,
        field,
        ...(is[field] === undefined ? {} : { kept: is[field] }),
        other: was[field],
        line: `${name}: ${
          field === "status"
            ? `set back from ${was.status} to ${is.status}`
            : field === "accepted"
              ? "its acceptance was cleared"
              : "its decision was reopened"
        } ${by}`,
      });
  }
  // An old copy, and nothing kept that tells what it was made from: an older text may stand for a newer one.
  for (const seen of [seenO, seenT])
    if (seen.behind)
      for (const x of seen.plan.items) {
        const b = bm.get(x.id);
        const is = final.get(x.id);
        if (b === undefined || is === undefined) continue;
        for (const f of TEXT_FIELDS)
          if (!same(b[f], x[f]) && same(is[f], x[f]))
            list({
              kind: "field",
              id: x.id,
              field: f,
              kept: x[f],
              other: b[f],
              line: `${x.id} "${short(b.title)}": its ${f === "desc" ? "description" : f} was taken from a copy made before the newest one; the other text was: ${short(String(b[f] ?? "(none)"))}`,
            });
      }

  const conflicts = [
    // An item that is in the plan is not removed: its record goes.
    ...mergeConflicts(base?.conflicts, ours.conflicts, theirs.conflicts).filter(
      (c) => !isBack(c, final),
    ),
    ...ctx.added,
  ];
  // The merge has seen what both sides had.
  const seals = [ours, theirs]
    .map((p) => sealOf(p))
    .filter((s) => s !== undefined);
  if (seals.length > 0)
    conflicts.push(sealRecord(seals.reduce((a, b) => joinSeals(a, b))));
  if (conflicts.length > 0) plan.conflicts = conflicts;
  return { plan, added: ctx.added, renamed };
}
