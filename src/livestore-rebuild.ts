// fleetctl livestore rebuild (P26.SS2.SH1.T3, ADR 0010): fill the store again from the records.
//
// The ledgers and plans are the record; the store is a copy that can be thrown away. The rebuild works out every
// key this machine's records make (the same functions the watcher's feed calls, applied to every record from the
// first), reads what the store holds under this machine's name, puts each key whose value differs, deletes each
// key no record backs, and appends each Ship's Log line the store lacks. Run twice in a row, the second run
// changes nothing.
//
// What the records do not make is left alone: the machine's own state (`fleet`), session usage
// (`<machine>._.sessions.*`), the spend reads (`<machine>._.panel`, `history`, `usage`, `waste` and their
// `.part.<i>` keys), suggested options (`*.suggest.*`), assimilations, and an agent's live status as the watcher
// saw it (kept inside the agent's value; an agent key with only a live status is kept). The bugs of a project whose
// bugs or plan cannot be read stay as they are too.
//
// Each spacedock's summary (livestore-summary.ts) is made again from the values as they are after that.
//
// When it is done the feed's kept positions and plan hashes are set to what the rebuild read, so the feed sends
// nothing twice and resends anything it put after the rebuild read a ledger.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listSpacedocks } from "./fleet-home.ts";
import { landingRows } from "./land.ts";
import { type LedgerRecord, ledgerPath, parseLedgerLine } from "./ledger.ts";
import {
  LEASE_KEY,
  type Lease,
  LeaseFence,
  readChargeKey,
  readStoreTerm,
  staleStore,
} from "./livestore-backup.ts";
import {
  bugUnread,
  bugValues,
  type Hashes,
  PLAN_HASHES_FILE,
  POSITIONS_FILE,
  type Positions,
  planHashes,
  readJson,
  writeJson,
} from "./livestore-feed.ts";
import {
  type Connect,
  feedUser,
  readCharge,
  SECRET_FEED,
  storeNow,
  tcpUrl,
} from "./livestore-health.ts";
import {
  applyChange,
  BUCKETS,
  type Bucket,
  dockPassChanges,
  type LogLine,
  nameToken,
  recordChanges,
} from "./livestore-keys.ts";
import {
  connectNats,
  ensureBucket,
  ensureLogStream,
  kvDelete,
  kvGet,
  kvPut,
  LOG_STREAM,
  logAppend,
  type NatsConn,
  streamSubjects,
} from "./livestore-nats.ts";
import { SUMMARY_ID, Summaries } from "./livestore-summary.ts";
import { storeDir } from "./livestore-users.ts";
import { planPath } from "./plan-store.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";
import { planCommentCounts } from "./task-comments.ts";

/** The buckets whose keys under this machine's name the records make, and so the rebuild owns. */
export const REBUILT_BUCKETS: Bucket[] = [
  "agents",
  "decisions",
  "tasks",
  "spacedocks",
  "spend",
  "bugs",
];

/** Requests in flight at once. */
const PARALLEL = 64;

export interface RebuildOptions {
  fleetHome: string;
  /** Read and compare only: nothing is written to the store or the feed's files. */
  dryRun?: boolean;
  /** Test seams; the defaults are the real machine. */
  connect?: Connect;
  secrets?: SecretOptions;
  spacedocks?: () => { name: string; path: string }[];
}

export interface RebuildResult {
  machine: string;
  spacedocks: number;
  records: number;
  plans: number;
  /** Keys put, deleted and log lines appended (or that would be, in a dry run). */
  put: number;
  deleted: number;
  logAdded: number;
  /** put + deleted + logAdded. */
  changed: number;
  /** Keys this machine holds per rebuilt bucket afterwards (the log as `log`). */
  held: Record<string, number>;
  /** Log lines in the store under this machine's name that no record backs (the stream drops old lines itself). */
  logUnbacked: number;
  dryRun: boolean;
}

/** What this machine's records say the store should hold. */
export interface Desired {
  values: Map<string, unknown>;
  log: Map<string, LogLine>;
  /** Each ledger and the bytes of it read (whole lines). */
  offsets: Positions;
  /** Each plan read: its write time and the feed's hashes of what it puts. */
  plans: Hashes;
  records: number;
  /** The projects whose bugs could not be read. */
  bugsUnread: string[];
}

/** Read a ledger's whole lines as they are now; returns the records and the bytes read. */
function readLedgerNow(file: string): { records: LedgerRecord[]; end: number } {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return { records: [], end: 0 };
  }
  const end = buf.lastIndexOf(0x0a) + 1;
  const records: LedgerRecord[] = [];
  for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
    if (line.trim() === "") continue;
    const r = parseLedgerLine(line);
    if (r.ok) records.push(r.record);
  }
  return { records, end };
}

/** Every key the records of `docks` make for `machine`, in the order the feed would have put them. */
export function desiredState(
  machine: string,
  docks: { name: string; path: string }[],
): Desired {
  const values = new Map<string, unknown>();
  const log = new Map<string, LogLine>();
  const offsets: Positions = {};
  const plans: Hashes = {};
  let records = 0;
  for (const s of docks) {
    const w = { machine, spacedock: nameToken(s.name) };
    const ledger = ledgerPath(s.path);
    const got = readLedgerNow(ledger);
    if (existsSync(ledger)) offsets[ledger] = got.end;
    records += got.records.length;
    // Each record sees the keys the ones before it made, in this spacedock and the ones listed before it.
    const cur = (b: Bucket, k: string) => values.get(`${b}/${k}`);
    for (const r of got.records)
      for (const c of recordChanges(w, r, cur))
        if (c.op === "append") log.set(`log.${c.key}`, c.value);
        else applyChange(values, [], c);

    let planAt: number | undefined;
    const pf = planPath(s.path);
    try {
      if (existsSync(pf)) {
        planAt = statSync(pf).mtimeMs;
        const plan = JSON.parse(readFileSync(pf, "utf8")) as unknown;
        const h = planHashes(
          w,
          plan,
          planCommentCounts(s.path, plan, got.records),
        );
        for (const c of h.changes) applyChange(values, [], c);
        plans[pf] = { mtimeMs: planAt, keys: h.keys };
      }
    } catch {
      // a plan that cannot be read makes no keys; the feed reads it again when it changes
    }
    for (const c of dockPassChanges(w, {
      name: s.name,
      path: s.path,
      ...(planAt !== undefined ? { planAt } : {}),
      landing: landingRows(s.path),
    }))
      applyChange(values, [], c);
  }
  const bugs = bugValues(machine, docks);
  for (const [key, v] of bugs.values) values.set(`bugs/${key}`, v);
  return { values, log, offsets, plans, records, bugsUnread: bugs.unread };
}

/** JSON with keys in order, so two values that differ only in key order compare equal. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : x,
  );
}

/** Keys under this machine's name that the records do not make: never deleted by the rebuild. */
function notOurs(machine: string, bucket: Bucket, key: string): boolean {
  if (bucket === "spend" && key.startsWith(`${machine}._.sessions.`))
    return true;
  // The watcher's spend reads (spendReadChanges), whole or as `<key>.part.<i>`: no record makes them.
  if (
    bucket === "spend" &&
    key.startsWith(`${machine}._.`) &&
    /^(panel|history|usage|waste)(\.part\.\d+)?$/.test(
      key.slice(`${machine}._.`.length),
    )
  )
    return true;
  if (bucket === "decisions" && /^[^.]+\.[^.]+\.suggest\./.test(key))
    return true;
  return false;
}

async function inParallel<T>(
  items: T[],
  f: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += PARALLEL)
    await Promise.all(items.slice(i, i + PARALLEL).map(f));
}

/** Rebuild this machine's keys from its records. Throws a plain sentence when it cannot. */
export async function rebuild(o: RebuildOptions): Promise<RebuildResult> {
  const joined = storeNow(o.fleetHome);
  if (joined === null)
    throw new Error(
      "this machine has not joined the live store (fleetctl livestore join)",
    );
  const machine = nameToken(joined.machine);
  const docks = (
    o.spacedocks ?? (() => listSpacedocks({ fleetHome: o.fleetHome }))
  )();
  const want = desiredState(machine, docks);
  const dryRun = o.dryRun === true;

  const pass = await readSecret(SECRET_FEED, o.secrets ?? {});
  const c: NatsConn = await (o.connect ?? connectNats)(tcpUrl(joined), {
    user: feedUser(joined.machine),
    pass,
  });
  try {
    // Task P27.SS1.SH2.T2: never into a store that is not in charge any more.
    const charge = readCharge(o.fleetHome);
    const t = charge === null ? null : await readStoreTerm(c);
    const stale = charge === null ? null : staleStore(t, charge.term);
    if (stale !== null) throw new Error(stale);
    const fence =
      t === null
        ? undefined
        : new LeaseFence(
            () => readChargeKey<Lease>(c, LEASE_KEY),
            t.setup.leaseMs,
            t.term,
          );
    await fence?.ready();
    if (!dryRun) {
      for (const b of BUCKETS) if (b !== "log") await ensureBucket(c, b);
      await ensureLogStream(c);
    }

    // What the store holds under this machine's name.
    const have = new Map<string, unknown>();
    for (const b of REBUILT_BUCKETS) {
      const prefix = `$KV.${b}.`;
      const subjects = await streamSubjects(
        c,
        `KV_${b}`,
        `${prefix}${machine}.>`,
      );
      await inParallel(subjects, async (s) => {
        const key = s.slice(prefix.length);
        const got = await kvGet(c, b, key);
        if (got === null) return; // a deleted key's marker
        let v: unknown;
        try {
          v = JSON.parse(got.value);
        } catch {
          v = got.value;
        }
        have.set(`${b}/${key}`, v);
      });
    }
    const logHave = new Set(
      await streamSubjects(c, LOG_STREAM, `log.${machine}.>`),
    );

    // What to put and delete.
    const puts: { bucket: Bucket; key: string; value: unknown }[] = [];
    const dels: { bucket: Bucket; key: string }[] = [];
    const held: Record<string, number> = {};
    for (const b of REBUILT_BUCKETS) held[b] = 0;
    for (const [id, v0] of want.values) {
      const at = id.indexOf("/");
      const bucket = id.slice(0, at) as Bucket;
      const key = id.slice(at + 1);
      if (!REBUILT_BUCKETS.includes(bucket)) continue;
      let v = v0;
      const was = have.get(id) as Record<string, unknown> | undefined;
      // An agent's live status is the watcher's, not the records': keep it, its terminal and its later time.
      if (bucket === "agents" && was && typeof was === "object" && was.live) {
        const mine = v0 as Record<string, unknown>;
        const merged: Record<string, unknown> = { ...mine, live: was.live };
        if (was.terminal !== undefined && mine.terminal === undefined)
          merged.terminal = was.terminal;
        if (String(was.at ?? "") > String(mine.at ?? "")) merged.at = was.at;
        v = merged;
      }
      held[bucket] = (held[bucket] ?? 0) + 1;
      if (!have.has(id) || canon(have.get(id)) !== canon(v))
        puts.push({ bucket, key, value: v });
    }
    for (const [id, v] of have) {
      if (want.values.has(id)) continue;
      const at = id.indexOf("/");
      const bucket = id.slice(0, at) as Bucket;
      const key = id.slice(at + 1);
      if (bucket === "spacedocks" && key.endsWith(`.${SUMMARY_ID}`)) continue; // below
      const watcherOnly =
        bucket === "agents" &&
        v !== null &&
        typeof v === "object" &&
        (v as { live?: unknown }).live !== undefined;
      const unread = bucket === "bugs" && bugUnread(key, want.bugsUnread);
      if (notOurs(machine, bucket, key) || watcherOnly || unread) {
        held[bucket] = (held[bucket] ?? 0) + 1;
        continue;
      }
      dels.push({ bucket, key });
    }
    // The summaries of what the store holds once those are in, as the watcher works them out from what it puts.
    const summaries = new Summaries();
    const after = new Map(have);
    for (const p of puts) after.set(`${p.bucket}/${p.key}`, p.value);
    for (const d of dels) after.delete(`${d.bucket}/${d.key}`);
    for (const [id, v] of after) {
      const at = id.indexOf("/");
      summaries.note(id.slice(0, at), id.slice(at + 1), v);
    }
    const summed = new Set<string>();
    for (const ch of summaries.changes()) {
      if (ch.op !== "put") continue;
      const id = `${ch.bucket}/${ch.key}`;
      summed.add(id);
      held[ch.bucket] = (held[ch.bucket] ?? 0) + 1;
      if (canon(have.get(id)) !== canon(ch.value))
        puts.push({ bucket: ch.bucket, key: ch.key, value: ch.value });
    }
    for (const id of have.keys())
      if (
        id.startsWith("spacedocks/") &&
        id.endsWith(`.${SUMMARY_ID}`) &&
        !summed.has(id)
      )
        dels.push({ bucket: "spacedocks", key: id.slice(11) });
    const appends = [...want.log].filter(([s]) => !logHave.has(s));
    let logUnbacked = 0;
    for (const s of logHave) if (!want.log.has(s)) logUnbacked++;
    held.log = want.log.size + logUnbacked;

    if (!dryRun) {
      await inParallel(puts, async (p) => {
        await kvPut(c, p.bucket, p.key, JSON.stringify(p.value));
      });
      await inParallel(dels, async (d) => {
        await kvDelete(c, d.bucket, d.key);
      });
      // Log lines in record order, so the stream's oldest-first cap drops the oldest.
      for (const [s, line] of appends)
        await logAppend(c, s.slice("log.".length), JSON.stringify(line));
      // The positions move only when everything put above counts.
      if (fence !== undefined) await fence.ready();
      handOver(o.fleetHome, want);
    }

    return {
      machine,
      spacedocks: docks.length,
      records: want.records,
      plans: Object.keys(want.plans).length,
      put: puts.length,
      deleted: dels.length,
      logAdded: appends.length,
      changed: puts.length + dels.length + appends.length,
      held,
      logUnbacked,
      dryRun,
    };
  } finally {
    c.close();
  }
}

/**
 * Tell the feed where the rebuild stood: each ledger's position goes no further than what the rebuild read (a
 * record the feed put after that is sent again, which changes nothing), and each plan's hashes are what the
 * rebuild put.
 */
function handOver(fleetHome: string, want: Desired): void {
  const dir = storeDir(fleetHome);
  const pf = join(dir, POSITIONS_FILE);
  const positions = readJson<Positions>(pf, {});
  for (const [ledger, end] of Object.entries(want.offsets)) {
    const kept = positions[ledger];
    positions[ledger] = kept === undefined ? end : Math.min(kept, end);
  }
  writeJson(pf, positions);
  const hf = join(dir, PLAN_HASHES_FILE);
  writeJson(hf, { ...readJson<Hashes>(hf, {}), ...want.plans });
}

/** The lines the command prints: what was read, what changed (the second line), what is held. */
export function rebuildLines(r: RebuildResult): string[] {
  const n = (x: number) => x.toLocaleString("en-US");
  const held = REBUILT_BUCKETS.map((b) => `${b} ${n(r.held[b] ?? 0)}`).join(
    ", ",
  );
  return [
    `live store: ${r.dryRun ? "compared" : "rebuilt"} ${r.machine} from ${n(r.spacedocks)} spacedock${r.spacedocks === 1 ? "" : "s"} (${n(r.records)} records, ${n(r.plans)} plan${r.plans === 1 ? "" : "s"})`,
    `${r.dryRun ? "dry run: " : ""}${n(r.changed)} keys ${r.dryRun ? "would change" : "changed"} (${n(r.put)} put, ${n(r.deleted)} deleted, ${n(r.logAdded)} log lines added)`,
    `keys held: ${held}, log ${n(r.held.log ?? 0)}${r.logUnbacked > 0 ? ` (${n(r.logUnbacked)} log lines no record backs, left for the stream to drop)` : ""}`,
  ];
}
