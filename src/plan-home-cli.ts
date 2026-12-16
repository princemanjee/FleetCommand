// `fleetctl plan home` and `fleetctl plan sync --home` (task P10.SS1.SH1.T83; the model is in src/plan-home.ts).
import { hostname } from "node:os";
import { sameFolder } from "./clones.ts";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import {
  findRemote,
  type Remote,
  type SyncOptions,
  SyncStop,
  sectorSide,
} from "./fleet-sync.ts";
import type { Platform } from "./paths.ts";
import {
  clearHomeSyncPending,
  isPlanHome,
  planHome,
  setPlanHome,
  syncWithHome,
} from "./plan-home.ts";
import type { OtherSide } from "./private-share.ts";
import { withClient } from "./sector.ts";

export interface HomeCliOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  /** The home's checkout; tests pass a folder. Default: herdr-core's file calls to the home Sector. */
  homeSide?: (home: string, dock: string) => Promise<OtherSide>;
  /** Waits `ms` (tests: no wait). */
  sleep?: (ms: number) => Promise<void>;
}

/** `fleetctl plan home [<sector> | --clear] [--json]`: show or set where every project's one plan lives. */
export function runPlanHome(
  positional: string[],
  flags: { clear: boolean; json: boolean },
  o: HomeCliOptions,
): number {
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  if (positional.length > 1) {
    o.err("Usage: fleetctl plan home [<sector> | --clear] [--json]");
    return 2;
  }
  if (flags.clear) setPlanHome(undefined, fo);
  else if (positional[0] !== undefined) setPlanHome(positional[0], fo);
  const home = planHome(fo);
  const here = isPlanHome(home, {}, fo);
  if (flags.json)
    o.out(
      JSON.stringify({
        home: home ?? null,
        here,
        sector: thisSector(fo),
        host: hostname(),
      }),
    );
  else if (home === undefined)
    o.out("no plan home set: each machine's plan stands alone");
  else
    o.out(
      here
        ? `plan home: ${home} (this machine holds every project's one plan)`
        : `plan home: ${home} (this machine's plan changes go there)`,
    );
  return 0;
}

/** `fleetctl plan sync --home [--delay <s>]`: merge this machine's copy of the plan with the plan home's. */
export async function runHomeSync(
  root: string,
  flags: { json: boolean; delay?: number },
  o: HomeCliOptions,
): Promise<number> {
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  if (flags.delay !== undefined && flags.delay > 0)
    await (o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(
      flags.delay * 1000,
    );
  clearHomeSyncPending(root);
  const home = planHome(fo);
  const say = (line: string, extra: Record<string, unknown> = {}) =>
    o.out(
      flags.json
        ? JSON.stringify({ home: home ?? null, line, ...extra })
        : line,
    );
  if (home === undefined) {
    say("no plan home set (fleetctl plan home <sector>): nothing to sync");
    return 0;
  }
  if (isPlanHome(home, {}, fo)) {
    say(`this machine is the plan home (${home}): nothing to sync`);
    return 0;
  }
  const dock =
    listSpacedocks(fo).find((s) =>
      sameFolder(s.path, root, process.platform as Platform),
    )?.name ?? (root.split(/[\\/]/).filter(Boolean).pop() as string);
  const machine = thisSector(fo);
  const run = async (side: OtherSide): Promise<number> => {
    const r = await syncWithHome(root, side, { machine, homeName: home });
    say(r.line, { plan: r.plan });
    return 0;
  };
  if (o.homeSide !== undefined) return run(await o.homeSide(home, dock));
  const so: SyncOptions = {
    out: o.out,
    err: o.err,
    ...(o.env === undefined ? {} : { env: o.env }),
    ...fo,
  };
  return withClient(
    so,
    flags.json,
    async (client) => {
      let remote: Remote;
      try {
        remote = await findRemote(client, so, { on: home, dock });
      } catch (e) {
        if (e instanceof SyncStop) {
          o.err(`fleetctl plan sync --home: ${e.message}`);
          return 1;
        }
        throw e;
      }
      return run(sectorSide(client, remote));
    },
    "plan sync --home",
  );
}

/**
 * The plan another machine holds for the project at `root` (its `.fleet-plan/plan.json`, else its
 * `.fleet/ledger/plan.json`), read over herdr-core's file calls: what `fleetctl plan fold --from <sector>` folds.
 */
export async function readPlanFrom(
  root: string,
  sector: string,
  o: HomeCliOptions,
): Promise<string> {
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  const dock =
    listSpacedocks(fo).find((s) =>
      sameFolder(s.path, root, process.platform as Platform),
    )?.name ?? (root.split(/[\\/]/).filter(Boolean).pop() as string);
  const pick = async (side: OtherSide): Promise<string> => {
    const text =
      (await side.read(".fleet-plan/plan.json")) ??
      (await side.read(".fleet/ledger/plan.json"));
    if (text === undefined)
      throw new Error(`${sector} holds no plan for ${dock}`);
    return text;
  };
  if (o.homeSide !== undefined) return pick(await o.homeSide(sector, dock));
  const so: SyncOptions = {
    out: o.out,
    err: o.err,
    ...(o.env === undefined ? {} : { env: o.env }),
    ...fo,
  };
  let text: string | undefined;
  let problem: string | undefined;
  const code = await withClient(
    so,
    false,
    async (client) => {
      try {
        const remote = await findRemote(client, so, { on: sector, dock });
        text = await pick(sectorSide(client, remote));
        return 0;
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
        return 1;
      }
    },
    "plan fold",
  );
  if (code !== 0 || text === undefined)
    throw new Error(problem ?? `could not reach ${sector}`);
  return text;
}
