// Preloaded for every test run (bunfig.toml).
//
// 1. No test touches the real fleet home. Before any test file loads, FLEET_HOME is pointed at a
//    fresh temporary folder for the whole run, so a test that sets no fleet home of its own (or
//    restores "the previous value" after setting one) still writes into a temporary folder. The
//    real fleet home's spacedock registry is read before the run and again after it; if it
//    changed, the run fails and names the file.
// 2. Test files point FLEET_HOME at a folder inside their own temporary folder and remove that
//    temporary folder when they end, but the variable keeps naming the removed folder. Code that a
//    later file runs without its own setting then re-creates the fleet home there, and an empty
//    folder is left in the temporary folder. Every value given to FLEET_HOME is noted here and
//    removed when the whole run ends, with its parent folder if that is then empty.
//
// The notes go through a Proxy on process.env. A test may replace process.env with a plain
// object (install-ui restores its environment that way), which would let the values set after
// the replacement go unnoted and the folders they name would remain. The wrapper is therefore
// re-applied before every test, and whatever FLEET_HOME the replaced object already names is
// noted at that moment, so a value is noted even if it was set while the wrapper was gone.
import { afterAll, beforeEach } from "bun:test";

// 3. The gates' time limits ("woken within 10 s") are stretched for the tests, so a busy
//    machine cannot fail a gate for being slow. The acceptance run (no variable) keeps them.
process.env.FLEET_GATE_SLACK ??= "6";
// 4. `fleetctl install ui` and `upgrade` run through main() never swap a real icon (ticket 34).
process.env.FLEETCTL_NO_ICON ??= "1";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FLEET_HOME_ENV, getFleetHome } from "../src/fleet-home.ts";
import { failIfBackgroundAlive } from "./track-processes.ts";

/** The real fleet home's spacedock registry file, as the environment named it before the run. */
export const realRegistry = join(getFleetHome(), "spacedocks.json");
const readRegistry = (): string | null =>
  existsSync(realRegistry) ? readFileSync(realRegistry, "utf8") : null;
const registryBefore = readRegistry();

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
      if (key === FLEET_HOME_ENV) note(value);
      return Reflect.set(target, key, value);
    },
  });
  note((process.env as Record<string, unknown>)[FLEET_HOME_ENV]);
  process.env = proxy;
}

wrapEnv();
beforeEach(wrapEnv);

// The run-wide temporary fleet home (noted above, so it is removed at the end too).
process.env[FLEET_HOME_ENV] = join(
  mkdtempSync(join(tmpdir(), "fleetctl-run-")),
  "fleet-home",
);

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
  if (readRegistry() !== registryBefore) {
    throw new Error(
      `the test run changed the real fleet home's spacedock registry (${realRegistry}): a test or gate ran without a temporary FLEET_HOME`,
    );
  }
  failIfBackgroundAlive();
});
