// Memory Alpha (plan task 87): one MemPalace archive for every fleet, held in the Sector the
// Fleet Admiral designates (the Windows PC at first). This module adopts the archive where
// MemPalace's own settings say it is, names a Star Sector for each Planet and a Deck for each
// Space Station, keeps the one hub (MemPalace's serve command) as a kept terminal, and refuses
// a second writer, because an archive allows one writing process. It only READS the archive's
// location and side files: it never writes, mines or rebuilds the archive. Standard library
// only.
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  defaultFleetSettings,
  type FleetHomeOptions,
  type FleetSettings,
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { childrenOf, readPlan } from "./plan-store.ts";
import { listSectors } from "./sector.ts";
import {
  DEFAULT_PAIRED_SECTORS,
  localSectorName,
  pairedSectors,
} from "./sector-names.ts";
import { refuseRealWrite } from "./test-guard.ts";

export class MemoryError extends Error {}

export const HUB_PORT = 8765;
export const HUB_TERMINAL_NAME = "memory-alpha-hub";
export const WRITER_FILE = "memory-alpha-writer.json";
/** Side files MemPalace keeps beside the archive; adopted along with it when present. */
const ARCHIVE_SIDE_FILES = ["chroma.sqlite3"];
const CONFIG_SIDE_FILES = ["config.json", "knowledge_graph.sqlite3"];

export interface StarSector {
  name: string;
  spacedock: string;
  planet: string;
  decks: { name: string; station: string }[];
}

export interface HubRecord {
  /** Loopback address the hub was started on (on the designated Sector). */
  address: string;
  /** Address other Sectors use, when set (for example the Windows PC's LAN address). */
  public_address?: string;
  terminal?: string;
  started_at?: string;
}

export interface SyncHold {
  blocked: boolean;
  moved_at: string;
  from: string;
  to: string;
  total_source_paths: number;
  missing_source_paths: number;
  sample_missing?: string[];
  checked_at?: string;
  reason: string;
}

export interface MemoryAlphaRecord {
  archive_path?: string;
  side_files?: string[];
  adopted_at?: string;
  hub?: HubRecord;
  sync_hold?: SyncHold;
}

/** Merge fields into the `memory_alpha` settings (routes and backups of plan task 116 use it). */
export function patchRecord(
  o: MemoryOptions,
  patch: Record<string, unknown>,
): void {
  saveRecord(o, patch as Partial<MemoryAlphaRecord>);
}

export interface MemoryOptions extends FleetHomeOptions {
  env?: Record<string, string | undefined>;
  /** How to reach the core for the machine list; default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

function running(o: MemoryOptions) {
  return { platform: process.platform as Platform, home: o.home ?? homedir() };
}

function homeDirOf(o: MemoryOptions): string {
  return getFleetHome(o);
}

function loadSettings(o: MemoryOptions): FleetSettings {
  return readFleetSettings(homeDirOf(o)) ?? defaultFleetSettings();
}

export function readRecord(o: MemoryOptions = {}): MemoryAlphaRecord {
  return (loadSettings(o).memory_alpha ?? {}) as MemoryAlphaRecord;
}

function saveRecord(
  o: MemoryOptions,
  patch: Partial<MemoryAlphaRecord>,
  sector?: string,
): void {
  const s = loadSettings(o);
  const next: FleetSettings = {
    ...s,
    ...(sector === undefined ? {} : { memory_alpha_sector: sector }),
    memory_alpha: { ...(s.memory_alpha ?? {}), ...patch },
  };
  writeFleetSettings(homeDirOf(o), next);
}

/**
 * The name of the Sector this machine is (ADR 0003): the fleet setting `sector`, else `windows`
 * or `macos` from the running system, else the fleet's name, else the host name. Never null, so
 * a Linux Sector has a name too.
 */
export function localSector(o: MemoryOptions = {}): string {
  return localSectorName({
    platform: o.platform ?? process.platform,
    settings: loadSettings(o),
  });
}

/** The fleet's paired Sectors (the setting `paired_sectors`, default `windows` and `macos`). */
export function fleetSectors(o: MemoryOptions = {}): string[] {
  return pairedSectors(loadSettings(o));
}

/** True when this machine is the designated Sector. */
export function isDesignatedHere(o: MemoryOptions = {}): boolean {
  return loadSettings(o).memory_alpha_sector === localSector(o);
}

/** The Sectors every fleet knows without a core: the default paired Sectors (ADR 0003). */
export const BUILTIN_SECTORS = DEFAULT_PAIRED_SECTORS;

/**
 * Record the designated Sector in this fleet's settings. `windows`, `macos`, this machine's own
 * Sector name and the fleet's `paired_sectors` are stored without asking anything (ADR 0003: the
 * core's machine list never holds the machine it runs on). Any other name must be in the core's
 * machine list (herdr-core's machines are the only machine list), and a name the core does not
 * know is refused, so a wrong word never ends up in the settings (B25r). Without a running core
 * such a name cannot be checked and is refused too.
 */
export async function designate(
  sector: string,
  o: MemoryOptions = {},
): Promise<void> {
  if (sector.startsWith("-"))
    throw new MemoryError(`unknown option: ${sector}`);
  if (!/^[A-Za-z0-9._-]+$/.test(sector))
    throw new MemoryError(`not a Sector name: ${sector}`);
  const known = new Set([
    ...BUILTIN_SECTORS,
    ...fleetSectors(o),
    localSector(o),
  ]);
  if (known.has(sector)) {
    saveRecord(o, {}, sector);
    return;
  }
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const { machines } = await listSectors(client);
    const names = machines.map((m) => m.name);
    if (!names.includes(sector))
      throw new MemoryError(
        `not a known Sector: ${sector}; the core knows: ${names.length === 0 ? "none" : names.join(", ")}`,
      );
  } catch (e) {
    if (e instanceof HcCoreNotRunningError)
      throw new MemoryError(
        `not a known Sector: ${sector}; no core is running to check the machine list (${[...known].join(", ")} need none)`,
      );
    throw e;
  } finally {
    session?.close();
  }
  saveRecord(o, {}, sector);
}

export interface MemPalaceSettings {
  archivePath: string;
  /** Where the path came from: the environment, MemPalace's settings file, or its default. */
  source: "env" | "settings" | "default";
  configDir: string;
}

/**
 * Where MemPalace's own settings say the archive is. Order: MEMPALACE_PALACE_PATH, then
 * `palace_path` in `<home>/.mempalace/config.json`, then MemPalace's default `<home>/.mempalace/palace`.
 * Read only.
 */
export function readMemPalaceSettings(
  o: MemoryOptions = {},
): MemPalaceSettings {
  const p = running(o);
  const env = o.env ?? process.env;
  const configDir = joinPath(p, p.home, ".mempalace");
  const fromEnv = env.MEMPALACE_PALACE_PATH;
  if (fromEnv !== undefined && fromEnv.trim() !== "")
    return { archivePath: normalizePath(fromEnv, p), source: "env", configDir };
  const file = joinPath(p, configDir, "config.json");
  if (existsSync(file)) {
    try {
      const v = JSON.parse(readFileSync(file, "utf8")) as {
        palace_path?: unknown;
      };
      if (typeof v.palace_path === "string" && v.palace_path.trim() !== "")
        return {
          archivePath: normalizePath(v.palace_path, p),
          source: "settings",
          configDir,
        };
    } catch {
      throw new MemoryError(`${file} is not valid JSON`);
    }
  }
  return {
    archivePath: joinPath(p, configDir, "palace"),
    source: "default",
    configDir,
  };
}

/**
 * Set `palace_path` in MemPalace's own `<home>/.mempalace/config.json`, preserving every other
 * setting already in that file. Used when moving Memory Alpha to a new Sector.
 */
export function writeMemPalaceArchivePath(
  archivePath: string,
  o: MemoryOptions = {},
): { configFile: string; archivePath: string; previous: string | null } {
  const p = running(o);
  const configDir = joinPath(p, p.home, ".mempalace");
  const configFile = joinPath(p, configDir, "config.json");
  const normalized = normalizePath(archivePath, p);
  let doc: Record<string, unknown> = {};
  let previous: string | null = null;
  if (existsSync(configFile)) {
    try {
      const parsed = JSON.parse(readFileSync(configFile, "utf8"));
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        doc = parsed as Record<string, unknown>;
        if (typeof doc.palace_path === "string") previous = doc.palace_path;
      }
    } catch {
      doc = {};
    }
  }
  mkdirSync(configDir, { recursive: true });
  doc.palace_path = normalized;
  const tmp = `${configFile}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(tmp, configFile);
  return { configFile, archivePath: normalized, previous };
}

const ENTRY_TABLES = ["drawers", "embeddings", "entries"] as const;

/**
 * Count entries stored in `chroma.sqlite3` inside `archivePath` (read only).
 * Returns null when the file does not exist or is not a readable SQLite database with an entries table.
 */
export function countArchiveEntries(archivePath: string): number | null {
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, archivePath, "chroma.sqlite3");
  if (!existsSync(file)) return null;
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
    for (const name of ENTRY_TABLES) {
      if (!tables.has(name)) continue;
      const row = db.query(`SELECT COUNT(*) AS n FROM "${name}"`).get() as {
        n: number;
      };
      return row.n;
    }
    return null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Adopt the archive MemPalace's settings name, on the designated Sector. Never creates or writes it. */
export function adopt(o: MemoryOptions & { archivePath?: string } = {}): {
  archive_path: string;
  side_files: string[];
  source: string;
} {
  const p = running(o);
  let archive: string;
  let source: string;
  let configDir: string | undefined;
  if (o.archivePath !== undefined) {
    archive = normalizePath(o.archivePath, p);
    source = "given";
  } else {
    if (!isDesignatedHere(o))
      throw new MemoryError(
        `this Sector is not the designated one (${loadSettings(o).memory_alpha_sector}); adopt there with fleetctl --fleet <sector> memory adopt, or pass --archive`,
      );
    const m = readMemPalaceSettings(o);
    archive = m.archivePath;
    source = m.source;
    configDir = m.configDir;
  }
  if (!existsSync(archive) || !statSync(archive).isDirectory())
    throw new MemoryError(
      `no archive at ${archive}: not adopted (a new one is never started)`,
    );
  const side = ARCHIVE_SIDE_FILES.map((f) => joinPath(p, archive, f));
  if (configDir !== undefined)
    for (const f of CONFIG_SIDE_FILES) side.push(joinPath(p, configDir, f));
  const side_files = side.filter((f) => existsSync(f));
  saveRecord(o, {
    archive_path: archive,
    side_files,
    adopted_at: new Date().toISOString(),
  });
  return { archive_path: archive, side_files, source };
}

/** `<spacedock>-<id>` in lowercase with dots as dashes: `fleetcommand-p2`, `fleetcommand-p2-ss3`. */
export function starSectorName(spacedock: string, planet: string): string {
  return nameFor(spacedock, planet);
}

export function nameFor(spacedock: string, id: string): string {
  return `${spacedock}-${id}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** One Star Sector per Planet of each commissioned spacedock, one Deck per Space Station. */
export function deriveNames(o: MemoryOptions = {}): StarSector[] {
  const out: StarSector[] = [];
  for (const sd of listSpacedocks(o)) {
    if (!sd.exists) continue;
    let plan: ReturnType<typeof readPlan>;
    try {
      plan = readPlan(sd.path, { platform: o.platform, home: o.home });
    } catch {
      continue;
    }
    if (plan === undefined) continue;
    for (const planet of plan.items.filter((i) => i.level === "epic")) {
      out.push({
        name: nameFor(sd.name, planet.id),
        spacedock: sd.name,
        planet: planet.id,
        decks: childrenOf(plan, planet.id)
          .filter((i) => i.level === "feature")
          .map((i) => ({ name: nameFor(sd.name, i.id), station: i.id })),
      });
    }
  }
  return out;
}

export interface HealthResult {
  reachable: boolean;
  status?: number;
  reason?: string;
}

/** GET <address>/healthz (no token); never sends anything else to the hub. */
export async function checkHealth(
  address: string,
  timeoutMs = 3000,
  fetchFn: typeof fetch = fetch,
): Promise<HealthResult> {
  try {
    const r = await fetchFn(`${address.replace(/\/+$/, "")}/healthz`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return r.ok
      ? { reachable: true, status: r.status }
      : { reachable: false, status: r.status, reason: `HTTP ${r.status}` };
  } catch (e) {
    return {
      reachable: false,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

function writerFile(o: MemoryOptions): string {
  return joinPath(
    { platform: process.platform as Platform },
    homeDirOf(o),
    WRITER_FILE,
  );
}

export interface WriterClaim {
  holder: string;
  terminal?: string;
  at: string;
}

export function readWriter(o: MemoryOptions = {}): WriterClaim | undefined {
  const f = writerFile(o);
  if (!existsSync(f)) return undefined;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as WriterClaim;
  } catch {
    return undefined;
  }
}

/**
 * Claim the one writing seat. Only the hub may write Memory Alpha, only on the designated
 * Sector, and only once: any other writer, and a second hub, is refused.
 */
export function claimWriter(
  holder: string,
  o: MemoryOptions & { terminal?: string } = {},
): WriterClaim {
  const designated = loadSettings(o).memory_alpha_sector;
  const hub = readRecord(o).hub;
  if (!isDesignatedHere(o))
    throw new MemoryError(
      `refused: Memory Alpha is written only on the ${designated} Sector${hub ? `, through its hub at ${hub.public_address ?? hub.address}` : ""}`,
    );
  if (holder !== "hub")
    throw new MemoryError(
      `refused: Memory Alpha allows one writing process, the hub${hub ? ` at ${hub.address}` : ""}; write through it, not as ${holder}`,
    );
  const claim: WriterClaim = {
    holder,
    at: new Date().toISOString(),
    ...(o.terminal === undefined ? {} : { terminal: o.terminal }),
  };
  try {
    refuseRealWrite(writerFile(o), "the real fleet home");
    writeFileSync(writerFile(o), `${JSON.stringify(claim)}\n`, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      const cur = readWriter(o);
      throw new MemoryError(
        `refused: Memory Alpha already has its one writer (${cur?.holder ?? "unknown"}${cur?.terminal ? ` in ${cur.terminal}` : ""})`,
      );
    }
    throw e;
  }
  return claim;
}

export function releaseWriter(o: MemoryOptions = {}): boolean {
  const f = writerFile(o);
  if (!existsSync(f)) return false;
  unlinkSync(f);
  return true;
}

/** Starts a kept terminal on a Sector; `terminal.run` with keep in the real thing. */
export type RunKept = (
  argv: string[],
  opts: { on: string | null; name: string; env?: Record<string, string> },
) => Promise<{ address: string }>;

export function hubArgv(port: number): string[] {
  // Loopback only; the idle shutdown is off (0) so the hub stays up between requests.
  return [
    "mempalace",
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--idle-timeout",
    "0",
  ];
}

/**
 * Start the one hub as a kept terminal in the designated Sector and record its address.
 * Refused when a hub is already claimed. `on` is null when the designated Sector is this one.
 */
export async function startHub(
  run: RunKept,
  o: MemoryOptions & {
    port?: number;
    publicAddress?: string;
    /** The bearer token the hub requires; it travels in the terminal's environment, never argv. */
    token?: string;
  } = {},
): Promise<HubRecord> {
  const port = o.port ?? HUB_PORT;
  const settings = loadSettings(o);
  claimWriter("hub", o);
  try {
    const on = isDesignatedHere(o) ? null : settings.memory_alpha_sector;
    const t = await run(hubArgv(port), {
      on,
      name: HUB_TERMINAL_NAME,
      ...(o.token === undefined
        ? {}
        : { env: { MEMPALACE_MCP_HTTP_TOKEN: o.token } }),
    });
    const hub: HubRecord = {
      address: `http://127.0.0.1:${port}`,
      ...(o.publicAddress === undefined
        ? {}
        : { public_address: o.publicAddress }),
      terminal: t.address,
      started_at: new Date().toISOString(),
    };
    saveRecord(o, { hub });
    refuseRealWrite(writerFile(o), "the real fleet home");
    writeFileSync(
      writerFile(o),
      `${JSON.stringify({ holder: "hub", terminal: t.address, at: hub.started_at })}\n`,
    );
    return hub;
  } catch (e) {
    releaseWriter(o);
    throw e;
  }
}

export interface MemoryStatus {
  designated_sector: string;
  this_sector: string | null;
  archive: {
    path: string | null;
    exists: boolean | null;
    side_files: string[];
    adopted_at?: string;
    entry_count?: number;
  };
  hub: {
    count: number;
    address: string | null;
    public_address?: string;
    terminal?: string;
    reachable: boolean | null;
    reason?: string;
  };
  writer: { allowed: "hub"; current: string | null };
  star_sectors: StarSector[];
  sync_blocked?: boolean;
}

/** The status `fleetctl memory status` prints. */
export async function memoryStatus(
  o: MemoryOptions & { fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<MemoryStatus> {
  const s = loadSettings(o);
  const rec = (s.memory_alpha ?? {}) as MemoryAlphaRecord;
  const here = isDesignatedHere(o);
  const hub = rec.hub;
  const target =
    hub === undefined
      ? undefined
      : here
        ? hub.address
        : (hub.public_address ?? hub.address);
  const health =
    target === undefined
      ? undefined
      : await checkHealth(target, o.timeoutMs, o.fetchFn);
  const archiveExists =
    rec.archive_path === undefined || !here
      ? null
      : existsSync(rec.archive_path);
  const entryCount =
    archiveExists === true && rec.archive_path !== undefined
      ? countArchiveEntries(rec.archive_path)
      : null;
  return {
    designated_sector: s.memory_alpha_sector,
    this_sector: localSector(o),
    archive: {
      path: rec.archive_path ?? null,
      // Only the designated Sector can see the archive's folder.
      exists: archiveExists,
      side_files: rec.side_files ?? [],
      ...(rec.adopted_at === undefined ? {} : { adopted_at: rec.adopted_at }),
      ...(entryCount === null ? {} : { entry_count: entryCount }),
    },
    hub: {
      count: hub === undefined ? 0 : 1,
      address: target ?? null,
      ...(hub?.public_address === undefined
        ? {}
        : { public_address: hub.public_address }),
      ...(hub?.terminal === undefined ? {} : { terminal: hub.terminal }),
      reachable: health === undefined ? null : health.reachable,
      ...(health?.reason === undefined ? {} : { reason: health.reason }),
    },
    writer: { allowed: "hub", current: readWriter(o)?.holder ?? null },
    star_sectors: deriveNames(o),
    ...(rec.sync_hold?.blocked === true ? { sync_blocked: true } : {}),
  };
}
