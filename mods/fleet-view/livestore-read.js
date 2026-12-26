// The store layer of FleetView's live values (task P26.SS3.SH1.T2, shadow only).
//
// `readStore` answers where the values come from: the live connection when it holds any, else the last values the
// window saved (live/last.json), else nothing. `shadowPage` draws a page's counts and rows from those values, in the
// same words the screen check records them in, so the check can list what differs from today's reads.
// No page calls this yet: pages still read today's way (P26.SS4 onward moves them over).
import { LiveValues } from "./livestore.js";
import { COPY_MAGIC, loadCopy } from "./localcopy.js";

/** The values of a saved last.json (LiveValues.toJSON's shape), or null when the text is not one. */
export function parseLast(text) {
  // Task P30.SS1.SH1.T13: the saved local copy, one value per line (localcopy.js).
  if (String(text ?? "").replace(/^\uFEFF/, "").startsWith(`${COPY_MAGIC}\n`)) {
    const v = new LiveValues();
    return loadCopy(v, text).ok ? v : null;
  }
  let j;
  try { j = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return null; }
  if (!j || typeof j !== "object" || !j.buckets || typeof j.buckets !== "object") return null;
  const v = new LiveValues();
  for (const [b, o] of Object.entries(j.buckets)) for (const [k, val] of Object.entries(o ?? {})) v.set(b, k, val);
  v.asOf = j.asOf ? Date.parse(j.asOf) || null : null;
  v.complete = j.complete === true;
  return v;
}

/**
 * Task P26.SS5.SH1.T1 (D10): put a saved live/last.json into `target` (the window's LiveValues) so every page draws at once
 * after a restart, also while the store is down. Keeps the file's own "last change" time as the values' asOf. Returns false
 * (and changes nothing) when the text is not a last.json or holds no value.
 */
export function seedValues(target, text) {
  const saved = parseLast(text);
  // Task P10.SS1.SH1.T231: only a whole copy (every bucket read); a load that stopped part way saved 2 of 8 buckets.
  if (!saved || saved.size() === 0 || !saved.complete) return false;
  for (const [b, m] of saved.buckets) for (const [k, val] of m) target.set(b, k, val);
  target.asOf = saved.asOf;
  target.complete = true;
  return true;
}

/**
 * Task P26.SS5.SH1.T1 (D4): the note over every page while the live connection is not live. `joined`: this machine joined the
 * store; `phase`: the connection's phase; `held`: the window holds values (read live once, or seeded from last.json);
 * `asOf`: when the last change arrived (ms). `asOfText(at)` words the time ("as of 15:54"). Returns null when no note is
 * due, else { kind: "last" | "unreachable", text }. `own`: { at, error } of this machine's own records (ownread.js): `at` when
 * they were read just now, so what they say is current and only the other machines' values are old (task P30.SS1.SH1.T32).
 */
export function downNote({ joined, phase, quiet = false, held, asOf, own = null }, asOfText) {
  if (!joined) return null;
  const old = asOf ? asOfText(asOf) : "as of earlier";
  // Task P30.SS1.SH1.T64: the first poll takes minutes on a loaded PC, so the values drawn meanwhile say how old they are.
  if (held && !quiet && (phase === "connecting" || phase === "loading"))
    return { kind: "reading", text: own?.at ? `Reading the live store. This machine is current, from its own records; the other machines are ${old}` : `${old} · reading the live store; these are the last values` };
  // Silent for a while (livestore.js QUIET_MS), though the link is not given up yet: said the same way (task P30.SS1.SH1.T64).
  if (phase !== "down" && !(quiet && held)) return null;
  if (held && own?.at) return { kind: "last", text: `The live store is not answering. This machine is current, from its own records; the other machines are ${old}` };
  if (held && own?.error) return { kind: "last", text: `${old} · the live store is not answering, and this machine's own records could not be read (${own.error}); these are the last values` };
  if (held) return { kind: "last", text: `${asOf ? asOfText(asOf) : "as of earlier"} · the live store is not answering; these are the last values` };
  if (phase === "down") return { kind: "unreachable", text: "The live store cannot be reached, and this window holds no earlier values to show." };
  return null;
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
 * Each project once, as the pages show it (planmodel.js onePlanCopies): of the machines that hold a spacedock's plan, the
 * plan home's copy, else this machine's, else the first by name. Returns Map(spacedock token -> machine token).
 */
export function planHolders(values, here, home) {
  const held = new Map();
  for (const bucket of ["tasks", "decisions"])
    for (const k of values.keys(bucket)) {
      const p = splitKey(k);
      if (!p || p.spacedock === "_") continue;
      (held.get(p.spacedock) ?? held.set(p.spacedock, new Set()).get(p.spacedock)).add(p.machine);
    }
  const out = new Map();
  const want = home ? token(home) : null;
  for (const [sd, ms] of held)
    out.set(sd, want && ms.has(want) ? want : ms.has(here) ? here : [...ms].sort()[0]);
  return out;
}

/**
 * One page's counts and rows from the live values, or null when this layer does not draw that page yet.
 * `here` is this machine's name in the keys (join.json's machine); `home` the plan home's name (`fleetctl plan home`).
 * `choice` is the fleet selector's value. Rows are `<fleet>|<spacedock token>|<item>`, one copy of each project.
 */
export function shadowPage(page, values, here, home = null, choice = "all") {
  const rows = [];
  const counts = {};
  const holder = planHolders(values, here, home);
  // Under one fleet choice Decisions, Tasks and Machines are that machine's own copies; under "all" each project is shown once.
  const only = choice === "all" ? null : choice === "local" ? here : token(choice);
  const mine = (p) => holder.get(p.spacedock) === p.machine;
  const mineD = (p) => (only == null ? mine(p) : p.machine === only);
  if (page === "decisions") {
    for (const [k, v] of values.entries("decisions")) {
      const p = splitKey(k);
      if (!p || !v || !mineD(p)) continue;
      const open = !v.answer && v.state !== "deferred" && v.state !== "answered";
      if (v.kind === "hold" && open) rows.push(`${fleetOf(p.machine, here)}|${p.spacedock}|${p.id}`);
    }
    counts.waiting = rows.length;
    return { counts, rows: rows.sort() };
  }
  if (page === "tasks") {
    for (const [k, v] of values.entries("tasks")) {
      const p = splitKey(k);
      if (!p || !v || p.id === "plan" || !mineD(p)) continue;
      if (v.level == null || v.level === "task") rows.push(`${fleetOf(p.machine, here)}|${p.spacedock}|${p.id}`);
    }
    counts.tasks = rows.length;
    return { counts, rows: rows.sort() };
  }
  if (page === "machines") {
    for (const [k] of values.entries("fleet")) {
      const p = splitKey(k);
      if (p?.id === "machine" && (only == null || p.machine === only)) rows.push(`machine|${p.machine}|`);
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

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./livestore-read.js";
import { registerMod } from "./modreg.js";
registerMod("livestore-read", SELF_MOD);
