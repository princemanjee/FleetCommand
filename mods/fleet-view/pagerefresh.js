// One way to run a page's refresh (task P30.SS1.SH1.T13, the supervisor's message 24).
//
// The runtime ends a step that runs past about 50 ms ("interrupted"). A step ended that way runs no catch and no finally, so a
// page that cleared its `loading` there kept it set and read nothing again. Its promise is still rejected, and a handler given
// to then() does run: that is what clears `loading` here. A refresh that goes silent altogether is dropped after `silentMs`.
//
// The work starts after the draw that asked for it: a spawned body begins at once, inside the draw, with the draw's own time
// already spent.
/** Starts `work(cx)` in a task of its own once the draw that asks for it is over, so none of it counts as the draw's time. */
export function afterDraw(cx, work) {
  if (typeof cx.timer?.after === "function") cx.timer.after(1, (c) => { (c ?? cx).spawn(work); });
  else cx.spawn(work);
}

/** A refresh that failed is tried again after this long, not on the very next draw. */
export const RETRY_MS = 1000;
export const SILENT_MS = 60000;

/** Whether page state `S` has a refresh running (one silent past its limit is not), or one that failed a moment ago. */
export function busy(S, at = Date.now()) {
  if (S.retryAt && at < S.retryAt) return true;
  return Boolean(S.loading) && at - (S.beat ?? 0) <= (S.silentMs ?? SILENT_MS);
}

/** Runs `work(cx, beat)` as the refresh of `S`. Long work calls `beat()` at each pause, to say it still runs. */
export function runRefresh(S, cx, work, { silentMs = SILENT_MS, now = Date.now } = {}) {
  const turn = (S.turn = (S.turn ?? 0) + 1);
  S.loading = S.beat = now();
  S.silentMs = silentMs;
  S.retryAt = 0;
  const mine = () => S.turn === turn;
  const beat = () => { if (mine()) S.beat = now(); };
  const wake = (cx) => { try { cx.notify(); } catch {} };
  const ended = () => { if (mine()) S.loading = 0; };
  const failed = (cx) => {
    if (!mine()) return;
    S.loading = 0;
    S.retryAt = now() + RETRY_MS;
    try { cx.timer.after(RETRY_MS, wake); } catch {}
  };
  const look = function look(cx) {
    if (!mine() || !S.loading) return;
    const left = S.beat + silentMs - now();
    if (left < 0) { S.loading = 0; wake(cx); } else try { cx.timer.after(left + 1, look); } catch {}
  };
  try { cx.timer.after(silentMs + 1, look); } catch {}
  cx.spawn(async (cx) => {
    if (typeof cx?.sleep === "function") await cx.sleep(1); else await null;
    if (mine()) await work(cx, beat).then(ended, () => failed(cx));
  });
}

/** `await rest()` between two pieces of work: pauses once `budget` ms are used, so no step reaches the runtime's limit. */
export function slicer(pause, budget = 15, now = Date.now) {
  let from = now();
  return async () => { if (now() - from >= budget) { await pause(); from = now(); } };
}

/**
 * One pass of `work` at a time, however many ask: every answer that came in started a pass of its own over every project, 35 in
 * a row, each in one step (message 28). Asked again while one runs, one more follows with what is known then. The promise ends
 * when no pass is left; a pass cut off or failed lets the next one start, and one silent past `silentMs` is given up.
 */
export function onePass(work, { silentMs = SILENT_MS, now = Date.now } = {}) {
  let run = null, again = false, turn = 0, beatAt = 0;
  return () => {
    again = true;
    if (run && now() - beatAt <= silentMs) return run;
    const mine = ++turn;
    const beat = () => { if (mine === turn) beatAt = now(); };
    beat();
    const step = function step() {
      if (mine !== turn || !again) return undefined;
      again = false;
      beat();
      return Promise.resolve().then(() => work(beat)).then(step, step);
    };
    const over = () => { if (mine === turn) run = null; };
    run = Promise.resolve().then(step).then(over, over);
    return run;
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagerefresh.js";
import { registerMod } from "./modreg.js";
registerMod("pagerefresh", SELF_MOD);
