// Antigravity checks never start a sign-in (tasks P10.SS1.SH1.T185, P10.SS1.SH1.T229).
//
// agy that cannot find a sign-in starts Google's sign-in: in print mode (`agy -p`) it opens a browser page at once
// and waits for a code nobody sees (read in agy's logs on the PC and the ROG: "Print mode: triggering interactive
// OAuth", "consumerOAuth: starting OAuth flow", every check from 19 to 20 Dec). This file imports nothing of
// FleetCommand but the store check (adapters.ts uses it): a probe starts agy for anything that could sign in only
// when the owner's own sign-in is readable from this very process (`agySignedInHere`, src/agy-store.ts), and then
// with no stdin, a short time-out, no browser and never agy's file-store switch (`agyProbeEnv`). The chat line
// for a machine whose store has no sign-in is in src/agy-notice.ts.
import { basename } from "node:path";
import { type AgyStoreCheck, checkAgyStore } from "./agy-store.ts";

/** Arguments that only print help or a version: agy never signs in for them. */
const HARMLESS = new Set(["--help", "-h", "--version", "-v", "help"]);

/** True for `agy` and `agy-bin`, with or without a path or `.exe`. */
export function isAgyProgram(program: string): boolean {
  const b = basename(program.replaceAll("\\", "/")).toLowerCase();
  return (
    b === "agy" || b === "agy-bin" || b === "agy.exe" || b === "agy-bin.exe"
  );
}

/** Whether running this agy command could start a sign-in (anything but help or a version). */
export function agyMaySignIn(argv: readonly string[]): boolean {
  if (argv.length === 0 || !isAgyProgram(argv[0] as string)) return false;
  return !argv.slice(1).some((a) => HARMLESS.has(a));
}

/**
 * True when agy started by this process finds the owner's sign-in at once: it is in his store and this
 * session reads that store itself. Anything less (signed out, a Mac session that answers error 36, a
 * Windows ssh logon that cannot see the vault) is false, so nothing that could sign in is started.
 */
export function agySignedInHere(
  check: () => AgyStoreCheck = () => checkAgyStore(),
): boolean {
  const r = check();
  return r.state === "signed-in" && r.direct;
}

/** The program a browser launcher would run, replaced by one that fails at once. */
const NO_BROWSER =
  process.platform === "win32" ? "cmd /c exit 1" : "/usr/bin/false";

/** The environment of an agy probe: no browser to open, nothing to ask on a terminal, the owner's store. */
export function agyProbeEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    BROWSER: NO_BROWSER,
    CI: "1",
    NO_BROWSER: "1",
  };
  // agy's file-store switch hides the owner's sign-in from it (task P10.SS1.SH1.T229).
  delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE;
  return env;
}

/** The longest an agy probe may run, ms. */
export const AGY_PROBE_TIMEOUT_MS = 10_000;
