// The machine-level essentials `fleetctl doctor` prints first (review fix 08, decision D21):
// herdr-core found and running, herdr-app found, the installed fleetctl and its version, git,
// each Ship Class program on PATH, and the watcher. They need no Spacedock, so they run from any
// folder. A missing core, a missing app or no Ship Class program at all fails the run; anything
// else is information. No agent program is ever started: Ship Class programs are only looked up
// on PATH, and sign-in is reported as not checked because no check exists that starts none.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { SHIP_CLASSES, type ShipClass } from "./adapters.ts";
import { getFleetHome } from "./fleet-home.ts";
import { coreStatus, coreStatusLine } from "./hc-cli.ts";
import { findHerdrApp } from "./install.ts";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import { getVersion } from "./version.ts";
import { runningWatcher, watcherPaths } from "./watcher.ts";

/** How doctor looks at the machine; tests pass stand-ins for every probe. */
export interface EssentialsProbe {
  /** Whether herdr-core answers, by the read-only check `hc status` makes. */
  core: () => Promise<{ running: boolean; line: string }>;
  /** The `hc` program, or undefined when it is not installed. */
  hcProgram: () => string | undefined;
  /** The `herdr-app` program, or undefined when it is not installed. */
  herdrApp: () => string | undefined;
  /** A program on PATH, or undefined. Only looks; never runs it. */
  which: (program: string) => string | undefined;
  /** The `--version` output of fleetctl or git; undefined when it cannot be run. Never an agent program. */
  version: (program: string) => string | undefined;
  /** The running watcher, or undefined. */
  watcher: () => { pid: number; started: string } | undefined;
}

export interface EssentialLine {
  /** What was checked: `herdr-core`, `herdr-app`, `fleetctl`, `git`, `watcher` or a Ship Class name. */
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
  return {
    core: async () => {
      const r = await coreStatus();
      return r.ok
        ? { running: true, line: coreStatusLine(r.status) }
        : { running: false, line: r.error.message };
    },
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
    which,
    version: (program) => {
      const r = spawnSync(program, ["--version"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 15_000,
      });
      if (r.error !== undefined || r.status !== 0) return undefined;
      return r.stdout.trim().split("\n")[0]?.trim() || undefined;
    },
    watcher: () => runningWatcher(watcherPaths(getFleetHome())),
  };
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
  if (app !== undefined)
    lines.push({ name: "herdr-app", ok: true, line: `herdr-app: ok, ${app}` });
  else {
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
  } else
    lines.push({
      name: "fleetctl",
      ok: false,
      line: `fleetctl: not on PATH (this one is ${getVersion()}); run bun run upgrade in the FleetCommand checkout`,
    });

  const git = probe.version("git");
  lines.push(
    git === undefined
      ? {
          name: "git",
          ok: false,
          line: "git: not found on PATH; install git 2.20 or newer",
        }
      : { name: "git", ok: true, line: `git: ok, ${git}` },
  );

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
          ? `ship class ${cls.name}: ok, ${cls.program} at ${at}; sign-in: not checked`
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

  return { lines, fatal };
}
