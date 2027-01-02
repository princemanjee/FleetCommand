// The Register a project form. form.js imports this file; declare the form here with its declareForm. Nothing is declared
// yet.
export {};

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectregisterform.js";
import { registerMod } from "./modreg.js";
registerMod("projectregisterform", SELF_MOD);
