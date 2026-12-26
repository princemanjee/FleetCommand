// When the window draws, and how often (task P30.SS1.SH1.T64). The runtime cuts off a draw at about 50 ms by the clock, and a
// view it cut off says "could not be re-rendered". Every write of a shared value draws every view again, and the start wrote
// a dozen notes for proofs (its steps, their times) one by one, so a loaded PC drew the whole window for each of them just
// while its first data came in. Now a note waits for the next redraw, and redraws are as far apart as draws are slow.
import { setShared } from "herdr";

/** `cut`, `slow`, `never`: counts by view; `open`: views whose last draw did not end; `recent`: the slow draws of late. */
export const DRAWS = (globalThis.__fvDraws ??= { cut: {}, slow: {}, said: "" });
DRAWS.open ??= new Map();
DRAWS.never ??= {};
DRAWS.recent ??= { ms: 0, at: 0 };

/** A draw took `ms`: the slowest of the last RECENT_MS sets the pace. */
const RECENT_MS = 10000;
export function drawTook(ms, now = Date.now()) {
  if (ms >= DRAWS.recent.ms || now - DRAWS.recent.at > RECENT_MS) DRAWS.recent = { ms, at: now };
}
export const PACE_MS = 250;
export const PACE_MAX_MS = 1500;
/** How far apart redraws are: 250 ms, and 25 times the slowest draw of late where that is longer (a 40 ms draw: 1 s). */
export const drawPace = () => Math.min(PACE_MAX_MS, Math.max(PACE_MS, 25 * DRAWS.recent.ms));
/** Whether a view's last draw was cut off: it is drawn again first, before the whole window is. */
export const drawsOpen = () => [...DRAWS.open.keys()].some((v) => v.drawing);

// A short draw: only what fills a screen (the parts read `this.shortDraw`). Every view draws so while the window opens, when the
// first data comes in and the PC is at its busiest (28 to 65 draws were cut off per restart), and a view after a cut-off draw
// of all of it, each time for longer; then it draws all again. So a PC too slow for the full draw seldom tries it.
globalThis.__fvOpenedAt ??= Date.now();
export const LIGHT_OPEN_MS = 15000;
export const LIGHT_MS = 10000;
const LIGHT_MAX_MS = 30 * 60000;
export function wasCut(v, now = Date.now()) {
  if (now - (v.cutAt ?? now) > 2 * LIGHT_MAX_MS) v.lightFor = undefined;
  if (now >= (v.lightUntil ?? 0)) v.lightFor = Math.min(LIGHT_MAX_MS, (v.lightFor ?? LIGHT_MS / 2) * 2);
  v.lightUntil = Math.max(v.lightUntil ?? 0, now + (now >= (v.lightUntil ?? 0) ? v.lightFor : LIGHT_MS));
  v.cutAt = now;
}
/** How long `v` still draws short (ms), 0 when it draws all. */
export const lightLeft = (v, now = Date.now(), opened = globalThis.__fvOpenedAt) => Math.max(0, opened + LIGHT_OPEN_MS - now, (v.lightUntil ?? 0) - now);

const NOTES = (globalThis.__fvNotes ??= new Map());
/** Keep a value no view draws from (a step's time, a proof's count) until the next redraw. */
export function noteLater(key, value) { NOTES.set(key, value); }
/** Write the kept notes, all in one turn. Returns how many there were. */
export function flushNotes() {
  const all = [...NOTES];
  NOTES.clear();
  for (const [k, v] of all) { try { setShared(k, v); } catch {} }
  return all.length;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./drawpace.js";
import { registerMod } from "./modreg.js";
registerMod("drawpace", SELF_MOD);
