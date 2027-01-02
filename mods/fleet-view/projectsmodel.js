// The Projects page's data (task P4.SS1.SH1.T16), with no gpui or herdr import so it loads in tests on every
// platform. The Fleet Admiral, 12 Dec 2026: "Where are we on all projects? ... a project dashboard that shows
// current status on all registered projects with a clear indicator of the progress, whats next and what its
// waiting on if its not actively working".
//
// Everything here is a pure function of what fleetctl already gives the screens, with no store of its own:
//   plan      the spacedock's plan (`plan list --json`, in its screen snapshot)
//   holds     its decisions (`hold list --json`, in the snapshot): an open one waits on the Fleet Admiral
//   berths    its isolated copies (`berth ls --json`, in the snapshot): one in use with no live Commander is a
//             Commander that stopped responding, as `fleetctl recover` says
//   live      the Commanders live on its Tasks (the window's terminals, labelled with their Task)
//   status    its entry of `fleetctl status --json` (plan, ledger and inbox): each Task's last report and the
//             decisions, blockers and pauses its Commander left open
// The page (projectsview.js) works this out apart from its draw and only draws the answer.

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? "" : String(x));

/** The four states, in the order the page lists them: what waits on the Fleet Admiral leads. */
export const STATES = ["admiral", "working", "waiting", "idle"];
/** Each state in the Fleet Admiral's words. */
export const STATE_WORDS = { admiral: "Waiting on you", working: "Working", waiting: "Waiting", idle: "Idle" };

/** A plan item that is a Task (a decision kept in the plan is not: it carries `hold`). */
export const isTask = (x) => Boolean(x) && typeof x === "object" && (!x.level || x.level === "task") && !isDecision(x);

/** Done against all Tasks: { done, total, pct } (pct 0 when there are none). */
export function progressOf(tasks) {
  const list = arr(tasks).filter((x) => isTask(x) && !isClosedDuplicate(x));
  const done = list.filter((t) => t.status === "done").length;
  return { done, total: list.length, pct: list.length ? Math.round((100 * done) / list.length) : 0 };
}

/**
 * Task P30.SS1.SH1.T13: the same from a summary's counts (`<level>:<status>` -> n), whose rows leave out what was finished
 * more than a week ago; and a sprint row's own `progressOf`.
 */
export function progressOfCounts(counts) {
  let done = 0, total = 0;
  for (const [k, n] of Object.entries(counts ?? {})) {
    if (!k.startsWith("task:")) continue;
    total += n;
    if (k === "task:done") done += n;
  }
  return { done, total, pct: total ? Math.round((100 * done) / total) : 0 };
}
const shipProgress = (s, tasks) => {
  const p = s.progressOf;
  return p ? { done: p.done, total: p.total, pct: p.total ? Math.round((100 * p.done) / p.total) : 0 } : progressOf(tasks);
};

const timeOf = (s) => {
  const n = Date.parse(str(s));
  return Number.isFinite(n) ? n : 0;
};

/** Whether a decision is open now (a deferred one waits until its day). */
export function isOpenHold(h, now = Date.now()) {
  if (!h || typeof h !== "object") return false;
  if (h.state && h.state !== "open") return false;
  if (h.until && timeOf(h.until) > now) return false;
  return true;
}

const REPORT_WORDS = {
  paused: "The Commander paused",
  "needs-decision": "The Commander asks",
  unknown: "The Commander could not find out",
  blocked: "The Commander is stuck",
};

/**
 * One project's summary. `dock` is { name, machine?, plan, holds, berths, live, status, planAt, error?, noPlan? }:
 * `live` is [{ task, name }] (the Commanders live on a Task), `status` the spacedock's `fleetctl status` entry or
 * null. Returns { key, name, machine, state, stateWords, headline, progress, ship, working, admiral, other, next,
 * blockedByOthers, changedAt, error, noPlan }.
 */
export function projectSummary(dock, now = Date.now()) {
  const name = str(dock?.name);
  const machine = dock?.machine ? str(dock.machine) : null;
  const key = `${machine ?? "local"}:${str(dock?.path) || name}`;
  const items = arr(dock?.plan).filter((x) => x && typeof x === "object");
  const tasks = items.filter(isTask);
  const byId = new Map(items.map((x) => [str(x.id), x]));
  const titleOf = (id) => str(byId.get(str(id))?.title) || str(id);
  const liveByTask = new Map();
  for (const c of arr(dock?.live)) if (c?.task != null && !liveByTask.has(str(c.task))) liveByTask.set(str(c.task), c);
  const inUse = new Set(arr(dock?.berths).filter((b) => b && b.state === "in-use").map((b) => str(b.task)));
  const reports = new Map(arr(dock?.status?.inFlight).map((x) => [str(x.id), x]));
  const openOf = (id) => arr(reports.get(str(id))?.open);
  const lastOf = (id) => reports.get(str(id))?.last ?? null;

  // What waits on the Fleet Admiral: the open decisions put to them, and below the blocked outside work. Finished work is the First Mate's to
  // check and accept, proved (task P30.SS2.SH4.T6) or not (task P29.SS2.SH1.T1).
  const admiral = [];
  const unproved = [], proved = [];
  const decided = new Set();
  for (const h of arr(dock?.holds)) {
    if (!isOpenHold(h, now)) continue;
    const task = str(h.gates?.id) || str(h.origin) || null;
    if (task) decided.add(task);
    if (!waitsOnMe(h, now)) continue; // a level below the owner holds it (task P28.SS5.SH1.T1)
    admiral.push({ kind: "decision", id: str(h.id), task, text: str(h.prompt) || "A decision", title: task ? str(h.gates?.title) || titleOf(task) : "" });
  }
  for (const t of tasks) {
    if (t.status !== "review" || t.accepted || decided.has(str(t.id))) continue;
    (provedForOwner(dock?.proofs?.[str(t.id)]) ? proved : unproved).push(t);
  }

  // Who is working: a live Commander on a Task that is not finished, waiting for sign-off or held up.
  const working = [];
  const other = [];
  const held = [];
  for (const t of tasks) {
    const id = str(t.id);
    if (t.status === "done" || t.status === "review") continue;
    const open = openOf(id);
    const c = liveByTask.get(id);
    const title = str(t.title) || id;
    // Outside work, such as a release, is the owner's to unblock; the Decisions page lists it (counts.js waitsOnOwner).
    if (t.status === "blocked" && !decided.has(id) && waitsOnOwner(t, items, now)) {
      admiral.push({ kind: "blocked", id, task: id, text: title, title: t.blocked_reason ? `Blocked: ${str(t.blocked_reason)}` : "Blocked, no reason given" });
      continue;
    }
    if (t.status === "blocked" && !decided.has(id)) {
      other.push({ kind: "blocked", id, title, text: t.blocked_reason ? `Blocked: ${str(t.blocked_reason)}` : "Blocked, no reason given" });
      continue;
    }
    if (open.length) {
      const o = open[open.length - 1];
      other.push({ kind: o.state === "paused" ? "paused" : "asked", id, title, text: `${REPORT_WORDS[o.state] ?? "The Commander waits"}: ${str(o.line)}`, at: o.at ?? null });
      continue;
    }
    // It runs and does not work: no page counts it among the working ones (task P30.SS1.SH1.T63).
    if (c && c.state && c.state !== "working" && t.status !== "blocked") {
      other.push({ kind: "idle", id, title, text: idleText(c) });
      continue;
    }
    if (c && t.status !== "blocked") { working.push({ id, title, who: str(c.name) }); continue; }
    if (t.status !== "doing") continue;
    // The decision is its reason. cardNow still has to know the Task, for when its Commander turns out to work.
    if (decided.has(id)) { held.push({ id, title }); continue; }
    const last = lastOf(id);
    const said = last?.line ? ` Last it said: ${str(last.line)}` : "";
    // Its machine is not heard from: nothing says whether the Commander works (task P30.SS1.SH1.T63).
    const lost = arr(dock?.unheard).find((x) => str(x?.task) === id);
    // Its agent said done and has ended, and the proof did not hold: that, and not only that nobody is on it.
    const proof = dock?.proofs?.[id];
    if (!lost && proof?.state === "refused") {
      other.push({ kind: "refused", id, title, text: `${last?.state === "done" ? "Reported done, but its" : "Its"} proof was refused${proof.why ? `: ${str(proof.why)}` : ", with no reason given"}` });
      continue;
    }
    if (lost) other.push({ kind: "unheard", id, title, text: `${unheardText(lost)}${said}` });
    else if (inUse.has(id)) other.push({ kind: "stopped", id, title, text: `Its Commander has ended.${said}` });
    else other.push({ kind: "unstaffed", id, title, text: UNSTAFFED });
  }
  if (proved.length) other.push({ kind: "check", id: str(proved[0].id),
    title: proved.length === 1 ? str(proved[0].title) || str(proved[0].id) : `${proved.length} finished Tasks`,
    text: `Finished: ${proved.length === 1 ? "waits" : "they wait"} for the First Mate's check` });
  if (unproved.length) other.push({ kind: "unproved", id: str(unproved[0].id),
    title: unproved.length === 1 ? str(unproved[0].title) || str(unproved[0].id) : `${unproved.length} finished Tasks`,
    text: `With the First Mate: no proof on record shows that ${unproved.length === 1 ? "it works" : "they work"}` });

  // What is next: the first Task ready to start, in the order the Director picks them (planedit.js pickPlaces).
  const doneIds = new Set(tasks.filter((t) => t.status === "done").map((t) => str(t.id)));
  const unmet = (t) => arr(t.after).filter((d) => byId.has(str(d)) && !doneIds.has(str(d)));
  const queued = tasks
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => (t.status === "todo" || t.status === "backlog") && !liveByTask.has(str(t.id)) && !decided.has(str(t.id)));
  const ready = queued.filter(({ t }) => unmet(t).length === 0);
  const view = ready.length ? planView(null, items) : null, place = view ? pickPlaces(view) : null;
  ready.sort((a, b) => (place.get(a.t.id) ?? 1e9) - (place.get(b.t.id) ?? 1e9) || a.i - b.i);
  const n0 = ready[0]?.t;
  const next = n0 ? { id: str(n0.id), title: str(n0.title) || str(n0.id), priority: priorityOf(view.byId, n0).value } : null;
  const blockedByOthers = queued.length - ready.length;

  // The Ship in hand: the one being worked on, else the one something waits in, else the next Task's, else the
  // first with Tasks left.
  const sprintOf = (id) => {
    const t = byId.get(str(id));
    for (let p = byId.get(str(t?.parent)), i = 0; p && i < 8; p = byId.get(str(p.parent)), i++) if (p.level === "sprint") return p;
    return null;
  };
  const sprints = items.filter((x) => x.level === "sprint");
  // The Ships with Tasks left, found in one pass over the Tasks: a pass for every Ship was cut off by the runtime (message 28).
  let open = null;
  const left = (s) => (open ??= new Set(tasks.filter((t) => t.status !== "done").map((t) => sprintOf(t.id)))).has(s);
  const shipItem = [working[0]?.id, admiral[0]?.task, other[0]?.id, next?.id].map((id) => (id ? sprintOf(id) : null)).find(Boolean)
    ?? sprints.find(left) ?? null;
  const ship = shipItem ? { id: str(shipItem.id), title: str(shipItem.title) || str(shipItem.id), ...shipProgress(shipItem, tasks.filter((t) => sprintOf(t.id) === shipItem)) } : null;

  const state = admiral.length ? "admiral" : working.length ? "working" : other.length ? "waiting" : "idle";
  const changedAt = lastChange(dock, tasks);
  return {
    key,
    name,
    machine,
    path: str(dock?.path),
    state,
    stateWords: STATE_WORDS[state],
    headline: headline(state, { admiral, working, other, next }),
    progress: dock?.counts ? progressOfCounts(dock.counts) : progressOf(tasks),
    ship,
    working,
    admiral,
    other,
    held,
    next,
    blockedByOthers,
    changedAt,
    // The copies on other machines folded under this card (task P10.SS1.SH1.T175).
    copies: arr(dock?.copies).map(machineRow),
    // Each machine holding a copy, this card's first, with whether its reports are in or it is offline (task
    // P10.SS1.SH1.T183): a machine that cannot be reached says so on its row and never holds the card up.
    // Two copies on one machine are one row: the page names the machine, not the folder.
    machines: [machineRow({ machine: machine ?? "", hosted: dock?.hosted, reach: dock?.reach, why: dock?.why }), ...arr(dock?.copies).map(machineRow)]
      .filter((m, i, all) => all.findIndex((x) => x.machine === m.machine) === i),
    // Where its plan was read from (the plan home's plan file, else another copy's).
    planFrom: dock?.planFrom ? str(dock.planFrom) : null,
    // What it lacks of an approved spec and a real breakdown, and whether its build Tasks wait (task P30.SS1.SH1.T40).
    planGate: dock?.planGate?.line ? { held: Boolean(dock.planGate.held), line: str(dock.planGate.line) } : null,
    error: dock?.error ? str(dock.error) : null,
    // Its snapshot is not in yet (a window just opened): nothing about its plan is known.
    pending: Boolean(dock?.pending),
    // Its rows hold a part of its plan only (task P30.SS1.SH1.T60): the card says it is counting.
    part: Boolean(dock?.part),
    planOld: str(dock?.planOld),
    noPlan: !dock?.pending && !dock?.part && (Boolean(dock?.noPlan) || (!items.length && !progressOfCounts(dock?.counts).total && !dock?.error)),
  };
}

// One machine's row on a card: its name, whether it is a test container, and whether its reports are in.
const machineRow = (c) => ({ machine: str(c?.machine), hosted: Boolean(c?.hosted), reach: c?.reach ? str(c.reach) : null, why: str(c?.why) });

const UNSTAFFED = "In progress, but no Commander is on it.";
const idleText = (c) => `Its Commander ${doesText(c.word ?? agentWord(c.state))}.`;
const unheardText = (x) => `${str(x.text)}: whether its Commander works is not known.`;
/**
 * A card as the crew has it at this draw (task P30.SS1.SH1.T63). Cards are worked out in slices, and on a busy computer one said
 * "Working on" a Task seconds after its machine was cut off. `on`: { live, unheard } as projectSummary takes them; `away(machine)`
 * says since when a machine is not heard from, else "". The same card comes back when nothing differs.
 */
export function cardNow(row, on, away = () => "") {
  if (!row || row.pending) return row;
  const live = new Map(), lost = new Map();
  for (const c of arr(on?.live)) if (!live.has(str(c.task))) live.set(str(c.task), c);
  for (const c of arr(on?.unheard)) lost.set(str(c.task), c);
  const works = (id) => { const c = live.get(str(id)); return c && (!c.state || c.state === "working") ? c : null; };
  const gone = arr(row.working).filter((w) => !works(w.id));
  const shown = new Set(arr(row.working).map((w) => str(w.id)));
  const back = [...arr(row.other).filter((o) => ["idle", "unstaffed", "unheard", "stopped"].includes(o.kind)), ...arr(row.held).filter((h) => !shown.has(str(h.id)))].filter((o) => works(o.id));
  // One that was idle when its machine went, or whose machine is back: the reason moves too.
  const why = ({ id, title }) => {
    const c = live.get(str(id)), l = lost.get(str(id));
    return c ? { kind: "idle", id, title, text: idleText(c) } : l ? { kind: "unheard", id, title, text: unheardText(l) } : { kind: "unstaffed", id, title, text: UNSTAFFED };
  };
  const moved = arr(row.other).filter((o) => !back.includes(o) && ((o.kind === "idle" && !live.has(str(o.id))) || (o.kind === "unheard" && !lost.has(str(o.id)))));
  const off = arr(row.machines).some((m) => m.reach !== "offline" && away(m.machine));
  if (!gone.length && !back.length && !moved.length && !off) return row;
  const working = [...arr(row.working).filter((w) => !gone.includes(w)), ...back.map((o) => ({ id: o.id, title: o.title, who: str(works(o.id).name) }))];
  const other = [...gone.map(why), ...arr(row.other).filter((o) => !back.includes(o)).map((o) => (moved.includes(o) ? why(o) : o))];
  const state = arr(row.admiral).length ? "admiral" : working.length ? "working" : other.length ? "waiting" : "idle";
  return {
    ...row, working, other, state,
    stateWords: STATE_WORDS[state],
    headline: headline(state, { admiral: arr(row.admiral), working, other, next: row.next }),
    machines: arr(row.machines).map((m) => (m.reach !== "offline" && away(m.machine) ? { ...m, reach: "offline", why: away(m.machine) } : m)),
  };
}

/**
 * A card with the store away: a Commander that cannot be heard is not "no Commander". `last`: Task -> what was last
 * known of who was on it (task P30.SS2.SH3.T5).
 */
export function notKnownNow(row, last = new Map()) {
  if (!arr(row?.other).some((o) => o.kind === "unstaffed")) return row;
  const text = (id) => (last.has(str(id)) ? `${last.get(str(id))}: whether it works now is not known.` : "In progress. Whether a Commander is on it is not known.");
  const other = row.other.map((o) => (o.kind === "unstaffed" ? { ...o, kind: "unheard", text: text(o.id) } : o));
  return { ...row, other, headline: headline(row.state, { admiral: arr(row.admiral), working: arr(row.working), other, next: row.next }) };
}

/** The badge and sentence for a project's `planGate`, whose line starts in lower case (it follows "plan: " in doctor). */
export function planGateText(gate) {
  const line = str(gate?.line);
  return { held: Boolean(gate?.held), tag: gate?.held ? "Needs its plan" : "Plan", text: `${line.slice(0, 1).toUpperCase()}${line.slice(1)}.` };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const projectsWord = (n) => plural(n, "project");

/** The one line under a project's name, in plain words. */
export function headline(state, { admiral = [], working = [], other = [], next = null } = {}) {
  if (state === "admiral") {
    const b = admiral.filter((a) => a.kind === "blocked").length, d = admiral.length - b;
    return `Waiting on you: ${[d && plural(d, "decision"), b && plural(b, "blocked Task")].filter(Boolean).join(", ")}`;
  }
  if (state === "working") return `Working on ${working[0].title}${working.length > 1 ? ` and ${plural(working.length - 1, "more Task")}` : ""}`;
  if (state === "waiting") return `Waiting: ${other[0].title}`;
  return next ? "Idle: nothing running, nothing held" : "Idle: nothing running, nothing held, nothing ready";
}

/** When the project last changed: its plan, a Task's own times, a report or a decision, newest. ISO or null. */
export function lastChange(dock, tasks = arr(dock?.plan).filter(isTask)) {
  let best = 0;
  const see = (s) => { const n = timeOf(s); if (n > best) best = n; };
  see(dock?.planAt);
  for (const t of arr(tasks)) { see(t.created); see(t.started); see(t.completed); see(t.accepted?.at); }
  for (const r of arr(dock?.status?.inFlight)) { see(r.last?.at); for (const o of arr(r.open)) see(o.at); }
  for (const h of arr(dock?.holds)) { see(h.at); see(h.created); }
  return best ? new Date(best).toISOString() : null;
}

/**
 * One card per project (task P10.SS1.SH1.T175): the copies of a project (same name, case aside) on several machines
 * fold under one. Each dock may say its `fleet` (the listing's name, "local" for this machine) and whether it is
 * `hosted` (a Linux test container reached through another machine). `home` is the plan home's fleet name, or null.
 * The card's copy is the plan home's, else a real machine's (this machine first), else the first. A container's copy
 * always folds and nothing of it counts: it never asks the Fleet Admiral anything (the docs question it once raised
 * stays its own). With the plan home known every other copy folds under the home's, since every machine's plan is
 * merged with the home's; the Commanders live on a folded real machine's copy and their reports still show on the
 * card. With no home known, real machines keep their own cards. The card's dock gains `copies`: [{ machine, hosted,
 * reach, why }] (`reach`: whether that machine's reports are in or it is offline, task P10.SS1.SH1.T183).
 */
export function foldCopies(docks, home = null) {
  const list = arr(docks);
  const fleetOf = (d) => str(d?.fleet ?? "local") || "local";
  const rank = (d) => (d?.hosted ? 2 : home ? (fleetOf(d) === str(home) ? 0 : 1) : fleetOf(d) === "local" ? 0 : 1);
  const groups = new Map();
  for (const d of list) {
    const k = str(d?.name).toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const out = [];
  for (const d of list) {
    const g = groups.get(str(d?.name).toLowerCase());
    if (!g || g.length < 2) { out.push(d); continue; }
    if (g.done) continue;
    g.done = true;
    const owner = g.reduce((best, x) => (rank(x) < rank(best) ? x : best), g[0]);
    const homeOwns = Boolean(home) && rank(owner) === 0;
    const folded = g.filter((x) => x !== owner && (x.hosted || homeOwns));
    // Real machines that do not fold keep their own cards.
    for (const x of g) if (x !== owner && !folded.includes(x)) out.push(x);
    const real = folded.filter((x) => !x.hosted);
    const seen = new Set(arr(owner.status?.inFlight).map((r) => str(r?.id)));
    const inFlight = [...arr(owner.status?.inFlight)];
    for (const x of real) for (const r of arr(x.status?.inFlight)) if (!seen.has(str(r?.id))) { seen.add(str(r?.id)); inFlight.push(r); }
    out.push({
      ...owner,
      live: [...arr(owner.live), ...real.flatMap((x) => arr(x.live))],
      unheard: [...arr(owner.unheard), ...real.flatMap((x) => arr(x.unheard))],
      berths: [...arr(owner.berths), ...real.flatMap((x) => arr(x.berths))],
      status: owner.status || real.some((x) => x.status) ? { ...(owner.status ?? {}), inFlight } : owner.status,
      copies: folded.map((x) => ({ machine: x.machine ? str(x.machine) : fleetOf(x), hosted: Boolean(x.hosted), reach: x.reach ?? null, why: x.why ?? "" })),
    });
  }
  return out;
}

/** Every project's summary, what waits on the Fleet Admiral first, then working, waiting, idle; each by last change. */
export function projectRows(docks, now = Date.now()) {
  return sortRows(arr(docks).map((d) => projectSummary(d, now)));
}
export function sortRows(rows) {
  const rank = (s) => STATES.indexOf(s.state);
  return rows
    .sort((a, b) => rank(a) - rank(b) || timeOf(b.changedAt) - timeOf(a.changedAt) || a.name.localeCompare(b.name));
}

/**
 * The counts over the page: how many projects wait on the Fleet Admiral, wait on something else or sit idle (by
 * state), how many have a Commander working (whatever else they wait on: a project can work and wait on the Fleet
 * Admiral at once), and the items waiting on the Fleet Admiral. A project whose plan is not read whole is only in
 * `unread`: its state is not known yet, so the other numbers are "at least" (task P30.SS1.SH1.T60).
 */
export function pageCounts(rows) {
  const out = { admiral: 0, working: 0, waiting: 0, idle: 0, asks: 0, total: 0, unread: 0 };
  for (const r of arr(rows)) {
    out.total++;
    if (r.pending || r.part) { out.unread++; continue; }
    if (r.state !== "working") out[r.state]++;
    if (r.working.length) out.working++;
    out.asks += r.admiral.length;
  }
  return out;
}

/** A spacedock's entry in one machine's `fleetctl status --json` answer: by its folder, else by its name. */
export function statusFor(list, dock) {
  const all = arr(list);
  const norm = (p) => str(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return all.find((s) => dock?.path && norm(s?.path) === norm(dock.path))
    ?? (all.filter((s) => str(s?.spacedock) === str(dock?.name)).length === 1 ? all.find((s) => str(s?.spacedock) === str(dock?.name)) : null)
    ?? null;
}

/**
 * A spacedock's decisions: those its Sector's bearings list for it (`decisions`, found by folder, else by a name
 * only one entry has), with any more its own snapshot holds, each once.
 */
export function holdsFor(bearings, dock, own = []) {
  const entry = statusFor(arr(bearings?.decisions), dock);
  const out = [...arr(entry?.holds)];
  const seen = new Set(out.map((h) => str(h?.id)));
  for (const h of arr(own)) if (h && !seen.has(str(h.id))) { seen.add(str(h.id)); out.push(h); }
  return out;
}

/** "3 min ago", "2 h ago", "4 d ago" from an ISO time. */
export function ago(iso, now = Date.now()) {
  const t = timeOf(iso);
  if (!t) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectsmodel.js";
import { isDecision, isClosedDuplicate, provedForOwner, waitsOnOwner } from "./counts.js";
import { waitsOnMe } from "./decisionspec.js";
import { planView, pickPlaces, priorityOf } from "./planedit.js";
import { agentWord, doesText } from "./crew.js";
import { registerMod } from "./modreg.js";
registerMod("projectsmodel", SELF_MOD);
