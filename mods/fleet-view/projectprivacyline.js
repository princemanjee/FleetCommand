// The line on a project's Settings tab when private files are in its repository's history. workspace.js calls this;
// nothing is drawn here yet.
/** The line, or null. `p` is the loaded project. */
export function projectPrivacyLine(_ws, _t, _p, _cx) { return null; }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectprivacyline.js";
import { registerMod } from "./modreg.js";
registerMod("projectprivacyline", SELF_MOD);
