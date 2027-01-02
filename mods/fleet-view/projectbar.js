// The bar at the top of the Projects page (New project, Register a project), and the page's words when there is no
// project. projectsview.js calls both; nothing is drawn here yet.
/** The bar, or null. */
export function projectBar(_ws, _t, _cx) { return null; }
/** What the page says with no project registered; `text` is the page's own words. */
export function emptyProjectsText(text) { return text; }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectbar.js";
import { registerMod } from "./modreg.js";
registerMod("projectbar", SELF_MOD);
