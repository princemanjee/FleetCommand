// Fold one machine's plan into a project's one plan (task P10.SS1.SH1.T83). A project has one plan, kept on its
// plan home (src/plan-home.ts). A copy that grew apart on another machine before it shared with the home (the
// Mac's FleetCommand plan grew to 262 items while the PC's had 1137, the PC's P1 and the Mac's P1 being different
// Planets) is folded in once, so every task appears once:
//
//   * An item that is the same work as one in the one plan joins it: the same id with the same level and title,
//     else the same level and title under the parent it maps to, else (a task or work item, never a decision) the
//     only item of that level and title anywhere in the plan. The one plan's copy is kept as it is, but for a
//     title, description, priority or order edited later in the other copy; the join is recorded.
//   * Any other item is added. It keeps its id when that id is free in the one plan and its parent kept its id;
//     under a parent that moved or joined, it takes the parent's id as its prefix; an id already taken moves to the
//     next free one beside it. Every move is recorded with the old and the new id.
//   * A task or work item added from the other machine carries that machine in `machine` (when it named none), so
//     the plans page shows where the work was assigned.
//   * A Task added under a Planet that the one plan has closed for new Tasks is kept, and its notes say so.
//   * Nothing is dropped: every item of the other plan either joins an item of the one plan or is added.
//
// Pure: no files, no git. The records go in the shared plan's `conflicts` list, where `fleetctl plan conflicts`
// shows them to the supervisor.
import {
  freeIdBeside,
  goneKey,
  goneRecords,
  laterMark,
  type PlanConflict,
  type SharedPlan,
  stable,
} from "./plan-merge.ts";
import { closedFor, EXCEPTION_KEY, OTHER_MACHINE } from "./planet-closed.ts";
import { EDIT_FIELDS, sameButRetitled, withNewerEdits } from "./plan-order.ts";
import { joinSeals, sealOf, sealRecord } from "./plan-seal.ts";
import type { Plan, PlanItem } from "./plan-store.ts";

export interface FoldOptions {
  /** The machine the other plan comes from (stamped on added work and in the records). */
  from: string;
  /** The machine doing the fold. */
  machine: string;
  /** The time stamped on the records (tests). */
  now?: string;
}

export interface FoldResult {
  plan: SharedPlan;
  /** Other-plan ids that joined an item of the one plan, and the id they joined. */
  joined: Array<{ from: string; to: string }>;
  /** Other-plan ids added under a new id. */
  moved: Array<{ from: string; to: string }>;
  /** Ids of the one plan that took a later edit (title, description, priority, order) from the other plan. */
  edited: string[];
  /** Other-plan ids added under their own id. */
  kept: string[];
  /** The records this fold added to `plan.conflicts`. */
  added: PlanConflict[];
  /** Every other-plan id and the id it has in the one plan. */
  map: Map<string, string>;
}

function norm(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

function key(i: PlanItem): string {
  return `${i.level}\u0000${norm(i.title)}`;
}

function short(s: string): string {
  const one = s.replace(/\s+/g, " ");
  return one.length > 80 ? `${one.slice(0, 77)}...` : one;
}

const depth = (id: string) => id.split(".").length;

/** True for an item that is a decision (a task carrying a hold). */
const isDecision = (i: PlanItem) => i.hold !== undefined;

/** `id` with its longest ancestor prefix that moved replaced by where it went; undefined when none moved. */
function underMoved(id: string, map: Map<string, string>): string | undefined {
  const parts = id.split(".");
  for (let n = parts.length - 1; n >= 1; n--) {
    const head = parts.slice(0, n).join(".");
    const to = map.get(head);
    if (to !== undefined && to !== head)
      return `${to}.${parts.slice(n).join(".")}`;
  }
  return undefined;
}

/**
 * The ids of `items` that the other side removed by its own record (`gone`) and no longer has. One that something
 * kept here still needs (a child, its decision) stays.
 */
function removedBy(
  gone: Map<string, PlanConflict>,
  items: PlanItem[],
  others: PlanItem[],
): Set<string> {
  const there = new Set(others.map((i) => i.id));
  const out = new Set(
    items
      .filter(
        (i) =>
          i.created !== undefined &&
          !there.has(i.id) &&
          gone.get(goneKey(i.id))?.other === i.created,
      )
      .map((i) => i.id),
  );
  for (let again = out.size > 0; again; ) {
    again = false;
    for (const i of items) {
      if (out.has(i.id)) continue;
      for (const id of [i.parent, i.hold?.origin])
        if (typeof id === "string" && out.delete(id)) again = true;
    }
  }
  return out;
}

/** Fold `other` (a plan from machine `o.from`) into `home`, the project's one plan. */
export function foldPlan(
  home: SharedPlan,
  other: Plan,
  o: FoldOptions,
): FoldResult {
  const now = o.now ?? new Date().toISOString();
  // A machine that lost the text both last agreed on folds again: a removal either side recorded still wins (task
  // P30.SS1.SH1.T76).
  const theirGone = goneRecords((other as SharedPlan).conflicts);
  const outOther = removedBy(
    goneRecords(home.conflicts),
    other.items,
    home.items,
  );
  const outHome = removedBy(theirGone, home.items, other.items);
  const items: PlanItem[] = home.items
    .filter((i) => !outHome.has(i.id))
    .map((i) => ({
      ...i,
      ...(i.after?.some((a) => outHome.has(a))
        ? { after: i.after.filter((a) => !outHome.has(a)) }
        : {}),
    }));
  const byId = new Map(items.map((i) => [i.id, i]));
  const taken = new Set(items.map((i) => i.id));
  const byKey = new Map<string, PlanItem[]>();
  for (const i of items) byKey.set(key(i), [...(byKey.get(key(i)) ?? []), i]);
  const used = new Set<string>();
  const map = new Map<string, string>();
  const joined: FoldResult["joined"] = [];
  const moved: FoldResult["moved"] = [];
  const kept: string[] = [];
  const edits = new Map<string, PlanItem>();
  const added: PlanConflict[] = [];
  // A record the plan already lists (an earlier run of the same fold) is not listed again, so the fold is safe to
  // run again: a second run adds no item and no record.
  const pair = (id: string, other: unknown) => `${id}\u0000${String(other)}`;
  const listed = new Set(
    (home.conflicts ?? []).map((c) => `${c.kind}\u0000${pair(c.id, c.other)}`),
  );
  // The pairs (new id, old id) an earlier fold already listed, as a join or a move: an item it moved joins its new
  // id on the next run, and that is not news.
  const pairs = new Set((home.conflicts ?? []).map((c) => pair(c.id, c.other)));
  const record = (c: Omit<PlanConflict, "at" | "on">) => {
    const k = `${c.kind}\u0000${pair(c.id, c.other)}`;
    if (listed.has(k)) return;
    if (c.kind === "duplicate" && pairs.has(pair(c.id, c.other))) return;
    listed.add(k);
    pairs.add(pair(c.id, c.other));
    added.push({ at: now, on: o.machine, ...c });
  };

  let ref = Math.max(0, ...items.map((i) => i.ref ?? 0));
  const order = other.items
    .filter((i) => !outOther.has(i.id))
    .map((i, n) => ({ i, n }))
    .sort((a, b) => depth(a.i.id) - depth(b.i.id) || a.n - b.n)
    .map((x) => x.i);
  const fresh: PlanItem[] = [];

  for (const x of order) {
    const parent = x.parent === null ? null : (map.get(x.parent) ?? x.parent);
    const origin =
      x.hold === undefined
        ? undefined
        : (map.get(x.hold.origin) ?? x.hold.origin);
    const free = (h: PlanItem) => !used.has(h.id) && !fresh.includes(h);
    let match: PlanItem | undefined;
    const same = byId.get(x.id);
    if (
      same !== undefined &&
      free(same) &&
      (key(same) === key(x) || sameButRetitled(same, x)) &&
      // One that `plan regroup` moved here kept its id: it is the same one, by when it was made (task P33.SS1.SH2.T5).
      (same.parent === parent ||
        (same.created !== undefined && same.created === x.created))
    )
      match = same;
    if (match === undefined) {
      const pool = (byKey.get(key(x)) ?? []).filter(free);
      const sameParent = pool.filter(
        (h) =>
          h.parent === parent &&
          (origin === undefined || h.hold?.origin === origin) &&
          isDecision(h) === isDecision(x),
      );
      // Of several, an open item joins an open one and a done item a done one (the PC's plan held "Publish the
      // docs update" twice, once done and once open).
      const open = (i: PlanItem) => i.status !== "done";
      const alike = sameParent.filter((h) => open(h) === open(x));
      if (sameParent.length > 0) match = alike[0] ?? sameParent[0];
      else if (
        !isDecision(x) &&
        (x.level === "task" || x.level === "item" || x.level === "epic")
      ) {
        const anywhere = pool.filter((h) => !isDecision(h));
        if (anywhere.length === 1) match = anywhere[0];
      }
    }
    if (match !== undefined) {
      used.add(match.id);
      map.set(x.id, match.id);
      joined.push({ from: x.id, to: match.id });
      // An order counts only among the same siblings.
      let newer = withNewerEdits(
        match,
        x,
        match.parent === parent ? EDIT_FIELDS : ["title", "desc", "priority"],
      );
      // The owner's word that the work may start: the later press or take back (task P30.SS1.SH1.T109).
      const mark = laterMark(match.authorized, x.authorized);
      if (mark !== undefined && stable(mark) !== stable(match.authorized))
        newer = { ...newer, authorized: mark };
      // And the press of Start work on a Planet, Space Station or Ship (task P30.SS2.SH1.T18).
      const go = laterMark(match.go, x.go);
      if (go !== undefined && stable(go) !== stable(match.go))
        newer = { ...newer, go };
      if (newer !== match) edits.set(match.id, newer);
      // The same id for the same work needs no word to the First Mate; only a join under another id is news.
      // (Every such join was listed, and each run of a fold listed the items it had added before: the 1,400-odd
      // "duplicate" records of the 16 Dec fold, task P10.SS1.SH1.T123.)
      if (match.id !== x.id)
        record({
          kind: "duplicate",
          id: match.id,
          other: x.id,
          line: `${o.from}'s ${x.id} "${short(x.title)}" is the same work as ${match.id}; folded into it`,
        });
      continue;
    }
    let want = underMoved(x.id, map) ?? x.id;
    if (taken.has(want)) want = freeIdBeside(want, taken);
    taken.add(want);
    map.set(x.id, want);
    const y: PlanItem = { ...x, id: want, parent };
    if ((x.level === "task" || x.level === "item") && !isDecision(x)) {
      if (y.machine === undefined) y.machine = o.from;
    }
    if (y.level === "task") y.ref = ++ref;
    fresh.push(y);
    items.push(y);
    byId.set(want, y);
    if (want === x.id) kept.push(x.id);
    else {
      moved.push({ from: x.id, to: want });
      record({
        kind: "renumbered",
        id: want,
        kept: want,
        other: x.id,
        line: `${o.from}'s ${x.id} "${short(x.title)}" is now ${want} (its id meant something else here, or its parent moved)`,
      });
    }
  }

  // References inside the added items follow the moves.
  const have = new Set(items.map((i) => i.id));
  for (const y of fresh) {
    if (y.after !== undefined)
      y.after = y.after
        .map((a) => map.get(a) ?? a)
        .filter((a) => have.has(a) && a !== y.id);
    if (y.lands_with !== undefined)
      y.lands_with = map.get(y.lands_with) ?? y.lands_with;
    if (y.hold !== undefined)
      y.hold = { ...y.hold, origin: map.get(y.hold.origin) ?? y.hold.origin };
  }

  // A closed Planet's check is on saves, which a fold is not: what it lets in is kept and said (task P32.SS1.SH2.T15).
  for (const y of fresh) {
    const closed = closedFor(home, byId, y);
    if (closed === undefined) continue;
    y.detail = { ...y.detail, [EXCEPTION_KEY]: OTHER_MACHINE };
    y.detail_sources = { ...y.detail_sources, [EXCEPTION_KEY]: "recorded" };
    y.notes = [
      ...(y.notes ?? []),
      {
        ts: now,
        by: "fleetctl",
        text: `Exception: ${o.from} put this Task under a closed Planet; it is kept. ${closed}.`,
      },
    ];
  }

  // Keys this fleetctl does not know are kept (task P30.SS1.SH1.T73): the home's, then any only the other has.
  const { conflicts: _hc, ...homeRest } = home;
  const { conflicts: _oc, ...otherRest } = other as SharedPlan;
  const plan: SharedPlan = {
    ...otherRest,
    ...homeRest,
    title: home.title,
    project: home.project,
    labels: home.labels,
    items: items.map((i) => edits.get(i.id) ?? i),
  };
  const conflicts = [
    ...(home.conflicts ?? []),
    ...[...outHome].map((id) => theirGone.get(goneKey(id)) as PlanConflict),
    ...added,
  ];
  // It has seen what both plans had.
  const mine = sealOf(home);
  const theirs = sealOf(other as SharedPlan);
  if (theirs !== undefined)
    conflicts.push(
      sealRecord(mine === undefined ? theirs : joinSeals(mine, theirs)),
    );
  if (conflicts.length > 0) plan.conflicts = conflicts;
  return { plan, joined, moved, edited: [...edits.keys()], kept, added, map };
}

/** The open (not done) tasks and work items of a plan. */
export function openWork(plan: Plan): PlanItem[] {
  return plan.items.filter(
    (i) => (i.level === "task" || i.level === "item") && i.status !== "done",
  );
}
