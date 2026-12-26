// The live store with a backup (task P27.SS1.SH2.T2): how it is set up, who is in charge now, what a feed checks before it
// counts a write, and the copy that the machine in standby keeps. The loop that uses these is src/livestore-keeper.ts;
// the rules of a vote are in src/services-backup.ts.
//
// What the two stores say of this is in a bucket of its own, `charge`, which no page reads:
//   _.term             who is in charge, since when and why; also how the backup is set up, for a machine without a list
//   _.lease            { n, ok }: the number the holder gives out, and the highest one a majority answered
//   _.released         { term }: the holder gave this term up, and nothing was written after that
//   _.copy             in the standby store: what it was copied from, and how far
//   <machine>.vote     the voter's answer to a number
//   <machine>.back     the primary has everything and asks for control
//   <machine>.cursor   how far that machine's feed has fed this store
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  chargePath,
  type JoinRecord,
  readCharge,
  readJoin,
} from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import {
  ensureBucket,
  ensureLogStream,
  exactSeq,
  kvDelete,
  kvGet,
  kvPut,
  LOG_STREAM,
  logAppend,
  type NatsConn,
  purgeSubject,
  type StreamState,
  streamStates,
  streamSubjects,
} from "./livestore-nats.ts";
import {
  type ActiveRecord,
  FEWEST_VOTERS,
  type StoreAddress,
  usableMsOf,
} from "./services-backup.ts";
import { fleetNameOf, readList, writeList } from "./services-store.ts";
import { steadyMs } from "./steady-clock.ts";
import { writeJson } from "./watch-outage.ts";

export const LIVE_STORE = "live-store";
export const CHARGE_BUCKET = "charge";
export const TERM_KEY = "_.term";
export const LEASE_KEY = "_.lease";
export const RELEASED_KEY = "_.released";
export const COPY_KEY = "_.copy";

// ------------------------------------------------------------ how it is set up

/** The live store's backup as every machine reads it. Machines are named as the store names them. */
export interface BackupSetup {
  primary: string;
  backup: string;
  voters: string[];
  leaseMs: number;
  stores: Record<string, StoreAddress>;
}

/** The backup in the services list, or null: no list, no backup, or too few voters for a majority to outlive a loss. */
export function backupSetup(fleetHome: string): BackupSetup | null {
  let list: ReturnType<typeof readList>;
  try {
    list = readList(fleetHome);
  } catch {
    return null; // half written or damaged: read again at the next look
  }
  const def = list?.services.find((s) => s.name === LIVE_STORE);
  if (!def?.backup || !def.voting || !def.host) return null;
  const token = (n: string) => nameToken(fleetNameOf(n, list?.machines));
  const voters = [...new Set(def.voting.voters.map(token))].sort();
  const primary = token(def.host);
  const backup = token(def.backup);
  const stores = Object.fromEntries(
    Object.entries(def.voting.stores).map(([n, a]) => [token(n), a]),
  );
  if (
    voters.length < FEWEST_VOTERS ||
    !voters.includes(primary) ||
    !voters.includes(backup) ||
    !stores[primary] ||
    !stores[backup]
  )
    return null;
  return { primary, backup, voters, leaseMs: def.voting.lease_ms, stores };
}

/** Whether this machine's list has the live store, and no backup for it. */
export function backupTaken(fleetHome: string): boolean {
  try {
    const row = readList(fleetHome)?.services.find(
      (s) => s.name === LIVE_STORE,
    );
    return row !== undefined && !row.backup;
  } catch {
    return false;
  }
}

/** The setup from this machine's list, else as the store itself told it (a Linux container has no list). */
export const knownSetup = (fleetHome: string): BackupSetup | null =>
  backupSetup(fleetHome) ?? readCharge(fleetHome)?.setup ?? null;

/** What the services list says of who is in charge. */
export function listedActive(fleetHome: string): ActiveRecord | undefined {
  try {
    return readList(fleetHome)?.services.find((s) => s.name === LIVE_STORE)
      ?.active;
  } catch {
    return undefined;
  }
}

/** Put who is in charge into this machine's list, for the Services page. An older term never replaces a newer one. */
export function listActive(fleetHome: string, a: ActiveRecord): void {
  const list = readList(fleetHome);
  if (list === undefined) return;
  // The list names machines as the fleet does; the store's names are those as one key token.
  const def = list.services.find((s) => s.name === LIVE_STORE);
  const holder =
    [def?.host, def?.backup, ...(def?.voting?.voters ?? [])].find(
      (n) => n && nameToken(fleetNameOf(n, list.machines)) === a.holder,
    ) ?? a.holder;
  const had = def?.active;
  if (!def?.backup || (had && had.term >= a.term)) return;
  writeList(fleetHome, {
    ...list,
    services: list.services.map((s) =>
      s.name === LIVE_STORE ? { ...s, active: { ...a, holder } } : s,
    ),
  });
}

// ------------------------------------------------------------ who is in charge now, on this machine's disk

/** Where `machine`'s store is for this one: the join's own address for the primary (a container has its own way to it). */
export function storeAddress(
  setup: BackupSetup,
  joined: JoinRecord,
  machine: string,
): StoreAddress {
  if (machine === setup.primary && machine !== joined.machine) return joined;
  return setup.stores[machine] ?? joined;
}

/** Tell this machine's feed and windows. Written only when it says something new. */
export function noteCharge(
  fleetHome: string,
  c: NonNullable<ReturnType<typeof readCharge>>,
): void {
  if (JSON.stringify(readCharge(fleetHome)) === JSON.stringify(c)) return;
  writeJson(join(fleetHome, "live-store"), "charge.json", c);
}

/** The backup was taken away: this machine uses the store it joined again. */
export function forgetCharge(fleetHome: string): void {
  if (existsSync(chargePath(fleetHome)))
    rmSync(chargePath(fleetHome), { force: true });
}

// ------------------------------------------------------------ what a store says

export interface StoreTerm extends ActiveRecord {
  setup: BackupSetup;
}

async function readKey<T>(c: NatsConn, key: string): Promise<T | null> {
  const got = await kvGet(c, CHARGE_BUCKET, key);
  if (got === null) return null;
  try {
    const v = JSON.parse(got.value) as T;
    return v !== null && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}
const putKey = (c: NatsConn, key: string, v: unknown) =>
  kvPut(c, CHARGE_BUCKET, key, JSON.stringify(v));

export { putKey as putCharge, readKey as readChargeKey };

export async function readStoreTerm(c: NatsConn): Promise<StoreTerm | null> {
  const t = await readKey<StoreTerm>(c, TERM_KEY);
  return t !== null &&
    Number.isInteger(t.term) &&
    typeof t.holder === "string" &&
    typeof t.setup === "object"
    ? t
    : null;
}

export async function writeStoreTerm(c: NatsConn, t: StoreTerm): Promise<void> {
  await ensureBucket(c, CHARGE_BUCKET);
  await putKey(c, TERM_KEY, t);
}

/** Why a store may not be read or written, or null. `known`: the highest term this machine knows. */
export function staleStore(t: StoreTerm | null, known: number): string | null {
  const term = t?.term ?? 0;
  return term < known
    ? `this store has term ${term}, but ${known} is in charge: not used`
    : null;
}

export interface Lease {
  n: number;
  ok: number;
  /** Written before `_.term` when a machine takes over, so a reader never takes an old term for the one that runs. */
  term: number;
}

/**
 * Whether the store a feed is connected to is still in charge, seen from this machine (its own steady clock).
 *
 * The holder counts a number up and says which one a majority answered (`ok`). A feed that last saw a lower number at a
 * moment t knows that the answered one was given out after t, so the voters' promises run at least until t plus the
 * lease. A store that was frozen, or whose machine slept, shows no new number, and nothing written to it counts.
 */
export class LeaseFence {
  private readonly seen: { at: number; n: number }[] = [];
  private until = Number.NEGATIVE_INFINITY;
  private looked = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly read: () => Promise<Lease | null>,
    private readonly leaseMs: number,
    private readonly term: number,
    private readonly now: () => number = steadyMs,
  ) {}

  private async look(): Promise<void> {
    const at = this.now();
    const l = await this.read();
    this.looked = at;
    if (l === null || l.term !== this.term) return;
    const before = this.seen.filter((s) => s.n < l.ok).at(-1);
    if (before !== undefined)
      this.until = Math.max(this.until, before.at + usableMsOf(this.leaseMs));
    if (this.seen.at(-1)?.n === l.n)
      (this.seen.at(-1) as { at: number }).at = at;
    else this.seen.push({ at, n: l.n });
    if (this.seen.length > 50) this.seen.shift();
  }

  valid(): boolean {
    return this.now() < this.until;
  }

  /** Throws unless the store is known to be in charge at this moment. */
  async check(): Promise<void> {
    if (this.now() - this.looked >= Math.min(1000, this.leaseMs / 10))
      await this.look();
    if (!this.valid())
      throw new Error(
        "the live store was not confirmed to be in charge; what was sent is sent again",
      );
  }

  /** Wait for the first confirmation on a new connection. */
  async ready(): Promise<void> {
    const end = this.now() + this.leaseMs;
    for (;;) {
      await this.look();
      if (this.valid()) return;
      if (this.now() > end) return this.check();
      await Bun.sleep(200);
    }
  }
}

// ------------------------------------------------------------ the copy

interface CopyRecord {
  from: string;
  term: number;
  /** By stream: which one it was (its birth), and the last sequence copied. */
  streams: Record<string, { created: string; seq: number }>;
  /** Every stream was copied whole once. */
  complete: boolean;
}

/** Requests in flight at once. */
const PARALLEL = 64;
/** A longer gap than this is copied as a whole stream. */
const LONG_GAP = 5_000;

async function inChunks<T>(
  items: T[],
  f: (part: T[]) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += PARALLEL)
    await f(items.slice(i, i + PARALLEL));
}

const isCopied = (s: StreamState) =>
  s.name === LOG_STREAM ||
  (s.name.startsWith("KV_") && s.name !== `KV_${CHARGE_BUCKET}`);

/** One KV key or log line put into the copy, by the subject it has in the source. */
async function putSubject(
  to: NatsConn,
  subject: string,
  value: string | null,
): Promise<void> {
  if (subject.startsWith("log.")) {
    if (value !== null) await logAppend(to, subject.slice(4), value);
    return;
  }
  const [, bucket = "", ...key] = subject.split(".");
  if (value === null) await kvDelete(to, bucket, key.join("."));
  else await kvPut(to, bucket, key.join("."), value);
}

/** Every stream's messages after `after`, in order. */
async function copyAfter(
  from: NatsConn,
  to: NatsConn,
  s: StreamState,
  after: number,
): Promise<number> {
  let n = 0;
  const seqs = Array.from(
    { length: Math.max(0, s.lastSeq - after) },
    (_, i) => after + 1 + i,
  );
  await inChunks(seqs, async (part) => {
    const got = await Promise.all(part.map((q) => exactSeq(from, s.name, q)));
    // Sent in their order over one connection, so the log keeps its order.
    await Promise.all(
      got
        .filter((m) => m !== null)
        .map((m) => {
          n++;
          return putSubject(to, m.subject, m.deleted ? null : m.value);
        }),
    );
  });
  return n;
}

/** A whole stream: what differs is put, and what the source no longer has is removed. */
async function copyWhole(
  from: NatsConn,
  to: NatsConn,
  s: StreamState,
): Promise<number> {
  const isLog = s.name === LOG_STREAM;
  const bucket = s.name.slice("KV_".length);
  if (isLog) await ensureLogStream(to);
  else await ensureBucket(to, bucket);
  const filter = isLog ? "log.>" : `$KV.${bucket}.>`;
  const has = new Set(await streamSubjects(to, s.name, filter));
  const theirs = await streamSubjects(from, s.name, filter);
  const gone = new Set(theirs);
  let n = 0;
  await inChunks(
    [...has].filter((x) => !gone.has(x)),
    async (part) => {
      await Promise.all(
        part.map((x) =>
          isLog ? purgeSubject(to, s.name, x) : putSubject(to, x, null),
        ),
      );
      n += part.length;
    },
  );
  if (isLog) {
    const seqs = Array.from(
      { length: s.lastSeq - s.firstSeq + 1 },
      (_, i) => s.firstSeq + i,
    );
    await inChunks(s.lastSeq === 0 ? [] : seqs, async (part) => {
      const got = await Promise.all(part.map((q) => exactSeq(from, s.name, q)));
      await Promise.all(
        got
          .filter((m) => m !== null && !has.has(m.subject))
          .map((m) => {
            n++;
            return putSubject(to, m?.subject as string, m?.value as string);
          }),
      );
    });
    return n;
  }
  await inChunks(theirs, async (part) => {
    await Promise.all(
      part.map(async (subject) => {
        const key = subject.slice(`$KV.${bucket}.`.length);
        const [a, b] = await Promise.all([
          kvGet(from, bucket, key),
          has.has(subject) ? kvGet(to, bucket, key) : null,
        ]);
        if ((a?.value ?? null) === (b?.value ?? null)) return;
        n++;
        await putSubject(to, subject, a?.value ?? null);
      }),
    );
  });
  return n;
}

/**
 * One round of the copy from the store in charge (`from`, at `term` of `holder`) into this machine's own. It goes on
 * from what the last round wrote down; another holder, another term or another stream starts it anew. Says how many
 * messages it brought, and whether every stream was copied whole.
 */
export async function copyRound(
  from: NatsConn,
  to: NatsConn,
  holder: string,
  term: number,
): Promise<{ moved: number; complete: boolean }> {
  await ensureBucket(to, CHARGE_BUCKET);
  const was = await readKey<CopyRecord>(to, COPY_KEY);
  const same = was !== null && was.from === holder && was.term === term;
  const rec: CopyRecord = same
    ? was
    : { from: holder, term, streams: {}, complete: false };
  // The feeds' positions before the data they speak of, and written after it: a copy never claims more than it holds.
  const cursors = new Map<string, string>();
  const prefix = `$KV.${CHARGE_BUCKET}.`;
  for (const x of await streamSubjects(
    from,
    `KV_${CHARGE_BUCKET}`,
    `${prefix}*.cursor`,
  )) {
    const got = await kvGet(from, CHARGE_BUCKET, x.slice(prefix.length));
    if (got !== null) cursors.set(x.slice(prefix.length), got.value);
  }
  let moved = 0;
  for (const s of (await streamStates(from)).filter(isCopied)) {
    const at = rec.streams[s.name];
    if (
      at === undefined ||
      at.created !== s.created ||
      at.seq > s.lastSeq ||
      s.lastSeq - at.seq > LONG_GAP
    )
      moved += await copyWhole(from, to, s);
    else if (at.seq < s.lastSeq) moved += await copyAfter(from, to, s, at.seq);
    else continue;
    rec.streams[s.name] = { created: s.created, seq: s.lastSeq };
    if (!rec.complete) await putKey(to, COPY_KEY, rec);
  }
  let news = moved > 0 || !rec.complete;
  for (const [key, value] of cursors) {
    if ((await kvGet(to, CHARGE_BUCKET, key))?.value === value) continue;
    await kvPut(to, CHARGE_BUCKET, key, value);
    news = true;
  }
  rec.complete = true;
  if (news) await putKey(to, COPY_KEY, rec);
  return { moved, complete: true };
}

export const readCopy = (own: NatsConn) => readKey<CopyRecord>(own, COPY_KEY);

/** Where this machine's store is, or null when it has not joined one. */
export function joinedSetup(
  fleetHome: string,
): { joined: JoinRecord; setup: BackupSetup } | null {
  const joined = readJoin(fleetHome);
  const setup = joined === null ? null : knownSetup(fleetHome);
  return joined === null || setup === null ? null : { joined, setup };
}
