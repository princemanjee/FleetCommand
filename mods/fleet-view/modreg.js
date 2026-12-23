// The mod's module registry (task P30.SS1.SH1.T13). It imports nothing of the mod, so it is never loaded twice for a reason
// of its own.
//
// Herdr loads a mod's modules as `x.js?v=N`. In the real window something during the first store read moves N on without
// reloading the views; the next run-time import() of a module already loaded (the sidebar's fill watchdog every 15 s, a
// decision's save, a click) then loaded that module, lib.js and every module after it again (?v=2), and every view of the
// first copy said "Updating…" for good. Each module registers its own namespace as it loads (registerMod at its end);
// modOf hands a run-time import that copy and asks Herdr only for a module not loaded yet.

import { setShared } from "herdr";

const REG = (globalThis.__fvModNs ??= {});
// Modules loaded more than once, in load order (the last of a run is the one that was asked for): a proof run reads it.
const TWICE = (globalThis.__fvModTwice ??= []);

/** Called once by each module as it loads, with its own namespace. The newest load of a module wins. */
export function registerMod(name, ns) {
  if (REG[name]) {
    TWICE.push({ name, at: Date.now() });
    try { setShared("mp.modTwice", TWICE.slice(-200)); } catch {}
  }
  REG[name] = ns;
}

/**
 * The views main.js hands Herdr: the ones this window loaded for build `id`, else what `load()` gives, kept for the next
 * time. "dev" (a source checkout) is always loaded.
 */
export async function viewsOf(id, load) {
  const have = globalThis.__fvViews;
  if (have && id !== "dev" && have.id === id) return have.views;
  const views = load();
  globalThis.__fvViews = { id, views }; // the promise: two blocks mounted at once share one load
  try {
    return await views;
  } catch (e) {
    if (globalThis.__fvViews?.views === views) globalThis.__fvViews = undefined;
    throw e;
  }
}

/** The loaded copy of module `name` (a promise, like import()); `load()` (the caller's own import()) only when none is. */
export function modOf(name, load) {
  const m = REG[name];
  return m ? Promise.resolve(m) : load();
}
