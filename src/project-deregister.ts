// `fleetctl project deregister` (spec parts 4.6 to 4.8). Wired in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectDeregister(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project deregister: not built yet");
  return 1;
}
