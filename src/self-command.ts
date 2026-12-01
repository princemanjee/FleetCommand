// This program, as a command to run again. Product code (the watch CLI, `fleetctl watch`
// installation) and the dev gates all start this same program as a subprocess.
// Standard library only.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The command that runs this same program: the compiled binary, or `bun src/cli.ts`. */
export function selfCommand(): string[] {
  // From source the entry point sits beside this file; in a compiled binary it is not on disk.
  const entry = join(import.meta.dir, "cli.ts");
  return existsSync(entry) ? [process.execPath, entry] : [process.execPath];
}
