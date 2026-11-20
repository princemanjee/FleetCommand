// Fleet topology (plan task 93): every fleet (one for each Sector) with its spacedocks, each
// spacedock's launched Ships, and each Ship's Captain or commanding Commander, its Commanders
// and its Fighters with their Lieutenants, each with its reported status. The tree is read from
// each fleet's own fleetctl (`spacedock ls`, `ship ls`) and from herdr-core's terminal list,
// matched by the fleet.* labels dispatch, Captain and Fighter launches put on a terminal.
// `fleetctl topology [--json]` prints it; the FleetView panel (mods/fleet-view/topologyview.js)
// reads the same JSON. Read-only: it never creates, signals or removes a terminal.
import { type AgentState, agentState } from "./adapters.ts";
import { listSpacedocks, type SpacedockRecord } from "./fleet-home.ts";
import { listFleets } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import { type ShipSummary, listShips } from "./ship.ts";
import {
  execOnSector,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";

export const TOPOLOGY_USAGE = "Usage: fleetctl topology [--local] [--json]";

export type TopologyRank = "captain" | "commander" | "fighter";

export interface TopologyAgent {
  /** The terminal's address: what a click focuses. */
  address: string;
  name: string | null;
  rank: TopologyRank;
  /** For a Fighter: its Lieutenant (the terminal's name). */
  lieutenant?: string;
  task?: string;
  target?: string;
  /** Normalised state: starting, idle, working, blocked, error, exited or unknown. */
  state: AgentState;
  /** The program's own status word, when it reported one. */
  status: string | null;
}

export interface TopologyShip {
  id: string;
  status?: string;
  branch: string;
  /** Who commands the Ship: `captain`, or `commander` for a small Ship. */
  commanding_officer: { rank: "captain" | "commander"; task?: string };
  captain: TopologyAgent | null;
  commanders: TopologyAgent[];
  fighters: TopologyAgent[];
}

export interface TopologySpacedock {
  name: string;
  path: string;
  exists: boolean;
  ships: TopologyShip[];
  /** Agents of this spacedock that belong to no launched Ship. */
  loose: TopologyAgent[];
}

export interface TopologyCounts {
  spacedocks: number;
  ships: number;
  captains: number;
  commanders: number;
  fighters: number;
}

export interface TopologyFleet {
  /** `local` for this machine, else the Sector's name. */
  name: string;
  local: boolean;
  reachable: boolean;
  /** Why the fleet cannot be reached. */
  reason?: string;
  spacedocks: TopologySpacedock[];
  counts: TopologyCounts;
}

export interface Topology {
  fleets: TopologyFleet[];
}

const L_SPACEDOCK = "fleet.spacedock";
const L_SHIP = "fleet.ship";
const L_TASK = "fleet.task";
const L_ROLE = "fleet.role";
const L_TARGET = "fleet.target";
const L_CLASS = "fleet.class";

export function emptyCounts(): TopologyCounts {
  return { spacedocks: 0, ships: 0, captains: 0, commanders: 0, fighters: 0 };
}

export function countTopology(docks: TopologySpacedock[]): TopologyCounts {
  const c = emptyCounts();
  c.spacedocks = docks.length;
  for (const d of docks) {
    const all = [...d.loose];
    c.ships += d.ships.length;
    for (const s of d.ships) {
      if (s.captain) all.push(s.captain);
      all.push(...s.commanders, ...s.fighters);
    }
    for (const a of all) {
      if (a.rank === "captain") c.captains++;
      else if (a.rank === "commander") c.commanders++;
      else c.fighters++;
    }
  }
  return c;
}

interface RawTerminal {
  address: string;
  name?: string | null;
  labels?: Record<string, string>;
  state?: string;
  status?: { state?: string } | null;
}

/** An agent row from a terminal that carries a Fleet role, or null when it is none of ours. */
export function agentOf(t: RawTerminal): TopologyAgent | null {
  const labels = t.labels ?? {};
  if (typeof labels[L_CLASS] !== "string") return null;
  const role = labels[L_ROLE];
  const rank: TopologyRank =
    role === "captain"
      ? "captain"
      : role === "fighter"
        ? "fighter"
        : "commander";
  return {
    address: t.address,
    name: t.name ?? null,
    rank,
    ...(rank === "fighter" && t.name ? { lieutenant: t.name } : {}),
    ...(labels[L_TASK] === undefined ? {} : { task: labels[L_TASK] }),
    ...(labels[L_TARGET] === undefined ? {} : { target: labels[L_TARGET] }),
    state: agentState(t as Parameters<typeof agentState>[0]),
    status: t.status?.state ?? null,
  };
}

/** Pure: put the spacedocks, their Ships and the labelled terminals into a tree. */
export function buildFleet(
  name: string,
  local: boolean,
  docks: SpacedockRecord[],
  shipsOf: (dock: SpacedockRecord) => ShipSummary[],
  terminals: RawTerminal[],
): TopologyFleet {
  const spacedocks: TopologySpacedock[] = docks.map((d) => {
    const mine = terminals.filter((t) => t.labels?.[L_SPACEDOCK] === d.name);
    const used = new Set<string>();
    const ships: TopologyShip[] = shipsOf(d).map((s) => {
      const ofShip = mine.filter((t) => t.labels?.[L_SHIP] === s.sprint);
      const agents = ofShip.flatMap((t) => {
        const a = agentOf(t);
        if (a) used.add(t.address);
        return a ? [a] : [];
      });
      return {
        id: s.sprint,
        ...(s.status === undefined ? {} : { status: s.status }),
        branch: s.branch,
        commanding_officer: {
          rank: s.commanding_officer.rank,
          ...(s.commanding_officer.task === undefined
            ? {}
            : { task: s.commanding_officer.task }),
        },
        captain: agents.find((a) => a.rank === "captain") ?? null,
        commanders: agents.filter((a) => a.rank === "commander"),
        fighters: agents.filter((a) => a.rank === "fighter"),
      };
    });
    const loose = mine.flatMap((t) => {
      if (used.has(t.address)) return [];
      const a = agentOf(t);
      return a ? [a] : [];
    });
    return { name: d.name, path: d.path, exists: d.exists, ships, loose };
  });
  return {
    name,
    local,
    reachable: true,
    spacedocks,
    counts: countTopology(spacedocks),
  };
}

/** This machine's fleet. With no core client the tree has no agents. */
export async function gatherLocalFleet(
  client: Pick<HcClient, "call"> | null,
  o: { home?: string; fleetHome?: string } = {},
): Promise<TopologyFleet> {
  const docks = listSpacedocks({ home: o.home, fleetHome: o.fleetHome });
  let terminals: RawTerminal[] = [];
  if (client !== null) {
    const r = await client.call("terminal.list", {});
    terminals = r.terminals as unknown as RawTerminal[];
  }
  return buildFleet(
    "local",
    true,
    docks,
    (d) => {
      if (!d.exists) return [];
      try {
        return listShips(d.path, { home: o.home }).ships;
      } catch {
        return [];
      }
    },
    terminals,
  );
}

function unreachableFleet(name: string, reason: string): TopologyFleet {
  return {
    name,
    local: false,
    reachable: false,
    reason,
    spacedocks: [],
    counts: emptyCounts(),
  };
}

/** Every fleet: this machine's, each Sector's (its own fleetctl answers) and the ones that cannot be reached. */
export async function gatherTopology(
  client: HcClient,
  o: {
    home?: string;
    fleetHome?: string;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<Topology> {
  const listing = await listFleets(client, { env: o.env });
  const program =
    o.env?.FLEETCTL_REMOTE_PROGRAM ||
    process.env.FLEETCTL_REMOTE_PROGRAM ||
    "fleetctl";
  const fleets: TopologyFleet[] = [];
  for (const f of listing.fleets) {
    if (f.local) {
      fleets.push(await gatherLocalFleet(client, o));
      continue;
    }
    try {
      const r = await execOnSector(
        client,
        [program, "topology", "--local", "--json"],
        { on: f.name, timeout: 60 },
      );
      const text = Buffer.from(r.stdout).toString("utf8");
      if (r.timedOut || r.code !== 0)
        throw new Error(r.timedOut ? "timed out" : `fleetctl exited ${r.code}`);
      const one = JSON.parse(text) as TopologyFleet;
      fleets.push({ ...one, name: f.name, local: false, reachable: true });
    } catch (e) {
      fleets.push(
        unreachableFleet(f.name, e instanceof Error ? e.message : String(e)),
      );
    }
  }
  for (const u of listing.unreachable)
    fleets.push(unreachableFleet(u.name, u.reason));
  return { fleets };
}

function describe(f: TopologyFleet): string[] {
  const lines = [
    `${f.name}${f.reachable ? "" : `  NOT REACHABLE: ${f.reason ?? "no answer"}`}`,
  ];
  for (const d of f.spacedocks) {
    lines.push(`  spacedock ${d.name}${d.exists ? "" : " (missing)"}`);
    for (const s of d.ships) {
      lines.push(`    ship ${s.id}${s.status ? ` [${s.status}]` : ""}`);
      const row = (a: TopologyAgent) =>
        `      ${a.rank} ${a.name ?? a.address}${a.lieutenant ? ` (lieutenant ${a.lieutenant})` : ""}  ${a.state}`;
      if (s.captain) lines.push(row(s.captain));
      for (const a of [...s.commanders, ...s.fighters]) lines.push(row(a));
    }
  }
  const c = f.counts;
  lines.push(
    `  ${c.spacedocks} spacedocks, ${c.ships} ships, ${c.captains} captains, ${c.commanders} commanders, ${c.fighters} fighters`,
  );
  return lines;
}

/** `fleetctl topology [--local] [--json]`. `--local` prints only this machine's fleet (what a Sector is asked for). */
export async function runTopologyCommand(
  args: string[],
  o: SectorCommandOptions & { home?: string; fleetHome?: string },
): Promise<number> {
  if (args.some((a) => a !== "--json" && a !== "--local")) {
    o.err(TOPOLOGY_USAGE);
    return 1;
  }
  const json = args.includes("--json");
  const localOnly = args.includes("--local");
  return withClient(o, json, async (client) => {
    if (localOnly) {
      const f = await gatherLocalFleet(client, o);
      o.out(json ? JSON.stringify(f) : describe(f).join("\n"));
      return 0;
    }
    const t = await gatherTopology(client, {
      home: o.home,
      fleetHome: o.fleetHome,
    });
    o.out(json ? JSON.stringify(t) : t.fleets.flatMap(describe).join("\n"));
    return 0;
  });
}
