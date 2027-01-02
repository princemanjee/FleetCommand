// What a project's Board tab reads from the live store: nothing of the project (task P39.SS2.SH2.T2). The Board draws what
// `fleetctl board` prints (boardview.js); a demo project's is drawn from its own tasks.
export const reads = () => [];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-board.js";
import { registerMod } from "./modreg.js";
registerMod("reads-board", SELF_MOD);
