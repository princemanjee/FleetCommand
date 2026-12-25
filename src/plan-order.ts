// Priority and the owner's order for every plan level (task P30.SS1.SH1.T61). Any Planet, Space Station, Ship, Task
// or Target may have a `priority` and an `order` (its place among its siblings: the items with the same parent, or
// the Planets). Everything that lists the plan or picks the next Task sorts it here, so `plan list`, `plan next` and
// the Director agree. Pure: no files, and only types from the plan store.
import type { Plan, PlanItem, Priority } from "./plan-store.ts";

const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

/** The step between two orders given in a row, so a later move fits between them. */
const STEP = 1000;

/** How urgent a priority is: 0 is the most urgent; none counts as normal. */
export function priorityRank(p: string | undefined): number {
  return PRIORITY_RANK[p ?? "normal"] ?? 2;
}

type ById = ReadonlyMap<string, PlanItem>;

const indexed = (plan: Plan): ById => new Map(plan.items.map((i) => [i.id, i]));

/** `item` and the items above it, lowest first; stops at a parent that is not there or a loop. */
function upFrom(byId: ById, item: PlanItem): PlanItem[] {
  const out: PlanItem[] = [];
  for (
    let i: PlanItem | undefined = item;
    i !== undefined && !out.includes(i);
    i = i.parent === null ? undefined : byId.get(i.parent)
  )
    out.push(i);
  return out;
}

export interface PriorityFrom {
  priority: Priority;
  /** The id of the item it comes from; absent when nobody set one (it is then normal). */
  from?: string;
}

/**
 * The priority an item shows and counts with when work is picked: the most urgent of its own and those of
 * everything above it. Of two equal ones, it comes from the item itself or the nearest.
 */
export function countedPriority(
  plan: Plan,
  item: PlanItem,
  byId: ById = indexed(plan),
): PriorityFrom {
  let best: PriorityFrom | undefined;
  for (const i of upFrom(byId, item))
    if (
      i.priority !== undefined &&
      (best === undefined ||
        priorityRank(i.priority) < priorityRank(best.priority))
    )
      best = { priority: i.priority, from: i.id };
  return best ?? { priority: "normal" };
}

/**
 * Siblings in the owner's order: those with an `order` first, by it (two alike by id, the same on every machine),
 * then the rest as the plan has them.
 */
function inOrder(siblings: readonly PlanItem[]): PlanItem[] {
  return siblings
    .map((i, n) => ({ i, n }))
    .sort((a, b) => {
      const x = a.i.order;
      const y = b.i.order;
      if (x === undefined || y === undefined)
        return x === y ? a.n - b.n : x === undefined ? 1 : -1;
      return (
        x - y ||
        a.i.id.localeCompare(b.i.id, "en", { numeric: true }) ||
        a.n - b.n
      );
    })
    .map((x) => x.i);
}

/** The items beside `item`, itself included, in the owner's order. */
export function siblingsOf(plan: Plan, item: PlanItem): PlanItem[] {
  return inOrder(
    plan.items.filter(
      (i) => i.level === item.level && i.parent === item.parent,
    ),
  );
}

/** Every item in the owner's order from the Planets down: each item, then everything under it. */
export function planOrder(items: readonly PlanItem[]): PlanItem[] {
  const ids = new Set(items.map((i) => i.id));
  const kids = new Map<string | null, PlanItem[]>();
  for (const i of items) {
    // An item whose parent is not in the list stands at the top, so none is lost.
    const p = i.parent !== null && ids.has(i.parent) ? i.parent : null;
    const list = kids.get(p);
    if (list === undefined) kids.set(p, [i]);
    else list.push(i);
  }
  const out: PlanItem[] = [];
  const walk = (parent: string | null) => {
    for (const i of inOrder(kids.get(parent) ?? [])) {
      out.push(i);
      walk(i.id);
    }
  };
  walk(null);
  return out;
}

/** Lists of Tasks as one list, always taking next the head with the lowest ref; each list keeps its own order. */
function mergeByRef(lists: PlanItem[][]): PlanItem[] {
  const heads = lists
    .filter((l) => l.length > 0)
    .map((list) => ({ list, n: 0 }));
  const ref = (i: PlanItem) => i.ref ?? Number.MAX_SAFE_INTEGER;
  const out: PlanItem[] = [];
  while (heads.length > 0) {
    let best = 0;
    for (let h = 1; h < heads.length; h++) {
      const a = heads[h]?.list[heads[h]?.n ?? 0] as PlanItem;
      const b = heads[best]?.list[heads[best]?.n ?? 0] as PlanItem;
      if (
        ref(a) < ref(b) ||
        (ref(a) === ref(b) && a.id.localeCompare(b.id) < 0)
      )
        best = h;
    }
    const head = heads[best] as { list: PlanItem[]; n: number };
    out.push(head.list[head.n++] as PlanItem);
    if (head.n === head.list.length) heads.splice(best, 1);
  }
  return out;
}

/**
 * The Tasks as work is picked among equally urgent ones: what the owner put in order comes first, in that order,
 * from the Planet down; everything he did not put in order goes by its ref, the order it was added in.
 */
function workOrder(items: readonly PlanItem[]): PlanItem[] {
  const ids = new Set(items.map((i) => i.id));
  const kids = new Map<string | null, PlanItem[]>();
  for (const i of items) {
    const p = i.parent !== null && ids.has(i.parent) ? i.parent : null;
    const list = kids.get(p);
    if (list === undefined) kids.set(p, [i]);
    else list.push(i);
  }
  const under = (parent: string | null): PlanItem[] => {
    const all = inOrder(kids.get(parent) ?? []);
    const tasks = (i: PlanItem) => (i.level === "task" ? [i] : under(i.id));
    return [
      ...all.filter((i) => i.order !== undefined).flatMap(tasks),
      ...mergeByRef(all.filter((i) => i.order === undefined).map(tasks)),
    ];
  };
  return under(null);
}

/** Sort for picking Tasks: the most urgent counted priority first, then the owner's order, then the ref. */
export function pickOrder(plan: Plan): (a: PlanItem, b: PlanItem) => number {
  const place = new Map(workOrder(plan.items).map((i, n) => [i.id, n]));
  const byId = indexed(plan);
  const counted = new Map<string, number>();
  const rank = (i: PlanItem): number => {
    let r = counted.get(i.id);
    if (r === undefined) {
      r = priorityRank(countedPriority(plan, i, byId).priority);
      counted.set(i.id, r);
    }
    return r;
  };
  return (a, b) =>
    rank(a) - rank(b) || (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0);
}

/** Where to put an item among its siblings. */
export type Place =
  | { above: string }
  | { below: string }
  | { top: true }
  | { bottom: true };

/**
 * The orders to write so `id` stands at `place` among `siblings` (in the owner's order, `id` among them); empty when
 * it stands there already. As few as possible change, so moves made on two machines meet cleanly: only the moved
 * item where there is room between its neighbours; siblings before it that had no order yet get one.
 */
export function ordersFor(
  siblings: readonly PlanItem[],
  id: string,
  place: Place,
): Map<string, number> {
  const rest = siblings.filter((i) => i.id !== id);
  let at: number;
  if ("top" in place) at = 0;
  else if ("bottom" in place) at = rest.length;
  else if ("above" in place) at = rest.findIndex((i) => i.id === place.above);
  else at = rest.findIndex((i) => i.id === place.below) + 1;
  const out = new Map<string, number>();
  if (siblings.findIndex((i) => i.id === id) === at) return out;

  const next = rest[at]?.order;
  if (at === 0) {
    out.set(id, (next ?? STEP) - STEP);
    return out;
  }
  const before = rest.slice(0, at);
  let last = 0;
  for (const i of before) {
    if (i.order !== undefined) last = i.order;
    else {
      last += STEP;
      out.set(i.id, last);
    }
  }
  const mine = next === undefined ? last + STEP : (last + next) / 2;
  if (next === undefined || (mine > last && mine < next)) {
    out.set(id, mine);
    return out;
  }
  // No room left between the two neighbours: number the ordered siblings afresh.
  const row = [...before.map((i) => i.id), id];
  for (const i of rest.slice(at)) if (i.order !== undefined) row.push(i.id);
  return new Map(row.map((x, n) => [x, (n + 1) * STEP]));
}

// ---------------------------------------------------------------------------
// When the owner's fields were last edited

/** The fields an edit is remembered for, so an older copy of the plan never puts back what it replaced. */
export const EDIT_FIELDS = ["title", "desc", "priority", "order"] as const;
export type EditField = (typeof EDIT_FIELDS)[number];
export type Edited = Partial<Record<EditField, string>>;

/**
 * `item` with its order and edit times (and, but for a Task, its priority) stored right after its description. At
 * the end of the last item they let git's own text merge, in a checkout with no plan merge driver, join two Tasks
 * added under one id without stopping, and the plan file was no longer valid.
 */
export function tidyKeys(item: PlanItem): PlanItem {
  const early = ["order", "edited"];
  if (item.level !== "task") early.unshift("priority");
  const all = Object.entries(item).filter(([, v]) => v !== undefined);
  const moved = all.filter(([k]) => early.includes(k));
  if (moved.length === 0) return item;
  const rest = all.filter(([k]) => !early.includes(k));
  rest.splice(rest.findIndex(([k]) => k === "desc") + 1, 0, ...moved);
  return Object.fromEntries(rest) as unknown as PlanItem;
}

/** `item` with `fields` marked as edited at `at` (always after the edit they had, even when a clock is behind). */
export function markEdited(
  item: PlanItem,
  fields: readonly string[],
  at: string,
): PlanItem {
  const mine = EDIT_FIELDS.filter((f) => fields.includes(f));
  if (mine.length === 0) return item;
  const edited: Edited = { ...item.edited };
  for (const f of mine) {
    const was = edited[f];
    edited[f] =
      was !== undefined && was >= at
        ? new Date(Date.parse(was) + 1).toISOString()
        : at;
  }
  return tidyKeys({ ...item, edited });
}

/** The same item under two titles: one id and one creation time, and one side's title was edited since. */
export function sameButRetitled(a: PlanItem, b: PlanItem): boolean {
  return (
    a.id === b.id &&
    a.level === b.level &&
    a.created !== undefined &&
    a.created === b.created &&
    (a.edited?.title !== undefined || b.edited?.title !== undefined)
  );
}

/** Of two copies' edit times, the later of each field; undefined when neither has any. */
export function mergeEdited(
  a: Edited | undefined,
  b: Edited | undefined,
): Edited | undefined {
  const out: Edited = {};
  for (const f of EDIT_FIELDS) {
    const x = a?.[f];
    const y = b?.[f];
    const v = x === undefined || (y !== undefined && y > x) ? y : x;
    if (v !== undefined) out[f] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * `mine` with every edit that is newer in `other`, another copy of the same item, and a priority or order `mine`
 * never had. The same object when there is none.
 */
export function withNewerEdits(
  mine: PlanItem,
  other: PlanItem,
  fields: readonly EditField[] = EDIT_FIELDS,
): PlanItem {
  const took = fields.filter((f) => {
    const m = mine.edited?.[f] ?? "";
    const t = other.edited?.[f] ?? "";
    return (
      t > m || (t === m && mine[f] === undefined && other[f] !== undefined)
    );
  });
  if (took.length === 0) return mine;
  const out: Record<string, unknown> = { ...mine };
  const edited: Edited = { ...mine.edited };
  for (const f of took) {
    if (other[f] === undefined) delete out[f];
    else out[f] = other[f];
    const t = other.edited?.[f];
    if (t !== undefined) edited[f] = t;
  }
  if (Object.keys(edited).length > 0) out.edited = edited;
  return tidyKeys(out as unknown as PlanItem);
}
