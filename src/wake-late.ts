// Wakes that wait too long are said (task P30.SS1.SH1.T66): on 25 Dec 48 wakes waited in the Mac's queue for hours and
// nothing showed it. The watcher writes `<fleet home>/watcher/wakes.json` with how many wait on this machine, since when,
// and why; FleetView's bar reads that file (mods/fleet-view/watcherdown.js), and `fleetctl doctor` reads the queue itself
// and takes only the reason from it. A wake handed to the First Mate's machine waits there, so that machine says it.
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import {
  type DeliveryResult,
  listPending,
  SWEEP_REASON,
  waitsSince,
  wakeQueuePaths,
} from "./wake-queue.ts";
import { readJson, writeJson } from "./watch-outage.ts";

/** A wake that waits longer than this is late. */
export const LATE_MS = 10 * 60_000;
const FILE = "wakes.json";

export interface WakesWaiting {
  waiting: number;
  late: number;
  /** Since when the oldest waits here, by this machine's clock and not the clock of the machine it is from. */
  oldest?: string;
  /** The First Mate's machine does not take them, or no First Mate is within reach. */
  away: boolean;
  why?: string;
}

/** What the last delivery pass says of the wakes that still wait. */
export function whyWaiting(r: DeliveryResult | Error): {
  away: boolean;
  why?: string;
} {
  if (r instanceof Error) return { away: true, why: r.message };
  if (!("held" in r)) return { away: false };
  switch (r.held) {
    case "no-first-mate":
      return { away: true, why: "no First Mate is within reach" };
    case "not-taken":
      return {
        away: true,
        why: "the First Mate's machine does not take them",
      };
    case "hook":
    case "not-idle":
      return { away: false, why: "the First Mate is working" };
    default:
      return { away: false };
  }
}

/** This machine's sweep wakes are left out: with the First Mate elsewhere they are not for it, and stay. */
export function wakesWaiting(
  fleetHome: string,
  why: { away: boolean; why?: string },
  now: number = Date.now(),
): WakesWaiting {
  const list = listPending(wakeQueuePaths(fleetHome)).filter(
    (e) => e.reason !== SWEEP_REASON,
  );
  const since = list.map(waitsSince).filter(Number.isFinite);
  return {
    waiting: list.length,
    late: since.filter((at) => now - at > LATE_MS).length,
    ...(since.length === 0
      ? {}
      : { oldest: new Date(Math.min(...since)).toISOString() }),
    ...(list.length === 0 ? { away: false } : why),
  };
}

/** Writes wakes.json when what it says changed. */
export function noteWakes(fleetHome: string, w: WakesWaiting): void {
  const dir = join(fleetHome, "watcher");
  const old = readJson(join(dir, FILE));
  if (JSON.stringify(old) !== JSON.stringify(w)) writeJson(dir, FILE, w);
}

/** Doctor's line, or undefined when no wake is late and none waits for a machine that is away. */
export function wakesLine(
  fleetHome: string = getFleetHome(),
  now: number = Date.now(),
): string | undefined {
  const noted = readJson(join(fleetHome, "watcher", FILE));
  const w = wakesWaiting(
    fleetHome,
    {
      away: noted?.away === true,
      ...(typeof noted?.why === "string" ? { why: noted.why } : {}),
    },
    now,
  );
  if (w.late === 0 && !(w.away && w.waiting > 0)) return undefined;
  const min = Math.round((now - Date.parse(w.oldest ?? "")) / 60_000);
  return `wakes: ${w.waiting} for the First Mate wait${w.waiting === 1 ? "s" : ""} on this machine, the oldest for ${min} min${w.why === undefined ? "" : `: ${w.why}`}. They are kept and tried again; see them with: fleetctl wake ls`;
}
