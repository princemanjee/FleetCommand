// The rules of the dialog that splits a Planet, a Space Station or a Ship (task P33.SS1.SH2.T6): the list of steps with its Undo and
// Redo, where a dragged thing lands, what changed in the plan meanwhile, and the file for `fleetctl plan regroup`
// (src/plan-regroup.ts, whose head describes it). No gpui and no herdr import, so it loads in tests; planetsplit.js draws it.
//
// A draft is only its steps: what the dialog shows is the plan as it was read with the steps done to it (lay), so taking a step
// back is leaving it out, and a plan read again gets the same steps. test/planet-split-model.test.ts holds what is shown
// against the plan the real command saves.
import { inMyOrder, TITLE_MAX } from "./planedit.js";
import { isDecision } from "./counts.js";
import { isCounted, plural } from "./planmodel.js";
import { listed, statusWord } from "./ticketsplitmodel.js";

const LEVELS = ["epic", "feature", "sprint", "task"];
const at = (x) => LEVELS.indexOf(x.level);
const str = (x) => (x == null ? "" : String(x));
/** What each level is called, unless the plan has names of its own. */
export const NAMES = { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "ticket" };
const a = (name) => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
const big = (s) => s[0].toUpperCase() + s.slice(1);

// ------------------------------------------------------------ the draft
/**
 * `id` is what was split. `cols`: the columns, left to right. A step: { n, do: "add", title }, { n, do: "name", id, title } or
 * { n, do: "move", ids, to, at }, `at` one of "in", "above" and "below". `was`: how each moved thing, and each place it was to go
 * to, stood when it was dragged.
 */
export const newDraft = (id) => ({ id, cols: [id], n: 0, steps: [], undone: [], was: {} });
export const isEmpty = (d) => !d.steps.length;
/** The key it is kept under (drafts.js): the same after a restart. */
export const splitKey = (key, id) => `planet-split|${key}|${id}`;
export const pack = (d) => JSON.stringify({ ...d, undone: [] });
export function unpack(text) {
  try {
    const d = JSON.parse(text);
    return d?.id && Array.isArray(d.cols) && Array.isArray(d.steps) && d.steps.length && d.was ? { ...d, undone: [] } : null;
  } catch { return null; }
}
function step(d, s) { d.steps.push({ n: ++d.n, ...s }); d.undone = []; return d.steps[d.steps.length - 1]; }
/** A new Planet (a Space Station or a Ship, where the dialog is one's) after the others; gives the key it has until it is saved. */
export function addColumn(d, title) {
  const key = `new-${step(d, { do: "add", title: title.trim() }).n}`;
  d.cols.push(key);
  return key;
}
export const rename = (d, id, title) => { step(d, { do: "name", id, title: title.trim() }); };
export const titleProblem = (title) => (!title.trim() ? "It needs a title" : title.trim().length > TITLE_MAX ? `It has ${title.trim().length} characters; ${TITLE_MAX} is the most` : "");
export const undo = (d) => { if (d.steps.length) d.undone.push(d.steps.pop()); };
export const redo = (d) => { if (d.undone.length) d.steps.push(d.undone.pop()); };
export const undoAll = (d) => { while (d.steps.length) undo(d); };

// ------------------------------------------------------------ the plan with the steps done
const KIDS = new WeakMap(); // each list of items as it was read, sorted out once
function sorted(items) {
  let k = KIDS.get(items);
  if (!k) {
    k = { byId: new Map(), kids: new Map(), place: new Map() };
    items.forEach((x, i) => { k.byId.set(x.id, x); k.place.set(x.id, i); });
    for (const x of items) if (x.level !== "item") k.kids.set(x.parent ?? "", [...(k.kids.get(x.parent ?? "") ?? []), x.id]);
    KIDS.set(items, k);
  }
  return k;
}
/** { base, byId, root, made: the new things, placed: those put at a place by hand }; what a step can no longer do is left out. */
export function lay(items, d, names = {}) {
  const base = sorted(items);
  const s = { base, byId: new Map(base.byId), kids: new Map(base.kids), place: new Map(base.place), root: base.byId.get(d.id), made: new Map(), placed: new Set(), names: { ...NAMES, ...names } };
  if (!s.root) return s;
  for (const x of d.steps) {
    if (x.do === "add") make(s, `new-${x.n}`, s.root.level, s.root.parent ?? null, x.title, true);
    else if (x.do === "name" && s.made.has(x.id)) s.byId.set(x.id, { ...s.byId.get(x.id), title: x.title });
    else if (x.do === "move") {
      // A draft kept from before may name a decision: it moves with its ticket only.
      const ids = x.ids.filter((id) => s.byId.has(id) && !isDecision(s.byId.get(id)));
      if (ids.length && !refusal(s, ids, x.to, x.at)) moveAll(s, x.n, ids, x.to, x.at);
    }
  }
  return s;
}
function make(s, id, level, parent, title, added = false) {
  s.place.set(id, s.place.size);
  s.made.set(id, { added });
  s.byId.set(id, { id, level, parent, title, status: "backlog" });
  s.kids.set(parent ?? "", [...(s.kids.get(parent ?? "") ?? []), id]);
  return id;
}
/** What stands under `id`, in the owner's order. A decision is on the Decisions page, so it is none of it; `put` takes it along. */
export const kidsOf = (s, id) => inMyOrder((s.kids.get(id ?? "") ?? []).map((x) => s.byId.get(x)).filter((x) => !isDecision(x)));
/** The item and what it stands in, from itself up. */
function chain(byId, id) {
  const out = [];
  for (let x = byId.get(id); x && out.length < 9; x = x.parent != null ? byId.get(x.parent) : null) out.push(x);
  return out;
}
const planetOf = (byId, id) => chain(byId, id).find((x) => x.level === "epic")?.id;
const under = (s, id) => [id, ...(s.kids.get(id) ?? []).flatMap((x) => under(s, x))];

/** The Planet a closed one sends its new Tasks to, the first open one on the way; "" while it is open. */
export function closedTo(s, id) {
  const next = (x) => str(s.byId.get(x)?.detail?.closed_next);
  let to = next(id);
  for (const seen = new Set([id]); to && next(to) && !seen.has(to); ) { seen.add(to); to = next(to); }
  return to;
}
export const closedWords = (s, id) => { const to = s.byId.get(id)?.level === "epic" ? closedTo(s, id) : ""; return to ? `closed for new Tasks: they go to ${to}` : ""; };

// ------------------------------------------------------------ where a thing lands
const THERE = "It is there already";
/** Whether `x` stands in `to`, at any depth. */
const isIn = (s, x, to) => chain(s.byId, x.id).slice(1).some((y) => y.id === to);
/** Those of `ids` that are not in another of them: that one takes them along. */
const heads = (s, ids) => ids.filter((id) => !chain(s.byId, id).slice(1).some((x) => ids.includes(x.id)));
/** Why `ids` may not land at `to`, in words; "" when they may. */
export function refusal(s, ids, to, how) {
  const target = s.byId.get(to), list = heads(s, ids).map((id) => s.byId.get(id));
  if (!target || !list.length || list.some((x) => !x)) return "It is no longer in the plan";
  const wrong = list.find((x) => (how === "in" ? at(x) <= at(target) : at(x) !== at(target)));
  if (wrong) return at(wrong) ? `${big(a(s.names[wrong.level]))} goes into ${a(s.names[LEVELS[at(wrong) - 1]])}` : "It stays where it is";
  if (how === "in" ? list.every((x) => isIn(s, x, to)) : standsThere(s, list, target, how)) return THERE;
  const planet = planetOf(s.byId, to), closed = planet && closedWords(s, planet);
  if (closed && list.some((x) => under(s, x.id).some((id) => (s.base.byId.has(id) || id === x.id) && planetOf(s.base.byId, id) !== planet))) return `${planet} is ${closed}`;
  return "";
}
function standsThere(s, list, target, how) {
  if (list.some((x) => x.id === target.id)) return true;
  if (list.some((x) => (x.parent ?? null) !== (target.parent ?? null))) return false;
  const now = kidsOf(s, target.parent).map((x) => x.id), ids = list.map((x) => x.id), then = now.filter((id) => !ids.includes(id));
  then.splice(then.indexOf(target.id) + (how === "below" ? 1 : 0), 0, ...ids);
  return then.every((id, i) => id === now[i]);
}
const MOVED = "Moved from ";
/** The one of `level` in `parent` with this title, made if it is not there; `from` is what it stands for. */
function same(s, n, level, title, parent, from) {
  const want = title.slice(0, TITLE_MAX).trim(), low = want.toLowerCase();
  return kidsOf(s, parent).find((x) => x.level === level && str(x.title).trim().toLowerCase() === low)?.id ?? make(s, `new-${n}|${from}`, level, parent, want);
}
function moveAll(s, n, ids, to, how) {
  const target = s.byId.get(to);
  let beside = to;
  for (const id of heads(s, ids)) {
    const x = s.byId.get(id), [, up, above] = chain(s.byId, id);
    if (how !== "in") {
      if (id === beside) continue;
      put(s, id, target.parent ?? null, { [how]: beside });
      if (how === "below") beside = id; // several keep their order
      continue;
    }
    if (isIn(s, x, to)) continue;
    let parent = to;
    if (x.level === "task" && target.level === "epic") parent = same(s, n, "sprint", up.title, same(s, n, "feature", above.title, to, above.id), up.id);
    else if (x.level === "task" && target.level === "feature") parent = same(s, n, "sprint", up.title.startsWith(MOVED) ? up.title : MOVED + up.title, to, up.id);
    else if (x.level === "sprint" && target.level === "epic") parent = same(s, n, "feature", up.title, to, up.id);
    put(s, id, parent, null);
  }
  // What the dialog made itself is not kept for its own sake; what is in the plan stays, empty or not.
  for (const level of ["sprint", "feature"]) for (const [id, m] of s.made) if (!m.added && s.byId.get(id).level === level && !s.kids.get(id)?.length) take(s, id);
}
function take(s, id) {
  const k = s.byId.get(id).parent ?? "";
  s.kids.set(k, s.kids.get(k).filter((x) => x !== id));
  s.byId.delete(id);
  s.made.delete(id);
  s.placed.delete(id);
}
const STEP = 1000;
function put(s, id, parent, beside) {
  const x = s.byId.get(id), from = x.parent ?? null;
  if (parent !== from) {
    // A decision stands beside its ticket and goes with it, as in the save.
    const goes = [id, ...(s.kids.get(from ?? "") ?? []).filter((y) => s.byId.get(y).hold?.origin === id)];
    s.kids.set(from ?? "", s.kids.get(from ?? "").filter((y) => !goes.includes(y)));
    // With no place of their own they stand as the plan has them, after those the owner put in order.
    s.kids.set(parent ?? "", [...(s.kids.get(parent ?? "") ?? []), ...goes].sort((p, q) => s.place.get(p) - s.place.get(q)));
    for (const y of goes) { const { order: _gone, ...rest } = s.byId.get(y); s.byId.set(y, { ...rest, parent }); s.placed.delete(y); }
  }
  // A thing that is not in the plan yet cannot be given a place in it.
  if (!beside || s.made.has(id)) return;
  const row = kidsOf(s, parent).filter((y) => y.id !== id), i = beside.above ? row.findIndex((y) => y.id === beside.above) : row.findIndex((y) => y.id === beside.below) + 1;
  row.splice(i, 0, s.byId.get(id));
  // Those up to it, and all that had an order, are numbered; the others stay after them.
  let last = i;
  row.forEach((y, k) => { if (typeof y.order === "number") last = Math.max(last, k); });
  row.slice(0, last + 1).forEach((y, k) => { s.byId.set(y.id, { ...y, order: (k + 1) * STEP }); });
  s.placed.add(id);
}
/** One step: `ids`, in the order they are shown, go to `to`. The caller has asked `refusal`. */
export function addMove(d, s, ids, to, how) {
  const go = heads(s, ids);
  for (const id of [...go, to]) {
    const x = s.base.byId.get(id);
    if (x) d.was[id] ??= wasOf(x);
  }
  step(d, { do: "move", ids: go, to, at: how });
}

/** How much of a row's height at its top and at its foot stands for before and after it. */
const EDGE = 0.25;
/**
 * What is under the pointer while `ids` are dragged over column `col`: { to, at, why, row, line }. `rows` are those drawn, `y` the
 * pointer in rows from the first one's top; `row` is the one lit (null for the whole column), `line` where they would stand.
 */
export function dropAt(s, ids, rows, col, y) {
  const i = Math.floor(y), r = y < 0 ? null : rows[i], first = s.byId.get(heads(s, ids)[0]);
  if (!r || !first) return { to: col, at: "in", why: refusal(s, ids, col, "in"), row: null, line: null };
  const part = y - i, how = r.item.level !== first.level ? "in" : part < EDGE ? "above" : part > 1 - EDGE ? "below" : "in";
  let line = how === "above" ? i : how === "below" ? i + 1 : null;
  if (how === "below") while (line < rows.length && rows[line].depth > r.depth) line++;
  return { to: r.item.id, at: how, why: refusal(s, ids, r.item.id, how), row: how === "in" ? i : null, line };
}

// ------------------------------------------------------------ what is shown
/** The columns that are there now: a new one whose step was taken back is not. */
export const columns = (s, d) => d.cols.filter((id) => s.byId.has(id));
/** Those that can be brought in as a column: of the same level, in the same parent, with none yet. */
export const others = (s, d) => kidsOf(s, s.root?.parent).filter((x) => x.level === s.root.level && !s.made.has(x.id) && !d.cols.includes(x.id));
/** Whether a column was brought in and nothing went in or out of it, so that it can be taken away again. */
export const isIdle = (s, d, id) => {
  if (id === d.id || s.made.has(id)) return false;
  return !d.steps.some((x) => x.do === "move" && [x.to, ...x.ids].some((y) => y === id || chain(s.byId, y).some((z) => z.id === id) || chain(s.base.byId, y).some((z) => z.id === id)));
};
/** The rows of a column: { item, depth, n: how many stand in it, open }. What is done stands under what is not. */
export function rowsOf(s, col, folded, depth = 0) {
  const kids = kidsOf(s, col), done = (x) => x.status === "done";
  return [...kids.filter((x) => !done(x)), ...kids.filter(done)].flatMap((item) => {
    const n = kidsOf(s, item.id).length, open = item.level !== "task" && n > 0 && !folded.has(item.id);
    return [{ item, depth, n, open }, ...(open ? rowsOf(s, item.id, folded, depth + 1) : [])];
  });
}
const count = (s, level, n) => `${n} ${plural(s.names[level], n)}`;
/** What is in it, without itself; the tickets as the Plan page counts them. */
const countedIn = (s, id) => under(s, id).slice(1).map((x) => s.byId.get(x)).filter((x) => x.level !== "item" && (x.level !== "task" || isCounted(x)));
const doneIn = (list) => list.filter((x) => x.level === "task" && x.status === "done").length;
/** { done, total } of the tickets in it. */
export function doneOf(s, id) {
  const tickets = countedIn(s, id).filter((x) => x.level === "task");
  return { done: doneIn(tickets), total: tickets.length };
}
/** "3 Space Stations · 7 Ships · 42 tickets (19 done)", of what is in it. */
export function headWords(s, id) {
  const all = countedIn(s, id), done = doneIn(all);
  return LEVELS.map((l) => [l, all.filter((x) => x.level === l).length]).filter(([, n]) => n).map(([l, n]) => count(s, l, n) + (l === "task" && done ? ` (${done} done)` : "")).join(" · ") || "empty";
}
/** What Save would do: { moved, added }. A decision goes with its ticket, here and in the save: it is no change of its own. */
export function changesIn(s) {
  const other = (x) => { const was = s.base.byId.get(x.id); return was && (was.parent ?? null) !== (x.parent ?? null); };
  const moved = [...s.byId.values()].filter((x) => x.level !== "item" && !isDecision(x) && (other(x) || s.placed.has(x.id)));
  return { moved, added: [...s.made].filter(([, m]) => m.added).map(([id]) => s.byId.get(id)) };
}
const some = (s, items) => listed([...LEVELS].reverse().map((l) => [l, items.filter((x) => x.level === l).length]).filter(([, n]) => n).map(([l, n]) => count(s, l, n)));
/** "3 changes not saved: 2 tickets and 1 Ship, with 1 new Planet"; "" with none. A new Planet alone is a change too. */
export function changeWords(s) {
  const { moved, added } = changesIn(s), n = moved.length || added.length, fresh = added.length ? `${added.length} new ${plural(s.names[s.root.level], added.length)}` : "";
  return n ? `${n} ${n === 1 ? "change" : "changes"} not saved: ${moved.length ? some(s, moved) : ""}${moved.length && fresh ? ", with " : ""}${fresh}` : "";
}
/** What was saved; `r` is the command's answer. */
export function savedWords(s, r) {
  const { moved, added } = changesIn(s), id = (x) => r?.made?.find((y) => y.key === x.id)?.id;
  const fresh = added.length ? [`${added.length} new ${plural(s.names[s.root.level], added.length)}${added.every(id) ? ` (${added.map(id).join(", ")})` : ""}`] : [];
  return `${listed([...[...LEVELS].reverse().map((l) => [l, moved.filter((x) => x.level === l).length]).filter(([, n]) => n).map(([l, n]) => count(s, l, n)), ...fresh])}`;
}
/** Whether it, or what it stands in, is somewhere else than in the plan. */
export const isMoved = (s, id) => s.placed.has(id) || (s.base.byId.has(id) && (s.base.byId.get(id).parent ?? null) !== (s.byId.get(id)?.parent ?? null));
/** That a moved ticket starts by the word given on what it now stands in (spreadGo of src/plan-store.ts); "" when it does not. */
export function willStart(s, id) {
  const x = s.byId.get(id);
  if (!x || x.level !== "task" || x.authorized !== undefined || x.hold || x.kind === "rea" || ["doing", "review", "done"].includes(x.status)) return "";
  const up = chain(s.byId, id), by = up.filter((y) => y.go).reduce((p, y) => (!p || y.go.at > p.go.at ? y : p), null);
  return by && !by.go.off && up.some((y) => isMoved(s, y.id)) ? `Will start: ${by.id} is authorized` : "";
}
/** Whom the agents of moved tickets answer to from then on. `agents`: the Tasks an agent works on; `captains`: the Ships with one. */
export function captainWords(s, agents, captains) {
  const ship = (byId, id) => chain(byId, id).find((x) => x.level === "sprint");
  return changesIn(s).moved.filter((x) => x.level === "task" && agents.has(x.id)).flatMap(({ id }) => {
    const to = ship(s.byId, id), from = ship(s.base.byId, id);
    if (to?.id === from?.id) return [];
    return captains.has(to?.id) ? [`The agent of ${id} answers to the Captain of ${to.id} from now on.`] : captains.has(from?.id) ? [`The agent of ${id} no longer answers to the Captain of ${from.id}.`] : [];
  });
}

// ------------------------------------------------------------ the save
/** The file for `fleetctl plan regroup`: what is new, the outer first, then each move. */
export function fileOf(s) {
  const level = (x) => at(s.byId.get(x));
  const fresh = [...s.made.keys()].sort((p, q) => level(p) - level(q) || s.place.get(p) - s.place.get(q)).map((key) => {
    const x = s.byId.get(key);
    return { key, level: x.level, title: x.title, ...(x.parent == null ? {} : { parent: x.parent }) };
  });
  const { moved } = changesIn(s), move = (x, place) => {
    const was = s.base.byId.get(x.id);
    return { id: x.id, to: x.parent ?? null, was: { parent: was.parent ?? null, ...(x.level === "task" ? { status: was.status } : {}) }, ...(place ? { place } : {}) };
  };
  // Where one was put at a place, all that came in beside it are given theirs, one after the other, once everything is in.
  const rows = new Set([...s.placed].map((id) => s.byId.get(id).parent ?? ""));
  const loose = moved.filter((x) => !rows.has(x.parent ?? "")), set = [...rows].flatMap((k) => {
    const row = kidsOf(s, k);
    return row.map((x, i) => (moved.includes(x) ? move(x, i ? { below: row[i - 1].id } : { top: true }) : null)).filter(Boolean);
  });
  return { new: fresh, moves: [...loose.map((x) => move(x)), ...set] };
}

// ------------------------------------------------------------ a plan that changed meanwhile
const wasOf = (x) => ({ parent: x.parent ?? null, status: str(x.status), title: str(x.title) });
/** What the steps name that is not as it was when they were made: a Map of its id to how it changed. */
export function stale(d, items) {
  const { byId } = sorted(items), out = new Map();
  for (const s of d.steps) if (s.do === "move") for (const id of [...s.ids, s.to]) {
    const was = d.was[id], x = byId.get(id);
    if (!was || out.has(id)) continue;
    const now = x && wasOf(x), dragged = d.steps.some((y) => y.do === "move" && y.ids.includes(id));
    const why = !x ? "it is no longer in the plan"
      : now.parent !== was.parent ? `it was moved: it is in ${now.parent ?? "nothing"} now, and was in ${was.parent ?? "nothing"}`
      : !dragged ? "" // a place to go to only has to be where it was
      : x.level === "task" && now.status !== was.status ? `it is ${statusWord(now.status)} now, and was ${statusWord(was.status)}`
      : now.title !== was.title ? "its title is another" : "";
    if (why) out.set(id, why);
  }
  return out;
}
/** Takes what changed out of the steps, so that the others stand on the plan as it is now. */
export function dropStale(d, items) {
  const gone = stale(d, items), { byId } = sorted(items);
  d.steps = d.steps.map((s) => (s.do === "move" ? { ...s, ids: s.ids.filter((id) => !gone.has(id)) } : s)).filter((s) => s.do !== "move" || (s.ids.length && !gone.has(s.to)));
  d.undone = [];
  for (const id of Object.keys(d.was)) if (byId.has(id)) d.was[id] = wasOf(byId.get(id)); else delete d.was[id];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planetsplitmodel.js";
import { registerMod } from "./modreg.js";
registerMod("planetsplitmodel", SELF_MOD);
