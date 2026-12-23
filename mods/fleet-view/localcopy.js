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

/** The text of a saved copy: the values (LiveValues.toJSON) and who this machine is and the plan home. */
export function copyText(values, meta, savedAt) {
  const j = values.toJSON(savedAt);
  j.meta = { here: meta?.here ?? null, home: meta?.home ?? null };
  return JSON.stringify(j);
}

/**
 * Puts a saved copy into `target` when it holds nothing yet. A copy saved part way is drawn too: what it holds shows and
 * the rest stays absent (pages tell "not read" from "none"). Returns { ok, meta: { here, home } }.
 */
export function loadCopy(target, text) {
  const none = { ok: false, meta: { here: null, home: null } };
  if (target.size() > 0) return none;
  let j;
  try { j = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return none; }
  if (!j || typeof j !== "object" || !j.buckets || typeof j.buckets !== "object") return none;
  let n = 0;
  for (const [b, o] of Object.entries(j.buckets)) for (const [k, val] of Object.entries(o ?? {})) { target.set(b, k, val); n++; }
  if (n === 0) return none;
  target.asOf = j.asOf ? Date.parse(j.asOf) || null : null;
  target.complete = j.complete === true;
  const m = j.meta && typeof j.meta === "object" ? j.meta : {};
  return { ok: true, meta: { here: typeof m.here === "string" && m.here ? m.here : null, home: typeof m.home === "string" && m.home ? m.home : null } };
}

/**
 * One redraw at most every `every` ms. `after(ms, f)` is a timer that may be lost (a view's timer dies with its view): a
 * redraw waiting longer than LOST_FACTOR periods is given up, and the next request draws.
 */
export const LOST_FACTOR = 8;
export function createRedraw({ now, after, every = 250, go }) {
  let drawn = -Infinity, waitingSince = null;
  const fire = () => { waitingSince = null; drawn = now(); try { go(); } catch {} };
  return {
    request() {
      const t = now();
      if (waitingSince != null && t - waitingSince < every * LOST_FACTOR) return;
      const left = drawn + every - t;
      if (left <= 0) { fire(); return; }
      waitingSince = t;
      try { after(left, () => { if (waitingSince != null) fire(); }); } catch { fire(); }
    },
  };
}

/**
 * The fill: `sources` are [{ name, everyMs, downMs, limitMs, read() }]; `read` resolves with whether it changed a value.
 * Each source reads at once, then every `everyMs` after a good read and `downMs` after a failed one; a read that has not
 * answered by `limitMs` fails. `onChange(name)` after a read that changed values; `onState(state)` after every read.
 * Returns { start(), pollNow(), stop(), state() }.
 */
export function createFill({ values, sources, now, sleep, onChange, onState }) {
  let stopped = false;
  const st = {};
  const pokes = new Map();
  for (const s of sources) st[s.name] = { phase: "waiting", error: null, startedAt: null, endedAt: null, okAt: null, reads: 0, everyMs: s.everyMs, limitMs: s.limitMs };
  const tell = () => { try { onState?.(state()); } catch {} };
  const state = () => { const o = {}; for (const [k, v] of Object.entries(st)) o[k] = { ...v }; return o; };
  const within = (p, ms) => {
    let timedOut = false;
    return Promise.race([p, Promise.resolve(sleep(ms)).then(() => { timedOut = true; throw new Error(`no answer in ${ms} ms`); })])
      .finally(() => { if (timedOut) p.catch(() => {}); });
  };
  async function loop(s) {
    const me = st[s.name];
    while (!stopped) {
      Object.assign(me, { phase: "reading", startedAt: now() });
      tell();
      let ok = false;
      try {
        const changed = await within(Promise.resolve().then(() => s.read()), s.limitMs);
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
export const STUCK_SLACK_MS = 30000;
export function fillStuck(state, t) {
  for (const s of Object.values(state ?? {})) {
    if (!s || s.phase === "stopped") continue;
    if (s.phase === "reading" && s.startedAt != null && t - s.startedAt > s.limitMs + STUCK_SLACK_MS) return true;
    if (s.phase !== "reading" && s.endedAt != null && t - s.endedAt > s.everyMs + s.limitMs + STUCK_SLACK_MS) return true;
  }
  return false;
}
