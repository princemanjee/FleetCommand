// Fleet home and spacedock registry layer (plan task P2.SS3.SH1.T2).
//
// Each Sector (machine) is its own fleet (decision D17), with a fleet home on each
// machine containing its settings, fleet name, and spacedock registry. Standard library only.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { projectsRoot, toPortable } from "./portable-path.ts";
import { noteRegistryChange } from "./project-marks.ts";
import { isSectorName, localSectorName, sectorOf } from "./sector-names.ts";
import { isInTempFolder, refuseRealWrite } from "./test-guard.ts";

export { isInTempFolder, systemTempRoots } from "./test-guard.ts";

export const FLEET_HOME_ENV = "FLEET_HOME";

/** Names the folder that holds every repo (the fleet root), e.g. `W:\Code\Github`. */
export const FLEET_ROOT_ENV = "FLEET_ROOT";

export interface FleetHomeOptions {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  fleetHome?: string;
  /** For tests: whether a path exists (default: the file system's answer). */
  exists?: (path: string) => boolean;
}

/** The fleet home inside the FleetCommand repo, relative to the fleet root (task P8.SS1.SH1.T43). */
export const REPO_FLEET_HOME = ["FleetCommand", ".fleet", "home"] as const;

/**
 * The fleet home's old place, outside every repo: %LOCALAPPDATA%\FleetCommand on Windows,
 * ~/Library/Application Support/FleetCommand on macOS, ${XDG_DATA_HOME:-~/.local/share}/fleetcommand
 * elsewhere. It is read only while it has not been moved (`fleetctl fleet move-home`).
 */
export function legacyFleetHome(opts: FleetHomeOptions = {}): string {
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const p = { platform, home: opts.home ?? homedir() };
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

/**
 * The fleet root: the folder that holds the FleetCommand repo and every other one. The first of
 * these that holds a `FleetCommand` git checkout: $FLEET_ROOT, `W:\Code\Github` (Windows),
 * `~/Documents/GitHub`, and the projects folder the old fleet home's settings name. Null when
 * none does.
 */
export function findFleetRoot(opts: FleetHomeOptions = {}): string | null {
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const p = { platform, home: opts.home ?? homedir() };
  const exists = opts.exists ?? existsSync;
  const candidates: string[] = [];
  const named = env[FLEET_ROOT_ENV];
  if (named !== undefined && named.trim() !== "") candidates.push(named);
  // The PC's fixed folder is not under the home folder, so a caller that names its own home
  // (a test's throwaway one) on the real disk does not get it: it would be the PC's real fleet.
  if (platform === "win32" && !namesOwnHome(opts))
    candidates.push("W:\\Code\\Github");
  candidates.push(joinPath(p, p.home, "Documents", "GitHub"));
  const legacySettings = joinPath(p, legacyFleetHome(opts), "settings.json");
  if (exists(legacySettings)) {
    try {
      const root = (
        JSON.parse(readFileSync(legacySettings, "utf8")) as {
          projects_root?: unknown;
        }
      ).projects_root;
      if (typeof root === "string" && root.trim() !== "") candidates.push(root);
    } catch {
      // unreadable: not a candidate
    }
  }
  for (const c of candidates) {
    const root = normalizePath(c, p);
    if (exists(joinPath(p, root, "FleetCommand", ".git"))) return root;
  }
  return null;
}

/**
 * Whether the caller named a home folder of its own (a test's throwaway one) on the real disk,
 * not the real home folder and not a stubbed file system.
 */
function namesOwnHome(opts: FleetHomeOptions): boolean {
  if (opts.home === undefined || opts.exists) return false;
  const fold = (s: string) =>
    process.platform === "win32" || process.platform === "darwin"
      ? s.toLowerCase()
      : s;
  return fold(opts.home) !== fold(homedir());
}

/** Whether `path` is `folder` or lies inside it (either slash; case-blind on Windows and macOS). */
function liesIn(path: string, folder: string, platform: Platform): boolean {
  const fold = (s: string) => {
    const t = s.replaceAll("\\", "/").replace(/\/+$/, "");
    return platform === "win32" || platform === "darwin" ? t.toLowerCase() : t;
  };
  const a = fold(path);
  const b = fold(folder);
  return a === b || a.startsWith(`${b}/`);
}

/** `<fleet root>/FleetCommand/.fleet/home`, or null when no fleet root is found. */
export function repoFleetHome(opts: FleetHomeOptions = {}): string | null {
  const platform = opts.platform ?? (process.platform as Platform);
  const root = findFleetRoot(opts);
  if (root === null) return null;
  return joinPath(
    { platform, home: opts.home ?? homedir() },
    root,
    ...REPO_FLEET_HOME,
  );
}

/**
 * Determine the fleet home location for the given platform and environment.
 * Can be overridden by the FLEET_HOME environment variable or opts.fleetHome. The
 * override is a real path on the machine we run on, so it is normalised with the
 * running platform. Otherwise the fleet home lives in the FleetCommand repo,
 * `<fleet root>/FleetCommand/.fleet/home` (ignored by git), so nothing FleetCommand
 * keeps is outside the repos folder. The old place (`legacyFleetHome`) is used only while it
 * holds a fleet and the repo one does not yet: until `fleetctl fleet move-home` has copied it.
 * With no fleet root found, the old place is the fleet home.
 */
export function getFleetHome(opts: FleetHomeOptions = {}): string {
  const env = opts.env ?? process.env;
  const override = opts.fleetHome ?? env[FLEET_HOME_ENV];
  if (override !== undefined && override.trim() !== "") {
    return normalizePath(override, {
      platform: process.platform as Platform,
      home: opts.home ?? homedir(),
    });
  }
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home ?? homedir() };
  const exists = opts.exists ?? existsSync;
  const legacy = legacyFleetHome(opts);
  const inRepo = repoFleetHome(opts);
  if (inRepo === null) return legacy;
  // An explicit home of the caller's own (a test's throwaway one) wins over a fleet home found in
  // a repo outside it: that would be the machine's real fleet (task P8.SS1.SH1.T53).
  if (namesOwnHome(opts) && !liesIn(inRepo, p.home, platform)) return legacy;
  if (exists(joinPath(p, inRepo, "settings.json"))) return inRepo;
  if (exists(joinPath(p, legacy, "settings.json"))) return legacy;
  return inRepo;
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
  /**
   * The CA certificate (a PEM file) that StarFleet Command's https certificate is signed
   * with, when it is not one the system trusts (task P8.SS1.SH1.T80): fleetctl trusts it
   * for its own requests and hands it to every harness it launches. Checks stay on.
   */
  starfleet_command_ca?: string;
  memory_alpha_sector: string;
  /**
   * The machine (Sector) that holds every project's one plan (task P10.SS1.SH1.T83; src/plan-home.ts). Unset: each
   * machine's copy stands alone, as before.
   */
  plan_home_sector?: string;
  /**
   * Machines whose development is suspended (task P26.SS3.SH1.T2): they are not fed to the live store, and
   * `screen check --compare-live` leaves them out and names them as not fed (suspended).
   */
  suspended_machines?: string[];
  /** Memory Alpha's adopted archive, hub and names (`fleetctl memory`); see src/memory-alpha.ts. */
  memory_alpha?: Record<string, unknown>;
  /** Hindsight service location and bank for fleet lessons (`fleetctl lesson`); see src/hindsight.ts. */
  hindsight?: {
    sector?: string;
    address?: string;
    bank?: string;
    token_secret?: string;
  };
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
  /** The owner's failure log, whose Est. cost lines `fleetctl waste` sums (P8.SS1.SH1.T68). */
  failure_log?: string;
  /**
   * An operating-system boundary around each Berth (task P9.SS2.SH3.T1, decision D25;
   * src/berth-sandbox.ts). Unset or `off` (the default): Commanders start as before.
   */
  berth_sandbox?: "on" | "off";
  /**
   * Whether new agents get a tab in the Herdr window (task P10.SS1.SH1.T171; src/agent-window.ts).
   * Unset or `off` (the default): agents run headless in herdr-core and show only when the owner
   * opens one in FleetView. `on` places every new agent in the window, as before.
   */
  agents_in_window?: "on" | "off";
  /**
   * `allow` lets an agent start on a program signed in with a paid API key, which is billed by
   * use (task P30.SS1.SH1.T131; src/adapters.ts). Unset: such a start is refused.
   */
  paid_keys?: "allow";
  /**
   * The command guard in every Berth (task P17.SS1.SH1.T1; src/command-guard-hook.ts). Unset
   * or `on` (the default): a hook refuses commands that wipe a disk, delete the root or a home
   * folder or a hosted repository, and fork bombs. Only the owner turns it `off`.
   */
  command_guard?: "on" | "off";
  /**
   * Minutes a permission prompt waits on the Decisions page before it is denied (task P21.SS1.SH1.T2;
   * default 30).
   */
  permission_expiry_minutes?: number;
  /**
   * This machine's Sector name: the name the other machines' herdr-core gives it (ADR 0003;
   * src/sector-names.ts). Unset: `windows` or `macos` on those systems, else `name`, else the host name.
   */
  sector?: string;
  /** The Sectors the merge guard needs a pass from (ADR 0003). Unset: `windows` and `macos`. */
  paired_sectors?: string[];
  /**
   * The owner's skills library folder (task P18.SS4.SH1.T1): dispatch copies skills named on a
   * Task or agent card from here into the Berth's skills folder. Unset: ~/.agents/skills,
   * ~/.claude/skills and <fleet home>/skills.
   */
  skills_dir?: string;
  /**
   * The owner's rule pack, a markdown file (task P29.SS5.SH1.T1): `bun scripts/rule-cards.ts`
   * reads it and writes one rule card per level of the chain. Unset: the script must be given
   * the file.
   */
  rule_pack?: string;
  /**
   * Minimum free disk space in GB required on the Berth's volume before dispatch (default 20;
   * task P17.SS2.SH1.T1, src/disk-guard.ts).
   */
  min_free_disk_gb?: number;
  /**
   * Minutes between the watcher's timed sweeps (task P15.SS1.SH1.T1; src/change-check.ts). A sweep wakes the First
   * Mate only when what it watches changed since its last wake. Unset: 30. 0 turns the sweep off.
   */
  supervisor_sweep_minutes?: number;
  /**
   * Minutes before the First Mate is told again of an agent whose screen still has not changed (task P30.SS1.SH1.T77;
   * src/stale.ts). Unset: 120. 0 tells it once for each quiet stretch and never again.
   */
  stale_again_minutes?: number;
  /**
   * Minutes a Commander may stay idle, with nothing queued and a ready native session, before the watcher puts it
   * to sleep (task P16.SS2.SH1.T1; src/idle-sleep.ts). Unset: 30. 0 turns sleep off.
   */
  sleep_after_minutes?: number;
  /**
   * The most full test runs at once on this machine, 1 to 8 (task P30.SS1.SH1.T71; src/test-queue.ts). Unset: 2.
   * The cores, load and free memory measured just before may allow fewer, never none.
   */
  test_runs?: number;
  /**
   * Minutes a working Commander may show no progress before it is asked if it is stuck (unset 20), minutes after
   * that before the First Mate is woken (unset 15), and minutes after that before its work is saved, its stuck
   * command ended and it is restarted once (unset 5; 0 never ends anything). Task P10.SS1.SH1.T239, src/stuck.ts.
   */
  stuck_ask_minutes?: number;
  stuck_raise_minutes?: number;
  stuck_end_minutes?: number;
  /**
   * Minutes a Task that reported done, blocked or failed may stay unhandled before the First Mate is told again, once
   * (unset 30), and before it goes on the Decisions page and in the team chat (unset 120). Task P30.SS2.SH5.T1,
   * src/unhandled-work.ts.
   */
  unhandled_tell_minutes?: number;
  unhandled_raise_minutes?: number;
  /**
   * Minutes in which no agent, check or merge moves, while work with the owner's go waits, before the owner is told once
   * and the First Mate is woken or started again (unset 30; 0 never). Task P32.SS1.SH2.T1, src/standstill-alarm.ts.
   */
  standstill_minutes?: number;
  /**
   * The lines the watcher posts in the team chat about what is going on (task P30.SS2.SH5.T7; src/fleet-news.ts).
   * Unset: on.
   */
  team_news?: "on" | "off";
  /**
   * Minutes a Commander may stay idle with uncommitted work before the watcher commits it as
   * "WIP: <task> autocommit" on its Task branch and pushes it (task P22.SS3.SH1.T1; src/berth-push.ts).
   * Unset: 30. 0 turns autocommit off and leaves the nudge as the only response.
   */
  autocommit_after_minutes?: number;
  /**
   * How far apart, in percent, a Task's token count from the agent program's own usage and OmniRoute's may be before
   * the Spend page flags it (task P20.SS2.SH1.T2; src/token-views.ts). Unset: 10.
   */
  token_drift_percent?: number;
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
      ...(typeof parsed.starfleet_command_ca === "string" &&
      parsed.starfleet_command_ca.trim() !== ""
        ? { starfleet_command_ca: parsed.starfleet_command_ca }
        : {}),
      memory_alpha_sector: parsed.memory_alpha_sector ?? "windows",
      ...(isSectorName(parsed.plan_home_sector)
        ? { plan_home_sector: parsed.plan_home_sector }
        : {}),
      ...(Array.isArray(parsed.suspended_machines) &&
      parsed.suspended_machines.every((x) => isSectorName(x))
        ? { suspended_machines: parsed.suspended_machines }
        : {}),
      ...(parsed.memory_alpha === undefined
        ? {}
        : { memory_alpha: parsed.memory_alpha }),
      ...(parsed.hindsight &&
      typeof parsed.hindsight === "object" &&
      !Array.isArray(parsed.hindsight)
        ? {
            hindsight: {
              ...(isSectorName(parsed.hindsight.sector)
                ? { sector: parsed.hindsight.sector }
                : {}),
              ...(typeof parsed.hindsight.address === "string" &&
              parsed.hindsight.address.trim() !== ""
                ? { address: parsed.hindsight.address.trim() }
                : {}),
              ...(typeof parsed.hindsight.bank === "string" &&
              parsed.hindsight.bank.trim() !== ""
                ? { bank: parsed.hindsight.bank.trim() }
                : {}),
              ...(typeof parsed.hindsight.token_secret === "string" &&
              parsed.hindsight.token_secret.trim() !== ""
                ? { token_secret: parsed.hindsight.token_secret.trim() }
                : {}),
            },
          }
        : {}),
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
      ...(typeof parsed.failure_log === "string" &&
      parsed.failure_log.trim() !== ""
        ? { failure_log: parsed.failure_log }
        : {}),
      ...(parsed.command_guard === "on" || parsed.command_guard === "off"
        ? { command_guard: parsed.command_guard }
        : {}),
      ...(typeof parsed.permission_expiry_minutes === "number" &&
      Number.isFinite(parsed.permission_expiry_minutes) &&
      parsed.permission_expiry_minutes > 0
        ? { permission_expiry_minutes: parsed.permission_expiry_minutes }
        : {}),
      ...(parsed.berth_sandbox === "on" || parsed.berth_sandbox === "off"
        ? { berth_sandbox: parsed.berth_sandbox }
        : {}),
      ...(parsed.agents_in_window === "on" || parsed.agents_in_window === "off"
        ? { agents_in_window: parsed.agents_in_window }
        : {}),
      ...(parsed.paid_keys === "allow" ? { paid_keys: "allow" as const } : {}),
      ...(typeof parsed.projects_root === "string" &&
      parsed.projects_root.trim() !== ""
        ? { projects_root: parsed.projects_root }
        : {}),
      ...(isSectorName(parsed.sector) ? { sector: parsed.sector } : {}),
      ...(Array.isArray(parsed.paired_sectors) &&
      parsed.paired_sectors.some(isSectorName)
        ? { paired_sectors: parsed.paired_sectors.filter(isSectorName) }
        : {}),
      ...(typeof parsed.skills_dir === "string" &&
      parsed.skills_dir.trim() !== ""
        ? { skills_dir: parsed.skills_dir }
        : {}),
      ...(typeof parsed.rule_pack === "string" && parsed.rule_pack.trim() !== ""
        ? { rule_pack: parsed.rule_pack }
        : {}),
      ...(typeof parsed.min_free_disk_gb === "number" &&
      Number.isFinite(parsed.min_free_disk_gb) &&
      parsed.min_free_disk_gb >= 0
        ? { min_free_disk_gb: parsed.min_free_disk_gb }
        : {}),
      ...(typeof parsed.supervisor_sweep_minutes === "number" &&
      Number.isFinite(parsed.supervisor_sweep_minutes) &&
      parsed.supervisor_sweep_minutes >= 0
        ? { supervisor_sweep_minutes: parsed.supervisor_sweep_minutes }
        : {}),
      ...(typeof parsed.stale_again_minutes === "number" &&
      Number.isFinite(parsed.stale_again_minutes) &&
      parsed.stale_again_minutes >= 0
        ? { stale_again_minutes: parsed.stale_again_minutes }
        : {}),
      ...(typeof parsed.sleep_after_minutes === "number" &&
      Number.isFinite(parsed.sleep_after_minutes) &&
      parsed.sleep_after_minutes >= 0
        ? { sleep_after_minutes: parsed.sleep_after_minutes }
        : {}),
      ...(typeof parsed.test_runs === "number" &&
      Number.isInteger(parsed.test_runs) &&
      parsed.test_runs >= 1 &&
      parsed.test_runs <= 8
        ? { test_runs: parsed.test_runs }
        : {}),
      ...(typeof parsed.stuck_ask_minutes === "number" &&
      Number.isFinite(parsed.stuck_ask_minutes) &&
      parsed.stuck_ask_minutes > 0
        ? { stuck_ask_minutes: parsed.stuck_ask_minutes }
        : {}),
      ...(typeof parsed.stuck_raise_minutes === "number" &&
      Number.isFinite(parsed.stuck_raise_minutes) &&
      parsed.stuck_raise_minutes > 0
        ? { stuck_raise_minutes: parsed.stuck_raise_minutes }
        : {}),
      ...(typeof parsed.stuck_end_minutes === "number" &&
      Number.isFinite(parsed.stuck_end_minutes) &&
      parsed.stuck_end_minutes >= 0
        ? { stuck_end_minutes: parsed.stuck_end_minutes }
        : {}),
      ...(typeof parsed.unhandled_tell_minutes === "number" &&
      Number.isFinite(parsed.unhandled_tell_minutes) &&
      parsed.unhandled_tell_minutes > 0
        ? { unhandled_tell_minutes: parsed.unhandled_tell_minutes }
        : {}),
      ...(typeof parsed.unhandled_raise_minutes === "number" &&
      Number.isFinite(parsed.unhandled_raise_minutes) &&
      parsed.unhandled_raise_minutes > 0
        ? { unhandled_raise_minutes: parsed.unhandled_raise_minutes }
        : {}),
      ...(typeof parsed.standstill_minutes === "number" &&
      Number.isFinite(parsed.standstill_minutes) &&
      parsed.standstill_minutes >= 0
        ? { standstill_minutes: parsed.standstill_minutes }
        : {}),
      ...(parsed.team_news === "on" || parsed.team_news === "off"
        ? { team_news: parsed.team_news }
        : {}),
      ...(typeof parsed.autocommit_after_minutes === "number" &&
      Number.isFinite(parsed.autocommit_after_minutes) &&
      parsed.autocommit_after_minutes >= 0
        ? { autocommit_after_minutes: parsed.autocommit_after_minutes }
        : {}),
      ...(typeof parsed.token_drift_percent === "number" &&
      Number.isFinite(parsed.token_drift_percent) &&
      parsed.token_drift_percent >= 0
        ? { token_drift_percent: parsed.token_drift_percent }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * This machine's Sector name (ADR 0003), from the fleet settings in the fleet home `o` names:
 * the setting `sector`, else `windows` or `macos`, else the fleet's name, else the host name.
 */
export function thisSector(
  o: FleetHomeOptions = {},
  platform: string = o.platform ?? process.platform,
): string {
  let settings: FleetSettings | null = null;
  try {
    settings = readFleetSettings(getFleetHome(o));
  } catch {
    settings = null;
  }
  return localSectorName({ platform, settings });
}

export function writeFleetSettings(
  homeDir: string,
  settings: FleetSettings,
): void {
  refuseRealWrite(homeDir, "the real fleet home's settings");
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

/** What is happening to a project; an entry that says nothing is active. */
export type ProjectState =
  | "new"
  | "registering"
  | "active"
  | "paused"
  | "de-registering";

/** Whether nothing is started or nudged in a project: every state but active. */
export const isHeld = (status: string | undefined): boolean =>
  status !== undefined && status !== "active";

export interface SpacedockEntry {
  name: string;
  path: string;
  registered_at?: string;
  /** Set by `fleetctl spacedock set`. */
  desc?: string;
  status?: ProjectState;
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

const registryFile = (homeDir: string): string =>
  joinPath(
    { platform: process.platform as Platform },
    homeDir,
    "spacedocks.json",
  );

/**
 * Windows refuses for a moment to rename over a file another program has open, or to open one
 * being renamed over: such a step is tried again for up to two seconds.
 */
function whenFree<T>(step: () => T): T {
  const until = Date.now() + 2000;
  for (;;) {
    try {
      return step();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      const busy =
        process.platform === "win32" &&
        ["EPERM", "EACCES", "EBUSY"].includes(code);
      if (!busy || Date.now() > until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** The list on disk. A missing file is an empty list; one that cannot be read is not. */
function loadRegistry(homeDir: string): {
  entries: SpacedockEntry[];
  unreadable: boolean;
} {
  try {
    const parsed = JSON.parse(
      whenFree(() => readFileSync(registryFile(homeDir), "utf8")),
    );
    if (Array.isArray(parsed)) return { entries: parsed, unreadable: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { entries: [], unreadable: false };
  }
  return { entries: [], unreadable: true };
}

/** The projects listed; none when the file is missing or cannot be read. */
export function readSpacedockRegistry(homeDir: string): SpacedockEntry[] {
  return loadRegistry(homeDir).entries;
}

/** Written beside the list and renamed over it, so a reader never sees half a list. */
function replaceRegistry(file: string, entries: SpacedockEntry[]): void {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`);
    whenFree(() => renameSync(tmp, file));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * For a person's registration or removal of a project: a list that cannot be read is kept under
 * another name, a new one is started, and the command says so. Does nothing to any other list.
 */
export function setAsideUnreadableRegistry(homeDir: string): void {
  if (!loadRegistry(homeDir).unreadable) return;
  refuseRealWrite(homeDir, "the real project registry");
  const file = registryFile(homeDir);
  const kept = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  whenFree(() => renameSync(file, kept));
  replaceRegistry(file, []);
  console.error(
    `The list of projects could not be read, so it was kept as ${kept} and a new list was started.`,
  );
}

/**
 * Write this machine's list of projects. A project that leaves or joins it is marked, and the mark
 * travels to the other machines (src/project-marks.ts); `marks: false` is for a write that is not
 * a removal or a registration made here.
 */
export function writeSpacedockRegistry(
  homeDir: string,
  entries: SpacedockEntry[],
  o: { marks?: boolean } = {},
): void {
  refuseRealWrite(homeDir, "the real project registry");
  mkdirSync(homeDir, { recursive: true });
  const file = registryFile(homeDir);
  const stored = loadRegistry(homeDir);
  if (stored.unreadable)
    throw new Error(
      `the list of projects ${file} cannot be read, so nothing was written over it`,
    );
  replaceRegistry(file, entries);
  if (o.marks !== false) noteRegistryChange(homeDir, stored.entries, entries);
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

/** In the system's temporary folder, or in a checkout's folder for tests (`.fleet/test-scratch`). */
function isThrowaway(path: string, tempRoots?: string[]): boolean {
  return (
    isInTempFolder(path, tempRoots) ||
    /[\\/]\.fleet[\\/]test-scratch([\\/]|$)/.test(path)
  );
}

/**
 * True for a temporary project seen from a fleet home that is not itself temporary (task P30.SS2.SH5.T16): the one rule
 * of registering and of the watcher's sweep. It asks nothing about HOME: a try-it script that set HOME to an empty
 * folder kept the real FLEET_HOME, and its made-up project got into the real fleet.
 */
export function isTemporaryProject(
  path: string,
  fleetHome: string,
  tempRoots?: string[],
): boolean {
  return !isThrowaway(fleetHome, tempRoots) && isThrowaway(path, tempRoots);
}

/**
 * True when `path` is a temporary project and the fleet home is a real one. A scratch repository
 * is never registered in the real fleet: its folder is soon gone and the registry would list
 * it as missing for good. A run that names a temporary fleet home of its own (the tests, the dev
 * gates) is unaffected.
 */
export function isScratchInRealHome(
  path: string,
  opts: FleetHomeOptions & { tempRoots?: string[] } = {},
): boolean {
  const env = opts.env ?? process.env;
  const given = opts.fleetHome?.trim() ? opts.fleetHome : undefined;
  const named = given ?? (env[FLEET_HOME_ENV]?.trim() || undefined);
  if (named === undefined) return isThrowaway(path, opts.tempRoots);
  // A home named by FLEET_HOME that is where this run's HOME would put it (a shell that exported it) is
  // the real one wherever it lies.
  if (given === undefined) {
    const { [FLEET_HOME_ENV]: _unset, ...rest } = env;
    const realDefault = getFleetHome({ ...opts, env: rest });
    if (sameFolder(named, realDefault, opts))
      return isThrowaway(path, opts.tempRoots);
  }
  const home = normalizePath(named, {
    platform: process.platform as Platform,
    home: opts.home ?? homedir(),
  });
  return isTemporaryProject(path, home, opts.tempRoots);
}

function sameFolder(a: string, b: string, opts: FleetHomeOptions): boolean {
  const p = {
    platform: process.platform as Platform,
    home: opts.home ?? homedir(),
  };
  return registryKey(normalizePath(a, p), p) === registryKey(b, p);
}

/**
 * The key two registry paths share when they are the same folder (task P4.SS1.SH1.T3): the real
 * path (symlinks resolved) when the folder exists, else the normalised path; case folded on
 * Windows and macOS. `~/Documents/GitHub` being a symlink to `~/Code/GitHub` is one project.
 */
export function registryKey(
  path: string,
  p: { platform: Platform; home?: string },
): string {
  let norm = String(path);
  try {
    norm = normalizePath(norm, p);
  } catch {
    // keep as given
  }
  try {
    norm = realpathSync.native(norm);
  } catch {
    // a folder that is gone keeps its own path
  }
  const t = norm.replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin"
    ? t.toLowerCase()
    : t;
}

/** The real path of a folder that exists, else the normalised path. */
function realOrNormal(
  path: string,
  p: { platform: Platform; home?: string },
): string {
  const norm = normalizePath(path, p);
  try {
    return realpathSync.native(norm);
  } catch {
    return norm;
  }
}

/**
 * The registry with each project once: entries naming the same folder (by real path) merge into
 * the first, which keeps its name, description and status and gains the others' machines.
 */
export function dedupeSpacedocks(
  entries: SpacedockEntry[],
  p: { platform: Platform; home?: string },
): SpacedockEntry[] {
  const out: SpacedockEntry[] = [];
  const at = new Map<string, number>();
  for (const e of entries) {
    const k = registryKey(String(e.path), p);
    const i = at.get(k);
    if (i === undefined) {
      at.set(k, out.length);
      out.push(e);
      continue;
    }
    const kept = out[i] as SpacedockEntry;
    const machines = [
      ...new Set([...(kept.machines ?? []), ...(e.machines ?? [])]),
    ];
    if (machines.length > 0) kept.machines = machines;
    kept.desc ??= e.desc;
    if (kept.desc === undefined) delete kept.desc;
  }
  return out;
}

export function registerSpacedock(
  opts: RegisterSpacedockOptions,
): RegisterResult {
  // Registry entries are real paths on this machine, so normalise them with the
  // running platform, not the simulated one.
  const p = { platform: process.platform as Platform, home: opts.home };
  const normalizedPath = realOrNormal(opts.spacedock.path, p);
  if (isScratchInRealHome(normalizedPath, opts)) {
    return {
      registered: false,
      scratch: true,
      entry: { name: opts.spacedock.name, path: normalizedPath },
      homeDir: getFleetHome(opts),
    };
  }
  const { homeDir } = ensureFleetHome(opts);
  setAsideUnreadableRegistry(homeDir);

  const entries = readSpacedockRegistry(homeDir);
  const key = registryKey(normalizedPath, p);
  const existing = entries.find((e) => registryKey(String(e.path), p) === key);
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
  o: { home?: string; fleetHome: string; root?: string | null },
): string {
  try {
    return toPortable(path, o);
  } catch {
    return path;
  }
}

/**
 * The FleetCommand repository this machine's fleet belongs to, or null when there is none here.
 * A fleet home inside a FleetCommand checkout (`<repo>/.fleet/home`) names its repository. With the
 * fleet home in its old place and no FLEET_HOME of the caller's own, it is the FleetCommand checkout
 * in the fleet root (`findFleetRoot`). A git checkout only.
 */
export function fleetCommandRepo(
  homeDir: string,
  opts: FleetHomeOptions = {},
): string | null {
  const exists = opts.exists ?? existsSync;
  const p = { platform: process.platform as Platform, home: opts.home };
  const parts = normalizePath(homeDir, p).split(/[\\/]+/);
  const tail = parts.slice(-REPO_FLEET_HOME.length);
  const fold = (s: string) =>
    process.platform === "win32" || process.platform === "darwin"
      ? s.toLowerCase()
      : s;
  if (
    tail.length === REPO_FLEET_HOME.length &&
    tail.every((t, i) => fold(t) === fold(REPO_FLEET_HOME[i] as string))
  ) {
    const repo = parts
      .slice(0, -2)
      .join(process.platform === "win32" ? "\\" : "/");
    return exists(joinPath(p, repo, ".git")) ? repo : null;
  }
  const env = opts.env ?? process.env;
  const named = opts.fleetHome ?? env[FLEET_HOME_ENV];
  if (named !== undefined && named.trim() !== "") return null;
  const root = findFleetRoot(opts);
  if (root === null) return null;
  const repo = joinPath(p, root, "FleetCommand");
  return exists(joinPath(p, repo, ".git")) ? repo : null;
}

/**
 * Puts the FleetCommand repository in this fleet's registry when it is missing (task P9.SS2.SH2.T1):
 * FleetCommand is a Spacedock on every Sector without a manual commission. Returns the entries.
 */
function withFleetCommand(
  homeDir: string,
  entries: SpacedockEntry[],
  opts: FleetHomeOptions,
): SpacedockEntry[] {
  let repo: string | null = null;
  try {
    repo = fleetCommandRepo(homeDir, opts);
  } catch {
    return entries;
  }
  if (repo === null) return entries;
  const p = { platform: process.platform as Platform, home: opts.home };
  const want = registryKey(repo, p);
  const has = entries.some((e) => registryKey(String(e.path), p) === want);
  if (has) return entries;
  const next = [
    ...entries,
    {
      name: repoName(repo),
      path: realOrNormal(repo, p),
      registered_at: new Date().toISOString(),
    },
  ];
  try {
    writeSpacedockRegistry(homeDir, next, { marks: false });
  } catch {
    // A registry that cannot be written still lists FleetCommand this time.
  }
  return next;
}

export function listSpacedocks(opts: FleetHomeOptions = {}): SpacedockRecord[] {
  const homeDir = getFleetHome(opts);
  const p = { platform: process.platform as Platform, home: opts.home };
  const stored = readSpacedockRegistry(homeDir);
  const once = dedupeSpacedocks(stored, p);
  if (once.length !== stored.length) {
    try {
      writeSpacedockRegistry(homeDir, once);
    } catch {
      // The list is still each project once this time.
    }
  }
  const entries = withFleetCommand(homeDir, once, opts);
  // Read once for the whole list, not once for each project (task P30.SS1.SH1.T44): the watcher lists them many times a second.
  const root = projectsRoot({ home: opts.home, fleetHome: homeDir });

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
      portable: portableOrPath(norm, {
        home: opts.home,
        fleetHome: homeDir,
        root,
      }),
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
