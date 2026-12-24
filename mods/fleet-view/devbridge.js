// Development-only remote control (used while designing). Disabled in the published package.
export function startDevBridge() {}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./devbridge.js";
import { registerMod } from "./modreg.js";
registerMod("devbridge", SELF_MOD);
