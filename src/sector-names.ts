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

/** A problem with the `sector` and `paired_sectors` settings, or undefined when they are fine. */
export function sectorSettingsProblem(v: {
  sector?: unknown;
  paired_sectors?: unknown;
}): string | undefined {
  if (v.sector !== undefined && !isSectorName(v.sector))
    return `sector: not a Sector name: ${String(v.sector)}`;
  if (v.paired_sectors !== undefined) {
    const l = v.paired_sectors;
    if (!Array.isArray(l) || l.length === 0 || !l.every(isSectorName))
      return "paired_sectors: expected a non-empty list of Sector names";
  }
  return undefined;
}
