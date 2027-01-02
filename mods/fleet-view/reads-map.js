// What the Map reads from the live store (task P39.SS2.SH2.T8): the summaries (pagereads.js BASE), and by key what its
// ships need beyond them: the running agents' tickets, and the ended agents whose ship still stands on the map. mapview.js
// names them (wantKeys); the ended agents of the project in view are read when "Past ships" is pressed (lib.js liveReadNow).
let want = { tasks: [], agents: [] };
let said = "";

/** The keys the ships drawn now need. Whether that is news: the store is asked again then. */
export function wantKeys(tasks, agents) {
  const next = { tasks: [...new Set(tasks)].sort(), agents: [...new Set(agents)].sort() };
  const sign = JSON.stringify(next);
  if (sign === said) return false;
  said = sign;
  want = next;
  return true;
}

export const reads = () => [
  ...["tasks", "agents"].filter((b) => want[b].length).map((bucket) => ({ bucket, name: `map-${bucket}`, keys: want[bucket] })),
  { bucket: "assimilations", filter: ">" },
];

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-map.js";
import { registerMod } from "./modreg.js";
registerMod("reads-map", SELF_MOD);
