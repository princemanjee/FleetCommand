// Task P10.SS1.SH1.T187: on the ROG, Ctrl+= / Ctrl+- / Ctrl+0 did not change FleetView's text size.
// herdr-app only gives new default shortcuts to an untouched keys.json; the ROG's was edited, so it had
// no zoom keys. The mod's keys.json now carries them, and `fleetctl install ui` merges them in.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const keys = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", "mods", "fleet-view", "keys.json"),
    "utf8",
  ),
) as Record<string, Record<string, string>>;

describe("FleetView zoom keys", () => {
  for (const section of ["layout:fleet-view", "layout:fleet-view-lcars"]) {
    it(`${section} binds Ctrl+=, Ctrl++, Ctrl+- and Ctrl+0 to the app zoom`, () => {
      const s = keys[section] ?? {};
      expect(s["ctrl-="]).toBe("app.zoom_in");
      expect(s["ctrl-+"]).toBe("app.zoom_in");
      expect(s["ctrl--"]).toBe("app.zoom_out");
      expect(s["ctrl-0"]).toBe("app.zoom_reset");
    });
  }
});
