// Sector names (ADR 0003, docs/adr/0003-sectors-past-two-machines.md). A Sector is named by its
// herdr-core machine name. This machine's own name is the fleet setting `sector`; unset, it is
// `windows` or `macos` on those systems, else the fleet's `name`, else the host name. The Sectors
// the merge guard needs are the fleet setting `paired_sectors`, default `windows` and `macos`.
// Pure functions only: callers read the fleet settings and pass them in.
import { hostname } from "node:os";

/** A Sector's name: its herdr-core machine name. */
export type Sector = string;

/** The Sectors every fleet had before ADR 0003, and still the default list. */
export const DEFAULT_PAIRED_SECTORS: readonly Sector[] = ["windows", "macos"];

const NAME = /^[A-Za-z0-9._-]+$/;

/** True for a word that can be a Sector name. */
export function isSectorName(s: unknown): s is Sector {
  return typeof s === "string" && NAME.test(s) && !s.startsWith("-");
}

/** The built-in Sector of a Node platform name, or null on any other system. */
export function sectorOf(platform: string): Sector | null {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  return null;
}

/** The settings keys the Sector names come from; a FleetSettings fits. */
export interface SectorSettings {
  sector?: string;
  paired_sectors?: string[];
  name?: string;
  fleet_name?: string;
}

function safeHost(): string | undefined {
  try {
    return hostname();
  } catch {
    return undefined;
  }
}

/** This machine's Sector name (ADR 0003). */
export function localSectorName(
  o: {
    platform?: string;
    settings?: SectorSettings | null;
    host?: string;
  } = {},
): Sector {
  const s = o.settings ?? undefined;
  if (isSectorName(s?.sector)) return s.sector;
  const builtin = sectorOf(o.platform ?? process.platform);
  if (builtin !== null) return builtin;
  for (const c of [s?.name, s?.fleet_name, o.host ?? safeHost()]) {
    const t = c?.trim();
    if (isSectorName(t)) return t;
  }
  return "fleet";
}

/** The Sectors the merge guard needs a pass from, in order (ADR 0003). */
export function pairedSectors(settings?: SectorSettings | null): Sector[] {
  const list = settings?.paired_sectors;
  if (!Array.isArray(list)) return [...DEFAULT_PAIRED_SECTORS];
  const out = [...new Set(list.filter(isSectorName))];
  return out.length === 0 ? [...DEFAULT_PAIRED_SECTORS] : out;
}

/** The system a Sector runs, by name when nothing else says: decides the remote shell. */
export type SectorOs = "windows" | "macos" | "linux";

export function sectorOsOf(sector: Sector, os?: string): SectorOs {
  if (os === "windows" || os === "macos" || os === "linux") return os;
  if (sector === "windows") return "windows";
  if (sector === "macos") return "macos";
  return "linux";
}

/**
 * Why this machine cannot be named `name` (`fleetctl sector set-name`), or null. A Sector's name is
 * the name herdr-core gives it, so it must not be the name of another Sector herdr-core knows
 * (compared without case, as two names that differ only by case would be confused).
 */
export function refuseSectorName(
  name: string,
  coreNames: readonly string[],
): string | null {
  if (!isSectorName(name))
    return `${name} is not a valid Sector name (letters, digits, dot, underscore and dash; not starting with a dash)`;
  const taken = coreNames.find((c) => c.toLowerCase() === name.toLowerCase());
  if (taken !== undefined)
    return `${taken} is already a machine herdr-core knows; pick another name (fleetctl sector ls lists them)`;
  return null;
}

/**
 * Why the paired Sectors cannot be `names` (`fleetctl sector pair`), or null. Each name is this
 * machine's Sector or a machine herdr-core knows, and at least two different Sectors are named.
 */
export function refusePairedNames(
  names: readonly string[],
  local: Sector,
  coreNames: readonly string[],
): string | null {
  const unique = [...new Set(names)];
  if (unique.length < 2)
    return "name at least two different Sectors, for example: fleetctl sector pair windows macos";
  for (const n of unique) {
    if (!isSectorName(n))
      return `${n} is not a valid Sector name (letters, digits, dot, underscore and dash; not starting with a dash)`;
    if (n !== local && !coreNames.includes(n))
      return `${n} is not a machine herdr-core knows, and not this Sector (${local}); fleetctl sector ls lists them`;
  }
  return null;
}
