// The state of the StarFleet Command watch (plan task 115): whether this fleet's StarFleet
// Command answers, and which Ships are held because it does not. One small JSON file in the
// fleet home, `route-watch.json`, written by `fleetctl route check` and the watcher
// (src/route-watch.ts) and read by `fleetctl route status` and `fleetctl ship ls`.
// Standard library only.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { getFleetHome } from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const ROUTE_WATCH_FILE = "route-watch.json";

export interface HeldShip {
  /** The spacedock's name and its folder. */
  spacedock: string;
  root: string;
  ship: string;
  since: string;
  cause: string;
  /** The Commanders told to stop; they are told to go on when it answers again. */
  commanders: string[];
}

export interface RouteWatchState {
  schema_version: 1;
  state: "ok" | "unreachable";
  since: string;
  cause: string | null;
  detail: string;
  held: HeldShip[];
  /** While `ok`: when the health probe first failed in the current run of failures (T151). */
  failing_since?: string;
}

/**
 * How the First Mate's own harness is reached: on the Fleet Admiral's own login or route,
 * never through StarFleet Command (the First Mate has no Ship key, and `route sync` makes
 * none for it), and woken through herdr-core's terminal, never through a model route.
 */
export const FIRST_MATE_ROUTE = {
  route: "direct",
  through_starfleet_command: false,
  wake: "herdr-core terminal of the First Mate (the watcher's wake queue and Stop hook)",
  detail:
    "the First Mate's own harness uses its own login, not StarFleet Command, and is woken through herdr-core",
} as const;

function stateFile(fleetHome: string): string {
  return joinPath(
    { platform: process.platform as Platform },
    fleetHome,
    ROUTE_WATCH_FILE,
  );
}

export function readRouteWatch(fleetHome: string): RouteWatchState | null {
  const file = stateFile(fleetHome);
  if (!existsSync(file)) return null;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as RouteWatchState;
    if (v === null || typeof v !== "object" || !Array.isArray(v.held))
      return null;
    return v;
  } catch {
    return null;
  }
}

export function writeRouteWatch(
  fleetHome: string,
  state: RouteWatchState,
): void {
  const file = stateFile(fleetHome);
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(tmp, file);
}

/** The Ships held now, from the state file; none when it is absent or the route answers. */
export function heldShipsOf(fleetHome: string): HeldShip[] {
  const s = readRouteWatch(fleetHome);
  return s !== null && s.state === "unreachable" ? s.held : [];
}

/** The hold on one Ship of the repository at `root`, if any. */
export function heldShipIn(
  root: string,
  ship: string,
  fleetHome: string = getFleetHome(),
): HeldShip | undefined {
  return heldShipsOf(fleetHome).find((h) => h.root === root && h.ship === ship);
}
