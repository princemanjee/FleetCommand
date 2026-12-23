// The mod's module registry (task P30.SS1.SH1.T13). It imports nothing, so it is never loaded twice for a reason of its own.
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

/** The loaded copy of module `name` (a promise, like import()); `load()` (the caller's own import()) only when none is. */
export function modOf(name, load) {
  const m = REG[name];
  return m ? Promise.resolve(m) : load();
}
