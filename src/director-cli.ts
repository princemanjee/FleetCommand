// `fleetctl director` (task P10.SS1.SH1.T165): see what the Director would start now, run one pass
// by hand, or run this machine's real login checks and free memory reading (what another machine's Director asks for).
// The watcher runs the pass on its own every minute. Standard library only.
import { connectHc } from "./herdr/transport.ts";
import { createHcClient } from "./herdr/client.ts";
import {
  checkLoginsHere,
  createDirectorRuntime,
  type DirectorDeps,
  freeGbHere,
  passLines,
  runDirectorPass,
} from "./director.ts";
import { getFleetHome } from "./fleet-home.ts";

export const DIRECTOR_USAGE =
  "Usage: fleetctl director plan [--json] | director pass [--json] | director login-check [--json] | director memory [--json]";

export interface DirectorCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  /** Overrides for tests; default: the real core, checks and dispatch. */
  deps?: Partial<DirectorDeps>;
}

async function coreList(): Promise<Awaited<ReturnType<DirectorDeps["list"]>>> {
  const session = await connectHc({ timeoutMs: 10_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const r = await client.call("terminal.list", { all: true });
    return { terminals: r.terminals, machines: r.machines ?? [] };
  } finally {
    session.close();
  }
}

export async function runDirectorCommand(
  args: string[],
  o: DirectorCommandOptions,
): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const json = rest.includes("--json");
  const unknown = rest.find((a) => a !== "--json");
  if (unknown !== undefined) {
    o.err(`fleetctl director: unknown option ${unknown}`);
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  if (sub === "login-check") {
    const logins = await (o.deps?.checkHere ?? (() => checkLoginsHere()))();
    if (json) o.out(JSON.stringify({ logins }));
    else
      for (const [cls, r] of Object.entries(logins))
        o.out(
          `${cls}: ${r.signedIn ? "signed in" : "signed out"} (${r.detail})`,
        );
    return 0;
  }
  if (sub === "memory") {
    const gb = await (o.deps?.freeGb ?? (() => freeGbHere()))();
    if (json) o.out(JSON.stringify({ freeGb: gb ?? null }));
    else
      o.out(
        gb === undefined
          ? "free memory: not known"
          : `free memory: ${gb.toFixed(1)} GB`,
      );
    return 0;
  }
  if (sub !== "plan" && sub !== "pass") {
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  const dryRun = sub === "plan";
  try {
    const r = await runDirectorPass(
      createDirectorRuntime(),
      {
        fleetHome: o.fleetHome ?? getFleetHome(),
        list: coreList,
        awaitLogins: true,
        ...o.deps,
      },
      { dryRun },
    );
    if (json) o.out(JSON.stringify(r, null, 2));
    else for (const l of passLines(r, dryRun)) o.out(l);
    return 0;
  } catch (e) {
    o.err(`fleetctl director: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
