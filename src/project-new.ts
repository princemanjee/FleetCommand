// `fleetctl project new` (spec part 4.2). Wired in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectNew(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project new: not built yet");
  return 1;
}
