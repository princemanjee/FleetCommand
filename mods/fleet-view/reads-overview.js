// What a project's Overview tab reads from the live store: today the whole project (task P39.SS2.SH1.T2).
import { wholeProject } from "./reads-shared.js";

export const reads = (c) => wholeProject(c);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-overview.js";
import { registerMod } from "./modreg.js";
registerMod("reads-overview", SELF_MOD);
