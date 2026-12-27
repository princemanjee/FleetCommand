// Move a service from one host to another (task P27.SS1.SH1.T2): `fleetctl services move <name> --to <machine>`.
// Refuses a locked service and a target outside may_run_on (naming the rule), stops it on the old host, starts it
// on the new one through its keeper, waits for its probe, points the fleet at it and writes a ledger record. A new
// host that does not answer in time is rolled back: the service is started on the old host again.

import { userInfo } from "node:os";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import { EVERY, type Runner, servicesPath } from "./mac-services.ts";
import { hereIn, hostOf } from "./services.ts";
import { readList, stamped, writeList } from "./services-store.ts";

/** Run a program on a machine (by Sector name). The CLI wires this to the machine itself or to its core. */
export type ExecOn = (
  host: string,
  argv: string[],
  timeoutMs: number,
) => Promise<{ code: number; stdout: string }>;

export interface MoveOptions {
  out: (s: string) => void;
  err: (s: string) => void;
  fleetHome: string;
  /** Runs a program on a machine; the default runs on this machine only and fails for any other. */
  exec?: ExecOn;
  /** The local runner, used by the default `exec`. */
  run?: Runner;
  dryRun?: boolean;
  /** The folder whose ledger gets the record (default: the list's chat spacedock). */
  ledgerRoot?: string;
  /** Who asked, for the ledger (default: the login name). */
  who?: string;
  /** How long the new host has to answer its probe (default 60 s). */
  probeWithinMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Every machine whose route setting a move of OmniRoute changes (default: the old host, the new host and this one). */
  machines?: () => Promise<string[]>;
}

const FLEETCTL = "fleetctl";
/** The service whose address each machine keeps in its settings (`starfleet_command_sector`, set by `route use`). */
const ROUTE_SERVICE = "omniroute";
const ROUTE_SETTING = "starfleet_command_sector";

/** What `route use` is given on `machine` when the service runs on `host`: its own address there, else the host. */
export function routeChoice(machine: string, host: string): string {
  return machine.toLowerCase() === host.toLowerCase() ? "own" : host;
}

function localExec(sector: string, run: Runner | undefined): ExecOn {
  return async (host, argv, timeoutMs) => {
    if (host.toLowerCase() !== sector.toLowerCase() || !run)
      return {
        code: 127,
        stdout: `cannot reach ${host} from ${sector}: no connection to that machine`,
      };
    return run(argv, timeoutMs);
  };
}

/** Write the new host into services.json (the fleet-wide list). */
function recordHost(fleetHome: string, name: string, host: string): void {
  const f = readList(fleetHome);
  if (!f) return;
  const by = hereIn(f.machines, { fleetHome });
  writeList(fleetHome, {
    ...f,
    services: f.services.map((s) => {
      if (s.name !== name) return s;
      const { primary: _unset, backup, ...rest } = s;
      // The old backup that is the primary now stands behind nobody.
      return stamped(
        { ...rest, host, ...(backup && backup !== host ? { backup } : {}) },
        by,
      );
    }),
  });
}

/** The ordered steps, for --dry-run and for the run itself. */
export function moveSteps(
  name: string,
  from: string,
  to: string,
  isPlanHome: boolean,
  routeMachines: string[] = [],
): string[] {
  return [
    `stop ${name} on ${from} (fleetctl services stop ${name})`,
    `start ${name} on ${to} through its keeper (fleetctl services start ${name})`,
    `wait for ${name}'s probe on ${to} (fleetctl services probe ${name})`,
    isPlanHome
      ? `point every machine at ${to} (fleetctl plan home ${to})`
      : `record ${to} as ${name}'s host in services.json`,
    ...routeMachines.map(
      (m) =>
        `${m}: route use ${routeChoice(m, to)} (sets ${ROUTE_SETTING} in ${m}'s settings.json; back to ${routeChoice(m, from)} on rollback)`,
    ),
    `if the probe never answers: start ${name} on ${from} again and say why`,
    `write a ledger record (service.move: from ${from}, to ${to}, who, probe result)`,
  ];
}

/** Move a service to another machine, with rollback. Returns true when the service now runs on `targetHost`. */
export async function moveService(
  serviceName: string,
  targetHost: string,
  o: MoveOptions,
): Promise<boolean> {
  const { out, err, fleetHome } = o;
  const here = thisSector({ fleetHome });
  const exec = o.exec ?? localExec(here, o.run);
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const within = o.probeWithinMs ?? 60_000;
  const who = o.who ?? userInfo().username;

  const file = readList(fleetHome);
  if (!file) {
    err(`no ${servicesPath(fleetHome)}: nothing to move`);
    return false;
  }
  const def = file.services.find((s) => s.name === serviceName);
  if (!def) {
    err(`no service named ${serviceName} in ${servicesPath(fleetHome)}`);
    return false;
  }
  if (def.locked) {
    err(
      `${serviceName} cannot move: it is locked to ${def.host ?? "its host"} by ${def.locked}`,
    );
    return false;
  }
  const from = hostOf(def, fleetHome);
  if (!from) {
    err(`${serviceName} has no host to move from`);
    return false;
  }
  const may = def.may_run_on ?? [];
  if (may.includes(EVERY)) {
    err(
      `${serviceName} runs on every machine (may_run_on: every); it has no one host to move`,
    );
    return false;
  }
  if (
    may.length > 0 &&
    !may.some((m) => m.toLowerCase() === targetHost.toLowerCase())
  ) {
    err(
      `${serviceName} cannot move to ${targetHost}: its may_run_on is ${may.join(", ")} in ${servicesPath(fleetHome)}`,
    );
    return false;
  }
  if (from.toLowerCase() === targetHost.toLowerCase()) {
    out(`${serviceName} already runs on ${targetHost}; nothing to do`);
    return true;
  }

  const isPlanHome = def.host_setting === "plan_home_sector";
  const setsRoute = serviceName === ROUTE_SERVICE;
  let routeMachines: string[] = [];
  if (setsRoute) {
    const listed = o.machines
      ? await o.machines().catch(() => [])
      : [here, from, targetHost];
    const seen = new Set<string>();
    routeMachines = [...listed, from, targetHost].filter((m) => {
      const k = m.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  const steps = moveSteps(
    serviceName,
    from,
    targetHost,
    isPlanHome,
    routeMachines,
  );
  if (o.dryRun) {
    out(
      `dry run: move ${serviceName} from ${from} to ${targetHost}; nothing changed`,
    );
    for (const [i, s] of steps.entries()) out(`  ${i + 1}. ${s}`);
    return true;
  }

  const ledger = async (ok: boolean, probe: string, why?: string) => {
    try {
      // The ledger belongs to the spacedock the list names for its chat (default FleetCommand).
      const sd = listSpacedocks({ fleetHome }).find(
        (s) => s.name === (file.chat ?? "FleetCommand") && s.exists,
      );
      const root = o.ledgerRoot ?? sd?.path;
      if (root === undefined)
        throw new Error(
          `no spacedock named ${file.chat ?? "FleetCommand"} on this machine`,
        );
      await appendEvent(root, {
        kind: "service.move",
        actor: who,
        data: {
          service: serviceName,
          from,
          to: targetHost,
          who,
          moved: ok,
          probe,
          ...(why ? { why } : {}),
        },
      });
    } catch (e) {
      err(
        `the move is not in the ledger: ${e instanceof Error ? e.message : e}`,
      );
    }
  };

  const svc = [FLEETCTL, "services"];
  out(`stopping ${serviceName} on ${from}`);
  const stop = await exec(from, [...svc, "stop", serviceName], 60_000);
  if (stop.code !== 0) {
    const why = `could not stop it on ${from}: ${stop.stdout.trim()}`;
    err(`${serviceName} not moved; ${why}`);
    await ledger(false, "not tried", why);
    return false;
  }

  out(`starting ${serviceName} on ${targetHost}`);
  const start = await exec(targetHost, [...svc, "start", serviceName], 120_000);
  let saw = start.stdout.trim();
  let answered = false;
  if (start.code === 0) {
    const t0 = Date.now();
    do {
      const p = await exec(targetHost, [...svc, "probe", serviceName], 30_000);
      saw = p.stdout.trim();
      if (p.code === 0) {
        answered = true;
        break;
      }
      await sleep(2000);
    } while (Date.now() - t0 < within);
  }

  const rollBack = async (why: string) => {
    err(`${why}; moving it back to ${from}`);
    await exec(targetHost, [...svc, "stop", serviceName], 60_000);
    const back = await exec(from, [...svc, "start", serviceName], 120_000);
    if (back.code !== 0)
      err(
        `could not start ${serviceName} on ${from} again: ${back.stdout.trim()}`,
      );
    else out(`${serviceName} is running on ${from} again`);
    await ledger(false, saw || "no answer", why);
  };

  if (!answered) {
    await rollBack(
      `${serviceName} did not answer on ${targetHost} within ${Math.round(within / 1000)} s (${saw || "no answer"})`,
    );
    return false;
  }

  out(`${serviceName} answers on ${targetHost}`);
  if (setsRoute) {
    // Each machine keeps the address in its own settings (`route use`); a machine that cannot be set puts the
    // ones already set back and the service goes back too, so no machine is left pointing at a dead address.
    const done: string[] = [];
    for (const m of routeMachines) {
      const r = await exec(
        m,
        [FLEETCTL, "route", "use", routeChoice(m, targetHost)],
        60_000,
      );
      if (r.code === 0) {
        done.push(m);
        out(`${m}: route set to ${routeChoice(m, targetHost)}`);
        continue;
      }
      for (const d of done) {
        const b = await exec(
          d,
          [FLEETCTL, "route", "use", routeChoice(d, from)],
          60_000,
        );
        if (b.code !== 0)
          err(
            `${d}: route not put back to ${routeChoice(d, from)}: ${b.stdout.trim()}`,
          );
      }
      await rollBack(
        `the route on ${m} could not be set to ${routeChoice(m, targetHost)} (${r.stdout.trim() || `exit ${r.code}`})`,
      );
      return false;
    }
  }
  if (isPlanHome) {
    // `fleetctl plan home` sets it on every machine (task P10.SS1.SH1.T92).
    const r = await exec(here, [FLEETCTL, "plan", "home", targetHost], 120_000);
    if (r.code !== 0)
      err(`the plan home was not set on every machine: ${r.stdout.trim()}`);
  } else {
    try {
      recordHost(fleetHome, serviceName, targetHost);
    } catch (e) {
      err(
        `could not write the new host to services.json: ${e instanceof Error ? e.message : e}`,
      );
    }
  }
  await ledger(true, saw || "answered");
  out(`moved ${serviceName} from ${from} to ${targetHost}`);
  return true;
}
