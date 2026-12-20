// The store layer of FleetView's live values (task P26.SS3.SH1.T2, shadow only).
//
// `readStore` answers where the values come from: the live connection when it holds any, else the last values the
// window saved (live/last.json), else nothing. `shadowPage` draws a page's counts and rows from those values, in the
// same words the screen check records them in, so the check can list what differs from today's reads.
// No page calls this yet: pages still read today's way (P26.SS4 onward moves them over).
import { LiveValues } from "./livestore.js";

/** The values of a saved last.json (LiveValues.toJSON's shape), or null when the text is not one. */
export function parseLast(text) {
  let j;
  try { j = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return null; }
  if (!j || typeof j !== "object" || !j.buckets || typeof j.buckets !== "object") return null;
  const v = new LiveValues();
  for (const [b, o] of Object.entries(j.buckets)) for (const [k, val] of Object.entries(o ?? {})) v.set(b, k, val);
  v.asOf = j.asOf ? Date.parse(j.asOf) || null : null;
  return v;
}

/**
 * Where the values come from. `live`: the LiveValues the connection fills (or null), `connected`: whether it is
 * connected now, `last`: the text of live/last.json (or null).
 * Returns { source: "live" | "last" | "none", values, asOf, stale }: `stale` is true when the values are the saved ones
 * (the page marks them "as of <time>").
 */
export function readStore({ live = null, connected = false, last = null } = {}) {
  if (live && live.size() > 0) return { source: "live", values: live, asOf: live.asOf, stale: !connected };
  const saved = last == null ? null : parseLast(last);
  if (saved && saved.size() > 0) return { source: "last", values: saved, asOf: saved.asOf, stale: true };
  return { source: "none", values: new LiveValues(), asOf: null, stale: true };
}

/** A key `<machine>.<spacedock>.<id>` as { machine, spacedock, id } (the id keeps its dots). */
export function splitKey(key) {
  const a = String(key).indexOf(".");
  const b = a < 0 ? -1 : String(key).indexOf(".", a + 1);
  if (a < 0 || b < 0) return null;
  return { machine: key.slice(0, a), spacedock: key.slice(a + 1, b), id: key.slice(b + 1) };
}

/** A name as one key token (src/livestore-keys.ts nameToken). */
export const token = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");

const GROUPS = { decisions: "decisions", tasks: "tasks", machines: "machines" };

/** The pages this layer can draw from live values. The others are named, not compared. */
export const SHADOWED = Object.keys(GROUPS);

// The page's fleet word for a machine token: "local" for this machine (the join's machine name).
const fleetOf = (machine, here) => (machine === here ? "local" : machine);

/**
 * One page's counts and rows from the live values, or null when this layer does not draw that page yet.
 * `here` is this machine's name in the keys (join.json's machine). Rows are `<fleet>|<spacedock token>|<item>`.
 */
export function shadowPage(page, values, here) {
  const rows = [];
  const counts = {};
  if (page === "decisions") {
    for (const [k, v] of values.entries("decisions")) {
      const p = splitKey(k);
      if (!p || !v) continue;
      const open = !v.answer && v.state !== "deferred" && v.state !== "answered";
      if (v.kind === "hold" && open) rows.push(`${fleetOf(p.machine, here)}|${p.spacedock}|${p.id}`);
    }
    counts.waiting = rows.length;
    return { counts, rows: rows.sort() };
  }
  if (page === "tasks") {
    for (const [k, v] of values.entries("tasks")) {
      const p = splitKey(k);
      if (!p || !v || p.id === "plan") continue;
      if (v.level == null || v.level === "task") rows.push(`${fleetOf(p.machine, here)}|${p.spacedock}|${p.id}`);
    }
    counts.tasks = rows.length;
    return { counts, rows: rows.sort() };
  }
  if (page === "machines") {
    for (const [k] of values.entries("fleet")) {
      const p = splitKey(k);
      if (p?.id === "machine") rows.push(`machine|${p.machine}|`);
    }
    counts.machines = rows.length;
    return { counts, rows: rows.sort() };
  }
  return null;
}

/**
 * Lists what differs between a page drawn today's way ({ counts, rows }, page words) and the same page drawn from the
 * live values. Page words are put in key tokens first (a spacedock's name becomes its key token) so the two read alike.
 * Returns [{ page, choice, what, today, live }].
 */
export function diffPage(page, choice, today, live) {
  const out = [];
  for (const [name, n] of Object.entries(live.counts))
    if (name in (today.counts ?? {}) && today.counts[name] !== n) out.push({ page, choice, what: `count ${name}`, today: today.counts[name], live: n });
  const norm = (r) => { const [f, sd, ...rest] = String(r).split("|"); return [f, token(sd), ...rest].join("|"); };
  const a = new Set((today.rows ?? []).map(norm)), b = new Set(live.rows);
  for (const r of a) if (!b.has(r)) out.push({ page, choice, what: "row only in today's read", row: r });
  for (const r of b) if (!a.has(r)) out.push({ page, choice, what: "row only in the live values", row: r });
  return out;
}
