// What a project's Epics tab reads from the live store: the Planets and Space Stations; what stands below them is
// asked for as it is opened (planview.js, task P39.SS2.SH2.T1).
import { topReads } from "./reads-shared.js";

export const reads = (c) => topReads(c);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-epics.js";
import { registerMod } from "./modreg.js";
registerMod("reads-epics", SELF_MOD);
