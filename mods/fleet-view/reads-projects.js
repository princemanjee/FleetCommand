// What the Projects page reads from the live store (task P39.SS2.SH1.T2).
// Every card, the project in view's too, is drawn from its summary (task P39.SS2.SH2.T6): no task and no agent is read.
export const reads = () => [{ bucket: "spacedocks", filter: "*.*.dock" }];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-projects.js";
import { registerMod } from "./modreg.js";
registerMod("reads-projects", SELF_MOD);
