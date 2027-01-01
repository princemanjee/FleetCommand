// `fleetctl retro project <name>`: the retrospective of a project being de-registered (spec part
// 4.6). Wired in by src/retro-cli.ts.
import type { RetroIo } from "./retro-cli.ts";

export function runRetroProject(
  _args: string[],
  io: RetroIo,
): number | Promise<number> {
  io.err("fleetctl retro project: not built yet");
  return 1;
}
