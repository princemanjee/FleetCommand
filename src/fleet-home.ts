// Fleet home and spacedock registry layer (plan task P2.SS3.SH1.T2).
//
// Each Sector (machine) is its own fleet (decision D17), with a fleet home on each
// machine containing its settings, fleet name, and spacedock registry. Standard library only.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { toPortable } from "./portable-path.ts";
import { sectorOf } from "./verify-sectors.ts";

export const FLEET_HOME_ENV = "FLEET_HOME";

export interface FleetHomeOptions {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  fleetHome?: string;
}

/**
 * Determine the fleet home location for the given platform and environment.
 * Can be overridden by the FLEET_HOME environment variable or opts.fleetHome. The
 * override is a real path on the machine we run on, so it is normalised with the
 * running platform; `platform` only selects the default convention:
 * - Windows: %LOCALAPPDATA%\FleetCommand (fallback ~/AppData/Local/FleetCommand)
 * - macOS: ~/Library/Application Support/FleetCommand
 * - Linux / other: ${XDG_DATA_HOME:-~/.local/share}/fleetcommand
 */
export function getFleetHome(opts: FleetHomeOptions = {}): string {
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const p = { platform, home: opts.home ?? homedir() };

  const override = opts.fleetHome ?? env[FLEET_HOME_ENV];
  if (override !== undefined && override.trim() !== "") {
    return normalizePath(override, {
      platform: process.platform as Platform,
      home: p.home,
    });
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA;
    if (localAppData !== undefined && localAppData.trim() !== "") {
      return joinPath(p, normalizePath(localAppData, p), "FleetCommand");
    }
    return joinPath(p, p.home, "AppData", "Local", "FleetCommand");
  }

  if (platform === "darwin") {
    return joinPath(
      p,
      p.home,
      "Library",
      "Application Support",
      "FleetCommand",
    );
  }

  const xdgData = env.XDG_DATA_HOME;
  if (xdgData !== undefined && xdgData.trim() !== "") {
    return joinPath(p, normalizePath(xdgData, p), "fleetcommand");
  }
  return joinPath(p, p.home, ".local", "share", "fleetcommand");
}

export interface FleetSettings {
  schema_version: number;
  fleet_name: string;
  name?: string;
  starfleet_command: string | null;
  /** The Sector that runs StarFleet Command, when it is not this machine. */
  starfleet_command_sector?: string;
  /** How another Sector reaches it: an ssh forward (the default) or a listening address. */
  starfleet_command_transport?: "ssh" | "listen";
  memory_alpha_sector: string;
  /** Memory Alpha's adopted archive, hub and names (`fleetctl memory`); see src/memory-alpha.ts. */
  memory_alpha?: Record<string, unknown>;
  /** Tactical bridge colour palette setting (`fleetctl colors`, decision D11). */
  bridge_colors?: "none" | "nightdrive" | "lcars";
  /** The text editor the Editor page starts, e.g. "nvim" or "code -w"; unset = $VISUAL, $EDITOR, then what is installed. */
  editor?: string;
  /** The editor each machine's Editor tab opens (task P8.SS1.SH1.T32; src/editor-choice.ts): a known editor or a command. */
  editors?: Record<
    string,
    { id: string } | { command: string; kind: "terminal" | "gui" }
  >;
  /**
   * This machine's projects folder (`fleetctl fleet root`): a folder under it is shown as
   * `~/<rest>` on every machine; see src/portable-path.ts.
   */
  projects_root?: string;
  /** `off` lets tests and checks that open windows run without waiting for the owner (src/owner-wait.ts). */
  owner_wait?: "on" | "off";
  /** Seconds the owner must have been idle before a held step runs (default 180). */
  owner_idle_seconds?: number;
  /** Seconds the pop-up counts down before a held step runs by itself (default 30). */
  owner_countdown_seconds?: number;
}

export function defaultFleetSettings(
  platform: Platform = process.platform as Platform,
): FleetSettings {
  const sector = sectorOf(platform);
  let host: string | undefined;
  try {
    host = hostname();
  } catch {
    host = undefined;
  }
  const name = sector ?? host ?? "fleet";
  return {
    schema_version: 1,
    fleet_name: name,
    name,
    starfleet_command: null,
    memory_alpha_sector: "windows",
  };
}

function cleanEditors(raw: object): NonNullable<FleetSettings["editors"]> {
  const out: NonNullable<FleetSettings["editors"]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.id === "string" && o.id) out[k] = { id: o.id };
    else if (
      typeof o.command === "string" &&
      o.command.trim() &&
      (o.kind === "terminal" || o.kind === "gui")
    )
      out[k] = { command: o.command, kind: o.kind };
  }
  return out;
}

export function readFleetSettings(homeDir: string): FleetSettings | null {
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, homeDir, "settings.json");
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(file, "utf8"),
    ) as Partial<FleetSettings>;
    const fleet_name = parsed.fleet_name ?? parsed.name ?? "fleet";
    return {
      schema_version: parsed.schema_version ?? 1,
      fleet_name,
      name: fleet_name,
      starfleet_command: parsed.starfleet_command ?? null,
      ...(typeof parsed.starfleet_command_sector === "string"
        ? { starfleet_command_sector: parsed.starfleet_command_sector }
        : {}),
      ...(parsed.starfleet_command_transport === "ssh" ||
      parsed.starfleet_command_transport === "listen"
        ? { starfleet_command_transport: parsed.starfleet_command_transport }
        : {}),
      memory_alpha_sector: parsed.memory_alpha_sector ?? "windows",
      ...(parsed.memory_alpha === undefined
        ? {}
        : { memory_alpha: parsed.memory_alpha }),
      ...(typeof parsed.editor === "string" && parsed.editor.trim() !== ""
        ? { editor: parsed.editor.trim() }
        : {}),
      ...(parsed.editors && typeof parsed.editors === "object"
        ? { editors: cleanEditors(parsed.editors) }
        : {}),
      ...(parsed.bridge_colors === "none" ||
      parsed.bridge_colors === "nightdrive" ||
      parsed.bridge_colors === "lcars"
        ? { bridge_colors: parsed.bridge_colors }
        : {}),
      ...(parsed.owner_wait === "on" || parsed.owner_wait === "off"
        ? { owner_wait: parsed.owner_wait }
        : {}),
      ...(typeof parsed.owner_idle_seconds === "number" &&
      parsed.owner_idle_seconds > 0
        ? { owner_idle_seconds: parsed.owner_idle_seconds }
        : {}),
      ...(typeof parsed.owner_countdown_seconds === "number" &&
      parsed.owner_countdown_seconds > 0
        ? { owner_countdown_seconds: parsed.owner_countdown_seconds }
        : {}),
      ...(typeof parsed.projects_root === "string" &&
      parsed.projects_root.trim() !== ""
        ? { projects_root: parsed.projects_root }
        : {}),
    };
  } catch {
    return null;
  }
}

export function writeFleetSettings(
  homeDir: string,
  settings: FleetSettings,
): void {
  mkdirSync(homeDir, { recursive: true });
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, homeDir, "settings.json");
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);

  const nameFile = joinPath(p, homeDir, "fleet.name");
  writeFileSync(nameFile, `${settings.fleet_name}\n`);
}

export function ensureFleetHome(opts: FleetHomeOptions = {}): {
  homeDir: string;
  settings: FleetSettings;
} {
  const homeDir = getFleetHome(opts);
  mkdirSync(homeDir, { recursive: true });
  let settings = readFleetSettings(homeDir);
  if (!settings) {
    const platform = opts.platform ?? (process.platform as Platform);
    settings = defaultFleetSettings(platform);
    writeFleetSettings(homeDir, settings);
  }
  return { homeDir, settings };
}

export interface SpacedockEntry {
  name: string;
  path: string;
  registered_at?: string;
  /** Set by `fleetctl spacedock set`. */
  desc?: string;
  status?: "active" | "paused";
  /** The sectors attached with `fleetctl spacedock attach`, in the order they were attached. */
  machines?: string[];
}

export interface SpacedockRecord extends SpacedockEntry {
  /** The path in the form that reads the same on every machine, `~/<rest>` under the projects folder. */
  portable?: string;
  exists: boolean;
  missing: boolean;
  gone: boolean;
}

export function readSpacedockRegistry(homeDir: string): SpacedockEntry[] {
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, homeDir, "spacedocks.json");
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeSpacedockRegistry(
  homeDir: string,
  entries: SpacedockEntry[],
): void {
  mkdirSync(homeDir, { recursive: true });
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, homeDir, "spacedocks.json");
  writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`);
}

export interface RegisterSpacedockOptions extends FleetHomeOptions {
  /** The folders that count as temporary; default: the system's. For tests. */
  tempRoots?: string[];
  spacedock: {
    name: string;
    path: string;
  };
}

export interface RegisterResult {
  registered: boolean;
  /** True when the repository was left out of the registry because it is scratch (see `isScratchInRealHome`). */
  scratch?: boolean;
  entry: SpacedockEntry;
  homeDir: string;
}

export function repoName(root: string, platform?: Platform): string {
  const norm = normalizePath(root, {
    platform: platform ?? (process.platform as Platform),
  });
  const parts = norm.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "spacedock";
}

function systemTempRoots(): string[] {
  const roots = [tmpdir(), "/tmp", "/private/tmp", "/var/tmp"];
  for (const r of [...roots]) {
    try {
      roots.push(realpathSync(r));
    } catch {
      // not there on this machine
    }
  }
  return roots;
}

/**
 * True when `path` is a scratch folder (under the system's temporary folder) and the fleet home
 * is the real one, that is, neither `fleetHome` nor FLEET_HOME names one. A scratch repository
 * is never registered in the real fleet: its folder is soon gone and the registry would list
 * it as missing for good. A run that names its own fleet home (the tests, the dev gates) is
 * unaffected.
 */
export function isScratchInRealHome(
  path: string,
  opts: FleetHomeOptions & { tempRoots?: string[] } = {},
): boolean {
  const env = opts.env ?? process.env;
  if (opts.fleetHome !== undefined && opts.fleetHome.trim() !== "")
    return false;
  const named = env[FLEET_HOME_ENV];
  if (named !== undefined && named.trim() !== "") return false;
  const norm = (s: string): string =>
    s.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const target = norm(path);
  return (opts.tempRoots ?? systemTempRoots()).some((r) => {
    const root = norm(r);
    return root !== "" && (target === root || target.startsWith(`${root}/`));
  });
}

export function registerSpacedock(
  opts: RegisterSpacedockOptions,
): RegisterResult {
  // Registry entries are real paths on this machine, so normalise them with the
  // running platform, not the simulated one.
  const p = { platform: process.platform as Platform, home: opts.home };
  const normalizedPath = normalizePath(opts.spacedock.path, p);
  if (isScratchInRealHome(normalizedPath, opts)) {
    return {
      registered: false,
      scratch: true,
      entry: { name: opts.spacedock.name, path: normalizedPath },
      homeDir: getFleetHome(opts),
    };
  }
  const { homeDir } = ensureFleetHome(opts);

  const entries = readSpacedockRegistry(homeDir);
  const existing = entries.find(
    (e) => normalizePath(e.path, p) === normalizedPath,
  );
  if (existing) {
    return { registered: false, entry: existing, homeDir };
  }

  const entry: SpacedockEntry = {
    name: opts.spacedock.name,
    path: normalizedPath,
    registered_at: new Date().toISOString(),
  };
  entries.push(entry);
  writeSpacedockRegistry(homeDir, entries);
  return { registered: true, entry, homeDir };
}

function portableOrPath(
  path: string,
  o: { home?: string; fleetHome: string },
): string {
  try {
    return toPortable(path, o);
  } catch {
    return path;
  }
}

export function listSpacedocks(opts: FleetHomeOptions = {}): SpacedockRecord[] {
  const homeDir = getFleetHome(opts);
  const entries = readSpacedockRegistry(homeDir);
  // Entries were stored as real paths on this machine.
  const p = { platform: process.platform as Platform, home: opts.home };

  return entries.map((e) => {
    // A path that cannot be read is a folder that is gone, never a reason to stop the list.
    let norm = String(e.path);
    let isDir = false;
    try {
      norm = normalizePath(e.path, p);
      isDir = existsSync(norm) && statSync(norm).isDirectory();
    } catch {
      isDir = false;
    }
    return {
      name: e.name,
      path: norm,
      // The same folder as every machine writes it (src/portable-path.ts).
      portable: portableOrPath(norm, { home: opts.home, fleetHome: homeDir }),
      registered_at: e.registered_at,
      ...(e.desc !== undefined ? { desc: e.desc } : {}),
      ...(e.status !== undefined ? { status: e.status } : {}),
      ...(Array.isArray(e.machines) && e.machines.length > 0
        ? { machines: e.machines.filter((m) => typeof m === "string") }
        : {}),
      exists: isDir,
      missing: !isDir,
      gone: !isDir,
    };
  });
}

/**
 * The spacedock's mirror folder in the fleet home, `<fleet home>/mirror/<name>-<hash>`: one
 * folder per spacedock, holding the charter `ops.toml`, the ledger `events.jsonl` and, once
 * the Ship lands, its bridge logs (decision D14). The hash keeps two spacedocks with the
 * same folder name apart; it is stable, so `doctor` and `decommission` find the same
 * folder the ledger writes into.
 */
export function spacedockMirrorDir(
  root: string,
  opts: FleetHomeOptions = {},
): string {
  const homeDir = getFleetHome(opts);
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const rootN = normalizePath(root, p);
  const key = [...(platform === "win32" ? rootN.toLowerCase() : rootN)]
    .reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7)
    .toString(16)
    .padStart(8, "0");
  const name = (rootN.split(/[\\/]/).filter(Boolean).pop() ?? "root").replace(
    /[^A-Za-z0-9._-]/g,
    "_",
  );
  // The mirror folder lives in the fleet home, a real folder on the running machine, so it is
  // joined with the running platform; the simulated one only shaped the root's conventions.
  const homeP = { platform: process.platform as Platform, home: opts.home };
  return joinPath(homeP, homeDir, "mirror", `${name}-${key}`);
}
