// What the Assimilations page reads from the live store (task P39.SS2.SH1.T2).
export const reads = () => [{ bucket: "assimilations", filter: ">" }];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-assimilations.js";
import { registerMod } from "./modreg.js";
registerMod("reads-assimilations", SELF_MOD);
