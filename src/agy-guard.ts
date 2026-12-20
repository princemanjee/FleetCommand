// Antigravity checks never open a hidden sign-in (task P10.SS1.SH1.T185).
//
// The owner, 20 Dec: "the rog machine keeps trying to login to AGY" and "if i cant see the window that iss
// oipening the browsr i cant type it in". agy started while signed out opens a Google page in the browser and waits
// for a code in a terminal nobody sees. This file is the first rule, and imports nothing of FleetCommand (adapters.ts
// uses it): a probe or check never starts agy for anything that could sign in while the worker sign-in file is
// missing (`agySignedOutHere`), and when it does start agy it has no stdin, a short time-out and no browser
// (`agyProbeEnv`). The second rule, the once-a-day chat line, is in src/agy-notice.ts.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** The home folder as agy reads it: the environment's, read now (Bun caches `homedir()` at start). */
function userHome(): string {
  return process.env.HOME ?? process.env.USERPROFILE ?? homedir();
}

/** Where agy keeps the sign-in workers read (file mode, docs/ship-classes.md). */
export function agyTokenFile(home: string = userHome()): string {
  return join(
    home,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token-unified",
  );
}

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

/** True when there is no worker sign-in file here: agy would have to sign in to do anything. */
export function agySignedOutHere(home: string = userHome()): boolean {
  return !existsSync(agyTokenFile(home));
}

/** The program a browser launcher would run, replaced by one that fails at once. */
const NO_BROWSER =
  process.platform === "win32" ? "cmd /c exit 1" : "/usr/bin/false";

/** The environment of an agy probe: no browser to open, nothing to ask on a terminal. */
export function agyProbeEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...base, BROWSER: NO_BROWSER, CI: "1", NO_BROWSER: "1" };
}

/** The longest an agy probe may run, ms. */
export const AGY_PROBE_TIMEOUT_MS = 10_000;
