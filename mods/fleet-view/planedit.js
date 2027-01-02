// Editing the plan from the two pages that show it (task P30.SS1.SH1.T62): the title, the details, the priority and the
// place of every epic, feature, sprint, task and work item. No gpui and no herdr import, so it loads in tests.
//
// A change is written by fleetctl alone (`plan set`, `plan move`). Until the copy of the plan a page draws has it, the page
// draws the change over that copy: `E.fields` holds each changed value beside the value it replaced, `E.orders` the new
// order of one parent's children beside the old one. A copy that still says the old value is an older copy and never puts
// it back; one that says the new value, or a third one, is newer and wins, and the change is dropped.

const E = (globalThis.__fvPlanEdits ??= { fields: new Map(), orders: new Map(), queues: new Map(), notes: new Map(), full: new Map(), last: new Map(), ver: 0 });
E.marks ??= new Map(); // the owner's authorizations given or taken back here (task P30.SS1.SH1.T109), as `fields`
E.said ??= new Map(); // what the Director answered to Start work NOW (task P33.SS1.SH2.T9): { at, started, words } by item

export const SORTS = [["mine", "My order"], ["priority", "Priority"]];
export const PRIORITY_IDS = ["urgent", "high", "normal", "low"];
const RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
/** How long a saved change is drawn over a copy that still has the old value. */
export const HOLD_MS = 15 * 60 * 1000;
/** A save not answered after this long is said not to have been (the window can drop a step without a word). */
export const SAVE_MS = 60000;

const str = (x) => (x == null ? "" : String(x));
const local = (fleet) => !fleet || fleet === "local";
const bump = () => { E.ver++; };
export const editVersion = () => E.ver;
/**
 * What a kept view of a plan stands on besides the plan: the changes made here and the sort. The minute is in it only while a
 * change is drawn over a copy, as HOLD_MS ends one: without that a plan of thousands of items was laid out anew every minute,
 * in a draw (task P30.SS1.SH1.T101).
 */
export const editSign = (sort, now = Date.now()) => `${E.ver}|${sort}|${E.fields.size || E.orders.size || E.marks.size || E.said.size ? Math.floor(now / 60000) : ""}`;
/** Whether a change made here to the plan `key` is still drawn over its copy. */
export const changesWait = (key) => [E.fields, E.orders, E.marks, E.said].some((m) => [...m.keys()].some((k) => k.startsWith(at(key, ""))));
export function resetEditsForTest() { for (const k of ["fields", "orders", "queues", "notes", "full", "last", "marks", "said"]) E[k].clear(); bump(); }

/**
 * Where a page's plan is written: { key, name, fleet, root }, or null when the page's tree is no plan of a project. `key`
 * is its machine and folder, the same on both pages and after a restart.
 */
export function planCtx(sd) {
  const root = sd?.path || sd?.root || sd?.repo || null;
  if (!root) return null;
  const fleet = local(sd.fleet) ? "local" : str(sd.fleet);
  return { key: `${fleet}|${str(root).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}`, name: str(sd.name), fleet, root: str(root) };
}
const at = (key, id) => `${key}\u0000${id}`;

// ------------------------------------------------------------ priority and order
/**
 * The priority an item shows and counts with (countedPriority of src/plan-order.ts): the most urgent of its own and those of
 * everything above it; of two alike, its own or the nearest. { value, from }: `from` the item above it comes from, or null.
 */
export function priorityOf(byId, item) {
  let best = null;
  for (let cur = item, hops = 0; cur && hops < 64; hops++) {
    if (RANK[cur.priority] != null && (!best || RANK[cur.priority] < RANK[best.value])) best = { value: cur.priority, from: cur === item ? null : cur };
    cur = cur.parent != null ? byId.get(cur.parent) : null;
  }
  return best ?? { value: "normal", from: null };
}
/**
 * A project's items, kept as they last were when its copy goes empty in this window: a plan's file that cannot be read gives
 * an empty copy, and an open item with an edit in it must not leave the screen for that. `gone` says it is the kept one.
 */
export function heldPlan(key, items) {
  if (!key) return { items, gone: false };
  if (items.length) { E.last.set(key, items); return { items, gone: false }; }
  const last = E.last.get(key);
  return last ? { items: last, gone: true } : { items, gone: false };
}
/** Refresh was pressed: what the plan says now is taken, also when that is nothing. */
export const forgetPlan = (key) => { E.last.delete(key); };
/** The lists kept of the plans that no page shows go (`shown`: the key of the one on screen; task P30.SS2.SH2.T9). Changes on their way and words typed stay. */
export const forgetPlans = (shown = null) => { for (const m of [E.last, E.full]) for (const k of [...m.keys()]) if (k !== shown) m.delete(k); };
export const GONE = "The plan reads as empty now: its file may be away. This is how it last was; an edit you are typing is kept.";

/** An id as a text that sorts by its numbers ("P2" before "P10"); this engine's localeCompare does not. */
export function idPlace(id) {
  const k = str(id);
  let p = PLACES.get(k);
  if (p === undefined) {
    if (PLACES.size > 20000) PLACES.clear();
    PLACES.set(k, p = k.replace(/\d+/g, (d) => d.padStart(7, "0")));
  }
  return p;
}
const PLACES = new Map(); // kept: a build asks for every row's several times, within the runtime's limit for one slice
/** Siblings in the owner's order, as src/plan-order.ts has them: by `order` (two alike by id), those without one after them, as the plan has them. */
export function inMyOrder(list) {
  if (list.length < 2) return list.slice();
  const n = (x) => (typeof x?.order === "number" && Number.isFinite(x.order) ? x.order : Infinity);
  if (!list.some((x) => n(x) !== Infinity)) return list.slice();
  return list.map((x, i) => [x, i]).sort(([a, i], [b, j]) => {
    if (n(a) !== n(b)) return n(a) - n(b);
    const p = idPlace(a.id), q = idPlace(b.id);
    return n(a) === Infinity || p === q ? i - j : p < q ? -1 : 1;
  }).map(([x]) => x);
}

// ------------------------------------------------------------ changes drawn over the copy
// `closed` is a Planet's switch for new Tasks (src/planet-closed.ts): the id of the Planet they go to, "" while it is open.
const FIELDS = ["title", "desc", "priority", "status", "closed"];
const valueOf = (row, name) => (name === "closed" ? row.detail?.closed_next : row[name]);
/** The longest title a save takes; more belongs in the details. */
export const TITLE_MAX = 200;
function fieldNow(o, name, row, now) {
  const f = o[name];
  if (!f) return undefined;
  const cur = valueOf(row, name);
  if (f.saved) {
    // A short row (a project's summary) says nothing of its details.
    const silent = row.desc === undefined && (name === "desc" || name === "closed") && cur === undefined;
    // A copy with an earlier change of ours is only behind: taken for a change from elsewhere, it undid the last one on the page
    // until the next reading (task P30.SS2.SH1.T11). Changed back, the value is also the one before it all, so it is held still.
    const past = f.past ?? [], back = past.length > 0 && str(f.value) === str(f.was);
    if (!silent && !back && str(cur) === str(f.value)) { delete o[name]; return undefined; }
    if ((!silent && str(cur) !== str(f.was) && !past.includes(str(cur))) || now - f.saved > HOLD_MS) { delete o[name]; return undefined; }
  }
  return f.value;
}
/** `item` with the changes made here that its copy does not have yet. */
export function edited(key, item, now = Date.now()) {
  if (E.marks.size) item = withMark(key, item, now);
  if (E.said.size) item = withAnswer(key, item, now);
  const o = E.fields.get(at(key, item.id));
  if (!o) return item;
  let out = item;
  for (const name of FIELDS) {
    const v = fieldNow(o, name, item, now);
    if (v === undefined || str(v) === str(valueOf(item, name))) continue;
    out = name === "closed" ? { ...out, detail: { ...out.detail, closed_next: v || undefined } } : { ...out, [name]: v };
  }
  if (!FIELDS.some((n) => o[n])) E.fields.delete(at(key, item.id));
  return out;
}
function withMark(key, item, now) {
  const k = at(key, item.id), m = E.marks.get(k);
  if (!m) return item;
  if (m.saved && (str(item.authorized?.at) !== m.was || now - m.saved > HOLD_MS)) { E.marks.delete(k); return item; }
  return { ...item, authorized: m.value };
}
/** How long the row of a Task started by Start work NOW says "Started". */
export const STARTED_MS = 60000;
// The Director's answer stands until the plan has a newer word of it, the Task runs, or the word to start is another one.
function withAnswer(key, item, now) {
  const k = at(key, item.id), a = item.authorized, said = E.said.get(k);
  if (!said) return item;
  if (!a?.at || a.off || now - said.at > HOLD_MS) { E.said.delete(k); return item; }
  if (said.started) return now - said.at < STARTED_MS && !["review", "done"].includes(item.status) ? { ...item, authorized: { ...a, said: "started" } } : item;
  return a.first && !(Date.parse(a.checked ?? "") > said.at) ? { ...item, authorized: { ...a, waits: said.words } } : item;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function ordered(key, parent, list, now) {
  const mine = inMyOrder(list);
  const o = E.orders.get(at(key, parent ?? ""));
  if (!o) return mine;
  const ids = mine.map((x) => x.id), known = new Set(ids);
  const want = o.ids.filter((id) => known.has(id)), was = o.was.filter((id) => known.has(id));
  const old = ids.filter((id) => want.includes(id));
  // The order an earlier move of ours made is a copy that is behind, as in fieldNow: "Move up" pressed twice sprang back by one.
  const behind = same(old, was) || o.past.some((l) => same(old, l.filter((id) => known.has(id))));
  if (o.saved && (!behind || now - o.saved > HOLD_MS)) { E.orders.delete(at(key, parent ?? "")); return mine; }
  const place = new Map(want.map((id, i) => [id, i]));
  return mine.map((x, i) => [x, place.get(x.id) ?? want.length + i]).sort((a, b) => a[1] - b[1]).map(([x]) => x);
}
/**
 * The plan as a page draws it: { items, byId, kids } with the changes made here and every parent's children (`kids`, by the
 * parent's id, "" for the epics) in the owner's order, or by priority: the one each row shows, the most urgent first, and
 * between equal ones as work is picked (pickPlaces), an item standing where the first Task under it does. `mine` is them in the owner's order whatever the sort, `placed` the items he put in order (what no one moved goes by its number, workPlaces).
 */
export function planView(key, items, sort = "mine", now = Date.now()) {
  const list = key == null || !(E.fields.size || E.marks.size || E.said.size) ? items : items.map((x) => edited(key, x, now));
  const byId = new Map(list.map((x) => [x.id, x]));
  const kids = new Map();
  for (const x of list) {
    const k = x.parent != null && byId.has(x.parent) ? x.parent : "";
    const l = kids.get(k);
    if (l) l.push(x); else kids.set(k, [x]);
  }
  const mine = new Map(), placed = new Set();
  for (const [k, l] of kids) {
    let s = key == null ? inMyOrder(l) : ordered(key, k, l, now);
    mine.set(k, s);
    // A move gives an order to the item and to those before it that had none (ordersFor of src/plan-order.ts).
    const moved = key == null ? null : E.orders.get(at(key, k))?.moved;
    let upto = -1;
    if (moved) s.forEach((x, i) => { if (moved.has(x.id)) upto = i; });
    s.forEach((x, i) => { if (i <= upto || (typeof x.order === "number" && Number.isFinite(x.order))) placed.add(x.id); });
    kids.set(k, s);
  }
  if (sort === "priority") {
    const place = pickPlaces({ byId, mine, placed }), first = new Map();
    // [rank, place]: a Task's own; else those of the first unfinished Task under the item; else its priority, after the Tasks alike.
    const of = function of(x) {
      if (first.has(x.id)) return first.get(x.id);
      let best = [RANK[priorityOf(byId, x).value], place.get(x.id) ?? Infinity];
      if (!isTask(x)) {
        const under = (mine.get(x.id) ?? []).filter((y) => y.level !== "item" && y.status !== "done").map(of).filter((r) => r[1] !== Infinity).sort((a, b) => a[1] - b[1]);
        if (under.length) best = under[0];
      }
      first.set(x.id, best);
      return best;
    };
    const shown = (x) => RANK[priorityOf(byId, x).value];
    for (const [k, l] of mine) {
      kids.set(k, l.map((x, i) => [x, of(x), i, shown(x)]).sort(([, a, i, p], [, b, j, q]) => p - q || a[0] - b[0] || (a[1] === b[1] ? i - j : a[1] - b[1])).map(([x]) => x));
    }
  }
  // In either sort, what is not done stands above what is done; inside each half the order chosen stays. `mine` is left alone:
  // work is picked, and a move is placed, by the owner's order.
  // A ticket closed by a split stands over the new ones it became while one of them is open (task P33.SS1.SH2.T9).
  for (const [k, l] of kids) if (l.some((x) => x.status === "done") && l.some((x) => x.status !== "done")) {
    const done = l.filter((x) => x.status === "done"), first = new Map(), stays = new Set();
    for (const x of done) {
      const into = splitInto(x), y = into.length ? l.find((z) => z.status !== "done" && into.includes(z.id)) : null;
      if (y) { stays.add(x.id); first.set(y.id, [...(first.get(y.id) ?? []), x]); }
    }
    kids.set(k, [...l.filter((x) => x.status !== "done").flatMap((x) => [...(first.get(x.id) ?? []), x]), ...done.filter((x) => !stays.has(x.id))]);
  }
  return { items: list, byId, kids, mine, placed };
}
const isTask = (x) => x.level === "task" || !x.level;
/** The tickets a ticket was split into and closed for (`task split`), by the reason it was closed with; none for any other. */
export function splitInto(x) {
  const m = /^split into (.+)$/.exec(x.withdrawn?.why ?? "");
  return m ? m[1].split(/,\s*/) : [];
}
/**
 * Each Task's place as work is picked among equally urgent ones (workOrder of src/plan-order.ts): what the owner put in
 * order first, from the epic down, then the rest by number. A Map of id to place; `v` is a planView.
 */
export function workPlaces(v) {
  const num = (x) => (typeof x.ref === "number" ? x.ref : Number.MAX_SAFE_INTEGER);
  const byRef = (lists) => {
    // One Task each, a Ship's own: a plain sort gives the same, where taking the first of hundreds each time does not fit a slice.
    if (lists.every((l) => l.length < 2)) {
      return lists.flat().sort((a, b) => {
        if (num(a) !== num(b)) return num(a) - num(b);
        const p = idPlace(a.id), q = idPlace(b.id);
        return p < q ? -1 : p > q ? 1 : 0;
      });
    }
    // The list whose next Task comes first, each time; of two alike the earlier list. A heap finds it: a plan half read has hundreds
    // of lists, and going through them all for each Task took longer than one draw may (task P30.SS1.SH1.T98).
    const heap = [], out = [];
    const less = (p, q) => (p.num !== q.num ? p.num < q.num : p.id !== q.id ? p.id < q.id : p.i < q.i);
    const head = (h) => { h.num = num(h.list[h.n]); h.id = idPlace(h.list[h.n].id); return h; };
    const sink = (at) => {
      for (;;) {
        const l = 2 * at + 1, r = l + 1;
        let m = at;
        if (l < heap.length && less(heap[l], heap[m])) m = l;
        if (r < heap.length && less(heap[r], heap[m])) m = r;
        if (m === at) return;
        [heap[at], heap[m]] = [heap[m], heap[at]];
        at = m;
      }
    };
    lists.forEach((list, i) => { if (list.length) heap.push(head({ list, i, n: 0 })); });
    for (let at = (heap.length >> 1) - 1; at >= 0; at--) sink(at);
    while (heap.length) {
      const h = heap[0];
      out.push(h.list[h.n++]);
      if (h.n < h.list.length) head(h);
      else { const last = heap.pop(); if (heap.length) heap[0] = last; }
      sink(0);
    }
    return out;
  };
  const under = function under(k) {
    const all = v.mine.get(k) ?? [], tasks = (x) => (isTask(x) ? [x] : under(x.id));
    return [...all.filter((x) => v.placed.has(x.id)).flatMap(tasks), ...byRef(all.filter((x) => !v.placed.has(x.id)).map(tasks))];
  };
  return new Map(under("").map((x, i) => [x.id, i]));
}
/**
 * The one order every page shows Tasks in, the Director's (pickOrder of src/plan-order.ts): the priority that counts, then the
 * owner's order, then the number. A Map of id to place; `v` is a planView.
 */
export function pickPlaces(v) {
  const work = [...workPlaces(v).keys()];
  const rank = new Map(work.map((id) => [id, RANK[priorityOf(v.byId, v.byId.get(id)).value]]));
  return new Map(work.map((id, i) => [id, i]).sort((a, b) => rank.get(a[0]) - rank.get(b[0]) || a[1] - b[1]).map(([id], i) => [id, i]));
}
/** A model of planmodel.js (buildPlanModel) with the changes made here, in the chosen order. */
export function withEdits(model, key, sort) {
  const v = planView(key, model.items, sort);
  const children = new Map([...v.kids].map(([k, l]) => [k === "" ? null : k, l]));
  return { ...model, items: v.items, byId: v.byId, children, mine: v.mine, placed: v.placed, place: undefined };
}

// ------------------------------------------------------------ the owner's authorization (task P30.SS1.SH1.T109)
/** A Task still to start: no decision, no REA task (the Director starts none), not done and not at work. */
const toStart = (x) => x.level === "task" && !isDecision(x) && x.kind !== "rea" && !["doing", "review", "done"].includes(x.status);
const isAuthorized = (x) => Boolean(x.authorized?.at) && !x.authorized.off;
function tasksIn(view, item) {
  if (item.level === "task") return [item];
  if (item.level === "item") { const up = view.byId.get(item.parent); return up ? tasksIn(view, up) : []; } // it stands for its Task
  return (view.kids.get(item.id) ?? []).flatMap((x) => tasksIn(view, x));
}
/**
 * The Tasks a press on Start work covers: the item, the Task of a work item that is not done, or every one inside it, that is
 * to start and not authorized yet.
 */
export const startable = (view, item) => (item.level === "item" && item.status === "done" ? [] : tasksIn(view, item).filter((x) => toStart(x) && !isAuthorized(x)));
/** The Tasks Start work NOW covers: those of Start work, and those authorized already that no agent has started on. */
export const startableNow = (view, item) => (item.level === "item" ? [] : tasksIn(view, item).filter((x) => toStart(x) && !authOf(view, x)?.started));
/** The Tasks Activate covers (`fleetctl task activate`, task P33.SS1.SH2.T4): those still to start that are in Backlog. */
export const activatable = (view, item) => (item.level === "item" ? [] : tasksIn(view, item).filter((x) => toStart(x) && x.status === "backlog" && x.hold == null && !x.held));
// The latest press of Start work NOW goes first (byPress of src/director.ts); of an earlier one it is not said.
const PRESSED = new WeakMap();
function lastPress(view) {
  if (!view.items) return "";
  if (!PRESSED.has(view.items)) PRESSED.set(view.items, view.items.reduce((m, x) => (isAuthorized(x) && x.authorized.first && toStart(x) && x.authorized.at > m ? x.authorized.at : m), ""));
  return PRESSED.get(view.items);
}
/** With no word from the Director for this long, a Task is not said to be starting. */
export const DIRECTOR_MS = 5 * 60 * 1000;
/**
 * How an authorized Task stands: { at, state, words, started }, or null for one that is not authorized, waits for the owner's
 * look or is done. A Task before it is named at once; the other reasons are the Director's, which looks once a minute.
 */
export function authOf(view, x, now = Date.now()) {
  if (x.level !== "task" || !isAuthorized(x) || x.status === "review" || x.status === "done") return null;
  const a = x.authorized, now1 = a.first === true, line = now1 && a.at >= lastPress(view) ? "First in line. " : "";
  const of = (state, words, started = false) => ({ at: a.at, state, words: state === "waiting" && !started ? line + words : words, started, ...(now1 ? { now: true } : {}) });
  if (a.said === "started") return of("working", "Started", true);
  if (x.status === "doing") return of("working", "Working", true);
  if (x.status === "blocked" && str(x.started) > a.at) return of("waiting", "Blocked", true);
  const first = (Array.isArray(x.after) ? x.after : []).map((id) => view.byId.get(id)).filter((y) => y && y.status !== "done");
  if (first.length && x.status !== "blocked") return of("waiting", `Waits for ${first.map((y) => (y.title ? `${y.id} "${y.title}"` : y.id)).join(" and ")}`);
  if (a.waits) return of("waiting", `Waits for ${a.waits}`);
  const heard = Math.max(Date.parse(a.at) || 0, Date.parse(a.checked ?? "") || 0);
  return now - heard > DIRECTOR_MS ? of("waiting", "Waits for the Director, which has not started it yet") : of("starting", "Starting");
}
/** The authorized Tasks of an item: [{ task, ...authOf }]. */
export const authorizedIn = (view, item) => tasksIn(view, item).map((task) => ({ task, ...authOf(view, task) })).filter((x) => x.state);

// ------------------------------------------------------------ moving a row
/** Where `id` goes for "up", "down" or "top" among its siblings' ids: { ids, how: ["--above", id] | ... }, or null when it is there. */
export function stepMove(ids, id, way) {
  const i = ids.indexOf(id);
  if (i < 0) return null;
  if (way === "top") return i === 0 ? null : { ids: [id, ...ids.filter((x) => x !== id)], how: ["--top"] };
  const j = way === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= ids.length) return null;
  const out = ids.slice();
  out[i] = ids[j];
  out[j] = id;
  return { ids: out, how: [way === "up" ? "--above" : "--below", ids[j]] };
}
/** `id` put at place `slot` (0 to ids.length, counted with it still in the list), or null when that is where it is. */
export function slotMove(ids, id, slot) {
  const i = ids.indexOf(id);
  if (i < 0 || slot == null || slot === i || slot === i + 1) return null;
  const rest = ids.filter((x) => x !== id);
  const to = slot > i ? slot - 1 : slot;
  const out = [...rest.slice(0, to), id, ...rest.slice(to)];
  return { ids: out, how: to < rest.length ? ["--above", rest[to]] : ["--below", rest[rest.length - 1]] };
}
/**
 * Where a dragged row would land: { slot, line }. `rows` are the rows drawn ({ id, parent }, top to bottom), `y` the
 * pointer in row heights from the first row's top. A sibling's open branch belongs to it: the row lands before or after
 * the whole of it. `line` is the row the line is drawn above.
 */
export function dropAt(rows, id, y) {
  const me = rows.findIndex((r) => r.id === id);
  if (me < 0) return null;
  const parent = rows[me].parent ?? null;
  const starts = rows.map((r, i) => i).filter((i) => (rows[i].parent ?? null) === parent);
  let end = starts[starts.length - 1] + 1;
  const depth = rows[me].depth ?? 0;
  while (end < rows.length && (rows[end].depth ?? 0) > depth) end++;
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s], to = s + 1 < starts.length ? starts[s + 1] : end;
    if (y < (from + to) / 2) return { slot: s, line: from };
  }
  return { slot: starts.length, line: end };
}

// ------------------------------------------------------------ writing
/** A priority of "" is taken off (`none`): the item then shows its parent's. */
export const setCall = (ctx, id, changes) => ["plan", "set", str(id), ...FIELDS.filter((n) => changes[n] !== undefined).flatMap((n) => [`--${n}`, n === "priority" || n === "closed" ? str(changes[n]) || "none" : str(changes[n])]), "--root", ctx.root];
export const moveCall = (ctx, id, how) => ["plan", "move", str(id), ...how.map(String), "--root", ctx.root];

/** Why a change was not saved, in plain words. `where` names the machine that holds the plan ("" for this one). */
export function whyNot(err, where = "") {
  const e = str(err).replace(/\s+/g, " ").trim().replace(/^(error: )?fleetctl( plan)?( set| move)?: /i, "");
  const there = where || "this computer";
  if (/waiting for the ledger lock/i.test(e)) return "another change to the plan is being written. Try again in a moment.";
  if (/did not answer within|timed? ?out|took longer/i.test(e)) return `${there} did not answer in time. It may have been saved all the same: look again in a moment.`;
  if (/unreachable|cannot (be )?reach|could not reach|offline|not connected|no route|connection (refused|closed|reset)|ssh:|unavailable|no (such )?machine/i.test(e)) return `${there} cannot be reached now.`;
  if (/no item|not in the plan|unknown item|no such item/i.test(e)) return "it is no longer in the plan.";
  if (/is not a valid plan/i.test(e)) return `the plan on ${there} is damaged and cannot be read. Nothing in it was changed.`;
  if (/no plan in this repository|not (inside )?a git repository|not a folder|is not commissioned|ENOENT|no such file or directory|cannot find the path/i.test(e)) return `the plan cannot be found on ${there}.`;
  if (/\bENOSPC\b/.test(e)) return `the disk of ${there} is full.`;
  if (/\b(EISDIR|EACCES|EPERM|EBUSY|EIO|EROFS)\b/.test(e)) return `the plan's file on ${there} cannot be read or written now.`;
  if (/unknown (verb|command|option)|usage: fleetctl|belong(s)? to tasks only/i.test(e)) return `fleetctl on ${there} is too old for this. Upgrade it, then save again.`;
  const opt = /--(title|desc|priority|status)\b/.exec(e)?.[1];
  if (opt) return `fleetctl on ${there} did not accept the ${opt === "desc" ? "details" : opt}.`;
  if (/cannot start|could not run fleetctl|not found/i.test(e)) return `fleetctl could not be started on ${there}.`;
  return e ? `${e.slice(0, 240)}${/[.!?]$/.test(e) ? "" : "."}` : "fleetctl gave no reason.";
}

/** One change to a project's plan at a time, in the order they were made. */
function inTurn(key, work) {
  holdRuntime(+1); // an update waits for it (modreg.js viewsOf)
  const run = (E.queues.get(key) ?? Promise.resolve()).then(work).finally(() => holdRuntime(-1));
  E.queues.set(key, run.catch(() => {}));
  return run;
}

/** What the last save of an item came to: { state: "saving" | "saved" | "failed", at, why, what }, or null. */
export function saveNote(key, id, now = Date.now()) {
  const n = E.notes.get(at(key, id));
  if (n?.state === "saving" && now - n.at > SAVE_MS + 5000) return { ...n, state: "failed", why: "no answer came. It may have been saved all the same: look again in a moment." };
  return n ?? null;
}
function note(key, id, n) { E.notes.set(at(key, id), { at: Date.now(), ...n }); bump(); }

/**
 * Changes an item's title, details or priority. The page shows the change at once; `send(argv)` runs fleetctl on the
 * plan's machine and resolves to { ok, err }. Resolves to null once it is saved, else to why it is not, and the page is
 * back to what the plan holds.
 */
export async function saveFields(ctx, item, changes, send, { where = "", redraw = () => {} } = {}) {
  const k = at(ctx.key, item.id);
  const names = FIELDS.filter((n) => changes[n] !== undefined);
  const mine = {};
  const o = E.fields.get(k) ?? {};
  E.fields.set(k, o);
  // What the plan's copy says now: a second change before the first is in the copy still replaces the copy's value.
  for (const n of names) o[n] = mine[n] = { value: changes[n], was: o[n] ? o[n].was : valueOf(item, n), past: o[n] ? [...(o[n].past ?? []), str(o[n].value)] : [], before: o[n] ?? null, saved: 0 };
  note(ctx.key, item.id, { state: "saving", what: names });
  redraw();
  const r = await inTurn(ctx.key, () => send(setCall(ctx, item.id, changes))).catch((e) => ({ ok: false, err: str(e?.message ?? e) }));
  const now = E.fields.get(k) ?? {};
  for (const n of names) {
    if (r.ok) mine[n].saved = Date.now();
    else if (now[n] === mine[n]) { if (mine[n].before?.saved) now[n] = mine[n].before; else delete now[n]; }
  }
  const why = r.ok ? null : whyNot(r.err, where);
  note(ctx.key, item.id, r.ok ? { state: "saved", what: names } : { state: "failed", what: names, why });
  redraw();
  return why;
}

/**
 * Activates `item`: one command puts `tasks`, the Backlog Tasks it is or holds, in To do in one save. Shown at once, as
 * saveFields. Resolves as saveFields does.
 */
export async function saveActivate(ctx, item, tasks, send, { where = "", redraw = () => {} } = {}) {
  const mine = tasks.map((x) => {
    const k = at(ctx.key, x.id), o = E.fields.get(k) ?? {}, had = o.status;
    E.fields.set(k, o);
    o.status = { value: "todo", was: had ? had.was : x.status, past: had ? [...(had.past ?? []), str(had.value)] : [], before: had ?? null, saved: 0 };
    return [o, o.status];
  });
  note(ctx.key, item.id, { state: "saving", what: ["status"] });
  redraw();
  const r = await inTurn(ctx.key, () => send(["task", "activate", str(item.id), "--root", ctx.root])).catch((e) => ({ ok: false, err: str(e?.message ?? e) }));
  for (const [o, m] of mine) {
    if (r.ok) m.saved = Date.now();
    else if (o.status === m) { if (m.before?.saved) o.status = m.before; else delete o.status; }
  }
  const why = r.ok ? null : whyNot(r.err, where);
  note(ctx.key, item.id, why ? { state: "failed", what: ["status"], why } : { state: "saved", what: ["status"] });
  redraw();
  return why;
}

/**
 * Authorizes `tasks`, the ones inside `item` that are to start (`on`), or takes that back. Shown at once, as saveFields; what
 * is saved needs no word of its own, since the panel then says the authorization itself.
 */
export async function saveAuthorized(ctx, item, tasks, on, send, { where = "", redraw = () => {}, now = false, written = null } = {}) {
  const value = { at: new Date().toISOString(), ...(on ? {} : { off: true }), ...(on && now ? { first: true } : {}) };
  for (const x of tasks) E.said.delete(at(ctx.key, x.id));
  const mine = tasks.map((x) => {
    const k = at(ctx.key, x.id), before = E.marks.get(k) ?? null;
    const m = { value, was: before ? before.was : str(x.authorized?.at), before, saved: 0 };
    E.marks.set(k, m);
    return [k, m];
  });
  note(ctx.key, item.id, { state: "saving", what: ["authorized"] });
  redraw();
  let r;
  const sent = () => send(["task", "authorize", str(item.id), ...(on ? (now ? ["--now"] : []) : ["--off"]), "--root", ctx.root]).catch((e) => ({ ok: false, err: str(e?.message ?? e) }));
  if (on && now) {
    // The command writes the press first and then waits for the Director, a minute where an agent starts: the plan's next change
    // waits for the press only (`written`).
    let run;
    await inTurn(ctx.key, () => { run = sent(); return Promise.race([run, ...(written ? [written(value.at).then(() => { E.notes.delete(at(ctx.key, item.id)); bump(); redraw(); })] : [])]); });
    r = await run;
    if (r.ok) for (const [id, a] of nowAnswers(r.out)) {
      // Taken back, or pressed again, while the Director looked: this answer is of the press before.
      const k = at(ctx.key, id);
      if (mine.some(([q, m]) => q === k && (!E.marks.has(k) || E.marks.get(k) === m))) E.said.set(k, { at: Date.now(), ...a });
    }
  } else r = await inTurn(ctx.key, sent);
  for (const [k, m] of mine) {
    if (r.ok) m.saved = Date.now();
    else if (E.marks.get(k) === m) { if (m.before?.saved) E.marks.set(k, m.before); else E.marks.delete(k); }
  }
  const why = r.ok ? null : whyNot(r.err, where);
  if (why) note(ctx.key, item.id, { state: "failed", what: ["authorized"], why });
  else { E.notes.delete(at(ctx.key, item.id)); bump(); }
  redraw();
  return why;
}

/** What `task authorize --now` said of each Task: [id, { started, words }]. */
export function nowAnswers(out) {
  const all = [];
  for (const l of str(out).split(/\r?\n/)) {
    const m = /^(\S+) ".*": (started|its start is under way|first in line: waits for)(?: (.*))?$/.exec(l.trim());
    if (m) all.push([m[1], { started: !m[2].startsWith("first"), words: m[3] ?? "" }]);
  }
  return all;
}

/** Puts an item elsewhere among its siblings (`move` from stepMove or slotMove; `was` their ids as they stood). */
export async function saveOrder(ctx, item, move, was, send, { where = "", redraw = () => {} } = {}) {
  const k = at(ctx.key, item.parent ?? "");
  const before = E.orders.get(k) ?? null;
  const mine = { ids: move.ids, was: before ? before.was : was, past: before ? [...before.past, before.ids] : [], saved: 0, moved: new Set([...(before?.moved ?? []), item.id]) };
  E.orders.set(k, mine);
  note(ctx.key, item.id, { state: "saving", what: ["order"] });
  redraw();
  const r = await inTurn(ctx.key, () => send(moveCall(ctx, item.id, move.how))).catch((e) => ({ ok: false, err: str(e?.message ?? e) }));
  if (r.ok) mine.saved = Date.now();
  else if (E.orders.get(k) === mine) { if (before?.saved) E.orders.set(k, before); else E.orders.delete(k); }
  const why = r.ok ? null : whyNot(r.err, where);
  note(ctx.key, item.id, r.ok ? { state: "saved", what: ["order"] } : { state: "failed", what: ["order"], why });
  redraw();
  return why;
}

// ------------------------------------------------------------ the whole plan, where a page has only its short rows
// A project a page does not show in full comes as short rows (src/livestore-summary.ts): no details, no work items. The
// plan file itself is then read, once a minute at most and after each save.
export const FULL_MS = 60000;
/** Whether a page's rows are short ones: a real plan's item always has its details, empty or not. */
export const isShort = (items) => items.length > 0 && items.some((x) => x.desc === undefined);
/** What is known of the whole plan: { items, err, loading, at }. */
export const fullPlan = (key) => E.full.get(key) ?? null;
/** Reads it when it is due (`force`: now). `read()` resolves to { items } or { err }. */
export async function readFull(key, read, { force = false, now = Date.now } = {}) {
  const f = E.full.get(key) ?? { items: null, err: null, loading: 0, at: 0 };
  E.full.set(key, f);
  if ((f.loading && now() - f.loading < SAVE_MS) || (!force && now() - f.at < FULL_MS)) return false;
  f.loading = now();
  let r;
  try { r = await read(); } catch (e) { r = { err: str(e?.message ?? e) }; }
  f.loading = 0;
  f.at = now();
  f.err = r.items ? null : str(r.err) || "it could not be read";
  // A list of its own, so no kept view goes stale by it: a new version here had every plan laid out anew in the next draw (T101).
  if (r.items) f.items = r.items;
  return true;
}

// ------------------------------------------------------------ an edit being typed
/** The key an unsaved edit is kept under (drafts.js): the same after a restart. */
export const draftKey = (key, id) => `plan-edit|${key}|${id}`;
export function packDraft(d) { return JSON.stringify({ title: str(d.title), desc: str(d.desc), priority: d.priority ?? null, base: d.base }); }
export function unpackDraft(text) {
  if (!text) return null; // most rows: a parse that throws, twice a row, took a third of the Plan page's draw (task P30.SS1.SH1.T98)
  try {
    const d = JSON.parse(text);
    return d && typeof d.title === "string" && typeof d.desc === "string" && d.base ? d : null;
  } catch { return null; }
}
/** What of a draft differs from what the item said when the edit began: the only fields a save sends. */
export function changesOf(d) {
  const out = {};
  if (d.title.trim() !== str(d.base.title)) out.title = d.title.trim();
  if (d.desc !== str(d.base.desc)) out.desc = d.desc;
  if (str(d.priority) !== str(d.base.priority)) out.priority = str(d.priority);
  return out;
}
/**
 * Whether every field typed in a draft already reads that way in the plan: the save went through and the window closed before
 * the kept words were let go. A field `item` says nothing of is not known to.
 */
export function savedAlready(d, item) {
  const c = Object.entries(changesOf(d));
  return c.length > 0 && c.every(([n, v]) => item[n] !== undefined && str(item[n]) === v);
}
/**
 * The fields typed in a draft that someone else changed since the edit began: [{ name, theirs }]. `item` is what the plan says
 * now; a field it says nothing of (a short row's details) or that already reads as typed is none.
 */
export function clashesOf(d, item) {
  return Object.keys(changesOf(d)).filter((n) => item[n] !== undefined && str(item[n]) !== str(d.base[n]) && str(item[n]) !== str(changesOf(d)[n])).map((name) => ({ name, theirs: str(item[name]) }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planedit.js";
import { holdRuntime, registerMod } from "./modreg.js";
import { isDecision } from "./counts.js";
registerMod("planedit", SELF_MOD);
