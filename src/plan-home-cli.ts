// `fleetctl plan home` and `fleetctl plan sync --home` (task P10.SS1.SH1.T83; the model is in src/plan-home.ts).
import { hostname } from "node:os";
import { sameFolder } from "./clones.ts";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import { emptyRoster, writeRoster } from "./fleet-roster.ts";
import {
  findRemote,
  onThisMachine,
  type Remote,
  remoteRun,
  type SyncOptions,
  SyncStop,
  sectorSide,
} from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import type { Platform } from "./paths.ts";
import {
  clearHomeSyncPending,
  homeAway,
  isPlanHome,
  planHome,
  setPlanHome,
  syncWithHome,
  throwawayHome,
} from "./plan-home.ts";
import { OLD_PLAN_REL } from "./plan-old.ts";
import { SHARED_PLAN_REL } from "./plan-share.ts";
import { tellFirstMateOfUnreadable } from "./plan-unreadable.ts";
import type { OtherSide } from "./private-share.ts";
import { listSectors, withClient } from "./sector.ts";

export interface HomeCliOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  /** The home's checkout; tests pass a folder. Default: herdr-core's file calls to the home Sector. */
  homeSide?: (home: string, dock: string) => Promise<OtherSide>;
  /** Waits `ms` (tests: no wait). */
  sleep?: (ms: number) => Promise<void>;
  /** Sets the plan home on every other machine (task P10.SS1.SH1.T92); tests pass their own. Default: herdr-core. */
  spread?: (value: string | undefined) => Promise<string[]>;
}

const canon = (s: string | undefined) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/** A Sector as `machine.list` gives it: the fields the plan home needs. */
export interface SectorEntry {
  name: string;
  host?: string | null;
  target?: string;
  state?: string;
  via?: boolean;
  temporary?: boolean;
}

/**
 * The name every machine knows the plan home by (task P10.SS1.SH1.T92). The PC is `windows` to itself (its Sector
 * name) but `prince-desktop` to the Mac and the ROG, so a home set as `windows` and copied as it is meant nothing on
 * the Mac: its plans page showed the Mac's own copies and its plan changes never reached the home. This machine as the
 * home is its host name (what the others call it); another machine is the Sector name this machine knows it by.
 */
export function fleetWideHomeName(
  home: string,
  here: { sector?: string; host?: string },
  machines: SectorEntry[],
): string {
  if (isPlanHome(home, here)) return canon(here.host ?? hostname());
  const m =
    machines.find((x) => canon(x.name) === canon(home)) ??
    machines.find((x) => canon(x.host ?? "") === canon(home));
  return m ? m.name : home;
}

/** The other machines a plan home is spread to: connected peers, never a container or sandbox on a machine. */
export function homePeers(machines: SectorEntry[]): SectorEntry[] {
  return machines.filter(
    (m) =>
      m.state === "connected" &&
      !m.via &&
      !m.temporary &&
      !onThisMachine(String(m.target ?? "")),
  );
}

/**
 * `fleetctl plan home <sector>` and `--clear` reach every machine (task P10.SS1.SH1.T92): the home is one fleet-wide
 * fact, but each machine keeps it in its own fleet settings, and only the PC had it. Each connected peer is told
 * `plan home <name> --here` under the name it knows the home by; a test container is never told, so its copy still
 * never syncs into the one plan. One line per machine.
 */
export async function spreadPlanHome(
  value: string | undefined,
  o: HomeCliOptions,
): Promise<string[]> {
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  const lines: string[] = [];
  const so: SyncOptions = {
    out: o.out,
    err: (l) => lines.push(l),
    ...(o.env === undefined ? {} : { env: o.env }),
    ...fo,
  };
  await withClient(
    so,
    false,
    async (client) => {
      const machines = ((await listSectors(client)).machines ??
        []) as unknown as SectorEntry[];
      const name =
        value === undefined
          ? undefined
          : fleetWideHomeName(
              value,
              { sector: thisSector(fo), host: hostname() },
              machines,
            );
      for (const m of homePeers(machines)) {
        try {
          const program = await fleetctlOn(
            client,
            m.name,
            remoteProgram(o.env ?? process.env),
          );
          const r = await remoteRun(client, m.name, [
            program,
            "plan",
            "home",
            ...(name === undefined ? ["--clear"] : [name]),
            "--here",
          ]);
          lines.push(
            r.code === 0
              ? `${m.name}: ${name === undefined ? "plan home cleared" : `plan home ${name}`}`
              : `${m.name}: not set (${r.output.trim().split(/\r?\n/)[0] ?? `exit ${r.code}`}; an older fleetctl there: run fleetctl sync)`,
          );
        } catch (e) {
          lines.push(
            `${m.name}: not set (${e instanceof Error ? e.message : String(e)})`,
          );
        }
      }
      return 0;
    },
    "plan home",
  );
  return lines;
}

/**
 * `fleetctl plan home ...` with the spread (task P10.SS1.SH1.T92): set or clear here, then on every other machine
 * unless `--here` is given (which is how the spread itself sets each machine).
 */
export async function runPlanHomeEverywhere(
  positional: string[],
  flags: { clear: boolean; json: boolean; here: boolean },
  o: HomeCliOptions,
): Promise<number> {
  const code = runPlanHome(positional, flags, o);
  const changed = flags.clear || positional[0] !== undefined;
  if (code !== 0 || !changed || flags.here) return code;
  // The test preload sets FLEETCTL_NO_PLAN_HOME_SPREAD, so no test reaches the real fleet's machines.
  if (
    o.spread === undefined &&
    (o.env ?? process.env).FLEETCTL_NO_PLAN_HOME_SPREAD
  )
    return code;
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  // A throwaway home sets itself only: nothing goes to the shared list or a real machine (task P32.SS1.SH2.T12).
  const throwaway = o.spread === undefined ? throwawayHome(fo) : undefined;
  if (throwaway !== undefined) {
    o.err(`not set on other machines: ${throwaway}`);
    return 1;
  }
  // Into the fleet's shared list too, so a machine that joins later (or was off) takes it at its next roster sync.
  const set = planHome(fo);
  writeRoster(
    {
      ...emptyRoster(),
      plan_home: {
        name:
          set === undefined
            ? ""
            : isPlanHome(set, {}, fo)
              ? canon(hostname())
              : set,
        changed_ms: Date.now(),
        changed_by: thisSector(fo),
      },
    },
    o.fleetHome,
  );
  const lines = await (o.spread ?? ((v) => spreadPlanHome(v, o)))(planHome(fo));
  for (const l of lines) (flags.json ? o.err : o.out)(l);
  return code;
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
    // A copy that could not be read and was left alone: the First Mate is told, once (task P30.SS1.SH1.T73).
    await tellFirstMateOfUnreadable(root);
    // Not merged: a command that pulled before its read says it goes on with this machine's copy.
    return r.plan === "busy" || r.plan === "away" ? 1 : 0;
  };
  // The home never answered: the same record and word as when it answers and cannot be written.
  const away = async (why: string): Promise<number> => {
    const r = homeAway(root, why, { homeName: home });
    say(r.line, { plan: r.plan });
    await tellFirstMateOfUnreadable(root);
    return 1;
  };
  if (o.homeSide !== undefined) return run(await o.homeSide(home, dock));
  const throwaway = throwawayHome(fo, root);
  if (throwaway !== undefined) {
    o.err(`not synced with the plan home ${home}: ${throwaway}`);
    return 1;
  }
  const said: string[] = [];
  let reached = false;
  const so: SyncOptions = {
    out: o.out,
    err: (line) => said.push(line),
    ...(o.env === undefined ? {} : { env: o.env }),
    ...fo,
  };
  const code = await withClient(
    so,
    false,
    async (client) => {
      let remote: Remote;
      try {
        remote = await findRemote(client, so, { on: home, dock });
      } catch (e) {
        if (e instanceof SyncStop) {
          said.push(e.message);
          return 1;
        }
        throw e;
      }
      reached = true;
      return run(sectorSide(client, remote));
    },
    "plan sync --home",
  );
  if (!reached) return away(said.join("; ") || "it did not answer");
  for (const line of said) o.err(line);
  return code;
}

/**
 * The plan another machine holds for the project at `root` (its `.fleet-plan/v2/plan.json`, else its
 * `.fleet-plan/plan.json`, else its `.fleet/ledger/plan.json`), read over herdr-core's file calls: what `fleetctl plan fold --from <sector>` folds.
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
      (await side.read(SHARED_PLAN_REL)) ??
      (await side.read(OLD_PLAN_REL)) ??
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
