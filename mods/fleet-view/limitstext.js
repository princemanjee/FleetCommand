// What the Claude Code and Codex limit figures say (task P30.SS2.SH4.T5).
//
// The owner's status bar, 25 Dec 2026, read "Claude 100%" and "Codex 99%": of what (used or left, five hours or a week) was
// not said, and neither figure was true. The values (shared "mp.limits") had been read on 22 and 19 Dec and never since:
// Claude's week had ended on 23 Dec, and a window that has ended was shown as "100%" left; Codex's was a month's window
// read six days before. A figure now names its window and says "left"; one read a while ago says when; and a window that
// has ended since it was read is "not read", never 100%.
//
// Pure functions. No imports but the module registry: they run under Bun too.

/** A reading older than this says when it was read. */
export const STALE_MS = 30 * 60 * 1000;

const winLabel = (m) => (m === 300 ? "5 h" : m === 10080 ? "week" : m >= 40000 ? "month" : m ? `${Math.round(m / 60)} h` : "");
const ms = (iso) => { const n = typeof iso === "number" ? iso : Date.parse(iso ?? ""); return Number.isFinite(n) ? n : null; };

/** How long ago, in a few letters: "now", "12 min ago", "5 h ago", "6 d ago". */
export function agoText(at, now = Date.now()) {
  const m = Math.max(0, Math.round((now - at) / 60000));
  if (m < 1) return "now";
  if (m < 60) return `${m} min ago`;
  if (m < 2880) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

/**
 * One provider's windows as last read: { at (ms the reading was taken, or null), wins: [{ label, pct (left, 0 to 100),
 * reset (ms or null) }] (the windows still running, the main one first), ended: [label] (windows that ended since),
 * undated (the program did not say when its figures were taken: `at` is null then, never the time we asked) }.
 * `entry` is `mp.limits.claude` or `.codex`; `checked` the time the window saved the reading.
 */
export function limitWindows(key, entry, checked = null, now = Date.now()) {
  const undated = Boolean(entry?.undated);
  const out = { at: undated ? null : ms(entry?.at) ?? ms(checked), undated, wins: [], ended: [] };
  if (!entry?.ok) return out;
  const raw = key === "claude"
    ? [["5 h", entry.five_hour], ["week", entry.seven_day], ...(Array.isArray(entry.models) ? entry.models : []).map((m) => [`${m.name} week`, m])]
    : [[winLabel(entry.primary?.window_minutes) || "limit", entry.primary], [winLabel(entry.secondary?.window_minutes) || "week", entry.secondary]];
  for (const [label, w] of raw) {
    if (!w) continue;
    const reset = ms(w.resets_at);
    if (reset != null && reset < now) { out.ended.push(label); continue; }
    out.wins.push({ label, pct: Math.max(0, Math.min(100, 100 - (Number(w.used) || 0))), reset });
  }
  return out;
}

/**
 * The status bar's words for one provider: { text, tip, pct (the main window's percent left, or null), stale }.
 * `r`: { name, err, signedOut, at, undated, wins, ended } (sidebar.js limitRows); `canRead`: whether this version can read
 * the limits again. Only `signedOut` asks for a login: any other `err` is why the limit was not read.
 */
export function limitFigure(r, { now = Date.now(), canRead = true } = {}) {
  if (r.signedOut) return { text: `${r.name} log in`, tip: `${r.name}: ${r.err}`, pct: null, stale: false, signedOut: true };
  const main = r.wins?.[0];
  const read = r.at != null ? agoText(r.at, now) : null;
  const stale = Boolean(r.undated) || (r.at != null && now - r.at > STALE_MS);
  const why = canRead ? "" : "\nThis version has no command that reads the limits, so the figure is not renewed.";
  if (!main) {
    const ended = r.ended?.length ? `The last reading${read ? ` (${read})` : ""} was of a ${r.ended.join(" and ")} window that has ended since.` : r.err ?? "Not read yet.";
    return { text: `${r.name} limit: not read`, tip: `${r.name} usage limit\n${ended}${why}`, pct: null, stale: true, signedOut: false };
  }
  const lines = r.wins.map((w) => `${w.label}: ${Math.round(w.pct)}% left${w.reset ? `, resets ${agoUntil(w.reset, now)}` : ""}`);
  const age = r.undated ? ", age not known" : stale ? `, read ${read}` : "";
  return {
    text: `${r.name} ${main.label} ${Math.round(main.pct)}% left${age}`,
    tip: `${r.name} usage limit: how much of each window is left\n${lines.join("\n")}${read ? `\nRead ${read}.` : ""}${stale ? " It may have changed since." : ""}${why}`,
    pct: main.pct, stale, signedOut: false,
  };
}

/**
 * The Dashboard's limits panel: { read (when the oldest reading shown was taken, once that is a while ago, else null),
 * rows }. Claude and Codex are always both there: a row is a bar ({ key, label, pct }) for each window still running,
 * or, for a provider with none (its window ended, it was never read, or it is signed out), one line in the status
 * bar's own words ({ key, text, tip }: "Claude limit: not read", "Codex log in"). `L` is the saved `mp.limits`.
 */
export function limitPanel(L, { now = Date.now(), canRead = true } = {}) {
  const rows = [];
  const ages = [];
  for (const [key, name] of [["claude", "Claude"], ["codex", "Codex"]]) {
    const e = L?.[key], w = limitWindows(key, e, L?.checked, now);
    if (w.wins.length) {
      if (w.at != null) ages.push(w.at);
      for (const x of w.wins) rows.push({ key, label: `${name} ${x.label}`, pct: x.pct });
      continue;
    }
    const f = limitFigure({ name, err: e && !e.ok ? e.err : !L ? "Checking…" : null, signedOut: Boolean(e && !e.ok && e.signed_out), at: w.at, wins: [], ended: w.ended }, { now, canRead });
    rows.push({ key, text: f.text, tip: f.tip });
  }
  const oldest = ages.length ? Math.min(...ages) : null;
  return { read: oldest != null && now - oldest > STALE_MS ? `read ${agoText(oldest, now)}` : null, rows };
}

function agoUntil(reset, now) {
  const m = Math.max(0, Math.round((reset - now) / 60000));
  return m < 60 ? `in ${m} min` : m < 2880 ? `in ${Math.round(m / 60)} h` : `in ${Math.round(m / 1440)} d`;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./limitstext.js";
import { registerMod } from "./modreg.js";
registerMod("limitstext", SELF_MOD);
