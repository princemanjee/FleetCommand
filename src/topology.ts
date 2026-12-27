// Fleet topology (plan task 93): every fleet (one for each Sector) with its spacedocks, each
// spacedock's launched Ships, and each Ship's Captain or commanding Commander, its Commanders
// and its Fighters with their Lieutenants, each with its reported status. The tree is read from
// each fleet's own fleetctl (`spacedock ls`, `ship ls`) and from herdr-core's terminal list,
// matched by the fleet.* labels dispatch, Captain and Fighter launches put on a terminal.
// `fleetctl topology [--json]` prints it; the FleetView panel (mods/fleet-view/topologyview.js)
// reads the same JSON. Read-only: it never creates, signals or removes a terminal.
import { type AgentState, agentState } from "./adapters.ts";
import { cachedStraysFor, readStrayCache } from "./clones.ts";
import { listSpacedocks, type SpacedockRecord } from "./fleet-home.ts";
import { fleetctlOn, listFleets } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Platform } from "./paths.ts";
import { LABEL_STATION } from "./plan-rights.ts";
import {
  readPlan,
  type TaskVerification,
  type VerificationState,
} from "./plan-store.ts";
import {
  guardSectors,
  headCommit,
  readTaskVerifications,
} from "./pr-verify.ts";
import {
  execOnSector,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
import { listShips, type ShipSummary } from "./ship.ts";

export const TOPOLOGY_USAGE = "Usage: fleetctl topology [--local] [--json]";

export type TopologyRank =
  | "orchestrator"
  | "first-mate"
  | "admiral"
  | "commodore"
  | "captain"
  | "commander"
  | "fighter";
export type ShipVerificationMark = "pass" | "running" | "failed";
export type MachineVerificationState = VerificationState | "none";

export interface TopologyTaskVerification {
  task: string;
  head?: string;
  windows: MachineVerificationState;
  macos: MachineVerificationState;
  /** Paired Sectors other than windows and macos (ADR 0003); absent when there are none. */
  others?: Record<string, MachineVerificationState>;
  mark: ShipVerificationMark;
}

export interface TopologyShipVerification {
  /** Overall mark for the Ship row: failed if any task failed, pass if all passed on every paired Sector, else running. */
  mark: ShipVerificationMark;
  windows: MachineVerificationState;
  macos: MachineVerificationState;
  /** Paired Sectors other than windows and macos (ADR 0003); absent when there are none. */
  others?: Record<string, MachineVerificationState>;
  tasks: TopologyTaskVerification[];
}

export interface TopologyAgent {
  /** The terminal's address: what a click focuses. */
  address: string;
  name: string | null;
  rank: TopologyRank;
  /** For a Fighter: its Lieutenant (the terminal's name). */
  lieutenant?: string;
  task?: string;
  target?: string;
  /** For an Admiral: the Planet it holds. */
  planet?: string;
  /** For a Commodore: the Space Station it holds. */
  station?: string;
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
  /** Present when the Ship or any of its tasks has verification results from the watcher's ledger. */
  verification?: TopologyShipVerification;
}

export interface TopologySpacedock {
  name: string;
  path: string;
  exists: boolean;
  /** The Admiral of each Planet that has one running (decision D18). */
  admirals: TopologyAgent[];
  /** The Commodore of each Space Station that has one running (decision D31); absent from an older fleetctl. */
  commodores?: TopologyAgent[];
  /** Other clones of the same remote on this machine, from the stray cache (omitted when none). */
  strays?: string[];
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
  /**
   * Why the fleet is degraded (task P10.SS1.SH1.T131: its upgrade failed or has not finished, or its machine answers
   * but its fleetctl does not): it stays in the fleet and is never shown as not reachable.
   */
  degraded?: string;
  /**
   * The fleet's First Mate (decision D18, plan task P1.SS2.SH1.T7): each fleet has its own, and the
   * topology shows every fleet's, so a First Mate on both machines shows twice, once in each fleet.
   * Null when none is running there; absent when that fleet's fleetctl is older than this field and
   * does not report it.
   */
  first_mate?: TopologyAgent | null;
  /** The Orchestrator, when it runs in this fleet: there is one, at the top (decision D18). */
  orchestrator?: TopologyAgent | null;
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
const L_PLANET = "fleet.planet";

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
      : role === "admiral"
        ? "admiral"
        : role === "commodore"
          ? "commodore"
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
    ...(rank === "admiral" && labels[L_PLANET] !== undefined
      ? { planet: labels[L_PLANET] }
      : {}),
    ...(rank === "commodore" && labels[LABEL_STATION] !== undefined
      ? { station: labels[LABEL_STATION] }
      : {}),
    state: agentState(t as Parameters<typeof agentState>[0]),
    status: t.status?.state ?? null,
  };
}

/** The live terminal of a fleet-wide role (first-mate or orchestrator), or null. */
function roleAgentOf(
  terminals: readonly RawTerminal[],
  role: "first-mate" | "orchestrator",
): TopologyAgent | null {
  const t = terminals.find(
    (x) => x.labels?.[L_ROLE] === role && x.state !== "finished",
  );
  if (t === undefined) return null;
  return {
    address: t.address,
    name: t.name ?? null,
    rank: role,
    state: agentState(t as Parameters<typeof agentState>[0]),
    status: t.status?.state ?? null,
  };
}

/** The fleet's First Mate: the live terminal labelled fleet.role=first-mate, or null. */
export function firstMateOf(
  terminals: readonly RawTerminal[],
): TopologyAgent | null {
  return roleAgentOf(terminals, "first-mate");
}

/** The Orchestrator, when this fleet runs it: the live terminal labelled fleet.role=orchestrator. */
export function orchestratorOf(
  terminals: readonly RawTerminal[],
): TopologyAgent | null {
  return roleAgentOf(terminals, "orchestrator");
}

/** Combine the two machines' verification states into one mark: failed, pass or running. */
export function verificationMark(
  windows: MachineVerificationState,
  macos: MachineVerificationState,
): ShipVerificationMark {
  if (windows === "fail" || macos === "fail") return "failed";
  if (windows === "pass" && macos === "pass") return "pass";
  return "running";
}

/** One mark from the states of every paired Sector (ADR 0003): failed, pass or running. */
export function sectorsMark(
  states: MachineVerificationState[],
): ShipVerificationMark {
  if (states.includes("fail")) return "failed";
  if (states.length > 0 && states.every((v) => v === "pass")) return "pass";
  return "running";
}

function rollupMachine(
  vals: MachineVerificationState[],
): MachineVerificationState {
  if (vals.includes("fail")) return "fail";
  if (vals.includes("running")) return "running";
  if (vals.length > 0 && vals.every((v) => v === "pass")) return "pass";
  if (vals.includes("not-run")) return "not-run";
  return "none";
}

/** Pure: roll task verification entries up to a single summary for their Ship's row. */
export function rollupShipVerification(
  tasks: TopologyTaskVerification[],
): TopologyShipVerification | undefined {
  if (tasks.length === 0) return undefined;
  const windows = rollupMachine(tasks.map((t) => t.windows));
  const macos = rollupMachine(tasks.map((t) => t.macos));
  const names = [...new Set(tasks.flatMap((t) => Object.keys(t.others ?? {})))];
  const others: Record<string, MachineVerificationState> = {};
  for (const s of names)
    others[s] = rollupMachine(tasks.map((t) => t.others?.[s] ?? "none"));
  const mark: ShipVerificationMark = tasks.some((t) => t.mark === "failed")
    ? "failed"
    : tasks.every((t) => t.mark === "pass")
      ? "pass"
      : "running";
  return {
    mark,
    windows,
    macos,
    ...(names.length === 0 ? {} : { others }),
    tasks,
  };
}

/**
 * Latest verification summary per Ship of the spacedock at `root`, from each task's stored
 * verification and the watcher's ledger records. Nothing is read from GitHub.
 */
export function shipVerifications(
  root: string,
  o: { platform?: Platform; home?: string } = {},
): Map<string, TopologyShipVerification> {
  const out = new Map<string, TopologyShipVerification>();
  const plan = readPlan(root, o);
  if (plan === undefined) return out;
  const fromLedger = readTaskVerifications(root, o);
  const sectors = guardSectors(o);
  const effectiveOf = (
    item: (typeof plan.items)[number],
  ): TaskVerification | undefined => {
    const led = fromLedger.get(item.id);
    if (led !== undefined) return led;
    const stored = item.verification;
    if (stored === undefined) return undefined;
    if (stored.head !== undefined) {
      try {
        const cur = headCommit(root, item);
        if (cur !== stored.head) return undefined;
      } catch {
        // Branch missing locally: keep the stored result.
      }
    }
    return stored;
  };
  for (const ship of plan.items) {
    if (ship.level !== "sprint") continue;
    const subjects = plan.items.filter(
      (i) =>
        (i.level === "task" && i.parent === ship.id) ||
        (i.level === "sprint" && i.id === ship.id),
    );
    const entries: TopologyTaskVerification[] = [];
    for (const it of subjects) {
      const v = effectiveOf(it);
      if (v === undefined) continue;
      if (sectors.every((s) => v[s] === undefined)) continue;
      const windows: MachineVerificationState = v.windows ?? "none";
      const macos: MachineVerificationState = v.macos ?? "none";
      const others: Record<string, MachineVerificationState> = {};
      for (const s of sectors)
        if (s !== "windows" && s !== "macos")
          others[s] = (v[s] ?? "none") as MachineVerificationState;
      entries.push({
        task: it.id,
        ...(v.head === undefined ? {} : { head: v.head }),
        windows,
        macos,
        ...(Object.keys(others).length === 0 ? {} : { others }),
        mark: sectorsMark(
          sectors.map((s) => (v[s] ?? "none") as MachineVerificationState),
        ),
      });
    }
    const rolled = rollupShipVerification(entries);
    if (rolled !== undefined) out.set(ship.id, rolled);
  }
  return out;
}

/** Pure: put the spacedocks, their Ships and the labelled terminals into a tree. */
export function buildFleet(
  name: string,
  local: boolean,
  docks: SpacedockRecord[],
  shipsOf: (dock: SpacedockRecord) => ShipSummary[],
  terminals: RawTerminal[],
  verificationsOf?: (
    dock: SpacedockRecord,
  ) => Map<string, TopologyShipVerification>,
  straysOf?: (dock: SpacedockRecord) => string[],
): TopologyFleet {
  const spacedocks: TopologySpacedock[] = docks.map((d) => {
    const mine = terminals.filter((t) => t.labels?.[L_SPACEDOCK] === d.name);
    const used = new Set<string>();
    const verifications = verificationsOf ? verificationsOf(d) : undefined;
    const strays = straysOf ? straysOf(d) : undefined;
    const ships: TopologyShip[] = shipsOf(d).map((s) => {
      const ofShip = mine.filter((t) => t.labels?.[L_SHIP] === s.sprint);
      const agents = ofShip.flatMap((t) => {
        const a = agentOf(t);
        if (a) used.add(t.address);
        return a ? [a] : [];
      });
      const v = verifications?.get(s.sprint);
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
        ...(v === undefined ? {} : { verification: v }),
      };
    });
    const admirals: TopologyAgent[] = [];
    const commodores: TopologyAgent[] = [];
    const loose = mine.flatMap((t) => {
      if (used.has(t.address)) return [];
      const a = agentOf(t);
      if (a?.rank === "admiral") {
        admirals.push(a);
        return [];
      }
      if (a?.rank === "commodore") {
        commodores.push(a);
        return [];
      }
      return a ? [a] : [];
    });
    return {
      name: d.name,
      path: d.path,
      exists: d.exists,
      admirals,
      commodores,
      ...(strays && strays.length > 0 ? { strays } : {}),
      ships,
      loose,
    };
  });
  return {
    name,
    local,
    reachable: true,
    first_mate: firstMateOf(terminals),
    orchestrator: orchestratorOf(terminals),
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
    // `terminal.list` also returns every connected machine's terminals, addressed `machine/t7`. Only this
    // machine's belong to this fleet (task P8.SS1.SH1.T10: the Mac's topology listed the PC's Commander
    // `prince-desktop/t71` under its own FleetCommand, as a second Commander).
    terminals = (r.terminals as unknown as RawTerminal[]).filter(
      (t) => typeof t?.address === "string" && !t.address.includes("/"),
    );
  }
  const strayCache = readStrayCache({ home: o.home, fleetHome: o.fleetHome });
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
    (d) => {
      if (!d.exists) return new Map();
      try {
        return shipVerifications(d.path, { home: o.home });
      } catch {
        return new Map();
      }
    },
    (d) => (d.exists ? cachedStraysFor(strayCache, d.path).strays : []),
  );
}

function unreachableFleet(
  name: string,
  reason: string,
  degraded?: string,
): TopologyFleet {
  return {
    name,
    local: false,
    reachable: false,
    reason,
    ...(degraded === undefined ? {} : { degraded }),
    first_mate: null,
    orchestrator: null,
    spacedocks: [],
    counts: emptyCounts(),
  };
}

/** Where another fleet's topology is asked, and with what words: through the machine it is reached by, if any. */
export function topologyAsk(f: { name: string; via?: string }): {
  on: string;
  args: string[];
} {
  return f.via
    ? { on: f.via, args: ["--fleet", f.name, "topology", "--local", "--json"] }
    : { on: f.name, args: ["topology", "--local", "--json"] };
}

/**
 * Why another fleet's topology could not be read: its fleetctl's own last line (task P10.SS1.SH1.T107: the ROG
 * and the PC said only "fleetctl exited 1" for the containers, where the Mac's relay had refused them for their
 * older fleetctl), else the exit code.
 */
export function topologyFailure(r: {
  timedOut?: boolean;
  code?: number | null;
  stderr?: Uint8Array | string;
}): string {
  if (r.timedOut) return "timed out";
  const err = (
    typeof r.stderr === "string"
      ? r.stderr
      : Buffer.from(r.stderr ?? new Uint8Array()).toString("utf8")
  )
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .pop();
  return err ? err.slice(0, 300) : `fleetctl exited ${r.code}`;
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
      // Task P10.SS1.SH1.T93: a member reached through another machine (the test containers behind the Mac) is
      // asked through it, as `--fleet` does; asked directly it was "unknown machine" on every machine but the Mac.
      const ask = topologyAsk(f);
      const r = await execOnSector(
        client,
        [await fleetctlOn(client, ask.on, program), ...ask.args],
        { on: ask.on, timeout: 60, idempotent: true },
      );
      const text = Buffer.from(r.stdout).toString("utf8");
      if (r.timedOut || r.code !== 0) throw new Error(topologyFailure(r));
      const one = JSON.parse(text) as TopologyFleet;
      fleets.push({
        ...one,
        name: f.name,
        local: false,
        reachable: true,
        ...(f.degraded === undefined ? {} : { degraded: f.degraded }),
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // A member that is reached (it is in the listing) but whose tree could not be read is degraded, not gone.
      fleets.push(
        unreachableFleet(
          f.name,
          why,
          f.degraded ?? `its topology could not be read: ${why}`,
        ),
      );
    }
  }
  for (const u of listing.unreachable)
    fleets.push(unreachableFleet(u.name, u.reason, u.degraded));
  return { fleets };
}

function describe(f: TopologyFleet): string[] {
  const lines = [
    `${f.name}${f.degraded !== undefined ? `  DEGRADED: ${f.degraded}` : f.reachable ? "" : `  NOT REACHABLE: ${f.reason ?? "no answer"}`}`,
  ];
  if (f.reachable && f.orchestrator)
    lines.push(
      `  orchestrator ${f.orchestrator.name ?? f.orchestrator.address}  ${f.orchestrator.state}  (the top of the chain of command)`,
    );
  if (f.reachable)
    lines.push(
      f.first_mate
        ? `  first mate ${f.first_mate.name ?? f.first_mate.address}  ${f.first_mate.state}`
        : f.first_mate === null
          ? "  first mate: none running"
          : "  first mate: not reported (that fleet's fleetctl is older)",
    );
  const row = (a: TopologyAgent, indent: string) =>
    `${indent}${a.rank} ${a.name ?? a.address}${a.lieutenant ? ` (lieutenant ${a.lieutenant})` : ""}  ${a.state}`;
  for (const d of f.spacedocks) {
    lines.push(`  spacedock ${d.name}${d.exists ? "" : " (missing)"}`);
    for (const a of d.admirals ?? [])
      lines.push(
        `    admiral ${a.name ?? a.address}${a.planet ? ` (Planet ${a.planet})` : ""}  ${a.state}`,
      );
    for (const a of d.commodores ?? [])
      lines.push(
        `      commodore ${a.name ?? a.address}${a.station ? ` (Space Station ${a.station})` : ""}  ${a.state}`,
      );
    for (const s of d.ships) {
      const v = s.verification
        ? `  verify:${s.verification.mark} (windows:${s.verification.windows} macos:${s.verification.macos})`
        : "";
      lines.push(`    ship ${s.id}${s.status ? ` [${s.status}]` : ""}${v}`);
      if (s.captain) lines.push(row(s.captain, "      "));
      for (const a of [...s.commanders, ...s.fighters])
        lines.push(row(a, "      "));
    }
    for (const a of d.loose) lines.push(row(a, "    "));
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
