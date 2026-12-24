// The Projects page reads each project's plan from its plan file (task P10.SS1.SH1.T183). The owner, 20 Dec 03:54: "the
// proijects pagee hjas never worked..." (cards stuck on "Reading its plan…", "0 of 0 done · 0%", "changed never"). The
// page waited on fleetctl for everything: the list of projects and every plan came from `screen fleet --snapshots`
// (about 20 s on the Mac, every machine asked, the ROG offline), so a card waited on the slowest or dead machine.
//
// Now, as the chat reads chat.jsonl (task P10.SS1.SH1.T176):
//   - the page draws at once what it saved last, each card marked "as of" until its plan is read again;
//   - the list of projects comes from that saved list, this machine's registry (`spacedocks.json` in the fleet home)
//     and the plan home's registry (`fleetctl --fleet <home> spacedock ls`, under a second), the full fleet listing
//     only adding to it when it comes;
//   - each project's plan is read from the plan home's copy of its plan file, `<repo>/.fleet/ledger/plan.json`, over
//     herdr-core's file read (`hc file read --on <machine>`, about 70 ms), else from this machine's copy, else from
//     another real machine's: a project's progress is its Tasks done against all, counted from that file;
//   - reports and decisions come machine by machine afterwards; a machine herdr-core cannot reach is "offline" on its
//     row and asked nothing.
// Later the live store (P26) feeds the page. No gpui or herdr import: this loads in tests on every platform.

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? "" : String(x));
const slash = (p) => str(p).replace(/\\/g, "/").replace(/\/+$/, "");
const fleetKey = (f) => (!f || f === "local" ? "local" : str(f));

/** The plan file of the copy at `path` (any machine's spelling of the folder). */
export const planFileOf = (path) => `${slash(path)}/.fleet/ledger/plan.json`;

/** The shared-store key of the saved page. */
export const SAVED_KEY = "mp.projectsLast";
/** Items kept per list on a saved card ("and N more" still counts them all). */
export const SAVED_LIST_MAX = 12;

/**
 * The plan items of a plan file's text: `{ items: [...] }` (an older plan may be a bare list). null when the text is
 * not a plan.
 */
export function planItemsOf(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let j;
  try {
    j = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  const items = Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : null;
  return items ? items.filter((x) => x && typeof x === "object") : null;
}

/**
 * Each machine's state from `hc machine ls --json`: Map name -> { reach: "online" | "offline", hosted, why }. A machine
 * on a loopback address is a test container reached through this one.
 */
export function machineStates(json) {
  const out = new Map();
  for (const m of arr(json?.machines)) {
    if (!m?.name) continue;
    const offline = m.state === "unreachable" || m.state === "offline" || m.state === "unavailable";
    out.set(str(m.name), {
      reach: offline ? "offline" : "online",
      hosted: /(^|@|\/\/)(127\.|localhost|\[?::1)/i.test(str(m.target)) || Boolean(m.via),
      why: offline ? str(m.why) : "",
    });
  }
  return out;
}

/**
 * The plan home as the page names fleets: "local" when it is this machine (herdr-core lists no machine of that name),
 * else its name; null when none is set. `setting` is the fleet settings' `plan_home_sector`; `listed` the fleet
 * listing's answer when it is in (`screen fleet`'s planHome.fleet), which wins.
 */
export function homeFleet(setting, machines, listed = null) {
  if (listed) return fleetKey(listed);
  if (!setting) return null;
  // herdr-core's list not read: the setting's name as it is (a copy there is read if the listing names one).
  if (!machines) return str(setting);
  return machines.has(str(setting)) ? str(setting) : "local";
}

/**
 * Every copy of every project, each once: [{ name, fleet, path, slug?, hosted? }]. Sources, in order of trust: the
 * fleet listing (`listed`, lib.js listProjects: it carries each copy's slug), the plan home's registry (`homeList`, as
 * `spacedock ls --json` lists it), the other machines' registries (`remotes`), this machine's registry (`localList`,
 * spacedocks.json) and what was saved last (`saved`). A copy is one fleet and one folder.
 */
export function mergeCopies({ listed = [], homeList = [], home = null, remotes = [], localList = [], saved = [] } = {}) {
  const out = [];
  const seen = new Map();
  const keyOf = (c) => `${fleetKey(c.fleet)}|${slash(c.path).toLowerCase() || str(c.name).toLowerCase()}`;
  const add = (c, extra = {}) => {
    if (!c?.name) return;
    if (c.loose || c.missing || c.gone || c.exists === false) return;
    const copy = { name: str(c.label ?? c.name), fleet: fleetKey(c.fleet), path: str(c.path), ...extra };
    if (c.slug) copy.slug = str(c.slug);
    if (c.hosted != null) copy.hosted = Boolean(c.hosted);
    const k = keyOf(copy);
    const had = seen.get(k);
    if (had) {
      // A later source fills only what an earlier one did not know.
      for (const [f, v] of Object.entries(copy)) if (had[f] == null || had[f] === "") had[f] = v;
      return;
    }
    seen.set(k, copy);
    out.push(copy);
  };
  for (const c of arr(listed)) add(c);
  if (home) for (const c of arr(homeList)) add({ ...c, fleet: home });
  // Each other machine's registry (`fleetctl --fleet <machine> spacedock ls`): [{ fleet, list }].
  for (const r of arr(remotes)) for (const c of arr(r?.list)) add({ ...c, fleet: r.fleet });
  for (const c of arr(localList)) add({ ...c, fleet: "local" });
  for (const c of arr(saved)) add(c);
  return out;
}

/**
 * Where a project's plan is read from, in order: the plan home's copy, this machine's, then the other real machines'
 * (a test container's never: its copy is not merged into the one plan). Offline machines are left out. `copies` are
 * one project's (mergeCopies), `reachOf(fleet)` says "offline" for a machine that cannot be reached.
 */
export function planSources(copies, home, { hostedOf = () => false, reachOf = () => "online" } = {}) {
  const real = arr(copies).filter((c) => c?.path && !c.hosted && !hostedOf(c.fleet));
  const rank = (c) => (home && fleetKey(c.fleet) === fleetKey(home) ? 0 : fleetKey(c.fleet) === "local" ? 1 : 2);
  return real
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c)
    .filter((c) => reachOf(c.fleet) !== "offline");
}

/** A project's name as the page groups copies: one card per name, case aside (task P10.SS1.SH1.T175). */
export const projectKey = (name) => str(name).toLowerCase();

/** A card as it is saved: its lists cut to SAVED_LIST_MAX (their counts kept), nothing the next start cannot use. */
export function savedRow(r) {
  const cut = (l) => arr(l).slice(0, SAVED_LIST_MAX);
  return {
    ...r,
    working: cut(r.working),
    other: cut(r.other),
    admiral: arr(r.admiral),
    counts: { working: arr(r.working).length, other: arr(r.other).length },
    asOf: undefined,
  };
}

/**
 * The page saved for the next start: { v, at, home, copies, rows }. `rows` the cards drawn now (one each, fresh or
 * not); a card still marked "as of" keeps the time it was read.
 */
export function savedPage(rows, copies, home, now = new Date(), here = null) {
  return {
    v: 1,
    at: now.toISOString(),
    home: home ?? null,
    // This machine's name as the others call it, so a restarted window names it before the fleet listing is in.
    here: here ?? null,
    copies: arr(copies).map((c) => ({ name: c.name, fleet: c.fleet, path: c.path, ...(c.hosted ? { hosted: true } : {}) })),
    rows: arr(rows).map((r) => ({ ...savedRow(r), asOf: r.asOf ?? now.toISOString() })),
  };
}

/** A saved page read back, or null: its cards each marked "as of" the time it was read. */
export function readSavedPage(v) {
  if (!v || typeof v !== "object" || v.v !== 1 || !Array.isArray(v.rows) || typeof v.at !== "string") return null;
  const rows = v.rows.filter((r) => r && typeof r === "object" && r.name && r.progress).map((r) => ({
    ...r,
    asOf: typeof r.asOf === "string" ? r.asOf : v.at,
    working: arr(r.working),
    other: arr(r.other),
    admiral: arr(r.admiral),
    copies: arr(r.copies),
    machines: arr(r.machines),
  }));
  return { at: v.at, home: v.home ?? null, here: typeof v.here === "string" && v.here ? v.here : null, copies: arr(v.copies).filter((c) => c?.name), rows };
}

/** The words for a machine's row on a card. */
export const REACH_WORDS = {
  offline: "offline",
  reading: "reading its reports…",
  in: "reports read",
  failed: "reports not read",
  plan: "plan read here",
};

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectsplan.js";
import { registerMod } from "./modreg.js";
registerMod("projectsplan", SELF_MOD);
