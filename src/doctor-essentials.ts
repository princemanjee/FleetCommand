// The machine-level essentials `fleetctl doctor` prints first (review fix 08, decision D21):
// herdr-core found and running (and, on Linux, whether it outlives the login that started it), herdr-app found, the installed fleetctl and its version, git,
// each Ship Class program on PATH, the watcher, and where secret values are kept (gap G3). They
// need no Spacedock, so they run from any folder. A missing core, a missing app, a missing or too-old git, or no Ship Class program at
// all fails the run; anything else is information. No agent program is ever started: Ship Class
// programs are only looked up on PATH, and sign-in is reported as not checked because no check
// exists that starts none.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SHIP_CLASSES, type ShipClass } from "./adapters.ts";
import { berthRootOf } from "./berth.ts";
import { readSectorDiskStatus, sectorDiskLine } from "./disk-guard.ts";
import { getFleetHome, thisSector } from "./fleet-home.ts";
import { coreStatus, coreStatusLine } from "./hc-cli.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { herdrIconLine } from "./insignia-cli.ts";
import { findHerdrApp, herdrHomeDir } from "./install.ts";
import {
  chooseLinuxStore,
  linuxStoreLine,
  secretValuesFile,
} from "./linux-secrets.ts";
import { secretsKeychain } from "./mac-secrets.ts";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import { findRepoRoot } from "./plan-store.ts";
import {
  isReleaseInstall,
  releaseBinFolder,
  releaseUpgradeCommand,
} from "./release-install.ts";
import { namesWithoutValue } from "./secret-store.ts";
import { missingValuesLine } from "./secret-sync.ts";
import { installedUiDigest, memberBuildLines } from "./sector-builds.ts";
import { type StrayCpuLine, strayCpuLines } from "./stray-cpu.ts";
import { getVersion } from "./version.ts";
import { wakesLine } from "./wake-late.ts";
import { runningWatcher, watcherPaths } from "./watcher.ts";
import { FLEET_LAYOUTS, SWITCH_COMMAND, shownLayout } from "./window-layout.ts";

/** Everything below this git version is too old for the berth worktrees fleetctl builds. */
export const MIN_GIT_MAJOR = 2;
export const MIN_GIT_MINOR = 20;

/** Parse a `git --version` line; null when it does not look like one. */
export function parseGitVersion(
  text: string,
): { major: number; minor: number } | null {
  const m = /^git version (\d+)\.(\d+)/.exec(text.trim());
  if (m === null) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

/** The report line for a `git --version` output that is missing, unparseable or too old. */
export function checkGitVersion(text: string): string | null {
  const min = `git ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR} or newer`;
  if (text.trim() === "")
    return `cannot find git on the PATH (fleetctl needs ${min})`;
  const v = parseGitVersion(text);
  if (v === null)
    return `cannot parse the git version "${text.trim()}" (fleetctl needs ${min})`;
  if (
    v.major < MIN_GIT_MAJOR ||
    (v.major === MIN_GIT_MAJOR && v.minor < MIN_GIT_MINOR)
  )
    return `unsupported git version ${v.major}.${v.minor} (fleetctl needs ${min})`;
  return null;
}

/** How doctor looks at the machine; tests pass stand-ins for every probe. */
export interface EssentialsProbe {
  /**
   * Whether herdr-core answers, by the read-only check `hc status` makes. A running core also
   * says whether systemd keeps it alive after logout (null: no systemd user manager, or unknown)
   * and the account `loginctl enable-linger` would name.
   */
  core: () => Promise<{
    running: boolean;
    line: string;
    keepsRunningAfterLogout?: boolean | null;
    lingerUser?: string | null;
  }>;
  /** The machine's OS; the core-lifetime line is printed only on Linux. */
  platform?: Platform;
  /** The `hc` program, or undefined when it is not installed. */
  hcProgram: () => string | undefined;
  /** The `herdr-app` program, or undefined when it is not installed. */
  herdrApp: () => string | undefined;
  /**
   * Whether the Herdr app shows the FleetCommand insignia or Herdr's own icon (bug B48). Only
   * looks; never changes the app. Information: it never fails the run. Absent where not checked.
   */
  herdrIcon?: (app: string) => { ok: boolean; line: string } | undefined;
  /** A program on PATH, or undefined. Only looks; never runs it. */
  which: (program: string) => string | undefined;
  /** The `--version` output of fleetctl or git; undefined when it cannot be run. Never an agent program. */
  version: (program: string) => string | undefined;
  /** The running watcher, or undefined. */
  watcher: () => { pid: number; started: string } | undefined;
  /**
   * Where a release install keeps fleetctl and how to install the latest release again, or
   * undefined when this is not a release install (no source checkout for `bun run upgrade`, D24).
   */
  release?: () => { bin: string; upgrade: string } | undefined;
  /**
   * The line that names where secret values are kept on this machine (gap G3). Information only;
   * never fails the run. Absent where nothing is said.
   */
  secretStore?: () => Promise<string>;
  /**
   * The names the fleet home lists whose value is not in this machine's secret store (task
   * P10.SS1.SH1.T65). Information with the way out; never fails the run. Absent where not checked.
   */
  secretsWithoutValue?: () => Promise<string[]>;
  /**
   * Whether the Herdr window shows a FleetCommand layout (P2.SS1.SH1.T71); undefined where
   * FleetView is not installed. Information only.
   */
  window?: () => { ok: boolean; line: string } | undefined;
  /**
   * Free disk space on this Sector's Berth volume against `min_free_disk_gb` (task
   * P17.SS2.SH1.T1). Information only; never fails the run.
   */
  disk?: () => EssentialLine | undefined;
  /**
   * Wakes for the First Mate that wait here too long, or for a machine that is away (task
   * P30.SS1.SH1.T66); undefined when there are none. Information only.
   */
  wakes?: () => string | undefined;
  /** One line per fleet member on its build against this machine's. Information only. */
  members?: () => Promise<{ name: string; ok: boolean; line: string }[]>;
  /**
   * Stray CPU check (task P17.SS3.SH1.T2): one line per idle Sector with a process burning CPU,
   * or whose CPU could not be read. Sectors with an active Task are not flagged. Information only.
   */
  strayCpu?: () => Promise<StrayCpuLine[]>;
}

export interface EssentialLine {
  /** What was checked: `herdr-core`, `herdr-core lifetime`, `herdr-app`, `fleetctl`, `git`, `watcher` or a Ship Class name. */
  name: string;
  ok: boolean;
  /** The line doctor prints. */
  line: string;
}

export interface Essentials {
  lines: EssentialLine[];
  /** The problems that make doctor exit 1 (D21); empty when FleetCommand can run. */
  fatal: string[];
}

/** The real probes, on this machine. */
export function machineProbe(
  o: {
    platform?: Platform;
    home?: string;
    env?: Record<string, string | undefined>;
    target?: string;
  } = {},
): EssentialsProbe {
  const platform = o.platform ?? (process.platform as Platform);
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const isFile = fsIsFile(platform);
  const which = (program: string): string | undefined =>
    resolveProgram(program, {
      platform,
      pathEnv: env.PATH ?? env.Path ?? "",
      pathExt: env.PATHEXT,
      isFile,
    });
  const herdrHome = herdrHomeDir({ platform, home, env });
  const version = (program: string): string | undefined => {
    const r = spawnSync(program, ["--version"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
    });
    if (r.error !== undefined || r.status !== 0) return undefined;
    return r.stdout.trim().split("\n")[0]?.trim() || undefined;
  };
  return {
    window: () => {
      if (!existsSync(join(herdrHome, "mods", "fleet-view"))) return undefined;
      const shown = shownLayout(herdrHome);
      return FLEET_LAYOUTS.includes(shown)
        ? { ok: true, line: `herdr window: ok, layout ${shown}` }
        : {
            ok: false,
            line: `herdr window: on layout ${shown}, not a FleetCommand layout; run: ${SWITCH_COMMAND}`,
          };
    },
    disk: () => {
      const sector = thisSector({ platform, home, env });
      let target = o.target;
      if (target !== undefined) {
        try {
          const root = findRepoRoot(target, { platform, home });
          target = berthRootOf(root, platform, home);
        } catch {
          // outside a git repository; measure the target folder's volume directly
        }
      }
      const status = readSectorDiskStatus({ platform, home, env, target });
      return sectorDiskLine(
        sector,
        status,
        status === null ? "could not read free space" : undefined,
      );
    },
    members: async () => {
      const session = await connectHc({ timeoutMs: 10_000 });
      try {
        const client = createHcClient(session);
        await client.hello();
        const fleetctl = which("fleetctl");
        return await memberBuildLines(
          client,
          {
            version: fleetctl === undefined ? getVersion() : version(fleetctl),
            ui: installedUiDigest(herdrHome),
          },
          env,
        );
      } finally {
        session.close();
      }
    },
    strayCpu: async () => {
      const session = await connectHc({ timeoutMs: 10_000 });
      try {
        const client = createHcClient(session);
        await client.hello();
        return await strayCpuLines(client, { env });
      } finally {
        session.close();
      }
    },
    core: async () => {
      const r = await coreStatus();
      return r.ok
        ? {
            running: true,
            line: coreStatusLine(r.status),
            keepsRunningAfterLogout:
              r.status.keeps_running_after_logout ?? null,
            lingerUser: r.status.logout_linger_user ?? null,
          }
        : { running: false, line: r.error.message };
    },
    platform,
    hcProgram: () => {
      const fallback = joinPath(
        { platform, home },
        home,
        ".local",
        "bin",
        platform === "win32" ? "hc.exe" : "hc",
      );
      return which("hc") ?? (isFile(fallback) ? fallback : undefined);
    },
    herdrApp: () => findHerdrApp({ platform, home, env }),
    herdrIcon: (app) =>
      herdrIconLine({
        out: () => {},
        err: () => {},
        platform,
        home,
        env,
        herdrApp: app,
        execPath: process.execPath,
      }),
    which,
    version,
    watcher: () => runningWatcher(watcherPaths(getFleetHome())),
    wakes: () => wakesLine(getFleetHome()),
    release: () =>
      isReleaseInstall({ platform, home, env })
        ? {
            bin: releaseBinFolder({ platform, home, env }),
            upgrade: releaseUpgradeCommand(platform),
          }
        : undefined,
    secretStore: async () => {
      if (platform === "linux") {
        const choice = await chooseLinuxStore({ env });
        return linuxStoreLine(choice, secretValuesFile(env, home));
      }
      return platform === "darwin"
        ? `secret store: ok, FleetCommand's keychain file ${secretsKeychain(home)}`
        : "secret store: ok, Windows Credential Manager";
    },
    secretsWithoutValue: () => namesWithoutValue({ platform, home }),
  };
}

/**
 * The Linux line on how long herdr-core lives (gap G14). Without a systemd user manager, or with
 * one that does not linger, the core ends with whatever started it: fine for a machine a remote
 * `hc` serves over SSH, not for one that should keep agents alive on its own. Information only.
 */
export function coreLifetimeLine(
  keeps: boolean | null | undefined,
  user: string | null | undefined,
): string {
  const linger = `sudo loginctl enable-linger ${user ?? "$USER"}`;
  if (keeps === true)
    return "herdr-core lifetime: ok, systemd keeps it running after logout (lingering on)";
  if (keeps === false)
    return `herdr-core lifetime: it stops at your last logout; to keep agents alive on their own, run: ${linger}`;
  return `herdr-core lifetime: no systemd user manager here, so herdr-core ends with whatever started it; fine when a remote hc serves this machine over SSH, but to keep agents alive on their own use a systemd host and run: ${linger}`;
}

/** Look at the machine and say, one line each, what FleetCommand has and lacks. */
export async function checkEssentials(
  probe: EssentialsProbe,
  classes: readonly ShipClass[] = SHIP_CLASSES,
): Promise<Essentials> {
  const lines: EssentialLine[] = [];
  const fatal: string[] = [];

  const core = await probe.core();
  const hc = probe.hcProgram();
  if (core.running) {
    lines.push({
      name: "herdr-core",
      ok: true,
      line: `herdr-core: ok, ${core.line}`,
    });
    if (probe.platform === "linux")
      lines.push({
        name: "herdr-core lifetime",
        ok: core.keepsRunningAfterLogout === true,
        line: coreLifetimeLine(core.keepsRunningAfterLogout, core.lingerUser),
      });
  } else if (hc === undefined) {
    const line =
      "herdr-core: not installed; install Herdr from https://herdr.dev and open it once";
    lines.push({ name: "herdr-core", ok: false, line });
    fatal.push(line);
  } else {
    const line = `herdr-core: not running (${hc}); start it with: hc server start`;
    lines.push({ name: "herdr-core", ok: false, line });
    fatal.push(line);
  }

  const app = probe.herdrApp();
  if (app !== undefined) {
    lines.push({ name: "herdr-app", ok: true, line: `herdr-app: ok, ${app}` });
    const icon = probe.herdrIcon?.(app);
    if (icon !== undefined)
      lines.push({ name: "herdr-app icon", ok: icon.ok, line: icon.line });
  } else {
    const line =
      "herdr-app: not found; install Herdr from https://herdr.dev (or set HERDR_APP_PATH)";
    lines.push({ name: "herdr-app", ok: false, line });
    fatal.push(line);
  }

  const fleetctl = probe.which("fleetctl");
  if (fleetctl !== undefined) {
    const v = probe.version(fleetctl);
    lines.push({
      name: "fleetctl",
      ok: true,
      line: `fleetctl: ok, ${fleetctl} ${v ?? "(version unknown)"}`,
    });
  } else {
    const release = probe.release?.();
    lines.push({
      name: "fleetctl",
      ok: false,
      line:
        release === undefined
          ? `fleetctl: not on PATH (this one is ${getVersion()}); run bun run upgrade in the FleetCommand checkout`
          : `fleetctl: not on PATH (this one is ${getVersion()}); add ${release.bin} to your PATH, or run ${release.upgrade} again`,
    });
  }

  // git below the minimum cannot build berth worktrees, so a missing or too-old git fails the run.
  const git = probe.version("git");
  const gitProblem = git === undefined ? null : checkGitVersion(git);
  if (git === undefined || gitProblem !== null) {
    const line =
      git === undefined
        ? `git: not found on PATH; install git ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR} or newer`
        : `git: ${gitProblem}; upgrade git to ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR} or newer`;
    lines.push({ name: "git", ok: false, line });
    fatal.push(line);
  } else lines.push({ name: "git", ok: true, line: `git: ok, ${git}` });

  // One line per Ship Class. Each is optional; none at all means no agent can be dispatched.
  let anyClass = false;
  for (const cls of classes) {
    const at = probe.which(cls.program);
    if (at !== undefined) anyClass = true;
    lines.push({
      name: cls.name,
      ok: at !== undefined,
      line:
        at !== undefined
          ? `ship class ${cls.name}: ok, ${cls.program} at ${at}${
              cls.reportsVersion === true
                ? ` ${probe.version(at) ?? "(version unknown)"}`
                : ""
            }; sign-in: not checked`
          : `ship class ${cls.name}: ${cls.program} not on PATH (optional; install it to use this class)`,
    });
  }
  if (!anyClass) {
    const line =
      "ship classes: none installed; install at least one, for example Claude Code (claude)";
    lines.push({ name: "ship classes", ok: false, line });
    fatal.push(line);
  }

  const w = probe.watcher();
  lines.push(
    w !== undefined
      ? {
          name: "watcher",
          ok: true,
          line: `watcher: ok, running pid ${w.pid} since ${w.started}`,
        }
      : {
          name: "watcher",
          ok: false,
          line: "watcher: not running; start it with: fleetctl watch --background",
        },
  );

  const wakes = probe.wakes?.();
  if (wakes !== undefined)
    lines.push({ name: "wakes", ok: false, line: wakes });

  const window = probe.window?.();
  if (window !== undefined) lines.push({ name: "herdr window", ...window });

  const disk = probe.disk?.();
  if (disk !== undefined) lines.push(disk);

  if (core.running && probe.members !== undefined) {
    try {
      lines.push(...(await probe.members()));
    } catch (e) {
      lines.push({
        name: "sectors",
        ok: false,
        line: `sectors: builds not checked, ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  if (core.running && probe.strayCpu !== undefined) {
    try {
      lines.push(...(await probe.strayCpu()));
    } catch (e) {
      lines.push({
        name: "stray CPU",
        ok: false,
        line: `stray CPU not checked, ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  if (probe.secretStore !== undefined) {
    const line = await probe.secretStore();
    lines.push({ name: "secret store", ok: true, line });
  }
  if (probe.secretsWithoutValue !== undefined) {
    const line = missingValuesLine(await probe.secretsWithoutValue());
    if (line !== undefined) lines.push({ name: "secrets", ok: false, line });
  }

  return { lines, fatal };
}
