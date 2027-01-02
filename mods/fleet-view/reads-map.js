// What the Map reads from the live store (task P39.SS2.SH1.T2).
import { ofProject } from "./reads-shared.js";

export const reads = (c) => [...ofProject(c, "tasks", "agents"), { bucket: "assimilations", filter: ">" }];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-map.js";
import { registerMod } from "./modreg.js";
registerMod("reads-map", SELF_MOD);
