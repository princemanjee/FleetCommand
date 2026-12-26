// The mod's module registry (task P30.SS1.SH1.T13). It imports nothing of the mod, so it is never loaded twice for a reason
// of its own.
//
// Herdr loads a mod's modules as `x.js?v=N`. In the real window something during the first store read moves N on without
// reloading the views; the next run-time import() of a module already loaded (the sidebar's fill watchdog every 15 s, a
// decision's save, a click) then loaded that module, lib.js and every module after it again (?v=2), and every view of the
// first copy said "Updating…" for good. Each module registers its own namespace as it loads (registerMod at its end);
// modOf hands a run-time import that copy and asks Herdr only for a module not loaded yet.

const REG = (globalThis.__fvModNs ??= {});

/** Called once by each module as it loads, with its own namespace. The newest load of a module wins. */
export function registerMod(name, ns) {
  REG[name] = ns;
}

/** Herdr starts a window's mods again at most once a minute (herdr-app src/window.rs, recover_mods); a little over that. */
export const FRESH_AFTER_MS = 65000;
/** A change being written that only this runtime knows of: +1 when it begins, -1 when it ends. None is cut off by an update. */
export function holdRuntime(n) { globalThis.__fvHeld = Math.max(0, (globalThis.__fvHeld ?? 0) + n); }

/**
 * The views main.js hands Herdr: the ones this window loaded for build `id`, else what `load()` gives, kept for the next
 * time. "dev" (a source checkout) is always loaded.
 *
 * Another build in a window that has one (an update, task P30.SS1.SH1.T94) is not loaded beside it: the script runtime never
 * lets go of a module, so each update cost the window's heap some 10 MiB for good, up to the ceiling where herdr-app 0.1.21
 * crashes. For an error that says "out of memory" Herdr closes every mod of the window and loads them in a new runtime
 * (terminals stay), which reads the new build. It does so once a minute at most: a runtime younger than that, or one with a
 * change still being written, loads the build in place.
 */
export async function viewsOf(id, load, now = Date.now()) {
  const have = globalThis.__fvViews;
  if (have && id !== "dev" && have.id === id) return have.views;
  const since = have ? have.since ?? 0 : now; // a build from before this one kept no time: old enough
  if (have && id !== "dev" && now - since >= FRESH_AFTER_MS && !globalThis.__fvHeld)
    throw new Error("FleetView was updated: it starts again in a new script runtime, so the old build is not kept beside it (out of memory otherwise)");
  const views = load();
  globalThis.__fvViews = { id, views, since }; // the promise: two blocks mounted at once share one load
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
