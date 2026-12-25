// Task P10.SS1.SH1.T66: show and copy a secret's value in the Security tab.
// The value is read through `fleetctl secret get` (lib.js readSecretValue), held here only while it is shown,
// and never written to a log, a report, a ledger record, an event or a message: every failure message below is a
// fixed sentence or fleetctl's own stderr. Show hides again after SHOW_MS or when the page changes; Copy clears the
// clipboard after CLIP_MS when it still holds the copied value.
import { readSecretValue, NO_VALUE_STORED } from "./lib.js";

export const SHOW_MS = 30000;
export const CLIP_MS = 30000;
// One state for the window (a mod reload keeps it): what is shown, what is known to have no value, the last copy.
const S = (globalThis.__fvSecretReveal ??= { shown: new Map(), missing: new Set(), problem: new Map(), busy: new Set(), copied: null, gen: 0 });

export const secretKey = (s) => `${s?.fleet && s.fleet !== "local" ? s.fleet : "local"}:${s?.name}`;

/** The value being shown for this secret, or null (also null once SHOW_MS has passed). */
export function shownValue(s, now = Date.now()) {
  const e = S.shown.get(secretKey(s));
  if (!e) return null;
  if (now - e.at >= SHOW_MS) { S.shown.delete(secretKey(s)); return null; }
  return e.value;
}
export const hasNoValue = (s) => S.missing.has(secretKey(s));
export const problemOf = (s) => S.problem.get(secretKey(s)) ?? "";
export const isBusy = (s) => S.busy.has(secretKey(s));

/** Hide every shown value (the page changed). */
export function hideAll() {
  S.shown.clear();
  S.problem.clear();
}
export function hide(s) { S.shown.delete(secretKey(s)); }

async function fetchValue(s, read) {
  const k = secretKey(s);
  S.busy.add(k);
  try { return await read(s.name, s.fleet); } finally { S.busy.delete(k); }
}
function failed(s, r) {
  const k = secretKey(s);
  S.shown.delete(k);
  if (r.missing) { S.missing.add(k); S.problem.delete(k); } else { S.missing.delete(k); S.problem.set(k, r.err); }
}

/** Show: read the value and keep it for SHOW_MS. Returns { ok } (never the value). */
export async function showSecret(s, cx, { read = readSecretValue, now = Date.now } = {}) {
  if (isBusy(s)) return { ok: false, err: "busy" };
  const r = await fetchValue(s, read);
  if (!r.ok) { failed(s, r); cx?.notify?.(); return { ok: false, missing: Boolean(r.missing), err: r.err }; }
  const k = secretKey(s), at = now();
  S.missing.delete(k); S.problem.delete(k);
  S.shown.set(k, { value: r.value, at });
  cx?.notify?.();
  cx?.timer?.after?.(SHOW_MS, (cx2) => {
    if (S.shown.get(k)?.at === at) { S.shown.delete(k); cx2?.notify?.(); }
  });
  return { ok: true };
}

/** Copy: read the value, put it on the clipboard, clear it after CLIP_MS if it still holds that value. */
export async function copySecret(s, cx, { read = readSecretValue } = {}) {
  if (isBusy(s)) return { ok: false, err: "busy" };
  const r = await fetchValue(s, read);
  if (!r.ok) { failed(s, r); cx?.notify?.(); return { ok: false, missing: Boolean(r.missing), err: r.err }; }
  const k = secretKey(s);
  S.missing.delete(k); S.problem.delete(k);
  try { cx.write_to_clipboard(r.value); } catch { return { ok: false, err: "Could not reach the clipboard." }; }
  const mark = ++S.gen;
  const value = r.value;
  S.copied = { mark, at: Date.now() };
  cx.timer?.after?.(CLIP_MS, (cx2) => {
    if (S.copied?.mark === mark) S.copied = null;
    let now;
    try { now = cx2.read_from_clipboard(); } catch { return; }
    // Only a clipboard that still holds this value is cleared: something copied since is left alone.
    if (now === value) { try { cx2.write_to_clipboard(""); } catch {} }
  });
  return { ok: true };
}

export { NO_VALUE_STORED };
export const _state = S; // tests

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./secretreveal.js";
import { registerMod } from "./modreg.js";
registerMod("secretreveal", SELF_MOD);
