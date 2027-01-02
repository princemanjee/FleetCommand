// The watcher's feed into the live store (P26.SS2.SH1.T2, decisions D2 and D5).
//
// Each pass the feed tails every spacedock's `.fleet/ledger/events.jsonl` from a kept position
// (`<fleet home>/live-store/positions.json`), turns the new records into the key changes
// `src/livestore-keys.ts` maps, and puts them. The position moves only after the store confirmed every put of
// the batch, so a break resends from there; a record sent twice changes nothing (puts are by key, the Ship's Log
// is one line per subject, counters carry the ids they have seen). On a change to `plan.json` it puts every
// task whose hash differs from the last put. It puts the machine's own state when it changed.
//
// A project that is no longer registered has its rows taken out of the store (task P32.SS1.SH2.T61), all but its
// spend: at the next pass, and at the start for one that left while no watcher ran. Only a list of projects that
// was read counts: one that is missing, broken or empty takes nothing out.
//
// The ledgers and plans stay the record and are only read. A machine that has not joined (`livestore join`)
// does nothing: no connection, no files.
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type Berth, listBerths } from "./berth.ts";
import { type BugView, bugsPath, readBugs, viewOf } from "./bugs.ts";
import { cachedStraysFor, readStrayCache } from "./clones.ts";
import { directorView } from "./director-set-cli.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { landingRows } from "./land.ts";
import { type LedgerRecord, ledgerPath, parseLedgerLine } from "./ledger.ts";
import {
  backupSetup,
  CHARGE_BUCKET,
  forgetCharge,
  LEASE_KEY,
  type Lease,
  LeaseFence,
  noteCharge,
  readChargeKey,
  readStoreTerm,
  type StoreTerm,
  staleStore,
  storeAddress,
} from "./livestore-backup.ts";
import {
  type Connect,
  feedUser,
  type JoinRecord,
  readCharge,
  readJoin,
  SECRET_FEED,
  storeNow,
  tcpUrl,
} from "./livestore-health.ts";
import {
  type AgentPass,
  agentPassChanges,
  BUCKETS,
  type Bucket,
  bugChanges,
  type Current,
  dockPassChanges,
  type KeyChange,
  type LogLine,
  liveKey,
  MACHINE_WIDE,
  type MachinePass,
  machineKey,
  machinePassChanges,
  nameToken,
  PUT_LIMIT,
  planChanges,
  recordChanges,
  STORE_LIMIT,
  spendReadChanges,
} from "./livestore-keys.ts";
import {
  connectNats,
  ensureBucket,
  ensureLogStream,
  kvDelete,
  kvGet,
  kvPut,
  logAppend,
  type NatsConn,
  streamSubjects,
} from "./livestore-nats.ts";
import type { SpendReads } from "./livestore-spend.ts";
import { SUMMARY_BUCKETS, Summaries } from "./livestore-summary.ts";
import { storeDir } from "./livestore-users.ts";
import { planGateOf } from "./plan-gate.ts";
import { type Plan, planPath, readPlan } from "./plan-store.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";
import { planCommentCounts, showsOnCard } from "./task-comments.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The buckets a project's rows leave with it. Its spend is history and stays, as a rebuild leaves it. */
const PROJECT_BUCKETS = [
  "spacedocks",
  "tasks",
  "agents",
  "decisions",
  "bugs",
] as const;

/** Whether the file of registered projects is there and holds a list of them. */
function registryReads(fleetHome: string): boolean {
  try {
    const file = join(getFleetHome({ fleetHome }), "spacedocks.json");
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return (
      Array.isArray(v) &&
      v.every((e) => typeof (e as { path?: unknown })?.path === "string")
    );
  } catch {
    return false;
  }
}

type BerthRow = Pick<Berth, "task" | "branch" | "path">;
/** How often a project's berths are read again (git runs for them). */
export const BERTHS_EVERY_MS = 60_000;
/**
 * The least time between two puts of the projects' summaries by a push (task P10.SS1.SH1.T225): FleetCommand's is 244 KB,
 * and a burst of writes would send it with each one.
 */
export const SUMMARY_GAP_MS = 500;
export const POSITIONS_FILE = "positions.json";
export const PLAN_HASHES_FILE = "plan-hashes.json";
/** `{ term }`: under which term of a store with a backup the kept positions were reached (task P27.SS1.SH2.T2). */
export const FED_FILE = "fed.json";
/** A plan's write time that no file has: what the store holds of it is compared key by key before it is put again. */
const COMPARE = -1;

/** How far a machine fed the store, kept in the store itself, so that a copy of it says what the copy holds. */
interface Cursor {
  /** Each ledger's position. */
  ledgers: Positions;
  /** Each plan's mark: a hash of what was put of it. */
  plans: Record<string, string>;
}

/** Records read and put in one round; a longer backlog is taken in several rounds of one pass. */
export const FEED_BATCH = 200;
/** Puts in flight at once (each is to a different key). */
const PUT_PARALLEL = 32;
/** How many stored values are read at once. */
const READ_PARALLEL = 32;

/** Where a feed puts its values: the live store over NATS, or this machine's own copy of the delta sync (src/delta-machine.ts). */
export interface FeedStore {
  /** The value a key holds, or null when it is not there. */
  get(bucket: string, key: string): Promise<unknown>;
  /** Every value of `machine` in a bucket, by key. */
  values(
    bucket: string,
    machine: string,
  ): Promise<Map<string, Record<string, unknown>>>;
  /** `body` is the value as JSON. */
  put(bucket: string, key: string, value: unknown, body: string): Promise<void>;
  delete(bucket: string, key: string): Promise<void>;
  append(key: string, line: LogLine, body: string): Promise<void>;
  /** Everything put so far is kept when this resolves; only then does the feed move its positions. */
  confirm(): Promise<void>;
  /** A store with a backup keeps the positions too; the others have no use for them. */
  mark?(cursor: string): Promise<void>;
  close(): void;
}

export interface FeedOptions {
  fleetHome: string;
  /**
   * Feed this store in place of the live store, as `machine`, with its own kept positions in `dir`. It takes values of any
   * size, so a large spend answer is put whole and not in parts.
   */
  to?: { machine: string; dir: string; open: () => Promise<FeedStore> };
  /** Test seams; the defaults are the real machine. */
  connect?: Connect;
  secrets?: SecretOptions;
  /** The feed user's password, in place of the one in the secret store. */
  password?: () => Promise<string>;
  now?: () => number;
  log?: (line: string) => void;
  spacedocks?: () => { name: string; path: string }[];
  /** A project's berths (`berth ls`), read at most every BERTHS_EVERY_MS: git runs for them. */
  berths?: (path: string) => BerthRow[];
  /** This machine's state as the watcher reads it each pass; the feed adds the watcher's own beat. */
  machinePass?: () => MachinePass;
  /** This machine's agent terminals by spacedock; null when they could not be read this pass. */
  agentPass?: () => Promise<
    { spacedock: string; agents: AgentPass[] }[] | null
  >;
  /**
   * The Spend page's dollars, shields and usage as this machine reads them (task P26.SS4.SH1.T3). Called at most every
   * `spendEveryMs`; a null answer puts nothing. Default: none.
   */
  spendPass?: () => Promise<SpendReads | null>;
  /** The least time between two spend reads, in ms. Default 60 s. */
  spendEveryMs?: number;
  /** Records per round. */
  batch?: number;
  /** First wait after a failure and the longest wait, in ms; each failure doubles the wait. */
  backoffMs?: number;
  backoffMaxMs?: number;
  /** The machine's state is put at least this often so its lag can be read. Default 5 s. */
  heartbeatMs?: number;
}

export interface FeedStatus {
  joined: boolean;
  connected: boolean;
  /** Puts confirmed since the feed started. */
  puts: number;
  failures: number;
  lastError?: string;
  /** Milliseconds from the oldest record of the last confirmed batch being written to its being confirmed. */
  lagMs: number;
}

export type Positions = Record<string, number>;
export type Hashes = Record<
  string,
  { mtimeMs: number; keys: Record<string, string> }
>;

export function readJson<T>(file: string, fallback: T): T {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as T)
      : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, v: unknown): void {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(v, null, 1));
  renameSync(tmp, file);
}

function readRange(file: string, from: number, to: number): Buffer {
  const buf = Buffer.alloc(to - from);
  const fd = openSync(file, "r");
  try {
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

const hash = (v: unknown): string =>
  createHash("sha1").update(JSON.stringify(v)).digest("hex");

const idOf = (b: string, k: string): string => `${b}/${k}`;

/**
 * The bugs of one project as `fleetctl bug list` gives them, each with the state its fix Tasks give it (task
 * P30.SS2.SH2.T2). Throws when its bugs or its plan cannot be read: without the plan every bug would look open.
 */
export function bugViews(root: string): BugView[] {
  const list = readBugs(root);
  if (list.length === 0) return [];
  const pf = planPath(root);
  const plan = existsSync(pf)
    ? (JSON.parse(readFileSync(pf, "utf8")) as Plan)
    : undefined;
  return list.map((b) => viewOf(b, plan));
}

/**
 * What the `bugs` bucket holds of a machine, by key: each bug, and `<machine>._.sent`, which says that its bugs were sent
 * and names the projects (`unread`) whose bugs could not be read. A machine without it never sent any, so a page can tell
 * "none reported" from "not sent".
 */
export function bugValues(
  machine: string,
  docks: { name: string; path: string }[],
  views: (path: string) => BugView[] = bugViews,
): { values: Map<string, unknown>; unread: string[] } {
  const values = new Map<string, unknown>();
  const unread: string[] = [];
  for (const s of docks) {
    const where = { machine, spacedock: nameToken(s.name) };
    try {
      for (const ch of bugChanges(where, [], views(s.path)))
        if (ch.op === "put" && !values.has(ch.key))
          values.set(ch.key, ch.value);
    } catch {
      unread.push(s.name);
    }
  }
  values.set(machineKey(machine, "sent"), { unread });
  return { values, unread };
}

/** Whether `key` is a bug of one of the projects that could not be read: what the store holds of it stays. */
export const bugUnread = (key: string, unread: string[]): boolean =>
  unread.some((name) => key.split(".")[1] === nameToken(name));

/** What the feed keeps of a plan it put: a hash of each key's value, by `<bucket>/<key>`. */
export function planHashes(
  where: { machine: string; spacedock: string },
  plan: unknown,
  counts?: Record<string, number>,
): { changes: KeyChange[]; keys: Record<string, string> } {
  const changes: KeyChange[] = [];
  const keys: Record<string, string> = {};
  for (const ch of planChanges(where, null, plan, counts))
    if (ch.op === "put") {
      keys[idOf(ch.bucket, ch.key)] = hash(ch.value);
      changes.push(ch);
    }
  return { changes, keys };
}

/** Coalesce a round's changes: the last put or delete of a key wins; log lines all stay. */
export function coalesce(changes: KeyChange[]): KeyChange[] {
  const last = new Map<string, KeyChange>();
  const out: KeyChange[] = [];
  for (const c of changes) {
    if (c.op === "append") out.push(c);
    else last.set(idOf(c.bucket, c.key), c);
  }
  return [...last.values(), ...out];
}

export interface Feed {
  /** One pass: send what is new. Never throws; a failure is kept and retried with a back-off. */
  pass(): Promise<void>;
  /**
   * Send only the new ledger records and plan changes, at once (task P10.SS1.SH1.T225: called when a file was written). It
   * does not wait for a pass that is asking the terminal core. Never throws; after a failure it leaves the retry to `pass`.
   * Resolves with how long until the summaries it held back may go (SUMMARY_GAP_MS), 0 when it held none back.
   */
  push(): Promise<number>;
  status(): FeedStatus;
  close(): void;
}

/**
 * Task P30.SS1.SH1.T13: the agents of `machine` that the store shows with a live status, by id (`agents/<key>`). The feed
 * reads them once after a start; `dev/t13-clear-ended-agents.ts` once, to clear what older watchers left.
 */
export async function storedLiveAgents(
  c: NatsConn,
  machine: string,
): Promise<Map<string, Record<string, unknown>>> {
  return liveOf(await storedValues(c, "agents", machine));
}

/** Those of the agents' values (by key) with a live status, by id (`agents/<key>`). */
function liveOf(
  agents: Map<string, Record<string, unknown>>,
): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const [key, v] of agents)
    if (v.live !== undefined) out.set(idOf("agents", key), v);
  return out;
}

/** Every value of `machine` in `bucket`, by key, read a few dozen at a time. */
async function storedValues(
  c: NatsConn,
  bucket: string,
  machine: string,
): Promise<Map<string, Record<string, unknown>>> {
  const prefix = `$KV.${bucket}.`;
  const subjects = await streamSubjects(
    c,
    `KV_${bucket}`,
    `${prefix}${machine}.>`,
  );
  const out = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < subjects.length; i += READ_PARALLEL)
    await Promise.all(
      subjects.slice(i, i + READ_PARALLEL).map(async (s) => {
        const key = s.slice(prefix.length);
        const got = await kvGet(c, bucket, key);
        if (got === null) return; // a deleted key's marker
        try {
          const v: unknown = JSON.parse(got.value);
          if (v && typeof v === "object")
            out.set(key, v as Record<string, unknown>);
        } catch {
          /* not a value of ours */
        }
      }),
    );
  return out;
}

/** The puts that take the live status off each stored live agent whose terminal is not in `now` (ids `agents/<key>`). */
export function endedAgentChanges(
  stored: Map<string, Record<string, unknown>>,
  now: Set<string>,
): KeyChange[] {
  const out: KeyChange[] = [];
  for (const [id, v] of stored) {
    if (now.has(id)) continue;
    const { live: _live, ...rest } = v;
    out.push({
      bucket: "agents",
      key: id.slice("agents/".length),
      op: "put",
      value: rest,
    });
  }
  return out;
}

/** The feed for this machine, or null when it has not joined the live store. */
export function createFeed(o: FeedOptions): Feed | null {
  if (o.to !== undefined) return new LiveFeed(o, null, o.to);
  const join0 = readJoin(o.fleetHome);
  if (join0 === null) return null;
  return new LiveFeed(o, join0);
}

/** The live store as a feed's store: every call resolves once the server confirmed it. */
function natsStore(c: NatsConn): FeedStore {
  return {
    get: async (bucket, key) => {
      const got = await kvGet(c, bucket, key);
      return got === null ? null : (JSON.parse(got.value) as unknown);
    },
    values: (bucket, machine) => storedValues(c, bucket, machine),
    put: async (bucket, key, _value, body) => {
      await kvPut(c, bucket, key, body);
    },
    delete: async (bucket, key) => {
      await kvDelete(c, bucket, key);
    },
    append: async (key, _line, body) => {
      await logAppend(c, key, body);
    },
    confirm: async () => {},
    close: () => c.close(),
  };
}

/**
 * A store with a backup (task P27.SS1.SH2.T2): nothing is sent, and nothing sent counts, unless the store is known to be
 * in charge. A write to one that was frozen, or lost its place meanwhile, is sent again to the one in charge.
 */
function fencedStore(
  c: NatsConn,
  fence: LeaseFence,
  machine: string,
): FeedStore {
  const s = natsStore(c);
  const open = async () => {
    if (!fence.valid()) await fence.check();
  };
  return {
    ...s,
    put: async (...a) => {
      await open();
      await s.put(...a);
    },
    delete: async (...a) => {
      await open();
      await s.delete(...a);
    },
    append: async (...a) => {
      await open();
      await s.append(...a);
    },
    confirm: () => fence.check(),
    mark: async (cursor) => {
      await kvPut(c, CHARGE_BUCKET, `${machine}.cursor`, cursor);
      await fence.check();
    },
  };
}

class LiveFeed implements Feed {
  /** The term of the store this feed is connected to; undefined for a store without a backup. */
  private term: number | undefined;
  private conn: FeedStore | undefined;
  private busy: Promise<void> | undefined;
  private failures = 0;
  private retryAt = 0;
  private lastError: string | undefined;
  private puts = 0;
  private lagMs = 0;
  private lastMachinePut = 0;
  private lastSpendRead = Number.NEGATIVE_INFINITY;
  private spendRun: Promise<void> | undefined;
  private spendLatest: SpendReads | null = null;
  /** What the store holds for the keys this feed has seen: a value, or null when the key is not there. */
  private readonly cache = new Map<string, unknown>();
  /** The agents (`agents/<key>`) the last pass put a live status on. */
  private liveAgents = new Set<string>();
  /** Whether `liveAgents` was read from the store since this feed started. */
  private liveSeeded = false;
  /** Each spacedock's summary, kept from every value put; read from the store once after each connection. */
  private summaries: Summaries;
  private summariesSeeded = false;
  /** When they were last put. */
  private summariesPut = Number.NEGATIVE_INFINITY;
  /** Values left out for being over PUT_LIMIT, by `<bucket>/<key>`: their size when last said. */
  private readonly oversize = new Map<string, number>();
  private readonly dir: string;
  private readonly machine: string;
  private readonly now: () => number;

  constructor(
    private readonly o: FeedOptions,
    private readonly joined: JoinRecord | null,
    private readonly to?: FeedOptions["to"],
  ) {
    this.dir = to?.dir ?? storeDir(o.fleetHome);
    this.machine = nameToken(to?.machine ?? joined?.machine ?? "");
    this.now = o.now ?? Date.now;
    this.summaries = new Summaries(this.now);
  }

  status(): FeedStatus {
    return {
      joined: true,
      connected: this.conn !== undefined,
      puts: this.puts,
      failures: this.failures,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
      lagMs: this.lagMs,
    };
  }

  close(): void {
    this.conn?.close();
    this.conn = undefined;
  }

  pass(): Promise<void> {
    if (this.busy !== undefined) return this.busy;
    this.followCharge();
    if (this.now() < this.retryAt) return Promise.resolve();
    this.busy = this.run().finally(() => {
      this.busy = undefined;
    });
    return this.busy;
  }

  private async run(): Promise<void> {
    if (!(await this.step((c) => this.records(c)))) return;
    // The core can take seconds to answer; a push goes on meanwhile.
    const agents =
      this.o.agentPass === undefined
        ? null
        : await this.o.agentPass().catch(() => null);
    const ok = await this.step(async (c) => {
      await this.state(c, agents);
      await this.putSummaries(c);
    });
    if (!ok) return;
    if (this.failures > 0) this.o.log?.("live store: feed is back");
    this.failures = 0;
    this.lastError = undefined;
  }

  async push(): Promise<number> {
    let left = 0;
    await this.step(async (c) => {
      await this.records(c);
      if (!this.summaries.pending()) return;
      left = Math.max(0, this.summariesPut + SUMMARY_GAP_MS - this.now());
      if (left === 0) await this.putSummaries(c);
    });
    return left;
  }

  private async records(c: FeedStore): Promise<void> {
    await this.leavers(c);
    await this.tail(c);
    await this.plans(c);
    await this.bugs(c);
  }

  // ---------------------------------------------------------------- the projects

  /**
   * This machine's registered projects. None when their list cannot be read: it is not asked for then, because
   * `listSpacedocks` would write a new list over it, and every project left out of that one would look gone.
   */
  private docks(): { name: string; path: string }[] {
    if (this.o.spacedocks !== undefined) return this.o.spacedocks();
    return registryReads(this.o.fleetHome)
      ? listSpacedocks({ fleetHome: this.o.fleetHome })
      : [];
  }

  /** The projects last seen registered; undefined until the store was gone over on this connection. */
  private listed: Set<string> | undefined;

  /** Take out the rows and kept positions of the projects that are not registered any more. */
  private async leavers(c: FeedStore): Promise<void> {
    const docks = this.docks();
    if (docks.length === 0) return; // not read: nothing is known to be gone
    const now = new Set(docks.map((s) => nameToken(s.name)));
    if (this.listed && [...this.listed].every((name) => now.has(name))) {
      this.listed = now;
      return;
    }
    const gone: KeyChange[] = [];
    for (const bucket of PROJECT_BUCKETS)
      for (const key of (await c.values(bucket, this.machine)).keys()) {
        const project = key.split(".")[1] as string;
        if (project !== MACHINE_WIDE && !now.has(project))
          gone.push({ bucket, key, op: "delete" });
      }
    if (gone.length > 0) {
      await this.send(c, gone);
      for (const ch of gone)
        if (ch.op === "delete") this.liveAgents.delete(idOf(ch.bucket, ch.key));
      this.bugsHeld = undefined;
      // Made again from what is left, or the summary of a project that is gone would be put back.
      this.summaries = new Summaries(this.now);
      this.summariesSeeded = false;
      await this.seedSummaries(c);
    }
    // The kept positions and hashes too, so that a project registered again is sent whole.
    this.forget(POSITIONS_FILE, new Set(docks.map((s) => ledgerPath(s.path))));
    this.forget(PLAN_HASHES_FILE, new Set(docks.map((s) => planPath(s.path))));
    this.listed = now;
  }

  /** Drop from one of the feed's files what it keeps of a file that is not in `keep`. */
  private forget(name: string, keep: Set<string>): void {
    const file = join(this.dir, name);
    const all = Object.entries(readJson<Record<string, unknown>>(file, {}));
    const left = all.filter(([path]) => keep.has(path));
    if (left.length === all.length) return;
    writeJson(file, Object.fromEntries(left));
    for (const [path] of all) if (!keep.has(path)) this.counted.delete(path);
  }

  private last: Promise<unknown> = Promise.resolve();
  /**
   * One step at a time: a push and a pass read and write the same keys and positions. False when it failed, or when the
   * feed waits after a failure.
   */
  private step(fn: (c: FeedStore) => Promise<void>): Promise<boolean> {
    const mine = this.last.then(() => this.attempt(fn));
    this.last = mine;
    return mine;
  }

  /** The term this machine knew when the feed last tried. */
  private triedTerm = 0;
  /** Another machine is in charge now: leave the old store at once, and do not wait before trying the new one. */
  private followCharge(): void {
    if (this.to !== undefined) return;
    const c = readCharge(this.o.fleetHome);
    // A backup that was just set up: the connection made before it is not checked, so it is made again.
    const known = c?.holder ? c.term : 0;
    if (known > this.triedTerm) this.retryAt = 0;
    this.triedTerm = known;
    if (this.conn !== undefined && known > (this.term ?? 0)) this.close();
  }

  private async attempt(fn: (c: FeedStore) => Promise<void>): Promise<boolean> {
    this.followCharge();
    if (this.now() < this.retryAt) return false;
    try {
      const c = await this.connection();
      await this.seedSummaries(c);
      await fn(c);
      return true;
    } catch (e) {
      this.conn?.close();
      this.conn = undefined;
      const msg = e instanceof Error ? e.message : String(e);
      if (this.failures === 0 || msg !== this.lastError)
        this.o.log?.(`live store: feed stopped (${msg}); will retry`);
      this.lastError = msg;
      this.failures += 1;
      const first = this.o.backoffMs ?? 1000;
      const max = this.o.backoffMaxMs ?? 30_000;
      this.retryAt =
        this.now() +
        Math.min(max, first * 2 ** Math.min(this.failures - 1, 16));
      return false;
    }
  }

  private async connection(): Promise<FeedStore> {
    if (this.conn !== undefined) return this.conn;
    this.bugsHeld = undefined;
    this.listed = undefined;
    if (this.to !== undefined) {
      this.conn = await this.to.open();
      this.cache.clear();
      return this.conn;
    }
    const joined = storeNow(this.o.fleetHome) ?? (this.joined as JoinRecord);
    const pass = await (this.o.password?.() ??
      readSecret(SECRET_FEED, this.o.secrets ?? {}));
    const c = await (this.o.connect ?? connectNats)(tcpUrl(joined), {
      user: feedUser(joined.machine),
      pass,
    });
    let fence: LeaseFence | undefined;
    let t: StoreTerm | null = null;
    try {
      t = await readStoreTerm(c);
      const charge = readCharge(this.o.fleetHome);
      const listed = backupSetup(this.o.fleetHome) !== null;
      if (t === null && charge !== null && !listed)
        forgetCharge(this.o.fleetHome); // the backup was taken away
      else {
        const stale = staleStore(t, charge?.term ?? 0);
        if (stale !== null) throw new Error(stale);
      }
      if (t === null && listed)
        throw new Error("no machine is in charge of the live store yet");
      // A machine without a services list learns from the store that it has a backup.
      if (t !== null && charge === null)
        noteCharge(this.o.fleetHome, {
          ...{ holder: t.holder, term: t.term },
          ...{ since_ms: t.since_ms, reason: t.reason, notice: null },
          ...storeAddress(t.setup, this.joined as JoinRecord, t.holder),
          setup: t.setup,
        });
      if (t !== null) {
        fence = new LeaseFence(
          () => readChargeKey<Lease>(c, LEASE_KEY),
          t.setup.leaseMs,
          t.term,
        );
        await fence.ready();
      }
    } catch (e) {
      c.close();
      throw e;
    }
    // The buckets and the log stream are made if they are not there; a refusal here shows at the first put.
    try {
      for (const b of BUCKETS) if (b !== "log") await ensureBucket(c, b);
      await ensureLogStream(c);
    } catch (e) {
      this.o.log?.(
        `live store: could not check the buckets (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    if (t !== null)
      try {
        await this.goOnFrom(c, t.term);
      } catch (e) {
        c.close();
        throw e;
      }
    this.term = t?.term;
    this.conn =
      fence === undefined ? natsStore(c) : fencedStore(c, fence, this.machine);
    // Values the store holds may have changed while this feed was away.
    this.cache.clear();
    this.summaries = new Summaries(this.now);
    this.summariesSeeded = false;
    return this.conn;
  }

  /**
   * Task P27.SS1.SH2.T2: another store is in charge than the one this feed fed. It was copied from the old one and may lack
   * the last of what that one took, so the feed goes on from the position this store holds, never from its own.
   */
  private async goOnFrom(c: NatsConn, term: number): Promise<void> {
    const fedFile = join(this.dir, FED_FILE);
    const fed = readJson<{ term?: number }>(fedFile, {}).term;
    if (fed === term) return;
    const cur = await readChargeKey<Cursor>(c, `${this.machine}.cursor`);
    // Never fed a store with a backup: what its positions speak of was in the first whole copy.
    if (cur !== null || fed !== undefined) {
      writeJson(join(this.dir, POSITIONS_FILE), cur?.ledgers ?? {});
      const file = join(this.dir, PLAN_HASHES_FILE);
      const all = { ...this.planHashesOf(file) };
      for (const [plan, kept] of Object.entries(all))
        if (cur?.plans[plan] !== this.markOf(kept.keys))
          all[plan] = { ...kept, mtimeMs: COMPARE };
      writeJson(file, all);
      // An agent that ended just before the change may still be shown at work in this store.
      this.liveSeeded = false;
      this.o.log?.(`live store: another store is in charge (term ${term})`);
    }
    writeJson(fedFile, { term });
  }

  private readonly marks = new WeakMap<Record<string, string>, string>();
  private markOf(keys: Record<string, string>): string {
    const m = this.marks.get(keys) ?? hash(keys);
    this.marks.set(keys, m);
    return m;
  }

  /** Put this machine's position into a store with a backup. */
  private async mark(c: FeedStore, ledgers: Positions, plans: Hashes) {
    if (c.mark === undefined) return;
    const cursor: Cursor = {
      ledgers,
      plans: Object.fromEntries(
        Object.entries(plans)
          .filter(([, p]) => p.mtimeMs !== COMPARE)
          .map(([f, p]) => [f, this.markOf(p.keys)]),
      ),
    };
    await c.mark(JSON.stringify(cursor));
  }

  /** What the store holds of one project's plan, as the hashes the feed keeps. */
  private async planHeld(
    c: FeedStore,
    spacedock: string,
  ): Promise<Record<string, string>> {
    const keys: Record<string, string> = {};
    const prefix = `${this.machine}.${spacedock}.`;
    for (const bucket of ["tasks", "decisions"] as const)
      for (const [key, v] of await c.values(bucket, this.machine))
        if (
          key.startsWith(prefix) &&
          (bucket === "tasks" || v.kind === "hold") // the other decisions come from records
        )
          keys[idOf(bucket, key)] = hash(v);
    return keys;
  }

  // ---------------------------------------------------------------- puts

  /**
   * Put every change and wait for every confirmation; throws on the first that fails.
   *
   * Task P10.SS1.SH1.T224: a value over PUT_LIMIT is never sent. The store refuses a message over its max_payload and
   * drops the connection, so one such value stopped the whole feed every minute. It is left out and said once (again
   * only when its size changes); everything else in the batch goes, and the store keeps the key's last value.
   */
  private async send(c: FeedStore, changes: KeyChange[]): Promise<void> {
    const list: KeyChange[] = [];
    const bodies = new Map<KeyChange, string>();
    for (const ch of coalesce(changes)) {
      if (ch.op === "delete") {
        list.push(ch);
        continue;
      }
      const body = JSON.stringify(ch.value);
      const bytes = Buffer.byteLength(body);
      const id = idOf(ch.bucket, ch.key);
      if (bytes > PUT_LIMIT) {
        if (this.oversize.get(id) !== bytes)
          this.o.log?.(
            `live store: did not put ${id}: ${bytes} bytes is over the store's ${STORE_LIMIT}-byte message limit; the rest of the feed goes on`,
          );
        this.oversize.set(id, bytes);
        continue;
      }
      this.oversize.delete(id);
      bodies.set(ch, body);
      list.push(ch);
    }
    for (let i = 0; i < list.length; i += PUT_PARALLEL)
      await Promise.all(
        list.slice(i, i + PUT_PARALLEL).map(async (ch) => {
          if (ch.op === "put")
            await c.put(ch.bucket, ch.key, ch.value, bodies.get(ch) as string);
          else if (ch.op === "delete") await c.delete(ch.bucket, ch.key);
          else await c.append(ch.key, ch.value, bodies.get(ch) as string);
          this.puts += 1;
        }),
      );
    await c.confirm();
    for (const ch of list) {
      if (ch.op !== "put" && ch.op !== "delete") continue;
      const v = ch.op === "put" ? ch.value : null;
      this.cache.set(idOf(ch.bucket, ch.key), v);
      this.summaries.note(ch.bucket, ch.key, v);
    }
  }

  /** What this machine already has in the store, into the summaries (once per connection, before anything new is put). */
  private async seedSummaries(c: FeedStore): Promise<void> {
    if (this.summariesSeeded) return;
    for (const b of SUMMARY_BUCKETS)
      for (const [key, v] of await c.values(b, this.machine))
        this.summaries.note(b, key, v);
    this.summariesSeeded = true;
  }

  /** The summaries that moved this pass, after the values they are made of; one the store already holds is not put. */
  private async putSummaries(c: FeedStore): Promise<void> {
    const changes = this.summaries.changes();
    if (changes.length === 0) return;
    const id = (ch: KeyChange) => idOf(ch.bucket, ch.key);
    await this.fetch(
      c,
      changes.map(id).filter((i) => !this.cache.has(i)),
    );
    await this.send(
      c,
      changes.filter(
        (ch) =>
          ch.op === "put" &&
          JSON.stringify(this.cache.get(id(ch))) !== JSON.stringify(ch.value),
      ),
    );
    this.summaries.sent();
    this.summariesPut = this.now();
  }

  /** This machine's agents that the store shows with a live status, into `liveAgents` (once, after a start). */
  private async seedLiveAgents(c: FeedStore): Promise<void> {
    for (const [id, v] of liveOf(await c.values("agents", this.machine))) {
      this.cache.set(id, v);
      this.liveAgents.add(id);
    }
  }

  private async fetch(c: FeedStore, ids: string[]): Promise<void> {
    await Promise.all(
      ids.map(async (id) => {
        const at = id.indexOf("/");
        this.cache.set(id, await c.get(id.slice(0, at), id.slice(at + 1)));
      }),
    );
  }

  /** The key changes of `records`, each seeing the ones before it; values not yet known are read from the store. */
  private async changesOf(
    c: FeedStore,
    where: { machine: string; spacedock: string },
    records: LedgerRecord[],
  ): Promise<KeyChange[]> {
    for (let round = 0; round < 50; round++) {
      const overlay = new Map<string, unknown>();
      const missing = new Set<string>();
      const current: Current = (b: Bucket, k: string) => {
        const id = idOf(b, k);
        const v = overlay.has(id)
          ? overlay.get(id)
          : this.cache.has(id)
            ? this.cache.get(id)
            : (missing.add(id), undefined);
        return v === null ? undefined : v;
      };
      const out: KeyChange[] = [];
      for (const r of records)
        for (const ch of recordChanges(where, r, current)) {
          out.push(ch);
          if (ch.op === "put") overlay.set(idOf(ch.bucket, ch.key), ch.value);
          else if (ch.op === "delete")
            overlay.set(idOf(ch.bucket, ch.key), null);
        }
      if (missing.size === 0) return out;
      await this.fetch(c, [...missing]);
    }
    throw new Error("could not settle the keys a batch reads");
  }

  // ---------------------------------------------------------------- the ledgers

  private async tail(c: FeedStore): Promise<void> {
    const file = join(this.dir, POSITIONS_FILE);
    const docks = this.docks();
    const batch = this.o.batch ?? FEED_BATCH;
    for (const s of docks) {
      const ledger = ledgerPath(s.path);
      const where = { machine: this.machine, spacedock: nameToken(s.name) };
      for (;;) {
        const positions = readJson<Positions>(file, {});
        let size: number;
        try {
          size = statSync(ledger).size;
        } catch {
          break;
        }
        let offset = positions[ledger] ?? 0;
        if (size < offset) offset = 0;
        if (size === offset) break;
        const chunk = readRange(ledger, offset, size);
        const end = chunk.lastIndexOf(0x0a) + 1;
        if (end === 0) break;
        const records: LedgerRecord[] = [];
        let at = 0;
        while (at < end && records.length < batch) {
          const nl = chunk.indexOf(0x0a, at);
          const line = chunk.subarray(at, nl).toString("utf8");
          at = nl + 1;
          if (line.trim() === "") continue;
          const r = parseLedgerLine(line);
          if (r.ok) records.push(r.record);
          else this.o.log?.(`live store: skipped an invalid line in ${ledger}`);
        }
        if (records.some(showsOnCard)) this.counted.delete(planPath(s.path));
        const changes = await this.changesOf(c, where, records);
        await this.send(c, changes);
        // Only now, with every put confirmed, does the position move.
        const moved = { ...positions, [ledger]: offset + at };
        await this.mark(
          c,
          moved,
          this.planHashesOf(join(this.dir, PLAN_HASHES_FILE)),
        );
        writeJson(file, moved);
        const first = records[0];
        this.lagMs = first ? Math.max(0, this.now() - Date.parse(first.ts)) : 0;
        if (offset + at >= size) break;
      }
    }
  }

  // ---------------------------------------------------------------- the plans

  private hashesRead: { mark: string; hashes: Hashes } | undefined;
  /**
   * The kept hashes, parsed again only when the file changed (task P30.SS1.SH1.T44): half a megabyte on the Mac, asked for
   * once for each project on every pass.
   */
  private planHashesOf(file: string): Hashes {
    let mark = "";
    try {
      const { ino, size, mtimeMs, ctimeMs } = statSync(file);
      mark = [ino, size, mtimeMs, ctimeMs].join();
    } catch {
      return {}; // none yet
    }
    if (this.hashesRead?.mark !== mark)
      this.hashesRead = { mark, hashes: readJson<Hashes>(file, {}) };
    return this.hashesRead.hashes;
  }

  /**
   * The plans whose rows carry their Tasks' comment counts as the ledger has them now (task P21.SS2.SH1.T2). A report or
   * an acceptance is in the ledger only, so the plan is gone over again after one, and once after each start.
   */
  private readonly counted = new Set<string>();

  private async plans(c: FeedStore): Promise<void> {
    const file = join(this.dir, PLAN_HASHES_FILE);
    const docks = this.docks();
    for (const s of docks) {
      const pf = planPath(s.path);
      let mtimeMs: number;
      try {
        mtimeMs = statSync(pf).mtimeMs;
      } catch {
        continue;
      }
      const all = this.planHashesOf(file);
      const kept = all[pf];
      const written = kept?.mtimeMs !== mtimeMs;
      if (!written && this.counted.has(pf)) continue;
      let plan: unknown;
      try {
        plan = JSON.parse(readFileSync(pf, "utf8"));
      } catch {
        continue; // half written: read again when it changes
      }
      const where = { machine: this.machine, spacedock: nameToken(s.name) };
      const before =
        kept?.mtimeMs === COMPARE
          ? await this.planHeld(c, where.spacedock)
          : (kept?.keys ?? {});
      const all0 = planHashes(where, plan, planCommentCounts(s.path, plan));
      const now = all0.keys;
      const changes: KeyChange[] = all0.changes.filter(
        (ch) =>
          before[idOf(ch.bucket, ch.key)] !== now[idOf(ch.bucket, ch.key)],
      );
      for (const id of Object.keys(before))
        if (!(id in now)) {
          const at = id.indexOf("/");
          changes.push({
            bucket: id.slice(0, at) as Bucket,
            key: id.slice(at + 1),
            op: "delete",
          });
        }
      await this.send(c, changes);
      const next: Hashes = { ...all, [pf]: { mtimeMs, keys: now } };
      if (changes.length > 0 || kept?.mtimeMs === COMPARE)
        await this.mark(
          c,
          readJson<Positions>(join(this.dir, POSITIONS_FILE), {}),
          next,
        );
      if (written || changes.length > 0) writeJson(file, next);
      this.counted.add(pf);
    }
  }

  // ---------------------------------------------------------------- the bugs

  /** What the store holds of this machine's bugs, by key; read from it once after each connection. */
  private bugsHeld: Map<string, unknown> | undefined;
  private readonly bugsRead = new Map<
    string,
    { mark: string; views: BugView[] | null }
  >();
  /** A project's bugs, read again when its bugs or its plan were written. */
  private bugsOf(path: string): BugView[] {
    const mark = [bugsPath(path), planPath(path)]
      .map((file) => {
        try {
          const { ino, size, mtimeMs } = statSync(file);
          return [ino, size, mtimeMs].join();
        } catch {
          return "-";
        }
      })
      .join(" ");
    let had = this.bugsRead.get(path);
    if (had?.mark !== mark) {
      had = { mark, views: null };
      try {
        had.views = bugViews(path);
      } catch (e) {
        this.o.log?.(
          `live store: the bugs of ${path} could not be read (${e instanceof Error ? e.message : String(e)})`,
        );
      }
      this.bugsRead.set(path, had);
    }
    if (had.views === null) throw new Error("not read");
    return had.views;
  }

  /** Task P30.SS2.SH2.T2: nothing sent a bug to the store, so the Bugs page of every joined machine was empty. */
  private async bugs(c: FeedStore): Promise<void> {
    const docks = this.docks();
    // A list that is missing or broken says nothing. An empty one is a machine with no projects: it says that its bugs
    // were sent (none), and takes nothing out.
    const empty = docks.length === 0;
    if (empty && !this.o.spacedocks && !registryReads(this.o.fleetHome)) return;
    const { values, unread } = bugValues(this.machine, docks, (path) =>
      this.bugsOf(path),
    );
    this.bugsHeld ??= await c.values("bugs", this.machine);
    const held = this.bugsHeld;
    const changes: KeyChange[] = [];
    for (const [key, value] of values)
      if (JSON.stringify(held.get(key)) !== JSON.stringify(value))
        changes.push({ bucket: "bugs", key, op: "put", value });
    for (const key of held.keys())
      if (!empty && !values.has(key) && !bugUnread(key, unread))
        changes.push({ bucket: "bugs", key, op: "delete" });
    if (changes.length === 0) return;
    await this.send(c, changes);
    for (const ch of changes)
      if (ch.op === "put") held.set(ch.key, ch.value);
      else held.delete(ch.key);
  }

  // ---------------------------------------------------------------- machine and agent state

  /**
   * Task P10.SS1.SH1.T225: git runs for these, and every project's fell due in the same pass, which held up a write for as
   * long as git took for all of them. One project's are read again in one pass; the others follow in the next ones.
   */
  private berthsDue = true;
  private gateDue = true;
  private readonly berthsRead = new Map<
    string,
    { at: number; rows: BerthRow[] }
  >();
  /** Task P30.SS1.SH1.T13: a task's panel said "No berth yet" of a task that has one: the store held no berths. */
  private berthsOf(path: string): BerthRow[] {
    const had = this.berthsRead.get(path);
    if (had && (this.now() - had.at < BERTHS_EVERY_MS || !this.berthsDue))
      return had.rows;
    if (had) this.berthsDue = false;
    let rows = had?.rows ?? [];
    try {
      rows = (this.o.berths ?? listBerths)(path).map((b) => ({
        task: b.task,
        branch: b.branch,
        path: b.path,
      }));
    } catch {
      /* no repository there, or git did not answer: the last list stands */
    }
    this.berthsRead.set(path, { at: this.now(), rows });
    return rows;
  }

  private readonly planGateRead = new Map<
    string,
    { planAt: number; at: number; gate: ReturnType<typeof planGateOf> }
  >();
  /** Task P30.SS1.SH1.T40: read when the plan changed, and every BERTHS_EVERY_MS for a commit that came in since. */
  private planGateOf(
    path: string,
    planAt: number | undefined,
  ): ReturnType<typeof planGateOf> {
    if (planAt === undefined) return {};
    const had = this.planGateRead.get(path);
    if (had?.planAt === planAt) {
      if (this.now() - had.at < BERTHS_EVERY_MS || !this.gateDue)
        return had.gate;
      this.gateDue = false;
    }
    let gate = had?.gate ?? {};
    try {
      gate = planGateOf(path, readPlan(path));
    } catch {
      /* half written: the last answer stands until it is read again */
    }
    this.planGateRead.set(path, { planAt, at: this.now(), gate });
    return gate;
  }

  private readonly directorRead = new Map<
    string,
    { mtimeMs: number; view: ReturnType<typeof directorView> }
  >();
  /** Task P30.SS1.SH1.T13: a machine whose own charters have no [director] could show no limits. Read when the charter changed. */
  private directorOf(path: string): ReturnType<typeof directorView> {
    try {
      const file = join(path, ".fleet", "ops.toml");
      const mtimeMs = statSync(file).mtimeMs;
      const had = this.directorRead.get(path);
      if (had?.mtimeMs === mtimeMs) return had.view;
      const view = directorView(file, this.o.fleetHome);
      this.directorRead.set(path, { mtimeMs, view });
      return view;
    } catch {
      return undefined; // no charter there, or it cannot be read
    }
  }

  private async state(
    c: FeedStore,
    passes: { spacedock: string; agents: AgentPass[] }[] | null,
  ): Promise<void> {
    this.berthsDue = true;
    this.gateDue = true;
    const at = new Date(this.now()).toISOString();
    const docks = this.docks();
    const current: Current = (b, k) => {
      const v = this.cache.get(idOf(b, k));
      return v === null ? undefined : v;
    };
    const changes: KeyChange[] = [];
    // Task P26.SS4.SH1.T1: what makes two machines' copies one project (the remote, from the last stray scan, which starts
    // no program) and the folder as every machine writes it, so a page can tell the copies and join them.
    let strays: ReturnType<typeof readStrayCache> = {};
    try {
      strays = readStrayCache({ fleetHome: this.o.fleetHome });
    } catch {
      strays = {};
    }
    for (const s of docks) {
      const remote = cachedStraysFor(strays, s.path).remote;
      const portable = (s as { portable?: string }).portable;
      const berths = this.berthsOf(s.path);
      const director = this.directorOf(s.path);
      let planAt: number | undefined;
      try {
        const p = planPath(s.path);
        if (existsSync(p)) planAt = statSync(p).mtimeMs;
      } catch {
        /* no plan yet */
      }
      changes.push(
        ...dockPassChanges(
          { machine: this.machine, spacedock: nameToken(s.name) },
          {
            name: s.name,
            path: s.path,
            ...(portable ? { portable } : {}),
            ...(remote !== "" ? { remote } : {}),
            ...(planAt !== undefined ? { planAt } : {}),
            ...this.planGateOf(s.path, planAt),
            ...(berths.length > 0 ? { berths } : {}),
            ...(director !== undefined ? { director } : {}),
            landing: landingRows(s.path),
          },
          current,
        ),
      );
    }
    // A terminal still open in a project that is not registered any more would put its rows back.
    if (passes !== null && docks.length > 0) {
      const names = new Set(docks.map((s) => nameToken(s.name)));
      passes = passes.filter((a) => names.has(nameToken(a.spacedock)));
    }
    // null: the terminals could not be read this pass, so nothing is known about them and no status is taken off.
    if (passes !== null) {
      // Task P30.SS1.SH1.T13: the agents the last pass saw live are kept in memory only, so after a start the ones the
      // store still shows live under this machine are read once: an agent whose terminal ended before the start loses
      // its status too (the windows counted "working" agents with no terminal for two days).
      if (!this.liveSeeded) {
        await this.seedLiveAgents(c);
        this.liveSeeded = true;
      }
      // Task P26.SS4.SH1.T1: an agent's value also holds what its records gave (name, state, line); read what the store
      // holds first so the live status is added to it and never written over it.
      const now = new Set<string>();
      for (const a of passes)
        for (const t of a.agents)
          now.add(
            idOf(
              "agents",
              liveKey(
                { machine: this.machine, spacedock: nameToken(a.spacedock) },
                t.task,
              ),
            ),
          );
      const gone = [...this.liveAgents].filter((id) => !now.has(id));
      await this.fetch(
        c,
        [...now, ...gone].filter((id) => !this.cache.has(id)),
      );
      for (const a of passes)
        changes.push(
          ...agentPassChanges(
            { machine: this.machine, spacedock: nameToken(a.spacedock) },
            a.agents,
            at,
            current,
          ),
        );
      // A terminal that is not there any more no longer works: its live status goes, so a page never shows it running.
      for (const id of gone) {
        const v = this.cache.get(id) as { live?: unknown } | null | undefined;
        if (v && v.live !== undefined) {
          const { live: _live, ...rest } = v;
          changes.push({
            bucket: "agents",
            key: id.slice("agents/".length),
            op: "put",
            value: rest,
          });
        }
      }
      this.liveAgents = now;
    }
    // Task P26.SS4.SH1.T3: the Spend page's dollars, shields and usage, read here at most once a minute.
    // The read runs beside the pass (three programs can take seconds); its answer is put by the next pass.
    if (
      this.o.spendPass !== undefined &&
      this.spendRun === undefined &&
      this.now() - this.lastSpendRead >= (this.o.spendEveryMs ?? 60_000)
    ) {
      this.lastSpendRead = this.now();
      this.spendRun = this.o
        .spendPass()
        .then((r) => {
          this.spendLatest = r;
        })
        .catch(() => {})
        .finally(() => {
          this.spendRun = undefined;
        });
    }
    {
      const reads = this.spendLatest;
      this.spendLatest = null;
      if (reads !== null) {
        const ids = (["panel", "history", "usage", "waste"] as const).map(
          (id) => [id, `spend/${this.machine}._.${id}`] as const,
        );
        await this.fetch(
          c,
          ids.map(([, i]) => i).filter((i) => !this.cache.has(i)),
        );
        // Task P10.SS1.SH1.T224: an answer split into parts sends its parts (and drops the ones it no longer needs)
        // before its head, so a window that sees the head finds the parts.
        const heads: KeyChange[] = [];
        const parts: KeyChange[] = [];
        for (const [id] of ids)
          for (const ch of spendReadChanges(
            this.machine,
            id,
            reads[id],
            current,
            this.to !== undefined,
          ))
            (ch.key.includes(".part.") ? parts : heads).push(ch);
        await this.send(c, parts);
        changes.push(...heads);
      }
    }
    const base = this.o.machinePass?.() ?? { reachable: true };
    const mine: MachinePass = {
      ...base,
      feed: { lagMs: this.lagMs },
    };
    const beat = this.o.heartbeatMs ?? 5000;
    const prev = current("fleet", `${this.machine}._.machine`) as
      | MachinePass
      | undefined;
    const stripped = (m: MachinePass | undefined) =>
      JSON.stringify({
        ...m,
        watcher: { ...m?.watcher, lastPassAt: 0 },
        // New figures alone wait for the heartbeat, as the time of the pass does.
        stats: undefined,
      });
    if (
      prev === undefined ||
      stripped(prev) !== stripped(mine) ||
      this.now() - this.lastMachinePut >= beat
    ) {
      mine.watcher = { ...mine.watcher, lastPassAt: at };
      changes.push(...machinePassChanges(this.machine, mine, () => undefined));
      this.lastMachinePut = this.now();
    }
    await this.send(c, changes);
  }
}
