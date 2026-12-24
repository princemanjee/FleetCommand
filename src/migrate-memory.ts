// Moving Memory Alpha to another Sector (plan task 119, decisions D10 and D17).
//
// Built on the StarFleet Command migration steps (src/migrate.ts) and the resumable backup
// receiver (src/memory-backup.ts): `fleetctl migrate memory-alpha --to <sector>` checks the
// destination (mempalace program, version, free disk, reachable fleetctl), holds filing so
// entries queue in each fleet's ledger folder, stops the hub so nothing holds the archive,
// copies the archive folder and its side files through herdr-core in chunks that resume after
// a break, compares every file's checksum and SQLite row/entry counts before going on, puts
// the copy in place and sets MemPalace's own archive path in the destination, verifies the
// archive opens (rebuilding the index with `mempalace repair` if it does not), starts the hub
// in the destination, records a sync-hold so `mempalace sync` is not run until recorded source
// paths have been checked, switches every fleet's Memory Alpha setting (naming any fleet that
// could not be reached), releases the filing hold and flushes every fleet's queued entries in
// order.
//
// `--undo` switches back to the untouched source; `--finish` removes the source copy only
// after asking and only when a backup newer than the move exists.
// Standard library only (plus bun:sqlite for read-only archive checks); no shell, every path
// from src/paths.ts.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  defaultFleetSettings,
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import type { HcSession } from "./herdr/transport.ts";
import {
  checkHealth,
  claimWriter,
  countArchiveEntries,
  HUB_PORT,
  type HubRecord,
  type MemoryOptions,
  patchRecord,
  readMemPalaceSettings,
  readRecord,
  readWriter,
  releaseWriter,
  type SyncHold,
  startHub,
  writeMemPalaceArchivePath,
} from "./memory-alpha.ts";
import {
  backupDest,
  hashFile,
  type RemoteManifest,
  readBackupRecord,
  receiveChunk,
  receiveManifest,
  receiveStatus,
} from "./memory-backup.ts";
import {
  callHub,
  DEFAULT_TOKEN_SECRET,
  type FlushResult,
  flushQueue,
  holdFiling,
  type OpenTunnel,
  type RouteRecord,
  readQueue,
  readRoute,
  releaseFilingHold,
} from "./memory-remote.ts";
import { coreHubControl, coreRunner, hubToken } from "./memory-remote-cli.ts";
import {
  type Ctx,
  compareVersions,
  type Endpoint,
  type Flags,
  MigrateError,
  type MigrateOptions,
  writeAnyMigration,
} from "./migrate.ts";
import {
  joinPath,
  normalizePath,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import { readSecret, type SecretOptions, storeSecret } from "./secret-store.ts";
import { localSectorName } from "./sector-names.ts";

export const MEMORY_SERVICE = "memory-alpha";
/** Size of the owner's real Memory Alpha archive used for move-time estimates (32 GiB). */
export const REAL_ARCHIVE_BYTES = 32 * 1024 * 1024 * 1024;
export const MEMORY_CHUNK_BYTES = 512 * 1024;
const MARGIN_BYTES = 16 * 1024 * 1024;
const ARCHIVE_SIDE_FILES = ["chroma.sqlite3"];
const CONFIG_SIDE_FILES = ["config.json", "knowledge_graph.sqlite3"];
const SYNC_HOLD_REASON =
  "mempalace sync is not run after a move until recorded source paths have been checked, because it prunes entries whose source files have moved";

/** Agent ops that read their payload from standard input. */
export const MEMORY_STDIN_OPS: readonly string[] = [
  "ma-recv-chunk",
  "ma-prune-staging",
  "ma-token-set",
  "ma-restore",
];

type Env = Record<string, string | undefined>;
type Args = Record<string, string>;
type AgentReply = Record<string, unknown>;

const native = (): { platform: Platform } => ({
  platform: process.platform as Platform,
});

const sha = (b: Buffer | string): string =>
  createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------------------
// Agent environment for Memory Alpha on one Sector

export interface MemoryHubControl {
  start(
    port: number,
    opts: { publicAddress?: string; token?: string; archiveDir: string },
  ): Promise<{ address: string; terminal?: string }>;
  stop(): Promise<void>;
  health(): Promise<boolean>;
  /** Optional status probe (`mempalace_status`) used to check entry counts and index health. */
  status?(): Promise<unknown>;
}

export interface MemoryAgentEnv {
  home?: string;
  env?: Env;
  fleetHome?: string;
  /** Simulated platform for localSector/isDesignatedHere in tests; paths always use running OS. */
  platform?: Platform;
  /** Override the archive path on this Sector (default: MemPalace's settings / adopted path). */
  archiveDir?: string;
  /** Override the names this fleet is known by. */
  names?: string[];
  /** Override secret store backend (tests). */
  secrets?: SecretOptions;
  /** Override mempalace executable lookup and version (tests). */
  mempalace?: () => { path: string | null; version: string | null };
  /** Override free bytes check (tests). */
  freeBytes?: () => number;
  /** Override hub start/stop/health (tests). */
  hub?: MemoryHubControl;
  /** Override archive open verification (tests). */
  verifyArchive?: (
    archiveDir: string,
    configDir: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  /** Override `mempalace repair` (tests). */
  repairArchive?: (archiveDir: string, configDir: string) => Promise<void>;
  /** Override SSH tunnel opener when flushing queued entries to another Sector (tests). */
  openTunnel?: OpenTunnel;
  /** Override bearer token when flushing queued entries (tests). */
  token?: string;
  /** Override where `backup.json` is checked for `--finish` (tests). */
  backupDest?: string;
  /** Override herdr-core connection. */
  connect?: () => Promise<HcSession>;
  /** Seconds the hub gets to answer after it starts (default 15). */
  startWaitSeconds?: number;
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Pure helpers: transfer duration estimate, manifests, archive verification, source paths

export interface TransferEstimate {
  bytes: number;
  elapsed_ms: number;
  bytes_per_second: number;
  mb_per_second: number;
  target_bytes: number;
  estimated_seconds: number;
  human: string;
}

/** Estimate how long copying `targetBytes` (default 32 GiB) would take at the observed rate. */
export function estimateTransfer(
  bytes: number,
  elapsedMs: number,
  targetBytes: number = REAL_ARCHIVE_BYTES,
): TransferEstimate {
  const secs = Math.max(elapsedMs / 1000, 0.001);
  const bps = bytes > 0 ? bytes / secs : 0;
  const est = bps > 0 ? Math.round(targetBytes / bps) : 0;
  return {
    bytes,
    elapsed_ms: Math.round(elapsedMs),
    bytes_per_second: Math.round(bps),
    mb_per_second: Math.round((bps / (1024 * 1024)) * 100) / 100,
    target_bytes: targetBytes,
    estimated_seconds: est,
    human: formatDuration(est),
  };
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export interface MemoryFileEntry {
  /** Path inside the copy, always forward slashes: `palace/...` or `side/<name>`. */
  rel: string;
  size: number;
  mtime: number;
  sha256: string;
}

export interface MemoryManifest {
  files: MemoryFileEntry[];
  bytes: number;
  checksum: string;
  rows: Record<string, Record<string, number | string>>;
  entry_count: number | null;
}

function checkRel(rel: string): string[] {
  const parts = rel.split("/");
  if (
    parts.length < 2 ||
    parts.some(
      (p) => p === "" || p === "." || p === ".." || /[\\:\0]/.test(p),
    ) ||
    (parts[0] !== "palace" && parts[0] !== "side")
  )
    throw new MigrateError(`not a path inside the archive copy: ${rel}`);
  return parts;
}

function walkDir(
  root: string,
  prefix: string,
  out: { rel: string; abs: string }[],
): void {
  if (!existsSync(root)) return;
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const abs = joinPath(native(), root, e.name);
    const rel = `${prefix}/${e.name}`;
    if (e.isDirectory()) walkDir(abs, rel, out);
    else if (e.isFile()) out.push({ rel, abs });
  }
}

function sqliteTableCounts(
  entries: { rel: string; abs: string }[],
): Record<string, Record<string, number | string>> {
  const out: Record<string, Record<string, number | string>> = {};
  for (const f of entries) {
    if (!/\.(sqlite3?|db)$/i.test(f.rel)) continue;
    const counts: Record<string, number | string> = {};
    let db: Database | undefined;
    try {
      db = new Database(f.abs, { readonly: true });
      const tables = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[];
      for (const t of tables) {
        const row = db
          .query(`SELECT COUNT(*) AS n FROM "${t.name.replace(/"/g, '""')}"`)
          .get() as { n: number };
        counts[t.name] = row.n;
      }
    } catch (e) {
      counts["(unreadable)"] = e instanceof Error ? e.message : String(e);
    } finally {
      db?.close();
    }
    out[f.rel] = counts;
  }
  return out;
}

/** Build a manifest of the archive folder and its side files (read only). */
export function memoryManifestOf(
  archiveDir: string,
  sideFiles: readonly string[],
): MemoryManifest {
  const collected: { rel: string; abs: string }[] = [];
  walkDir(archiveDir, "palace", collected);
  const seenAbs = new Set(collected.map((c) => c.abs));
  const seenRel = new Set(collected.map((c) => c.rel));
  for (const abs of sideFiles) {
    if (seenAbs.has(abs) || !existsSync(abs)) continue;
    const st = statSync(abs);
    if (!st.isFile()) continue;
    const name = abs.split(/[\\/]/).pop() as string;
    const rel = `side/${name}`;
    if (seenRel.has(rel)) continue;
    seenAbs.add(abs);
    seenRel.add(rel);
    collected.push({ rel, abs });
  }
  collected.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const files: MemoryFileEntry[] = collected.map((c) => {
    const st = statSync(c.abs);
    return {
      rel: c.rel,
      size: st.size,
      mtime: Math.floor(st.mtimeMs),
      sha256: hashFile(c.abs),
    };
  });
  return {
    files,
    bytes: files.reduce((n, f) => n + f.size, 0),
    checksum: sha(
      files.map((f) => `${f.rel} ${f.size} ${f.sha256}`).join("\n"),
    ),
    rows: sqliteTableCounts(collected),
    entry_count: countArchiveEntries(archiveDir),
  };
}

/** Build a manifest from a staging directory (`<stageDir>/data/palace` and `<stageDir>/data/side`). */
export function stagingManifestOf(stageDir: string): MemoryManifest {
  const palaceDir = joinPath(native(), stageDir, "data", "palace");
  const sideDir = joinPath(native(), stageDir, "data", "side");
  const sideFiles: string[] = [];
  if (existsSync(sideDir)) {
    for (const e of readdirSync(sideDir, { withFileTypes: true })) {
      if (e.isFile()) sideFiles.push(joinPath(native(), sideDir, e.name));
    }
  }
  return memoryManifestOf(palaceDir, sideFiles);
}

/** What differs between two Memory Alpha manifests; empty when the copy is exact. */
export function compareMemoryManifests(
  a: MemoryManifest,
  b: MemoryManifest,
): string[] {
  const bad: string[] = [];
  const mine = new Map(a.files.map((f) => [f.rel, f]));
  const theirs = new Map(b.files.map((f) => [f.rel, f]));
  for (const f of b.files) {
    if (!mine.has(f.rel)) bad.push(`${f.rel} is not in the source`);
  }
  for (const f of a.files) {
    const g = theirs.get(f.rel);
    if (g === undefined) bad.push(`${f.rel} is missing from the copy`);
    else if (g.size !== f.size || g.sha256 !== f.sha256)
      bad.push(`${f.rel} differs (checksum)`);
  }
  for (const [file, tables] of Object.entries(a.rows)) {
    for (const [t, n] of Object.entries(tables)) {
      if (b.rows[file]?.[t] !== n)
        bad.push(
          `${file}: table ${t} has ${String(b.rows[file]?.[t] ?? "no")} rows in the copy, ${String(n)} in the source`,
        );
    }
  }
  if (a.entry_count !== b.entry_count) {
    bad.push(
      `entry count differs: copy has ${String(b.entry_count)}, source has ${String(a.entry_count)}`,
    );
  }
  if (bad.length === 0 && a.checksum !== b.checksum)
    bad.push("the checksums differ");
  return bad;
}

/** Check whether the copied SQLite archive and its side databases open cleanly on this system. */
export function verifyArchiveOpens(
  archiveDir: string,
  configDir: string,
): { ok: boolean; reason?: string; entry_count: number | null } {
  if (!existsSync(archiveDir))
    return {
      ok: false,
      reason: `archive folder does not exist: ${archiveDir}`,
      entry_count: null,
    };
  // A marker written by tests or a broken HNSW/Chroma index signals repair is needed.
  if (existsSync(joinPath(native(), archiveDir, ".index-needs-repair")))
    return {
      ok: false,
      reason: "archive index needs rebuild (mempalace repair)",
      entry_count: null,
    };
  const dbs: string[] = [];
  const collected: { rel: string; abs: string }[] = [];
  walkDir(archiveDir, "palace", collected);
  for (const c of collected) {
    if (/\.(sqlite3?|db)$/i.test(c.rel)) dbs.push(c.abs);
  }
  const kg = joinPath(native(), configDir, "knowledge_graph.sqlite3");
  if (existsSync(kg)) dbs.push(kg);
  for (const file of dbs) {
    let db: Database | undefined;
    try {
      db = new Database(file, { readonly: true });
      const check = db.query("PRAGMA quick_check").get() as Record<
        string,
        unknown
      > | null;
      const val = check ? Object.values(check)[0] : null;
      if (val !== "ok")
        return {
          ok: false,
          reason: `${file} failed integrity check: ${String(val)}`,
          entry_count: null,
        };
      db.query("SELECT name FROM sqlite_master LIMIT 1").all();
    } catch (e) {
      return {
        ok: false,
        reason: `${file} did not open: ${e instanceof Error ? e.message : String(e)}`,
        entry_count: null,
      };
    } finally {
      db?.close();
    }
  }
  return { ok: true, entry_count: countArchiveEntries(archiveDir) };
}

export interface SourcePathReport {
  total: number;
  existing: number;
  missing: string[];
  safe_to_sync: boolean;
}

function isForeignPath(p: string, platform: Platform): boolean {
  if (platform !== "win32" && /^[A-Za-z]:[\\/]/.test(p)) return true;
  if (platform === "win32" && p.startsWith("/") && !p.startsWith("//"))
    return true;
  return false;
}

/**
 * Inspect recorded source file paths in `chroma.sqlite3` (read only) to see whether they exist
 * on this Sector. Used to guard against running `mempalace sync` before paths are verified,
 * because sync prunes entries whose source files have moved.
 */
export function inspectArchiveSourcePaths(
  archiveDir: string,
  o: { exists?: (p: string) => boolean; platform?: Platform } = {},
): SourcePathReport {
  const file = joinPath(native(), archiveDir, "chroma.sqlite3");
  if (!existsSync(file))
    return { total: 0, existing: 0, missing: [], safe_to_sync: true };
  const checkExists = o.exists ?? existsSync;
  const platform = o.platform ?? (process.platform as Platform);
  const paths = new Set<string>();
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const tables = new Set(
      (
        db
          .query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all() as { name: string }[]
      ).map((r) => r.name),
    );
    for (const table of ["drawers", "entries"]) {
      if (!tables.has(table)) continue;
      const cols = (
        db.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]
      ).map((c) => c.name);
      if (!cols.includes("source_file")) continue;
      const rows = db
        .query(
          `SELECT DISTINCT source_file AS p FROM "${table}" WHERE source_file IS NOT NULL AND source_file != ''`,
        )
        .all() as { p: string }[];
      for (const r of rows) paths.add(r.p);
    }
    if (tables.has("embedding_metadata")) {
      const cols = (
        db.query('PRAGMA table_info("embedding_metadata")').all() as {
          name: string;
        }[]
      ).map((c) => c.name);
      if (cols.includes("key") && cols.includes("string_value")) {
        const rows = db
          .query(
            "SELECT DISTINCT string_value AS p FROM embedding_metadata WHERE key IN ('source_file', 'source', 'file_path') AND string_value IS NOT NULL AND string_value != ''",
          )
          .all() as { p: string }[];
        for (const r of rows) paths.add(r.p);
      }
    }
  } catch {
    return { total: 0, existing: 0, missing: [], safe_to_sync: true };
  } finally {
    db?.close();
  }
  const missing: string[] = [];
  let existing = 0;
  for (const p of [...paths].sort()) {
    // A path that really exists here is never foreign (a Windows drive path on a Windows host
    // checked with a simulated platform).
    if (!checkExists(p) || (isForeignPath(p, platform) && !existsSync(p)))
      missing.push(p);
    else existing++;
  }
  return {
    total: paths.size,
    existing,
    missing,
    safe_to_sync: missing.length === 0,
  };
}

// ---------------------------------------------------------------------------
// One Sector's Memory Alpha agent operations

function memOptsOf(a: MemoryAgentEnv): MemoryOptions {
  return {
    home: a.home,
    env: a.env,
    fleetHome: a.fleetHome,
    platform: a.platform,
  };
}

function fleetHomeOf(a: MemoryAgentEnv): string {
  return getFleetHome(memOptsOf(a));
}

function ownNames(a: MemoryAgentEnv): string[] {
  if (a.names !== undefined) return a.names;
  const s = readFleetSettings(fleetHomeOf(a));
  return [
    localSectorName({ platform: a.platform ?? process.platform, settings: s }),
    s?.fleet_name,
  ].filter((x): x is string => typeof x === "string");
}

function archiveInfoOf(a: MemoryAgentEnv): {
  archiveDir: string;
  configDir: string;
  sideFiles: string[];
} {
  const mo = memOptsOf(a);
  const rec = readRecord(mo);
  const mp = readMemPalaceSettings(mo);
  const archiveDir =
    a.archiveDir !== undefined
      ? normalizePath(a.archiveDir, {
          platform: process.platform as Platform,
          home: a.home ?? homedir(),
        })
      : (rec.archive_path ?? mp.archivePath);
  const configDir = mp.configDir;
  const sideSet = new Set<string>();
  for (const f of rec.side_files ?? []) {
    if (existsSync(f)) sideSet.add(f);
  }
  for (const f of ARCHIVE_SIDE_FILES) {
    const full = joinPath(native(), archiveDir, f);
    if (existsSync(full)) sideSet.add(full);
  }
  for (const f of CONFIG_SIDE_FILES) {
    const full = joinPath(native(), configDir, f);
    if (existsSync(full)) sideSet.add(full);
  }
  return { archiveDir, configDir, sideFiles: [...sideSet].sort() };
}

function stagingOf(archiveDir: string): string {
  return `${archiveDir}.migrate-incoming`;
}

function freeBytesAt(dir: string): number {
  let at = dir;
  while (!existsSync(at)) {
    const up = joinPath(native(), at, "..");
    if (up === at) break;
    at = up;
  }
  const s = statfsSync(at);
  return Number(s.bavail) * Number(s.bsize);
}

function mempalaceHere(a: MemoryAgentEnv): {
  path: string | null;
  version: string | null;
} {
  if (a.mempalace !== undefined) return a.mempalace();
  const env = a.env ?? process.env;
  const platform = process.platform as Platform;
  const found = resolveProgram("mempalace", {
    platform,
    pathEnv: env.PATH ?? "",
    pathExt: env.PATHEXT,
  });
  if (found === undefined) return { path: null, version: null };
  try {
    const inv = programInvocation(found, ["--version"], platform);
    const r = spawnSync(inv.command, inv.args, {
      encoding: "utf8",
      timeout: 15_000,
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
      windowsHide: true,
    });
    const m = /\d+\.\d+\.\d+/.exec(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
    return { path: found, version: m === null ? null : m[0] };
  } catch {
    return { path: found, version: null };
  }
}

function runRepairCommand(a: MemoryAgentEnv, archiveDir: string): void {
  const prog = mempalaceHere(a);
  if (prog.path === null)
    throw new MigrateError(
      "cannot run mempalace repair: mempalace program not found",
    );
  const platform = process.platform as Platform;
  const inv = programInvocation(prog.path, ["repair"], platform);
  const r = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    timeout: 300_000,
    env: {
      ...(a.env ?? process.env),
      MEMPALACE_PALACE_PATH: archiveDir,
    },
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    windowsHide: true,
  });
  if (r.status !== 0)
    throw new MigrateError(
      `mempalace repair failed (exit ${r.status}): ${(r.stderr || r.stdout || "").trim()}`,
    );
}

async function readTokenValue(
  a: MemoryAgentEnv,
  secretName: string,
): Promise<string | null> {
  if (a.token !== undefined) return a.token;
  try {
    return await readSecret(secretName, {
      ...a.secrets,
      home: a.home,
      env: a.env,
      fleetHome: a.fleetHome,
    });
  } catch {
    return null;
  }
}

async function hubHealthHere(a: MemoryAgentEnv): Promise<boolean> {
  if (a.hub !== undefined) return a.hub.health();
  const hub = readRecord(memOptsOf(a)).hub;
  if (hub === undefined) return false;
  return (await checkHealth(hub.address, 2000)).reachable;
}

function resolveSourceFile(a: MemoryAgentEnv, rel: string): string {
  const parts = checkRel(rel);
  const info = archiveInfoOf(a);
  if (parts[0] === "palace")
    return joinPath(native(), info.archiveDir, ...parts.slice(1));
  // side/<name>
  if (parts.length !== 2)
    throw new MigrateError(`not a side file path: ${rel}`);
  const name = parts[1] as string;
  for (const abs of info.sideFiles) {
    if (abs.split(/[\\/]/).pop() === name && existsSync(abs)) return abs;
  }
  const fallback = joinPath(native(), info.configDir, name);
  if (existsSync(fallback)) return fallback;
  throw new MigrateError(`side file not found: ${rel}`);
}

function pruneStagingExtras(stageDir: string, keepRels: Set<string>): number {
  const dataDir = joinPath(native(), stageDir, "data");
  if (!existsSync(dataDir)) return 0;
  let removed = 0;
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = joinPath(native(), dir, e.name);
      const rel = prefix === "" ? e.name : `${prefix}/${e.name}`;
      if (e.isDirectory()) walk(abs, rel);
      else if (e.isFile() && !keepRels.has(rel)) {
        unlinkSync(abs);
        removed++;
      }
    }
  };
  walk(dataDir, "");
  return removed;
}

function sideFilesNow(archiveDir: string, configDir: string): string[] {
  const out: string[] = [];
  for (const f of ARCHIVE_SIDE_FILES) {
    const full = joinPath(native(), archiveDir, f);
    if (existsSync(full)) out.push(full);
  }
  for (const f of CONFIG_SIDE_FILES) {
    const full = joinPath(native(), configDir, f);
    if (existsSync(full)) out.push(full);
  }
  return out;
}

/** Run one Memory Alpha migration operation on this machine's Sector. */
export async function memoryAgentOp(
  a: MemoryAgentEnv,
  op: string,
  args: Args = {},
  input: Buffer = Buffer.alloc(0),
): Promise<AgentReply> {
  const mo = memOptsOf(a);
  const info = archiveInfoOf(a);
  switch (op) {
    case "ma-probe": {
      const prog = mempalaceHere(a);
      const exists =
        existsSync(info.archiveDir) && statSync(info.archiveDir).isDirectory();
      const m = exists
        ? memoryManifestOf(info.archiveDir, info.sideFiles)
        : null;
      const rec = readRecord(mo);
      const route = readRoute(mo);
      const hubPort = rec.hub
        ? Number(new URL(rec.hub.address).port || HUB_PORT)
        : HUB_PORT;
      const tokenVal = await readTokenValue(a, route.token_secret);
      return {
        names: ownNames(a),
        platform: a.platform ?? process.platform,
        program: prog.path,
        version: prog.version,
        archive_path: info.archiveDir,
        config_dir: info.configDir,
        archive_exists: exists,
        archive_bytes: m?.bytes ?? 0,
        entry_count: m?.entry_count ?? null,
        side_files: info.sideFiles,
        free_bytes: a.freeBytes?.() ?? freeBytesAt(info.archiveDir),
        hub_running: await hubHealthHere(a),
        hub_port: hubPort,
        hub_address: rec.hub?.address ?? `http://127.0.0.1:${hubPort}`,
        hub_public_address: rec.hub?.public_address ?? null,
        token_secret: route.token_secret,
        has_token: tokenVal !== null,
      };
    }
    case "ma-hold-filing": {
      const reason =
        args.reason ??
        `Memory Alpha is being moved${args.to ? ` to ${args.to}` : ""}`;
      holdFiling(reason, { ...mo, to: args.to });
      return { held: true, waiting: readQueue(mo).length };
    }
    case "ma-release-filing": {
      const released = releaseFilingHold(mo);
      return { released, waiting: readQueue(mo).length };
    }
    case "ma-flush-queue": {
      const r: FlushResult = await flushQueue({
        ...mo,
        token: a.token,
        backend: a.secrets?.backend,
        openTunnel: a.openTunnel,
      });
      return r as unknown as AgentReply;
    }
    case "ma-hub-stop": {
      const rec = readRecord(mo).hub;
      const port = rec
        ? Number(new URL(rec.address).port || HUB_PORT)
        : HUB_PORT;
      const publicAddress = rec?.public_address ?? null;
      let was = false;
      if (a.hub !== undefined) {
        was = await a.hub.health();
        if (was) await a.hub.stop();
        releaseWriter(mo);
      } else {
        const ctrl = coreHubControl(
          {
            ...mo,
            out: () => {},
            err: () => {},
            connect: a.connect,
            backend: a.secrets?.backend,
          },
          () =>
            coreRunner({
              ...mo,
              out: () => {},
              err: () => {},
              connect: a.connect,
            }),
        );
        was = await ctrl.pause();
        releaseWriter(mo);
      }
      return { was_running: was, port, public_address: publicAddress };
    }
    case "ma-hub-start": {
      const port = Number(args.port || HUB_PORT);
      const publicAddress =
        args.public_address && args.public_address !== ""
          ? args.public_address
          : undefined;
      const route = readRoute(mo);
      const token = (await readTokenValue(a, route.token_secret)) ?? undefined;
      let address = `http://127.0.0.1:${port}`;
      let terminal: string | undefined;
      if (a.hub !== undefined) {
        if (readWriter(mo) !== undefined) releaseWriter(mo);
        claimWriter("hub", mo);
        try {
          const started = await a.hub.start(port, {
            publicAddress,
            token,
            archiveDir: info.archiveDir,
          });
          address = started.address;
          terminal = started.terminal;
          const hub: HubRecord = {
            address,
            ...(publicAddress === undefined
              ? {}
              : { public_address: publicAddress }),
            ...(terminal === undefined ? {} : { terminal }),
            started_at: (a.now?.() ?? new Date()).toISOString(),
          };
          patchRecord(mo, { hub });
        } catch (e) {
          releaseWriter(mo);
          throw e;
        }
      } else {
        if (readWriter(mo) !== undefined) releaseWriter(mo);
        const hub = await startHub(
          coreRunner({
            ...mo,
            out: () => {},
            err: () => {},
            connect: a.connect,
          }),
          {
            ...mo,
            port,
            publicAddress,
            token:
              token ?? (await hubToken({ ...mo, backend: a.secrets?.backend })),
          },
        );
        address = hub.address;
        terminal = hub.terminal;
      }
      const until = Date.now() + (a.startWaitSeconds ?? 15) * 1000;
      let up = await hubHealthHere(a);
      while (!up && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 200));
        up = await hubHealthHere(a);
      }
      let hubEntryCount: number | null = null;
      let indexError: string | null = null;
      if (up) {
        try {
          const st =
            a.hub?.status !== undefined
              ? await a.hub.status()
              : await callHub(address, "mempalace_status", {}, { token });
          if (
            st !== null &&
            typeof st === "object" &&
            typeof (st as { total_drawers?: unknown }).total_drawers ===
              "number"
          ) {
            hubEntryCount = (st as { total_drawers: number }).total_drawers;
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (/index|corrupt|repair|sqlite|chroma/i.test(msg)) indexError = msg;
        }
      }
      return {
        running: up,
        address,
        port,
        terminal: terminal ?? null,
        hub_entry_count: hubEntryCount,
        index_error: indexError,
      };
    }
    case "ma-manifest": {
      const m =
        args.staging === "1"
          ? stagingManifestOf(stagingOf(info.archiveDir))
          : memoryManifestOf(info.archiveDir, info.sideFiles);
      return m as unknown as AgentReply;
    }
    case "ma-read": {
      const f = resolveSourceFile(a, args.rel ?? "");
      const offset = Number(args.offset ?? "0");
      const length = Number(args.length ?? String(MEMORY_CHUNK_BYTES));
      const fd = openSync(f, "r");
      try {
        const buf = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const n = readSync(fd, buf, got, length - got, offset + got);
          if (n === 0) break;
          got += n;
        }
        return { data: buf.subarray(0, got).toString("base64"), length: got };
      } finally {
        closeSync(fd);
      }
    }
    case "ma-recv-manifest": {
      const stage = stagingOf(info.archiveDir);
      return receiveManifest(stage) as unknown as AgentReply;
    }
    case "ma-recv-chunk": {
      const stage = stagingOf(info.archiveDir);
      const done = receiveChunk(
        stage,
        {
          rel: args.rel ?? "",
          offset: Number(args.offset ?? "0"),
          total: Number(args.total ?? "0"),
          sha256: args.sha256 ?? "",
          mtime: Number(args.mtime ?? "0"),
        },
        input,
      );
      return { ok: true, done, bytes: input.length };
    }
    case "ma-prune-staging": {
      const stage = stagingOf(info.archiveDir);
      const keep = new Set(JSON.parse(input.toString("utf8")) as string[]);
      const removed = pruneStagingExtras(stage, keep);
      return { removed };
    }
    case "ma-unstage": {
      rmSync(stagingOf(info.archiveDir), { recursive: true, force: true });
      return { removed: true };
    }
    case "ma-promote": {
      const stage = stagingOf(info.archiveDir);
      const stagedPalace = joinPath(native(), stage, "data", "palace");
      const stagedSide = joinPath(native(), stage, "data", "side");
      if (!existsSync(stagedPalace))
        throw new MigrateError("no staged archive to put in place");
      const stamp = (a.now?.() ?? new Date())
        .toISOString()
        .replace(/[:.]/g, "-");
      let asideTo: string | null = null;
      if (
        existsSync(info.archiveDir) &&
        readdirSync(info.archiveDir).length > 0
      ) {
        asideTo = `${info.archiveDir}.pre-migrate-${stamp}`;
        renameSync(info.archiveDir, asideTo);
      } else {
        rmSync(info.archiveDir, { recursive: true, force: true });
      }
      mkdirSync(joinPath(native(), info.archiveDir, ".."), { recursive: true });
      renameSync(stagedPalace, info.archiveDir);

      mkdirSync(info.configDir, { recursive: true });
      if (existsSync(stagedSide)) {
        for (const e of readdirSync(stagedSide, { withFileTypes: true })) {
          if (!e.isFile()) continue;
          const srcFile = joinPath(native(), stagedSide, e.name);
          const dstFile = joinPath(native(), info.configDir, e.name);
          if (e.name === "config.json") {
            // Preserve all MemPalace settings from the source config.json, but point palace_path
            // at the destination's archive folder (never the source OS's path).
            let merged: Record<string, unknown> = {};
            try {
              const parsed = JSON.parse(readFileSync(srcFile, "utf8"));
              if (
                parsed !== null &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              )
                merged = parsed as Record<string, unknown>;
            } catch {
              merged = {};
            }
            merged.palace_path = info.archiveDir;
            const tmp = `${dstFile}.${process.pid}.tmp`;
            writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`);
            renameSync(tmp, dstFile);
          } else {
            if (existsSync(dstFile))
              renameSync(dstFile, `${dstFile}.pre-migrate-${stamp}`);
            renameSync(srcFile, dstFile);
          }
        }
      }
      // Always ensure MemPalace's own config.json names the destination archive path.
      writeMemPalaceArchivePath(info.archiveDir, mo);
      rmSync(stage, { recursive: true, force: true });
      const sides = sideFilesNow(info.archiveDir, info.configDir);
      return {
        set_aside: asideTo,
        archive_path: info.archiveDir,
        config_dir: info.configDir,
        side_files: sides,
      };
    }
    case "ma-verify-open": {
      const r =
        a.verifyArchive !== undefined
          ? await a.verifyArchive(info.archiveDir, info.configDir)
          : verifyArchiveOpens(info.archiveDir, info.configDir);
      return {
        ok: r.ok,
        ...(r.reason === undefined ? {} : { reason: r.reason }),
        entry_count: countArchiveEntries(info.archiveDir),
      };
    }
    case "ma-repair": {
      if (a.repairArchive !== undefined) {
        await a.repairArchive(info.archiveDir, info.configDir);
      } else {
        runRepairCommand(a, info.archiveDir);
      }
      return { repaired: true };
    }
    case "ma-token-get": {
      const name = args.name || DEFAULT_TOKEN_SECRET;
      const v = await readTokenValue(a, name);
      return { value: v };
    }
    case "ma-token-set": {
      const name = args.name || DEFAULT_TOKEN_SECRET;
      const value = input.toString("utf8").replace(/\r?\n$/, "");
      await storeSecret(name, value, {
        ...a.secrets,
        home: a.home,
        env: a.env,
        fleetHome: a.fleetHome,
        kind: "token",
      });
      return { stored: true };
    }
    case "ma-uses": {
      const home = fleetHomeOf(a);
      const s = readFleetSettings(home) ?? defaultFleetSettings(a.platform);
      const source = args.source ?? "";
      const own = args.self_source === "1";
      const uses =
        s.memory_alpha_sector === source ||
        (own && ownNames(a).includes(s.memory_alpha_sector));
      return {
        uses,
        names: ownNames(a),
        sector: s.memory_alpha_sector,
        memory_alpha: s.memory_alpha ?? null,
      };
    }
    case "ma-prepare-dest": {
      const home = fleetHomeOf(a);
      const prev = readFleetSettings(home) ?? defaultFleetSettings(a.platform);
      const prevSector = prev.memory_alpha_sector;
      const prevMa =
        prev.memory_alpha === undefined
          ? undefined
          : structuredClone(prev.memory_alpha);
      const to = args.to ?? "";
      const sides = sideFilesNow(info.archiveDir, info.configDir);
      const next: FleetSettings = {
        ...prev,
        memory_alpha_sector: to,
        memory_alpha: {
          ...(prev.memory_alpha ?? {}),
          archive_path: info.archiveDir,
          side_files: sides,
          adopted_at: (a.now?.() ?? new Date()).toISOString(),
        },
      };
      writeFleetSettings(home, next);
      return {
        previous_sector: prevSector,
        previous_memory_alpha: prevMa ?? null,
      };
    }
    case "ma-switch": {
      const home = fleetHomeOf(a);
      const prev = readFleetSettings(home) ?? defaultFleetSettings(a.platform);
      const prevSector = prev.memory_alpha_sector;
      const prevMa =
        prev.memory_alpha === undefined
          ? undefined
          : structuredClone(prev.memory_alpha);
      const to = args.to ?? "";
      const isSelf = args.self === "1";
      const hubAddress = args.hub_address ?? `http://127.0.0.1:${HUB_PORT}`;
      const hubPublic =
        args.hub_public_address && args.hub_public_address !== ""
          ? args.hub_public_address
          : undefined;
      const curMa = { ...(prev.memory_alpha ?? {}) } as Record<string, unknown>;
      if (isSelf) {
        // Destination keeps its adopted archive, side files, hub and any sync_hold.
        const next: FleetSettings = {
          ...prev,
          memory_alpha_sector: to,
          memory_alpha: curMa,
        };
        writeFleetSettings(home, next);
      } else {
        // Non-destination fleet (including the old source): point at the new Sector via route.
        const prevRoute = curMa.route as Partial<RouteRecord> | undefined;
        const route: RouteRecord =
          prevRoute?.mode === "tls"
            ? {
                mode: "tls",
                address: hubPublic?.startsWith("https://")
                  ? hubPublic
                  : prevRoute.address,
                ...(prevRoute.ca_file === undefined
                  ? {}
                  : { ca_file: prevRoute.ca_file }),
                ...(prevRoute.token_secret === undefined
                  ? {}
                  : { token_secret: prevRoute.token_secret }),
              }
            : {
                mode: "tunnel",
                address: hubAddress,
                ...(prevRoute?.token_secret === undefined
                  ? {}
                  : { token_secret: prevRoute.token_secret }),
              };
        const nextMa: Record<string, unknown> = { route };
        if (curMa.backup !== undefined) nextMa.backup = curMa.backup;
        const next: FleetSettings = {
          ...prev,
          memory_alpha_sector: to,
          memory_alpha: nextMa,
        };
        writeFleetSettings(home, next);
      }
      return {
        previous_sector: prevSector,
        previous_memory_alpha: prevMa ?? null,
      };
    }
    case "ma-restore": {
      const home = fleetHomeOf(a);
      const prev = readFleetSettings(home) ?? defaultFleetSettings(a.platform);
      const payload = JSON.parse(input.toString("utf8")) as {
        sector: string;
        memory_alpha: Record<string, unknown> | null;
      };
      const next: FleetSettings = {
        ...prev,
        memory_alpha_sector: payload.sector,
      };
      if (payload.memory_alpha === null || payload.memory_alpha === undefined)
        delete next.memory_alpha;
      else next.memory_alpha = payload.memory_alpha;
      writeFleetSettings(home, next);
      return { restored: true };
    }
    case "ma-check-sources": {
      const report = inspectArchiveSourcePaths(info.archiveDir, {
        platform: a.platform ?? (process.platform as Platform),
      });
      const rec = readRecord(mo);
      const existingHold = rec.sync_hold;
      const approve = args.approve === "1";
      const nowIso = (a.now?.() ?? new Date()).toISOString();
      const hold: SyncHold = {
        blocked: !approve,
        moved_at: args.moved_at ?? existingHold?.moved_at ?? nowIso,
        from: args.from ?? existingHold?.from ?? "",
        to: args.to ?? existingHold?.to ?? "",
        total_source_paths: report.total,
        missing_source_paths: report.missing.length,
        ...(report.missing.length > 0
          ? { sample_missing: report.missing.slice(0, 10) }
          : {}),
        ...(approve ? { checked_at: nowIso } : {}),
        reason: SYNC_HOLD_REASON,
      };
      patchRecord(mo, { sync_hold: hold });
      return {
        ...report,
        sync_blocked: hold.blocked,
      };
    }
    case "ma-backup-check": {
      const sinceMs = Date.parse(args.since ?? "");
      const rec = readBackupRecord(mo);
      const candidates: { at: string; sector: string | null }[] = [];
      if (rec.last?.at !== undefined) {
        candidates.push({ at: rec.last.at, sector: rec.last.sector ?? null });
      }
      const mark = receiveStatus(a.backupDest ?? backupDest(mo));
      if (mark?.at !== undefined) {
        candidates.push({ at: mark.at, sector: ownNames(a)[0] ?? null });
      }
      let latestAt: string | null = null;
      let latestMs = Number.NEGATIVE_INFINITY;
      let latestSector: string | null = null;
      for (const c of candidates) {
        const ms = Date.parse(c.at);
        if (Number.isFinite(ms) && ms > latestMs) {
          latestMs = ms;
          latestAt = c.at;
          latestSector = c.sector;
        }
      }
      const hasNewer =
        Number.isFinite(sinceMs) &&
        Number.isFinite(latestMs) &&
        latestMs > sinceMs;
      return {
        has_newer: hasNewer,
        latest_at: latestAt,
        sector: latestSector,
        backup_sector: rec.sector ?? null,
      };
    }
    case "ma-remove-data": {
      if (await hubHealthHere(a))
        throw new MigrateError(
          "the Memory Alpha hub is running here; stop it first",
        );
      const targetArchive = args.archive_path || info.archiveDir;
      rmSync(targetArchive, { recursive: true, force: true });
      const kg = joinPath(native(), info.configDir, "knowledge_graph.sqlite3");
      if (existsSync(kg)) unlinkSync(kg);
      const cfg = joinPath(native(), info.configDir, "config.json");
      if (existsSync(cfg)) {
        try {
          const parsed = JSON.parse(readFileSync(cfg, "utf8")) as Record<
            string,
            unknown
          >;
          if (parsed.palace_path === targetArchive) {
            delete parsed.palace_path;
            if (Object.keys(parsed).length === 0) unlinkSync(cfg);
            else writeFileSync(cfg, `${JSON.stringify(parsed, null, 2)}\n`);
          }
        } catch {
          // leave unreadable config untouched
        }
      }
      return { removed: targetArchive };
    }
    default:
      throw new MigrateError(`unknown Memory Alpha migrate step: ${op}`);
  }
}

// ---------------------------------------------------------------------------
// Migration state & planned steps

export interface MemoryFleetSwitch {
  name: string;
  previous_sector: string;
  previous_memory_alpha: Record<string, unknown> | null;
}

export interface MemoryMigrationState {
  v: 1;
  service: typeof MEMORY_SERVICE;
  mode: "move";
  phase: "switched" | "undone" | "finished";
  from: string;
  to: string;
  started: string;
  completed: string;
  source_archive_path: string;
  source_config_dir: string;
  dest_archive_path: string;
  dest_config_dir: string;
  dest_set_aside: string | null;
  source_was_running: boolean;
  hub_port: number;
  hub_public_address: string | null;
  entry_count: number | null;
  repaired: boolean;
  copied_bytes: number;
  copy_ms: number;
  estimated_32gb_seconds: number | null;
  sync_ran: false;
  sync_blocked: boolean;
  source_paths: { total: number; missing: number };
  fleets: MemoryFleetSwitch[];
  unreachable: { name: string; reason: string }[];
}

export function memoryPlannedSteps(from: string, to: string): string[] {
  return [
    `check ${to}: the mempalace program (no older than ${from}'s), free disk for the archive, and its fleetctl answers`,
    `check ${from}: the Memory Alpha archive exists and can be read`,
    `hold filing in every fleet so new entries queue in each fleet's ledger folder`,
    `stop the Memory Alpha hub in ${from} so nothing holds the archive; its copy is left untouched`,
    `copy the archive folder and its side files from ${from} to ${to} through herdr-core (resuming any partial copy)`,
    `compare every file's checksum, SQLite row counts and entry count; stop here and put everything back if they differ`,
    `set MemPalace's own archive path in ${to} and verify the archive opens (running mempalace repair if the index needs rebuilding)`,
    `start the Memory Alpha hub in ${to} (without running mempalace sync until recorded source paths are checked)`,
    `set the Memory Alpha setting of every fleet to ${to}; name any fleet that cannot be reached`,
    `release the filing hold and send every fleet's queued entries in order`,
    `leave ${from}'s copy untouched: --undo switches back to it, --finish removes it only after asking and only when a backup newer than the move exists`,
  ];
}

interface MemoryProbe extends AgentReply {
  names: string[];
  platform: string;
  program: string | null;
  version: string | null;
  archive_path: string;
  config_dir: string;
  archive_exists: boolean;
  archive_bytes: number;
  entry_count: number | null;
  side_files: string[];
  free_bytes: number;
  hub_running: boolean;
  hub_port: number;
  hub_address: string;
  hub_public_address: string | null;
  token_secret: string;
  has_token: boolean;
}

function memoryRefusals(
  src: MemoryProbe,
  dst: MemoryProbe,
  from: string,
  to: string,
): string[] {
  const bad: string[] = [];
  if (dst.program === null)
    bad.push(`${to} does not have the mempalace program`);
  else if (
    dst.version !== null &&
    src.version !== null &&
    compareVersions(dst.version, src.version) < 0
  )
    bad.push(
      `${to} has mempalace ${dst.version}, older than ${from}'s ${src.version}`,
    );
  const need =
    src.archive_bytes + Math.ceil(src.archive_bytes * 0.1) + MARGIN_BYTES;
  if (dst.free_bytes < need)
    bad.push(
      `${to} has ${dst.free_bytes} bytes free, ${need} are needed for the archive`,
    );
  if (!src.archive_exists)
    bad.push(
      `${from} has no Memory Alpha archive to move (${src.archive_path})`,
    );
  return bad;
}

function line(o: MigrateOptions, f: { json: boolean }, text: string): void {
  if (!f.json) o.out(text);
}

async function reach(ctx: Ctx, name: string): Promise<Endpoint> {
  const e = await ctx.endpoint(name);
  if (e === null) throw new MigrateError(`Sector ${name} cannot be reached`);
  return e;
}

interface CopyStats {
  sent_files: number;
  skipped_files: number;
  resumed_files: number;
  sent_bytes: number;
  elapsed_ms: number;
}

/** Resumable chunked copy of the archive and its side files from `src` to `dst` staging. */
async function copyMemoryArchive(
  src: Endpoint,
  dst: Endpoint,
  manifest: MemoryManifest,
  chunkBytes: number,
): Promise<CopyStats> {
  const t0 = Date.now();
  const remote = (await dst.call(
    "ma-recv-manifest",
  )) as unknown as RemoteManifest;
  let sentFiles = 0;
  let skippedFiles = 0;
  let resumedFiles = 0;
  let sentBytes = 0;

  for (const file of manifest.files) {
    const have = remote.files[file.rel];
    if (
      have !== undefined &&
      have.size === file.size &&
      have.sha256 === file.sha256
    ) {
      skippedFiles++;
      continue;
    }
    const part = remote.parts[file.rel];
    let offset =
      part !== undefined && part.sha256 === file.sha256 && part.size < file.size
        ? part.size
        : 0;
    const resumed = offset > 0;
    let restarted = false;
    for (;;) {
      const length = Math.min(chunkBytes, Math.max(0, file.size - offset));
      const data =
        length === 0
          ? Buffer.alloc(0)
          : Buffer.from(
              String(
                (
                  await src.call("ma-read", {
                    rel: file.rel,
                    offset: String(offset),
                    length: String(length),
                  })
                ).data,
              ),
              "base64",
            );
      try {
        await dst.call(
          "ma-recv-chunk",
          {
            rel: file.rel,
            offset: String(offset),
            total: String(file.size),
            sha256: file.sha256,
            mtime: String(file.mtime),
          },
          data,
        );
      } catch (e) {
        if (
          !restarted &&
          offset > 0 &&
          e instanceof MigrateError &&
          /offset mismatch/.test(e.message)
        ) {
          restarted = true;
          offset = 0;
          continue;
        }
        throw e;
      }
      sentBytes += data.length;
      offset += data.length;
      if (offset >= file.size) break;
    }
    sentFiles++;
    if (resumed) resumedFiles++;
  }
  return {
    sent_files: sentFiles,
    skipped_files: skippedFiles,
    resumed_files: resumedFiles,
    sent_bytes: sentBytes,
    elapsed_ms: Math.max(1, Date.now() - t0),
  };
}

// ---------------------------------------------------------------------------
// Move, undo, finish, check-sources

export async function moveMemoryAlpha(
  f: Flags,
  o: MigrateOptions,
  ctx: Ctx,
): Promise<number> {
  if (f.copy)
    throw new MigrateError(
      "Memory Alpha has one archive and one hub; --copy is for StarFleet Command only (use fleetctl memory backup for a backup copy)",
    );
  const to = f.to as string;
  const from = ctx.memoryCurrent.name;
  if (ctx.own.includes(to) && ctx.memoryCurrent.local)
    throw new MigrateError(`Memory Alpha already lives in ${to}`);
  if (to === from)
    throw new MigrateError(`Memory Alpha already lives in ${to}`);

  const steps = memoryPlannedSteps(from, to);
  const src = await reach(ctx, from);
  const dst = await reach(ctx, to);
  const sp = (await src.call("ma-probe")) as MemoryProbe;
  const dp = (await dst.call("ma-probe")) as MemoryProbe;
  const bad = memoryRefusals(sp, dp, from, to);

  if (f.dryRun) {
    if (f.json) {
      o.out(
        JSON.stringify({
          dry_run: true,
          service: MEMORY_SERVICE,
          from,
          to,
          archive_bytes: sp.archive_bytes,
          entry_count: sp.entry_count,
          steps,
          refused: bad,
        }),
      );
    } else {
      o.out(
        `dry run: nothing is changed. Moving Memory Alpha from ${from} to ${to} (${sp.archive_bytes} bytes) would take these steps:`,
      );
      for (const [i, text] of steps.entries()) o.out(`  ${i + 1}. ${text}`);
      for (const b of bad) o.err(`would refuse: ${b}`);
      if (bad.length === 0) o.out("the destination passes its checks");
    }
    return bad.length === 0 ? 0 : 1;
  }
  if (bad.length > 0)
    throw new MigrateError(`refusing the move: ${bad.join("; ")}`);

  const started = new Date().toISOString();
  const unreachable: { name: string; reason: string }[] = [];
  const using: { ep: Endpoint; self: boolean }[] = [];
  const everyone = new Map<string, Endpoint>([
    [src.name, src],
    [dst.name, dst],
  ]);

  const selfEp = await ctx.endpoint(ctx.selfName);
  if (selfEp !== null) everyone.set(selfEp.name, selfEp);
  for (const n of await ctx.others()) {
    if (everyone.has(n) || ctx.own.includes(n)) continue;
    const e = await ctx.endpoint(n);
    if (e === null) unreachable.push({ name: n, reason: "cannot be reached" });
    else everyone.set(n, e);
  }

  const seen = new Set<string>();
  for (const [, ep] of everyone) {
    if (seen.has(ep.name)) continue;
    seen.add(ep.name);
    try {
      const r = await ep.call("ma-uses", {
        source: from,
        self_source:
          ep.name === from || (ep.local && ctx.memoryCurrent.local) ? "1" : "0",
      });
      if (r.uses === true || ep.name === src.name || ep.name === dst.name)
        using.push({ ep, self: ep.name === to });
    } catch (e) {
      unreachable.push({
        name: ep.name,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const heldEps: Endpoint[] = [];
  const switched: MemoryFleetSwitch[] = [];
  let destPreparedPrev: {
    sector: string;
    memory_alpha: Record<string, unknown> | null;
  } | null = null;
  let wasRunning = false;
  let hubPort = sp.hub_port || HUB_PORT;
  let hubPublic: string | null = sp.hub_public_address;
  let destHubStarted = false;
  let promoted: string | null = null;
  let repaired = false;
  const chunkBytes = o.chunkBytes ?? MEMORY_CHUNK_BYTES;

  try {
    let n = 2;
    const step = (text: string): void => line(o, f, `step ${++n}: ${text}`);

    // 1. Hold filing in every fleet so new entries queue while the move runs.
    step(steps[2] as string);
    for (const u of using) {
      await u.ep.call("ma-hold-filing", {
        to,
        reason: `Memory Alpha is being moved from ${from} to ${to}`,
      });
      heldEps.push(u.ep);
    }

    // 2. Stop the hub in the source so nothing holds the archive.
    step(steps[3] as string);
    const stopRes = await src.call("ma-hub-stop");
    wasRunning = stopRes.was_running === true;
    if (typeof stopRes.port === "number" && stopRes.port > 0)
      hubPort = stopRes.port;
    if (typeof stopRes.public_address === "string")
      hubPublic = stopRes.public_address;

    // 3. Snapshot source manifest and copy resumable chunks through herdr-core.
    const manifest = (await src.call(
      "ma-manifest",
    )) as unknown as MemoryManifest;
    step(
      `copy ${manifest.files.length} files (${manifest.bytes} bytes) from ${from} to ${to}`,
    );
    const copyStats = await copyMemoryArchive(src, dst, manifest, chunkBytes);
    const est =
      copyStats.sent_bytes > 0
        ? estimateTransfer(copyStats.sent_bytes, copyStats.elapsed_ms)
        : null;

    // 4. Prune any stale files from an earlier interrupted run and verify checksums + counts.
    step("compare file checksums, SQLite row counts and entry count");
    await dst.call(
      "ma-prune-staging",
      {},
      Buffer.from(JSON.stringify(manifest.files.map((x) => x.rel))),
    );
    const copied = (await dst.call("ma-manifest", {
      staging: "1",
    })) as unknown as MemoryManifest;
    const diff = compareMemoryManifests(manifest, copied);
    if (diff.length > 0) {
      await dst.call("ma-unstage").catch(() => {});
      throw new MigrateError(
        `the copy does not match the source, nothing was switched: ${diff.slice(0, 5).join("; ")}`,
      );
    }

    // 5. Promote copy in destination and set MemPalace's own archive path.
    step(`set MemPalace's archive path in ${to} and verify the archive opens`);
    const promo = await dst.call("ma-promote");
    promoted = (promo.set_aside as string | null) ?? null;

    // Transfer bearer token from source secret store to destination (stdin/stdout only).
    if (sp.has_token) {
      const tk = await src.call("ma-token-get", { name: sp.token_secret });
      if (typeof tk.value === "string" && tk.value !== "") {
        await dst.call(
          "ma-token-set",
          { name: sp.token_secret },
          Buffer.from(tk.value, "utf8"),
        );
      }
    }

    // 6. Verify the archive opens on the destination; rebuild index with mempalace repair if not.
    let openCheck = await dst.call("ma-verify-open");
    if (openCheck.ok !== true) {
      step(
        `archive index did not open in ${to} (${String(openCheck.reason ?? "unreadable")}); running mempalace repair`,
      );
      await dst.call("ma-repair");
      repaired = true;
      openCheck = await dst.call("ma-verify-open");
      if (openCheck.ok !== true)
        throw new MigrateError(
          `archive in ${to} still did not open after mempalace repair: ${String(openCheck.reason ?? "unknown")}`,
        );
    }

    // 7. Prepare destination settings and start the hub in the destination.
    step(`start the Memory Alpha hub in ${to}`);
    const prep = await dst.call("ma-prepare-dest", { to });
    destPreparedPrev = {
      sector: String(prep.previous_sector),
      memory_alpha:
        (prep.previous_memory_alpha as Record<string, unknown> | null) ?? null,
    };

    let hubStart = await dst.call("ma-hub-start", {
      port: String(hubPort),
      ...(hubPublic ? { public_address: hubPublic } : {}),
    });
    destHubStarted = true;
    if (
      typeof hubStart.index_error === "string" &&
      hubStart.index_error !== ""
    ) {
      await dst.call("ma-hub-stop").catch(() => {});
      destHubStarted = false;
      await dst.call("ma-repair");
      repaired = true;
      hubStart = await dst.call("ma-hub-start", {
        port: String(hubPort),
        ...(hubPublic ? { public_address: hubPublic } : {}),
      });
      destHubStarted = true;
    }
    if (hubStart.running !== true)
      throw new MigrateError(
        `Memory Alpha hub did not answer in ${to} after it was started`,
      );
    if (
      manifest.entry_count !== null &&
      typeof hubStart.hub_entry_count === "number" &&
      hubStart.hub_entry_count !== manifest.entry_count
    ) {
      throw new MigrateError(
        `Memory Alpha hub in ${to} reports ${hubStart.hub_entry_count} entries, expected ${manifest.entry_count}`,
      );
    }
    const destHubAddress = String(
      hubStart.address ?? `http://127.0.0.1:${hubPort}`,
    );

    // 8. Check recorded source paths and block `mempalace sync` until verified.
    const completed = new Date().toISOString();
    const srcPaths = await dst.call("ma-check-sources", {
      approve: "0",
      moved_at: completed,
      from,
      to,
    });
    const sourcePathsSummary = {
      total: Number(srcPaths.total ?? 0),
      missing: Array.isArray(srcPaths.missing) ? srcPaths.missing.length : 0,
    };

    // 9. Switch every fleet's Memory Alpha setting to `to`.
    step("switch every fleet's Memory Alpha setting");
    for (const u of using) {
      const r = await u.ep.call("ma-switch", {
        to,
        self: u.self ? "1" : "0",
        hub_address: destHubAddress,
        ...(hubPublic ? { hub_public_address: hubPublic } : {}),
      });
      // For the destination fleet, its pre-move state was captured before ma-prepare-dest.
      if (u.self && destPreparedPrev !== null) {
        switched.push({
          name: u.ep.name,
          previous_sector: destPreparedPrev.sector,
          previous_memory_alpha: destPreparedPrev.memory_alpha,
        });
      } else {
        switched.push({
          name: u.ep.name,
          previous_sector: String(r.previous_sector),
          previous_memory_alpha:
            (r.previous_memory_alpha as Record<string, unknown> | null) ?? null,
        });
      }
    }

    const state: MemoryMigrationState = {
      v: 1,
      service: MEMORY_SERVICE,
      mode: "move",
      phase: "switched",
      from,
      to,
      started,
      completed,
      source_archive_path: sp.archive_path,
      source_config_dir: sp.config_dir,
      dest_archive_path: String(promo.archive_path ?? dp.archive_path),
      dest_config_dir: String(promo.config_dir ?? dp.config_dir),
      dest_set_aside: promoted,
      source_was_running: wasRunning,
      hub_port: hubPort,
      hub_public_address: hubPublic,
      entry_count: manifest.entry_count,
      repaired,
      copied_bytes: copyStats.sent_bytes,
      copy_ms: copyStats.elapsed_ms,
      estimated_32gb_seconds: est?.estimated_seconds ?? null,
      sync_ran: false,
      sync_blocked: true,
      source_paths: sourcePathsSummary,
      fleets: switched,
      unreachable,
    };
    writeAnyMigration(ctx.fleetHome, state);

    // 10. Release filing hold and flush every fleet's queued entries in order.
    step("release filing hold and send queued entries in order");
    const flushed: Record<string, FlushResult> = {};
    for (const u of using) {
      await u.ep.call("ma-release-filing");
      const fl = (await u.ep.call("ma-flush-queue")) as unknown as FlushResult;
      flushed[u.ep.name] = fl;
    }
    const totalFlushed = Object.values(flushed).reduce(
      (n, r) => n + r.sent.length,
      0,
    );

    const result = {
      service: MEMORY_SERVICE,
      mode: "move",
      from,
      to,
      switched: switched.map((x) => x.name),
      unreachable,
      entry_count: manifest.entry_count,
      repaired,
      copy: {
        sent_files: copyStats.sent_files,
        skipped_files: copyStats.skipped_files,
        resumed_files: copyStats.resumed_files,
        sent_bytes: copyStats.sent_bytes,
        elapsed_ms: copyStats.elapsed_ms,
        estimate_32gb: est,
      },
      flushed,
      flushed_total: totalFlushed,
      sync_ran: false,
      sync_blocked: true,
      source_paths: sourcePathsSummary,
      set_aside: promoted,
    };

    if (f.json) {
      o.out(JSON.stringify(result));
    } else {
      o.out(
        `Memory Alpha now lives in ${to}; ${from}'s copy is untouched and stopped. --undo goes back, --finish removes it after a newer backup.`,
      );
      if (repaired) o.out(`index rebuilt in ${to} with mempalace repair`);
      if (copyStats.resumed_files > 0 || copyStats.skipped_files > 0)
        o.out(
          `copy resumed: ${copyStats.resumed_files} resumed, ${copyStats.skipped_files} already in place, ${copyStats.sent_files} sent`,
        );
      if (est !== null)
        o.out(
          `transfer rate: ${est.mb_per_second} MiB/s (a 32 GiB archive at this rate would take ~${est.human})`,
        );
      if (totalFlushed > 0)
        o.out(
          `sent ${totalFlushed} queued entr${totalFlushed === 1 ? "y" : "ies"} in order`,
        );
      o.out(
        `mempalace sync was not run (${sourcePathsSummary.missing} of ${sourcePathsSummary.total} recorded source path(s) missing in ${to}); check paths with: fleetctl migrate memory-alpha --check-sources`,
      );
      for (const u of unreachable)
        o.err(
          `fleet ${u.name} could not be reached (${u.reason}); set it with: fleetctl --fleet ${u.name} memory designate ${to}`,
        );
      if (promoted !== null)
        o.out(`the archive already in ${to} was set aside at ${promoted}`);
    }
    return 0;
  } catch (e) {
    // Roll back: stop destination hub, restore switched fleets, restart source hub, release holds.
    // Note: staging dir is intentionally left intact if copy failed partway so the next run resumes.
    if (destHubStarted) await dst.call("ma-hub-stop").catch(() => {});
    for (const fs of switched) {
      const ep = everyone.get(fs.name);
      await ep
        ?.call(
          "ma-restore",
          {},
          Buffer.from(
            JSON.stringify({
              sector: fs.previous_sector,
              memory_alpha: fs.previous_memory_alpha,
            }),
          ),
        )
        .catch(() => {});
    }
    if (
      destPreparedPrev !== null &&
      !switched.some((x) => x.name === dst.name)
    ) {
      await dst
        .call("ma-restore", {}, Buffer.from(JSON.stringify(destPreparedPrev)))
        .catch(() => {});
    }
    if (wasRunning) {
      await src
        .call("ma-hub-start", {
          port: String(hubPort),
          ...(hubPublic ? { public_address: hubPublic } : {}),
        })
        .catch(() => {});
    }
    for (const ep of heldEps) {
      await ep.call("ma-release-filing").catch(() => {});
    }
    throw e;
  }
}

export async function undoMemoryAlpha(
  s: MemoryMigrationState,
  f: Flags,
  o: MigrateOptions,
  ctx: Ctx,
): Promise<number> {
  if (s.phase !== "switched")
    throw new MigrateError("there is no move to undo");
  const src = await reach(ctx, s.from);
  const dst = await reach(ctx, s.to);
  const eps: { fs: MemoryFleetSwitch; ep: Endpoint }[] = [];
  for (const fs of s.fleets) {
    const ep = await ctx.endpoint(fs.name);
    if (ep === null)
      throw new MigrateError(
        `fleet ${fs.name} cannot be reached to switch it back`,
      );
    eps.push({ fs, ep });
  }
  for (const { ep } of eps) {
    await ep.call("ma-hold-filing", {
      to: s.from,
      reason: `Memory Alpha is being switched back to ${s.from}`,
    });
  }
  try {
    await dst.call("ma-hub-stop");
    for (const { fs, ep } of eps) {
      await ep.call(
        "ma-restore",
        {},
        Buffer.from(
          JSON.stringify({
            sector: fs.previous_sector,
            memory_alpha: fs.previous_memory_alpha,
          }),
        ),
      );
    }
    if (s.source_was_running) {
      const r = await src.call("ma-hub-start", {
        port: String(s.hub_port),
        ...(s.hub_public_address
          ? { public_address: s.hub_public_address }
          : {}),
      });
      if (r.running !== true)
        throw new MigrateError(
          `Memory Alpha hub did not answer in ${s.from} after it was started`,
        );
    }
    writeAnyMigration(ctx.fleetHome, { ...s, phase: "undone" });
    for (const { ep } of eps) {
      await ep.call("ma-release-filing");
      await ep.call("ma-flush-queue").catch(() => {});
    }
  } catch (e) {
    for (const { ep } of eps)
      await ep.call("ma-release-filing").catch(() => {});
    throw e;
  }
  if (f.json)
    o.out(
      JSON.stringify({
        undone: true,
        service: MEMORY_SERVICE,
        restored: s.from,
        stopped: s.to,
      }),
    );
  else {
    o.out(
      `Memory Alpha is back in ${s.from}; ${s.to} is stopped and its copy is left there`,
    );
    o.out(
      `anything filed in ${s.to} since the move is not in ${s.from}'s copy`,
    );
  }
  return 0;
}

export async function finishMemoryAlpha(
  s: MemoryMigrationState,
  f: Flags,
  o: MigrateOptions,
  ctx: Ctx,
  askConfirm: (o: MigrateOptions, q: string) => Promise<boolean>,
): Promise<number> {
  if (s.phase !== "switched")
    throw new MigrateError("there is no finished move to remove the source of");
  const src = await reach(ctx, s.from);
  const dst = await reach(ctx, s.to);

  // Require a backup strictly newer than the move before asking or removing anything.
  const since = s.completed || s.started;
  let hasNewer = false;
  let latestAt: string | null = null;
  let backupSector: string | null = null;

  const dstCheck = await dst.call("ma-backup-check", { since });
  if (dstCheck.has_newer === true) {
    hasNewer = true;
    latestAt = String(dstCheck.latest_at ?? "");
    backupSector = (dstCheck.sector as string | null) ?? null;
  }
  if (!hasNewer) {
    const srcCheck = await src.call("ma-backup-check", { since });
    if (srcCheck.has_newer === true) {
      hasNewer = true;
      latestAt = String(srcCheck.latest_at ?? "");
      backupSector = (srcCheck.sector as string | null) ?? s.from;
    }
  }
  if (!hasNewer && typeof dstCheck.backup_sector === "string") {
    const bEp = await ctx.endpoint(dstCheck.backup_sector);
    if (bEp !== null) {
      const bCheck = await bEp
        .call("ma-backup-check", { since })
        .catch(() => null);
      if (bCheck?.has_newer === true) {
        hasNewer = true;
        latestAt = String(bCheck.latest_at ?? "");
        backupSector = dstCheck.backup_sector;
      }
    }
  }

  if (!hasNewer) {
    throw new MigrateError(
      `no backup of Memory Alpha newer than the move (${since}) exists; run: fleetctl --fleet ${s.to} memory backup`,
    );
  }

  const ok =
    f.yes ||
    (await askConfirm(
      o,
      `remove Memory Alpha's old archive in ${s.from} (${s.source_archive_path})? A backup from ${latestAt}${backupSector ? ` in ${backupSector}` : ""} exists. After this --undo no longer works`,
    ));
  if (!ok) {
    o.err("nothing removed");
    return 1;
  }
  await src.call("ma-remove-data", { archive_path: s.source_archive_path });
  writeAnyMigration(ctx.fleetHome, { ...s, phase: "finished" });
  if (f.json)
    o.out(
      JSON.stringify({
        finished: true,
        service: MEMORY_SERVICE,
        removed: s.source_archive_path,
        backup_at: latestAt,
      }),
    );
  else o.out(`removed the old Memory Alpha archive in ${s.from}`);
  return 0;
}

/** Check recorded source paths on the designated Sector and optionally clear the sync hold. */
export async function checkMemorySources(
  f: Flags,
  o: MigrateOptions,
  ctx: Ctx,
): Promise<number> {
  const target = f.to ?? ctx.memoryCurrent.name;
  const ep = await reach(ctx, target);
  const r = await ep.call("ma-check-sources", {
    approve: f.approve ? "1" : "0",
  });
  const missing = (r.missing as string[]) ?? [];
  const total = Number(r.total ?? 0);
  const existing = Number(r.existing ?? 0);
  const syncBlocked = r.sync_blocked === true;
  if (f.json) {
    o.out(
      JSON.stringify({
        sector: target,
        total,
        existing,
        missing,
        safe_to_sync: missing.length === 0,
        sync_blocked: syncBlocked,
      }),
    );
  } else {
    o.out(
      `recorded source paths in ${target}: ${existing} of ${total} exist here, ${missing.length} missing`,
    );
    for (const p of missing.slice(0, 10)) o.out(`  missing: ${p}`);
    o.out(
      syncBlocked
        ? "mempalace sync remains blocked until paths are checked and approved with --check-sources --approve"
        : "sync hold cleared; mempalace sync may now be run if paths are ready",
    );
  }
  return 0;
}
