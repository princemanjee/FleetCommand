// `fleetctl project scan` (spec part 4.4). Wired in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectScan(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project scan: not built yet");
  return 1;
}
