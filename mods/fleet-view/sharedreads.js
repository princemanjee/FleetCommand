// Answers shared by every FleetView window on one machine (task P10.SS1.SH1.T237). Each window kept its own answers
// (lib.js READ_TTL), so every open window started its own `fleetctl stats --json`, `sector here` and `spacedock ls`, and
// two more windows meant twice the programs. Those reads now go through one small file in the fleet
// home (`screen-reads.json`): an answer younger than its interval is used by every window, and a window that finds
// another one reading it now uses the last answer instead of starting a second program.
//
// A change made from a window (any call that is not a read) marks the file, so no window uses an answer read before it;
// an event that says something changed drops older answers as the window's own cache does (dropReads).
// The file is written with the app's compare-and-swap write (writeTextFile with the text it read), so two windows never
// lose each other's answers; a write that loses three times is skipped, which costs one more program, never a wrong answer.

/** Which reads are shared and for how long (ms): no more than one program per interval, however many windows are open. */
export const SHARED_READS = [
  [["stats"], 10000], // the status bar reads it every 10 s (status.js LOCAL_EVERY), another machine's every 15 s
  [["sector", "here"], 60000], // this machine's name: it changes only when the owner renames it
  [["spacedock", "ls"], 4000], // as fresh as each window's own cache was (READ_TTL)
  [["spacedock", "list"], 4000],
];
/** How long a window that started a read is taken to be reading it (past this it is taken to have gone away). */
export const PENDING_MS = 20000;
/** An answer larger than this is not shared (the app reads at most 1 MiB of a file). */
export const SHARED_MAX_CHARS = 200000;
export const SHARED_FILE = "screen-reads.json";
/** A read or write of the file not back after this has failed: after a look switch the window's host call never returned. */
export const FILE_WAIT_MS = 3000;
/** After that the file is left alone this long, so no call waits for it again and again. */
export const FILE_REST_MS = 60000;

/** The interval a read is shared for, or 0 when it is not shared. `args` is the full argument list (`--fleet` first). */
export function sharedTtl(args) {
  const p = (args ?? []).map(String);
  const i = p[0] === "--fleet" ? 2 : 0;
  for (const [words, ttl] of SHARED_READS) if (words.every((w, k) => p[i + k] === w)) return ttl;
  return 0;
}

const parse = (text) => {
  try {
    const j = JSON.parse(text ?? "");
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
};

/**
 * `read()`: the file's text or null; `write(text, expected)`: replaces it only when it still reads `expected` (rejects
 * otherwise). `now`: the clock. `after(ms, fn)`: runs `fn` later, false when it cannot (then nothing is timed).
 */
export function createSharedReads({ read, write, now = Date.now, after = (ms, fn) => { try { setTimeout(fn, ms); return true; } catch { return false; } } }) {
  let floor = 0; // answers that ended before this are not used (dropReads, resetReads)
  let restUntil = 0; // the file did not answer: it is not touched before this
  const resting = () => now() < restUntil;
  const waiting = new Set(); // the calls on the file not yet back
  // One call on the file, given up after FILE_WAIT_MS; what it answers later is ignored.
  const bounded = (call) => new Promise((resolve, reject) => {
    const one = { since: now() };
    const end = (fn, v) => { if (waiting.delete(one)) fn(v); };
    one.giveUp = () => {
      if (!waiting.has(one)) return;
      restUntil = now() + FILE_REST_MS;
      end(reject, new Error(`${SHARED_FILE} did not answer`));
    };
    waiting.add(one);
    call().then((v) => end(resolve, v), (e) => end(reject, e));
    after(FILE_WAIT_MS, one.giveUp);
  });
  // The window's timer can be as dead as the file call (after a look switch it was taken and never ran), so each
  // later use of the file also gives up what is overdue.
  const giveUpOverdue = () => {
    for (const one of [...waiting]) if (now() - one.since >= FILE_WAIT_MS) one.giveUp();
  };
  const load = async () => {
    giveUpOverdue();
    let text = null;
    if (!resting()) try { text = await bounded(async () => read()); } catch { text = null; }
    return { text: text ?? null, all: parse(text) };
  };
  const update = async (fn) => {
    for (let i = 0; i < 3; i++) {
      const { text, all } = await load();
      if (resting()) return false; // nothing read is nothing to write over
      const next = fn(all);
      if (!next) return false;
      try { await bounded(async () => write(JSON.stringify(next), text)); return true; } catch {}
      if (resting()) return false;
    }
    return false;
  };
  // Usable: read after the last change from any window, ended after the floor.
  const fresh = (all, e) => e && e.r && e.started >= (Number(all.__changed) || 0) && e.at >= floor;
  return {
    /** Something was changed from this window: no window uses an answer read before now. */
    changed() {
      const t = now();
      return update((all) => ({ ...all, __changed: Math.max(t, Number(all.__changed) || 0) }));
    },
    /** Answers that ended over `minAge` ms ago are not used by this window. */
    drop(minAge = 0) { floor = Math.max(floor, now() - minAge); },
    /** Forget every answer (tests). */
    reset() { floor = now() + 1; },
    /**
     * The shared answer for `key` when one is young enough, else `run()`'s, which is then shared. `run` answers
     * { ok, ... }; only an answer with ok is shared.
     */
    async get(key, ttl, run) {
      const t = now();
      const { all } = await load();
      const e = all[key];
      if (fresh(all, e) && t - e.at < ttl) return e.r;
      // Another window is reading it now: its last answer, which is at most one interval and a read old.
      if (fresh(all, e) && e.pending && t - e.pending < PENDING_MS) return e.r;
      let mine = true;
      await update((now2) => {
        const cur = now2[key];
        if (cur?.pending && t - cur.pending < PENDING_MS) { mine = false; return null; }
        return { ...now2, [key]: { ...(cur ?? {}), pending: t } };
      });
      // Lost the claim to a window that started just now: its last answer when there is one, else read here too.
      if (!mine) {
        const again = (await load()).all;
        if (fresh(again, again[key])) return again[key].r;
      }
      let r;
      try { r = await run(); } catch (err) { await update((a) => (a[key]?.pending === t ? { ...a, [key]: { ...a[key], pending: 0 } } : null)); throw err; }
      const keep = r?.ok && JSON.stringify(r).length <= SHARED_MAX_CHARS;
      await update((a) => {
        if (keep) return { ...a, [key]: { at: now(), started: t, r, pending: 0 } };
        return a[key]?.pending === t ? { ...a, [key]: { ...a[key], pending: 0 } } : null;
      });
      return r;
    },
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./sharedreads.js";
import { registerMod } from "./modreg.js";
registerMod("sharedreads", SELF_MOD);
