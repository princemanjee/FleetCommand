// Plan merge (task P8.SS1.SH1.T90): one plan for a project on every machine. The plan travels with the project in
// git as `.fleet-plan/plan.json` (src/plan-share.ts), so two machines can each change it before they meet. This is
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
//   * An id both sides added for different items (two machines each made the next task under one Ship, or the
//     PC's P3 and the Mac's P3 are different Planets) is a collision: the item with the smaller subtree (ties: the
//     incoming side) moves to the next free id, with its whole subtree and every reference to it, and the move is
//     listed. Ids that both sides already shared never change.
//   * An item removed on one side and changed on the other is kept and listed; one removed on one side and left
//     alone on the other goes. A parent, an `after` task or a decision's task that one side removed while the other
//     still needs it is brought back and listed.
//   * With no common base (the migration), every item of each side is kept, and items of the same level and title
//     under different ids are listed as possible duplicates (the FleetCommand docs work is P3 on one machine and
//     P12 on the other).
import {
  EDIT_FIELDS,
  type EditField,
  mergeEdited,
  sameButRetitled,
  tidyKeys,
} from "./plan-order.ts";
import type {
  Authorization,
  HoldState,
  Plan,
  PlanItem,
  Status,
  TaskNote,
} from "./plan-store.ts";

/** One thing the merge settled by rule that the First Mate should look at. */
export interface PlanConflict {
  /** When the merge found it (ISO 8601). */
  at: string;
  /** The machine that merged. */
  on: string;
  kind: "field" | "renumbered" | "removed" | "duplicate" | "restored";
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
}

export interface MergeResult {
  plan: SharedPlan;
  /** The conflicts this merge found (also in `plan.conflicts`). */
  added: PlanConflict[];
  /** Ids this merge moved, on whichever side they were. */
  renamed: Array<{ from: string; to: string; side: "ours" | "theirs" }>;
}

const STATUS_RANK: Record<Status, number> = {
  backlog: 0,
  todo: 1,
  blocked: 2,
  doing: 3,
  review: 4,
  done: 5,
};
const HOLD_RANK: Record<HoldState, number> = {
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

function short(v: unknown): string {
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
function renameIn(
  plan: Plan,
  from: string,
  to: string,
  keep: (id: string) => boolean,
): Plan {
  const m = (id: string) => (keep(id) ? id : moved(id, from, to));
  return {
    ...plan,
    items: plan.items.map((i) => {
      const out: PlanItem = { ...i, id: m(i.id) };
      if (i.parent !== null) out.parent = m(i.parent);
      if (i.after !== undefined) out.after = i.after.map(m);
      if (i.hold !== undefined)
        out.hold = { ...i.hold, origin: m(i.hold.origin) };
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
 * word on it.
 */
function laterMark(
  a: Authorization | undefined,
  b: Authorization | undefined,
): Authorization | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const when = (x: Authorization) => [x.at, x.checked ?? "", stable(x)];
  const [p, q] = [when(a), when(b)];
  const i = p.findIndex((x, n) => x !== q[n]);
  return i < 0 || (p[i] as string) > (q[i] as string) ? a : b;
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
    else if (k === "authorized") v = laterMark(o.authorized, t.authorized);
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

/** Move colliding ids apart (see the top of this file); returns both sides with no id meaning two things. */
function separate(
  base: Plan | undefined,
  ours: Plan,
  theirs: Plan,
  ctx: Ctx,
  renamed: MergeResult["renamed"],
): { ours: Plan; theirs: Plan } {
  const inBase = new Set((base?.items ?? []).map((i) => i.id));
  let o = ours;
  let t = theirs;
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
  for (const c of [...o, ...t]) {
    const k = conflictKey(c);
    if (base.has(k) && (!os.has(k) || !ts.has(k))) continue; // cleared on one side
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
 * Merge two plans that share `base` (undefined: they share nothing yet, the migration). `ours` is the side doing the
 * merge; its values win a tie. The result keeps the conflicts both sides had listed, less any one side cleared, plus
 * those this merge found.
 */
export function mergePlans(
  base: SharedPlan | undefined,
  ours: SharedPlan,
  theirs: SharedPlan,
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
  const sides = separate(base, ours, theirs, ctx, renamed);
  const o = sides.ours;
  const t = sides.theirs;
  const bm = new Map((base?.items ?? []).map((i) => [i.id, i]));
  const om = new Map(o.items.map((i) => [i.id, i]));
  const tm = new Map(t.items.map((i) => [i.id, i]));

  const items: PlanItem[] = [];
  const emit = (i: PlanItem) => items.push(i);
  for (const oi of o.items) {
    const ti = tm.get(oi.id);
    const bi = bm.get(oi.id);
    if (ti !== undefined) emit(mergeItem(bi, oi, ti, ctx));
    else if (bi === undefined)
      emit(oi); // added here
    else if (!same(oi, bi)) {
      emit(oi);
      conflict(ctx, {
        kind: "removed",
        id: oi.id,
        line: `${oi.id} "${short(oi.title)}": removed on ${ctx.theirs} but changed on ${ctx.ours}; kept`,
      });
    } // else removed there and untouched here: it goes
  }
  for (const ti of t.items) {
    if (om.has(ti.id)) continue;
    const bi = bm.get(ti.id);
    if (bi === undefined) emit(ti);
    else if (!same(ti, bi)) {
      emit(ti);
      conflict(ctx, {
        kind: "removed",
        id: ti.id,
        line: `${ti.id} "${short(ti.title)}": removed on ${ctx.ours} but changed on ${ctx.theirs}; kept`,
      });
    }
  }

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
  const conflicts = [
    ...mergeConflicts(base?.conflicts, ours.conflicts, theirs.conflicts),
    ...ctx.added,
  ];
  if (conflicts.length > 0) plan.conflicts = conflicts;
  return { plan, added: ctx.added, renamed };
}
