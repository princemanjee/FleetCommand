// What the Decisions page reads from the live store; the open decisions are read for every page (task P39.SS2.SH1.T2).
export const reads = (c) => [
  { bucket: "decisions", name: "recent", keys: c.recent ?? [] },
  { bucket: "spacedocks", filter: "*.*.dock" },
  { bucket: "assimilations", filter: ">" },
];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-decisions.js";
import { registerMod } from "./modreg.js";
registerMod("reads-decisions", SELF_MOD);
