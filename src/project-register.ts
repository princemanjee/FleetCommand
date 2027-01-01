// `fleetctl project register` (spec parts 4.3, 4.4 and 4.8). Wired in by src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectRegister(
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err("fleetctl project register: not built yet");
  return 1;
}
