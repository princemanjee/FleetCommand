// The live store's values as the shapes the Decisions page and the Dashboard already draw from (task P26.SS4.SH1.T1).
//
// Pure functions of the values the live connection holds (LiveValues in livestore.js): no fleetctl program, no file and
// no other machine is touched, so a page draw from here costs memory reads only. Today's reads give each page a
// `bearings` document per fleet, a listing of spacedocks with their plans, a machine list and a fleet list; these
// functions build the same shapes from the keys (src/livestore-keys.ts, "Keys and values" in the spec).
//
// Every machine's copy of a project is listed, as every machine's own listing and `bearings` are today; the pages choose
// the copy that counts (the plan write time, the copy on this machine) with the code they already have. A machine's name
// in the keys is a fleet name; this machine's is "local" on the pages.
import { splitKey, token } from "./livestore-read.js";
import { headOf, keepsSummaries, lacksRows, settledOf, summaryOf, summedCopies } from "./pagereads.js";
import { idPlace } from "./planedit.js";
import { joinPieces } from "./answershape.js";

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const str = (x) => (typeof x === "string" ? x : x == null ? "" : String(x));

/** The fleet word a page uses for a machine in the keys: "local" for this machine. */
export const fleetOf = (machine, here) => (machine === here ? "local" : machine);

/**
 * One spend answer a machine's watcher put (`spend/<m>._.<kind>`), whole, or null when it is not there. An answer too big
 * for one value is a head `{ ok, parts, rev, chars }` and parts `<key>.part.<i>` = `{ rev, i, text }` (task
 * P10.SS1.SH1.T224, src/livestore-keys.ts spendReadChanges); it is joined only when every part carries the head's rev and
 * the text has the head's length, so a report still arriving reads as not there rather than as a wrong one.
 */
export function spendReadOf(values, machine, kind) {
  const key = `${machine}._.${kind}`;
  const v = values.get("spend", key);
  if (v == null) return null;
  const head = obj(v);
  if (typeof head.rev !== "string" || typeof head.parts !== "number") return v;
  let text = "";
  for (let i = 0; i < head.parts; i++) {
    const p = obj(values.get("spend", `${key}.part.${i}`));
    if (p.rev !== head.rev || typeof p.text !== "string") return null;
    text += p.text;
  }
  if (text.length !== head.chars) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Whether a waste report's head lacks its own totals (an older watcher): none, or the ones of the report before it. */
export const bareWaste = (v) => v?.parts > 0 && (!v.brief || (typeof v.briefRev === "string" && v.briefRev !== v.rev));

/** A report whose list was not loaded, from its head: the totals, and `partial` so the list says it is being read. */
function wasteBrief(head) {
  return head?.ok && head.brief && typeof head.brief === "object" ? { ok: true, json: { ...head.brief, partial: true } } : null;
}

/**
 * Task P30.SS1.SH1.T13: the Dollars wasted report from the copy: this machine's when it holds the failure log, else the
 * first other machine's (by name) that does, with `fleet` naming it; else this machine's own (it says there is no log);
 * null when no report was read yet, or while another machine's report is there and cannot be read whole: "no failure log" is
 * said only once every report was read (task P30.SS1.SH1.T19).
 */
export function liveWaste(values, here) {
  const reps = new Map();
  let unread = false;
  for (const k of values.keys("spend")) {
    const m = /^(.+)\._\.waste$/.exec(k)?.[1];
    if (!m) continue;
    const r = spendReadOf(values, m, "waste") ?? wasteBrief(values.get("spend", k));
    const j = r?.ok ? r.json : null;
    if (j && typeof j === "object" && !Array.isArray(j) && "count" in j) reps.set(m, j);
    else if (values.get("spend", k)?.parts > 0) unread = true;
  }
  const own = reps.get(here) ?? null;
  if (own?.file != null) return own;
  for (const m of [...reps.keys()].sort()) if (m !== here && reps.get(m).file != null) return { ...reps.get(m), fleet: m };
  return unread ? null : own;
}

/**
 * Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): the values as the pages read them when only the project in view
 * (`inView`: "<machine>.<spacedock>", the copy that was loaded, or null) has its tasks and agents loaded. For every other copy the tasks and agents come
 * from its summary (src/livestore-summary.ts): the ones not finished or finished this week, and the agents that run or
 * wait. Where that project was opened earlier in this window, its loaded values stay below the summary's newer rows. The
 * other buckets, and a spacedock whose machine puts no summary, are the values as they are. A summary its watcher does not keep
 * (pagereads.js keepsSummaries) only names the Tasks not loaded: it never covers a record, and its agents are not read.
 * `silent`: the machines not heard from (ownread.js silentMachines); nothing says one of their agents still runs, so none is
 * drawn as running (task P30.SS1.SH1.T32). `summaries: false`: that alone, for a window that has every value.
 * `away`: this machine's key name while the store does not answer and its terminal core does. That core's list, which is what
 * `fleetctl agent ls` shows, then says which agents of the other machines run (`named`: the machines it lists by that name,
 * null for all), for what those machines put is old.
 */
export function pageValues(values, inView, { silent = null, summaries = true, away = null, named = null } = {}) {
  const over = { tasks: new Map(), agents: new Map() };
  const summed = new Set(); // "<machine>.<spacedock>" read from its summary
  const copies = summaries ? [...summedCopies(values)] : [];
  for (const at of copies) {
    const p = splitKey(`${at}.summary`), v = summaryOf(values, at);
    if (!p || !v || at === inView) continue;
    const kept = keepsSummaries(values, p.machine);
    if (kept) summed.add(at);
    for (const row of arr(v.tasks)) {
      const { progress, ...item } = obj(row);
      const id = str(item.id);
      if (!kept && values.has("tasks", `${at}.${id}`)) continue;
      if (id) over.tasks.set(`${at}.${id}`, { ...rowOver(values.get("tasks", `${at}.${id}`), item), ...(progress ? { progressOf: progress } : {}) });
    }
    if (kept) for (const [id, a] of Object.entries(obj(v.agents))) over.agents.set(`${at}.${id}`, { ...obj(values.get("agents", `${at}.${id}`)), ...a });
  }
  siblingRows(values, copies, inView, over.tasks);
  const ofSummary = (k) => { const p = splitKey(k); return Boolean(p) && summed.has(`${p.machine}.${p.spacedock}`); };
  // An agent loaded earlier that the summary no longer lists does not run any more.
  const settled = (bucket, k, v) => {
    return bucket !== "agents" || !v?.live || !ofSummary(k) ? v : ended(v);
  };
  const ended = ({ live, ...rest }) => rest;
  const held = (bucket, k) => over[bucket]?.get(k) ?? settled(bucket, k, values.get(bucket, k));
  const runs = (k) => {
    const p = splitKey(k);
    if (!p || silent?.has(p.machine)) return !p;
    if (!away || p.machine === away || (named && !named.has(p.machine))) return true;
    return Boolean(held("agents", key(away, p.spacedock, `${p.id}_${p.machine}`))?.live);
  };
  const get = (bucket, k) => { const v = held(bucket, k); return bucket === "agents" && v?.live && !runs(k) ? ended(v) : v; };
  const keys = (bucket) => {
    const list = values.keys(bucket);
    if (!over[bucket]) return list;
    // Task P39.SS2.SH2.T11: keep the summary's key order before rows loaded alone (e.g. an opened ticket's agent from
    // ticketReads), so opening a ticket does not jump its agent to the front of the chat's side list.
    const more = [...over[bucket].keys()];
    const have = new Set(more);
    return [...more, ...list.filter((k) => !have.has(k))];
  };
  return {
    get, keys, away,
    has: (bucket, k) => Boolean(over[bucket]?.has(k)) || values.has(bucket, k),
    entries: (bucket) => (over[bucket] ? keys(bucket).map((k) => [k, get(bucket, k)]) : values.entries(bucket)),
    revOf: (...b) => (typeof values.revOf === "function" ? values.revOf(...b, "spacedocks") : values.rev),
    get rev() { return values.rev; },
    get asOf() { return values.asOf; },
  };
}

/**
 * A copy whose rows are not read (task P39.SS2.SH1.T3) still has to say that it moved on a Task another copy shows blocked
 * or in review, or the Mailbox counts the older copy's. Its head says the state; the title is the other copy's.
 */
function siblingRows(values, copies, inView, out) {
  const named = new Map(); // spacedock token -> id -> row
  for (const at of copies) {
    for (const row of arr(values.get("spacedocks", `${at}.head`)?.tasks)) {
      const sd = at.split(".")[1];
      (named.get(sd) ?? named.set(sd, new Map()).get(sd)).set(str(row.id), row);
    }
  }
  for (const at of copies) {
    const others = named.get(at.split(".")[1]);
    if (!others || at === inView || !lacksRows(values, at)) continue;
    const head = values.get("spacedocks", `${at}.head`);
    for (const [id, row] of others) {
      const k = `${at}.${id}`, said = settledOf(head, row);
      if (said === undefined || out.has(k) || values.has("tasks", k)) continue;
      out.set(k, { id, title: row.title, level: row.level, parent: row.parent,
        ...(typeof said === "number" ? { status: "done", completed: new Date(said * 1000).toISOString() } : { status: said }) });
    }
  }
}

const sameAs = (said, v) => said === v || (typeof said === "string" ? typeof v === "string" && said.length === 200 && v.startsWith(said) // cut there
  : Boolean(said) && Boolean(v) && typeof said === "object" && typeof v === "object" && Object.keys(said).length === Object.keys(v).length
    && Object.keys(said).every((k) => sameAs(said[k], v[k])));
/** Whether a summary's row says of field `k` what the loaded value `v` says: its texts are cut, and of the history it has the last time. */
const saysSame = (k, said, v) => (k === "history" ? said?.at(-1)?.ts === arr(v.history).at(-1)?.ts : sameAs(said, v[k]));
/**
 * A Task of a project that is drawn from its summary: the summary's row over the Task's own value, where that was loaded (the
 * ticket in the side panel, a row that was opened). What both say the same is taken from the value, which has all of it
 * (task P39.SS2.SH1.T2).
 */
function rowOver(loaded, row) {
  if (!loaded) return row;
  const out = { ...loaded };
  for (const [k, said] of Object.entries(row)) if (!saysSame(k, said, loaded)) out[k] = said;
  return out;
}
/**
 * Whether the summary of the copy `at` ("<machine>.<spacedock>") says anything of a Task or an agent that its loaded values do not
 * (task P30.SS2.SH2.T9). Where it does not, the project is the same built from either, once its whole plan is loaded.
 */
export function summaryNews(values, at) {
  const sum = obj(summaryOf(values, at)), kept = keepsSummaries(values, at.split(".")[0]);
  const news = (bucket, id, row) => {
    const v = values.get(bucket, `${at}.${id}`);
    return !v || Object.entries(row).some(([k, said]) => !(k === "live" ? said?.status === v.live?.status && said?.at === v.live?.at : saysSame(k, said, v)));
  };
  for (const { progress: _, ...row } of arr(sum.tasks).map(obj)) if (str(row.id) && (kept || !values.has("tasks", `${at}.${row.id}`)) && news("tasks", row.id, row)) return true;
  if (!kept) return false;
  const agents = obj(sum.agents);
  return Object.entries(agents).some(([id, a]) => news("agents", id, obj(a)))
    || values.entries("agents").some(([k, v]) => v?.live && k.startsWith(`${at}.`) && !agents[k.slice(at.length + 1)]);
}

/** Machines that have put a state value (`<m>._.machine`); when none has, every machine the other buckets name. */
export function knownMachines(values) {
  const known = new Set();
  for (const k of values.keys("fleet")) {
    const p = splitKey(k);
    if (p?.id === "machine") known.add(p.machine);
  }
  return known;
}


const key = (m, sd, id) => `${m}.${sd}.${id}`;

/** A hold's option list as bearings gives it: the texts, and each option with its flags when they are on record. */
function optionsOf(h) {
  const list = arr(h.options);
  const texts = list.map((o) => (o && typeof o === "object" ? str(o.text) : str(o)));
  const rich = list.filter((o) => o && typeof o === "object");
  const choices = rich.length === list.length && rich.length > 0
    ? rich.map((o) => ({ text: str(o.text), recommended: Boolean(o.recommended), reason: str(o.reason),
      ...(o.suggested ? { suggested: true } : {}), ...(o.fallback ? { fallback: true } : {}) }))
    : [];
  return { texts, choices };
}

/** Who holds a question, as `fleetctl bearings` says it (src/hold.ts openHolds; task P28.SS5.SH1.T1). */
const heldWith = (v) => ({ ...(v.with ? { with: str(v.with) } : {}), ...(v.holder ? { holder: str(v.holder) } : {}) });
const heldSince = (v) => {
  const since = str(arr(v.path).at(-1)?.at ?? v.asked);
  return { ...(v.category ? { category: str(v.category) } : {}), ...(since ? { since } : {}), ...(v.woken ? { woken: str(v.woken) } : {}) };
};

/** Today as the date `until` is compared to (UTC, `YYYY-MM-DD`), as `fleetctl bearings` reads it. */
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * `fleetctl bearings --json` for each machine's copy of each project, from the `decisions`, `tasks` and `spacedocks`
 * values: open holds, the newest 20 answered ones per spacedock (and older ones another copy shows open), and what waits to land. Returns the same list
 * `selectedBearings` gives: [{ fleet, ok, json, err }], one per machine that holds a copy shown.
 */
export function liveBearings(values, { here, now = Date.now() } = {}) {
  // Every machine's copy, as every machine's own `bearings` is listed today: the page joins the copies of one project
  // itself (decisions.js build: the copy on this machine owns a row, a container's clone never does).
  const known = knownMachines(values);
  const shown = (m) => known.size === 0 || known.has(m);
  const today = dayOf(now);
  const per = new Map(); // machine -> spacedock token -> { open: [], done: [] }
  const slot = (m, sd) => {
    const a = per.get(m) ?? per.set(m, new Map()).get(m);
    return a.get(sd) ?? a.set(sd, { open: [], done: [] }).get(sd);
  };
  for (const [k, v] of values.entries("decisions")) {
    const p = splitKey(k);
    if (!p || !v || p.spacedock === "_" || !shown(p.machine)) continue;
    if (v.kind !== "hold" && v.kind !== "permission") continue;
    const s = slot(p.machine, p.spacedock);
    const answered = Boolean(v.answer) || v.state === "answered";
    if (answered) {
      const a = obj(v.answer);
      if (!a.at) continue;
      s.done.push({
        id: str(v.id ?? p.id), ...(v.origin ? { origin: str(v.origin) } : {}), prompt: str(v.prompt),
        option: Array.isArray(a.chosen) && a.chosen.length ? a.chosen.join(", ") : str(a.option), words: str(a.words), at: str(a.at),
        ...(a.by ? { by: a.by } : {}), ...heldWith(v), ...(v.publish ? { publish: v.publish } : {}),
      });
      continue;
    }
    const { texts, choices } = optionsOf(v);
    const origin = str(v.origin);
    const og = origin ? obj(values.get("tasks", key(p.machine, p.spacedock, origin))) : {};
    const waiting = v.state === "deferred" && str(v.until) > today;
    const rec = (choices.find((o) => o.recommended) ?? choices[0])?.text ?? texts[0] ?? "";
    s.open.push({
      id: str(v.id ?? p.id), prompt: str(v.prompt), options: texts, choices, multi: v.multi === true, recommendation: rec,
      reasons: str(v.reasons), state: waiting ? "deferred" : "open", ...(waiting ? { until: str(v.until) } : {}),
      gates: { id: origin, title: str(og.title), status: str(og.status) },
      ...(v.source ? { source: str(v.source) } : {}), ...(v.kind === "permission" ? { kind: "permission" } : {}),
      ...(v.expires ? { expires: str(v.expires) } : {}),
      ...heldWith(v), ...heldSince(v),
    });
  }
  const listed = new Map(); // machine -> spacedock tokens it lists
  for (const k of values.keys("spacedocks")) {
    const p = splitKey(k);
    if (p?.id === "listing" && shown(p.machine)) (listed.get(p.machine) ?? listed.set(p.machine, new Set()).get(p.machine)).add(p.spacedock);
  }
  const machines = new Set([...per.keys(), ...listed.keys(), ...known]);
  // An answer that another machine's copy still shows open is never cut off by the newest-20 limit.
  const stillOpen = new Set([...per.values()].flatMap((a) => [...a].flatMap(([sd, s]) => s.open.map((h) => `${sd} ${h.id}`))));
  const out = [];
  for (const m of [...machines].sort()) {
    const decisions = [], answered = [], landing = [];
    const spacedocks = new Set([...(per.get(m)?.keys() ?? []), ...(listed.get(m) ?? [])]);
    for (const sd of [...spacedocks].sort()) {
      const listing = obj(values.get("spacedocks", key(m, sd, "listing")));
      const name = str(listing.name) || sd, path = str(listing.path);
      const s = per.get(m)?.get(sd);
      if (s?.open.length) decisions.push({ spacedock: name, path, holds: s.open });
      if (s?.done.length) answered.push({ spacedock: name, path, holds: s.done.sort((a, b) => b.at.localeCompare(a.at)).filter((d, i) => i < 20 || stillOpen.has(`${sd} ${d.id}`)) });
      const waiting = landingOf(values, m, sd, listing, now).map((w) => ({
        task: w.task, state: w.state, accepted_at: w.at, waited_ms: Math.max(0, now - (Date.parse(w.at) || now)), line: `${w.task}: ${w.say}`,
      }));
      if (waiting.length) landing.push({ spacedock: name, path, waiting });
    }
    out.push({ fleet: fleetOf(m, here), ok: true, err: "", json: { decisions, answered, work: [], landing, unsynced: [] } });
  }
  return out;
}

// ------------------------------------------------------------------------------------------- fleets and machines

/**
 * The fleet listing as `fleetChoices` (fleetsel.js) reads `fleet ls`: this machine as "local", every machine that has put
 * a state value, reachable by its own word, a container behind the Mac marked hosted (`fc-` names, as the pages call them).
 */
export function liveFleetListing(values, { here, silent = null } = {}) {
  const fleets = [];
  const seen = new Set();
  const add = (name, f) => { if (!seen.has(name)) { seen.add(name); fleets.push({ name, ...f }); } };
  const mine = obj(values.get("fleet", key(here, "_", "machine")));
  add("local", { local: true, version: str(mine.version) || null, reachable: true, compatible: true });
  for (const k of values.keys("fleet").sort()) {
    const p = splitKey(k);
    if (p?.id !== "machine" || p.machine === here) continue;
    const v = obj(values.get("fleet", k));
    add(p.machine, { local: false, version: str(v.version) || null, reachable: v.reachable !== false && !silent?.has(p.machine), compatible: true,
      ...(/^fc-/.test(p.machine) ? { hosted: true } : {}) });
  }
  return { fleets, unreachable: [] };
}

// time (its "as of"); null when its watcher never said. The pages read this, not this window's own probes.
export const ONLINE_PASS_MS = 10 * 60 * 1000;
// Supervisor's review (message 8): a machine whose core is connected is never Offline. Online when reachable; with no
// watcher pass within ONLINE_PASS_MS it is still online ("Reachable") but stale, and its old stats are not shown.
function onlineOf(v) {
  return v.reachable !== false;
}
function staleOf(v, asOf) {
  if (v.reachable === false) return false;
  const at = Date.parse(str(v.watcher?.lastPassAt));
  return !Number.isFinite(at) || (asOf ?? Date.now()) - at > ONLINE_PASS_MS;
}
export function liveMachineRows(values, { here, silent = null, heardText = () => "not heard from" } = {}) {
  const rows = [];
  for (const k of values.keys("fleet").sort()) {
    const p = splitKey(k);
    if (p?.id !== "machine") continue;
    const v = obj(values.get("fleet", k));
    const os = v.os === "darwin" ? "macOS" : v.os === "win32" ? "Windows" : v.os ? "Linux" : "";
    const isHere = p.machine === here;
    // Task P30.SS1.SH1.T32: every machine's value says it is reachable, for it puts that itself. One not heard from is not
    // online, and says since when; its last figures are not shown.
    const unheard = !isHere && silent?.has(p.machine);
    const state = unheard ? heardText(silent.get(p.machine)) : v.reachable === false ? "unreachable" : "connected";
    rows.push({
      name: p.machine, host: p.machine, user: "", port: 0, sudo: false, os, version: str(v.version),
      desc: isHere ? "This machine: you are on it" : `Terminal core machine · ${state}`,
      local: isHere, here: isHere, herdr: true, state: isHere ? "here" : state,
      online: isHere ? true : !unheard && onlineOf(v), ...(unheard ? { unheard: true } : {}),
      stale: isHere ? false : staleOf(v, values.asOf),
      ...(v.stats && !unheard && (isHere || !staleOf(v, values.asOf)) ? { stats: v.stats } : {}), label: isHere ? p.machine : p.machine,
    });
  }
  return rows.sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------------------------------- spacedocks and plans

/** A plan item as the pages read it: the `tasks` value, with its hold put back from the `decisions` value. */
function planItemOf(values, m, sd, id, v) {
  if (!v.held) return { ...v };
  const h = obj(values.get("decisions", key(m, sd, id)));
  const { kind, id: _i, title: _t, status: _s, priority: _p, parent: _pa, ...hold } = h;
  const { held, ...rest } = v;
  return { ...rest, hold: { ...hold, ...(held && !hold.state ? { state: held } : {}) } };
}

/**
 * What waits to land in one spacedock: [{ task, state, at, say }]. Task P30.SS1.SH1.T27: the landing queue itself, which its
 * watcher puts in the listing. The `dock` value holds what the records said, and a landing whose end was never recorded stayed
 * there for good (171 on 24 Dec, with nothing in any queue): from a watcher that does not put the queue yet, only an accepted
 * Task that is not done and whose landing moved within a day counts.
 */
const LANDING_MOVES_MS = 24 * 60 * 60 * 1000;
function landingOf(values, m, sd, listing, now) {
  if (Array.isArray(listing.landing))
    return listing.landing.map((w) => ({ task: str(w.task), state: str(w.state) || "queued", at: str(w.accepted_at), say: str(w.reason) || str(w.step) || (w.state === "stuck" ? "stuck" : "waiting to land") }));
  return arr(obj(values.get("spacedocks", key(m, sd, "dock"))).landing)
    .filter((w) => { const x = obj(values.get("tasks", key(m, sd, str(w.task)))); return Boolean(x.accepted) && x.status !== "done" && now - (Date.parse(w.at) || 0) < LANDING_MOVES_MS; })
    .map((w) => ({ task: str(w.task), state: w.stuck ? "stuck" : str(w.step) || "queued", at: str(w.queuedAt), say: w.stuck ? "stuck" : str(w.step) || "waiting to land" }));
}

/**
 * One agent value as the roster a project lists: its name, class, rank, task and what it last said. `liveStatus` is the
 * status the machine's watcher put on it from its terminal list (src/livestore-agents.ts), and nothing else: what a
 * report last said ("working") does not say a terminal is still there, and a page that guessed it would count agents
 * that are gone. The watcher takes the status off an agent whose terminal ends.
 */
/**
 * Task P30.SS1.SH1.T13: whether the agent value at `p` (a splitKey) is another machine's agent seen from here: its terminal
 * names that machine ("mac/t2p0") and that machine put its own value for the same task. Every machine of the fleet puts
 * such an echo, and counting them listed one agent once per machine. An echo whose owner put nothing still counts.
 * The watcher names an echo with its machine ("<task>@mac", src/livestore-agents.ts; "@" is "_" in the key, so the task the
 * value names is read, not the key); an older one used the bare task.
 * Task P30.SS1.SH1.T32: a machine that keeps a summary of the project says itself which agents it runs. One it does not list
 * has ended, whatever another machine still says of it: a container's old word showed this machine's ended agent as running.
 * While the store is away (`values.away`, pageValues) this machine's own core knows better than what the owner last put.
 */
export function agentEcho(values, p, v) {
  const t = str(v?.terminal);
  const cut = t.indexOf("/");
  if (cut <= 0) return false;
  const owner = t.slice(0, cut);
  if (owner === p.machine) return false;
  const named = str(v?.task);
  const own = named.endsWith(`@${owner}`) ? named.slice(0, -owner.length - 1) : p.id;
  const its = values.get("agents", key(owner, p.spacedock, own));
  if (values.away && values.away === p.machine) return Boolean(its?.live);
  if (its != null) return true;
  if (headOf(values, `${owner}.${p.spacedock}`) && keepsSummaries(values, owner)) return true;
  // No value from the owner: the echo of the first machine (in name order) that put it stands for all of them.
  for (const m of machinesWithValues(values)) {
    if (m >= p.machine) break;
    if ([own, `${own}_${owner}`].some((id) => str(values.get("agents", key(m, p.spacedock, id))?.terminal) === t)) return true;
  }
  return false;
}
// The machines that put any value, in name order, read again only when the agents change.
const MACHINES = new WeakMap();
function machinesWithValues(values) {
  const rev = typeof values.revOf === "function" ? values.revOf("agents") : null;
  const had = MACHINES.get(values);
  if (had && had.rev === rev && rev != null) return had.list;
  const set = new Set();
  for (const k of values.keys("agents")) { const p = splitKey(k); if (p) set.add(p.machine); }
  const list = [...set].sort();
  MACHINES.set(values, { rev, list });
  return list;
}

/** Task P30.SS1.SH1.T13: whether an `agents` value is an agent at all: a Task's quota record alone (task, time, quota) is not. */
export function isAgentValue(v) {
  return Boolean(v && (v.name || v.terminal || v.class || v.rank || v.session || v.dispatchedAt || v.live));
}

/**
 * An agent's terminal as this window names it: on another machine, with that machine before it. A bare "t1" of the Mac was
 * looked up among this machine's own terminals, and whatever ran in this machine's t1 made the Mac's ended agent look at work
 * (task P30.SS1.SH1.T13).
 */
const addressOn = (terminal, fleet) => {
  const a = str(terminal);
  return !a ? undefined : fleet === "local" || fleet == null || a.includes("/") ? a : `${fleet}/${a}`;
};
/** An agent just sent out has no terminal in the list yet; after this long without one it has ended. */
export const STARTING_MS = 5 * 60 * 1000;
/** `ended`: no terminal runs it, it does not sleep and it was not just sent out. Its last report may still say "paused" for weeks. */
export function liveAgentRow(v, fleet, now = Date.now()) {
  const status = v.gone ? null : (v.live?.status ?? null);
  const starting = now - (Date.parse(v.dispatchedAt ?? "") || 0) < STARTING_MS;
  return {
    name: str(v.name) || str(v.task), class: str(v.class) || "claude-code", role: str(v.rank), task: str(v.task),
    commander: v.rank === "build" || v.rank === "commander" || v.rank === "captain", launched: "fleetcommand", fleet,
    state: str(v.state), line: str(v.line), at: str(v.reportAt) || str(v.at), address: addressOn(v.terminal, fleet),
    // What it last said with `fleetctl report` (task P30.SS1.SH1.T70): the agents view and the Dashboard show it.
    ...(v.reportAt ? { report: { state: v.unknown === true ? "unknown" : str(v.state), line: str(v.line), at: str(v.reportAt) } } : {}),
    asleep: Boolean(v.asleep), ...(v.asleep ? { asleepSince: str(v.sleptAt) || str(v.at) } : {}), ...(!status && !v.asleep && starting ? { starting: true } : {}), gone: Boolean(v.gone), ended: !status && !v.asleep && !starting, liveStatus: status,
  };
}

/**
 * Every spacedock of the fleet once, with what a page needs of it (the shape `listSpacedockGroups` and `loadProject`
 * give together, less what the store does not hold yet: spacedock detail from `screen snapshot`, agent terminals).
 * `build(planItems, extra)` is lib.js's buildPlanView; `slug(fleet, name)` its spacedockSlug.
 */
/** The spacedock token a key of the `tasks`, `decisions`, `spacedocks` or `agents` bucket belongs to, or null. */
export const spacedockOfKey = (k) => splitKey(k)?.spacedock ?? null;

/**
 * `cache` (a Map the caller keeps) and `dirty` (the spacedock tokens whose values changed since the last call, or null for
 * all) make this incremental: a spacedock that did not change, and still shows the same machine's copy, is not built again.
 * A plan of several hundred tasks costs real time on every pushed change otherwise.
 */
export function liveProjects(values, opts) {
  const steps = liveProjectSteps(values, opts);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/**
 * Task P30.SS1.SH1.T13: liveProjects one spacedock at a time. A generator that yields after each spacedock it builds (a
 * cached one costs nothing) and returns the list; lib.js runs it a slice at a time, off any draw, because the window's
 * runtime cuts off a slice that runs too long ("This view could not be re-rendered … interrupted") and the whole build of
 * a real fleet is several seconds there.
 */
export function* liveProjectSteps(values, { here, build, slug, normalizeAgent, fleetLabelOf = (f) => f, cache = null, dirty = null }) {
  // Every machine's copy of every spacedock, as every machine's own listing gives them today: the pages choose which copy
  // counts (lib.js taskCopies, the plan write time), the same code as before.
  const known = knownMachines(values);
  const shown = (m) => known.size === 0 || known.has(m);
  const ck = (m, sd) => `${m}\0${sd}`;
  const copies = new Map(); // "<machine>\0<spacedock>" -> [machine, spacedock]
  for (const bucket of ["tasks", "spacedocks"])
    for (const k of values.keys(bucket)) {
      const p = splitKey(k);
      if (!p || p.spacedock === "_" || !shown(p.machine)) continue;
      if (bucket === "tasks" ? p.id !== "plan" : p.id !== "listing") continue;
      if (!copies.has(ck(p.machine, p.spacedock))) copies.set(ck(p.machine, p.spacedock), [p.machine, p.spacedock]);
    }
  const stale = (m, sd) => !cache || !dirty || dirty.has(sd) || !cache.has(ck(m, sd));
  // Tasks and agents by (machine, spacedock), one pass over each bucket, for the copies to build.
  const items = new Map(), agents = new Map();
  const bySd = (map, m, sd) => map.get(ck(m, sd)) ?? map.set(ck(m, sd), []).get(ck(m, sd));
  let seen = 0;
  for (const [k, v] of values.entries("tasks")) {
    if (++seen % 2000 === 0) yield { scanning: seen };
    const p = splitKey(k);
    if (!p || !v || p.id === "plan" || !copies.has(ck(p.machine, p.spacedock)) || !stale(p.machine, p.spacedock)) continue;
    bySd(items, p.machine, p.spacedock).push([p.id, v]);
  }
  // Each task's proof as the newest word of any machine has it (task P29.SS2.SH1.T1): the agent may run on one machine and
  // the accept on another, and the agent may be closed by then.
  const proofs = new Map(); // spacedock token -> { task: proof }
  for (const [k, v] of values.entries("agents")) {
    const p = splitKey(k);
    if (p && v?.proof && v.task && shown(p.machine)) {
      const of = proofs.get(p.spacedock) ?? proofs.set(p.spacedock, {}).get(p.spacedock);
      if (str(v.proof.at) >= str(of[v.task]?.at)) of[v.task] = v.proof;
    }
    if (!p || !v || !copies.has(ck(p.machine, p.spacedock)) || !stale(p.machine, p.spacedock) || agentEcho(values, p, v)) continue;
    bySd(agents, p.machine, p.spacedock).push([p, v]);
  }
  const out = [];
  yield { scanned: true };
  if (cache) for (const c of [...cache.keys()]) if (!copies.has(c)) cache.delete(c);
  for (const [m, sd] of [...copies.values()].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
    if (!stale(m, sd)) { out.push(cache.get(ck(m, sd)).project); continue; }
    const listing = obj(values.get("spacedocks", key(m, sd, "listing")));
    const meta = obj(values.get("tasks", key(m, sd, "plan")));
    const name = str(listing.name) || sd;
    const fleet = fleetOf(m, here);
    const planItems = [];
    for (const [id, v] of bySd(items, m, sd)) {
      const x = planItemOf(values, m, sd, id, v);
      if (x && x.id != null) planItems.push(x);
      if (planItems.length % 800 === 0) yield { reading: sd };
    }
    // The store gives a plan's items in the order they last changed. They are put in the order of their ids, the order they were
    // made in, so siblings the owner never moved stand still, and alike on every machine (task P30.SS1.SH1.T62).
    const place = new Map(planItems.map((x) => [x, idPlace(x.id)]));
    planItems.sort((a, b) => { const p = place.get(a), q = place.get(b); return p < q ? -1 : p > q ? 1 : 0; });
    yield { built: sd };
    const view = build(planItems, {
      ships: arr(listing.ships), berths: arr(listing.berths), holds: [], health: listing.health ?? null,
      reservations: arr(listing.reservations), machine: fleet === "local" ? "" : fleet,
    });
    const roster = bySd(agents, m, sd).filter(([, v]) => !v.gone && isAgentValue(v)).map(([, v]) => liveAgentRow(v, fleet));
    const normalized = roster.map((a) => normalizeAgent(a, fleet));
    const project = {
      name, slug: slug(fleet, name), dupe: false, path: str(listing.path), dir: str(listing.path), portable: str(listing.portable), remote: str(listing.remote), strays: [],
      fleet, fleetName: fleetLabelOf(fleet), fleetLabel: fleetLabelOf(fleet), local: fleet === "local", exists: listing.missing !== true,
      missing: Boolean(listing.missing), status: "active", desc: str(meta.title), registered_at: null, writable: true, machines: [],
      agents: normalized, planItems, sprints: planItems.filter((x) => x.level === "sprint"), spaceStations: view.spaceStations, ships: view.ships,
      berths: arr(listing.berths), director: listing.director ?? null, sources: [], skillSources: [], holds: [], health: listing.health ?? null, tasks: view.tasks,
      planAt: Number.isFinite(listing.planAt) ? new Date(listing.planAt).toISOString() : null, memory: null,
      // What it lacks of an approved spec and a real breakdown (task P30.SS1.SH1.T40): { held, line }, or null.
      planGate: listing.planGate ?? null,
      proofs: proofs.get(sd) ?? {},
      // How many items there are by "<level>:<status>", where the machine puts a summary: `planItems` may be its short rows.
      counts: obj(headOf(values, `${m}.${sd}`)).counts ?? null,
      // How many of its tasks are finished with no date; `planItems` holds them only once its own plan was read.
      undated: obj(headOf(values, `${m}.${sd}`)).undated ?? 0,
      // The open Tasks and Planets by the summary, for where its rows are not read (task P39.SS2.SH1.T3).
      unfinished: obj(headOf(values, `${m}.${sd}`)).unfinished ?? null,
      // The agents' state as the store holds it, by name: liveAgent (lib.js) reads it where no terminal is known.
      liveAgents: Object.fromEntries(normalized.filter((a) => a.liveStatus).map((a) => [a.name, { status: a.liveStatus, address: a.address, fleet }])),
    };
    cache?.set(ck(m, sd), { m, project });
    out.push(project);
    yield { machine: m, spacedock: sd };
  }
  return out;
}

const OPEN_REPORTS = new Set(["paused", "needs-decision", "unknown", "blocked"]);
/**
 * `fleetctl status --json` of each machine, from the `agents` values (task P26.SS4.SH1.T2): [{ fleet, list }], `list` the
 * spacedocks of that machine as { spacedock, path, inFlight: [{ id, open: [{ state, line, at }], last: { line, at } }] }.
 * A task's last report is its agent's; the report is open while it says the Commander paused, asks or is stuck.
 */
export function liveStatuses(values, { here } = {}) {
  const known = knownMachines(values);
  const per = new Map(); // machine -> spacedock token -> Map(task -> in-flight entry)
  for (const [k, v] of values.entries("agents")) {
    const p = splitKey(k);
    if (!p || !v || v.gone || !v.task || p.spacedock === "_" || (known.size && !known.has(p.machine)) || agentEcho(values, p, v)) continue;
    const bySd = per.get(p.machine) ?? per.set(p.machine, new Map()).get(p.machine);
    const tasks = bySd.get(p.spacedock) ?? bySd.set(p.spacedock, new Map()).get(p.spacedock);
    const at = str(v.reportAt) || str(v.at);
    const report = { state: v.unknown === true ? "unknown" : str(v.state), line: str(v.line), at };
    const entry = { id: str(v.task), open: OPEN_REPORTS.has(report.state) ? [report] : [], last: { line: report.line, at } };
    const had = tasks.get(entry.id);
    if (!had || at >= str(had.last.at)) tasks.set(entry.id, entry);
  }
  const out = [];
  for (const [m, bySd] of [...per].sort((a, b) => a[0].localeCompare(b[0]))) {
    const list = [...bySd].sort((a, b) => a[0].localeCompare(b[0])).map(([sd, tasks]) => {
      const listing = obj(values.get("spacedocks", key(m, sd, "listing")));
      return { spacedock: str(listing.name) || sd, path: str(listing.path), inFlight: [...tasks.values()] };
    });
    out.push({ fleet: fleetOf(m, here), list });
  }
  return out;
}

/** The ledger records of a spacedock per UTC day (the `activity` value), as the `{ ts }` list the Dashboard counts. */
export function liveEvents(values, { here, sinceMs = 0, now = Date.now() } = {}, project) {
  const sd = token(project?.name);
  const m = project?.fleet === "local" || project?.fleet == null ? here : project.fleet;
  const v = obj(values.get("spacedocks", key(m, sd, "activity")));
  const out = [];
  for (const [day, kinds] of Object.entries(obj(v.days))) {
    // Noon of a UTC day that has begun may be tomorrow here: in the evening today's newest records were then on no day of the
    // chart, which said "0 events" until midnight (task P30.SS2.SH2.T1). Nothing is recorded later than now.
    const ts = Math.min(Date.parse(`${day}T12:00:00Z`), now);
    if (!Number.isFinite(ts) || ts < sinceMs) continue;
    const n = Object.values(obj(kinds)).reduce((t, x) => t + (Number(x) || 0), 0);
    // One record per day, shared by its count: a new object and date text per record ran past the runtime's limit on the
    // PC (39,000 records), which ended the Dashboard's first load (task P30.SS1.SH1.T13).
    const rec = { ts: new Date(ts).toISOString() };
    for (let i = 0; i < n; i++) out.push(rec);
  }
  return out;
}

/** `assimilation list --json` of each machine, from the `assimilations` values: [{ fleet, items }]. */
export function liveAssimilations(values, { here } = {}) {
  const by = new Map();
  for (const [k, v] of values.entries("assimilations")) {
    const p = splitKey(k);
    if (!p || !v) continue;
    (by.get(p.machine) ?? by.set(p.machine, []).get(p.machine)).push(v);
  }
  return [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([m, items]) => ({ fleet: fleetOf(m, here), items }));
}

// ------------------------------------------------------------------------------------------- the Mailbox

/**
 * The conversation of one project as `loadConversation` gives it, from the open questions and approvals the store holds
 * (`asks-<sender>` and `approval-<id>` values): only what waits on the owner is there, so only that is listed.
 */
const ASKS = new WeakMap();
/** The questions and approvals by "<machine>.<spacedock>", worked out again only when a decision changed. */
function asksOf(values) {
  const rev = typeof values.revOf === "function" ? values.revOf("decisions") : null;
  const had = ASKS.get(values);
  if (had && rev != null && had.rev === rev) return had.by;
  const by = new Map();
  for (const [k, v] of values.entries("decisions")) {
    if (v?.kind !== "asks" && v?.kind !== "approval") continue;
    const p = splitKey(k);
    if (!p) continue;
    const g = `${p.machine}.${p.spacedock}`;
    (by.get(g) ?? by.set(g, []).get(g)).push(v);
  }
  ASKS.set(values, { rev, by });
  return by;
}
const HELD_FOR = new WeakMap();
/** The approvals that have a decision (its hold names them, src/approvals.ts): that decision is what waits. */
function heldApprovals(values) {
  const rev = typeof values.revOf === "function" ? values.revOf("decisions") : null;
  const had = HELD_FOR.get(values);
  if (had && rev != null && had.rev === rev) return had.ids;
  const ids = new Set();
  for (const [, v] of values.entries("decisions")) {
    if (typeof v?.source === "string" && v.source.startsWith("approval:")) ids.add(v.source.slice(9));
    if (v?.kind === "approval" && v.hold) ids.add(String(v.id));
  }
  HELD_FOR.set(values, { rev, ids });
  return ids;
}
export function liveConversation(values, { here }, project) {
  const sd = token(project?.name);
  const m = project?.fleet === "local" || project?.fleet == null ? here : project.fleet;
  const events = [];
  for (const v of asksOf(values).get(`${m}.${sd}`) ?? []) {
    if (v.kind === "asks") {
      for (const q of arr(v.open)) events.push({ id: q.id, ts: q.ts, kind: "message.say", type: "message", from: str(v.from), to: "ty", text: str(q.text), thread: q.id, task: q.task ?? null, src: project.slug });
    } else if (v.kind === "approval" && v.status === "pending") {
      events.push({ id: v.id, ts: v.ts, kind: "approval.ask", type: "approval", approvalId: v.id, from: str(v.from), to: "ty", text: str(v.prompt), hold: heldApprovals(values).has(String(v.id)), thread: v.id, task: v.task ?? null, src: project.slug });
    }
  }
  events.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  // The pieces of one older answer are one message here too, so NEED YOU says what the chat shows (task P30.SS2.SH4.T10).
  return { events: joinPieces(events, { threads: false }), send: project.slug, copies: [project.slug], many: false, key: null };
}

// ------------------------------------------------------------------------------------------- Machines, Bugs, Ship's Log, Topology
// Task P26.SS4.SH1.T3.

/** The machines the store knows, this one first: every machine that put a state value. */
function machinesOf(values, here) {
  return [...knownMachines(values)].sort((a, b) => Number(b === here) - Number(a === here) || a.localeCompare(b));
}

/**
 * `bug list --json` of each machine, from the `bugs` values: [{ fleet, ok, json: { bugs }, err, unsent, unread }]. Each bug
 * comes with the state src/bugs.ts viewOf gave it on its own machine (task P30.SS2.SH2.T2); only one put without a state has
 * it read from its Task. `unsent`: the machine never said that its bugs were sent, so its list says nothing; its own value (`self`)
 * says why (readstate.js feedState: still in its first pass, or an older build). `unread`: its projects whose bugs it could not read.
 */
export function liveBugs(values, { here } = {}) {
  const by = new Map(machinesOf(values, here).map((m) => [m, []]));
  const sent = new Map(); // machine -> the names of its unread projects
  for (const [k, b] of values.entries("bugs")) {
    const p = splitKey(k);
    if (!p || !b || typeof b !== "object") continue;
    if (p.spacedock === "_") {
      if (p.id === "sent") sent.set(p.machine, arr(b.unread).map(str));
      continue;
    }
    if (b.state) {
      (by.get(p.machine) ?? by.set(p.machine, []).get(p.machine)).push({ ...b });
      continue;
    }
    const t = obj(values.get("tasks", key(p.machine, p.spacedock, str(b.task))));
    const status = t.status ? str(t.status) : "missing";
    (by.get(p.machine) ?? by.set(p.machine, []).get(p.machine)).push({
      ...b, task_status: status, task_title: t.title == null ? null : str(t.title),
      state: status === "done" ? "closed" : status === "doing" || status === "review" ? "fixing" : "open",
      closed: status === "done" ? (t.completed ?? null) : null,
    });
  }
  const self = (m) => obj(values.get("fleet", key(m, "_", "machine")));
  return [...by].map(([m, bugs]) => (self(m).reachable !== false
    ? { fleet: fleetOf(m, here), ok: true, json: { bugs }, err: "", unsent: !sent.has(m), unread: sent.get(m) ?? [], self: self(m) }
    : { fleet: fleetOf(m, here), ok: false, json: null, err: "not reachable" }));
}

// The Ship's Log's names and ranks (src/ships-log.ts nameOf, agentRank, parentOf).
const LOG_HUMANS = new Set(["admiral", "ty", "fleet-admiral", "owner"]);
const LOG_FIRST_MATES = new Set(["supervisor", "firstmate", "first-mate", "fm"]);
export function logName(raw) {
  const s = str(raw);
  const n = s.startsWith("cmd-") ? s.slice(4) : s;
  const low = n.toLowerCase();
  return LOG_HUMANS.has(low) ? "admiral" : LOG_FIRST_MATES.has(low) ? "first-mate" : n;
}
export function logRank(raw) {
  const n = logName(raw);
  if (n === "admiral") return "fleet-admiral";
  if (n === "first-mate") return "first-mate";
  if (n.startsWith("captain-")) return "captain";
  if (/\.TG\d+$/.test(n)) return "fighter";
  if (/\.T\d+$/.test(n)) return "commander";
  return "agent";
}
const LOG_LABEL = { "fleet-admiral": "Fleet Admiral", "first-mate": "First Mate", captain: "Captain", commander: "Commander", fighter: "Fighter", agent: "Agent" };
const LOG_ORDER = ["fleet-admiral", "first-mate", "captain", "commander", "fighter", "agent"];
/**
 * The Ship of a Task, or of a work item's Task, where the plan of its copy has it: one that was moved keeps its id (task
 * P33.SS1.SH2.T5). "" when its value is not here (a finished one of a project not in view).
 */
function plannedShip(values, machine, sd, id) {
  const at = (x) => obj(values.get("tasks", key(machine, sd, x)));
  const v = at(id);
  return str(v.level === "item" ? at(str(v.parent)).parent : v.parent);
}

// What the chat file of a copy holds too (src/chat-log.ts): messages, approvals and reports.
const CHAT_KINDS = new Set(["message.say", "approval.ask", "approval.decide", "ship.report"]);
/**
 * One copy's newest messages, approvals and reports as ledger records (lib.js mapLedgerEvents reads them), oldest first, from
 * the `log` values: what `screen events` printed for another machine's copy (task P30.SS1.SH1.T13, message 29).
 */
export function liveLogRecords(values, { here } = {}, project) {
  const sd = token(project?.name);
  const m = project?.fleet === "local" || project?.fleet == null ? here : project.fleet;
  const out = [];
  for (const [k, v] of values.entries("log")) {
    const p = splitKey(k);
    if (!p || !v || typeof v !== "object" || p.spacedock !== sd || p.machine !== m || !CHAT_KINDS.has(v.kind)) continue;
    const text = str(v.text);
    out.push({
      id: v.id, ts: v.ts, kind: v.kind, actor: str(v.from),
      data: {
        from: v.from, to: v.to, text, line: text, prompt: text, task: v.task ?? null, state: v.state, decision: v.state, by: v.from,
        ...(v.thread ? { thread: v.thread } : {}), ...(v.request ? { request: v.request } : {}),
      },
    });
  }
  return out.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

const INBOX_STATE = { "inbox.delivered": "delivered", "inbox.completed": "completed", "inbox.cancelled": "cancelled" };
const INBOX_STEP = { delivered: 1, completed: 2, cancelled: 3 };
/** Said for a message whose receipt was written by a fleetctl that did not put the words in the log. */
export const NO_INBOX_WORDS = "(sent with an older fleetctl: its words are not in the live store)";
/**
 * What was sent to the inbox of `task` of the project `name`, on every machine, from the `log` values, oldest first (task
 * P30.SS1.SH1.T26): the fields of `fleetctl inbox list --all --json` the chat draws, and the `machine` whose inbox holds it.
 * One carried to its agent's machine is in both machines' inboxes under one request id, and is one message (T85).
 */
export function liveInbox(values, name, task) {
  const sd = token(name), want = str(task).toLowerCase();
  const sent = [], states = new Map();
  for (const [k, v] of values.entries("log")) {
    if (!v || typeof v !== "object" || !str(v.kind).startsWith("inbox.") || str(v.task).toLowerCase() !== want) continue;
    const p = splitKey(k);
    if (!p || p.spacedock !== sd) continue;
    if (v.kind === "inbox.accepted") sent.push({ v, machine: p.machine });
    else if (v.request && INBOX_STATE[v.kind]) {
      const s = INBOX_STATE[v.kind], had = states.get(v.request);
      if (!had || INBOX_STEP[s] > INBOX_STEP[had]) states.set(v.request, s);
    }
  }
  sent.sort((a, b) => str(a.v.ts).localeCompare(str(b.v.ts)));
  const seen = new Set();
  return sent.filter(({ v }) => {
    if (!v.request) return true;
    if (seen.has(v.request)) return false;
    seen.add(v.request);
    return true;
  }).map(({ v, machine }) => ({
    id: str(v.id), machine, request: str(v.request), from: str(v.from) || "supervisor", acceptedAt: str(v.ts), line: str(v.text) || NO_INBOX_WORDS,
    state: v.request ? states.get(v.request) ?? "accepted" : null,
  }));
}

/** One Ship's Log line value as the page's entry (src/ships-log.ts LogEntry), or null when the page shows no such line. */
function logEntry(v, parentOf) {
  const kind = str(v.kind), text = str(v.text), id = str(v.id), ts = str(v.ts);
  if (kind === "message.say") {
    if (!str(v.from) || !str(v.to) || !text) return null;
    return { id, ts, kind: "say", from: logName(v.from), to: logName(v.to), text };
  }
  if (kind === "ship.report") {
    if (!str(v.from) || !text) return null;
    const from = logName(v.from);
    return { id, ts, kind: "report", from, to: parentOf(from) ?? "admiral", text, ...(v.state ? { state: str(v.state) } : {}) };
  }
  // A question passed one level up (task P28.SS5.SH1.T1).
  if (kind === "question.up") {
    if (!str(v.from) || !str(v.to) || !text) return null;
    return { id, ts, kind: "report", from: logName(v.from), to: logName(v.to), text, ...(v.state ? { state: str(v.state) } : {}) };
  }
  if (kind.startsWith("supervisor.")) {
    const task = str(v.task);
    if (!task || !text) return null;
    return { id, ts, kind: "supervisor", from: "first-mate", to: logName(task), text, action: kind.slice(11), task };
  }
  if (kind === "inbox.delivered") {
    if (!str(v.to) || !text) return null;
    return { id, ts, kind: "order", from: logName(v.from || "first-mate"), to: logName(v.to), text, handled: false };
  }
  return null;
}

/**
 * The Ship's Log of each spacedock on each machine, from the `log` values: [{ fleet, spacedock, log: { nodes, entries } }]
 * (the shape `fleetctl shipslog --all` gives per spacedock, which the page's mergeLogs reads). The rank tree is built from
 * the lines as src/ships-log.ts builds it.
 */
export function liveShipsLog(values, { here } = {}) {
  const groups = new Map();
  for (const [k, v] of values.entries("log")) {
    const p = splitKey(k);
    if (!p || !v || typeof v !== "object") continue;
    const g = `${p.machine}\u0000${p.spacedock}`;
    (groups.get(g) ?? groups.set(g, { machine: p.machine, sd: p.spacedock, lines: [] }).get(g)).lines.push(v);
  }
  const out = [];
  for (const { machine, sd, lines } of groups.values()) {
    const captains = new Set();
    for (const v of lines) for (const x of [v.from, v.to, v.task]) if (x && logName(x).startsWith("captain-")) captains.add(logName(x).slice(8));
    const shipOf = (t) => plannedShip(values, machine, sd, t) || t.split(".").slice(0, -1).join(".");
    const parentOf = (name) => {
      switch (logRank(name)) {
        case "fleet-admiral": return null;
        case "first-mate": return "admiral";
        case "commander": return captains.has(shipOf(name)) ? `captain-${shipOf(name)}` : "first-mate";
        case "fighter": return name.split(".").slice(0, -1).join(".");
        default: return "first-mate";
      }
    };
    const entries = lines.map((v) => logEntry(v, parentOf)).filter(Boolean).sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    const names = new Set(["admiral"]);
    for (const e of entries) { names.add(e.from); names.add(e.to); }
    for (const n of [...names]) {
      if (logRank(n) === "commander" && captains.has(shipOf(n))) names.add(`captain-${shipOf(n)}`);
      if (logRank(n) !== "fleet-admiral" && parentOf(n) === "first-mate") names.add("first-mate");
      if (logRank(n) === "captain") names.add("first-mate");
    }
    const nodes = [...names].map((id) => {
      const mine = entries.filter((e) => e.from === id || e.to === id);
      const rank = logRank(id);
      return { id, rank, label: LOG_LABEL[rank], parent: parentOf(id), count: mine.length, ...(mine.length ? { last: mine.at(-1).ts } : {}) };
    });
    const have = new Set(nodes.map((n) => n.id));
    for (const n of nodes) while (n.parent !== null && !have.has(n.parent)) n.parent = parentOf(n.parent);
    nodes.sort((a, b) => LOG_ORDER.indexOf(a.rank) - LOG_ORDER.indexOf(b.rank) || a.id.localeCompare(b.id));
    const listing = obj(values.get("spacedocks", key(machine, sd, "listing")));
    out.push({ fleet: fleetOf(machine, here), spacedock: str(listing.name) || sd, token: sd, path: str(listing.path), log: { nodes, entries } });
  }
  return out.sort((a, b) => a.fleet.localeCompare(b.fleet) || a.spacedock.localeCompare(b.spacedock));
}

const AGENT_STATE = { working: "working", busy: "working", blocked: "blocked", idle: "idle", done: "idle", starting: "starting", error: "error", exited: "exited" };

/** One agent value as a topology agent (src/topology.ts TopologyAgent), or null for one with no terminal. */
function topologyAgent(v) {
  const address = str(v.terminal);
  // The watcher takes the status off an agent whose terminal ended: it is not running, as `topology` lists terminals only.
  if (!address || v.gone || !v.live?.status) return null;
  const status = str(v.live.status);
  const name = str(v.name) || str(v.task) || address;
  // The First Mate's value comes from the terminal list alone and has no rank; a Commander's rank is its template's ("build").
  const rank = /^first-mate(@|$)/.test(name) ? "first-mate" : ["captain", "fighter", "lieutenant", "admiral", "commodore"].includes(str(v.rank)) ? str(v.rank) : "commander";
  return { address, name, rank, task: str(v.task), state: AGENT_STATE[status] ?? "unknown", status };
}

/**
 * `fleetctl topology --json`'s fleets, from the live values: each machine is a fleet (this one "local"), its spacedocks from
 * their listings, each listing's Ships with the agents of that Ship by rank, and the First Mate. Agents with no terminal (a
 * torn-down or not yet started agent) are not listed, as the program lists terminals only.
 */
export function liveTopology(values, { here, silent = null, heardText = () => "not heard from" } = {}) {
  const fleets = [];
  for (const m of machinesOf(values, here)) {
    const mv = obj(values.get("fleet", key(m, "_", "machine")));
    const unheard = silent?.has(m);
    const reachable = mv.reachable !== false && !unheard;
    const f = { name: fleetOf(m, here), local: m === here, reachable, spacedocks: [], counts: { spacedocks: 0, ships: 0, captains: 0, commanders: 0, fighters: 0 } };
    if (!reachable) { f.reason = unheard ? heardText(silent.get(m)) : "not reachable"; if (unheard) f.unheard = true; fleets.push(f); continue; }
    f.first_mate = null;
    const byShip = new Map();
    for (const k of values.keys("agents").sort()) {
      const p = splitKey(k);
      if (!p || p.machine !== m) continue;
      const raw = obj(values.get("agents", k));
      if (agentEcho(values, p, raw)) continue;
      const a = topologyAgent(raw);
      if (!a) continue;
      if (a.rank === "first-mate" && !a.name.includes("@")) { f.first_mate ??= a; continue; }
      // The Ship it was sent out for, unless its Task was moved since.
      const now = (a.rank === "commander" || a.rank === "fighter") && a.task ? plannedShip(values, m, p.spacedock, a.task) : "";
      const g = `${p.spacedock}\u0000${now || str(raw.ship)}`;
      (byShip.get(g) ?? byShip.set(g, []).get(g)).push(a);
    }
    for (const k of values.keys("spacedocks").sort()) {
      const p = splitKey(k);
      if (!p || p.machine !== m || p.id !== "listing") continue;
      const l = obj(values.get("spacedocks", k));
      const d = { name: str(l.name) || p.spacedock, path: str(l.path), exists: l.missing !== true, admirals: [], commodores: [], ships: [], loose: [] };
      const shipIds = new Set();
      for (const s of arr(l.ships)) {
        const id = str(s?.id);
        if (!id) continue;
        shipIds.add(id);
        const agents = byShip.get(`${p.spacedock}\u0000${id}`) ?? [];
        d.ships.push({
          id, status: s.status, branch: str(s.branch), commanding_officer: s.commanding_officer ?? { rank: agents.some((a) => a.rank === "captain") ? "captain" : "commander" },
          captain: agents.find((a) => a.rank === "captain") ?? null, commanders: agents.filter((a) => a.rank === "commander"), fighters: agents.filter((a) => a.rank === "fighter"),
          ...(s.verification ? { verification: s.verification } : {}),
        });
      }
      for (const [g, agents] of byShip) if (g.startsWith(`${p.spacedock}\u0000`) && !shipIds.has(g.slice(p.spacedock.length + 1))) d.loose.push(...agents);
      // An Admiral and a Commodore hold no Ship: each has its own list, as `topology` gives them.
      d.admirals = d.loose.filter((a) => a.rank === "admiral");
      d.commodores = d.loose.filter((a) => a.rank === "commodore");
      d.loose = d.loose.filter((a) => a.rank !== "admiral" && a.rank !== "commodore");
      for (const a of d.loose) if (a.rank === "commander" || a.rank === "captain" || a.rank === "fighter") f.counts[`${a.rank}s`]++;
      f.spacedocks.push(d);
      f.counts.spacedocks++;
      f.counts.ships += d.ships.length;
      for (const s of d.ships) { f.counts.captains += s.captain ? 1 : 0; f.counts.commanders += s.commanders.length; f.counts.fighters += s.fighters.length; }
    }
    fleets.push(f);
  }
  return fleets;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./livepages.js";
import { registerMod } from "./modreg.js";
registerMod("livepages", SELF_MOD);
