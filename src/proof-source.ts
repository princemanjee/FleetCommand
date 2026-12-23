// Whether this program runs for a proof or test window (task P30.SS1.SH1.T21, fix plan G4): one with its own Herdr
// home or core in a temporary folder (dev/proof-window.ts and test/private-core.ts make them there). On 23 Dec every
// such window's answer was recorded as the Fleet Admiral's and woke the First Mate.

/**
 * A folder under the machine's temporary folder, where proofs and tests make their homes. The window's own copy is
 * `temporaryFolder` in mods/fleet-view/livestore.js (a mod imports nothing from src); a test holds them alike.
 */
export function temporaryFolder(path: string | undefined): boolean {
  const p = (path ?? "").replace(/\\/g, "/").toLowerCase();
  return /\/appdata\/local\/temp\/|^\/tmp\/|^\/private\/tmp\/|^\/var\/folders\/|^\/private\/var\/folders\//.test(
    p,
  );
}

/** The Herdr home, and the state folder of a private core (XDG_STATE_HOME, on Windows LOCALAPPDATA). */
const OWN = ["HERDR_APP_HOME", "XDG_STATE_HOME", "LOCALAPPDATA"] as const;

export function fromProofWindow(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return OWN.some((name) => temporaryFolder(env[name]));
}
