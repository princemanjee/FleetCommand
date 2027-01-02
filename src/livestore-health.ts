// What this machine knows about its place in the live store (P26.SS1.SH1.T3): whether it joined, whether the
// store answers it, and how far behind its feed is. `fleetctl doctor` prints one line from it and
// `fleetctl status --json` carries it as `livestore`.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BackupSetup } from "./livestore-backup.ts";
import {
  connectNats,
  kvGet,
  type NatsAuth,
  type NatsConn,
} from "./livestore-nats.ts";
import { readGrants, storeDir } from "./livestore-users.ts";
import { reachStore, type StoreReachDeps } from "./second-address.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const SECRET_FEED = "livestore-feed";
export const SECRET_WINDOW = "livestore-window";
/**
 * On the two machines of a store with a backup only. Each has a name of its own: the fleet shares its secrets, and of two
 * values under one name it keeps the newest on every machine (src/secret-sync.ts).
 */
export const keeperSecret = (machine: string): string =>
  `livestore-keeper-${machine}`;
export const JOIN_FILE = "join.json";
export const TCP_PORT = 4222;
export const WS_PORT = 8080;
/** The bucket holding each machine's own state; join writes `<machine>._.joined` here. */
export const FLEET_BUCKET = "fleet";

/** What `join` records on its machine: where the store is and who this machine is in it. No secret. */
export interface JoinRecord {
  machine: string;
  /** The sector the grant was asked of, or `local` on the Mac itself. */
  hub: string;
  /** The Mac's Tailscale address. */
  host: string;
  tcpPort: number;
  wsPort: number;
  joinedAt: string;
}

export type Connect = (url: string, auth: NatsAuth) => Promise<NatsConn>;

export interface HealthOptions {
  fleetHome: string;
  secrets?: SecretOptions;
  connect?: Connect;
  now?: () => number;
  /** How the store's address is tried (default: a real dial and this machine's Tailscale). */
  reach?: StoreReachDeps;
  /** Names in the store to look for (task P30.SS1.SH1.T37): the ones it holds nothing of come back as `absent`. */
  members?: readonly string[];
}

export function joinPath(fleetHome: string): string {
  return join(storeDir(fleetHome), JOIN_FILE);
}

export function readJoin(fleetHome: string): JoinRecord | null {
  const p = joinPath(fleetHome);
  if (!existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, "utf8")) as Partial<JoinRecord>;
    if (typeof j.machine !== "string" || typeof j.host !== "string")
      return null;
    return {
      machine: j.machine,
      hub: String(j.hub ?? ""),
      host: j.host,
      tcpPort: Number(j.tcpPort ?? TCP_PORT),
      wsPort: Number(j.wsPort ?? WS_PORT),
      joinedAt: String(j.joinedAt ?? ""),
    };
  } catch {
    return null;
  }
}

export function writeJoin(fleetHome: string, j: JoinRecord): void {
  mkdirSync(storeDir(fleetHome), { recursive: true });
  const tmp = `${joinPath(fleetHome)}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`);
  renameSync(tmp, joinPath(fleetHome));
}

/**
 * Who is in charge of a store with a backup, as this machine last saw it (task P27.SS1.SH2.T2). Its feed and its windows
 * read this file and start no program for it. A store without a backup has none.
 */
export interface Charge {
  /** Null while no machine is known to be in charge. */
  holder: string | null;
  term: number;
  since_ms: number;
  reason: string;
  /** Where the store in charge (or the last one that was) answers this machine. */
  host: string;
  tcpPort: number;
  wsPort: number;
  /** What is not as it should be now, for the page. */
  notice: string | null;
  setup: BackupSetup;
}

export const CHARGE_FILE = "charge.json";
export const chargePath = (fleetHome: string): string =>
  join(storeDir(fleetHome), CHARGE_FILE);

export function readCharge(fleetHome: string): Charge | null {
  try {
    const c = JSON.parse(readFileSync(chargePath(fleetHome), "utf8")) as Charge;
    return typeof c.host === "string" &&
      c.host !== "" &&
      Number.isInteger(c.term) &&
      Array.isArray(c.setup?.voters)
      ? c
      : null;
  } catch {
    return null;
  }
}

/** The Tailscale address in use while the store's own (`first`) is silent (task P32.SS1.SH2.T72). */
export interface Reached {
  first: string;
  host: string;
  at_ms: number;
}
export const REACHED_FILE = "reached.json";

export function readReached(fleetHome: string): Reached | null {
  try {
    const r = JSON.parse(
      readFileSync(join(storeDir(fleetHome), REACHED_FILE), "utf8"),
    ) as Reached;
    return typeof r.first === "string" &&
      typeof r.host === "string" &&
      typeof r.at_ms === "number"
      ? r
      : null;
  } catch {
    return null;
  }
}

export function writeReached(fleetHome: string, r: Reached | null): void {
  mkdirSync(storeDir(fleetHome), { recursive: true });
  const path = join(storeDir(fleetHome), REACHED_FILE);
  refuseRealWrite(path, "the real fleet home");
  if (r === null) {
    rmSync(path, { force: true });
    return;
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(r)}\n`);
  renameSync(tmp, path);
}

/** Where `host`, an address of the store, is reached now. */
export function reachedHost(fleetHome: string, host: string): string {
  const r = readReached(fleetHome);
  return r?.first === host ? r.host : host;
}

/** The join record with the address of the store in charge now: what every sign-in to the store uses. */
export function storeNow(fleetHome: string): JoinRecord | null {
  const j = readJoin(fleetHome);
  const c = j === null ? null : readCharge(fleetHome);
  if (j === null) return null;
  const now =
    c === null
      ? j
      : { ...j, host: c.host, tcpPort: c.tcpPort, wsPort: c.wsPort };
  return { ...now, host: reachedHost(fleetHome, now.host) };
}

export function tcpUrl(j: JoinRecord): string {
  return `nats://${j.host}:${j.tcpPort}`;
}

export function wsUrl(j: JoinRecord): string {
  return `ws://${j.host}:${j.wsPort}`;
}

export function feedUser(machine: string): string {
  return `${machine}-feed`;
}

export function windowUser(machine: string): string {
  return `${machine}-window`;
}

/** Seconds from an ISO time to now, never below 0; null when the time is unreadable. */
export function secondsSince(iso: string, now: number): number | null {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : null;
}

/**
 * How far behind a machine's feed is: the age of its last own state put (`<machine>._.machine`, which its watcher
 * keeps fresh), or of its join check until the watcher feeds. Null when neither key is there.
 */
export async function lagOf(
  c: NatsConn,
  machine: string,
  now: number,
): Promise<number | null> {
  for (const key of [`${machine}._.machine`, `${machine}._.joined`]) {
    const v = await kvGet(c, FLEET_BUCKET, key);
    if (v !== null) return secondsSince(v.time, now);
  }
  return null;
}

export interface SelfHealth {
  joined: boolean;
  reachable: boolean;
  lagSeconds: number | null;
  /** Why not reachable, in plain words. */
  reason?: string;
  /** This machine's name in the store, and the names asked for that it holds nothing of. */
  machine?: string;
  absent?: string[];
  /** The members of the fleet that have not joined (src/livestore-members.ts). */
  notJoined?: string[];
}

/** This machine's own place: joined (a join record), reachable (the feed user signs in over TCP), its lag. */
export async function selfHealth(o: HealthOptions): Promise<SelfHealth> {
  // A stand-in connection is not dialled for.
  if (o.reach !== undefined || o.connect === undefined)
    await reachStore(o.fleetHome, o.reach);
  const j = storeNow(o.fleetHome);
  if (j === null) return { joined: false, reachable: false, lagSeconds: null };
  const connect = o.connect ?? connectNats;
  const now = o.now ?? Date.now;
  let c: NatsConn | undefined;
  try {
    const pass = await readSecret(SECRET_FEED, o.secrets ?? {});
    c = await connect(tcpUrl(j), { user: feedUser(j.machine), pass });
    let lag: number | null = null;
    try {
      lag = await lagOf(c, j.machine, now());
    } catch {
      /* signed in, but the lag could not be read: still reachable */
    }
    const names = o.members;
    if (names === undefined)
      return { joined: true, reachable: true, lagSeconds: lag };
    let absent: string[] | undefined;
    try {
      const at: (number | null)[] = [];
      for (const n of names) at.push(await lagOf(c, n, now()));
      absent = names.filter((_, i) => at[i] === null);
    } catch {
      /* not read: nothing is said of the others */
    }
    return {
      joined: true,
      reachable: true,
      lagSeconds: lag,
      machine: j.machine,
      ...(absent === undefined ? {} : { absent }),
    };
  } catch (e) {
    return {
      joined: true,
      reachable: false,
      lagSeconds: null,
      reason: e instanceof Error ? e.message : String(e),
      ...(o.members === undefined ? {} : { machine: j.machine }),
    };
  } finally {
    c?.close();
  }
}

/** The `live store:` line `fleetctl doctor` prints. */
export function doctorLine(h: SelfHealth): string {
  if (!h.joined)
    return "live store: not joined (run fleetctl livestore join; fleetctl works as before without it)";
  if (!h.reachable)
    return `live store: joined, NOT reachable (${h.reason ?? "no answer"})`;
  const lag = h.lagSeconds === null ? "lag unknown" : `lag ${h.lagSeconds} s`;
  return `live store: joined, reachable, ${lag}`;
}

/** The line for the members of the fleet that have not joined; none when all have. */
export function notJoinedLine(h: SelfHealth): string | undefined {
  const n = h.notJoined ?? [];
  if (n.length === 0) return undefined;
  return `live store: ${n.join(", ")} ${n.length === 1 ? "has" : "have"} not joined it (run fleetctl livestore join there); FleetView lists ${n.length === 1 ? "that machine" : "those machines"} without values`;
}

export interface LiveStoreSummary {
  up: boolean;
  machines: Record<string, { joined: boolean; lagSeconds: number | null }>;
}

/** Whether the store's monitoring port (this Mac only) answers. */
export async function monitorUp(): Promise<boolean> {
  try {
    const res = await fetch("http://127.0.0.1:8222/varz", {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface SummaryOptions extends HealthOptions {
  /** On the Mac: whether the store's monitoring port answers. */
  monitorUp?: () => Promise<boolean>;
}

/**
 * The `livestore` field of `fleetctl status --json`. On the Mac (which holds the grants) every machine that joined
 * is listed, with its lag read through this machine's own feed user; elsewhere only this machine is.
 */
export async function liveStoreSummary(
  o: SummaryOptions,
): Promise<LiveStoreSummary> {
  const grants = readGrants(o.fleetHome);
  const self = storeNow(o.fleetHome);
  const machines: LiveStoreSummary["machines"] = {};
  const connect = o.connect ?? connectNats;
  const now = o.now ?? Date.now;
  let up = false;
  let c: NatsConn | undefined;
  if (self !== null) {
    try {
      const pass = await readSecret(SECRET_FEED, o.secrets ?? {});
      c = await connect(tcpUrl(self), { user: feedUser(self.machine), pass });
      up = true;
    } catch {
      /* the store does not answer this machine */
    }
  }
  if (o.monitorUp !== undefined && !up)
    up = await o.monitorUp().catch(() => false);
  const names = new Set(grants.map((g) => g.machine));
  if (self !== null) names.add(self.machine);
  for (const name of [...names].sort()) {
    let lag: number | null = null;
    if (c !== undefined) {
      try {
        lag = await lagOf(c, name, now());
      } catch {
        lag = null;
      }
    }
    machines[name] = { joined: true, lagSeconds: lag };
  }
  c?.close();
  return { up, machines };
}
