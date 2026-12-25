// `fleetctl signin antigravity [--check] [--json]` (task P10.SS1.SH1.T229): says whether the owner's own
// Antigravity sign-in is where workers on this machine read it, from his store (src/agy-store.ts).
//
// It never starts agy, never starts a sign-in and never opens a browser. The owner signs in by running `agy`
// himself; workers use that sign-in. Task P10.SS1.SH1.T96 had this command start agy in a terminal, choose
// "Continue with Google" and type back a code, to make a second sign-in in agy's file store; that store is no
// longer used and the flow is gone (`--code` is refused). `--check` is kept as the same read, for the Director's
// login check (`fleetctl director login-check`) and older callers.
//
// Exit codes: 0 signed in, 1 signed out or unreachable, 2 unknown (the store cannot be read from here, as on a
// Windows ssh logon; workers run in the owner's own session, so this is never called a sign-out).
// Standard library only.
import { type AgyStoreCheck, checkAgyStore } from "./agy-store.ts";

export const SIGNIN_USAGE =
  "Usage: fleetctl signin antigravity [--check] [--json]";

export interface SigninOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Reads the owner's store. Default: checkAgyStore(). */
  check?: () => AgyStoreCheck;
}

const NEVER =
  "FleetCommand never signs in for you: Antigravity workers use the sign-in you made by running agy yourself";

/** `fleetctl signin antigravity [--check] [--json]`. */
export async function runSigninCommand(
  args: string[],
  o: SigninOptions,
): Promise<number> {
  const words = args.filter((a) => !a.startsWith("-"));
  const flags = args.filter((a) => a.startsWith("-"));
  if (flags.some((f) => f === "--code" || f.startsWith("--code="))) {
    o.err(
      `fleetctl signin: ${NEVER}. If agy is signed out, run agy in a terminal on this machine and sign in there.`,
    );
    return 1;
  }
  if (
    words.length !== 1 ||
    flags.some((f) => f !== "--check" && f !== "--json")
  ) {
    o.err(SIGNIN_USAGE);
    return 1;
  }
  const name = words[0] as string;
  if (name !== "antigravity") {
    o.err(
      `fleetctl signin: no sign-in check for "${name}"; known: antigravity`,
    );
    return 1;
  }
  const r = (o.check ?? (() => checkAgyStore()))();
  const signedIn = r.state === "signed-in";
  if (flags.includes("--json"))
    o.out(
      JSON.stringify({
        class: name,
        signedIn,
        state: r.state,
        detail: r.detail,
        store: r.store,
      }),
    );
  else {
    o.out(
      r.state === "signed-in"
        ? `${name}: signed in (${r.detail})`
        : r.state === "signed-out"
          ? `${name}: signed out (${r.detail}); run agy in a terminal on this machine and sign in there`
          : r.state === "unreachable"
            ? `${name}: workers here cannot reach the sign-in (${r.detail})`
            : `${name}: not known from here (${r.detail})`,
    );
    if (!flags.includes("--check")) o.out(`${NEVER}.`);
  }
  return signedIn ? 0 : r.state === "unknown" ? 2 : 1;
}
