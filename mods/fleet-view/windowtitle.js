// The window title (ticket 36): `fleetctl install ui` / `fleetctl upgrade` write FleetCommand to
// <fleet home>/insignia/title.txt, and `fleetctl icon restore` removes it. When Herdr starts the
// status part reads it and sets the OS window title (the app's own title comes back when the file
// is gone, because the title does not outlive the app).
import * as herdr from "herdr";
import * as fs from "./safefs.js";
import { defaultFleetHome, fleetHome, primeFleetHome } from "./lib.js";

export async function readWindowTitle(dir = fleetHome()) {
  try {
    const file = `${dir}/insignia/title.txt`;
    if (typeof herdr.readTextFile === "function") {
      const text = await herdr.readTextFile(file);
      if (text !== null && text !== undefined) {
        const t = text.trim();
        return t === "" ? null : t;
      }
    }
    const t = (await fs.readFile(file, "utf8")).trim();
    return t === "" ? null : t;
  } catch {
    return null;
  }
}

export function applyWindowTitle(setWindowTitle) {
  (async () => {
    try {
      const early = (await readWindowTitle()) ?? (await readWindowTitle(defaultFleetHome()));
      if (early !== null && typeof setWindowTitle === "function") setWindowTitle(early);
    } catch {}
    try { await primeFleetHome(); } catch {}
    const t = (await readWindowTitle()) ?? (await readWindowTitle(defaultFleetHome()));
    if (t !== null && typeof setWindowTitle === "function") setWindowTitle(t);
  })().catch(() => {});
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./windowtitle.js";
import { registerMod } from "./modreg.js";
registerMod("windowtitle", SELF_MOD);
