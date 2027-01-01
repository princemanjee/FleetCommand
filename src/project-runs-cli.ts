// `fleetctl project runs` and `fleetctl project go-on <run>`: every run and its steps. Wired in by
// src/project-cli.ts.
import type { ProjectIo } from "./project-cli.ts";

export function runProjectRuns(
  verb: "runs" | "go-on",
  _args: string[],
  io: ProjectIo,
): number | Promise<number> {
  io.err(`fleetctl project ${verb}: not built yet`);
  return 1;
}
