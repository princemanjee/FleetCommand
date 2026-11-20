// Preloaded for every test run (bunfig.toml). Test files point FLEET_HOME at a folder inside
// their own temporary folder and remove that temporary folder when they end, but the variable
// keeps naming the removed folder. Code that a later file runs without its own setting then
// re-creates the fleet home there, and an empty folder is left in the temporary folder.
// Every value given to FLEET_HOME is noted here and removed when the whole run ends, with its
// parent folder if that is then empty.
import { afterAll } from "bun:test";
import { readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";

const homes = new Set<string>();

process.env = new Proxy(process.env, {
  set(target, key, value) {
    if (key === "FLEET_HOME" && typeof value === "string" && value !== "")
      homes.add(value);
    return Reflect.set(target, key, value);
  },
});

afterAll(() => {
  for (const home of homes) {
    rmSync(home, { recursive: true, force: true });
    try {
      const parent = dirname(home);
      if (readdirSync(parent).length === 0) rmdirSync(parent);
    } catch {
      // The parent is gone or still holds something of its owner's; leave it.
    }
  }
});
