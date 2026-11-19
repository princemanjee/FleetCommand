#!/usr/bin/env bun
import { getVersion } from "./version.ts";

/** Run the command line and return the process exit code. */
export function main(
  args: string[],
  out: (line: string) => void = console.log,
): number {
  if (args.includes("--version") || args.includes("-v")) {
    out(getVersion());
    return 0;
  }
  out("Usage: fleetctl --version");
  return args.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
