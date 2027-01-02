import { headOf, summedCopies } from "./reads-shared.js";

/** How many of each project's newest answered decisions the Decisions page reads first (task P39.SS2.SH2.T10). */
export const RECENT_FIRST = 5;
/** How many more per project each scroll or "Read older answers" asks for. */
export const RECENT_STEP = 5;
const STATE = (globalThis.__fvDecReads ??= { limit: RECENT_FIRST });
export const recentLimit = () => STATE.limit;
export function setRecentLimit(n) {
  STATE.limit = Math.max(RECENT_FIRST, Number(n) || RECENT_FIRST);
  return STATE.limit;
}
export function resetRecentLimit() {
  STATE.limit = RECENT_FIRST;
  return STATE.limit;
}

/** The first `n` keys of each `<machine>.<spacedock>` copy, keeping the newest-first order the summaries put them in. */
export function firstRecent(keys, n = STATE.limit) {
  const seen = new Map();
  const out = [];
  for (const k of keys ?? []) {
    const i = k.indexOf("."), j = i < 0 ? -1 : k.indexOf(".", i + 1);
    const copy = j < 0 ? k : k.slice(0, j);
    const had = seen.get(copy) ?? 0;
    if (had >= n) continue;
    seen.set(copy, had + 1);
    out.push(k);
  }
  return out;
}

/** How many answered decisions beyond `limit` per copy the summaries still name. */
export function moreRecentCount(values, limit = STATE.limit) {
  if (!values?.keys) return 0;
  let more = 0;
  for (const copy of summedCopies(values)) {
    const recent = headOf(values, copy)?.recent;
    if (Array.isArray(recent) && recent.length > limit) more += recent.length - limit;
  }
  return more;
}

// What the Decisions page reads from the live store; the open decisions are read for every page (task P39.SS2.SH1.T2).
// Task P39.SS2.SH2.T10: read the newest RECENT_FIRST answered decisions of each project first; more when the list is scrolled.
export const reads = (c) => [
  { bucket: "decisions", name: "recent", keys: firstRecent(c.recent, c.recentLimit ?? STATE.limit) },
  { bucket: "spacedocks", filter: "*.*.dock" },
  { bucket: "assimilations", filter: ">" },
];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-decisions.js";
import { registerMod } from "./modreg.js";
registerMod("reads-decisions", SELF_MOD);
