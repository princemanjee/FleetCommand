// The window's local copy of the data model (task P30.SS1.SH1.T13, rebuild stage 2; docs/design/fleetview-data-model.md).
//
// Every page reads only this copy. It is one LiveValues (livestore.js) of entity buckets keyed `<machine>.<spacedock>.<id>`,
// held in memory by lib.js (liveValues()) and saved on this machine as <fleet home>/live/last.json. On open the saved
// copy is drawn at once: its folder is remembered from the last run, so no program and no network is asked first.
//
// What puts values into the copy is the fill, one small interface: createFill({ values, sources, ... }) runs each source
// at its own pace, each read with a time limit; a read that fails keeps every value. Today the sources are the existing
// reads (the live store poll); stage 3 replaces them with the delta sync, and nothing else changes.
//
// Rules (the owner's, REBUILD-SPEC.md): nothing waits on the network or the store; a value not read yet is absent, never
// 0 or empty; one read path per fact; pages update in place.
//
// No imports: it runs under Bun (tests) and in the Herdr mod runtime, which has no setTimeout. Time comes in as functions.

/** The folder of the saved copy in a fleet home, or null when the home is not known. */
export function copyDir(home) {
  const h = String(home ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return h ? `${h}/live` : null;
}

/** The shared key that remembers the fleet home between runs (so the copy is found with no program call). */
export const COPY_HOME_KEY = "fv.copyHome";

// The saved copy is one line per value, after a first line naming the format and a header line, so it is written and read a
// few hundred values at a time: the window's runtime cuts off a slice of script that runs too long without a word, and
// one JSON.parse of the whole 16 MB copy was such a slice. A last.json of the older shape (one JSON document) still loads.
export const COPY_MAGIC = "FVCOPY2";
/** How long one slice of loading or saving may run before it lets the window go on (ms). */
export const SLICE_MS = 40;

const header = (values, meta, savedAt) => JSON.stringify({
  savedAt: savedAt == null ? null : new Date(savedAt).toISOString(),
  asOf: values.asOf == null ? null : new Date(values.asOf).toISOString(),
  complete: values.complete === true,
  meta: { here: meta?.here ?? null, home: meta?.home ?? null, ...(meta?.cursors ? { cursors: meta.cursors } : {}), ...(meta?.caches ? { caches: meta.caches, at: meta.at ?? [] } : {}), ...(meta?.read?.length ? { read: meta.read } : {}) },
});

/** The text of a saved copy (all at once; the window uses copyTextSliced). */
export function copyText(values, meta, savedAt) {
  const out = [COPY_MAGIC, header(values, meta, savedAt)];
  for (const [b, m] of values.buckets) for (const [k, v] of m) out.push(JSON.stringify([b, k, v]));
  return out.join("\n");
}

/** copyText a slice at a time: `sleep(ms)` between slices of `budgetMs`. */
export async function copyTextSliced(values, meta, savedAt, { now = Date.now, sleep, budgetMs = SLICE_MS } = {}) {
  const out = [COPY_MAGIC, header(values, meta, savedAt)];
  const entries = [];
  for (const [b, m] of values.buckets) for (const [k, v] of m) entries.push([b, k, v]);
  let from = now();
  for (const e of entries) {
    out.push(JSON.stringify(e));
    if (now() - from >= budgetMs) { await sleep(1); from = now(); }
  }
  return out.join("\n");
}

/**
 * Supervisor's message 15: the copy written part by part, never as one text. Each part (at most `partChars`, the window's
 * file call takes 1 MiB) is handed to `write(name, text)` as soon as it is full; the parts join to copyText's text, and
 * the index (savedFiles' format: { liveParts, id }) is written last under `tmp`. A whole 16 MB text, then its parts,
 * were three copies at once and pushed the window's memory to where Herdr restarted its script runtime.
 * Returns { index: tmp, chars }.
 */
export async function copyPartsSliced(values, meta, savedAt, tmp, { write, now = Date.now, sleep, budgetMs = SLICE_MS, partChars = 300000 } = {}) {
  const id = tmp.slice("live-last.".length, -".tmp".length);
  let n = 0, chars = 0, buf = [], len = 0, from = now();
  const flush = async () => {
    if (!len) return;
    const text = buf.join("");
    buf = []; len = 0;
    await write(`live-last.${id}.${n++}.tmp`, text);
  };
  // `s` goes into the parts, cut where a part is full (never between the two halves of one character).
  const add = async (s) => {
    chars += s.length;
    let at = 0;
    while (at < s.length) {
      let end = Math.min(s.length, at + (partChars - len));
      const last = s.charCodeAt(end - 1);
      if (end < s.length && end - at > 1 && last >= 0xd800 && last < 0xdc00) end--;
      buf.push(at === 0 && end === s.length ? s : s.slice(at, end));
      len += end - at;
      at = end;
      if (len >= partChars) await flush();
    }
  };
  await add(COPY_MAGIC);
  await add(`\n${header(values, meta, savedAt)}`);
  for (const [b, m] of values.buckets) {
    for (const [k, v] of [...m]) {
      await add(`\n${JSON.stringify([b, k, v])}`);
      if (now() - from >= budgetMs) { await sleep(1); from = now(); }
    }
  }
  await flush();
  await write(tmp, JSON.stringify({ liveParts: n, id }));
  return { index: tmp, chars };
}

const metaOf = (m0) => {
  const m = m0 && typeof m0 === "object" ? m0 : {};
  return { here: typeof m.here === "string" && m.here ? m.here : null, home: typeof m.home === "string" && m.home ? m.home : null, ...(Array.isArray(m.cursors) ? { cursors: m.cursors } : {}) };
};
/** The meta a saved copy begins with, with when it was `saved` (ms), or {}: a page's cache is weighed against the others before its values. */
export function copyMeta(text) {
  const from = String(text ?? "").indexOf("\n") + 1, end = text.indexOf("\n", from);
  try {
    const h = JSON.parse(text.slice(from, end < 0 ? undefined : end));
    return { ...h?.meta, saved: Date.parse(h?.savedAt ?? "") || 0 };
  } catch { return {}; }
}
const NONE = () => ({ ok: false, meta: { here: null, home: null } });

/**
 * Puts a saved copy into `target` when it holds nothing yet. A copy saved part way is drawn too: what it holds shows and
 * the rest stays absent (pages tell "not read" from "none"). Returns { ok, meta: { here, home } }.
 * `pause()`, when given, is awaited between slices (loadCopySliced); without it the load runs at once.
 */
export function loadCopy(target, text) {
  const steps = loadSteps(target, text);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/** loadCopy a slice at a time: `sleep(ms)` between slices of `budgetMs`. */
export async function loadCopySliced(target, text, { now = Date.now, sleep, budgetMs = SLICE_MS, merge = false } = {}) {
  const steps = loadSteps(target, text, now, budgetMs, merge);
  // The first slice starts in a job of its own: the read of the saved copy (its parts joined) ran just before.
  await sleep(1);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await sleep(1);
  }
}

// The load as a generator that yields when a slice has run `budgetMs` (never, without a clock).
// `merge`: add to what the target holds, never over it (a page's cache beside values already read this run).
function* loadSteps(target, text0, now = null, budgetMs = SLICE_MS, merge = false) {
  if (!merge && target.size() > 0) return NONE();
  // A byte-order mark is skipped where it stands; a replace would copy the whole 16 MB text once more.
  const raw0 = String(text0 ?? "");
  const text = raw0.charCodeAt(0) === 0xfeff ? raw0.slice(1) : raw0;
  if (!text.startsWith(`${COPY_MAGIC}\n`)) {
    // The older shape: one JSON document (LiveValues.toJSON plus meta).
    let j;
    try { j = JSON.parse(text); } catch { return NONE(); }
    if (!j || typeof j !== "object" || !j.buckets || typeof j.buckets !== "object") return NONE();
    if (now) yield; // the parse of the whole text is one step the runtime cannot cut; nothing else rides on its job
    let n = 0;
    let from = now ? now() : 0;
    for (const [b, o] of Object.entries(j.buckets)) {
      for (const [k, val] of Object.entries(o ?? {})) {
        target.set(b, k, val); n++;
        if (now && now() - from >= budgetMs) { yield; from = now(); }
      }
    }
    if (n === 0) return NONE();
    target.asOf = j.asOf ? Date.parse(j.asOf) || null : null;
    target.complete = j.complete === true;
    return { ok: true, meta: metaOf(j.meta) };
  }
  let at = COPY_MAGIC.length + 1;
  const next = () => {
    if (at >= text.length) return null;
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    const line = text.slice(at, end);
    at = end + 1;
    return line;
  };
  let h;
  try { h = JSON.parse(next() ?? ""); } catch { return NONE(); }
  if (!h || typeof h !== "object") return NONE();
  let n = 0;
  let from = now ? now() : 0;
  for (let line = next(); line != null; line = next()) {
    if (line === "") continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!Array.isArray(e) || e.length !== 3 || typeof e[0] !== "string" || typeof e[1] !== "string") continue;
    if (!merge || !target.has(e[0], e[1])) target.set(e[0], e[1], e[2]);
    n++;
    if (now && now() - from >= budgetMs) { yield n; from = now(); }
  }
  // A page's cache with no value in it is a page that was read and holds nothing (task P30.SS1.SH1.T19).
  if (n === 0 && !merge) return NONE();
  target.asOf = h.asOf ? Date.parse(h.asOf) || null : null;
  target.complete = h.complete === true;
  return { ok: true, meta: metaOf(h.meta) };
}

/**
 * One redraw at most every `every` ms. `after(ms, f)` is a timer that may be lost (a view's timer dies with its view): a
 * redraw waiting longer than LOST_FACTOR periods is given up, and the next request draws.
 */
export const LOST_FACTOR = 8;
/** Task P30.SS1.SH1.T64: `every` may be a function (drawpace.js drawPace), and while `busy()` the redraw waits, a second at most. */
export const BUSY_MAX_MS = 1000;
export function createRedraw({ now, after, every: pace = 250, busy = () => false, go }) {
  const at = () => (typeof pace === "function" ? pace() : pace);
  let drawn = -Infinity, waitingSince = null;
  let heldAt = null;
  const fire = function fire() {
    if (busy() && now() - (heldAt ??= now()) < BUSY_MAX_MS) {
      waitingSince = now();
      try { after(50, () => { if (waitingSince != null) fire(); }); return; } catch {}
    }
    heldAt = null; waitingSince = null; drawn = now();
    try { go(); } catch {}
  };
  return {
    request() {
      const t = now(), every = at();
      if (waitingSince != null && t - waitingSince < every * LOST_FACTOR) return;
      const left = drawn + every - t;
      if (left <= 0) { fire(); return; }
      waitingSince = t;
      try { after(left, () => { if (waitingSince != null) fire(); }); } catch { fire(); }
    },
  };
}

/**
 * Task P30.SS1.SH1.T60: when the projects may be built from the copy again. Each build makes every pane read and draw again,
 * on the one thread the store's frames wait for: at every batch of FleetCommand's plan that was 14 builds, and the plan took
 * 13 to 20 s. While a plan is read (`reading()`) a build is due when `news()` moved (its Planets are in, an opened one is
 * whole, all of it is in), else `every` ms after the last, for the "N so far" line. At any other time it is due at once.
 */
export function buildPace({ reading, news, now, every }) {
  let at = -Infinity, seen = null, taken = null;
  return {
    due() { taken = news(); return !reading() || taken !== seen || now() - at >= every; },
    /** A build ran: `due()` was asked just before it, so news that came while it ran is still news. */
    built() { seen = taken; at = now(); },
  };
}

/**
 * Task P30.SS1.SH1.T33: asks for a redraw when the store's state is news. While it is down the window tries again every 10 s
 * and shows the same words, so a try that fails the same way draws nothing (three draws of the whole window each before).
 * Task P32.SS1.SH2.T23: nor does a state that says what the last one said. Every read that brought a change told its state too, a
 * second draw after the change's own. The time of the last read is said by the minute.
 */
export function newsOnly(request) {
  let said = null;
  return (s) => {
    const words = s?.phase === "down" ? `down ${s.error ?? ""}` : JSON.stringify([s?.phase, s?.error, s?.quiet, s?.host, s?.term, s?.polling, Math.floor((s?.liveAt ?? 0) / 60000)]);
    if (words === said) return;
    said = words;
    request();
  };
}

/**
 * The fill: `sources` are [{ name, everyMs, downMs, limitMs, read() }]; `read` resolves with whether it changed a value.
 * Each source reads at once, then every `everyMs` after a good read and `downMs` after a failed one; a read that has not
 * answered by `limitMs` fails; a source with `heardAt()` (when its last answer came) has its limit counted from there (task
 * P30.SS1.SH1.T64: a long read on a slow machine, whose answers keep coming, is no stalled one). `onChange(name)` after a read that changed values; `onState(state)` after every read.
 * Returns { start(), pollNow(), stop(), state() }.
 */
export function createFill({ values, sources, now, sleep, onChange, onState }) {
  let stopped = false;
  const st = {};
  const pokes = new Map();
  for (const s of sources) st[s.name] = { phase: "waiting", error: null, startedAt: null, endedAt: null, okAt: null, reads: 0, everyMs: s.everyMs, limitMs: s.limitMs };
  const tell = () => { try { onState?.(state()); } catch {} };
  const state = () => { const o = {}; for (const [k, v] of Object.entries(st)) o[k] = { ...v, heardAt: heardAt.get(k)?.() ?? null }; return o; };
  const heardAt = new Map(sources.map((s) => [s.name, s.heardAt]));
  const within = (p, s) => {
    const ms = s.limitMs, from = now();
    let timedOut = false, over = false;
    const limit = async () => {
      for (let left = ms; left > 0; left = Math.max(from, s.heardAt?.() ?? 0) + ms - now()) {
        await sleep(left);
        if (over) return new Promise(() => {});
      }
      timedOut = true;
      throw new Error(`no answer in ${ms} ms`);
    };
    return Promise.race([p, limit()]).finally(() => { over = true; if (timedOut) p.catch(() => {}); });
  };
  async function loop(s) {
    const me = st[s.name];
    while (!stopped) {
      Object.assign(me, { phase: "reading", startedAt: now() });
      tell();
      let ok = false;
      try {
        const changed = await within(Promise.resolve().then(() => s.read()), s);
        ok = true;
        Object.assign(me, { phase: "ok", error: null, endedAt: now(), okAt: now(), reads: me.reads + 1 });
        if (changed) { try { onChange?.(s.name); } catch {} }
      } catch (e) {
        Object.assign(me, { phase: "down", error: String(e?.message ?? e).split(/\r?\n/)[0], endedAt: now(), reads: me.reads + 1 });
      }
      tell();
      if (stopped) break;
      await Promise.race([Promise.resolve(sleep(ok ? s.everyMs : s.downMs)), new Promise((res) => pokes.set(s.name, res))]);
      pokes.delete(s.name);
    }
    me.phase = "stopped";
  }
  return {
    start() { for (const s of sources) loop(s); },
    pollNow() { for (const f of [...pokes.values()]) f(); },
    stop() { stopped = true; for (const f of [...pokes.values()]) f(); },
    state,
    values,
  };
}

/**
 * Whether a fill has stalled (its timers lost): a source reading far past its time limit, or not read for far longer than
 * its pace. A watchdog in another view starts the fill again then.
 */
/**
 * Whether a count drawn from a read is known, so it may show as a number (never a 0 that only means "not read yet"):
 * `read` the read has answered; `waiting` the window is still loading its saved copy; `usable` the copy can be read;
 * `fromCopy` the read was of the copy; `ready` the spacedocks are built from it.
 */
export function countKnown({ read, fromCopy, usable, ready, waiting }) {
  if (!read || waiting) return false;
  return usable ? Boolean(fromCopy && ready) : true;
}

export const STUCK_SLACK_MS = 30000;
export function fillStuck(state, t) {
  for (const s of Object.values(state ?? {})) {
    if (!s || s.phase === "stopped") continue;
    if (s.phase === "reading" && s.startedAt != null && t - Math.max(s.startedAt, s.heardAt ?? 0) > s.limitMs + STUCK_SLACK_MS) return true;
    if (s.phase !== "reading" && s.endedAt != null && t - s.endedAt > s.everyMs + s.limitMs + STUCK_SLACK_MS) return true;
  }
  return false;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./localcopy.js";
import { registerMod } from "./modreg.js";
registerMod("localcopy", SELF_MOD);
