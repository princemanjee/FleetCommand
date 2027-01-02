// The line of a running workflow on a project's card (its name, step n of m, since when). projectsview.js calls this for
// each card it makes; nothing is drawn here yet. It runs in a draw: a read is spawned with `cx`, never made here.
/** The card's run line, or null. `r` is the card's row (projectsmodel.js projectSummary). */
export function projectRunLine(_ws, _t, _r, _cx) { return null; }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectrunline.js";
import { registerMod } from "./modreg.js";
registerMod("projectrunline", SELF_MOD);
