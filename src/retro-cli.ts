// `fleetctl retro run|show <item>` (task P29.SS3.SH1.T2); the retro itself is src/retro.ts.
import type { Platform } from "./paths.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import { ReportError, resolveSpacedock } from "./report.ts";
import {
  type AskRetro,
  RetroError,
  readRetro,
  retroFile,
  runRetro,
} from "./retro.ts";

export const RETRO_USAGE =
  "Usage: fleetctl retro run|show <item> [--root <path>]";

export interface RetroIo {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
  ask?: AskRetro;
}

export async function runRetroCommand(
  args: string[],
  io: RetroIo,
): Promise<number> {
  const at = args.indexOf("--root");
  const rootArg = at < 0 ? undefined : args[at + 1];
  const rest = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  const [verb, id] = rest;
  if (
    rest.length !== 2 ||
    id === undefined ||
    (verb !== "run" && verb !== "show") ||
    (at >= 0 && rootArg === undefined)
  ) {
    io.err(RETRO_USAGE);
    return 2;
  }
  const o = { platform: io.platform, home: io.home };
  try {
    const root =
      rootArg !== undefined
        ? findRepoRoot(rootArg, o)
        : resolveSpacedock(io.cwd ?? ".", io.platform, io.home).root;
    if (verb === "run") {
      const r = await runRetro(root, id, { ...o, ask: io.ask });
      io.out(
        `retro of ${id} written to ${retroFile(id)} ${r.where === "branch" ? "on its branch" : "in the project"}`,
      );
      return 0;
    }
    const text = readRetro(root, id);
    if (text === undefined) {
      io.err(
        `fleetctl retro: ${id} has no retro; run fleetctl retro run ${id}`,
      );
      return 1;
    }
    io.out(text.trimEnd());
    return 0;
  } catch (e) {
    if (
      e instanceof RetroError ||
      e instanceof ReportError ||
      e instanceof PlanError
    ) {
      io.err(`fleetctl retro: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
