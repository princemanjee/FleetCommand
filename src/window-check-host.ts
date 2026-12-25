// `fleetctl window check` (task P30.SS2.SH1.T1) takes pictures of a throwaway fleet, and this repo is public: this
// computer's real name must be in none of them. fleetctl asks the system for the name in many places (a template's
// check says "... on machine <name>"), so in the check's own processes, and only there, the system's answer is the
// stand-in name the check gives in FLEET_WINDOW_CHECK_HOST. With the variable unset nothing is touched.
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

/** Returns the way back (for tests). */
export function standInHost(
  env: Record<string, string | undefined> = process.env,
): () => void {
  const name = env.FLEET_WINDOW_CHECK_HOST;
  if (name === undefined || name.trim() === "") return () => {};
  const was = os.hostname;
  os.hostname = () => name;
  // Every `import { hostname } from "node:os"` now gives the stand-in too.
  syncBuiltinESMExports();
  return () => {
    os.hostname = was;
    syncBuiltinESMExports();
  };
}
