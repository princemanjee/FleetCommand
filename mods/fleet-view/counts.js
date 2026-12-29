// One way of counting, shared by every screen (no gpui import, so it loads in tests on every platform).
// Open tasks, "Needs you", blocked / in review and agents were each filtered separately in the sidebar,
// the project overview and the dashboard, so the same fleet showed different numbers. Task ids are dotted
// strings such as P1.SS1.SH1.T1 with a separate numeric `ref`, never numbers.

export const isPlanet = (x) => x?.kind === "epic" || x?.level === "epic";
// A decision kept in the plan (its item carries `hold`, or `held` in the live values) is no Task: 630 of them made the
// Plan page say 1389 Tasks where there were 762 (task P30.SS1.SH1.T27).
// A Task (id ending .T7) that carries an answered hold is still a Task: 464 of them were left out of Plan, Epics and Artifacts
// (694 where the Tasks board said 1,158; task P30.SS2.SH3.T1). A decision's own id ends .D<n>.
export const isDecision = (x) => (x?.hold != null || Boolean(x?.held)) && !((x?.hold?.state ?? x?.held) !== "open" && /\.T\d+$/.test(String(x?.id ?? "")));
/** Degraded: a machine with a reason, or one whose row says so. The one rule for every page (task P30.SS2.SH3.T1). */
export const isDegraded = (reason, health) => Boolean(reason) || health === "Degraded";
/** The decisions' part of "Needs you" (shared "mp.decisions"): undefined while it is old, or failed with none found. */
export const decisionsPart = (d) => (d?.old || (d?.failed && !d.n) ? undefined : d?.n);
/** The Bugs header: one being fixed is not said to be open. */
export function bugsSummary(rows) {
  const of = (state) => rows.filter((b) => b.state === state).length;
  const fixing = of("fixing");
  return `${of("open")} open${fixing ? `, ${fixing} being fixed` : ""} · ${rows.length} reported`;
}
// A question that a level below the owner holds, what an agent could not establish (`fleetctl report unknown`) among them,
// is in no count of what waits on the owner (task P29.SS2.SH1.T1), by the Decisions page's own rule. Read from a hold, from a
// plan item that carries one, or from the item's `tasks` value.
export const heldBelow = (x, now = Date.now()) => {
  const h = x?.hold ?? x;
  const path = Array.isArray(h?.path) ? h.path : [];
  return Boolean(h?.with) && !waitsOnMe({ ...h, since: h.since ?? path[path.length - 1]?.at ?? h.asked }, now);
};
/**
 * What a Task that has not started waits for, from its own plan's items (task P30.SS2.SH4.T6: it said only "waiting"):
 * { question, holder } an open question about it, `holder` null when the owner is to answer; { after: [ids] } the Tasks it comes
 * after that are not done; null when nothing holds it. A blocked Task is not here: `waitsOnOwner` says whether it is the owner's.
 */
const WAITS = new WeakMap();
export function taskWaits(item, items, now = Date.now()) {
  if (!item || !Array.isArray(items)) return null;
  let x = WAITS.get(items);
  if (!x || x.n !== items.length) {
    x = { n: items.length, status: new Map(), asks: new Map() };
    for (const i of items) {
      if (!i) continue;
      x.status.set(String(i.id), i);
      if (i.hold?.state !== "open") continue;
      const of = i.hold.origin ?? i.hold.gates?.id ?? /^(.+)\.D\d+$/.exec(String(i.id))?.[1];
      if (of != null && !x.asks.has(String(of))) x.asks.set(String(of), i);
    }
    WAITS.set(items, x);
  }
  const q = x.asks.get(String(item.id));
  if (q?.hold?.state === "open") return { question: String(q.id), holder: heldBelow(q, now) ? q.hold : null };
  // One that is not in the list is not known, so it is not said to be waited for.
  const after = (Array.isArray(item.after) ? item.after : []).map(String).filter((id) => x.status.has(id) && x.status.get(id).status !== "done");
  return after.length ? { after } : null;
}
/**
 * THE rule of what in a plan waits on the owner, for every page, count and notice (task P30.SS2.SH4.T6): an open question held for
 * the owner, or a blocked Task about outside work, such as a release (task P10.SS1.SH1.T74), that no open question is about.
 * Not any other blocked Task, a finished one, or a question a level below holds. `items`: its plan; the Decisions page leaves it
 * out, because it finds the question about a Task itself, in more ways (`coveringDecision`).
 */
export function waitsOnOwner(item, items = null, now = Date.now()) {
  if (!item) return false;
  if (item.hold) return item.hold.state === "open" && !heldBelow(item, now);
  return item.status === "blocked" && !isPlanet(item) && !routedTask(item) && !taskWaits(item, items, now)?.question;
}
/**
 * Whether a finished Task may be put before the owner: its proof (`task.proof_*`, see livestore-keys) was made or held.
 * One with no proof, or one refused, waits for the First Mate, and so does one whose proof is not read yet.
 */
export const provedForOwner = (proof) => proof?.state === "made" || proof?.state === "held";
// A Task closed because it was a second ticket for the same work is not work done, so no "done" count holds it.
export const isClosedDuplicate = (x) => x?.status === "done" && /^Closed as a word-for-word duplicate\b/i.test(String(x?.accepted?.words ?? ""));
// The Tasks of a plan: its Planets are counted on their own.
export const tasksOnly = (tasks) => (Array.isArray(tasks) ? tasks : []).filter((x) => x && !isPlanet(x) && !isDecision(x));

let TALLY = new WeakMap();
/** A Task in one of the lists changed in place, as the task panel does before the plan says so (lib.js dropTaskCache). */
export const dropTally = () => { TALLY = new WeakMap(); BOARD = new WeakMap(); };
// What a project's Tasks tab draws from its plan, worked out once for each list of Tasks and each filter: sorted and counted anew
// at every draw, 2,000 Tasks took 16 ms of it (task P30.SS1.SH1.T101). The page's load asks for it ahead of the draw.
let BOARD = new WeakMap();
let boardSorts = 0;
/** How often the columns were sorted so far (test/p30-t101-draws.test.ts). */
export const boardWork = () => boardSorts;
const isEpicTask = (x) => x?.kind === "epic";
const BOARD_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
/** As the Director picks them (`pick`, planedit.js pickPlaces); a list that is no plan goes by priority and number. */
export const byPick = (a, b) => (a.pick ?? 1e9) - (b.pick ?? 1e9) || (BOARD_RANK[a.priority] ?? 2) - (BOARD_RANK[b.priority] ?? 2) || compareTasks(a, b);
/** The one finished last first. */
export const byCompleted = (a, b) => String(b.completed ?? "").localeCompare(String(a.completed ?? ""));
/** What a Task still waits for: the ids in its `after` that are not done (`byId`: id -> Task). */
export function waitsIn(x, byId) {
  if (x.status === "done" || !Array.isArray(x.after) || !x.after.length) return [];
  return x.after.filter((d) => { const y = byId.get(String(d)); return y && y.status !== "done"; });
}
/** The Tasks tab's columns, in order. */
export const TASK_COLS = ["backlog", "todo", "doing", "review", "blocked", "done"];
/** The Tasks tab's quick filters. */
export const QUICK_TASKS = {
  blocked: (x) => x.status === "blocked",
  waiting: (x, byId) => waitsIn(x, byId).length > 0,
  urgent: (x) => x.status !== "done" && (x.priority === "urgent" || x.priority === "high"),
};
/**
 * { byId, openOf: open Tasks by agent, agents: every agent a Task names, tasks: the Tasks without the epics, quick: how many
 * each quick filter holds, epicsOpen: the epics not done, by their Tasks }.
 */
export function boardFacts(tasks) {
  let f = BOARD.get(tasks);
  if (f?.n === tasks.length) return f;
  f = { n: tasks.length, byId: new Map(), openOf: new Map(), agents: [], tasks: [], quick: {}, epicsOpen: 0, columns: null };
  const named = new Set(), kids = new Map(), epics = [];
  for (const x of tasks) {
    f.byId.set(String(x.id), x);
    // A decision is on the Decisions page, not the board (the Dashboard's tiles leave it out too).
    if (isDecision(x)) continue;
    if (x.agent) named.add(x.agent);
    if (x.epic != null) { const k = String(x.epic), was = kids.get(k); if (was !== false) kids.set(k, x.status === "done"); }
    if (isEpicTask(x)) { epics.push(x); continue; }
    f.tasks.push(x);
    if (x.agent && x.status !== "done") f.openOf.set(x.agent, (f.openOf.get(x.agent) ?? 0) + 1);
  }
  f.agents = [...named];
  for (const [k, is] of Object.entries(QUICK_TASKS)) f.quick[k] = f.tasks.reduce((n, x) => n + (is(x, f.byId) ? 1 : 0), 0);
  // An epic whose Tasks are all done is done (`kids`: true), whatever its own status says.
  f.epicsOpen = epics.filter((x) => x.status !== "done" && kids.get(String(x.id)) !== true).length;
  BOARD.set(tasks, f);
  return f;
}
/**
 * What the Overview's Today card goes through: { blocked, begun, done }: the Tasks blocked; those under way or in review, the
 * latest begun first; and those done, the latest first. The last two as { x, at }, `at` its time in ms. Kept as the columns are.
 */
export function dayTasks(tasks) {
  const f = boardFacts(tasks);
  if (f.day) return f.day;
  const own = tasksOnly(tasks); // as the tiles above the card count them: no Planet, no decision
  const timed = (k, is) => own.filter(is).sort((a, b) => String(b[k] ?? "").localeCompare(String(a[k] ?? "")))
    .map((x) => ({ x, at: x[k] ? new Date(x[k]).getTime() : Number.NaN }));
  f.day = {
    blocked: own.filter((x) => x.status === "blocked"),
    begun: timed("started", (x) => x.status === "doing" || x.status === "review"),
    done: timed("completed", (x) => x.status === "done"),
  };
  return f.day;
}
/** The board's columns under a filter: { list, cols }, `keep(x)` saying which Tasks it holds and `sign` naming it. The last one is kept. */
export function boardColumnsOf(tasks, statuses, sign = "", keep = null) {
  const f = boardFacts(tasks);
  if (f.columns?.sign === sign) return f.columns;
  boardSorts++;
  const list = keep ? f.tasks.filter(keep) : f.tasks, cols = Object.fromEntries(statuses.map((s) => [s, []]));
  for (const x of list) (cols[x.status] ?? cols.todo).push(x);
  for (const s of statuses) cols[s].sort(s === "done" ? byCompleted : byPick);
  f.columns = { sign, list, cols };
  return f.columns;
}
/** A plan's Tasks by status, for a page's tiles: { open, doing, blocked, review, done }, counted once per plan (T98). */
export function taskTally(tasks) {
  const list = Array.isArray(tasks) ? tasks : NO_LINES;
  let x = TALLY.get(list);
  if (x && x.n === list.length) return x;
  x = { n: list.length, open: 0, doing: 0, blocked: 0, review: 0, done: 0 };
  for (const t of tasksOnly(list)) {
    if (t.status !== "done") x.open++;
    if (t.status === "done" ? !isClosedDuplicate(t) : t.status === "doing" || t.status === "blocked" || t.status === "review") x[t.status]++;
  }
  TALLY.set(list, x);
  return x;
}

// Open tasks: not done, Planets (epics) are counted on their own.
export function openTaskCount(tasks) {
  return tasksOnly(tasks).filter((x) => x.status !== "done").length;
}
export function openPlanetCount(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((x) => x && x.status !== "done" && isPlanet(x)).length;
}

// Blocked / in review: tasks (Planets excluded) that are not snoozed or marked done in the mailbox.
// `inactive` is the mailbox's set of ids that do not count right now (loadMailbox().done).
export function blockedReviewCounts(items, inactive) {
  let blocked = 0, review = 0;
  for (const it of Array.isArray(items) ? items : []) {
    if (it?.kind !== "task" || it.auto || inactive?.has?.(it.id)) continue;
    if (it.status === "blocked") blocked++;
    else if (it.status === "review") review++;
  }
  return { blocked, review };
}

// Programs that write notices by themselves: nobody waits for an answer to one, whatever its words.
const AUTOMATIC = new Set(["watcher", "director", "herdr", "fleetctl"]);
export const isAutomatic = (from) => AUTOMATIC.has(String(from ?? "").toLowerCase());
// A message that names a decision ("P1.SS1.SH1.T4.D1") is about that decision, which the Decisions page counts while it is open.
const DECISION_ID = /\b[A-Z][A-Z0-9]*(\.[A-Z]+\d+)*\.D\d+\b/i;
/** Whether an item (or a conversation event) waits for the owner's answer: a question somebody asked, or an approval. */
export function waitsOnYou(it) {
  if (!it) return false;
  if (it.kind === "approval" || it.type === "approval") return !it.hold; // one with a decision is counted as that decision
  if (it.kind !== "ask" && !(it.type === "message" && asksSomething(it))) return false;
  if (isAutomatic(it.from)) return false;
  const { onPage, id } = aboutText(String(it.text ?? ""));
  return !onPage && !id;
}
// Task P30.SS1.SH1.T91: a message that says its question "is on the Decisions page" names no decision id, yet it is that
// decision: the Decisions page counts it while it is open, and its answer is given there. On 25 Dec the First Mate's line
// of 17:25 still offered Approve, Reject and Wait after its decision was answered at 17:42, and counted in NEED YOU.
export const ON_DECISIONS_PAGE = /\bon the Decisions page\b/i;
/**
 * What the chat shows under a message about a decision, from the decisions this window knows (`decisions`: each
 * { id, title, open, at, option, words }; `at` when it was answered). Review of 25 Dec: the first decision answered after
 * the message, in any project, was taken for its answer, so with two open it showed the answer to another question.
 *   - the message names a decision (its id, or its title or prompt in the text): that decision's answer once it has one;
 *   - a message that "is on the Decisions page" and names none: the answer only when exactly one decision can have been
 *     open when it was written (the ones open now and the ones answered after it; when a decision was asked is not known,
 *     so both count), and that one is answered;
 *   - any other message "on the Decisions page": { kind: "page" }, no answer here: the chat shows no Approve, Reject or
 *     Wait under it, and a link to the Decisions page.
 * null for a message that is about no decision.
 */
const flat = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
// Task P30.SS1.SH1.T98: a draw has about 50 ms, and the chat asks this of every question on show at every draw. With the
// owner's 2,414 decisions each asking went through every title, and the chat was cut off. What a text says of decisions is
// kept by the text, the decisions are looked up in an index made once per list, and each answer is kept as long as its list.
const KEPT_TEXTS = 20000;
const keptBy = (map, key, make) => {
  let v = map.get(key);
  if (v === undefined) {
    if (map.size >= KEPT_TEXTS) map.clear();
    map.set(key, (v = make()));
  }
  return v;
};
const ABOUT = new Map();
/** What a text says of decisions: { onPage, id (lower-cased, or null) }. */
const aboutText = (text) => keptBy(ABOUT, text, () => ({ onPage: ON_DECISIONS_PAGE.test(text), id: DECISION_ID.exec(text)?.[0]?.toLowerCase() ?? null }));
const TITLES = new Map();
const HEAD = 12; // a title shorter than this names nothing
const DECISIONS = new WeakMap();
/** A list of decisions by id and by the first letters of the title; how many are open; the two answered last. */
function decisionIndex(list) {
  let x = DECISIONS.get(list);
  if (x && x.n === list.length) return x;
  x = { n: list.length, ids: new Map(), heads: new Map(), open: 0, last: null, lastAt: Number.NaN, nextAt: Number.NaN, said: new Map() };
  const add = (m, k, v) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  for (const d of list) {
    if (!d) continue;
    add(x.ids, String(d.id ?? "").toLowerCase(), d);
    const raw = String(d.title ?? ""), title = keptBy(TITLES, raw, () => flat(raw));
    if (title.length >= HEAD) add(x.heads, title.slice(0, HEAD), { title, d });
    if (d.open) { x.open++; continue; }
    const at = Date.parse(String(d.at ?? ""));
    if (!Number.isFinite(at)) continue;
    if (!(at <= x.lastAt)) { x.nextAt = x.lastAt; x.lastAt = at; x.last = d; }
    else if (!(at <= x.nextAt)) x.nextAt = at;
  }
  DECISIONS.set(list, x);
  return x;
}
/** The decisions a message names, by id or by title, each once. */
function namedIn(x, text, id) {
  const out = new Set(id ? x.ids.get(id) : null);
  if (x.heads.size) {
    const words = flat(text);
    for (let i = 0; i + HEAD <= words.length; i++)
      for (const c of x.heads.get(words.slice(i, i + HEAD)) ?? []) if (words.startsWith(c.title, i)) out.add(c.d);
  }
  return [...out];
}
export function decisionsPageAnswer(e, decisions) {
  if (!e) return null;
  const x = decisionIndex(Array.isArray(decisions) ? decisions : NO_LINES);
  const key = `${e.ts}|${e.text}`;
  let said = x.said.get(key);
  if (said === undefined) x.said.set(key, (said = pageAnswer(e, x)));
  return said;
}
function pageAnswer(e, x) {
  const text = String(e.text ?? ""), { onPage, id } = aboutText(text);
  const named = namedIn(x, text, id);
  const answer = (d) => ({ kind: "hold", text: formatHoldAnswer(d), at: d.at, decision: d.id ?? null });
  if (named.length === 1) return named[0].at && !named[0].open ? answer(named[0]) : onPage ? { kind: "page" } : null;
  if (!onPage) return null;
  if (named.length > 1) return { kind: "page" };
  const from = Date.parse(String(e.ts ?? ""));
  if (!Number.isFinite(from)) return { kind: "page" };
  return !x.open && x.lastAt > from && !(x.nextAt > from) ? answer(x.last) : { kind: "page" };
}
// Needs you, the Mailbox's part: questions and approvals not answered, done or snoozed. Task P30.SS1.SH1.T27: it said 72 with
// no question open, for it held the watcher's notices and the Tasks in review (the First Mate's to look at).
const itemDoneKeys = (it) => [it?.slug, it?.proj?.slug, it?.proj?.name, it?.src].filter(Boolean);
export function needsYouItems(items, inactive) {
  return (Array.isArray(items) ? items : []).filter((it) => it && !it.auto && !isMarkedDone(it, inactive, itemDoneKeys(it)) && waitsOnYou(it));
}
export const needsYouCount = (items, inactive) => needsYouItems(items, inactive).length;
/** Needs you: the Mailbox's part and the Decisions page's number, the one sum every badge shows.
 * Null while a part is unread and nothing was found yet: "0" is said only when both parts were read. */
export function needsYouTotal(mail, decisions) {
  const known = [mail, decisions].filter(Number.isFinite);
  const sum = known.reduce((s, n) => s + n, 0);
  return sum > 0 || known.length === 2 ? sum : null;
}

// Whether events[i] (a screen event addressed to you, events oldest first) has been answered by a later one.
// An approval request is answered only by its decision (a ledger approval.decide naming it, or "Approved #N" /
// "Rejected #N" from you); anything else by your next message to its sender or in its thread. The Mailbox and a
// spacedock's Overview both use this, so "Today" never says an answered ask needs you (task P8.SS1.SH1.T10).
const approvalIdOf = (e) => /^Approval #(\d+)/.exec(e?.text ?? "")?.[1] ?? e?.approvalId ?? null;
const formatHoldAnswer = (a) => {
  const opt = String(a?.option ?? "").trim();
  const words = String(a?.words ?? "").trim();
  if (!opt || opt === "custom") return words || "Answered";
  if (words && words.toLowerCase() !== opt.toLowerCase()) return `${opt}: ${words}`;
  return opt;
};
const HOLDS = new WeakMap();
/** A plan's answered decisions by id and by what they were asked from, the first of each: { h, n (its place) }. */
function holdIndex(list) {
  let x = HOLDS.get(list);
  if (x && x.n === list.length) return x;
  x = { n: list.length, ids: new Map(), sources: new Map() };
  list.forEach((item, n) => {
    const h = item?.hold ?? item;
    if (!h || h.state !== "answered" || !h.answer) return;
    const id = String(item?.id ?? "").toLowerCase(), src = String(h.source ?? "");
    if (!x.ids.has(id)) x.ids.set(id, { h, n });
    if (src && !x.sources.has(src)) x.sources.set(src, { h, n });
  });
  HOLDS.set(list, x);
  return x;
}
const findAnsweredHold = (e, holds) => {
  if (!Array.isArray(holds) || !holds.length) return null;
  const x = holdIndex(holds);
  const apId = e.type === "approval" ? approvalIdOf(e) : null;
  const { id } = aboutText(String(e.text ?? ""));
  let first = null;
  for (const hit of [
    e.hold ? x.ids.get(String(e.hold).toLowerCase()) : null,
    id ? x.ids.get(id) : null,
    apId != null ? x.sources.get(`approval:${apId}`) : null,
    e.id ? x.sources.get(`message:${e.id}`) : null,
  ]) if (hit && (!first || hit.n < first.n)) first = hit;
  return first?.h ?? null;
};

const isUnthreaded = (x) => !x?.thread || x.thread === x.id;

// Task P30.SS1.SH1.T98: whether a question was answered was found by going through every later line, for every question, at
// every draw: the chat and the Overview were cut off at 50 ms on the owner's conversation. The lines are gone through once per
// list and kept with it; a question then looks at the few lines that can answer it. Places are kept in rising order.
const NO_LINES = [];
const LINES = new WeakMap();
const LAST_FROM = new WeakMap();
/** The newest line each one wrote, by name: gone through once per list (each agent's row looked for its own through them all). */
export function lastLineFrom(events, name) {
  if (!Array.isArray(events)) return null;
  let x = LAST_FROM.get(events);
  if (!x || x.n !== events.length) {
    x = { n: events.length, m: new Map() };
    for (const e of events) if (e) x.m.set(e.from, e);
    LAST_FROM.set(events, x);
  }
  return x.m.get(name) ?? null;
}
function lineIndex(list) {
  let x = LINES.get(list);
  if (x && x.n === list.length && x.end === list[list.length - 1]) return x;
  x = { n: list.length, end: list[list.length - 1], at: new Map(), byId: null, decided: [],
    replies: new Map(), // the owner's lines in a thread, by the thread
    toOne: new Map(), toTeam: [], // the owner's lines in no thread, by whom they are to
    asked: new Map(), askedBy: new Map(), askedAll: [] }; // lines to the owner that may ask, by thread and by who wrote them
  const add = (m, k, i) => { const l = m.get(k); if (l) l.push(i); else m.set(k, [i]); };
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e) continue;
    if (!x.at.has(e)) x.at.set(e, i);
    if (e.answers != null) x.decided.push(i);
    if (e.from === "ty") {
      if (e.answers == null && /^(Approved|Rejected) #/.test(e.text ?? "")) x.decided.push(i);
      if (!isUnthreaded(e)) add(x.replies, e.thread, i);
      else if (!e.to || e.to === "all") x.toTeam.push(i);
      else add(x.toOne, e.to, i);
    } else if (e.to === "ty" && !e.fm) {
      const th = replyThread(e);
      if (th) add(x.asked, th, i);
      add(x.askedBy, e.from, i);
      x.askedAll.push(i);
    }
  }
  LINES.set(list, x);
  return x;
}
/** Where in the rising `places` the first one after `i` stands. */
function after(places, i) {
  let lo = 0, hi = places.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (places[mid] > i) hi = mid; else lo = mid + 1; }
  return lo;
}
const nextOf = (places, i) => places?.[after(places, i)] ?? -1;
/** Whether one of `places` between `i` and `end` asks the owner something. */
function askBetween(list, places, i, end = Number.POSITIVE_INFINITY) {
  if (!places) return false;
  for (let k = after(places, i); k < places.length && places[k] < end; k++) if (asksSomething(list[places[k]])) return true;
  return false;
}
/** Goes through a list once, outside a draw, so that the next draw finds it done. */
export function readyLines(events) { if (Array.isArray(events)) lineIndex(events); }
/** Whether two reads gave the same lines: then the list on screen stays, with all that was worked out from it. */
export function sameLines(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = a.length - 1; i >= 0; i--) {
    const x = a[i], y = b[i];
    if (x.id !== y.id || x.ts !== y.ts || x.src !== y.src || x.type !== y.type || x.text !== y.text) return false;
  }
  return true;
}
/** The place of a line in `events`: the line itself, else the one with its id; -1 when it is not there. */
export function placeOf(events, e) {
  if (!Array.isArray(events) || !e) return -1;
  const x = lineIndex(events), i = x.at.get(e);
  if (i !== undefined) return i;
  if (!e.id) return -1;
  if (!x.byId) { x.byId = new Map(); events.forEach((v, n) => { if (v?.id && !x.byId.has(v.id)) x.byId.set(v.id, n); }); }
  return x.byId.get(e.id) ?? -1;
}

const doneIdsOf = (e) => [e.id, e.legacy, e.msgId, e.thread, e.approvalId, e.hold].filter((x) => x != null && String(x) !== "").map(String);
/** Every mark that says event `e` is done: what isMarkedDone looks for. */
export const markIds = (e, keys = []) => (e ? doneIdsOf(e).flatMap((id) => [id, ...keys.filter(Boolean).map((k) => `${k}:${id}`)]) : []);
/** Whether a mailbox done Set marks event `e` done (by bare id, legacy id, thread, approvalId, hold, or `<key>:<id>`). */
export function isMarkedDone(e, done, keys = []) {
  if (!e || !done || !done.size) return false;
  for (const id of doneIdsOf(e)) {
    if (done.has(id)) return true;
    for (const k of keys) {
      if (k && done.has(`${k}:${id}`)) return true;
    }
  }
  return false;
}

/**
 * The answer to a question `events[i]` (oldest first), or null while it is still open.
 * Checks: approval decision / "Approved|Rejected #N", in-chat reply from "ty" (explicit thread match, or an
 * unthreaded message answering only the newest open question before it), answered hold/decision (`opts.holds`,
 * from Decisions page or `fleetctl hold answer`), and mailbox done marks (`opts.done` Set, `opts.keys` prefix list).
 */
export function questionAnswer(events, i, opts = {}) {
  const list = Array.isArray(events) ? events : [];
  const e = list[i];
  if (!e) return null;
  const ix = lineIndex(list);
  if (e.type === "approval") {
    const apId = approvalIdOf(e);
    const re = apId != null ? new RegExp(`^(Approved|Rejected) #${apId}\\b`) : null;
    for (let k = apId == null ? ix.decided.length : after(ix.decided, i); k < ix.decided.length; k++) {
      const x = list[ix.decided[k]];
      if (x.answers === apId || (x.from === "ty" && x.to === e.from && re.test(x.text ?? "")))
        return { kind: "approval", text: String(x.text ?? "").trim() || "Decided", at: x.ts ?? null, event: x };
    }
  } else {
    const th = replyThread(e);
    const answerer = opts.answerer ? String(opts.answerer) : null;
    // 1) A reply in this question's thread always answers it. 2) A line of the owner's in no thread, to who asked or to the
    // team, answers only the newest open question before it: the first such line, for a later one has no fewer between.
    const found = [th != null ? nextOf(ix.replies.get(th), i) : -1, e.id != null && e.id !== th ? nextOf(ix.replies.get(e.id), i) : -1];
    const toMe = nextOf(ix.toOne.get(e.from), i);
    if (toMe >= 0 && !askBetween(list, ix.askedBy.get(e.from), i, toMe)) found.push(toMe);
    const toTeam = answerer && e.from === answerer ? nextOf(ix.toTeam, i) : -1;
    if (toTeam >= 0 && !askBetween(list, ix.askedAll, i, toTeam)) found.push(toTeam);
    const first = found.reduce((a, b) => (b >= 0 && (a < 0 || b < a) ? b : a), -1);
    const hit = first >= 0 ? list[first] : null;
    if (hit) return { kind: "reply", text: String(hit.text ?? "").trim() || "Answered", at: hit.ts ?? null, event: hit };
  }
  const hold = findAnsweredHold(e, opts.holds);
  if (hold) return { kind: "hold", text: formatHoldAnswer(hold.answer), at: hold.answer.at ?? null };
  if (isMarkedDone(e, opts.done, opts.keys)) return { kind: "done", text: "Marked done", at: null };
  return null;
}

/** Short label shown in place of Approve / Reject / Wait once a question is answered or marked done. */
export function formatAnswerLabel(ans) {
  if (!ans) return "";
  if (ans.kind === "done") return "Marked done";
  if (ans.kind === "approval") return ans.text || "Decided";
  return `Answered: ${ans.text}`;
}

/** Whether `events[i]` is an older question in its thread replaced by a newer question to "ty" in the same thread. */
export function supersededInThread(events, i) {
  const list = Array.isArray(events) ? events : [];
  const e = list[i];
  const th = replyThread(e);
  if (!e || !th) return false;
  return askBetween(list, lineIndex(list).asked.get(th), i);
}

export function answeredLater(events, i, opts = {}) {
  const ans = questionAnswer(events, i, { answerer: "first-mate", ...opts });
  if (ans && (ans.kind === "approval" || ans.kind === "reply" || ans.kind === "hold")) return true;
  return supersededInThread(events, i);
}

// Whether a message asks you something: an approval request, or text with a question or a request for your
// go-ahead. Only such a message is offered Approve / Reject / Wait; a plain statement ("received ...") gets
// Done / Reply only (task P8.SS1.SH1.T40: Approve on the First Mate's "received" lines sent a bare
// "Approved. Go ahead." it could not place). Words that also end a statement ("approved", "confirmed",
// "go ahead with") do not count. Nor does the bare word "permission" (task P30.SS1.SH1.T91: the owner pressed Approve under
// "You need to choose nothing. The 1 was a DeskCam agent's permission request.").
//
// Task P30.SS2.SH4.T10: a line that ended in "Nothing is waiting for your decision." had the buttons and counted in NEED
// YOU. A message is a whole answer now, so it is read sentence by sentence: it asks when one of its sentences is a question,
// wherever it stands, or asks the owner for a word and does not say the opposite. What stands in code, in quotes or in a table
// is what the answer talks about, not what it asks. No question put to the owner may lose its buttons; one too many is the
// smaller fault, so a question asks unless it only tells of another ("You asked why it failed? The lamp was out.").
const NEEDS = "(?:needs?|wants?|await(?:s|ing)?|requires?|wait(?:s|ing)? for|ask(?:s|ing)? (?:you )?for|without|until|give(?: me)?)";
const WORD_OF = "(?:approval|go.?ahead|ok|okay|yes|word|sign.?off|decision|choice|call(?! apps?\\b)|answer|permission|confirmation)";
const PICK = "(?:approve|confirm|decide|choose|pick|answer|advise|say|tell)";
const REQUEST = new RegExp([
  `\\bplease (?:${PICK}|reply|let me know)\\b`,
  // At the start of a sentence, or after a colon when what stands before it names a question: "Open Add source: pick a window"
  // tells how to do it, and "Decide-as-x" is a name.
  `^(?:${PICK.replace("|say|tell", "")}|ok(?:ay)? to)\\b(?!-)`,
  `\\b(?:(?:question|decision|choice)\\b[^:]*|admiral|for you|from you|needed|please):\\s*${PICK}\\b(?!-)`,
  `\\b${NEEDS} your ${WORD_OF}\\b`, "\\bwait(?:s|ing)? (?:for|on) you\\b", "\\bneeds? (?:(?!nothing\\b|no\\b)[\\w'’]+ ){0,4}from you\\b",
  "\\b(?:is|are) your (?:call|decision|choice)(?! apps?\\b)\\b",
  `\\byou (?:must|have to|need to) ${PICK}\\b`,
  "\\b(?:may|can|shall|should) (?:i|we)\\b", "\\bdo you want\\b", "\\b(?:tell me|let me know|say) (?:which|whether)\\b",
].join("|"), "gi");
// Words that turn the request round, in the same part of the sentence and before it: "Nothing is waiting for your decision."
// "I cannot go on without your approval" asks all the same.
const NEGATED = /\b(?:nothing|none|nobody|no|not|never|neither|cannot|\w+n['’]t)\b(?:(?!\b(?:without|until|unless|before|but|and|so)\b)[^,;:])*$/i;
const NOTHING_NEEDED = /\b(?:you (?:need|have) to \w+ nothing|nothing (?:is|was) (?:needed|required|wanted) (?:from|of) you|no (?:action|answer|choice) (?:is )?(?:needed|required))\b/i;
// "Nothing gets published without your yes" promises; "Nothing can go on until your approval" asks.
const PROMISED = /\b(?:nothing|nobody|none|never|no \w+)\b(?![^,;:]*\b(?:can|could)\b)[^,;:]*$/i;
// "It was waiting for your answer" tells of the past.
const PAST = /\b(?:was|were|had been)(?: \w+)?\s*$/i;
const QUESTION = /\?!*[)\]]*$/;
// A question somebody put before, told again: "You asked why it failed?" "You asked for a page: install it now?" is one of its own.
const TOLD = /^(?:(?:and|but|so|then) )?(?:the )?[\w-]+ (?:(?:had|also|just) )?(?:asked|wondered|wanted to know)(?: (?:me|us))?[:,]? (?:why|whether|if|how|what|who|when|where|which|is|are|was|were|did|does|do)\b[^:]*$/i;
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)]|[a-z][.)])\s/i;
// The step of a how-to, as an item of a list.
const STEP = /^(?:choose|pick|answer)\b/i;
/** The sentences of an answer that are its own words, without the marks they are written with: [{ s, item: of a list }]. */
function sentencesOf(text) {
  return text.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "").replace(/`[^`\n]*`/g, "x")
    .replace(/"[^"\n]*"|“[^”\n]*”/g, "x").split("\n").filter((l) => l.trim() && !/^\s*[|│┌├└]/.test(l))
    .flatMap((l) => l.replace(/^[\s#>]*(?:[-*+]|\d+[.)])?\s+/, "").replace(/\*\*|__|\*/g, "").split(/(?<=[.!?][)\]]?)\s+/)
      .map((s) => ({ s: s.trim(), item: LIST_LINE.test(l) })).filter((x) => x.s));
}
function requests(s, item) {
  if (NOTHING_NEEDED.test(s)) return false;
  for (const m of s.matchAll(REQUEST)) {
    const before = s.slice(0, m.index);
    if (item && m.index === 0 && STEP.test(m[0])) continue;
    if (/^(?:tell me|let me know|say) /i.test(m[0]) && /\bif\b/i.test(before)) continue;
    if (PAST.test(before)) continue;
    if (!(/^(?:without|until)\b/i.test(m[0]) ? PROMISED : NEGATED).test(before)) return true;
  }
  return false;
}
function asksIn(text) {
  const all = sentencesOf(text);
  return all.some(({ s, item }, i) => (QUESTION.test(s) && (i === all.length - 1 || !TOLD.test(s))) || requests(s, item));
}
export const asksSomething = (e) => {
  if (!e) return false;
  if (e.type === "approval" || e.kind === "approval") return true;
  const text = String(e.text ?? "");
  // Kept by the text: every draw of the chat asks it of every line on show (T98).
  return keptBy(ASKS, text, () => asksIn(text));
};
const ASKS = new Map();
/** Finds out which of the newest `n` lines ask something, a few at a time, before the chat draws them (half a ms a line). */
// `ask`: what is asked of each line (the chat asks whether it wants a yes, onechat.js, which asks this first).
export async function readyAsks(events, pause, n = 80, ask = asksSomething) {
  if (!Array.isArray(events)) return;
  let from = Date.now();
  for (const e of events.filter((x) => x?.type === "message").slice(-n)) {
    ask(e);
    if (Date.now() - from >= 8) { await pause(1); from = Date.now(); }
  }
}
// The thread a quick answer goes in, so the asker sees which message it answers (`fleetctl say --thread`
// takes a message id or a thread id).
export const replyThread = (e) => (e && (e.thread ?? e.msgId ?? e.id)) || undefined;

// The fleet watcher (`fleetctl watch`, fleet.role=watcher) is the fleet's own background process, not an agent (bugs B7, B11).
export const isWatcher = (a) => a?.role === "watcher" || a?.term?.role === "watcher" || a?.labels?.["fleet.role"] === "watcher";

// Agents are fleet-wide, so a spacedock list repeats the same agents: count each (fleet, name) once.
export function agentCount(projects) {
  const seen = new Set();
  for (const p of Array.isArray(projects) ? projects : []) {
    for (const a of Array.isArray(p?.agents) ? p.agents : []) {
      if (isWatcher(a)) continue;
      seen.add(`${a?.fleet ?? "local"}\t${a?.name ?? ""}`);
    }
  }
  return seen.size;
}

// Task ids: compare as strings, by their numeric parts so T2 comes before T10, then by `ref`.
export function compareIds(a, b) {
  const pa = String(a ?? "").split(/(\d+)/), pb = String(b ?? "").split(/(\d+)/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "", y = pb[i] ?? "";
    if (x === y) continue;
    if (i % 2 === 1) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return 0;
}
export function compareTasks(a, b) {
  const ra = Number(a?.ref), rb = Number(b?.ref);
  if (Number.isFinite(ra) && Number.isFinite(rb) && ra !== rb) return ra - rb;
  return compareIds(a?.id, b?.id);
}

const PICK_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
/** Tasks in the order the Director picks them (task P30.SS1.SH1.T62): the priority that counts, then the place in their own plan. */
export const comparePicks = (a, b) => (PICK_RANK[a?.priority] ?? 2) - (PICK_RANK[b?.priority] ?? 2) || (a?.pick ?? 1e9) - (b?.pick ?? 1e9);

// The task search: "#P1.SS1.SH1.T1", "P1.SS1.SH1.T1" or the short number ("12" or "#12", the `ref`) finds the task.
export function idQuery(q) {
  const s = String(q ?? "").trim().replace(/^#/, "");
  return /^\d+$/.test(s) || /^[A-Za-z]+\d+(\.[A-Za-z]+\d+)*$/.test(s) ? s : null;
}
export function matchesId(x, qId) {
  const s = String(qId).toLowerCase();
  return String(x?.id ?? "").toLowerCase() === s || (x?.ref != null && String(x.ref) === s);
}

// A Commander's first message is its brief, which the terminal receives as pasted text:
// `<pasted_content id="x"> Commander's brief: <task> (<kind>) ...</pasted_content>`.
// The Activity screen shows it as a session start for that Task, and names the agent after the Task.
const PASTE_OPEN = /^\s*<pasted_content\b[^>]*>\s*/;
export function stripPasted(text) {
  return String(text ?? "").replace(PASTE_OPEN, "").replace(/\s*<\/pasted_content>\s*$/, "");
}
export function briefOf(text) {
  const m = /^Commander's brief:\s*(\S+)\s*\((build|scout)\)/.exec(stripPasted(text));
  return m ? { task: m[1], kind: m[2], agent: `cmd-${m[1].toLowerCase()}` } : null;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./counts.js";
import { routedTask, waitsOnMe } from "./decisionspec.js";
import { registerMod } from "./modreg.js";
registerMod("counts", SELF_MOD);
