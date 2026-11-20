// Preloaded for every test run (bunfig.toml). Test files point FLEET_HOME at a folder inside
// their own temporary folder and remove that temporary folder when they end, but the variable
// keeps naming the removed folder. Code that a later file runs without its own setting then
// re-creates the fleet home there, and an empty folder is left in the temporary folder.
// Every value given to FLEET_HOME is noted here and removed when the whole run ends, with its
// parent folder if that is then empty.
//
// The notes go through a Proxy on process.env. A test may replace process.env with a plain
// object (install-ui restores its environment that way), which would let the values set after
// the replacement go unnoted and the folders they name would remain. The wrapper is therefore
// re-applied before every test, and whatever FLEET_HOME the replaced object already names is
// noted at that moment, so a value is noted even if it was set while the wrapper was gone.
import { afterAll, beforeEach } from "bun:test";
import { readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";

export const notedHomes = new Set<string>();
let proxy: NodeJS.ProcessEnv | undefined;

function note(value: unknown): void {
  if (typeof value === "string" && value !== "") notedHomes.add(value);
}

/** Wrap the current process.env again; a no-op when the wrapper is already in place. */
export function wrapEnv(): void {
  if (process.env === proxy) return;
  proxy = new Proxy(process.env, {
    set(target, key, value) {
      if (key === "FLEET_HOME") note(value);
      return Reflect.set(target, key, value);
    },
  });
  note((process.env as Record<string, unknown>).FLEET_HOME);
  process.env = proxy;
}

wrapEnv();
beforeEach(wrapEnv);

afterAll(() => {
  for (const home of notedHomes) {
    rmSync(home, { recursive: true, force: true });
    try {
      const parent = dirname(home);
      if (readdirSync(parent).length === 0) rmdirSync(parent);
    } catch {
      // The parent is gone or still holds something of its owner's; leave it.
    }
  }
});
