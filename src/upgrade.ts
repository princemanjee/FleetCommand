// `fleetctl upgrade`: bring an installed FleetCommand up to the build that runs this command, in
// one step. Run from a new compiled build (for example `dist/` after `bun run release`, or
// through `bun run upgrade`), it puts that binary in place of the fleetctl the screens run
// (the installed mod's fleetctl file) and of the fleetctl on PATH, and then runs
// `fleetctl install ui` from the package beside the build, recording the installed path, so
// the app runs the new program and the new mod. Run from a source checkout, there is no binary
// to place: it installs the UI and the screens run that checkout. A Windows program that is
// running cannot be overwritten but can be renamed, so the old binary is moved aside to
// `<name>.old` first. Every path goes through ./paths.ts; programs start from argument lists.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import {
  homeElsewhere,
  mainCheckoutOf,
  registeredCopyElsewhere,
  sameFolder,
} from "./clones.ts";
import { isInTempFolder, systemTempRoots } from "./fleet-home.ts";
import {
  FLEETCTL_FILE,
  FLEETCTL_UI_DIR_ENV,
  fleetctlInvocation,
  herdrHomeDir,
  type InstallOptions,
  runInstallCommand,
  uiPackageRoot,
} from "./install.ts";
import { realThrowawayReason } from "./install-scope.ts";
import { cleanCopyAllowed } from "./land-update-guard.ts";
import {
  type CodeSignature,
  FLEETCTL_IDENTIFIER,
  readSignature,
} from "./mac-signing.ts";
import {
  type FileProbe,
  fsIsFile,
  joinPath,
  normalizePath,
  type Platform,
  resolveProgram,
} from "./paths.ts";

export const UPGRADE_USAGE =
  "Usage: fleetctl upgrade [--to <path>] [--home <dir>] [--ui-dir <dir>]";

export interface UpgradeArgs {
  to?: string;
  herdrHome?: string;
  uiDir?: string;
}

/** Parse `fleetctl upgrade`'s arguments; undefined on anything else. */
export function parseUpgradeArgs(args: string[]): UpgradeArgs | undefined {
  const r: UpgradeArgs = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.split(/=(.*)/s, 2) as [string, string?];
    if (key !== "--to" && key !== "--home" && key !== "--ui-dir")
      return undefined;
    const v = inline ?? args[++i];
    if (v === undefined || v.trim() === "") return undefined;
    if (key === "--to") r.to = v;
    else if (key === "--home") r.herdrHome = v;
    else r.uiDir = v;
  }
  return r;
}

/** True when two paths name the same file under the platform's rules (Windows ignores case). */
function samePath(a: string, b: string, platform: Platform): boolean {
  const na = normalizePath(a, { platform });
  const nb = normalizePath(b, { platform });
  return platform === "win32"
    ? na.toLowerCase() === nb.toLowerCase()
    : na === nb;
}

/** The compiled fleetctl an installed mod runs, from its fleetctl file; undefined otherwise. */
export function installedFleetctl(
  herdrHome: string,
  opts: { platform: Platform; isFile?: FileProbe },
): string | undefined {
  const isFile = opts.isFile ?? fsIsFile(opts.platform);
  const file = joinPath(opts, herdrHome, "mods", "fleet-view", FLEETCTL_FILE);
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as {
      command?: unknown;
      args?: unknown;
    };
    if (typeof v.command !== "string" || v.command.trim() === "")
      return undefined;
    if (Array.isArray(v.args) && v.args.length > 0) return undefined;
    return isFile(v.command) ? v.command : undefined;
  } catch {
    return undefined;
  }
}

/** Where to look for the installed fleetctl. */
export interface InstalledPlace {
  platform: Platform;
  /** The account's home folder. Default: this process's. */
  home?: string;
  herdrHome: string;
  env: Record<string, string | undefined>;
  isFile?: FileProbe;
  /** The system's temporary folders; tests pass a stand-in. */
  tempRoots?: string[];
}

/**
 * True for a program in the temporary folder: the system clears it, so it is no installed place (task
 * P30.SS1.SH1.T34). A Herdr home that is itself temporary is a throwaway install, whose program may be there too.
 * Windows is left as it was.
 */
export function inTemporaryPlace(
  program: string,
  o: Pick<InstalledPlace, "platform" | "herdrHome" | "tempRoots">,
): boolean {
  if (o.platform === "win32") return false;
  const roots = o.tempRoots ?? [
    ...systemTempRoots(),
    // The Mac's per-user temporary folders, also where TMPDIR is not set.
    ...(o.platform === "darwin"
      ? ["/var/folders", "/private/var/folders"]
      : []),
  ];
  return isInTempFolder(program, roots) && !isInTempFolder(o.herdrHome, roots);
}

/** Where fleetctl goes on macOS and Linux when nothing else says; scripts/install.sh puts it there too. */
function usualProgram(o: InstalledPlace): string {
  const home = o.home ?? homedir();
  return joinPath(
    { platform: o.platform, home },
    home,
    ".local",
    "bin",
    "fleetctl",
  );
}

/** The fleetctl the installed mod names, then the first on PATH; those in the temporary folder apart. */
function namedPrograms(o: InstalledPlace): {
  installed: string[];
  temporary: string[];
} {
  const named = [
    installedFleetctl(o.herdrHome, { platform: o.platform, isFile: o.isFile }),
    resolveProgram("fleetctl", {
      platform: o.platform,
      pathEnv: o.env.PATH ?? o.env.Path ?? "",
      pathExt: o.env.PATHEXT,
      isFile: o.isFile ?? fsIsFile(o.platform),
    }),
  ].filter((c) => c !== undefined);
  return {
    installed: named.filter((c) => !inTemporaryPlace(c, o)),
    temporary: named.filter((c) => inTemporaryPlace(c, o)),
  };
}

/**
 * The installed fleetctl, which the watcher and its login item run: the one the installed mod names, else (that one
 * is missing or in the temporary folder) the one on PATH, else ~/.local/bin/fleetctl. Undefined when there is none.
 */
export function installedProgram(o: InstalledPlace): string | undefined {
  // Windows keeps to the mod's own (T34 is about macOS and Linux).
  if (o.platform === "win32")
    return installedFleetctl(o.herdrHome, {
      platform: o.platform,
      isFile: o.isFile,
    });
  const first = namedPrograms(o).installed[0];
  if (first !== undefined) return first;
  const usual = usualProgram(o);
  const there = (o.isFile ?? fsIsFile(o.platform))(usual);
  return there && !inTemporaryPlace(usual, o) ? usual : undefined;
}

/**
 * Where the running build goes: `--to` alone when given; else the fleetctl the installed mod
 * runs, then the fleetctl on PATH (each once, never the running program itself). The first is
 * the one the screens will run. One in the temporary folder is never a target; when there is no
 * other, the build goes to ~/.local/bin/fleetctl.
 */
export function upgradeTargets(
  opts: InstalledPlace & { running: string; to?: string },
): string[] {
  const { platform } = opts;
  if (opts.to !== undefined) return [normalizePath(opts.to, { platform })];
  const { installed, temporary } = namedPrograms(opts);
  const found =
    installed.length === 0 && temporary.length > 0
      ? [usualProgram(opts)]
      : installed;
  const out: string[] = [];
  for (const c of found) {
    if (samePath(c, opts.running, platform)) continue;
    if (out.some((o) => samePath(o, c, platform))) continue;
    out.push(c);
  }
  return out;
}

/** True when two files hold the same bytes. */
function sameBytes(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

/**
 * Put the program at `from` in place of `to`. The new copy is written beside `to` first; on
 * Windows the old program is renamed to `<to>.old` (a running program can be renamed, not
 * overwritten; an `.old` still in use gets a dated name), then the copy takes the name.
 * Returns where the old program went, if anywhere.
 */
export function placeProgram(
  from: string,
  to: string,
  platform: Platform,
): { old?: string } {
  const fresh = `${to}.new`;
  // On a clean machine the folder is not there yet (`--to %LOCALAPPDATA%\Programs\fleetctl\...`).
  mkdirSync(dirname(to), { recursive: true });
  rmSync(fresh, { force: true });
  copyFileSync(from, fresh);
  if (platform !== "win32") {
    chmodSync(fresh, 0o755);
    renameSync(fresh, to);
    return {};
  }
  let old: string | undefined;
  if (existsSync(to)) {
    old = `${to}.old`;
    try {
      rmSync(old, { force: true });
    } catch {
      old = `${to}.old-${Date.now()}`;
    }
    renameSync(to, old);
  }
  try {
    renameSync(fresh, to);
  } catch (e) {
    if (old !== undefined) renameSync(old, to);
    throw e;
  }
  return old === undefined ? {} : { old };
}

export interface UpgradeOptions
  extends Pick<
    InstallOptions,
    | "out"
    | "err"
    | "check"
    | "ask"
    | "herdrApp"
    | "includeDefault"
    | "icons"
    | "rea"
    | "window"
  > {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  srcDir?: string;
  execPath?: string;
  isFile?: FileProbe;
  /** The system's temporary folders; tests pass a stand-in. */
  tempRoots?: string[];
  /** The Windows path to check and add to; tests pass a stand-in. */
  windowsPath?: WindowsPath;
  /**
   * Why this is a throwaway install whose Windows user path stays as it is, or undefined for the real
   * install (task P10.SS1.SH1.T100); tests pass a stand-in.
   */
  throwaway?: () => string | undefined;
  /** How the placed program's version is read; tests pass a stand-in. */
  version?: (program: string) => string | undefined;
  /** How a Mac program's code signature is read; tests pass a stand-in. */
  signature?: (program: string) => CodeSignature | undefined;
  /**
   * Task P10.SS1.SH1.T131: after the build is in place, start upgrading the rest of the fleet to it; returns the line
   * to print. The CLI passes src/fleet-upgrade.ts startSpread; left out (tests), nothing else is upgraded.
   */
  spread?: (program: string) => string | undefined;
}

/** True when a Mac program carries the stable fleetctl signature (not ad hoc). */
function stablySigned(sig: CodeSignature | undefined): boolean {
  return (
    sig !== undefined && !sig.adhoc && sig.identifier === FLEETCTL_IDENTIFIER
  );
}

/**
 * Why the Mac fleetctl at `target` stays as it is, or null to place the build. An ad-hoc (or
 * unsigned) build never replaces a fleetctl signed as local.fleetcommand.fleetctl: the
 * keychain's "Always Allow" belongs to that signature, and the ad-hoc one would ask for the
 * login password again.
 */
export function keepSignedFleetctl(
  running: string,
  target: string,
  readSig: (program: string) => CodeSignature | undefined,
): string | null {
  const built = readSig(running);
  if (stablySigned(built) || !stablySigned(readSig(target))) return null;
  return `fleetctl: kept ${target}: it is signed as ${FLEETCTL_IDENTIFIER} and this build is ${built === undefined ? "unsigned" : `ad hoc (Identifier=${built.identifier ?? "?"})`}, so placing it would make the keychain ask for your password again; sign the build and upgrade again`;
}

/** The Windows user and machine path, read and added to as Windows stores them. */
export interface WindowsPath {
  read(): { user: string; machine: string };
  addToUser(folder: string): void;
}

/**
 * Run a PowerShell script with `folder` in the environment variable FLEET_PATH_FOLDER. The
 * folder never becomes part of the script text, so spaces, quotes and `;` in it stay data.
 */
export function runPowerShellWithFolder(
  script: string,
  folder: string,
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, FLEET_PATH_FOLDER: folder },
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error) : ""),
  };
}

/**
 * Append $env:FLEET_PATH_FOLDER to the user path as Windows stores it: the raw registry value,
 * so entries such as %USERPROFILE%\bin stay unexpanded, written back with the type it had.
 * Setting and clearing a throwaway user variable then tells Windows the environment changed,
 * so new PowerShell windows see the new path.
 */
export function appendToPathScript(key: string): string {
  return [
    `$key = Get-Item -Path '${key}'`,
    "$raw = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }",
    "$next = if ($raw) { $raw.TrimEnd(';') + ';' + $env:FLEET_PATH_FOLDER } else { $env:FLEET_PATH_FOLDER }",
    `Set-ItemProperty -Path '${key}' -Name 'Path' -Value $next -Type $kind`,
  ].join("; ");
}

const ADD_TO_USER_PATH = [
  appendToPathScript("HKCU:\\Environment"),
  "[Environment]::SetEnvironmentVariable('FLEET_PATH_CHANGED', '1', 'User')",
  "[Environment]::SetEnvironmentVariable('FLEET_PATH_CHANGED', $null, 'User')",
].join("; ");

/** The real Windows path; reads are expanded, so they compare with real folders. */
const realWindowsPath: WindowsPath = {
  read() {
    const get = (scope: string): string => {
      const r = runPowerShellWithFolder(
        `[Environment]::GetEnvironmentVariable('Path','${scope}')`,
        "",
      );
      return r.status === 0 ? r.stdout.trim() : "";
    };
    return { user: get("User"), machine: get("Machine") };
  },
  addToUser(folder) {
    const r = runPowerShellWithFolder(ADD_TO_USER_PATH, folder);
    if (r.status !== 0)
      throw new Error((r.stderr || r.stdout || "powershell failed").trim());
  },
};

/** A folder written the way Windows compares them: no case, no trailing slash. */
function folderKey(folder: string): string {
  return folder.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/**
 * On Windows, make sure PowerShell finds fleetctl in each folder it was placed in: say so when
 * the folder is on the user or machine path, else add it to the user path and say that. Other
 * systems use the shell's own path, which the upgrade already went by. When `leaveAlone` gives a
 * reason (a throwaway install, or FLEETCTL_NO_PATH_EDIT=1), the user path is never written.
 */
export function ensureOnWindowsPath(
  folders: string[],
  winPath: WindowsPath,
  out: (line: string) => void,
  leaveAlone: () => string | undefined,
): string | undefined {
  const { user, machine } = winPath.read();
  const listed = new Set(
    `${user};${machine}`
      .split(";")
      .filter((f) => f.trim() !== "")
      .map(folderKey),
  );
  for (const folder of folders) {
    if (listed.has(folderKey(folder))) {
      out(
        `fleetctl: ${folder} is on your Windows path, so PowerShell finds fleetctl`,
      );
      continue;
    }
    const reason = leaveAlone();
    if (reason !== undefined) {
      out(
        `fleetctl: ${folder} is not on your Windows path; your user path was left as it is (${reason}), so run fleetctl from that folder`,
      );
      continue;
    }
    try {
      winPath.addToUser(folder);
    } catch (e) {
      return `could not add ${folder} to your Windows user path: ${e instanceof Error ? e.message : String(e)}`;
    }
    listed.add(folderKey(folder));
    out(
      `fleetctl: added ${folder} to your Windows user path; new PowerShell windows will find fleetctl`,
    );
  }
  return undefined;
}

function programVersion(program: string): string | undefined {
  const r = spawnSync(program, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  return r.status === 0 ? (r.stdout ?? "").trim() : undefined;
}

/** Run `fleetctl upgrade`; returns the exit code. */
export function runUpgradeCommand(
  args: string[],
  opts: UpgradeOptions,
): number {
  const parsed = parseUpgradeArgs(args);
  if (parsed === undefined) {
    opts.err(UPGRADE_USAGE);
    return 1;
  }
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const herdrHome = herdrHomeDir({
    platform,
    home: opts.home,
    env,
    herdrHome: parsed.herdrHome,
  });
  const invocation = fleetctlInvocation({ ...opts, platform });
  if (invocation === undefined) {
    opts.err("fleetctl upgrade: cannot tell which program is running");
    return 1;
  }
  const uiDir =
    parsed.uiDir ??
    env[FLEETCTL_UI_DIR_ENV] ??
    uiPackageRoot({ ...opts, platform });
  if (uiDir === undefined) {
    opts.err(
      "fleetctl upgrade: no layout and mod package beside this build (run it from dist/ after `bun run release`, or pass --ui-dir <dir>)",
    );
    return 1;
  }
  // An upgrade runs only from the registered checkout of a project, never from a stray clone of it.
  // Check the UI package folder, the source folder (source run) and the binary's folder (compiled run)
  // so passing `--ui-dir` cannot bypass the check from inside a stray checkout.
  const copyOpts = {
    platform,
    home: opts.home,
    fleetHome: opts.fleetHome,
    env,
  };
  const checkoutCandidates = [
    uiDir,
    ...(opts.srcDir !== undefined && existsSync(opts.srcDir)
      ? [opts.srcDir]
      : []),
    ...(invocation.args.length === 0
      ? [joinPath({ platform }, invocation.command, "..")]
      : []),
  ];
  for (const dir of checkoutCandidates) {
    const stray = registeredCopyElsewhere(dir, copyOpts);
    // T142: a clean copy on main that a landing updates from (FLEETCTL_CLEAN_COPY=1) passes.
    if (
      stray !== null &&
      !cleanCopyAllowed(mainCheckoutOf(dir, copyOpts) ?? dir, env)
    ) {
      const main = mainCheckoutOf(dir, copyOpts) ?? dir;
      const home = homeElsewhere(stray.path, stray.name, copyOpts);
      const isHome = home !== null && sameFolder(home, main, platform);
      opts.err(
        isHome
          ? `fleetctl upgrade: ${main} is the home of ${stray.name}, but the registered copy is ${stray.path}. Run fleetctl consolidate to move the registration to its home, or upgrade from ${stray.path} (nothing was changed or removed)`
          : `fleetctl upgrade: ${dir} is a stray clone of ${stray.name}; the registered one is ${stray.path}. Run the upgrade from there (nothing was changed or removed)`,
      );
      return 1;
    }
  }
  const installArgs = ["ui", "--home", herdrHome, "--ui-dir", uiDir];
  const installOpts: InstallOptions = {
    out: opts.out,
    err: opts.err,
    platform,
    home: opts.home,
    env,
    check: opts.check,
    ask: opts.ask,
    herdrApp: opts.herdrApp,
    includeDefault: opts.includeDefault,
    icons: opts.icons,
    rea: opts.rea,
    window: opts.window,
  };

  // A source run: the screens run this checkout; there is no binary to place.
  if (invocation.args.length > 0) {
    opts.out(
      "fleetctl upgrade: running from a source checkout, so only the UI is upgraded and the screens run this checkout",
    );
    return runInstallCommand(installArgs, {
      ...installOpts,
      srcDir: opts.srcDir,
      execPath: opts.execPath,
    });
  }

  const running = invocation.command;
  const place: InstalledPlace = {
    platform,
    home: opts.home,
    herdrHome,
    env,
    isFile: opts.isFile,
    tempRoots: opts.tempRoots,
  };
  const targets = upgradeTargets({ ...place, running, to: parsed.to });
  if (parsed.to === undefined)
    for (const t of new Set(namedPrograms(place).temporary))
      opts.out(
        `fleetctl: ${t} is in the temporary folder, which the system clears, so it is no longer used as the installed fleetctl`,
      );
  let screens = running;
  if (targets.length === 0) {
    const onPath = resolveProgram("fleetctl", {
      platform,
      pathEnv: env.PATH ?? env.Path ?? "",
      pathExt: env.PATHEXT,
      isFile: opts.isFile ?? fsIsFile(platform),
    });
    if (onPath === undefined || !samePath(onPath, running, platform)) {
      opts.err(
        "fleetctl upgrade: no installed fleetctl to replace (none on PATH and none the screens run); pass --to <path>, for example a folder on PATH",
      );
      return 1;
    }
    opts.out(`fleetctl: ${running} is the installed one, nothing to place`);
  }
  for (const target of targets) {
    if (
      existsSync(target) &&
      (sameBytes(running, target) ||
        opts.icons?.isIconedCopy({ target, running, uiRoot: uiDir }) === true)
    ) {
      opts.out(`fleetctl: ${target} is already this build`);
      continue;
    }
    if (platform === "darwin" && existsSync(target)) {
      const kept = keepSignedFleetctl(
        running,
        target,
        opts.signature ?? ((p: string) => readSignature(p)),
      );
      if (kept !== null) {
        opts.err(kept);
        continue;
      }
    }
    try {
      const { old } = placeProgram(running, target, platform);
      opts.out(
        `fleetctl: ${target} upgraded${old === undefined ? "" : ` (the old one is ${old})`}`,
      );
    } catch (e) {
      opts.err(
        `fleetctl upgrade: could not place ${target}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    }
    // The placed copy carries the insignia too (a build made by `bun run release` already does).
    // A failed icon swap is reported by the insignia and never fails the upgrade.
    opts.icons?.placed({ target, running, uiRoot: uiDir });
  }
  if (targets.length > 0) screens = targets[0] as string;
  if (platform === "win32") {
    const folders: string[] = [];
    for (const t of targets.length > 0 ? targets : [running]) {
      const folder = joinPath({ platform }, t, "..");
      if (!folders.some((f) => folderKey(f) === folderKey(folder)))
        folders.push(folder);
    }
    const problem = ensureOnWindowsPath(
      folders,
      opts.windowsPath ?? realWindowsPath,
      opts.out,
      () =>
        env.FLEETCTL_NO_PATH_EDIT === "1"
          ? "FLEETCTL_NO_PATH_EDIT is set"
          : (opts.throwaway ?? (() => realThrowawayReason(platform, env)))(),
    );
    if (problem !== undefined) {
      opts.err(`fleetctl upgrade: ${problem}`);
      return 1;
    }
  }

  const installCode = runInstallCommand(installArgs, {
    ...installOpts,
    execPath: screens,
  });
  const code = installCode !== 0 ? 1 : 0;
  const version = (opts.version ?? programVersion)(screens);
  if (version === undefined) {
    opts.err(`fleetctl upgrade: ${screens} --version did not answer`);
    return 1;
  }
  opts.out(`fleetctl: ${screens} answers ${version}`);
  // fleetctl is in place even when FleetView is not; the last line says which, so a skipped
  // FleetView is never mistaken for a finished upgrade (T98).
  if (code !== 0)
    opts.err(
      `fleetctl upgrade: ${screens} is in place, but FleetView was not installed (see above)`,
    );
  // The new build is in place: every other machine in the fleet takes it too (T131), FleetView or not.
  const spread = opts.spread?.(screens);
  if (spread !== undefined) opts.out(spread);
  return code;
}
