// `fleetctl project intake`: the grill's rounds, the spec and their state, for the window. Wired
// in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectIntake(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project intake: not built yet");
  return 1;
}
