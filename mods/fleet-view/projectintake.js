// Grilling and Spec on a project's page. workspace.js draws this for the tab "intake"; nothing is drawn here yet, and no
// tab leads to it (toolbar.js PROJECT_TABS).
/** The tab's body, or null. `p` is the loaded project. */
export function projectIntake(_ws, _t, _p, _cx) { return null; }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectintake.js";
import { registerMod } from "./modreg.js";
registerMod("projectintake", SELF_MOD);
