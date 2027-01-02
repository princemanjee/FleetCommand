// What a project's Activity tab reads from the live store (task P39.SS2.SH2.T3): its agents (each run names one, ended or not).
// The tickets of the runs on screen are asked for by key (projectactivity.js).
import { ofProject } from "./reads-shared.js";

export const reads = (c) => ofProject(c, "agents");

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-activity.js";
import { registerMod } from "./modreg.js";
registerMod("reads-activity", SELF_MOD);
