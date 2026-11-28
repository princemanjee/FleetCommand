// The window title (ticket 36): `fleetctl install ui` / `fleetctl upgrade` write FleetCommand to
// <fleet home>/insignia/title.txt, and `fleetctl icon restore` removes it. When Herdr starts the
// status part reads it and sets the OS window title (the app's own title comes back when the file
// is gone, because the title does not outlive the app).
import * as fs from "./safefs.js";
import { fleetHome, primeFleetHome } from "./lib.js";

export async function readWindowTitle(dir = fleetHome()) {
  try {
    const t = (await fs.readFile(`${dir}/insignia/title.txt`, "utf8")).trim();
    return t === "" ? null : t;
  } catch {
    return null;
  }
}

export function applyWindowTitle(setWindowTitle) {
  (async () => {
    try { await primeFleetHome(); } catch {}
    const t = await readWindowTitle();
    if (t !== null) setWindowTitle(t);
  })().catch(() => {});
}
