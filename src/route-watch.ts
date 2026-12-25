// Watch StarFleet Command (plan task 115). One pass, run by `fleetctl route check` and by the
// watcher every few seconds: read the health endpoint through the route this fleet uses, tell
// the Sector being offline from the service being down, and act on a change.
//  - It stops answering: every launched Ship that is not done is held (a `ship.held` record in
//    its spacedock's ledger, each active Commander told by inbox message to stop), and one wake
//    is queued for the First Mate and sent to its terminal in herdr-core. That path is the
//    wake queue (src/wake-queue.ts): it passes through no model route, so the First Mate is
//    reachable while StarFleet Command is down.
//  - It answers again: the held Ships are resumed (`ship.resumed`, Commanders told to go on).
// A fleet that names no StarFleet Command in its settings is not watched. The pass appends
// nothing while nothing changes. Standard library only.
import { agentMissing, agentState } from "./adapters.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import {
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
} from "./fleet-home.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { connectHc, type HcSession } from "./herdr/transport.ts";
import { sendInbox } from "./inbox.ts";
import { appendEvent } from "./ledger.ts";
import { ROUTE_RECOVERED_MESSAGE, resumeQuotaHolds } from "./quota-continue.ts";
import {
  probeRoute,
  type RouteCause,
  type RouteCommandOptions,
} from "./route.ts";
import {
  type HeldShip,
  type RouteWatchState,
  readRouteWatch,
  writeRouteWatch,
} from "./route-hold.ts";
import { resumeExpiredShips } from "./shield.ts";
import { listShips } from "./ship.ts";
import { deliverWakes, enqueueWake, wakeQueuePaths } from "./wake-queue.ts";
import { createWakeGate } from "./wake-told.ts";

export const ROUTE_UNREACHABLE_EVENT = "route.unreachable";
export const ROUTE_REACHABLE_EVENT = "route.reachable";
export const SHIP_HELD_EVENT = "ship.held";
export const SHIP_RESUMED_EVENT = "ship.resumed";

export interface RouteCheckResult {
  /** False when the fleet names no StarFleet Command, so nothing is watched. */
  active: boolean;
  reachable: boolean;
  cause: RouteCause | null;
  sector_state: string | null;
  held: HeldShip[];
  /** What this pass did: `held`, `held more` or `resumed`; absent when nothing changed. */
  changed?: string;
  wake: "queued" | "delivered" | "waiting" | "none";
}

const CAUSE_TEXT: Record<RouteCause, string> = {
  "service-down": "the service is not answering",
  "sector-offline": "the Sector that runs it is offline",
  "tunnel-closed": "the forwarded port to it is closed",
  "transport-down": "herdr-core could not be reached to read the connection",
  migrating: "StarFleet Command is being moved to another Sector",
};

async function tell(
  root: string,
  commanders: string[],
  line: string,
  home: string | undefined,
): Promise<void> {
  for (const c of commanders)
    await sendInbox(root, c, line, { home }).catch(() => {});
}

export interface ResumeHeldOptions {
  connect?: RouteCommandOptions["connect"];
  connectOptions?: RouteCommandOptions["connectOptions"];
  /** Existing herdr-core client (tests or callers that already hold one). */
  client?: Pick<HcClient, "call">;
  /** When false, skip connecting to herdr-core to type into live terminals. */
  deliver?: boolean;
  now?: Date;
}

/**
 * Tell each Commander of a held Ship to go on, resume any quota-held Commanders and expired
 * budget-held Ships, and record that the route answers again.
 */
export async function resumeHeld(
  prev: RouteWatchState,
  fleetHome: string,
  home: string | undefined,
  o: ResumeHeldOptions = {},
): Promise<void> {
  const ledgerOpts = { home };
  for (const h of prev.held) {
    await tell(
      h.root,
      h.commanders,
      "StarFleet Command answers again; carry on with your Task.",
      home,
    );
    await appendEvent(
      h.root,
      {
        kind: SHIP_RESUMED_EVENT,
        actor: "fleetctl",
        data: { ship: h.ship, held_since: h.since },
      },
      ledgerOpts,
    ).catch(() => {});
  }
  for (const s of listSpacedocks({ fleetHome }))
    if (s.exists)
      await appendEvent(
        s.path,
        {
          kind: ROUTE_REACHABLE_EVENT,
          actor: "fleetctl",
          data: { since: prev.since },
        },
        ledgerOpts,
      ).catch(() => {});

  if (o.deliver === false) return;
  let session: HcSession | undefined;
  try {
    let client: Pick<HcClient, "call">;
    if (o.client !== undefined) client = o.client;
    else {
      session = await (o.connect ?? connectHc)(o.connectOptions);
      const c = createHcClient(session);
      await c.hello();
      client = c;
    }
    const { terminals } = await client.call("terminal.list", {});
    const ops = createTerminalOps(client);
    const alreadyTold = new Set<string>();

    // Tell live Commanders of route-held Ships directly in their terminals so they keep working.
    if (prev.held.length > 0) {
      for (const t of terminals) {
        if (t.state === "finished" || t.labels?.[LABEL_ROLE] !== "commander")
          continue;
        // Only a shell is left in it: the text would run as commands (task P30.SS1.SH1.T30).
        if (agentMissing(t)) continue;
        const dock = t.labels?.[LABEL_SPACEDOCK];
        const task = t.labels?.[LABEL_TASK];
        if (dock === undefined || task === undefined) continue;
        if (
          prev.held.some(
            (h) => h.spacedock === dock && h.commanders.includes(task),
          )
        ) {
          try {
            await ops.send(
              t.address,
              ROUTE_RECOVERED_MESSAGE,
              agentState(t) === "blocked" ? { force: true } : {},
            );
            alreadyTold.add(t.address);
          } catch {
            // terminal busy or closed; the inbox message above still stands
          }
        }
      }
    }

    // Drive expired budget-held Ship recovery via `resumeShip`.
    const budgetResumed = await resumeExpiredShips({
      fleetHome,
      home,
      client,
      now: o.now,
    }).catch(() => []);
    for (const r of budgetResumed)
      for (const a of r.resumedAgents) alreadyTold.add(a);

    // Resume any quota-held Commanders on OmniRoute recovery, skipping any already messaged.
    await resumeQuotaHolds(client, {
      fleetHome,
      home,
      now: o.now,
      reason: "route_recovered",
      onlyRouteRecoverable: true,
      skipTerminals: alreadyTold,
      terminals,
    }).catch(() => {});
  } catch {
    // herdr-core unreachable; inbox messages and ledger events were still written
  } finally {
    session?.close();
  }
}

export function markRouteOk(fleetHome: string, detail: string): void {
  writeRouteWatch(fleetHome, {
    schema_version: 1,
    state: "ok",
    since: new Date().toISOString(),
    cause: null,
    detail,
    held: [],
  });
}

/** Hold every launched Ship that is not done and is not held yet; adds them to `state.held`. */
export async function holdLaunchedShips(
  state: RouteWatchState,
  fleetHome: string,
  cause: RouteCause,
  now: string,
  home: string | undefined,
): Promise<void> {
  const ledgerOpts = { home };
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists) continue;
    let ships: ReturnType<typeof listShips>["ships"];
    try {
      ships = listShips(s.path, { home }).ships;
    } catch {
      continue;
    }
    for (const sh of ships) {
      if (sh.status === "done") continue;
      if (state.held.some((h) => h.root === s.path && h.ship === sh.sprint))
        continue;
      const commanders = [...sh.active_commanders];
      state.held.push({
        spacedock: s.name,
        root: s.path,
        ship: sh.sprint,
        since: now,
        cause,
        commanders,
      });
      await tell(
        s.path,
        commanders,
        `StarFleet Command is unreachable (${CAUSE_TEXT[cause]}); stop work that needs a model and wait. Your Ship is held; you will be told to go on when it answers again.`,
        home,
      );
      await appendEvent(
        s.path,
        {
          kind: SHIP_HELD_EVENT,
          actor: "fleetctl",
          data: { ship: sh.sprint, cause, commanders },
        },
        ledgerOpts,
      ).catch(() => {});
    }
  }
}

/** Hold the Ships of this fleet for a move of StarFleet Command; the Ships held are returned. */
export async function holdForMigration(
  fleetHome: string,
  home: string | undefined,
): Promise<HeldShip[]> {
  const prev = readRouteWatch(fleetHome);
  const now = new Date().toISOString();
  const state: RouteWatchState =
    prev?.state === "unreachable"
      ? prev
      : {
          schema_version: 1,
          state: "unreachable",
          since: now,
          cause: "migrating",
          detail: CAUSE_TEXT.migrating,
          held: [],
        };
  await holdLaunchedShips(state, fleetHome, "migrating", now, home);
  writeRouteWatch(fleetHome, state);
  return state.held;
}

/** Resume the Ships held for a move (or any hold): they are told to go on and the state is cleared. */
export async function resumeAfterMigration(
  fleetHome: string,
  home: string | undefined,
): Promise<HeldShip[]> {
  const prev = readRouteWatch(fleetHome);
  if (prev === null || prev.state !== "unreachable") return [];
  await resumeHeld(prev, fleetHome, home);
  markRouteOk(fleetHome, "StarFleet Command answers again");
  return prev.held;
}

/** The health probe must keep failing this long before the service is declared unreachable (T151). */
export const ROUTE_GRACE_MS = 120_000;

export async function routeCheckPass(
  o: RouteCommandOptions & {
    fleetHome?: string;
    deliver?: boolean;
    /** How long probes must fail in a row before an outage is declared; default 2 minutes. */
    graceMs?: number;
    /** Clock for tests. */
    clock?: () => Date;
  },
): Promise<RouteCheckResult> {
  const env = { ...(o.env ?? process.env) } as Record<
    string,
    string | undefined
  >;
  if (o.fleetHome !== undefined) env.FLEET_HOME = o.fleetHome;
  const oo = { ...o, env };
  const fleetHome = getFleetHome({ home: o.home, env });
  const settings = readFleetSettings(fleetHome);
  const named =
    (settings?.starfleet_command ?? null) !== null ||
    settings?.starfleet_command_sector !== undefined;
  const prev = readRouteWatch(fleetHome);
  const quiet = (sector_state: string | null): RouteCheckResult => ({
    active: named,
    reachable: true,
    cause: null,
    sector_state,
    held: [],
    wake: "none",
  });
  if (!named) return quiet(null);
  const p = await probeRoute({}, oo);
  const clockNow = (o.clock ?? (() => new Date()))();
  const now = clockNow.toISOString();
  const ledgerOpts = { home: o.home };

  if (p.health.reachable) {
    if (prev?.state !== "unreachable") {
      // A failure run that ended inside the grace window: forget it, no hold, no wake.
      if (prev?.failing_since !== undefined) {
        const { failing_since: _gone, ...rest } = prev;
        writeRouteWatch(fleetHome, rest);
      }
      return quiet(p.sector_state);
    }
    await resumeHeld(prev, fleetHome, o.home, {
      connect: o.connect,
      connectOptions: o.connectOptions,
      deliver: o.deliver,
    });
    markRouteOk(fleetHome, p.health.detail);
    return { ...quiet(p.sector_state), changed: "resumed" };
  }

  // A single missed probe is not an outage: only a failure that has lasted the grace window
  // across consecutive checks is declared (T151).
  if (prev?.state !== "unreachable") {
    const envGrace = Number(env.FLEET_ROUTE_GRACE_MS);
    const grace =
      o.graceMs ??
      (env.FLEET_ROUTE_GRACE_MS !== undefined && Number.isFinite(envGrace)
        ? envGrace
        : ROUTE_GRACE_MS);
    const failingSince = prev?.failing_since ?? now;
    if (clockNow.getTime() - Date.parse(failingSince) < grace) {
      if (prev?.failing_since === undefined)
        writeRouteWatch(fleetHome, {
          schema_version: 1,
          state: "ok",
          since: prev?.since ?? now,
          cause: null,
          detail: prev?.detail ?? p.health.detail,
          held: [],
          failing_since: failingSince,
        });
      return quiet(p.sector_state);
    }
  }

  // Unreachable: hold every launched Ship that is not done and is not held yet.
  const cause = p.cause ?? "service-down";
  const first = prev?.state !== "unreachable";
  const state: RouteWatchState = first
    ? {
        schema_version: 1,
        state: "unreachable",
        since: now,
        cause,
        detail: p.health.detail,
        held: [],
      }
    : (prev as RouteWatchState);
  const before = state.held.length;
  await holdLaunchedShips(state, fleetHome, cause, now, o.home);
  if (first)
    for (const s of listSpacedocks({ fleetHome }))
      if (s.exists)
        await appendEvent(
          s.path,
          {
            kind: ROUTE_UNREACHABLE_EVENT,
            actor: "fleetctl",
            data: { cause, sector: p.route.sector, detail: p.health.detail },
          },
          ledgerOpts,
        ).catch(() => {});
  if (first || state.held.length !== before) writeRouteWatch(fleetHome, state);

  // One wake for the First Mate per outage, to its own terminal in herdr-core.
  const wakes = wakeQueuePaths(fleetHome);
  let wake: RouteCheckResult["wake"] = "none";
  if (first) {
    enqueueWake(wakes, {
      id: `route-unreachable-${state.since}`,
      ts: now,
      spacedock: "fleet",
      state: "blocked",
      line: `StarFleet Command is unreachable (${CAUSE_TEXT[cause]}); ${state.held.length} Ship(s) are held and resume when it answers`,
      reason: "route-unreachable",
    });
    wake = "queued";
  }
  if (o.deliver !== false) {
    let session: HcSession | undefined;
    try {
      session = await (o.connect ?? connectHc)(o.connectOptions);
      const client = createHcClient(session);
      await client.hello();
      const r = await deliverWakes(client, wakes, {
        gate: createWakeGate(client, { fleetHome }),
      });
      if ("delivered" in r) wake = "delivered";
      else if ("handed" in r || r.held !== "nothing-queued") wake = "waiting";
    } catch {
      /* the wake stays queued; the watcher retries */
    } finally {
      session?.close();
    }
  }
  const changed = first
    ? "held"
    : state.held.length !== before
      ? "held more"
      : undefined;
  return {
    active: true,
    reachable: false,
    cause,
    sector_state: p.sector_state,
    held: state.held,
    ...(changed === undefined ? {} : { changed }),
    wake,
  };
}
