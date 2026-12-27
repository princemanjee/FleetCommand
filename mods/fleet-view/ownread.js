// This machine's own values while the live store does not answer (task P30.SS1.SH1.T32).
//
// The store is on one machine. With it off the network the window kept drawing this machine's own decisions, tasks and agents
// as they were hours before, though each is on this machine's disk. `fleetctl screen own` (src/own-values.ts) works the same
// values out from the records here; this puts them over the window's, a few at a time.
//
// It runs from the start of a window until the store has answered and holds what this machine's watcher read last: a store
// that has just come back still has this machine's old values, and a decision answered meanwhile would show open again. While
// it runs, a value it gave is never replaced by the store's (`given`).
//
// No imports but the module registry: it runs under Bun (tests) and in the mod runtime. Programs, waits and the clock come in.

export const OWN_MAGIC = "FVOWN1";
/** How often this machine's records are read again while the store does not answer. */
export const OWN_EVERY_MS = 3000;
/** How long after the last good read its values still count as current. */
export const OWN_FRESH_MS = 60000;
/** The watcher's last pass in the store may be this old for the store to hold what this machine's records say. */
export const CAUGHT_UP_MS = 60000;
/** While the store answers and has not caught up yet it is asked again this often. */
export const CATCH_UP_EVERY_MS = 10000;
/** How long one slice may run before it lets the window go on (ms), as for the saved copy. */
const SLICE_MS = 25;

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const openDecision = (v) => (v?.kind === "approval" ? v.status === "pending" : v?.kind === "asks" ? (v.open ?? []).length > 0
  : (v?.kind === "hold" || v?.kind === "permission") && !v.answer && v.state !== "answered");
// The watcher adds to these what the records here do not say (berths, its own beat): that part stays.
const joined = (bucket, key) => bucket === "fleet" || (bucket === "spacedocks" && key.endsWith(".listing"));

/**
 * - values: the window's LiveValues; run(args): resolves with { ok, out, err } of fleetctl
 * - view(): the name of the project whose tasks and agents the page needs, or null
 * - sleep(ms), now(), id: this window's name for the program
 * Returns { read(), on(), turn(v), given(bucket, key), took(bucket, key), merge(bucket, key, value), state() }.
 */
export function createOwnRead({ values, run, view, sleep, now = Date.now, resync, onDrop, id = `w${Math.floor(now()).toString(36)}${Math.random().toString(36).slice(2, 8)}` }) {
  let rev = null, on = true, running = null, whole = false;
  let seen = new Set(); // what the answers since the last full one gave
  const mine = new Map(); // "<bucket> <key>" -> the last value given (kept only for the joined ones)
  const views = new Set(); // the projects given whole since the last start
  const st = { at: null, error: null, view: null, terminals: false, machines: null, reads: 0, changed: 0 };

  function put(bucket, key, value) {
    const had = values.get(bucket, key);
    mine.set(`${bucket} ${key}`, joined(bucket, key) ? value : true);
    if (value === undefined) { if (had === undefined) return 0; values.set(bucket, key, undefined); return 1; }
    const next = joined(bucket, key) ? { ...obj(had), ...value } : value;
    if (had !== undefined && JSON.stringify(had) === JSON.stringify(next)) return 0;
    values.set(bucket, key, next);
    return 1;
  }

  async function once() {
    const want = view() ?? null;
    if (want && !views.has(want)) rev = null; // everything once, so what the window kept of it from before can go
    let changed = 0;
    for (let more = true; more; ) {
      const r = await run(["screen", "own", "--id", id, ...(rev ? ["--after", rev] : []), ...(want ? ["--view", want] : [])]);
      const text = String(r?.out ?? "");
      if (!r?.ok || !text.startsWith(`${OWN_MAGIC}\n`)) throw new Error(r?.ok ? "its answer could not be read" : String(r?.err || "fleetctl did not answer").split(/\r?\n/)[0]);
      let at = OWN_MAGIC.length + 1;
      const next = () => {
        if (at >= text.length) return null;
        let end = text.indexOf("\n", at);
        if (end < 0) end = text.length;
        const line = text.slice(at, end);
        at = end + 1;
        return line;
      };
      const head = JSON.parse(next() ?? "");
      if (head.full && !(rev && seen.size)) seen = new Set();
      let from = now();
      const breathe = async () => { if (now() - from >= SLICE_MS) { await sleep(1); from = now(); } };
      for (let line = next(); line != null; line = next()) {
        if (!line) continue;
        const [b, k, v] = JSON.parse(line);
        if (head.full) seen.add(`${b} ${k}`);
        changed += put(b, k, v);
        await breathe();
      }
      if (head.full && !head.more) {
        changed += await dropOld(head, breathe);
        // Whether the project in view has a plan on record here, given whole: with none, what was dropped is not replaced.
        const plan = head.view ? `tasks ${head.machine}.${head.view}.` : null;
        whole = Boolean(plan) && [...seen].some((k) => k.startsWith(plan) && k !== `${plan}plan`);
        seen = new Set();
      }
      rev = head.rev;
      more = head.more === true;
      st.machines = head.machines ?? null;
      st.terminals = head.terminals === true;
    }
    st.view = want;
    if (want) views.add(want);
    return changed;
  }

  // Everything was given: what the window still holds of this machine and was not given is not on record any more. Only
  // where the answer is whole: an answered decision, or a task of a project not in view, is left out of it and stays.
  async function dropOld(head, breathe) {
    let n = 0;
    const own = `${head.machine}.`, inView = head.view ? `${own}${head.view}.` : null;
    for (const bucket of ["spacedocks", "decisions", "tasks", "agents"])
      for (const k of values.keys(bucket)) {
        await breathe();
        if (!k.startsWith(own) || seen.has(`${bucket} ${k}`)) continue;
        const whole = bucket === "spacedocks" ? /\.(listing|summary|dock|activity)$/.test(k)
          : bucket === "decisions" ? !/^[^.]+\.[^.]+\.suggest\./.test(k) && (openDecision(values.get(bucket, k)) || Boolean(inView && k.startsWith(inView)))
            : Boolean(inView && k.startsWith(inView));
        if (!whole) continue;
        n += put(bucket, k, undefined);
        if (bucket === "tasks") onDrop?.(`${head.machine}.${head.view}`);
      }
    return n;
  }

  return {
    /** One read (the one running, when one is). Resolves { ok, changed }; never throws. */
    read() {
      return (running ??= (async () => {
        try {
          const changed = await once();
          Object.assign(st, { at: now(), error: null, reads: st.reads + 1, changed: st.changed + changed });
          return { ok: true, changed };
        } catch (e) {
          st.error = String(e?.message ?? e).split(/\r?\n/)[0];
          rev = null; // what was put of a broken answer is not known: everything again
          return { ok: false, changed: 0 };
        } finally { running = null; }
      })());
    },
    on: () => on,
    turn(v) {
      if (v && !on) { rev = null; views.clear(); }
      const handBack = on && !v;
      on = Boolean(v);
      // Task P10.SS1.SH1.T230: the values this read dropped are not in the store's incremental reads any more; they are
      // asked for again, whole, when the store's values come back.
      if (handBack) resync?.();
    },
    /** Whether the store's value for this key is left out: this machine's records say it, and the store may be behind. */
    given: (bucket, key) => on && !joined(bucket, key) && mine.has(`${bucket} ${key}`),
    /** True once, after these reads ended, for a value they gave: the store's next one is put even when it reads as its last. */
    took: (bucket, key) => !on && mine.delete(`${bucket} ${key}`),
    /** The store's value with what this machine's records say of it over it. */
    merge: (bucket, key, value) => (on && joined(bucket, key) && mine.get(`${bucket} ${key}`) ? { ...obj(value), ...mine.get(`${bucket} ${key}`) } : value),
    /** Whether the last whole answer held the plan of the project it was asked for. */
    whole: () => whole,
    state: () => ({ ...st, on }),
  };
}

/**
 * Asks for a redraw when a read of this machine's records is news: a value changed, or something else the pages say of it
 * did (an error, the machines it is connected to, `more`: whether the page is ready and its values current). A read every 3 s
 * that finds everything as it was draws nothing (P30.SS1.SH1.T33: an idle window used 1 to 2 cores). True when it asked.
 */
export function ownNews(request) {
  let said = null;
  return (r, st, more = null) => {
    const words = JSON.stringify([st.on, st.error, st.view, st.terminals, st.machines, more]);
    if (!r?.changed && words === said) return false;
    said = words;
    request();
    return true;
  };
}

/** Whether the store holds what this machine's records say: its watcher passed lately, and after the store was last away (ms). */
export function storeCaughtUp(machineValue, now, awayAt = 0) {
  const at = Date.parse(machineValue?.watcher?.lastPassAt ?? "");
  return Number.isFinite(at) && at > awayAt && now - at < CAUGHT_UP_MS;
}

/** A machine that put nothing for this long was not heard from. */
export const HEARD_MS = 10 * 60 * 1000;
/** One this machine's core is not connected to, whose watcher put nothing for this long either, was not heard from (T37). */
export const CUT_MS = 2 * 60 * 1000;
/** A store that answered and then does not for this long says nothing of the other machines (one failed poll is no news). */
export const DOWN_SILENT_MS = 20000;

/**
 * The machines not heard from: Map of the key name -> when each was last heard (ms), or null. This machine never is one, nor
 * one the terminal core is connected to now (`machines`, of `screen own`). `live`: the store answers; `downAt`: since when it
 * does not. While it does not, one the core knows and is not connected to is silent at once.
 */
export function silentMachines(values, { here, now, live = false, downAt = null, machines = null }) {
  const out = new Map();
  const token = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_").toLowerCase();
  const connected = new Set(), cut = new Set();
  for (const m of machines ?? []) for (const n of [m?.name, m?.host]) if (n) (m.connected ? connected : cut).add(token(n));
  const down = downAt != null && now - downAt >= DOWN_SILENT_MS;
  for (const k of values.keys("fleet")) {
    if (!k.endsWith("._.machine")) continue;
    const m = k.slice(0, -"._.machine".length);
    if (m === here || connected.has(token(m))) continue;
    const at = Date.parse(values.get("fleet", k)?.watcher?.lastPassAt ?? "");
    const heard = Number.isFinite(at) ? at : null;
    if (down || (!live && cut.has(token(m))) || (live && heard != null && now - heard > (cut.has(token(m)) ? CUT_MS : HEARD_MS))) out.set(m, heard);
  }
  return out;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ownread.js";
import { registerMod } from "./modreg.js";
registerMod("ownread", SELF_MOD);
