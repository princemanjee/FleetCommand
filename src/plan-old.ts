// The plan file that older FleetCommands know (task P30.SS1.SH1.T76).
//
// An older build writes `.fleet-plan/plan.json` whole, with no check, on its own machine and on the plan home. While
// this build wrote the same file, one could always write over the other unseen. So the shared plan of this build is
// another file, `.fleet-plan/v2/plan.json`, that no older build knows (src/plan-share.ts), and the old file is only
//
//   * a copy to read: after each change of the shared plan the old file is made from it again (`viewFor`);
//   * an inbox: when an older build has written it, what that build CHANGED is taken into the shared plan
//     (`takeOld`), never the file as a whole.
//
// Nothing an older build writes is written over unseen: the file is moved aside in one step, whatever it is by then,
// and looked at, and the new copy goes in only where no file is (`settleOld`).
//
// What an older build changed is told from a log of what each copy said (`.fleet/ledger/plan-old/log.jsonl`): per
// item and field a short hash of every value and the number of the copy it came with. Each copy carries a mark (one
// entry of kind "copy" in its `conflicts`, which older builds pass on); a value that the marked copy had is no change.
//
// An id never changes its meaning in the old file. An older build merges by id alone, so where T10 was one Task and
// becomes another, it would put an edit of the first on the second. Such an id is left out of the copy from then on:
// older machines do not show that Task until they are upgraded, and it is listed.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stripBom } from "./paths.ts";
import {
  conflictKey,
  freeIdBeside,
  GONE_FIELDS,
  HOLD_RANK,
  isBack,
  laterMark,
  type PlanConflict,
  recordGone,
  type SharedPlan,
  STATUS_RANK,
  short,
  stable,
} from "./plan-merge.ts";
import {
  EDIT_FIELDS,
  type EditField,
  markEdited,
  tidyKeys,
} from "./plan-order.ts";
import { remember } from "./plan-seal.ts";
import {
  parseShared,
  planTextProblem,
  sealedText,
  serializeShared,
  sharedPlanPath,
  stripConflicts,
} from "./plan-share.ts";
import { type Plan, type PlanItem, validatePlan } from "./plan-store.ts";
import { clearUnreadable, noteUnreadable } from "./plan-unreadable.ts";
import { REAL_PLAN, renameOver, writeAtomic } from "./rename-over.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The file older builds read and write, relative to the repository. */
export const OLD_PLAN_REL = ".fleet-plan/plan.json";
export function oldPlanPath(root: string): string {
  return join(root, ".fleet-plan", "plan.json");
}
const OLDER = "an older FleetCommand";

// ---------------------------------------------------------------------------
// What each copy said

const hashOf = (v: unknown): string =>
  v === undefined
    ? "-"
    : createHash("sha1").update(stable(v)).digest("base64").slice(0, 12);

/** The parts of an item that change as one. */
type Fields = Map<string, unknown>;
const STATUS_PARTS = ["status", "started", "completed", "blocked_reason"];
const NOT_A_FIELD = new Set(["id", "parent", "level", "created"]);
/** The plan's own title, project, labels and unknown keys, kept as an item of this id. */
const HEAD = "\u0000plan";

function fieldsOf(i: PlanItem): Fields {
  const o = i as unknown as Record<string, unknown>;
  const out: Fields = new Map();
  const status: Record<string, unknown> = {};
  for (const k of Object.keys(o)) {
    if (NOT_A_FIELD.has(k) || o[k] === undefined) continue;
    if (STATUS_PARTS.includes(k)) status[k] = o[k];
    else out.set(k, o[k]);
  }
  out.set("status", status);
  return out;
}

function headOf(p: SharedPlan): Fields {
  const { items: _i, conflicts: _c, ...head } = p;
  return new Map(Object.entries(head));
}

/** One line of the log: what copy `n` changed. */
interface Entry {
  n: number;
  /** The hash of the whole copy, which its mark carries. */
  b: string;
  /** On the first line, when it is the plan older builds had shared: the time of this build's first start (epoch ms). */
  start?: number;
  /** Item -> field -> the hash of its value ("-": it has none). */
  set?: Record<string, Record<string, string>>;
  /** Item -> the fields whose value came from an older build. */
  old?: Record<string, string[]>;
  del?: string[];
  /** Ids left out of the copies from here on. */
  hide?: string[];
  /** Conflict records listed (their keys, hashed). */
  c?: string[];
  /** Item -> field -> values an older build gave that this plan's own won over. */
  no?: Record<string, Record<string, string>>;
  /** The time given to an older build's edit ({@link STAMP}) -> the one its copies go on showing ("": none). */
  ed?: Record<string, string>;
}

interface Value {
  n: number;
  h: string;
  old: boolean;
}

/** The last of `list` (oldest first) that copy `n` or an earlier one brought. */
function lastUpTo<T extends { n: number }>(
  list: T[] | undefined,
  n: number,
): T | undefined {
  for (let k = (list?.length ?? 0) - 1; k >= 0; k--)
    if ((list?.[k] as T).n <= n) return list?.[k];
  return undefined;
}

export class OldLog {
  first = 0;
  last = 0;
  start: number | undefined;
  readonly hidden = new Set<string>();
  readonly records = new Set<string>();
  readonly refused = new Set<string>();
  readonly shown = new Map<string, string>();
  private readonly copies = new Map<string, number>();
  private readonly there = new Map<string, { n: number; is: boolean }[]>();
  private readonly values = new Map<string, Map<string, Value[]>>();
  private readonly made = new Map<string, Set<string>>();

  add(e: Entry): void {
    this.first ||= e.n;
    this.start ??= e.start;
    this.last = e.n;
    this.copies.set(e.b, e.n);
    for (const [id, fields] of Object.entries(e.set ?? {})) {
      if (!this.has(id)) this.mark(id, e.n, true);
      let v = this.values.get(id);
      if (v === undefined) {
        v = new Map();
        this.values.set(id, v);
      }
      const old = new Set(e.old?.[id] ?? []);
      for (const [f, h] of Object.entries(fields)) {
        const list = v.get(f) ?? [];
        list.push({ n: e.n, h, old: old.has(f) });
        v.set(f, list);
        if (f === "created" && h !== "-")
          this.made.set(h, (this.made.get(h) ?? new Set()).add(id));
      }
    }
    for (const id of e.del ?? []) this.mark(id, e.n, false);
    for (const id of e.hide ?? []) this.hidden.add(id);
    for (const c of e.c ?? []) this.records.add(c);
    for (const [k, was] of Object.entries(e.ed ?? {})) this.shown.set(k, was);
    for (const [id, fields] of Object.entries(e.no ?? {}))
      for (const [f, h] of Object.entries(fields))
        this.refused.add(`${id}\u0000${f}\u0000${h}`);
  }

  private mark(id: string, n: number, is: boolean): void {
    this.there.set(id, [...(this.there.get(id) ?? []), { n, is }]);
  }

  /** Every id a copy ever had. */
  ids(): IterableIterator<string> {
    return this.values.keys();
  }
  has(id: string, n = Number.POSITIVE_INFINITY): boolean {
    return lastUpTo(this.there.get(id), n)?.is ?? false;
  }
  value(
    id: string,
    f: string,
    n = Number.POSITIVE_INFINITY,
  ): Value | undefined {
    return lastUpTo(this.values.get(id)?.get(f), n);
  }
  ever(id: string, f: string, h: string): boolean {
    return (
      this.values
        .get(id)
        ?.get(f)
        ?.some((x) => x.h === h) ?? false
    );
  }
  /** How many values a field had, one after another; none counts as one that a later one follows. */
  times(id: string, f: string): number {
    const list = this.values.get(id)?.get(f) ?? [];
    const first = this.values.get(id)?.get("*")?.[0]?.n;
    return list.length + (list.length > 0 && list[0]?.n !== first ? 1 : 0);
  }
  fields(id: string): string[] {
    return [...(this.values.get(id)?.keys() ?? [])];
  }
  /** The ids a copy ever had an item under that was made at that moment (its hash). */
  madeAt(h: string): ReadonlySet<string> {
    return this.made.get(h) ?? new Set();
  }
  copy(b: string): number | undefined {
    return this.copies.get(b);
  }
}

/** What a file taken in adds to the next line of the log. */
type Notes = Pick<Taken, "taken" | "refused" | "hide" | "shown">;
const nothing = (): Notes => ({ taken: {}, refused: {}, hide: [], shown: {} });

const RECORD = (c: PlanConflict) => hashOf(conflictKey(c));

/** The entry that brings `log` up to `plan`, whose copy hashes to `b`; undefined when it holds all of it. */
function entryFor(
  log: OldLog,
  plan: SharedPlan,
  b: string,
  hide: string[],
  from: Notes,
): Entry | undefined {
  const e: Entry = { n: log.last + 1, b };
  const set: Record<string, Record<string, string>> = {};
  const note = (id: string, whole: string, created: unknown, all: Fields) => {
    const back = !log.has(id);
    if (!back && log.value(id, "*")?.h === whole) return;
    const fields: Record<string, string> = { "*": whole };
    const put = (f: string, v: unknown) => {
      const h = hashOf(v);
      if (back || (log.value(id, f)?.h ?? "-") !== h) fields[f] = h;
    };
    put("created", created);
    for (const [f, v] of all) put(f, v);
    for (const f of log.fields(id))
      if (f !== "*" && f !== "created" && !all.has(f)) put(f, undefined);
    set[id] = fields;
  };
  const is = new Set<string>([HEAD]);
  const head = headOf(plan);
  note(HEAD, hashOf([...head]), undefined, head);
  for (const i of plan.items) {
    is.add(i.id);
    note(i.id, wholeOf(i), i.created, fieldsOf(i));
  }
  if (Object.keys(set).length > 0) e.set = set;
  const del = [...log.ids()].filter((id) => log.has(id) && !is.has(id));
  if (del.length > 0) e.del = del;
  const old = Object.fromEntries(
    Object.entries(from.taken)
      .map(([id, f]) => [id, f.filter((x) => set[id]?.[x] !== undefined)])
      .filter(([, f]) => (f as string[]).length > 0),
  );
  if (Object.keys(old).length > 0) e.old = old;
  if (Object.keys(from.refused).length > 0) e.no = from.refused;
  if (Object.keys(from.shown).length > 0) e.ed = from.shown;
  if (hide.length > 0) e.hide = hide;
  const c = (plan.conflicts ?? [])
    .filter((x) => x.kind !== "seal" && x.kind !== "gone")
    .map(RECORD)
    .filter((k) => !log.records.has(k));
  if (c.length > 0) e.c = c;
  return Object.keys(e).length > 2 || log.copy(b) === undefined ? e : undefined;
}

/** A quick hash of a whole item: only one that differs is looked at field by field. */
const wholeOf = (i: PlanItem): string =>
  createHash("sha1").update(JSON.stringify(i)).digest("base64").slice(0, 12);

// ---------------------------------------------------------------------------
// The copy for older builds

/** The ids of `plan` that mean another item than they did in an earlier copy. */
function changedMeaning(log: OldLog, plan: SharedPlan): string[] {
  return plan.items
    .filter((i) => {
      if (i.created === undefined || log.hidden.has(i.id)) return false;
      const was = log.value(i.id, "created")?.h ?? "-";
      return was !== "-" && was !== hashOf(i.created);
    })
    .map((i) => i.id);
}

/** What names the time `at` that this build gave an older one's edit of `f` in `i`. */
const STAMP = (i: PlanItem, f: string, at: string) =>
  `${i.created ?? i.id}\u0000${f}\u0000${at}`;

/**
 * `plan` with the edit times older builds had, where this build gave a time to an edit of theirs. With the new one the
 * machine that made the edit would take its own text for changed here, and keep a Task it has just removed.
 */
function asTheyHadIt(
  plan: SharedPlan,
  shown: ReadonlyMap<string, string>,
): SharedPlan {
  if (shown.size === 0) return plan;
  return {
    ...plan,
    items: plan.items.map((i) => {
      let edited: Record<string, string> | undefined;
      for (const [f, at] of Object.entries(i.edited ?? {})) {
        const was = shown.get(STAMP(i, f, at));
        if (was === undefined) continue;
        edited ??= { ...i.edited };
        if (was === "") delete edited[f];
        else edited[f] = was;
      }
      if (edited === undefined) return i;
      const { edited: _e, ...rest } = i;
      return Object.keys(edited).length === 0
        ? rest
        : tidyKeys({ ...rest, edited });
    }),
  };
}

/** What an older build is shown of `plan`: all but the hidden ids and what hangs on them. */
export function viewFor(
  plan: SharedPlan,
  hidden: ReadonlySet<string>,
): SharedPlan {
  const conflicts = (plan.conflicts ?? []).filter(
    (c) => c.kind !== "seal" && c.kind !== "gone",
  );
  if (!plan.items.some((i) => hidden.has(i.id))) return { ...plan, conflicts };
  const out = new Set(hidden);
  for (let more = true; more; ) {
    more = false;
    for (const i of plan.items)
      if (
        !out.has(i.id) &&
        ((i.parent !== null && out.has(i.parent)) ||
          (i.hold !== undefined && out.has(i.hold.origin)))
      ) {
        out.add(i.id);
        more = true;
      }
  }
  const items = plan.items
    .filter((i) => !out.has(i.id))
    .map((i) =>
      i.after?.some((a) => out.has(a))
        ? { ...i, after: i.after.filter((a) => !out.has(a)) }
        : i,
    );
  return { ...plan, items, conflicts };
}

export function copyHash(p: SharedPlan): string {
  return hashOf(stripConflicts(p));
}

function markOf(b: string): PlanConflict {
  return {
    at: "2026-12-25T00:00:00.000Z",
    on: "",
    kind: "copy",
    id: "plan",
    other: b,
    line: "the copy of the plan for machines on an older FleetCommand; upgrade them; nothing to do",
    acknowledged: true,
  };
}

/** The marks of a copy an older build passed on: the copies it was made from. */
function marksOf(p: SharedPlan): string[] {
  return (p.conflicts ?? [])
    .filter((c) => c.kind === "copy" && typeof c.other === "string")
    .map((c) => String(c.other));
}

/** Whether `p` is a copy this build wrote and nobody changed. */
export function isCopy(p: SharedPlan): boolean {
  const m = marksOf(p);
  return m.length === 1 && m[0] === copyHash(p);
}

// ---------------------------------------------------------------------------
// What an older build changed

export interface Taken {
  plan: SharedPlan;
  changed: boolean;
  /** Item -> the fields taken from the older build. */
  taken: Record<string, string[]>;
  /** Item -> field -> the hash of a value the plan's own won over. */
  refused: Record<string, Record<string, string>>;
  /** Ids that mean another item in `file` than here. */
  hide: string[];
  /** The times given to edits of the older build ({@link Entry.ed}). */
  shown: Record<string, string>;
}

/** How long after the first start a file with no mark is taken for one that an older build was sending then. */
const ON_ITS_WAY_MS = 10 * 60_000;

const norm = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();

/** Whether two copies under one id are one item. */
function sameThing(a: PlanItem, b: PlanItem): boolean {
  if (a.level !== b.level) return false;
  if (a.created !== undefined && b.created !== undefined)
    return a.created === b.created || norm(a.title) === norm(b.title);
  return (
    (a.created === undefined && b.created === undefined) ||
    norm(a.title) === norm(b.title)
  );
}

/**
 * The shared plan `now` with what an older build changed in `file`, its copy of the old file. A value is a change
 * when none of the copies `file` was made from had it. Where the shared plan changed the same field since, the text
 * and the acceptance here win and the other is listed, except over a value that came from an older build itself:
 * then the later one wins. With no copy known, a value any copy ever had is old, and no gap is a removal.
 */
export function takeOld(
  now: SharedPlan,
  file: SharedPlan,
  log: OldLog,
  o: { now?: string } = {},
): Taken {
  const at = o.now ?? new Date().toISOString();
  const marks = marksOf(file);
  // No mark at all: just after the first start it was on its way already, made from the plan as it was then. Later on
  // nothing says how old it is.
  const from = (
    marks.length > 0
      ? marks.map((b) => log.copy(b))
      : log.start !== undefined && Date.parse(at) - log.start < ON_ITS_WAY_MS
        ? [1]
        : []
  ).filter((n): n is number => n !== undefined);
  const vague = marks.length === 0 || from.length === 0;
  const list: PlanConflict[] = [];
  const say = (c: Omit<PlanConflict, "at" | "on">) =>
    list.push({ at, on: OLDER, ...c });
  const taken: Taken["taken"] = {};
  const refused: Taken["refused"] = {};
  const shown: Taken["shown"] = {};
  /** `i` with those of `fields` it took from the older build's `w` marked as edited now: that build gives no time. */
  const stamped = (i: PlanItem, fields: string[], w: PlanItem | undefined) => {
    const out = markEdited(i, fields, at);
    for (const f of EDIT_FIELDS) {
      const its = w?.edited?.[f] ?? "";
      const time = out.edited?.[f];
      const had = i.edited?.[f] ?? "";
      // An earlier edit of that build has such a time already.
      const key = STAMP(i, f, had);
      if (
        fields.includes(f) &&
        time !== undefined &&
        (shown[key] ?? log.shown.get(key) ?? had) === its
      )
        shown[STAMP(out, f, time)] = its;
    }
    return out;
  };
  const items = new Map(now.items.map((i) => [i.id, i]));
  const byMade = new Map<string, PlanItem[]>();
  for (const i of now.items)
    if (i.created !== undefined)
      byMade.set(i.created, [...(byMade.get(i.created) ?? []), i]);
  const visible = new Set(viewFor(now, log.hidden).items.map((i) => i.id));
  const busy = new Set([
    ...items.keys(),
    ...file.items.map((i) => i.id),
    ...log.ids(),
  ]);

  /** The hashes the copies `file` was made from had, where they had this very item. */
  const basesOf = (id: string, f: string, created: string): string[] =>
    from
      .filter(
        (n) =>
          log.has(id, n) &&
          (id === HEAD || (log.value(id, "created", n)?.h ?? "-") === created),
      )
      .map((n) => log.value(id, f, n)?.h ?? "-");

  /** What becomes of one field: the value to take, or undefined to leave it. */
  const settle = (
    id: string,
    title: string,
    f: string,
    mine: unknown,
    its: unknown,
    created: string,
    /** `file` has the item under the id it had before it was moved: any value a copy had since is no change. */
    former = false,
  ): { value: unknown } | undefined => {
    const h = hashOf(mine);
    const w = hashOf(its);
    if (h === w) return undefined;
    const bases = basesOf(id, f, created);
    if (bases.includes(w)) return undefined;
    if (
      (vague || former || bases.length === 0) &&
      (w === "-" || log.ever(id, f, w))
    )
      return undefined;
    if (bases.includes(h)) return { value: its };
    const last = log.value(id, f);
    const fromOld = from.length > 0 && last?.h === h && last.old;
    if (f === "notes") {
      const have = (mine as unknown[] | undefined) ?? [];
      const more = ((its as unknown[] | undefined) ?? []).filter(
        (n) => !have.some((x) => stable(x) === stable(n)),
      );
      return more.length > 0 ? { value: [...have, ...more] } : undefined;
    }
    if (f === "accepted") {
      const a = mine as PlanItem["accepted"];
      const b = its as PlanItem["accepted"];
      if (b === undefined) return undefined;
      if (a === undefined || (from.length > 0 && b.at > a.at))
        return { value: its };
      if (from.length > 0) return undefined; // given before the one here
    }
    if (f === "hold") {
      const a = mine as PlanItem["hold"];
      const b = its as PlanItem["hold"];
      if (b === undefined) return undefined;
      if (a === undefined || HOLD_RANK[b.state] > HOLD_RANK[a.state])
        return { value: its };
      if (HOLD_RANK[b.state] < HOLD_RANK[a.state]) return undefined;
    }
    if (f === "status" && !fromOld && from.length > 0) {
      const a = (mine as PlanItem).status;
      const b = (its as PlanItem).status;
      if (a === b) return undefined;
      if (STATUS_RANK[b] > STATUS_RANK[a]) return { value: its };
    }
    if (log.refused.has(`${id}\u0000${f}\u0000${w}`)) return undefined;
    const name =
      { desc: "description", hold: "decision", accepted: "acceptance" }[f] ?? f;
    const word = (v: unknown) =>
      f === "status" ? String((v as PlanItem).status) : short(v);
    const kept = fromOld ? its : mine;
    const other = fromOld ? mine : its;
    say({
      kind: "field",
      id: id === HEAD ? "plan" : id,
      field: f,
      ...(kept === undefined ? {} : { kept }),
      ...(other === undefined ? {} : { other }),
      line: `${id === HEAD ? "the plan" : `${id} "${short(title)}"`}: its ${name} was changed here and on ${OLDER}; kept ${word(kept)}, not ${word(other)}`,
    });
    if (fromOld) return { value: its };
    refused[id] = { ...refused[id], [f]: w };
    return undefined;
  };

  // The plan's own keys.
  const head: Record<string, unknown> = { ...stripConflicts(now) };
  const mineHead = headOf(now);
  const itsHead = headOf(file);
  for (const f of new Set([...mineHead.keys(), ...itsHead.keys()])) {
    const v = settle(HEAD, "", f, mineHead.get(f), itsHead.get(f), "-");
    if (v === undefined || v.value === undefined) continue;
    head[f] = v.value;
    taken[HEAD] = [...(taken[HEAD] ?? []), f];
  }

  // Each item of the file, parents first: which item here it is, or a new one.
  const to = new Map<string, string>();
  const met = new Set<string>();
  const depth = (i: PlanItem) => i.id.split(".").length;
  const inOrder = [...file.items].sort((a, b) => depth(a) - depth(b));
  const matched: { w: PlanItem; id: string }[] = [];
  const fresh: PlanItem[] = [];
  for (const w of inOrder) {
    const under = items.get(w.id);
    // Another title is a new title only for an item the older build had: two machines can each make one under one id in
    // the same millisecond.
    const had =
      vague ||
      under === undefined ||
      norm(under.title) === norm(w.title) ||
      from.some((n) => log.has(w.id, n));
    let is =
      under !== undefined && had && sameThing(under, w) ? under : undefined;
    if (is === undefined && w.created !== undefined) {
      const same = (byMade.get(w.created) ?? []).filter(
        (i) => i.level === w.level,
      );
      is =
        same.find((i) => norm(i.title) === norm(w.title)) ??
        (same.length === 1 && !file.items.some((x) => x.id === same[0]?.id)
          ? same[0]
          : undefined);
    }
    if (is !== undefined) {
      to.set(w.id, is.id);
      met.add(is.id);
      matched.push({ w, id: is.id });
      continue;
    }
    fresh.push(w);
  }
  // An older build that removed a Task and gave its id to a new one merges the two by that id: what was changed in the
  // removed one meanwhile lands on the new one. That machine never saw the change, so the old Task stays, with it.
  const mixed = new Set<string>();
  const MIXES = ["desc", "accepted", "hold", "blocked_reason", "notes"];
  for (const [k, w] of fresh.entries()) {
    const under = items.get(w.id);
    if (under === undefined || !visible.has(w.id) || met.has(w.id)) continue;
    const its = w as unknown as Record<string, unknown>;
    const mine = under as unknown as Record<string, unknown>;
    const same = MIXES.filter(
      (f) =>
        its[f] !== undefined &&
        its[f] !== "" &&
        stable(its[f]) === stable(mine[f]) &&
        log.times(w.id, f === "blocked_reason" ? "status" : f) > 1,
    );
    if (same.length === 0) continue;
    mixed.add(w.id);
    // An acceptance, an answer or a block is never the new Task's own then. A text can be: it stays on both.
    const own = { ...its };
    for (const f of ["accepted", "hold", "blocked_reason"])
      if (same.includes(f)) delete own[f];
    if (same.includes("blocked_reason")) own.status = "backlog";
    fresh[k] = own as unknown as PlanItem;
  }
  for (const w of fresh) {
    const made = hashOf(w.created);
    const known =
      w.created === undefined
        ? log.ever(w.id, "title", hashOf(w.title)) && w.id
        : [...log.madeAt(made)].find(
            (id) => id === w.id || log.ever(id, "title", hashOf(w.title)),
          );
    let kept = "";
    if (known) {
      // It was here and was removed. An older build that changed it meanwhile did not know: it is kept and listed.
      const changed = [...fieldsOf(w)].some(
        ([f, v]) =>
          f !== "after" && f !== "edited" && !log.ever(known, f, hashOf(v)),
      );
      if (!changed) continue;
      kept = "removed here but changed on";
    }
    const parent =
      w.parent === null ? undefined : (to.get(w.parent) ?? w.parent);
    let id =
      parent !== undefined && w.id.startsWith(`${w.parent}.`)
        ? parent + w.id.slice((w.parent as string).length)
        : w.id;
    const free = known
      ? !items.has(id)
      : !items.has(id) && ![...log.ids()].includes(id);
    if (!free) {
      const was = id;
      id = freeIdBeside(id, busy);
      say({
        kind: "renumbered",
        id,
        kept: id,
        other: was,
        line: `${was} meant two things: "${short(items.get(was)?.title ?? "a Task that was removed")}" and "${short(w.title)}" (made on ${OLDER}); "${short(w.title)}" is now ${id}, with everything under it`,
      });
    }
    busy.add(id);
    to.set(w.id, id);
    met.add(id);
    items.set(id, { ...w, id, ...(parent === undefined ? {} : { parent }) });
    taken[id] = [...fieldsOf(w).keys()];
    if (kept !== "") {
      // Its texts of that build are newer than what was removed here.
      const texts = [...fieldsOf(w)]
        .filter(([f, v]) => !log.ever(known as string, f, hashOf(v)))
        .map(([f]) => f);
      items.set(id, stamped(items.get(id) as PlanItem, texts, w));
      say({
        kind: "removed",
        id,
        line: `${id} "${short(w.title)}": ${kept} ${OLDER}; kept`,
      });
      // A machine that still has it as it was must not take a step made on the older build for a loss.
      const is = fieldsOf(w);
      for (const f of GONE_FIELDS)
        if (hashOf(is.get(f)) !== (log.value(known as string, f)?.h ?? "-"))
          list.push({
            at,
            on: OLDER,
            kind: "gone",
            id,
            field: f,
            ...(w.created === undefined ? {} : { other: w.created }),
            line: `${id} "${short(w.title)}": its ${f} was changed on ${OLDER}`,
            acknowledged: true,
          });
    }
  }
  const map = (id: string) => to.get(id) ?? id;
  const mapped = (w: PlanItem): PlanItem => ({
    ...w,
    ...(w.after === undefined ? {} : { after: w.after.map(map) }),
    ...(w.hold === undefined
      ? {}
      : { hold: { ...w.hold, origin: map(w.hold.origin) } }),
  });
  for (const w of fresh) {
    const id = to.get(w.id);
    const i = id === undefined ? undefined : items.get(id);
    if (id === undefined || i === undefined) continue;
    const m = mapped(w);
    items.set(id, {
      ...i,
      ...(m.after === undefined ? {} : { after: m.after }),
      ...(m.hold === undefined ? {} : { hold: m.hold }),
    });
  }

  // The changed fields of the items both have.
  for (const { w, id } of matched) {
    const former = w.id !== id;
    const i = items.get(id) as PlanItem;
    const mine = fieldsOf(i);
    const its = fieldsOf(mapped(w));
    const created = hashOf(i.created);
    let out: Record<string, unknown> | undefined;
    const editedAt = (x: PlanItem, f: string) =>
      x.edited?.[f as EditField] ?? "";
    for (const f of new Set([...mine.keys(), ...its.keys()])) {
      let v = its.get(f);
      // The edit times go with the fields they are of, below. An older build keeps none, and never takes an order off.
      if (f === "edited" || (f === "order" && v === undefined)) continue;
      if (f === "authorized") {
        // The later press or take back stands, whatever any copy had (src/plan-merge.ts).
        const mark = laterMark(i.authorized, w.authorized);
        if (stable(mark) === stable(i.authorized)) continue;
        out ??= { ...i };
        out[f] = mark;
        taken[id] = [...(taken[id] ?? []), f];
        continue;
      }
      // A later edit made on this build, which the older one only passed on.
      if (
        (EDIT_FIELDS as readonly string[]).includes(f) &&
        editedAt(w, f) > editedAt(i, f)
      ) {
        out ??= { ...i };
        out[f] = v;
        out.edited = {
          ...(out.edited as PlanItem["edited"]),
          [f]: editedAt(w, f),
        };
        taken[id] = [...(taken[id] ?? []), f];
        continue;
      }
      if (f === "after") {
        // What the copy left out is no change of theirs.
        const gone = (i.after ?? []).filter((a) => !visible.has(a));
        const all = [...new Set([...((v as string[]) ?? []), ...gone])];
        if (stable([...all].sort()) === stable([...(i.after ?? [])].sort()))
          continue;
        v = gone.length > 0 ? all : v;
      }
      const s = settle(id, i.title, f, mine.get(f), v, created, former);
      if (s === undefined) continue;
      out ??= { ...i };
      if (f === "status") {
        for (const k of STATUS_PARTS) delete out[k];
        Object.assign(out, s.value);
      } else if (s.value === undefined) delete out[f];
      else out[f] = s.value;
      // An older build gives its edit no time, and without one the edit it replaced would win at the next merge.
      out = { ...stamped(out as unknown as PlanItem, [f], w) };
      taken[id] = [...(taken[id] ?? []), f];
    }
    if (out !== undefined) items.set(id, out as unknown as PlanItem);
  }

  // Two texts of its own that an older build settled the wrong way round: it kept what the plan here had from it
  // already, and only listed the newer one.
  const mineKeys = new Map(
    (now.conflicts ?? []).map((c) => [conflictKey(c), c]),
  );
  const acknowledged = new Set<string>();
  for (const c of file.conflicts ?? []) {
    if (c.kind === "seal" || c.kind === "gone" || c.kind === "copy") continue;
    const k = conflictKey(c);
    const mine = mineKeys.get(k);
    if (mine !== undefined) {
      if (c.acknowledged === true && mine.acknowledged !== true)
        acknowledged.add(k);
      continue;
    }
    if (log.records.has(RECORD(c))) continue; // listed before and cleared here
    const id = map(c.id);
    const i = items.get(id);
    const f = c.field;
    if (
      c.kind === "field" &&
      i !== undefined &&
      f !== undefined &&
      f !== "status" &&
      f !== "hold" &&
      f !== "accepted" &&
      c.other !== undefined
    ) {
      const has = hashOf(fieldsOf(i).get(f));
      const last = log.value(id, f);
      if (
        has === hashOf(c.kept) &&
        last?.h === has &&
        last.old &&
        !log.ever(id, f, hashOf(c.other))
      ) {
        const w = file.items.find((x) => x.id === c.id);
        items.set(id, stamped({ ...i, [f]: c.other } as PlanItem, [f], w));
        taken[id] = [...(taken[id] ?? []), f];
        list.push({ ...c, id, kept: c.other, other: c.kept });
        continue;
      }
    }
    list.push(c);
  }

  // An id that means another item there never comes back to it with this one's.
  const hide = [...to].filter(([a, b]) => a !== b).map(([a]) => a);

  // What it no longer has: a removal, when every copy it was made from had it and nothing here changed it since.
  const gone = new Set<string>();
  if (from.length > 0)
    for (const i of now.items) {
      if (met.has(i.id) || !visible.has(i.id)) continue;
      const made = hashOf(i.created);
      if (
        !from.every(
          (n) =>
            log.has(i.id, n) &&
            (log.value(i.id, "created", n)?.h ?? "-") === made,
        )
      )
        continue;
      const same = [...fieldsOf(i)].every(
        ([f, v]) =>
          // The status of what is above Tasks only follows them.
          (f === "status" && i.level !== "task" && i.level !== "item") ||
          from.some((n) => log.value(i.id, f, n)?.h === hashOf(v)),
      );
      if (same && !mixed.has(i.id)) gone.add(i.id);
      else
        say({
          kind: "removed",
          id: i.id,
          line: `${i.id} "${short(i.title)}": removed on ${OLDER} but changed here; kept`,
        });
    }
  for (let more = gone.size > 0; more; ) {
    more = false;
    for (const i of items.values()) {
      if (gone.has(i.id)) continue;
      for (const need of [i.parent, i.hold?.origin, ...(i.after ?? [])])
        if (need != null && gone.delete(need)) more = true;
    }
  }
  for (const id of gone) items.delete(id);
  // What an item taken in needs and this plan no longer has comes back with it.
  const theirs = new Map(file.items.map((i) => [i.id, i]));
  for (let more = true; more; ) {
    more = false;
    for (const i of [...items.values()])
      for (const need of [i.parent, i.hold?.origin])
        if (need != null && !items.has(need) && theirs.has(need)) {
          const p = theirs.get(need) as PlanItem;
          items.set(need, mapped(p));
          say({
            kind: "restored",
            id: need,
            line: `${need} "${short(p.title)}": removed here, but what ${OLDER} added needs it; brought back`,
          });
          more = true;
        }
  }
  for (const i of items.values())
    if (i.after?.some((a) => !items.has(a)))
      items.set(i.id, { ...i, after: i.after.filter((a) => items.has(a)) });

  const plan = { ...head, items: [...items.values()] } as SharedPlan;
  const before = new Map(now.items.map((i) => [i.id, i]));
  let conflicts = recordGone(
    now,
    plan,
    (now.conflicts ?? []).map((c) =>
      acknowledged.has(conflictKey(c)) ? { ...c, acknowledged: true } : c,
    ),
    { machine: OLDER, now: at },
  );
  // Those steps stand, and are said.
  const by = `by ${OLDER}, which keeps no record of it; taken as meant`;
  for (const id of gone)
    say({
      kind: "removed",
      id,
      line: `${id} "${short(before.get(id)?.title)}": removed ${by}`,
    });
  for (const [id, fields] of Object.entries(taken)) {
    const was = before.get(id);
    const is = items.get(id);
    if (was === undefined || is === undefined) continue;
    const name = `${id} "${short(was.title)}"`;
    const back = (field: string, what: string, kept: unknown, other: unknown) =>
      say({
        kind: "field",
        id,
        field,
        ...(kept === undefined ? {} : { kept }),
        other,
        line: `${name}: ${what} ${by}`,
      });
    if (
      fields.includes("status") &&
      (was.level === "task" || was.level === "item") &&
      STATUS_RANK[is.status] < STATUS_RANK[was.status]
    )
      back(
        "status",
        `set back from ${was.status} to ${is.status}`,
        is.status,
        was.status,
      );
    if (was.accepted !== undefined && is.accepted === undefined)
      back("accepted", "its acceptance was cleared", undefined, was.accepted);
    if (
      was.hold !== undefined &&
      (is.hold === undefined ||
        HOLD_RANK[is.hold.state] < HOLD_RANK[was.hold.state])
    )
      back("hold", "its decision was reopened", is.hold, was.hold);
  }
  const said = new Set(conflicts.map((c) => c.line));
  const more = list.filter((c) => !said.has(c.line));
  conflicts = [...conflicts.filter((c) => !isBack(c, items)), ...more];
  plan.conflicts = conflicts;
  const changed =
    more.length > 0 ||
    acknowledged.size > 0 ||
    Object.keys(taken).length > 0 ||
    gone.size > 0;
  return { plan, changed, taken, refused, hide, shown };
}

// ---------------------------------------------------------------------------
// The files

const dirOf = (root: string) => join(root, ".fleet", "ledger", "plan-old");
/** The old file as it was when this build first shared the plan under its new name. */
export function beforeV2Path(root: string): string {
  return join(root, ".fleet", "ledger", "plan.before-v2.json");
}

interface State {
  /** The old file as this build last put it there, and the shared plan it was made from. */
  copy?: string;
  from?: string;
  /** Copies moved aside a moment ago: a program that had one open may still be writing into it. */
  aside?: { file: string; key: string }[];
}

function keyOf(file: string): string | undefined {
  try {
    const s = statSync(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return undefined;
  }
}

function readText(file: string): string | undefined {
  try {
    return stripBom(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function readState(root: string): State {
  try {
    return JSON.parse(readFileSync(join(dirOf(root), "state.json"), "utf8"));
  } catch {
    return {};
  }
}

const logs = new Map<string, { key: string | undefined; log: OldLog }>();

/** A log longer than this starts again: what an older build made from an earlier copy then has no copy to go by. */
const LOG_LIMIT = 24_000_000;

function readLog(root: string): OldLog {
  const file = join(dirOf(root), "log.jsonl");
  const key = keyOf(file);
  const had = logs.get(root);
  if (had !== undefined && had.key === key) return had.log;
  const log = new OldLog();
  for (const l of (readText(file) ?? "").split("\n")) {
    if (l === "") continue;
    try {
      log.add(JSON.parse(l) as Entry);
    } catch {
      // a line a stopped program left half written
    }
  }
  logs.set(root, { key, log });
  return log;
}

function writeLog(root: string, log: OldLog, e: Entry): void {
  const file = join(dirOf(root), "log.jsonl");
  refuseRealWrite(file, REAL_PLAN);
  // A line of its own even after one that a stopped program left without its end.
  appendFileSync(file, `\n${JSON.stringify(e)}\n`);
  log.add(e);
  logs.set(root, { key: keyOf(file), log });
}

/** Whether an older build has written its file since, or it is not made from the shared plan as it is now. */
export function oldPending(root: string): boolean {
  if (!existsSync(join(root, ".fleet"))) return false;
  const old = keyOf(oldPlanPath(root));
  const plan = keyOf(sharedPlanPath(root));
  if (plan === undefined) return old !== undefined;
  const s = readState(root);
  return (
    s.copy !== old ||
    s.from !== plan ||
    (s.aside ?? []).some((a) => keyOf(a.file) !== a.key)
  );
}

const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What a file moved aside says. One still being written is given a second. */
function readAside(file: string): { plan?: SharedPlan; why?: string } {
  for (let i = 0; ; i++) {
    const text = readText(file);
    const plan = parseShared(text);
    if (plan !== undefined) return { plan };
    const why = planTextProblem(text) ?? "it is empty";
    if (i >= 20) return { why };
    pause(50);
  }
}

/**
 * The first start of this build in a checkout whose plan is shared under the old name: the old file becomes the
 * shared plan, once. A copy of it is kept. What this checkout last agreed on goes along, so nothing looks new.
 */
function moveIn(root: string): boolean {
  const text = readText(oldPlanPath(root));
  if (text === undefined || text.trim() === "") return false;
  const why = planTextProblem(text);
  const plan = parseShared(text);
  if (why !== undefined || plan === undefined) {
    noteUnreadable(root, {
      where: "here",
      file: oldPlanPath(root),
      why: why ?? "not a plan",
    });
    return false;
  }
  const ledger = join(root, ".fleet", "ledger");
  mkdirSync(ledger, { recursive: true });
  writeAtomic(beforeV2Path(root), text);
  for (const f of readdirSync(ledger)) {
    const m = /^plan\.(shared-base|home-base|pair-base-.+)\.json$/.exec(f);
    const v2 = m === null ? undefined : join(ledger, `plan.v2-${m[1]}.json`);
    if (v2 !== undefined && !existsSync(v2)) copyFileSync(join(ledger, f), v2);
  }
  // The first line of the log is the plan from before: what an older build made from it carries no mark.
  mkdirSync(dirOf(root), { recursive: true });
  const log = readLog(root);
  const e = entryFor(log, plan, copyHash(plan), [], nothing());
  if (e !== undefined) writeLog(root, log, { ...e, start: Date.now() });
  // As it is, with no seal of this build: what an older build took away in it has no record, and the next merge must
  // see that it was one (src/plan-merge.ts `recorded`).
  const listed = (plan.conflicts ?? []).filter((c) => c.kind !== "copy");
  writeAtomic(
    sharedPlanPath(root),
    listed.length === (plan.conflicts ?? []).length
      ? text
      : serializeShared(stripConflicts(plan), listed),
  );
  return true;
}

/**
 * Under the plan's lock: take what older builds wrote in the old file into the shared plan, and make the old file
 * from the shared plan again. "blocked": there is an old file, no shared plan yet, and it cannot be read.
 */
export function settleOld(root: string): "done" | "blocked" {
  if (!existsSync(join(root, ".fleet")) || !oldPending(root)) return "done";
  const old = oldPlanPath(root);
  const shared = sharedPlanPath(root);
  if (!existsSync(shared)) {
    if (!existsSync(old) || (readText(old) ?? "").trim() === "") return "done";
    if (!moveIn(root)) return "blocked";
  }
  try {
    settleFiles(root, old, shared);
    clearUnreadable(root, "old-copy");
  } catch (e) {
    // The shared plan is written; only the copy for older builds is late.
    noteUnreadable(root, {
      where: "old-copy",
      file: old,
      why: `the copy for machines on an older FleetCommand could not be brought up to date (${(e as Error).message})`,
    });
  }
  return "done";
}

function settleFiles(root: string, old: string, shared: string): void {
  const dir = dirOf(root);
  refuseRealWrite(dir, REAL_PLAN);
  mkdirSync(dir, { recursive: true });
  const state = readState(root);
  let aside = state.aside ?? [];
  const from = nothing();

  const take = (file: string): boolean => {
    const { plan: its, why } = readAside(file);
    if (its === undefined) {
      const kept = file.replace(/[^\\/]+$/, `unreadable-${randomUUID()}.json`);
      if (readText(file)?.trim()) {
        renameOver(file, kept);
        noteUnreadable(root, {
          where: "old-file",
          file: kept,
          why: why as string,
        });
      }
      return true;
    }
    if (isCopy(its)) return true;
    const text = readText(shared);
    const now = parseShared(text);
    if (now === undefined) return false; // the shared plan cannot be read: the file waits
    const log = readLog(root);
    const r = takeOld(now, its, log);
    for (const [id, f] of Object.entries(r.refused))
      from.refused[id] = { ...from.refused[id], ...f };
    from.hide.push(...r.hide);
    Object.assign(from.shown, r.shown);
    if (!r.changed) return true;
    const plain = stripConflicts(r.plan);
    const problems = validatePlan(plain);
    if (problems.length > 0) {
      noteUnreadable(root, {
        where: "old-file",
        file,
        why: `what it changes would make the plan invalid (${problems[0]})`,
      });
      renameOver(file, join(dir, `unreadable-${randomUUID()}.json`));
      return true;
    }
    for (const [id, f] of Object.entries(r.taken))
      from.taken[id] = [...new Set([...(from.taken[id] ?? []), ...f])];
    remember(root, text);
    const next = sealedText(root, plain, r.plan.conflicts);
    writeAtomic(shared, next);
    remember(root, next);
    note(root, from);
    return true;
  };
  const putAside = (file: string) => {
    const key = keyOf(file);
    if (key !== undefined)
      aside = [...aside.filter((a) => a.file !== file), { file, key }];
    for (const a of aside.slice(0, -3))
      try {
        unlinkSync(a.file);
      } catch {
        // gone
      }
    aside = aside.slice(-3);
  };

  for (let i = 0; i < 50; i++) {
    // What a stopped run left, and what was still being written when it was moved.
    for (const f of readdirSync(dir).filter((x) => x.startsWith("in-"))) {
      const file = join(dir, f);
      const known = aside.find((a) => a.file === file);
      if (known !== undefined && keyOf(file) === known.key) continue;
      if (!take(file)) return;
      putAside(file);
    }
    const made = keyOf(shared);
    const plan = parseShared(readText(shared));
    if (plan === undefined || made === undefined) return;
    const { text, hash } = note(root, from, plan);
    const there = keyOf(old);
    if (there !== undefined) {
      // Another checkout on this build made the same copy (it came with a pull): it stays, whoever wrote it.
      const is = readText(old);
      // Git stopped a merge in it: it waits until that is finished (src/plan-share.ts `finishUnmergedPlan`).
      if (is !== undefined && /^<{7} /m.test(is)) return;
      const its = there === state.copy ? undefined : parseShared(is);
      if (
        is === text ||
        (its !== undefined && isCopy(its) && marksOf(its)[0] === hash)
      ) {
        if (keyOf(old) !== there) continue;
        save(root, { copy: there, from: made, aside });
        return;
      }
      // Moved aside whatever it is by now, in one step, and looked at.
      const file = join(dir, `in-${randomUUID()}.json`);
      renameOver(old, file);
      if (keyOf(file) === state.copy) putAside(file);
      state.copy = undefined;
      continue;
    }
    const tmp = join(dir, `out-${process.pid}-${randomUUID()}`);
    mkdirSync(join(old, ".."), { recursive: true });
    refuseRealWrite(old, REAL_PLAN);
    writeFileSync(tmp, text);
    let copy = keyOf(tmp);
    try {
      // Only where no file is: one an older build wrote in between stays, and is taken next.
      try {
        linkSync(tmp, old);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        copyFileSync(tmp, old, constants.COPYFILE_EXCL); // a disk with no links
        copy = keyOf(old);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    } finally {
      unlinkSync(tmp);
    }
    state.copy = copy;
    save(root, { ...(copy ? { copy } : {}), from: made, aside });
    return;
  }
  throw new Error("an older FleetCommand kept writing it");
}

function save(root: string, s: State): void {
  writeAtomic(join(dirOf(root), "state.json"), JSON.stringify(s));
}

/**
 * The copy for older builds of a merged `plan` that is not this checkout's yet (a commit put on top of origin's), in
 * place of `there`, the copy that is there now. Undefined when an older build wrote `there`: it stays, and is taken in
 * by whoever checks it out. Under the plan's lock.
 */
export function copyFor(
  root: string,
  plan: SharedPlan,
  there: string | undefined,
): string | undefined {
  const its = parseShared(there);
  if (its === undefined || !isCopy(its)) return undefined;
  mkdirSync(dirOf(root), { recursive: true });
  return note(root, nothing(), plan).text;
}

/** Put the shared plan as it is now in the log, and give the copy made from it. */
function note(
  root: string,
  from: Notes,
  given?: SharedPlan,
): { text: string; hash: string } {
  const plan = given ?? parseShared(readText(sharedPlanPath(root)));
  if (plan === undefined) throw new Error("the shared plan cannot be read");
  let log = readLog(root);
  const file = join(dirOf(root), "log.jsonl");
  if (existsSync(file) && statSync(file).size > LOG_LIMIT) {
    renameOver(file, join(dirOf(root), "log.before.jsonl"));
    const was = log;
    logs.delete(root);
    log = readLog(root);
    log.last = was.last;
    for (const id of was.hidden) log.hidden.add(id);
    from.shown = { ...Object.fromEntries(was.shown), ...from.shown };
  }
  const hide = [
    ...new Set([...from.hide, ...changedMeaning(log, plan)]),
  ].filter((id) => !log.hidden.has(id));
  const hidden = new Set([...log.hidden, ...hide]);
  const shown = new Map([...log.shown, ...Object.entries(from.shown)]);
  const view = asTheyHadIt(viewFor(plan, hidden), shown);
  const hash = copyHash(view);
  const e = entryFor(
    log,
    plan,
    hash,
    log.first === 0 ? [...hidden] : hide,
    from,
  );
  if (e !== undefined) writeLog(root, log, e);
  from.taken = {};
  from.refused = {};
  from.hide = [];
  from.shown = {};
  const left = plan.items.length - view.items.length;
  const lines: PlanConflict[] =
    left === 0
      ? []
      : [
          {
            at: "2026-12-25T00:00:00.000Z",
            on: "",
            kind: "copy",
            id: "plan",
            line: `${left} item${left === 1 ? " is" : "s are"} not shown on machines with an older FleetCommand, because the id meant another one there; upgrade this machine to see ${left === 1 ? "it" : "them"}`,
          },
        ];
  return {
    hash,
    text: serializeShared(stripConflicts(view) as Plan, [
      ...(view.conflicts ?? []),
      ...lines,
      markOf(hash),
    ]),
  };
}
