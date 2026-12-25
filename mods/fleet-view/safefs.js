// The app's fs/promises, with every refusal as a rejected promise (P1.SS2.SH1.T10).
// The app's fs throws at once, not through its promise, for a path outside the mod's granted folders
// ("… is outside every granted read root"), so `fs.exists(x).catch(() => false)` did not catch it: on a Mac
// the Editor's look for /opt/homebrew/bin/nvim threw and the page stayed on "Opening the editor on macos…".
// The mod imports fs from here; a function the app does not have is undefined here too, as there.
import * as raw from "fs/promises";

export const settle = (f) => (...args) => {
  try { return Promise.resolve(f(...args)); } catch (e) { return Promise.reject(e); }
};
const out = {};
for (const [k, f] of Object.entries(raw)) if (typeof f === "function") out[k] = settle(f);
export const { readFile, writeFile, readdir, exists, unlink, rmdir, mkdir, stat, rm } = out;

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./safefs.js";
import { registerMod } from "./modreg.js";
registerMod("safefs", SELF_MOD);
