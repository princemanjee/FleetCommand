// Which machines of the fleet this machine's herdr-core is connected to, since when one is not, and the one
// announcement when it is back (task P30.SS1.SH1.T37).
//
// The watcher looks at its core's machine list every PRESENCE_EVERY_MS and keeps what it saw in `fleet-presence.json` in the
// fleet home, so a watcher that starts again carries on. FleetView reads that file for "not heard from since", with the
// live store or without it.
//
// A machine that was away for AWAY_MS or longer and is connected again has returned. The return is written into the
// fleet's member list (`returns`, src/fleet-roster.ts) and the list is shared at once, so every connected machine's windows
// have it, also where the live store was never joined. Several machines see the same return; the merge keeps one.
//
// The machine that looks may itself be the one that was away:
//   - with no network address it does not look at all;
//   - when all the machines it reaches over the network (two or more) went within AWAY_MS of each other, the first one back
//     is held for SETTLE_MS. Another of them back in that time says this machine was cut off, and nothing is announced here:
//     the machines it was cut off from announce it.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import {
  onlyFromReporter,
  type ReturnRecord,
  type Roster,
  type SelfCore,
} from "./fleet-roster.ts";
import type { MachineView } from "./herdr/types.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const PRESENCE_FILE = "fleet-presence.json";
export const PRESENCE_EVERY_MS = 10_000;
/** A machine not connected for less than this was not away: no return is announced. */
export const AWAY_MS = 2 * 60_000;
/** How long a return is held when this machine may have been the one cut off. */
export const SETTLE_MS = 60_000;
/** The file is written again at least this often, so a reader can tell that the watcher runs. */
export const PRESENCE_WRITE_MS = 30_000;

export interface Peer {
  name: string;
  connected: boolean;
  /** When it was last seen connected; null when it never was. */
  heard_ms: number | null;
  /** Since when it is not connected. */
  away_ms: number | null;
  /** Every machine reached over the network went with it: this machine may have been cut off. */
  all?: true;
  /** Back, and held until `until_ms`. */
  held?: {
    since_ms: number;
    heard_ms: number | null;
    at_ms: number;
    until_ms: number;
  };
}

export interface Presence {
  v: 1;
  /** The last look. */
  at_ms: number;
  self: SelfCore;
  members: Record<string, Peer>;
}

export interface Look {
  now: number;
  self: SelfCore;
  /** Whether this machine has a network address of its own. */
  online: boolean;
  /** This machine is a container on another machine: its links say nothing of the machines behind them. */
  hosted: boolean;
  /** Members taken off with `sector rm`. */
  removed?: ReadonlySet<string>;
}

/** Whether every other machine that reaches this one does so from the machine it runs on (a container there). */
export function containerSelf(roster: Roster, selfId: string): boolean {
  const me = roster.members.find((m) => m.id === selfId);
  const others = Object.entries(me?.reach ?? {}).filter(([k]) => k !== selfId);
  return others.length > 0 && others.every(([, r]) => onlyFromReporter(r));
}

/** One look at the core's machines: what is kept, and the returns to announce. */
export function look(
  prev: Presence | null,
  machines: readonly MachineView[],
  o: Look,
): { presence: Presence | null; returned: ReturnRecord[] } {
  if (!o.online) return { presence: prev, returned: [] };
  const { now } = o;
  const before = prev?.members ?? {};
  const members: Record<string, Peer> = {};
  const returned: ReturnRecord[] = [];
  const announce = (
    id: string,
    name: string,
    r: { since_ms: number; heard_ms: number | null; at_ms: number },
  ) => {
    if (o.hosted) return;
    const { since_ms, heard_ms, at_ms } = r;
    returned.push({ id, name, since_ms, heard_ms, at_ms, by: o.self.name });
  };

  // Not in the core's list now (it is added again under another address): not connected, and not forgotten.
  for (const [id, p] of Object.entries(before))
    if (id !== o.self.id && o.removed?.has(id) !== true)
      members[id] = p.connected ? { ...p, connected: false, away_ms: now } : p;

  let back = false;
  for (const m of machines) {
    if (m.temporary === true || m.id === o.self.id) continue;
    const p = before[m.id];
    if (m.state !== "connected") {
      const said =
        typeof m.since_ms === "number" && m.since_ms > 0
          ? Math.min(m.since_ms, now)
          : now;
      members[m.id] = {
        name: m.name,
        connected: false,
        heard_ms: p?.heard_ms ?? null,
        away_ms:
          p !== undefined && !p.connected && p.away_ms !== null
            ? p.away_ms
            : Math.max(said, p?.heard_ms ?? 0),
        ...(p?.all ? { all: true as const } : {}),
      };
      continue;
    }
    const peer: Peer = {
      name: m.name,
      connected: true,
      heard_ms: now,
      away_ms: null,
      ...(p?.held ? { held: p.held } : {}),
    };
    members[m.id] = peer;
    if (p === undefined || p.connected || p.away_ms === null) continue;
    if (now - p.away_ms < AWAY_MS) continue;
    const r = { since_ms: p.away_ms, heard_ms: p.heard_ms, at_ms: now };
    if (p.all) {
      back = true;
      peer.held = { ...r, until_ms: now + SETTLE_MS };
    } else announce(m.id, m.name, r);
  }

  const held = Object.entries(members).filter(([, p]) => p.held !== undefined);
  if (back && held.length > 1) {
    // Two of those that went together are back together: this machine was cut off.
    for (const p of Object.values(members)) {
      delete p.held;
      delete p.all;
    }
  }
  for (const [id, p] of held)
    if (p.held !== undefined && now >= p.held.until_ms) {
      announce(id, p.name, p.held);
      delete p.held;
    }

  const reached = machines
    .filter((m) => m.temporary !== true && !onlyFromReporter(m))
    .flatMap((m) => members[m.id] ?? []);
  const gone = reached.flatMap((p) => p.away_ms ?? []);
  if (
    reached.length > 1 &&
    gone.length === reached.length &&
    Math.max(...gone) - Math.min(...gone) < AWAY_MS
  )
    for (const p of reached) p.all = true;
  return {
    presence: { v: 1, at_ms: now, self: o.self, members },
    returned,
  };
}

export function presencePath(fleetHome?: string): string {
  return join(getFleetHome({ fleetHome }), PRESENCE_FILE);
}

/** What the last look kept; null when there is none or it cannot be read. */
export function readPresence(fleetHome?: string): Presence | null {
  try {
    const p = JSON.parse(readFileSync(presencePath(fleetHome), "utf8"));
    return p?.v === 1 && typeof p.at_ms === "number" && p.members && p.self
      ? (p as Presence)
      : null;
  } catch {
    return null;
  }
}

const shape = (p: Presence): string =>
  JSON.stringify(
    Object.entries(p.members)
      .map(([id, m]) => [id, { ...m, heard_ms: m.connected ? 0 : m.heard_ms }])
      .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
  );

/** Whether `next` must be written: something changed, or the last write is PRESENCE_WRITE_MS old. */
export function worthWriting(prev: Presence | null, next: Presence): boolean {
  return (
    prev === null ||
    next.at_ms - prev.at_ms >= PRESENCE_WRITE_MS ||
    shape(prev) !== shape(next)
  );
}

export function writePresence(p: Presence, fleetHome?: string): void {
  const file = presencePath(fleetHome);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(p)}\n`);
  renameSync(tmp, file);
}
