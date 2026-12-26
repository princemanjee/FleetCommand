// The Plan tab's last rows, kept as the chat keeps its last lines (task P30.SS1.SH1.T64): in the window's shared values, which
// the app reads from disk before the first frame. A restarted window draws them at once, marked "as of <time>"; the plan's
// own cache took 3.3 to 8.6 s on the PC with no store, and the tab was a skeleton meanwhile.
import { shared } from "herdr";
import { savedKey } from "./chatsaved.js";
import { noteLater } from "./drawpace.js";

export const PLAN_KEY = "mp.planLast";
/** The rows kept: more than a tall window shows, few enough for a short first draw. */
export const PLAN_ROWS = 50;

/** Keep what the Plan tab shows: `summary` its line of totals, `rows` planmodel.js treeRows, `names` the levels' names. */
export function keepPlan(slug, { summary, rows, names, at }) {
  if (!slug || !rows.length) return;
  noteLater(PLAN_KEY, {
    slug: savedKey(slug), at, summary, more: Math.max(0, rows.length - PLAN_ROWS),
    rows: rows.slice(0, PLAN_ROWS).map(({ item, depth, counts, hasKids, open }) => ({
      id: item.id, level: names[item.level] ?? item.level, title: String(item.title ?? "").slice(0, 160), status: item.status, depth, kids: Boolean(hasKids), open: Boolean(open),
      done: counts?.done ?? null, total: counts?.total ?? null, percent: counts?.percent ?? null,
    })),
  });
}
/** The plan kept for `slug`, or null. */
export function planLast(slug) {
  try {
    const s = shared(PLAN_KEY);
    return s && slug && s.slug === savedKey(slug) && Array.isArray(s.rows) && s.rows.length ? s : null;
  } catch { return null; }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planlast.js";
import { registerMod } from "./modreg.js";
registerMod("planlast", SELF_MOD);
