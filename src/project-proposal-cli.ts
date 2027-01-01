// `fleetctl project proposal show|set|approve` (spec parts 4.4 and 4.5). Wired in by
// src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectProposal(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project proposal: not built yet");
  return 1;
}
