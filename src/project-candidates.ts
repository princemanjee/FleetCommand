// `fleetctl project candidates` (spec part 4.3). Wired in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectCandidates(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project candidates: not built yet");
  return 1;
}
