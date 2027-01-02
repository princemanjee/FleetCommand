// What the Dashboard reads from the live store beside what every page shares (task P39.SS2.SH1.T2).
export const reads = () => [{ bucket: "spacedocks", filter: "*.*.activity" }, { bucket: "spacedocks", filter: "*.*.dock" }];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-dashboard.js";
import { registerMod } from "./modreg.js";
registerMod("reads-dashboard", SELF_MOD);
