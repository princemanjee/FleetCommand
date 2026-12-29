// What a list, tile or count may say about what it shows (task P30.SS2.SH2.T1, ticket C1). Each page had a rule of its own for
// "not read yet", and the ones without drew "No agents", "no breakdown yet" and 0 for what no read had answered. One rule now:
//   reading  nothing was read yet: "Reading the plans…", no number
//   failed   the read failed and none worked before: "Could not read the plans: <why>", no number
//   last     what the last good read gave, with its time, while it is not read again: a number, but never "none"
//   empty    a read that worked found none: the only state that may say "none" or 0
//   here     a read that worked found some
// Pure but for stateLine, which draws the words; it imports no page and not lib.js, so any of them can use it.
import { div } from "gpui-kit";
import { T } from "./tokens.js";

const why = (e) => (e == null || e === false || e === "" ? "" : String(e?.message ?? e).trim().split(/\r?\n/)[0] || "no answer");

/**
 * The state of one read. `done`: a read worked, now or before; `n`: how many it found; `err`: why the newest read failed;
 * `old`: "as of 04:36" while what is held is not current. A count that is not a number was not read.
 */
export function readState({ done = false, n = 0, err = null, old = "" } = {}) {
  const w = why(err), read = Boolean(done) && Number.isFinite(n);
  if (!read) return { is: w ? "failed" : "reading", n: null, why: w, old: "" };
  if (w || old) return { is: "last", n, why: w, old: old || "as of earlier" };
  return { is: n > 0 ? "here" : "empty", n, why: "", old: "" };
}
/** Whether a "none" or a 0 may be said. */
export const saysNone = (st) => st.is === "empty";
/** The number that may be shown, or null: 0 only after a read that worked; from an old read only what it found. */
export const countOf = (st) => (st.is === "here" || st.is === "empty" || (st.is === "last" && st.n > 0) ? st.n : null);
/** The same for a tile: a dash where there is no number. */
export const countText = (st) => String(countOf(st) ?? "–");

const cap = (s) => s.slice(0, 1).toUpperCase() + s.slice(1);
/**
 * The words where the rows would be, or null when there are rows. `what`: what is read, as in "Reading the plans…"; `none`:
 * the page's own sentence for a list that is truly empty.
 */
export function stateText(st, { what, none }) {
  if (st.is === "reading") return `Reading ${what}…`;
  if (st.is === "failed") return `Could not read ${what}: ${st.why}`;
  if (st.is === "last" && !(st.n > 0)) return `${cap(what)}: none ${st.old}. Whether there are any now is not known${st.why ? ` (${st.why})` : ""}.`;
  return st.is === "empty" ? none : null;
}
/** What stands beside rows that are not current: "as of 04:36", with why they could not be read again; else "". */
export const oldNote = (st) => (st.is === "last" ? `${st.old}${st.why ? ` · could not be read again: ${st.why}` : ""}` : "");
/** stateText as the dim line of an empty list; null when there are rows. */
export function stateLine(t, st, words) {
  const text = stateText(st, words);
  return text == null ? null : div().px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(text);
}

/** A watcher puts its machine's value every few seconds; one not heard for this long is not running, or is in its first pass. */
export const BEAT_MS = 60 * 1000;
/** How long the first pass after a start may take before what it did not send is called missing. */
export const FIRST_PASS_MS = 10 * 60 * 1000;
/**
 * What a machine that sent no list of a kind means: "sent"; "reading" while its watcher has not run a whole pass since its start (after an
 * upgrade that took a minute, and Bugs said "FleetCommand there is older" of the machine just upgraded); "older": it runs a build from
 * before `since`, the day the list was first sent; "missing": it could have sent it and did not. `m`: the machine's own value.
 */
export function feedState(m, { sent, since, now = Date.now() }) {
  if (sent) return "sent";
  const day = /\(\S+ (\d{4}-\d\d-\d\d)\)/.exec(String(m?.version ?? ""))?.[1] ?? null;
  const ms = (x) => (x == null ? NaN : new Date(x).getTime());
  const beat = ms(m?.watcher?.lastPassAt), start = ms(m?.watcher?.startedAt);
  if (now - beat >= BEAT_MS || now - start < FIRST_PASS_MS) return "reading";
  return day && day >= since ? "missing" : "older";
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./readstate.js";
import { registerMod } from "./modreg.js";
registerMod("readstate", SELF_MOD);
