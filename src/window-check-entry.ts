// `fleetctl window check` (task P30.SS2.SH1.T1): the driver that opens the window lives in the top-level dev folder
// beside the proof-window code it is built on (decision D23). It is loaded at run time, by a computed path and only
// when it is on disk beside the source, as src/dev-entry.ts loads the dev commands: a compiled fleetctl holds none of
// it, and a copy of src/ alone (the pre-commit hook's own test makes one) still type checks.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const WINDOW_CHECK_SOURCE_ONLY =
  "fleetctl window check: this check needs a source checkout; run `bun src/cli.ts window check` in the FleetCommand repository";

type Io = { out: (line: string) => void; err: (line: string) => void };

/** Run the window check from the dev folder, or say why not when there is none (a compiled binary). */
export async function runWindowCheckEntry(
  args: string[],
  io: Io,
  entry: string = join(import.meta.dir, "..", "dev", "window-check.ts"),
): Promise<number> {
  if (!existsSync(entry)) {
    io.err(WINDOW_CHECK_SOURCE_ONLY);
    return 1;
  }
  const mod = (await import(pathToFileURL(entry).href)) as {
    runWindowCheck: (args: string[], io: Io) => Promise<number>;
  };
  return mod.runWindowCheck(args, io);
}
