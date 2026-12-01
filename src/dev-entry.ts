// `fleetctl dev ...`: the dev commands live in the top-level dev folder (decision D23). They are
// loaded at run time, only when the dev entry is on disk beside the source, so a compiled
// binary carries no dev gate and answers that dev commands need a source checkout.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEV_SOURCE_ONLY =
  "fleetctl dev: dev commands need a source checkout; run `bun src/cli.ts dev ...` in the FleetCommand repository";

type DevRunner = (
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
) => Promise<number>;

/** Run a dev command from the dev entry, or refuse when there is none (a compiled binary). */
export async function runDevEntry(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
  entry: string = join(import.meta.dir, "..", "dev", "index.ts"),
): Promise<number> {
  if (!existsSync(entry)) {
    o.err(DEV_SOURCE_ONLY);
    return 1;
  }
  // A computed path, so the bundler leaves the dev folder out of the binary.
  const mod = (await import(pathToFileURL(entry).href)) as {
    runDevCommand: DevRunner;
  };
  return mod.runDevCommand(args, o);
}
