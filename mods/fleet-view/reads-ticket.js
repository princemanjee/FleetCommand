// What the side panel of one ticket reads from the live store (task P39.SS2.SH1.T2): that ticket, never its project.
import { token } from "./livestore-read.js";
import { itemKey, pickReads } from "./reads-shared.js";

const arr = (x) => (Array.isArray(x) ? x : []);
/** The ids above a plan item: "P1", "P1.SS1" and "P1.SS1.SH1" for "P1.SS1.SH1.T5". */
const above = (id) => String(id).split(".").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("."));

/**
 * `c`: { project, machine, id }, the ticket in the panel; `task`: its value once that is here. The ticket with what stands above
 * it (its Planet's name, the priority it has from there), its decision, its agent's record on whichever machine that ran (the
 * proof is there), and then the tickets it waits for, which only the ticket itself names.
 */
export function ticketReads(c, task = null) {
  if (!c?.project || !c.machine || c.id == null) return [];
  const key = itemKey(c, c.id), up = above(c.id), parent = task?.parent;
  return [
    ...pickReads(c, { ids: [c.id, ...up] }),
    { bucket: "decisions", name: key, keys: [key] },
    { bucket: "agents", filter: `*.${token(c.project)}.${key.split(".").slice(2).join(".")}` },
    // A Planet's panel lists its tasks.
    ...pickReads(c, { ids: [...arr(task?.after), ...(up.includes(String(parent ?? "")) ? [] : [parent])], branch: task?.level === "epic" ? c.id : null }),
  ];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-ticket.js";
import { registerMod } from "./modreg.js";
registerMod("reads-ticket", SELF_MOD);
