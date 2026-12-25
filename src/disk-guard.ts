// Disk guard (task P17.SS2.SH1.T1): read free space on a Berth's volume before dispatch and
// report free disk per Sector in `fleetctl doctor`. Below `min_free_disk_gb` (default 20 GB in
// the fleet home's settings.json) dispatch refuses with `ship.dispatch_failed` (stage `disk`)
// and a blocked report naming the disk. Standard library only (`node:fs` `statfsSync` works on
// Windows, macOS and Linux).
import { existsSync, statfsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix } from "node:path";
import {
  type FleetHomeOptions,
  findFleetRoot,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";
import { projectsRoot } from "./portable-path.ts";

/** Default minimum free disk space in GB before dispatch refuses. */
export const DEFAULT_MIN_FREE_DISK_GB = 20;

/** One binary gigabyte (GiB), matching `src/stats.ts`, `src/move-home.ts` and `src/report-cli.ts`. */
export const BYTES_PER_GB = 1024 ** 3;

/** Stable report key for disk-guard blocked reports so repeated refusals update one open blocker. */
export const DISK_BLOCKED_KEY = "disk-guard";

export interface DiskSpace {
  /** Existing folder on the volume that was measured. */
  path: string;
  /** Human-readable volume or mount point label (`W:\`, `/Volumes/Work`, `/`, `/mnt/data`). */
  volume: string;
  /** Free bytes available to this user (`bavail * bsize`). */
  freeBytes: number;
  /** Total volume bytes (`blocks * bsize`). */
  totalBytes: number;
  /** Free space in GB (`freeBytes / BYTES_PER_GB`). */
  freeGb: number;
  /** Total space in GB (`totalBytes / BYTES_PER_GB`). */
  totalGb: number;
}

/** Compact JSON-serializable summary shared by `sector here --json` and `fleetctl doctor`. */
export interface DiskStatus {
  volume: string;
  path: string;
  freeGb: number;
  totalGb: number;
  minGb: number;
}

export interface StatFsLike {
  bsize: number | bigint;
  bavail: number | bigint;
  blocks: number | bigint;
}

export interface ReadDiskOptions {
  platform?: Platform;
  exists?: (path: string) => boolean;
  statfs?: (path: string) => StatFsLike;
  stat?: (path: string) => { dev: number | bigint };
}

export type DiskSpaceReader = (targetPath: string) => DiskSpace | null;

/** Format a measured GB amount to one decimal place. */
export function formatGb(gb: number): string {
  return gb.toFixed(1);
}

/** Format a floor GB amount cleanly (`20` stays `20`, `12.5` stays `12.5`). */
export function formatFloorGb(gb: number): string {
  return Number.isInteger(gb) ? String(gb) : gb.toFixed(1);
}

/** Walk up from `targetPath` to the nearest existing ancestor so statfs works before a Berth folder exists. */
export function existingAncestor(
  targetPath: string,
  o: { exists?: (path: string) => boolean; platform?: Platform } = {},
): string {
  const exists = o.exists ?? existsSync;
  const platform = o.platform ?? (process.platform as Platform);
  let at = targetPath;
  while (!exists(at)) {
    const up = joinPath({ platform }, at, "..");
    if (up === at) break;
    at = up;
  }
  return at;
}

const WINDOWS_DRIVE = /^([A-Za-z]:)[\\/]?/;
const WINDOWS_UNC = /^(\\\\[^\\]+\\[^\\]+)/;
const MAC_VOLUME = /^(\/Volumes\/[^/]+)/;

/**
 * Identify the disk volume for `targetPath` across Windows, macOS and Linux:
 * - Windows: drive root (`W:\`) or UNC share (`\\host\share`).
 * - macOS: `/Volumes/<name>` when under `/Volumes/`, else the mount point via `statSync.dev`.
 * - Linux/POSIX: the mount point found by walking up while `statSync(cur).dev` stays constant.
 */
export function volumeOf(
  targetPath: string,
  o: {
    platform?: Platform;
    stat?: (path: string) => { dev: number | bigint };
  } = {},
): string {
  const platform = o.platform ?? (process.platform as Platform);
  if (platform === "win32") {
    const unc = WINDOWS_UNC.exec(targetPath);
    if (unc !== null) return unc[1] as string;
    const drive = WINDOWS_DRIVE.exec(targetPath);
    if (drive !== null) return `${(drive[1] as string).toUpperCase()}\\`;
    return targetPath;
  }
  if (platform === "darwin") {
    const vol = MAC_VOLUME.exec(targetPath);
    if (vol !== null) return vol[1] as string;
  }
  const stat = o.stat ?? statSync;
  try {
    let cur = targetPath.startsWith("/")
      ? posix.normalize(targetPath)
      : posix.resolve(targetPath);
    if (cur.length > 1 && cur.endsWith("/")) cur = cur.replace(/\/+$/, "");
    const dev = stat(cur).dev;
    for (;;) {
      const up = posix.dirname(cur);
      if (up === cur) return cur;
      try {
        if (stat(up).dev !== dev) return cur;
      } catch {
        return cur;
      }
      cur = up;
    }
  } catch {
    return targetPath.startsWith("/") ? "/" : targetPath;
  }
}

/** Read free and total disk space for the volume holding `targetPath`. Returns null if unreadable. */
export function readDiskSpace(
  targetPath: string,
  o: ReadDiskOptions = {},
): DiskSpace | null {
  const platform = o.platform ?? (process.platform as Platform);
  const at = existingAncestor(targetPath, { exists: o.exists, platform });
  try {
    const s = (o.statfs ?? statfsSync)(at);
    const bsize = Number(s.bsize);
    const bavail = Number(s.bavail);
    const blocks = Number(s.blocks);
    if (
      !Number.isFinite(bsize) ||
      bsize <= 0 ||
      !Number.isFinite(bavail) ||
      bavail < 0
    )
      return null;
    const freeBytes = bavail * bsize;
    const totalBytes =
      Number.isFinite(blocks) && blocks >= 0 ? blocks * bsize : 0;
    return {
      path: at,
      volume: volumeOf(at, { platform, stat: o.stat }),
      freeBytes,
      totalBytes,
      freeGb: freeBytes / BYTES_PER_GB,
      totalGb: totalBytes / BYTES_PER_GB,
    };
  } catch {
    return null;
  }
}

let standIn: DiskSpaceReader | null = null;

/**
 * For the test run only (test/preload.ts, task P30.SS1.SH1.T52): read this in place of the machine's
 * disk wherever no reader is passed. Null puts the machine's own back. No setting, variable or
 * command reaches it, and the floor is applied to its reading as to any other.
 */
export function standInDiskReader(read: DiskSpaceReader | null): void {
  standIn = read;
}

/** The reader used when a caller passes none. */
function defaultReader(platform: Platform | undefined): DiskSpaceReader {
  return standIn ?? ((p) => readDiskSpace(p, { platform }));
}

/** Read `min_free_disk_gb` from the fleet home's settings.json (default 20 GB). */
export function readMinFreeDiskGb(o: FleetHomeOptions = {}): number {
  let saved: ReturnType<typeof readFleetSettings> = null;
  try {
    saved = readFleetSettings(getFleetHome(o));
  } catch {
    saved = null;
  }
  const v = saved?.min_free_disk_gb;
  return typeof v === "number" && Number.isFinite(v) && v >= 0
    ? v
    : DEFAULT_MIN_FREE_DISK_GB;
}

/** Floor to 2 decimals so a value strictly below an integer/2-decimal floor stays strictly below. */
function floor2(n: number): number {
  return Math.floor(n * 100) / 100;
}

/** Convert a DiskSpace reading and floor into a compact JSON-friendly DiskStatus. */
export function toDiskStatus(space: DiskSpace, minGb: number): DiskStatus {
  return {
    volume: space.volume,
    path: space.path,
    freeGb: floor2(space.freeGb),
    totalGb: floor2(space.totalGb),
    minGb,
  };
}

/** Parse a `disk` object returned by a remote Sector's `fleetctl sector here --json`. */
export function parseDiskStatus(raw: unknown): DiskStatus | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return undefined;
  const o = raw as Record<string, unknown>;
  if (
    typeof o.volume !== "string" ||
    o.volume === "" ||
    typeof o.path !== "string" ||
    typeof o.freeGb !== "number" ||
    !Number.isFinite(o.freeGb) ||
    typeof o.totalGb !== "number" ||
    !Number.isFinite(o.totalGb) ||
    typeof o.minGb !== "number" ||
    !Number.isFinite(o.minGb)
  )
    return undefined;
  return {
    volume: o.volume,
    path: o.path,
    freeGb: o.freeGb,
    totalGb: o.totalGb,
    minGb: o.minGb,
  };
}

export type DiskCheckResult =
  | { ok: true; unchecked: true; path: string; minGb: number }
  | { ok: true; unchecked: false; space: DiskSpace; minGb: number }
  | {
      ok: false;
      space: DiskSpace;
      minGb: number;
      reason: string;
      blockedLine: string;
    };

/** Plain explanation naming the disk, free space and floor when free space is below the floor. */
export function diskRefusalLine(space: DiskSpace, minGb: number): string {
  return `disk ${space.volume} has ${formatGb(space.freeGb)} GB free, below the ${formatFloorGb(minGb)} GB floor (min_free_disk_gb)`;
}

/** Blocked report line naming the task and the disk when dispatch refuses. */
export function diskBlockedReportLine(
  task: string,
  space: DiskSpace,
  minGb: number,
): string {
  return `dispatch refused for ${task}: ${diskRefusalLine(space, minGb)}`;
}

/** Run the disk guard preflight against `targetPath` (the Berth folder). */
export function checkDiskGuard(
  targetPath: string,
  task: string,
  o: FleetHomeOptions & {
    minFreeGb?: number;
    read?: DiskSpaceReader;
  } = {},
): DiskCheckResult {
  const minGb = o.minFreeGb ?? readMinFreeDiskGb(o);
  const space = (o.read ?? defaultReader(o.platform))(targetPath);
  if (space === null)
    return { ok: true, unchecked: true, path: targetPath, minGb };
  if (space.freeBytes < minGb * BYTES_PER_GB) {
    return {
      ok: false,
      space,
      minGb,
      reason: diskRefusalLine(space, minGb),
      blockedLine: diskBlockedReportLine(task, space, minGb),
    };
  }
  return { ok: true, unchecked: false, space, minGb };
}

/** The folder whose volume represents a Sector's Berths (projects root, fleet root, fleet home, or home). */
export function sectorDiskPath(
  o: FleetHomeOptions & { target?: string } = {},
): string {
  if (o.target !== undefined && o.target.trim() !== "") return o.target;
  try {
    const pr = projectsRoot(o);
    if (pr !== null && existsSync(pr)) return pr;
  } catch {
    // fall through
  }
  try {
    const fr = findFleetRoot(o);
    if (fr !== null && existsSync(fr)) return fr;
  } catch {
    // fall through
  }
  try {
    return getFleetHome(o);
  } catch {
    return o.home ?? homedir();
  }
}

/** Read this Sector's DiskStatus for `sector here --json` and `fleetctl doctor`. */
export function readSectorDiskStatus(
  o: FleetHomeOptions & {
    target?: string;
    minFreeGb?: number;
    read?: DiskSpaceReader;
  } = {},
): DiskStatus | null {
  const path = sectorDiskPath(o);
  const minGb = o.minFreeGb ?? readMinFreeDiskGb(o);
  const space = (o.read ?? defaultReader(o.platform))(path);
  return space === null ? null : toDiskStatus(space, minGb);
}

/** One `fleetctl doctor` line for a Sector's free disk space and floor. */
export function sectorDiskLine(
  sector: string,
  status: DiskStatus | null,
  error?: string,
): { name: string; ok: boolean; line: string } {
  const name = `disk (${sector})`;
  if (status === null) {
    return {
      name,
      ok: false,
      line: `${name}: not checked${error ? ` (${error})` : ""}`,
    };
  }
  const ok = status.freeGb >= status.minGb;
  return {
    name,
    ok,
    line: ok
      ? `${name}: ok, ${formatGb(status.freeGb)} GB free on ${status.volume} (floor ${formatFloorGb(status.minGb)} GB)`
      : `${name}: low, ${formatGb(status.freeGb)} GB free on ${status.volume} (below ${formatFloorGb(status.minGb)} GB floor; dispatch refused)`,
  };
}
