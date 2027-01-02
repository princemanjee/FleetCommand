// `fleetctl window check` (task P30.SS2.SH1.T1): the driver that opens the window lives in the top-level dev folder
// beside the proof-window code it is built on (decision D23). It is loaded at run time, by a computed path and only
// when it is on disk beside the source, as src/dev-entry.ts loads the dev commands: a compiled fleetctl holds none of
// it, and a copy of src/ alone (the pre-commit hook's own test makes one) still type checks.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recordCheck } from "./window-check-fetch.ts";
import { refuseWindowStart, shortRunFirst } from "./window-check-whole.ts";

export const WINDOW_CHECK_SOURCE_ONLY =
  "fleetctl window check: this check needs a source checkout; run `bun src/cli.ts window check` in the FleetCommand repository";

type Io = { out: (line: string) => void; err: (line: string) => void };

/** Run the window check from the dev folder, or say why not when there is none (a compiled binary). */
export async function runWindowCheckEntry(
  args: string[],
  io: Io,
  entry: string = join(import.meta.dir, "..", "dev", "window-check.ts"),
  /** What keeps the result for the landing gate; a test puts a stand-in here. */
  record: typeof recordCheck = recordCheck,
  /** Why it may not start (task P32.SS1.SH2.T3); a run that a test's stand-in keeps is asked nothing. */
  refuse: typeof refuseWindowStart = record === recordCheck
    ? refuseWindowStart
    : async () => undefined,
  /** The short run before a whole one (task P32.SS1.SH2.T5); a test's stand-in that keeps the result has none. */
  short: typeof shortRunFirst = record === recordCheck
    ? shortRunFirst
    : async () => undefined,
): Promise<number> {
  if (!existsSync(entry)) {
    io.err(WINDOW_CHECK_SOURCE_ONLY);
    return 1;
  }
  const mod = (await import(pathToFileURL(entry).href)) as {
    runWindowCheck: (args: string[], io: Io) => Promise<number>;
  };
  // The check starts itself more than once through this same command, on its throwaway fleets and for each window of a
  // split check: only the first run records.
  const again =
    process.env.FLEET_WINDOW_CHECK_TREE ||
    process.env.FLEET_WINDOW_CHECK_STORE ||
    process.env.FLEET_WINDOW_CHECK_SHARE;
  // A live run reads the real fleet: it is no result for the landing gate, and it has no short run before it.
  if (
    again ||
    args.includes("--help") ||
    args.includes("-h") ||
    args.includes("--live")
  )
    return mod.runWindowCheck(args, io);
  const no = await refuse(join(import.meta.dir, ".."));
  if (no !== undefined) {
    io.err(`fleetctl window check: ${no}`);
    return 1;
  }
  // The folder is chosen here and handed on: the report the landing gate's result is made of lies in it.
  const at = args.indexOf("--out");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve(
    (at < 0 ? undefined : args[at + 1]) ??
      join(".fleet", "window-check", stamp),
  );
  const red = await short(
    join(import.meta.dir, ".."),
    args,
    out,
    (some) => mod.runWindowCheck(some, io),
    io,
  );
  if (red !== undefined) return red;
  const { code, lines } = await record(
    { checkout: join(import.meta.dir, ".."), argv: args, out },
    () => mod.runWindowCheck(at < 0 ? [...args, "--out", out] : args, io),
  );
  for (const l of lines) io.out(l);
  return code;
}
