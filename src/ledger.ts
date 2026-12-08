// Append-only event ledger (plan task P2.SS3.SH1.T1): schema-versioned JSON lines in
// `.fleet/ledger/events.jsonl`, written under a cross-process lock, with a byte-identical
// mirror in the fleet home. Standard library only (no native add-ons, no Bun APIs).
//
// Why a lock file and not bare O_APPEND: the mirror must stay identical to the ledger, which
// needs the two appends to happen as one step in one order, and an append alone is only atomic
// per write, not across two files. Why an exclusive-create lock file (`open` with `wx`): it is
// atomic on NTFS and APFS alike and needs nothing but `node:fs`. A lock left by a crashed
// writer is recovered: it counts as stale when its owner process is gone or when it is older
// than `staleMs`, and it is then moved aside by an atomic rename. One narrow race remains:
// two waiters judging the same dead lock stale at the same instant can, rarely, let a third
// writer's brand-new lock be moved aside; the code checks for that and restores the lock.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { spacedockMirrorDir } from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";

export const LEDGER_SCHEMA_VERSION = 1;
export const LEDGER_FILE = "events.jsonl";
export const LEDGER_LOCK_FILE = "events.jsonl.lock";

export class LedgerError extends Error {}

/** One ledger line. `v` is the schema version, so a reader can refuse a record it does not know. */
export interface LedgerRecord {
  v: typeof LEDGER_SCHEMA_VERSION;
  /** Unique id of the record, stable across the ledger and its mirror. */
  id: string;
  /** UTC time the record was made, ISO 8601. */
  ts: string;
  /** What happened, for example `ship.report`. */
  kind: string;
  /** Who or what wrote it, when known. */
  actor?: string;
  /** Free-form JSON payload. */
  data?: Record<string, unknown>;
}

export type LedgerInput = Pick<LedgerRecord, "kind" | "actor" | "data">;

export interface LedgerOptions {
  platform?: Platform;
  home?: string;
  /**
   * Folder that holds the mirror copy (`<dir>/events.jsonl`). Omit for the default from
   * {@link defaultMirrorDir}; pass `null` for no mirror.
   */
  mirrorDir?: string | null;
  /** How long to wait for the lock before giving up. Default 60 s. */
  lockTimeoutMs?: number;
  /** A lock older than this is treated as abandoned. Default 30 s. */
  staleMs?: number;
}

export interface AppendResult {
  record: LedgerRecord;
  /** True when the mirror now holds the same bytes as the ledger. */
  mirrored: boolean;
  /** Why the mirror was not brought up to date; the ledger record is written regardless. */
  mirrorError?: string;
}

function plat(o: LedgerOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** `<repo>/.fleet/ledger/events.jsonl` for a repository root. */
export function ledgerPath(root: string, o: LedgerOptions = {}): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(p, normalizePath(root, p), ".fleet", "ledger", LEDGER_FILE);
}

/**
 * The repository must be commissioned (hold a `.fleet/` silo) before anything is written
 * into it; otherwise the ledger would create a half silo that git then shows as untracked.
 */
export function requireCommissioned(root: string, o: LedgerOptions = {}): void {
  const p = { platform: plat(o), home: o.home };
  const r = normalizePath(root, p);
  const silo = joinPath(p, r, ".fleet");
  if (!existsSync(silo) || !statSync(silo).isDirectory())
    throw new LedgerError(
      `${r} is not commissioned (no .fleet/); run fleetctl commission first`,
    );
}

/**
 * Default folder for a spacedock's mirror: its folder in the fleet home, where the charter
 * mirror and (later) the Ship bridge logs live beside it. This is the one place the
 * mirror's location is decided; callers can also pass `mirrorDir` outright.
 */
export function defaultMirrorDir(root: string, o: LedgerOptions = {}): string {
  return spacedockMirrorDir(root, { platform: plat(o), home: o.home });
}

// ---------------------------------------------------------------------------
// Record format

export function makeRecord(
  input: LedgerInput,
  now: Date = new Date(),
): LedgerRecord {
  if (typeof input.kind !== "string" || input.kind.trim() === "")
    throw new LedgerError("a ledger record needs a non-empty kind");
  if (input.actor !== undefined && typeof input.actor !== "string")
    throw new LedgerError("actor must be a string");
  if (
    input.data !== undefined &&
    (input.data === null ||
      typeof input.data !== "object" ||
      Array.isArray(input.data))
  )
    throw new LedgerError("data must be a JSON object");
  const rec: LedgerRecord = {
    v: LEDGER_SCHEMA_VERSION,
    id: randomUUID(),
    ts: now.toISOString(),
    kind: input.kind,
  };
  if (input.actor !== undefined) rec.actor = input.actor;
  if (input.data !== undefined) rec.data = input.data;
  return rec;
}

/** Parse and check one line; returns the record or the reason it is invalid. */
export function parseLedgerLine(
  line: string,
): { ok: true; record: LedgerRecord } | { ok: false; reason: string } {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (v === null || typeof v !== "object" || Array.isArray(v))
    return { ok: false, reason: "not a JSON object" };
  const r = v as Record<string, unknown>;
  if (r.v !== LEDGER_SCHEMA_VERSION)
    return { ok: false, reason: `unsupported schema version ${String(r.v)}` };
  if (typeof r.id !== "string" || r.id === "")
    return { ok: false, reason: "missing id" };
  if (typeof r.ts !== "string" || Number.isNaN(Date.parse(r.ts)))
    return { ok: false, reason: "missing or invalid ts" };
  if (typeof r.kind !== "string" || r.kind === "")
    return { ok: false, reason: "missing kind" };
  if (r.actor !== undefined && typeof r.actor !== "string")
    return { ok: false, reason: "actor is not a string" };
  if (
    r.data !== undefined &&
    (r.data === null || typeof r.data !== "object" || Array.isArray(r.data))
  )
    return { ok: false, reason: "data is not an object" };
  return { ok: true, record: v as LedgerRecord };
}

export interface LedgerReadResult {
  records: LedgerRecord[];
  invalid: { line: number; reason: string }[];
}

/** Read a ledger (or mirror) file; invalid lines are reported, never thrown. */
export function readLedger(file: string): LedgerReadResult {
  const out: LedgerReadResult = { records: [], invalid: [] };
  if (!existsSync(file)) return out;
  const lines = readFileSync(file, "utf8").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  lines.forEach((l, i) => {
    const r = parseLedgerLine(l);
    if (r.ok) out.records.push(r.record);
    else out.invalid.push({ line: i + 1, reason: r.reason });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Cross-process lock

interface LockBody {
  pid: number;
  token: string;
  ts: number;
}

const BUSY = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

function code(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return code(e) === "EPERM";
  }
}

function readLockBody(path: string): LockBody | undefined {
  try {
    const b = JSON.parse(readFileSync(path, "utf8")) as LockBody;
    return typeof b.pid === "number" && typeof b.token === "string"
      ? b
      : undefined;
  } catch {
    return undefined;
  }
}

function tryCreateLock(path: string, token: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (e) {
    if (BUSY.has(code(e) ?? "")) return false;
    throw e;
  }
  try {
    const body: LockBody = { pid: process.pid, token, ts: Date.now() };
    writeSync(fd, JSON.stringify(body));
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Move a stale lock aside; if what moved turns out not to be the lock we judged, put it back. */
function reclaimStale(path: string, judged: LockBody | undefined): void {
  const aside = `${path}.stale-${process.pid}-${randomUUID()}`;
  try {
    renameSync(path, aside);
  } catch {
    return; // someone else reclaimed or released it first
  }
  const moved = readLockBody(aside);
  const sameLock =
    judged === undefined ? moved === undefined : moved?.token === judged.token;
  if (!sameLock && moved !== undefined) {
    // We moved a live lock created after we looked: restore it if its path is still free.
    try {
      linkSync(aside, path);
    } catch {
      // The path is taken again; the owner will find its lock gone and its write is already
      // ordered by the ledger framing, so nothing more can be done safely here.
    }
  }
  try {
    unlinkSync(aside);
  } catch {
    // leave the leftover; it is harmless
  }
}

async function acquire(
  path: string,
  timeoutMs: number,
  staleMs: number,
): Promise<string> {
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (tryCreateLock(path, token)) return token;
    let judged: LockBody | undefined;
    let stale = false;
    try {
      judged = readLockBody(path);
      const age = Date.now() - statSync(path).mtimeMs;
      stale = (judged !== undefined && !pidAlive(judged.pid)) || age > staleMs;
    } catch {
      continue; // lock vanished between the attempt and the look: try again at once
    }
    if (stale) {
      reclaimStale(path, judged);
      continue;
    }
    if (Date.now() > deadline)
      throw new LedgerError(`timed out waiting for the ledger lock: ${path}`);
    await sleep(1 + Math.floor(Math.random() * 8));
  }
}

function release(path: string, token: string): void {
  if (readLockBody(path)?.token !== token) return; // not ours any more
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}

/**
 * Run `fn` holding the ledger lock for `file` only if the lock is free this moment; undefined when it is taken
 * (task P8.SS1.SH1.T90: a plain read saves a merged plan when nobody is writing, and never waits).
 */
export function tryWithLedgerLockSync<T>(
  file: string,
  fn: () => T,
): { value: T } | undefined {
  const lock = `${file}.lock`;
  const token = randomUUID();
  try {
    if (!tryCreateLock(lock, token)) return undefined;
  } catch {
    return undefined;
  }
  try {
    return { value: fn() };
  } finally {
    release(lock, token);
  }
}

/** Run `fn` holding the ledger lock for `file`. */
export async function withLedgerLock<T>(
  file: string,
  o: Pick<LedgerOptions, "lockTimeoutMs" | "staleMs">,
  fn: () => T,
): Promise<T> {
  const lock = `${file}.lock`;
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const token = await acquire(
    lock,
    o.lockTimeoutMs ?? 60_000,
    o.staleMs ?? 30_000,
  );
  try {
    return fn();
  } finally {
    release(lock, token);
  }
}

// ---------------------------------------------------------------------------
// Append and mirror

function appendBytes(file: string, bytes: Buffer): void {
  const fd = openSync(file, "a");
  try {
    let off = 0;
    while (off < bytes.length) off += writeSync(fd, bytes, off);
  } finally {
    closeSync(fd);
  }
}

function lastByteIsNewline(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return true; // no file yet
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return true;
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** Bring the mirror up to the ledger's bytes (it only ever holds a prefix of the ledger). */
function syncMirror(ledger: string, mirror: string): void {
  mkdirSync(
    joinPath({ platform: process.platform as Platform }, mirror, ".."),
    {
      recursive: true,
    },
  );
  const have = existsSync(mirror) ? statSync(mirror).size : 0;
  const lfd = openSync(ledger, "r");
  try {
    const want = fstatSync(lfd).size;
    if (have > want)
      throw new LedgerError(
        "the mirror is longer than the ledger; restore the ledger from the mirror first",
      );
    if (have === want) return;
    const buf = Buffer.alloc(want - have);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(lfd, buf, got, buf.length - got, have + got);
      if (n === 0) break;
      got += n;
    }
    appendBytes(mirror, buf.subarray(0, got));
  } finally {
    closeSync(lfd);
  }
}

/**
 * Append one record to the ledger of the repository at `root` and mirror it. The ledger
 * append is the commitment; a mirror failure is reported in the result and repaired by the
 * next successful append, which copies whatever the mirror is missing.
 */
export async function appendEvent(
  root: string,
  input: LedgerInput,
  o: LedgerOptions = {},
): Promise<AppendResult> {
  const record = makeRecord(input);
  requireCommissioned(root, o);
  const file = ledgerPath(root, o);
  const mirrorDir =
    o.mirrorDir === undefined ? defaultMirrorDir(root, o) : o.mirrorDir;
  const p = { platform: plat(o), home: o.home };
  const mirror =
    mirrorDir === null
      ? undefined
      : joinPath(p, normalizePath(mirrorDir, p), LEDGER_FILE);
  const line = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");

  return withLedgerLock(file, o, () => {
    // A crashed writer can leave a torn last line; start ours on a fresh line so it stays whole.
    const framed = lastByteIsNewline(file)
      ? line
      : Buffer.concat([Buffer.from("\n"), line]);
    appendBytes(file, framed);
    if (mirror === undefined) return { record, mirrored: false };
    try {
      syncMirror(file, mirror);
      return { record, mirrored: true };
    } catch (e) {
      return { record, mirrored: false, mirrorError: (e as Error).message };
    }
  });
}
