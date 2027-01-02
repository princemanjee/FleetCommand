// The opened pages' caches (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): "cash the pages ... like web sites have
// been doing". Each opened page (and project, where the page shows one) keeps its data in a small copy of its own under
// <fleet home>/live/pages/<name>/, with how far each of its reads had come. Opening the page puts that copy into the
// window's values at once; the next read then brings only what changed. A page that is not open loads nothing.
//
// What every page shares (pagereads.js BASE) is a cache of its own, "base". The window's parts (files, its clock, what is on
// screen) come in as functions; livestart.js passes them.
import { BASE, headOf, keepsSummaries, cacheName, chatCache, chatReads, CHAT_LINES, inReads, isOver, isWhole, itemKey, keyMatches, olderReads, olderSummaryReads, openReads, pickReads, planReadsOf, planetReadsOf, readsOf, readsPlan, readsProject, summedCopies, ticketReads, SMALL_PLAN, WASTE_LIST } from "./pagereads.js";
import { liveTmpName, PART_CHARS, readSaved } from "./livestore.js";
import { copyMeta, copyPartsSliced, loadCopySliced } from "./localcopy.js";
import { splitKey, token } from "./livestore-read.js";
import { bareWaste, spendReadOf } from "./livepages.js";

export const BASE_NAME = "base";
/**
 * The answered decisions of the machines with an older watcher: nothing a first draw shows. Their ended agents stay in what
 * every page shares: without them an ended one counted as running. A cache of its own, loaded after the page is drawn (task
 * P30.SS1.SH1.T19). Where those reads had come to is kept here: a window without this cache reads them whole.
 */
export const OLDER_NAME = "base-older";

/**
 * A page that loads a project's Tasks keeps their long texts, and decisions answered over two days ago, in a second cache
 * loaded after the first draw: they are three quarters of it (3 of 4.2 MB for FleetCommand on 24 Dec), and with them in, the
 * PC drew Board and Activity after 1.2 s (task P30.SS1.SH1.T19). A Task without its texts says so with `cut`. How far the
 * reads of both had come is kept with the texts, so a window without them reads the Tasks whole.
 */
const TEXTS = ["desc", "detail", "detail_sources"];
export const textName = (name) => `${name.slice(0, 114)}--text`;
const DAY = 86400000;
const long = (bucket, v, at) => (bucket === "tasks" ? TEXTS.some((f) => v?.[f] != null)
  : isOver(bucket, v) && at - Date.parse(v?.answer?.at ?? "") > 2 * DAY);
const cutTask = (v) => { const o = { ...v, cut: true }; for (const f of TEXTS) delete o[f]; return o; };
const textsOf = (v) => Object.fromEntries(TEXTS.filter((f) => v?.[f] != null).map((f) => [f, v[f]]));

/**
 * What the summaries say of the decisions: { open, recent } as keys, and the machines `without` a summary their watcher keeps
 * (an older one) though they list spacedocks; `leftover` are those of them with an old summary still there.
 */
export function decisionsNamed(values) {
  const open = [], recent = [], listed = new Set(), summed = new Set();
  for (const k of values.keys("spacedocks")) {
    const p = splitKey(k);
    if (p?.id === "listing") listed.add(p.machine);
  }
  for (const at of summedCopies(values)) {
    const p = splitKey(`${at}.summary`), v = headOf(values, at);
    if (!p || !v) continue;
    summed.add(p.machine);
    for (const id of v.open ?? []) open.push(`${p.machine}.${p.spacedock}.${id}`);
    for (const id of v.recent ?? []) recent.push(`${p.machine}.${p.spacedock}.${id}`);
  }
  const leftover = [...summed].filter((m) => !keepsSummaries(values, m)).sort();
  // Each open one is read from every machine that lists the project too: another copy may hold its answer.
  const asked = new Set(open);
  for (const k of [...asked]) {
    const [m, sd, ...id] = k.split(".");
    for (const o of listed) {
      const twin = [o, sd, ...id].join(".");
      if (o === m || asked.has(twin) || !values.has("spacedocks", `${o}.${sd}.listing`)) continue;
      asked.add(twin);
      open.push(twin);
    }
  }
  return { open, recent, without:[...listed].filter((m) => !summed.has(m) || leftover.includes(m)).sort(), leftover };
}

/**
 * The way the caches are kept. 2: each says how far its values had come, `cursors` (whole, its place is taken) or `at` ([read
 * id, place, all]: the place of values whose rest is in another cache; `all` when every key of the read is here).
 */
export const CACHES = 2;
function placeOf(id, c, whole) {
  const cut = id.indexOf("|"), bucket = id.slice(0, cut), filter = id.slice(cut + 1);
  const keys = Array.isArray(c?.keys) ? new Set(c.keys) : null;
  return { bucket, whole, keys, seq: Number(c?.seq) || 0, has: (k) => (keys ? keys.has(k) : keyMatches(filter, k)) };
}
/** How far the reads in `list` had come for a key; -1 when none has it. `gone`: only by reads that hold every key of theirs. */
function comeTo(list, bucket, key, gone = false) {
  let far = -1;
  for (const p of list) if (p.bucket === bucket && p.seq > far && (p.whole || !gone) && p.has(key)) far = p.seq;
  return far;
}

/** Whether a machine's watcher (an older one) put a waste report in parts with no totals on its head: then its list is needed for the total. */
const wasteHeadBare = (values) => values.entries("spend").some(([k, v]) => /\._\.waste$/.test(k) && bareWaste(v));

/** What a plan is made of, and what is let go with it (letGo). The chat's lines are few, and stay. */
const LET_GO = new Set(["tasks", "agents", "decisions"]);
/** Half the first wait before a page left that could not be saved is tried again (doubled each time). */
const LET_GO_WAIT_MS = 2500;

/** The shared cache is saved at most this often: every machine's heartbeat moves it on every read. */
export const BASE_SAVE_EVERY_MS = 60000;

/**
 * - values, cursors: the window's values and the client's cursors
 * - view(), project(): what is on screen, and the project in view: { name, machine } (whose copy the page shows) or null
 * - chat(): the project whose chat is on screen, where that is another one than the page's (a plan under Artifacts)
 * - panel(): the name of the project whose Task is open in the side panel, or null: its chat is read too (P30.SS1.SH1.T26)
 * - ticket(): that Task, { project, machine, id }, or null: it is read alone (reads-ticket.js, task P39.SS2.SH1.T2)
 * - mate(): the project that keeps the First Mate conversation while the chat shows that one, or null (P30.SS1.SH1.T96)
 * - wasteList(): whether the waste report's list is open
 * - meta(): { here, home }; readFile(page, name): a cache file's text or null
 * - writeFile(name, text), commit(name, page): a new file in the fleet home, and `fleetctl screen live-save <name> <page>`
 * - was: `known()` of the pages before these, over the same values and cursors (task P30.SS1.SH1.T64: a new start forgot which
 *   pages were here, and after a switch of the look the page said it was being read until the next poll had ended)
 */
export function createPages({ values, cursors, view, project, chat = project, panel = () => null, ticket = () => null, mate = () => null, wasteList = () => false, meta, readFile, writeFile, commit, sleep, now = Date.now, partChars = PART_CHARS, onError, was = null }) {
  const opened = new Map(); // name -> the load of its cache (a promise)
  const ready = new Set(); // names whose data is here, from the cache or a read
  // The plans that are whole here, by the filter of their read ("<machine>.<project>.>"), whichever page asked: read from the
  // store, brought by a saved copy, or given by this machine's own records (ownRead).
  // Each with the count of task changes at that moment (values.revOf): rows built from values older than that are a part of the
  // plan, however well the read went (task P30.SS1.SH1.T60). The first moment stays: later changes come to a whole plan. So
  // does a store that was started again: the rows it lacks stay (livestore.js `refill`), and the plan on show is the last
  // whole one, with its age (`planOld`), until that store is proven whole.
  const planRead = new Map();
  const planSeen = new Map(); // filter -> when the plan was last known to be whole and new (ms)
  let baseSeen = 0; // the same for the projects' lists and summaries
  const refilling = (id) => Boolean(values.refill?.has(id));
  const baseRefills = () => [...(values.refill?.keys() ?? [])].some((id) => id.startsWith("spacedocks|"));
  const markPlanRead = (filter, at = now()) => {
    if (refilling(`tasks|${filter}`)) return;
    const g = values.progress?.get(`tasks|${filter}`);
    if (!planRead.has(filter)) planRead.set(filter, g?.fresh && g.done ? g.at ?? 0 : values.revOf?.("tasks") ?? 0);
    planSeen.set(filter, at);
  };
  const planAt = (filter) => planRead.get(filter) ?? null;
  const planOldAt = (copy) => {
    for (const f of [`${copy}.>`, `*.${String(copy).split(".")[1]}.>`]) if (refilling(`tasks|${f}`) && planRead.has(f)) return planSeen.get(f) ?? 0;
    const m = String(copy).split(".")[0];
    const sums = values.refill?.get("spacedocks|*.*.head") ?? values.refill?.get(`spacedocks|${m}.*.summary`);
    return sums && (!sums.kept || sums.kept.has(`${copy}.head`) || sums.kept.has(`${copy}.summary`)) ? baseSeen : null;
  };
  const planFilter = (p) => planReadsOf(p).at(-1)?.filter ?? null;
  const planInView = () => { const f = planFilter(inView()); return f ? planAt(f) : null; };
  let planNews = 0;
  // Task P10.SS1.SH1.T230: Planets the owner has opened (or expanded) while a plan is read, as `project NUL id`; their tasks
  // are read ahead of the rest (`urgent` in plan()).
  const wantedPlanets = new Set();
  const chatsRead = new Set(); // the chats the store was read for since the window started: a cache may be older than an agent
  const dirty = new Set(); // names whose values moved since their last save
  const unsaved = new Set(); // names whose last save has not ended: the runtime ends a long step without a word (pagerefresh.js)
  const due = (name) => dirty.has(name) || unsaved.has(name);
  let saves = 0, baseSavedAt = -Infinity, opening = 0;
  const briefs = new Map(); // a waste report's key -> its totals, last seen: { brief, rev }
  // What every page shares, as it is saved: a waste report whose head has no totals gets the ones of its list, or the last
  // ones known (`briefRev` says of which report), so the next window shows the total before the list is read again.
  function savedValue(bucket, k, v) {
    if (bucket !== "spend" || !/\._\.waste$/.test(k) || !(v?.parts > 0)) return v;
    if (bareWaste(v)) {
      const r = spendReadOf(values, splitKey(k).machine, "waste");
      if (r?.ok && r.json) { const { entries, ...brief } = r.json; briefs.set(k, { brief, rev: v.rev }); }
    } else briefs.set(k, { brief: v.brief, rev: v.briefRev ?? v.rev });
    const b = briefs.get(k);
    return b ? { ...v, brief: b.brief, briefRev: b.rev } : v;
  }
  let reading = null; // the page a read is on now: the page on screen may change while it runs
  // `small`: its summary counts so few items that its pages read it whole (reads-shared.js SMALL_PLAN).
  const inView = () => {
    const p = project(), name = p?.name ?? null, machine = p?.machine ?? null;
    const counts = name && machine ? headOf(values, `${token(machine)}.${token(name)}`)?.counts : null;
    const total = counts ? Object.values(counts).reduce((n, x) => n + Number(x || 0), 0) : 0;
    return { project: name, machine, small: total > 0 && total <= SMALL_PLAN };
  };
  const current = () => cacheName(view(), inView());
  // The projects whose chat is on screen: the one in view, and the open Task's.
  // Task P30.SS1.SH1.T96: and the First Mate conversation's, with the machines beside this one that list the project.
  const talked = () => [...new Set([chat()?.name ?? null, panel(), mate()].filter(Boolean))];
  const ACTIVITY_LINES = 400; // Activity tab still reads the 400 lines per machine it showed before CHAT_LINES became 100
  const chatDepth = new Map(); // token(project) -> requested last (when "Earlier" read more than CHAT_LINES)
  const chats = () => talked().map((name) => {
    const own = token(meta()?.here ?? ""), sd = token(name), machines = [];
    for (const [k] of values.entries("spacedocks")) {
      const p = splitKey(k);
      if (p?.spacedock === sd && /\.listing$/.test(k) && p.machine !== own) machines.push(p.machine);
    }
    const v = view();
    const act = v?.kind === "project" && v.tab === "activity" && token(project()?.name ?? "") === sd;
    const last = Math.max(chatDepth.get(sd) ?? CHAT_LINES, act ? ACTIVITY_LINES : 0);
    return { project: name, machines: machines.sort(), ...(last !== CHAT_LINES ? { last } : {}) };
  });
  // A page with no reads of its own (Mailbox, Topology, ...) is drawn from what every page shares.
  const sharedOnly = () => readsOf(view(), inView()).length === 0;

  // What every page reads: BASE, and the whole summaries of the machines that put no head (task P39.SS2.SH1.T3).
  const shared = () => [...BASE, ...olderSummaryReads(values)];
  let putting = false; // a cache going in is not a change of it
  const fresh = new Set(); // "<bucket> <key>" of the values read this run
  const savedAt = new Map(); // name -> when its cache was saved, until the page is read (0: by an older build)
  const taken = new Map(); // read id -> the place taken from a cache
  const places = new Map(); // read id -> how far the values from the caches had come
  // name -> when its reads last ended well (ms). A page whose values do not move is not saved again, so its cache's own time
  // stood still: after 13 minutes live a restarted window said "as of 17:53" at 18:06. What every page shares moves at every
  // read, so its cache tells these times (task P30.SS1.SH1.T64).
  const readAt = new Map();
  const readsKept = new Map(); // name of a page's cache -> the reads it is made of, until they are let go (letGo)
  // Task P39.SS2.SH1.T2: what is read beside the page's own reads: the ticket in the side panel, and the rows a page asked for by
  // the shared call (readNow), by the page's name and kept until that page is let go.
  const asked = new Map(); // name of a page -> its reads
  const askedOf = (name) => asked.get(name) ?? [];
  const ticketNow = () => { const c = ticket(); return c ? ticketReads(c, values.get("tasks", itemKey(c, c.id))) : []; };
  const extras = () => [...ticketNow(), ...askedOf(current())];
  const idOf = (r) => `${r.bucket}|${r.keys ? `keys|${r.name ?? ""}` : r.filter}`;
  const textOf = (reads) => reads.map(idOf).join("\n");
  /** Whether a read was made, by itself or with the whole plan. */
  const isHere = (r) => cursors.has(idOf(r)) || (r.bucket === "tasks" && planAt(`${(r.keys?.[0] ?? r.filter).split(".").slice(0, 2).join(".")}.>`) != null);
  const all = { ready, planRead, chatsRead, dirty, unsaved, fresh, savedAt, taken, places, readAt, briefs, wantedPlanets, planSeen, readsKept, asked };
  // Kept by a window of an older build, some of these are of another kind, or not there: they are found out again.
  for (const [k, to] of Object.entries(was ? all : {})) for (const x of was[k] ?? []) { if (to instanceof Map && !Array.isArray(x)) break; if (to instanceof Map) to.set(...x); else to.add(x); }
  for (const name of was?.loaded ?? []) opened.set(name, Promise.resolve(true));
  const unsub = values.onChange((bucket, key) => {
    if (putting) return;
    fresh.add(`${bucket} ${key}`);
    if (bucket === "log") {
      for (const x of talked().map((project) => ({ project }))) if (inReads(chatReads(x), bucket, key)) dirty.add(chatCache(x));
      if (!inReads(readsOf(view(), inView()), bucket, key)) return;
    }
    if (inReads(shared(), bucket, key)) dirty.add(BASE_NAME);
    else if (bucket === "decisions") { dirty.add(BASE_NAME); dirty.add(reading ?? current()); }
    else dirty.add(reading ?? current());
  });

  const put = (b, k, v) => { putting = true; try { values.set(b, k, v); } finally { putting = false; } };

  /**
   * One cache into the values. The same key can be in two caches of different age, so the one whose read had come further
   * wins, and a key it no longer has is gone. Before, the first one loaded stayed and the other's place was taken: on 24 Dec
   * two ended agents of the PC ran for good (task P30.SS1.SH1.T19). A value read this run is never replaced. A cache an
   * older build saved may hold such values: it is drawn, but its places are not taken, so the next read is a whole one.
   * `texts`: a page's texts, which go onto the Tasks still without them.
   */
  async function load(name, texts = false) {
    const text = await readSaved((f) => readFile(name, f)).catch(() => null);
    if (text == null) return false;
    const m = copyMeta(text), good = m.caches === CACHES;
    const whole = good ? m.cursors ?? [] : [], part = good ? m.at ?? [] : [];
    const theirs = [...whole.map(([id, c]) => placeOf(id, c, true)), ...part.map(([id, c, all]) => placeOf(id, c, Boolean(all)))];
    // What the values here had come to: by the caches loaded before, and by the reads of this run.
    const known = [...places.values(), ...[...cursors].filter(([id, c]) => taken.get(id) !== c).map(([id, c]) => placeOf(id, c, true))];
    const seen = new Set();
    const into = {
      size: () => 0,
      has: () => false,
      set(b, k, v) {
        const id = `${b} ${k}`;
        seen.add(id);
        if (fresh.has(id)) return;
        const had = values.get(b, k);
        if (texts && b === "tasks") {
          if (!had?.cut) return;
          const { cut, ...task } = had;
          return put(b, k, { ...task, ...v });
        }
        if (b === "log") { if (had === undefined) put(b, k, v); return; } // a line never changes
        const here = comeTo(known, b, k, had === undefined);
        if (had === undefined ? here < 0 || here < comeTo(theirs, b, k) : here < comeTo(theirs, b, k)) put(b, k, v);
      },
    };
    const r = await loadCopySliced(into, text, { sleep, merge: true });
    if (!r.ok) return false;
    if (!texts) {
      if (name === BASE_NAME) for (const [n, at] of m.read ?? []) if (!readAt.has(n)) readAt.set(n, at);
      // What is on screen is as old as the oldest cache it is drawn from.
      const at = Math.max(into.asOf ?? 0, readAt.get(name) ?? 0);
      if (at) values.asOf = values.asOf == null ? at : Math.min(values.asOf, at);
      values.complete = into.complete;
      for (const p of theirs) {
        if (!p.whole || p.keys || p.bucket === "log") continue;
        for (const k of values.keys(p.bucket)) {
          const id = `${p.bucket} ${k}`;
          if (!seen.has(id) && !fresh.has(id) && p.has(k) && comeTo(known, p.bucket, k) < p.seq) put(p.bucket, k, undefined);
        }
      }
    }
    for (const [id, c, all] of part) places.set(`${id} at`, placeOf(id, c, Boolean(all)));
    for (const [id, c] of whole) {
      const is = cursors.get(id);
      if (is && (taken.get(id) !== is || is.created !== c.created || is.seq >= c.seq)) continue;
      if (texts && !(places.get(`${id} at`)?.seq >= c.seq)) continue; // the Tasks here are older than these texts
      cursors.set(id, c); taken.set(id, c); places.set(id, placeOf(id, c, true));
    }
    if (!good) dirty.add(texts ? name.slice(0, -"--text".length) : name === OLDER_NAME ? BASE_NAME : name); // saved again after the whole read
    if (name === BASE_NAME) for (const [k, v] of values.entries("spend")) savedValue("spend", k, v); // the totals it was saved with
    ready.add(name);
    // The plans it holds: those with a place in it, since a plan's place is saved only once it was read whole.
    if (good) for (const [id] of [...whole, ...part]) { const plan = /^tasks\|([^.|]+\.[^.|]+\.>)$/.exec(id); if (plan) markPlanRead(plan[1], m.saved ?? 0); }
    if (name === BASE_NAME) baseSeen = m.saved ?? 0;
    savedAt.set(name, good ? m.saved ?? 0 : 0);
    return r.meta;
  }
  const once = (name, texts) => opened.get(name) ?? opened.set(name, load(name, texts)).get(name);

  // The page's own cache first and its texts after it: a break between the two leaves older texts with an older place, and the
  // next read brings what changed since. The other way round a Task's old state would stay.
  async function saveOwn(name, reads) {
    if (!reads.some((r) => r.bucket === "tasks")) return save(name, reads);
    const at = now(), split = reads.filter((r) => r.bucket === "tasks" || r.bucket === "decisions");
    await save(name, reads, {
      keep: (b, k, v) => b === "tasks" || !long(b, v, at),
      as: (b, v) => (b === "tasks" && long(b, v, at) ? cutTask(v) : v),
      cursorsOf: reads.filter((r) => !split.includes(r)),
      atOf: split,
    });
    if (!dirty.has(name)) await save(textName(name), split, { keep: (b, k, v) => long(b, v, at), as: (b, v) => (b === "tasks" ? textsOf(v) : v) });
    if (dirty.delete(textName(name))) dirty.add(name); // not saved: both again next time
  }

  async function saveBase() {
    const named = decisionsNamed(values), older = olderReads(named);
    const over = (b, k, v) => isOver(b, v) && inReads(older, b, k);
    await save(BASE_NAME, [...shared(), ...openReads(named)], { keep: (b, k, v) => !over(b, k, v), cursorsOf: [...shared(), openReads(named)[0]], atOf: older });
    if (older.length && !dirty.has(BASE_NAME)) await save(OLDER_NAME, older, { keep: over });
  }

  // `keep(bucket, key, value)`: which of the reads' values go in; `as(bucket, value)`: what of them; `cursorsOf`: the reads whose
  // place is saved with them; `atOf`: those whose place is only told, since their rest is in another cache.
  async function save(name, reads, { keep = () => true, as = (_b, v) => v, cursorsOf = reads, atOf = [] } = {}) {
    unsaved.add(name);
    await sleep(1); // a step of its own: not on top of the poll's, or of the save before
    // The places are taken before the values: one that moves during a pause below is read again, never missed.
    dirty.delete(name);
    const idsOf = (rs) => rs.filter((r) => !r.tail && r.kept !== false).map(idOf);
    const ids = new Set(idsOf(cursorsOf));
    const at = idsOf(atOf).filter((id) => cursors.has(id)).map((id) => [id, cursors.get(id), !id.startsWith("decisions|")]);
    const kept = [...cursors].filter(([id]) => ids.has(id)), asOf = values.asOf, savedFrom = now();
    // Task P30.SS1.SH1.T64: this walk took up to 450 ms in one step. Cut off there it took the poll that waited for it along.
    const buckets = new Map();
    let from = now();
    for (const b of new Set(reads.map((r) => r.bucket))) {
      const m = new Map();
      for (const [k, v] of values.entries(b)) {
        if (inReads(reads, b, k) && keep(b, k, v)) m.set(k, as(b, savedValue(b, k, v)));
        if (now() - from >= SAVE_SLICE_MS) { await sleep(1); from = now(); }
      }
      buckets.set(b, m);
    }
    const part = { buckets, asOf, complete: true };
    // One not saved since it last moved says its own, older time.
    const read = name === BASE_NAME ? [...readAt].filter(([n]) => n !== name && !due(n)) : [];
    const tmp = liveTmpName();
    try {
      const { index } = await copyPartsSliced(part, { ...meta(), caches: CACHES, cursors: kept, at, read }, savedFrom, tmp,
        { write: writeFile, sleep, now, partChars, budgetMs: SAVE_SLICE_MS });
      await commit(index, name);
      saves++;
    } catch (e) {
      dirty.add(name);
      failed++;
      onError?.(name, e);
    }
    unsaved.delete(name);
  }

  // Task P30.SS2.SH2.T9: what the pages in view read: every page's, the open page's, its chat's, and the ticket in the side panel
  // (not its project, task P39.SS2.SH1.T2). `kept`: a page left a moment ago, as if it were open.
  function readsNow(kept = null) {
    const named = decisionsNamed(values);
    return [...shared(), ...openReads(named),...readsOf(view(), { ...inView(), recent: named.recent }), ...chats().flatMap(chatReads), ...extras(),
      ...[reading, kept].filter(Boolean).flatMap((name) => [...(readsKept.get(name) ?? []), ...askedOf(name)])];
  }
  // Whether `reads` hold all that a read `id` ("<bucket>|<filter>" or "<bucket>|keys|<name>") brought.
  function covered(reads, id) {
    const cut = id.indexOf("|"), bucket = id.slice(0, cut), rest = id.slice(cut + 1);
    // A read of all under a name (`>`) is covered by another such read only: a `*` is one word, never the rest.
    return reads.some((r) => r.bucket === bucket && (r.keys ? rest === `keys|${r.name ?? ""}` : !rest.startsWith("keys|") && (!rest.endsWith(">") || r.filter.endsWith(">")) && keyMatches(r.filter, rest)));
  }
  // The summaries' task rows go with them: a page that is left holds them no longer.
  const planId = (id) => LET_GO.has(id.slice(0, id.indexOf("|"))) || (id.startsWith("spacedocks|") && id.endsWith(".rows"));
  /** The caches of pages that are left, whose values no page in view needs all of. */
  const left = (reads) => [...readsKept].filter(([name, own]) => name !== current() && name !== reading
    && own.some((r) => LET_GO.has(r.bucket) && !covered(reads, `${r.bucket}|${r.keys ? `keys|${r.name ?? ""}` : r.filter}`)));

  // A page that could not be saved is tried again later each time (up to some 20 minutes), and at once from another page: every try
  // writes the whole plan, and its files stay until a save works.
  let failed = 0, unable = { page: null, n: 0, until: 0 };
  let letting = null; // when the last letGo began, until it ended: one the runtime cut off is taken for lost
  /**
   * Task P30.SS2.SH2.T9: gives back the Tasks, their texts, the agents and the decisions that no page or panel in view needs. A
   * page left with changes is saved first, so opening it again finds all of it in its cache. Its places in the store go before
   * its values: from then on whoever reads it reads it whole, and a break half way loses nothing.
   * Resolves with whether anything was given back; null: not now (a page is being read or cannot be saved), ask again. `kept`: the name
   * of a page left a moment ago, whose values stay as if it were open (task P31.SS1.SH1.T15).
   */
  async function letGo(kept = null) {
    const busy = () => reading != null || opening > 0 || (values.refill?.size ?? 0) > 0;
    if (busy() || (letting != null && now() - letting < SAVE_LOST_MS)) return null;
    if (unable.page !== current()) unable = { page: current(), n: 0, until: 0 };
    if (now() < unable.until) return null;
    const mine = (letting = now()), before = failed;
    try {
      for (const [name, own] of left(readsNow(kept))) if (due(name) && failed === before) await saveOwn(name, own);
      if (failed !== before) { unable.n++; unable.until = now() + LET_GO_WAIT_MS * 2 ** Math.min(unable.n, 9); return null; }
      if (busy()) return null;
      let reads = readsNow(kept);
      const names = left(reads);
      if (names.some(([name]) => due(name))) return null;
      for (const [name] of names) {
        readsKept.delete(name);
        for (const n of [name, textName(name)]) { opened.delete(n); ready.delete(n); savedAt.delete(n); }
      }
      for (const name of [...asked.keys()]) if (![current(), reading, kept].includes(name)) asked.delete(name);
      for (const m of [cursors, taken, values.progress, values.partial]) for (const id of [...(m?.keys() ?? [])]) if (planId(id) && !covered(reads, id)) m.delete(id);
      for (const id of [...places.keys()]) if (planId(id) && !covered(reads, id.replace(/ at$/, ""))) places.delete(id);
      for (const m of [planRead, planSeen]) for (const f of [...m.keys()]) if (!covered(reads, `tasks|${f}`)) m.delete(f);
      let gone = false, from = now();
      for (const b of [...LET_GO, "spacedocks"]) for (const k of values.keys(b)) {
        if (b === "spacedocks" && !k.endsWith(".rows")) continue;
        if (now() - from >= SAVE_SLICE_MS) { await sleep(1); reads = readsNow(kept); from = now(); } // another page may be open by now
        if (inReads(reads, b, k)) continue;
        put(b, k, undefined);
        fresh.delete(`${b} ${k}`);
        gone = true;
      }
      return gone;
    } finally { if (letting === mine) letting = null; }
  }

  return {
    current,
    /** How many items the plan of the page on screen has by its project's summary (Infinity: not told); null where that shows no plan. */
    planShown() {
      const filter = planFilter(inView());
      if (!filter || !readsPlan(readsOf(view(), inView()))) return null;
      let n = null;
      for (const at of summedCopies(values)) {
        const counts = headOf(values, at)?.counts;
        if (counts && keyMatches(filter.replace(/>$/, "summary"), `${at}.summary`)) n = Math.max(n ?? 0, Object.values(counts).reduce((a, b) => a + Number(b || 0), 0));
      }
      return n ?? Infinity;
    },
    letGo,
    /**
     * The page on screen from the caches, each read from disk once per window, the smallest first: what every page shares,
     * then the page's own, its chat, its texts, and what is over. `onShared(meta)` runs as soon as the first is in and `onOwn()`
     * before the texts, so a page is drawn before its whole plan is loaded (task P30.SS1.SH1.T19). Resolves with the shared
     * cache's meta.
     */
    async open(onShared = null, onOwn = null) {
      opening++;
      try {
        const shared = await once(BASE_NAME);
        if (shared) await onShared?.(shared);
        const own = current(), talk = chats().map(chatCache), reads = readsOf(view(), inView());
        const texts = reads.some((r) => r.bucket === "tasks");
        if (reads.length && !readsKept.has(own)) readsKept.set(own, reads);
        const here = await once(own);
        for (const chat of talk) await once(chat);
        if (here) await onOwn?.();
        if (here && texts) await once(textName(own), true);
        const named = decisionsNamed(values);
        if (olderReads(named).length) await once(OLDER_NAME);
        return shared || null;
      } finally { opening--; }
    },
    /** Whether a cache is being loaded now: a page not here yet is then being read, whatever the store says. */
    opening: () => opening > 0,
    /**
     * One read of the page on screen now: { name, reads, done() }. The page is fixed here, so a page opened while the read
     * runs neither changes what is asked for nor is taken for read. Its own reads are worked out after the shared ones are
     * in. `done` after a read that went well: the data is here at once, and then what moved is saved (not with `save: false`).
     */
    plan() {
      const v = view(), p = inView(), name = cacheName(v, p);
      let talk = chats();
      // Task P10.SS1.SH1.T230: the spacedocks' listing, then the plan in view (its Planets first), then the rest: the
      // plan is drawn before the base's other buckets and the decisions are read. `own` is what this page's cache keeps.
      const ownNow = readsOf(v, { ...p, recent: decisionsNamed(values).recent, wasteList: Boolean(wasteList()) });
      const planned = readsPlan(ownNow) && p.project;
      // The listings and summaries first: a summary's counts are how many items the plan holds ("about" while it reads).
      const listing = BASE.filter((r) => r.bucket === "spacedocks" && (r.filter === "*.*.listing" || r.filter === "*.*.head"));
      const rest = BASE.filter((r) => !listing.includes(r));
      const ownRest = planned ? ownNow.filter((r) => r.bucket !== "tasks" || !isWhole(r)) : ownNow;
      const planetsIn = () => { planNews++; return []; };
      // The Planets by themselves only the first time: once the whole plan was read, its own read brings what changed.
      const [planAll, ...before] = planned ? planReadsOf(p).reverse() : [];
      const planRs = !planned ? [] : cursors.has(`tasks|${planAll.filter}`) ? [planAll] : [...before, planetsIn, planAll];
      // What the cache keeps, with how far each read had come: a restored page asks for the same reads.
      const own = planned ? [...ownRest, planAll] : ownRest;
      if (own.length) readsKept.set(name, own);
      // The plan is in once its own reads ended. The page's decisions, bugs and money, read after it, took another 5 s for
      // FleetCommand's plan, and the page said it was reading the plan all that time (task P30.SS1.SH1.T60).
      const planIn = () => { markPlanRead(planAll.filter); planNews++; return []; };
      reading = name;
      const tried = new Set(); // a store without that bucket gives a read no place: asked for once
      let extrasRead = null;
      return {
        name,
        /** Whether another ticket was opened, or a page asked for more, after this read was past it. */
        // Or the summary came in while it ran and says the plan is small, or no longer: this read was planned for the other.
        behind: () => textOf(extras()) !== extrasRead || Boolean(inView().small) !== Boolean(p.small),
        // The ticket opened and the rows asked for, then the Planets opened since the last read (of this plan): they run next,
        // ahead of the rest.
        urgent() {
          const got = extras().filter((r) => !tried.has(idOf(r)) && !isHere(r));
          for (const r of got) tried.add(idOf(r));
          for (const k of planned ? [...wantedPlanets] : []) {
            if (!k.startsWith(`${p.project}\u0000`)) continue;
            wantedPlanets.delete(k);
            got.push(...planetReadsOf(p, k.slice(p.project.length + 1)));
          }
          return got.length ? [...got, () => { planNews++; }] : null;
        },
        // The older machines' summaries right after the listings, which name them.
        reads: [...listing, () => olderSummaryReads(values), ...planRs, ...(planned ? [planIn] : []), ...rest, () => openReads(decisionsNamed(values)),
          () => ownRest,
          () => (v?.kind === "dashboard" && !wasteList() && wasteHeadBare(values) ? [WASTE_LIST] : []),
          // After the listings: they say which other machines hold the project (task P30.SS1.SH1.T96).
          () => (talk = chats()).flatMap(chatReads),
          // What changed of them since; the first time they were read ahead (`urgent`).
          () => { const list = extras(); extrasRead = textOf(list); return list; }],
        async done({ save: keep = true } = {}) {
          const first = !ready.has(name);
          ready.add(BASE_NAME); ready.add(name);
          savedAt.delete(name);
          reading = null;
          for (const n of [name, OLDER_NAME, ...talk.map(chatCache)]) if (values.asOf != null) readAt.set(n, values.asOf);
          // Rows kept for a store that is not whole yet are not saved: with its new place they would never go again.
          const oldBase = baseRefills();
          if (!oldBase) baseSeen = now();
          const toSave = talk.filter((x) => due(chatCache(x)) || !ready.has(chatCache(x)));
          for (const x of talk) { ready.add(chatCache(x)); chatsRead.add(chatCache(x)); }
          if (!keep) { // the next read's save has it
            if (own.length && first) unsaved.add(name);
            for (const x of toSave) unsaved.add(chatCache(x));
            return;
          }
          if (!oldBase && due(BASE_NAME) && now() - baseSavedAt >= BASE_SAVE_EVERY_MS) { baseSavedAt = now(); await saveBase(); }
          if (own.length && (due(name) || first)) { if (planned && refilling(`tasks|${planAll.filter}`)) dirty.add(name); else await saveOwn(name, own); }
          for (const x of toSave) await save(chatCache(x), chatReads(x));
        },
      };
    },
    /**
     * This machine's own records were read (task P30.SS1.SH1.T32), with the tasks and agents of project `asked`: what every page
     * shares is here, and the page on screen where it needs nothing more; nothing else would say so while the store is away.
     * `whole`: they gave the plan of `asked`, all of it, so that plan is here too, and a page does not say it is being read
     * for as long as the store is away (task P30.SS1.SH1.T60).
     */
    ownRead(asked, here, whole = false) {
      const v = view(), p = inView();
      ready.add(BASE_NAME);
      if (asked && whole) markPlanRead(`${token(here)}.${token(asked)}.>`);
      // With a project's tasks and agents its log came too. A page that reads no project needs neither.
      const given = Boolean(asked && p.project) && token(p.project) === token(asked) && (p.machine == null || p.machine === here);
      if (given) ready.add(chatCache(p));
      else if (readsProject(v, p)) return;
      if (["spend", "bugs", "assimilations", "shipslog"].includes(v?.kind)) return;
      ready.add(cacheName(v, p));
      savedAt.delete(cacheName(v, p));
    },
    stop() { unsub(); },
    /** What these pages know, for the ones after them; a load that has not ended is made again. */
    known: () => ({ ...all, loaded: [...opened.keys()].filter((name) => ready.has(name)) }),
    /** Whether the page on screen has its data (else it is being read for the first time, never "none"). */
    /** Whether what every page shares is here (from its cache or a read). */
    baseReady: () => ready.has(BASE_NAME),
    ready: () => ready.has(current()) || (ready.has(BASE_NAME) && sharedOnly()),
    /**
     * Whether the page on screen is drawn from a cache older than what every page shares, and not read yet: the project's
     * summary then says more, so an agent that ended since is not drawn at work (lib.js pageVals).
     */
    behind: () => savedAt.has(current()) && savedAt.get(current()) < (savedAt.get(BASE_NAME) ?? (ready.has(BASE_NAME) ? Infinity : 0)),
    /** Whether the messages of a project (the one in view, when none is named) are here. */
    chatReady: (name = inView().project) => { const c = chatCache({ project: name }); return Boolean(c) && ready.has(c); },
    /** Whether the store was read for them since the window started (task P30.SS1.SH1.T26). */
    chatRead: (name) => chatsRead.has(chatCache({ project: name })),
    /** Whether the page on screen's plan is in: read from the store, or a saved copy complete with it (T230). */
    planRead: () => planInView() != null,
    /** The count of task changes the values had when it came in, or null: what is drawn must be built from no less. */
    planReadAt: planInView,
    /** The same for any copy of a project, "<machine>.<project>": every screen that counts a plan asks this (lib.js planHolds). */
    planAt: (copy) => planAt(`${copy}.>`) ?? planAt(`*.${String(copy).split(".")[1]}.>`),
    /** Rows of a copy's plan went away with no word from the store: it is whole again after its next whole read. */
    planDropped: (copy) => { planRead.delete(`${copy}.>`); },
    /** When the plan (or summary) of a copy was last whole, while the store it came from is filled again; else null. */
    planOld: planOldAt,
    /** Whether the page on screen shows a plan that is not in yet, or is read whole again. */
    planReading: () => (planInView() == null || values.refill?.get(`tasks|${planFilter(inView())}`)?.kept === null) && Boolean(inView().project) && readsPlan(readsOf(view(), inView())),
    /** Moves when a plan being read has something new to draw: its Planets are in, an opened one is whole, all of it is in. */
    planNews: () => planNews,
    /**
     * The shared call (lib.js liveReadNow): the page on screen asks for `what` ({ ids, branch }) of the copy `c` of a project.
     * Whether that is news: the store is asked at once then.
     */
    readNow(c, what, tag = null) {
      const name = current(), want = pickReads(c, what);
      // Under a `tag` only the last asked for is kept: the one before it is let go with the next letGo.
      if (tag) { const ids = new Set(want.map(idOf)); asked.set(name, askedOf(name).filter((r) => r.tag !== tag || ids.has(idOf(r)))); }
      const had = new Set(askedOf(name).map(idOf)), more = want.filter((r) => !had.has(idOf(r))).map((r) => (tag ? { ...r, tag } : r));
      if (more.length) asked.set(name, [...askedOf(name), ...more]);
      return more.length > 0;
    },
    /** Whether all of it is here. */
    /** `read`: by a read of its own. A plan marked as read whole does not say the rows are still here. */
    readIn: (c, what) => pickReads(c, what).every(what.read ? (r) => cursors.has(idOf(r)) : isHere),
    /** The ticket `c` ({ project, machine, id }) once its own value was read: { value }, undefined where there is none; else null. */
    ticketRead(c) {
      const key = itemKey(c, c.id), value = values.get("tasks", key);
      if (value && !value.cut) return { value };
      const read = !value && (planAt(`${key.split(".").slice(0, 2).join(".")}.>`) != null || [...cursors].some(([id, x]) => id.startsWith("tasks|keys|") && x.keys?.includes(key)));
      return read ? { value } : null;
    },
    /** A Planet was opened or expanded: its tasks are read next, ahead of the rest of the plan. */
    prioritize(project, id) {
      if (project && id) wantedPlanets.add(`${project}\u0000${id}`);
    },
    /** Whether those of every chat on screen are. */
    chatsReady: () => chats().every((x) => ready.has(chatCache(x))),
    /** Task P39.SS2.SH2.T11: "Earlier" in the chat asks for up to `last` lines of `name`. Returns whether the limit grew. */
    readMoreChat(name, last) {
      const sd = token(name);
      if (!sd || !(last > (chatDepth.get(sd) ?? CHAT_LINES))) return false;
      chatDepth.set(sd, last);
      return true;
    },
    chatLimit: (name) => chatDepth.get(token(name)) ?? CHAT_LINES,
    saves: () => saves,
  };
}

/**
 * Task P30.SS1.SH1.T64: a save that does not end may not hold up the next poll. The runtime cut one off in a long step; no poll
 * could start for 130 s, and the window said the store did not answer long after it was back. `run(done)` waits SAVE_WAIT_MS at most for the save, and
 * while one still runs the next is left out; one that ran for SAVE_LOST_MS is taken for lost.
 */
export const SAVE_SLICE_MS = 10; // a save's step: far under the runtime's 50 ms, for a busy machine's own pauses count too
export const SAVE_WAIT_MS = 2000;
export const SAVE_LOST_MS = 120000;
export function createSaves({ now, sleep, onError = () => {} }) {
  let since = null;
  return async function run(done) {
    if (since != null && now() - since < SAVE_LOST_MS) { await done({ save: false }); return false; }
    const mine = (since = now());
    const most = Promise.resolve(sleep(SAVE_WAIT_MS)).then(() => false); // set first: a step cut off below ends no wait
    const saved = Promise.resolve(done()).catch(onError).then(() => { if (since === mine) since = null; return true; });
    return Promise.race([saved, most]);
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagecache.js";
import { registerMod } from "./modreg.js";
registerMod("pagecache", SELF_MOD);
