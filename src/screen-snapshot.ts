// `fleetctl screen snapshot --root <path> [--name <spacedock>]` (plan task 152): everything one
// FleetView refresh of one spacedock needs, answered by a single fleetctl program instead of eight.
// Each part is exactly what the command named below prints with --json, or null when that
// command failed:
//   plan (plan list, falling back to task list), show (spacedock show <name>), agents (agent list),
//   ships (ship ls), berths (berth ls), holds (hold list), health (plan health),
//   reservations (fighter reservations).
// The parts are read in this one process, one after another; the output is one JSON object.
import { resolve } from "node:path";

export type Run = (
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
) => number | Promise<number>;

/** The argument lists of every part, for a spacedock at `root` (a path) named `name`. */
export function snapshotParts(
  root: string,
  name: string | undefined,
): [string, string[]][] {
  const repo = ["--json", "--repo", root];
  const at = ["--json", "--root", root];
  return [
    ["plan", ["plan", "list", ...at]],
    ...(name
      ? [["show", ["spacedock", "show", name, "--json"]] as [string, string[]]]
      : []),
    ["agents", ["agent", "list", "--json"]],
    ["ships", ["ship", "ls", ...repo]],
    ["berths", ["berth", "ls", ...repo]],
    ["holds", ["hold", "list", ...at]],
    ["health", ["plan", "health", ...at]],
    ["reservations", ["fighter", "reservations", ...repo]],
  ];
}

async function part(run: Run, args: string[]): Promise<unknown> {
  const lines: string[] = [];
  try {
    const code = await run(
      args,
      (l) => lines.push(l),
      () => {},
    );
    if (code !== 0) return null;
    return JSON.parse(lines.join("\n"));
  } catch {
    return null;
  }
}

export async function runScreenSnapshot(
  args: string[],
  io: {
    run: Run;
    out: (line: string) => void;
    err: (line: string) => void;
  },
): Promise<number> {
  let root = ".";
  let name: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--json") i--;
    else if (args[i] === "--root" && v !== undefined) root = v;
    else if (args[i] === "--name" && v !== undefined) name = v;
    else {
      io.err(
        "Usage: fleetctl screen snapshot --root <path> [--name <spacedock>]",
      );
      return 1;
    }
  }
  root = resolve(root);
  const out: Record<string, unknown> = {};
  for (const [key, a] of snapshotParts(root, name))
    out[key] = await part(io.run, a);
  if (!Array.isArray(out.plan))
    out.plan = await part(io.run, ["task", "list", "--json", "--root", root]);
  io.out(JSON.stringify(out));
  return 0;
}
