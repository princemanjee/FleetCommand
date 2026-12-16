// Which model and model route an agent terminal was started with, read from the terminal itself,
// so it is right for an agent on any machine (task P2.SS1.SH1.T73). `launchAgent` records the
// model in the `fleet.model` label; a terminal started before that label (or by hand) still names
// it in its arguments.
import type { Terminal } from "./herdr/types.ts";

export const MODEL_LABEL = "fleet.model";

const modelArg = (argv: string[] | undefined): string | null => {
  const list = argv ?? [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i] as string;
    if (a === "--model" || a === "-m") return list[i + 1] ?? null;
    if (a.startsWith("--model=")) return a.slice("--model=".length) || null;
  }
  return null;
};

/** `-m` is a model only for the agent programs that take it, never a shell's or git's. */
const argvModel = (argv: string[] | undefined): string | null =>
  /(^|[\\/])(claude|agy|codex|opencode|gemini)(\.(exe|cmd))?$/i.test(
    argv?.[0] ?? "",
  ) || argv?.some((a) => a === "--model" || a.startsWith("--model="))
    ? modelArg(argv)
    : null;

export function modelOf(
  t: Pick<Terminal, "labels" | "argv" | "foreground">,
): string | null {
  return (
    t.labels?.[MODEL_LABEL] ||
    argvModel(t.argv) ||
    argvModel(t.foreground?.argv ?? undefined)
  );
}

/** "local" (a local model server), "starfleet" (through OmniRoute) or null (the harness's own login). */
export function routeOf(
  t: Pick<Terminal, "labels" | "argv" | "foreground">,
): string | null {
  if (t.labels?.["fleet.route"]) return t.labels["fleet.route"];
  const m = modelOf(t);
  if (m === null) return null;
  if (/^(starfleet|omniroute)\//i.test(m)) return "starfleet";
  if (/^fleet_local\//i.test(m)) return "local";
  return null;
}
