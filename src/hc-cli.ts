// `fleetctl hc discover` (plan task 28): print the method names the typed
// herdr-core client knows, from the generated method table (src/herdr/types.ts,
// derived from the committed `hc schema` snapshot) — the same names `hc schema`
// lists, with no core needed. Standard library only.
import { HC_METHOD_NAMES } from "./herdr/types.ts";

export const HC_USAGE = "Usage: fleetctl hc discover [--json]";

export interface HcCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Run one `hc` command; returns the exit code. */
export function runHcCommand(args: string[], o: HcCommandOptions): number {
  const verb = args[0];
  if (verb !== "discover") {
    o.err(HC_USAGE);
    return 1;
  }
  for (const a of args.slice(1))
    if (a !== "--json") {
      o.err(`unknown option ${a}`);
      o.err(HC_USAGE);
      return 1;
    }
  const names = [...HC_METHOD_NAMES];
  if (args.includes("--json")) o.out(JSON.stringify(names, null, 2));
  else for (const n of names) o.out(n);
  return 0;
}
