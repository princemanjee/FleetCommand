// What the Ship's log reads from the live store: its newest lines (task P39.SS2.SH1.T2).
export const reads = () => [{ bucket: "log", tail: true }];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-shipslog.js";
import { registerMod } from "./modreg.js";
registerMod("reads-shipslog", SELF_MOD);
