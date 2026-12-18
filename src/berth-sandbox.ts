// The Berth sandbox (task P9.SS2.SH3.T1; decision D25, ADR 0002 decision 3): a fleet
// setting, `berth_sandbox` in the fleet home's settings.json, that puts an operating-system
// boundary around each Berth. Off by default; off means a Commander starts exactly as before.
// On, `fleetctl dispatch` starts the harness inside a boundary that lets it write only to
// its Berth, the repository's git folder, the ledger and inbox, the temp folders and the
// harness's own state folders. macOS uses `sandbox-exec` with a profile written here.
// Windows (task P9.SS2.SH3.T10, decision D26) starts the Commander as a separate low-rights
// account whose file rights an administrator sets once (`fleetctl sandbox setup --apply`;
// src/berth-sandbox-windows.ts). Until that is done the setting cannot be turned on there,
// and a dispatch with it on is refused rather than started without a boundary.
// Linux (task P2.SS1.SH1.T49, decision D28) uses Landlock: the harness starts through
// `fleetctl sandbox exec`, which restricts itself and then runs the harness
// (src/berth-sandbox-linux.ts). Where the kernel has no Landlock (ABI 2 or later) the setting
// cannot be turned on and a dispatch with it on is refused.
// Standard library only (and Bun FFI on Linux).
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  ensureFleetHome,
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import {
  COMMANDER_ACCOUNT,
  commanderKeyPath,
  defaultIsAdmin,
  defaultOwner,
  defaultRunScript,
  programFolders,
  type SetupDeps,
  setupScript,
  type WindowsLaunch,
  type WindowsLaunchDeps,
  type WindowsReadiness,
  windowsReadiness,
  windowsSandboxedArgv,
} from "./berth-sandbox-windows.ts";
import {
  execArgs,
  type LinuxReadiness,
  linuxReadiness,
  runSandboxExec,
} from "./berth-sandbox-linux.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { Platform } from "./paths.ts";
import { selfCommand } from "./self-command.ts";

export type SandboxSetting = "on" | "off";

export const SANDBOX_USAGE =
  "Usage: fleetctl sandbox [on|off] [--json] | fleetctl sandbox setup [--apply] [--repo <path>]...";

/** The program macOS sandboxes with. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The label a sandboxed Commander's terminal carries. */
export const SANDBOX_LABEL = "fleet.sandbox";

/** Stand-ins for each system's readiness check (tests); default the real checks. */
export interface SandboxReadiness {
  /** Windows: whether the Commander account is set up. */
  windowsReady?: WindowsReadiness;
  /** Linux: whether the kernel has Landlock ABI 2 or later. */
  linuxReady?: LinuxReadiness;
}

/**
 * Why a system has no Berth sandbox now; null where it has one. On Windows it has one once
 * the Commander account is set up; on Linux where the kernel has Landlock (ABI 2 or later).
 * A WindowsReadiness may be passed in place of the options, as before.
 */
export function sandboxUnavailable(
  platform: Platform,
  ready?: WindowsReadiness | SandboxReadiness,
): string | null {
  const r: SandboxReadiness =
    typeof ready === "function" ? { windowsReady: ready } : (ready ?? {});
  if (platform === "darwin") return null;
  if (platform === "win32") {
    const why = (r.windowsReady ?? (() => windowsReadiness()))();
    return why === null ? null : `Windows has no Berth sandbox yet: ${why}`;
  }
  if (platform === "linux") {
    const why = (r.linuxReady ?? (() => linuxReadiness()))();
    return why === null ? null : `Linux has no Berth sandbox here: ${why}`;
  }
  return `${platform} has no Berth sandbox`;
}

/** The saved setting (default off). */
export function readSandboxSetting(o: FleetHomeOptions = {}): SandboxSetting {
  return readFleetSettings(getFleetHome(o))?.berth_sandbox === "on"
    ? "on"
    : "off";
}

export class SandboxError extends Error {}

/** Save the setting. Turning it on where there is no sandbox is refused. */
export function writeSandboxSetting(
  value: SandboxSetting,
  o: FleetHomeOptions & SandboxReadiness = {},
): SandboxSetting {
  const platform = o.platform ?? (process.platform as Platform);
  const why = value === "on" ? sandboxUnavailable(platform, o) : null;
  if (value === "on" && why !== null) throw new SandboxError(why);
  const { homeDir, settings } = ensureFleetHome(o);
  writeFleetSettings(homeDir, { ...settings, berth_sandbox: value });
  return value;
}

/** Where a sandboxed Commander may write. Every path is absolute. */
export interface BerthBoundary {
  /** Folders written anywhere inside. */
  folders: string[];
  /**
   * Single files. On macOS their lock and backup files beside them too; on Linux (Landlock
   * cannot match name prefixes) only the file itself, written in place.
   */
  files: string[];
  /**
   * Windows: how to start as the Commander account. The folders above are not used there;
   * the account's own file rights, set once by `fleetctl sandbox setup`, are the boundary.
   */
  windows?: WindowsLaunch;
}

/** Each Ship Class's own state folders and files under the home folder. */
const CLASS_STATE: Readonly<
  Record<string, { folders: string[]; files: string[] }>
> = {
  "claude-code": { folders: [".claude"], files: [".claude.json"] },
  perplexity: { folders: [".claude"], files: [".claude.json"] },
  codex: { folders: [".codex"], files: [] },
  antigravity: { folders: [".gemini", ".antigravity"], files: [] },
  gemini: { folders: [".gemini"], files: [] },
  opencode: {
    folders: [".config/opencode", ".local/share/opencode", ".cache/opencode"],
    files: [],
  },
};

/** Caches every harness and the tools a Commander runs (bun, npm, git) write to. */
const SHARED_STATE = [
  "Library/Caches",
  ".cache",
  ".local/state",
  ".bun/install/cache",
  ".npm",
];

export interface BoundaryInput {
  berth: string;
  /** The spacedock's repository root (the ledger and inbox are under its `.fleet/ledger`). */
  repo: string;
  className: string;
  home?: string;
  /** Extra temp folders (TMPDIR); the system's own are always added. */
  temp?: string[];
  /** Answers `git rev-parse --git-common-dir` in the Berth; default runs git. */
  gitCommonDir?: (berth: string) => string | null;
  /** Resolves a path's symbolic links where it exists; default realpath. */
  realpath?: (path: string) => string;
  /** The system the boundary is for; default this one. */
  platform?: Platform;
  /** Finds a program on the owner's PATH (Windows); default Bun.which. */
  which?: (program: string) => string | null;
}

function defaultGitCommonDir(berth: string): string | null {
  const r = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: berth, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) return null;
  const out = r.stdout.trim();
  return out === "" ? null : out;
}

function defaultRealpath(path: string): string {
  try {
    return existsSync(path) ? realpathSync(path) : path;
  } catch {
    return path;
  }
}

const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** macOS's temp folders (/tmp and TMPDIR live under these). */
const MAC_TEMP = ["/private/tmp", "/private/var/folders"];

/** Linux's temp folders and the session's runtime folder; a missing one is skipped at launch. */
function linuxTemp(): string[] {
  const run = process.env.XDG_RUNTIME_DIR;
  return [
    "/tmp",
    "/var/tmp",
    "/dev/shm",
    ...(run === undefined || run === "" ? [] : [run]),
  ];
}

/**
 * Where a Commander in `berth` may write: the Berth; the repository's git folder (a Berth's
 * `gitdir:` points into it, so committing needs it); `.fleet/ledger` (the ledger and inbox,
 * so `fleetctl report` and `inbox ack` work); the temp folders; the harness's own state.
 * Not the rest of the repository, the other Berths or the fleet home.
 */
export function berthBoundary(input: BoundaryInput): BerthBoundary {
  const home = slash(input.home ?? homedir());
  const real = input.realpath ?? defaultRealpath;
  const both = (p: string): string[] => {
    const a = slash(p);
    const b = slash(real(p));
    return a === b ? [a] : [a, b];
  };
  const common = (input.gitCommonDir ?? defaultGitCommonDir)(input.berth);
  const state = CLASS_STATE[input.className] ?? { folders: [], files: [] };
  const platform = input.platform ?? (process.platform as Platform);
  const folders = [
    input.berth,
    common ?? `${slash(input.repo)}/.git`,
    `${slash(input.repo)}/.fleet/ledger`,
    ...(platform === "linux" ? linuxTemp() : MAC_TEMP),
    tmpdir(),
    ...(input.temp ?? []),
    ...SHARED_STATE.map((s) => `${home}/${s}`),
    ...state.folders.map((s) => `${home}/${s}`),
  ].flatMap(both);
  const files = state.files.map((s) => `${home}/${s}`).flatMap(both);
  return {
    folders: [...new Set(folders)],
    files: [...new Set(files)],
    ...(platform === "win32"
      ? {
          windows: {
            account: COMMANDER_ACCOUNT,
            key: commanderKeyPath(input.home ?? homedir()),
            launchDir: `${common ?? `${slash(input.repo)}/.git`}/fleet-sandbox`,
            path: programFolders(input.which),
          },
        }
      : {}),
  };
}

/** A string as a sandbox profile literal. */
function sbString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** A regular expression that matches `s` exactly at its start. */
function sbPrefix(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The macOS sandbox profile: everything is allowed (reading, the network, starting
 * programs) except writing to files, which is allowed only inside the boundary and to the
 * terminal devices.
 */
export function macProfile(b: BerthBoundary): string {
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    "(allow file-write*",
    '  (literal "/dev/null")',
    '  (literal "/dev/zero")',
    '  (literal "/dev/ptmx")',
    '  (literal "/dev/dtracehelper")',
    '  (regex #"^/dev/tty")',
    '  (regex #"^/dev/fd/")',
    ...b.folders.map((f) => `  (subpath ${sbString(f)})`),
    ...b.files.map((f) => `  (regex ${sbString(`^${sbPrefix(f)}`)})`),
    ")",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * The argument list that starts `argv` inside the boundary on `platform`. On Windows the
 * folder and environment are needed too, because the program starts as another account.
 */
export function sandboxedArgv(
  argv: readonly string[],
  b: BerthBoundary,
  platform: Platform,
  launch?: { cwd: string; env: Record<string, string> },
  deps: WindowsLaunchDeps & { self?: () => string[] } = {},
): string[] {
  if (platform === "win32") {
    if (b.windows === undefined || launch === undefined)
      throw new SandboxError(
        "Windows has no Berth sandbox for this start: no Commander account was given",
      );
    return windowsSandboxedArgv(argv, b.windows, launch, deps);
  }
  // Linux: the launcher built into this fleetctl restricts itself and then runs the program.
  // It refuses (and starts nothing) where the kernel has no Landlock, so no check here.
  if (platform === "linux")
    return [
      ...(deps.self ?? selfCommand)(),
      "sandbox",
      "exec",
      ...execArgs(b.folders, b.files, argv),
    ];
  const why = sandboxUnavailable(platform);
  if (why !== null) throw new SandboxError(why);
  return [SANDBOX_EXEC, "-p", macProfile(b), ...argv];
}

/**
 * Launch arguments a class needs inside the boundary. Codex starts its own Seatbelt sandbox
 * for every command, and a sandbox cannot be started inside another on macOS, so inside
 * the Berth sandbox Codex's own is turned off: the Berth's boundary takes its place. On Linux
 * Codex's own sandbox is bubblewrap, which needs the unprivileged user namespaces the tested
 * distributions and containers block (D28), so it is turned off there too.
 */
export function sandboxedClassArgs(className: string): string[] {
  return className === "codex" ? ["--sandbox", "danger-full-access"] : [];
}

export interface SandboxCommandOptions
  extends FleetHomeOptions,
    SandboxReadiness {
  out: (line: string) => void;
  err: (line: string) => void;
  /** `fleetctl sandbox setup`: stand-ins for the administrator check and the script run. */
  setup?: SetupDeps;
}

/**
 * `fleetctl sandbox setup [--apply] [--repo <path>]...`: print (and with `--apply`, as
 * administrator, run) the one-time Windows setup of the Commander account. Without `--apply`
 * nothing on the PC changes. Repositories default to every registered Spacedock.
 */
export function runSandboxSetup(
  args: string[],
  o: SandboxCommandOptions,
): number {
  const platform = o.platform ?? (process.platform as Platform);
  let apply = false;
  const repos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--apply") apply = true;
    else if (a === "--repo" && args[i + 1] !== undefined)
      repos.push(args[++i] as string);
    else {
      o.err(SANDBOX_USAGE);
      return 1;
    }
  }
  if (platform !== "win32") {
    o.err(
      "fleetctl sandbox setup: the Commander account is for Windows; on macOS and Linux the Berth sandbox needs no setup",
    );
    return 1;
  }
  const s = o.setup ?? {};
  const home = s.home ?? o.home ?? homedir();
  if (repos.length === 0)
    for (const d of listSpacedocks(o)) if (d.exists) repos.push(d.path);
  if (repos.length === 0) {
    o.err(
      "fleetctl sandbox setup: no Spacedock to set up; name one with --repo <path>",
    );
    return 1;
  }
  const script = setupScript({
    repos,
    home,
    owner: s.owner ?? defaultOwner(),
    programs: programFolders(s.which),
  });
  if (!apply) {
    o.out(
      "Dry run: nothing on this PC has changed. As administrator, `fleetctl sandbox setup --apply` runs this once (Windows PowerShell):",
    );
    o.out("");
    for (const line of script.split("\r\n")) o.out(line);
    return 0;
  }
  if (!(s.isAdmin ?? defaultIsAdmin)()) {
    o.err(
      'fleetctl sandbox setup: --apply needs an administrator; open PowerShell with "Run as administrator" and run it again (nothing was changed)',
    );
    return 1;
  }
  const code = (s.runScript ?? defaultRunScript)(script);
  if (code !== 0) {
    o.err(`fleetctl sandbox setup: the setup script failed (exit ${code})`);
    return 1;
  }
  o.out(
    `The ${COMMANDER_ACCOUNT} account is set up. Sign each harness in again as that account, then turn the sandbox on with \`fleetctl sandbox on\`.`,
  );
  return 0;
}

/** What draws the boundary on each system, for `fleetctl sandbox`'s message. */
const BOUNDARY_BY: Partial<Record<Platform, string>> = {
  darwin: "macOS sandbox-exec",
  linux: "Linux Landlock",
  win32: `Windows ${COMMANDER_ACCOUNT} account`,
};

/** `fleetctl sandbox [on|off] [--json]`: show or set the Berth sandbox. */
export function runSandboxCommand(
  args: string[],
  o: SandboxCommandOptions,
): number {
  if (args[0] === "setup") return runSandboxSetup(args.slice(1), o);
  // The Linux launcher; only sandboxedArgv starts it, so it is not in the usage line.
  if (args[0] === "exec")
    return runSandboxExec(args.slice(1), {
      err: o.err,
      ...(o.platform === undefined ? {} : { platform: o.platform }),
    });
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  const platform = o.platform ?? (process.platform as Platform);
  if (
    rest.length > 1 ||
    (rest[0] !== undefined && !/^(on|off)$/.test(rest[0]))
  ) {
    o.err(SANDBOX_USAGE);
    return 1;
  }
  let value: SandboxSetting;
  try {
    value =
      rest[0] === undefined
        ? readSandboxSetting(o)
        : writeSandboxSetting(rest[0] as SandboxSetting, o);
  } catch (e) {
    if (e instanceof SandboxError) {
      o.err(`fleetctl sandbox: ${e.message}; the setting stays off`);
      return 1;
    }
    throw e;
  }
  const why = sandboxUnavailable(platform, o);
  if (json) {
    o.out(
      JSON.stringify({
        sandbox: value,
        available: why === null,
        ...(why === null ? {} : { reason: why }),
      }),
    );
    return 0;
  }
  o.out(
    value === "on"
      ? `Berth sandbox: on (${BOUNDARY_BY[platform] ?? "no boundary on this system"}). A Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folders.`
      : "Berth sandbox: off. Commanders start as before, with no operating-system boundary.",
  );
  if (why !== null) o.out(why);
  return 0;
}
