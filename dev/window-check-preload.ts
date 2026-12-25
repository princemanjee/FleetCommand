// `fleetctl window check` (task P30.SS2.SH1.T1): what every program of the throwaway fleet loads before its own code.
// The check starts them with BUN_OPTIONS="--preload <this file>", so nothing of this is in the product: a fleetctl that
// is not started by the check never sees it.
//
// 1. This repo is public, and the check takes pictures. fleetctl asks the system for this computer's name in many places
//    (a template's check says "... on machine <name>"), so here the system's answer is the stand-in name the check gives
//    in FLEET_WINDOW_CHECK_HOST.
// 2. The made-up secrets go to a plain file in the run's own folder (FLEET_WINDOW_CHECK_SECRETS), and the system's
//    secret store is never read or written: the product's own store object is given the file store's functions.
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { fileValueStore } from "../src/linux-secrets.ts";
import { osSecretBackend } from "../src/secret-store.ts";

/** Put the stand-ins in place. Returns the way back (for tests). With neither variable set nothing is touched. */
export function standIn(
  env: Record<string, string | undefined> = process.env,
): () => void {
  const undo: (() => void)[] = [];
  const name = env.FLEET_WINDOW_CHECK_HOST;
  if (name !== undefined && name.trim() !== "") {
    const was = os.hostname;
    os.hostname = () => name;
    // Every `import { hostname } from "node:os"` now gives the stand-in too.
    syncBuiltinESMExports();
    undo.push(() => {
      os.hostname = was;
      syncBuiltinESMExports();
    });
  }
  const file = env.FLEET_WINDOW_CHECK_SECRETS;
  if (file !== undefined && file !== "") {
    const store = osSecretBackend as unknown as Record<string, unknown>;
    const was = { ...store };
    for (const k of Object.keys(store)) delete store[k];
    Object.assign(store, fileValueStore(file));
    undo.push(() => {
      for (const k of Object.keys(store)) delete store[k];
      Object.assign(store, was);
    });
  }
  return () => {
    for (const u of undo.reverse()) u();
  };
}

// Loaded as a preload, the stand-ins are put in place at once. A test imports this file with neither variable set.
standIn();
