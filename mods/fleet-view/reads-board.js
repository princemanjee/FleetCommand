// What a project's Board tab reads from the live store (task P39.SS2.SH2.T2): no task, agent or decision of the project. The
// Board draws what `fleetctl board` prints (boardview.js); a demo project's is drawn from its own tasks. The one value read is
// the plan's own name (`<machine>.<project>.plan`, kept beside the tasks), which the page's header says and no summary has.
import { pickReads } from "./reads-shared.js";

export const reads = (c) => pickReads(c, { ids: ["plan"] });

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-board.js";
import { registerMod } from "./modreg.js";
registerMod("reads-board", SELF_MOD);
