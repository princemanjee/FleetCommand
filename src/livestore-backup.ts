// Live store backup helpers (task P27.SS1.SH2.T2):
// - Store term fencing: every store carries `_.term`; no feed or window reads/writes a store with a lower term.
// - Replay position on the backup: each machine replays from the position the BACKUP's copy holds for it.
// - Snapshot and delta copy between two NATS JetStream KV buckets (running copy, catch-up, and quiesced hand-back).
// - Tailscale-only listen address check for the backup store (mirrors the primary rule in ADR 0012).
// - Disk-only active holder lookup so a window never spawns a program for each read.
import { FLEET_BUCKET, readJoin } from "./livestore-health.ts";
import {
  ensureBucket,
  kvDelete,
  kvGet,
  kvGetSeq,
  kvLastSeq,
  kvPut,
  type NatsConn,
  streamSubjects,
} from "./livestore-nats.ts";
import type { ActiveRecord } from "./services-backup.ts";
import { fleetNameOf, readList } from "./services-store.ts";

/** Key in `FLEET_BUCKET` holding the store's current fenced term record. */
export const STORE_TERM_KEY = "_.term";

export interface StoreTermRecord {
  term: number;
  holder: string;
  since_ms: number;
  reason: string;
}

export interface SyncCounts {
  copied: number;
  deleted: number;
  watermarkSeq: number;
}

export interface ActiveLiveStore {
  holder: string | null;
  role: "primary" | "backup" | null;
  term: number;
  reason: string;
  backup: string | null;
  /** Host address to connect to when known from `join.json` or a machine host map. */
  host: string | null;
  tcpPort: number | null;
  wsPort: number | null;
}

/** Per-machine replay cursor key stored inside the live store so the backup copy carries it. */
export function cursorKeyFor(machine: string): string {
  return `${machine}._.cursor`;
}

/** Read the store's current term record (`_.term`), or null when the store has never been stamped. */
export async function readStoreTerm(
  conn: NatsConn,
  bucket: string = FLEET_BUCKET,
): Promise<StoreTermRecord | null> {
  const got = await kvGet(conn, bucket, STORE_TERM_KEY);
  if (!got) return null;
  try {
    const v = JSON.parse(got.value) as Partial<StoreTermRecord>;
    if (typeof v.term !== "number" || typeof v.holder !== "string") return null;
    return {
      term: v.term,
      holder: v.holder,
      since_ms: typeof v.since_ms === "number" ? v.since_ms : 0,
      reason: typeof v.reason === "string" ? v.reason : "",
    };
  } catch {
    return null;
  }
}

/** Write the store's term record into `KV_<bucket>`. */
export async function writeStoreTerm(
  conn: NatsConn,
  record: StoreTermRecord,
  bucket: string = FLEET_BUCKET,
): Promise<number> {
  await ensureBucket(conn, bucket);
  return kvPut(conn, bucket, STORE_TERM_KEY, JSON.stringify(record));
}

/**
 * Check whether a reader or writer may talk to a store carrying `storeTerm`.
 * Nobody reads or writes a store whose term is lower than the highest term it knows.
 */
export function acceptStoreTerm(
  storeTerm: StoreTermRecord | null,
  knownTerm: number,
): { ok: boolean; why: string } {
  const actual = storeTerm?.term ?? 0;
  if (actual < knownTerm) {
    return {
      ok: false,
      why: `store term ${actual} is lower than known term ${knownTerm}; refusing stale store`,
    };
  }
  return {
    ok: true,
    why: `store term ${actual} accepted (known ${knownTerm})`,
  };
}

/**
 * Determine what role a restarted store process must take. A primary that restarts while another machine holds a
 * newer (or active) term comes up in standby until it earns the term through hand-back or election.
 */
export function reconcileStartupRole(
  storeTerm: StoreTermRecord | null,
  localMachine: string,
  knownActive: ActiveRecord | undefined,
): "active" | "standby" {
  if (!knownActive) {
    return storeTerm && storeTerm.holder !== localMachine
      ? "standby"
      : "active";
  }
  if (knownActive.holder !== localMachine) return "standby";
  if ((storeTerm?.term ?? 0) < knownActive.term) return "standby";
  return "active";
}

/** Read the replay position that the BACKUP's copy holds for `machine`. */
export async function readBackupCursor(
  conn: NatsConn,
  machine: string,
  bucket: string = FLEET_BUCKET,
): Promise<string | null> {
  const got = await kvGet(conn, bucket, cursorKeyFor(machine));
  return got ? got.value : null;
}

/** Store a machine's replay position inside the store so it replicates to the backup copy. */
export async function writeBackupCursor(
  conn: NatsConn,
  machine: string,
  cursor: string,
  bucket: string = FLEET_BUCKET,
): Promise<number> {
  await ensureBucket(conn, bucket);
  return kvPut(conn, bucket, cursorKeyFor(machine), cursor);
}

/**
 * Copy the full current state of `KV_<bucket>` from `from` to `to`.
 * Skips `_.term` by default so a standby replica never accidentally inherits an active term.
 */
export async function copyKvSnapshot(
  from: NatsConn,
  to: NatsConn,
  bucket: string = FLEET_BUCKET,
  opts: { includeTerm?: boolean } = {},
): Promise<SyncCounts> {
  await ensureBucket(to, bucket);
  const watermarkSeq = await kvLastSeq(from, bucket);
  const prefix = `$KV.${bucket}.`;
  const subjects = await streamSubjects(from, `KV_${bucket}`, `${prefix}>`);
  let copied = 0;
  let deleted = 0;
  for (const subj of subjects) {
    const key = subj.startsWith(prefix) ? subj.slice(prefix.length) : subj;
    if (!opts.includeTerm && key === STORE_TERM_KEY) continue;
    const got = await kvGet(from, bucket, key);
    if (got === null) {
      await kvDelete(to, bucket, key);
      deleted++;
    } else {
      await kvPut(to, bucket, key, got.value);
      copied++;
    }
  }
  return { copied, deleted, watermarkSeq };
}

/**
 * Copy every entry added, updated, or deleted in `KV_<bucket>` strictly after `afterSeq`.
 * Skips `_.term` by default so catch-up keeps the destination in standby until explicit promotion.
 */
export async function copyKvDelta(
  from: NatsConn,
  to: NatsConn,
  afterSeq: number,
  bucket: string = FLEET_BUCKET,
  opts: { includeTerm?: boolean } = {},
): Promise<SyncCounts> {
  await ensureBucket(to, bucket);
  let cursor = Math.max(0, afterSeq);
  let copied = 0;
  let deleted = 0;
  for (;;) {
    const msg = await kvGetSeq(from, bucket, cursor + 1);
    if (!msg) break;
    cursor = msg.seq;
    if (!opts.includeTerm && msg.key === STORE_TERM_KEY) continue;
    if (msg.deleted) {
      await kvDelete(to, bucket, msg.key);
      deleted++;
    } else {
      await kvPut(to, bucket, msg.key, msg.value);
      copied++;
    }
  }
  return { copied, deleted, watermarkSeq: cursor };
}

const WILDCARD_HOSTS = new Set(["", "0.0.0.0", "::", "[::]", "*"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Format the backup store's bind address. The backup listens on its Tailscale address only, just as the primary does.
 * Tests using throwaway containers may pass `allowLoopback: true`.
 */
export function backupListenAddress(
  ip: string,
  port: number,
  opts: { allowLoopback?: boolean } = {},
): string {
  const host = ip.trim();
  if (WILDCARD_HOSTS.has(host)) {
    throw new Error(
      `backup must listen on its Tailscale address only, not "${host || "(empty)"}"`,
    );
  }
  if (!opts.allowLoopback && LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `backup must listen on its Tailscale address only, not loopback "${host}"`,
    );
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`);
  }
  return `${host}:${port}`;
}

/**
 * Resolve the active live store holder and term directly from `services.json` on disk (spawns NO subprocess).
 * Windows use this so they never start a program for each read.
 */
export function activeLiveStoreFromDisk(
  fleetHome: string,
  opts: { serviceName?: string; hosts?: Record<string, string> } = {},
): ActiveLiveStore | null {
  const list = readList(fleetHome);
  if (!list) return null;
  const name = opts.serviceName ?? "livestore";
  const def = list.services.find((s) => s.name === name);
  if (!def) return null;
  const primary = def.primary ?? def.host ?? null;
  const primaryName = primary ? fleetNameOf(primary, list.machines) : null;
  const backupName = def.backup ? fleetNameOf(def.backup, list.machines) : null;
  const rawHolder = def.active?.holder ?? primaryName;
  const holder = rawHolder ? fleetNameOf(rawHolder, list.machines) : null;
  const role: "primary" | "backup" | null =
    holder === null
      ? null
      : holder === primaryName
        ? "primary"
        : holder === backupName
          ? "backup"
          : null;
  const join = readJoin(fleetHome);
  const host =
    (holder ? opts.hosts?.[holder] : undefined) ?? (join ? join.host : null);
  return {
    holder,
    role,
    term: def.active?.term ?? 0,
    reason:
      def.active?.reason ??
      (holder ? `${holder} (primary) in charge` : "not set up yet"),
    backup: backupName,
    host,
    tcpPort: join?.tcpPort ?? null,
    wsPort: join?.wsPort ?? null,
  };
}
