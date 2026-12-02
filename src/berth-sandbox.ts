// The Berth sandbox (task P9.SS2.SH3.T1; decision D24, ADR 0002 decision 3): a fleet
// setting, `berth_sandbox` in the fleet home's settings.json, that puts an operating-system
// boundary around each Berth. Off by default; off means a Commander starts exactly as before.
// On, `fleetctl dispatch` starts the harness inside a boundary that lets it write only to
// its Berth, the repository's git folder, the ledger and inbox, the temp folders and the
// harness's own state folders. macOS uses `sandbox-exec` with a profile written here.
// Windows has no boundary yet: the setting cannot be turned on there, and a dispatch with it
// on is refused rather than started without one. Standard library only.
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
import type { Platform } from "./paths.ts";

export type SandboxSetting = "on" | "off";

export const SANDBOX_USAGE = "Usage: fleetctl sandbox [on|off] [--json]";

/** The program macOS sandboxes with. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The label a sandboxed Commander's terminal carries. */
export const SANDBOX_LABEL = "fleet.sandbox";

/** Why a system has no Berth sandbox yet; null where it has one. */
export function sandboxUnavailable(platform: Platform): string | null {
  if (platform === "darwin") return null;
  if (platform === "win32")
    return "Windows has no Berth sandbox yet: FleetCommand cannot start a Commander inside an operating-system boundary on this PC (the choice of how is open with the Fleet Admiral)";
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
  o: FleetHomeOptions = {},
): SandboxSetting {
  const platform = o.platform ?? (process.platform as Platform);
  const why = sandboxUnavailable(platform);
  if (value === "on" && why !== null) throw new SandboxError(why);
  const { homeDir, settings } = ensureFleetHome(o);
  writeFleetSettings(homeDir, { ...settings, berth_sandbox: value });
  return value;
}

/** Where a sandboxed Commander may write. Every path is absolute. */
export interface BerthBoundary {
  /** Folders written anywhere inside. */
  folders: string[];
  /** Single files (and their lock and backup files beside them). */
  files: string[];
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
  const folders = [
    input.berth,
    common ?? `${slash(input.repo)}/.git`,
    `${slash(input.repo)}/.fleet/ledger`,
    "/private/tmp",
    "/private/var/folders",
    tmpdir(),
    ...(input.temp ?? []),
    ...SHARED_STATE.map((s) => `${home}/${s}`),
    ...state.folders.map((s) => `${home}/${s}`),
  ].flatMap(both);
  const files = state.files.map((s) => `${home}/${s}`).flatMap(both);
  return { folders: [...new Set(folders)], files: [...new Set(files)] };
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

/** The argument list that starts `argv` inside the boundary on `platform`. */
export function sandboxedArgv(
  argv: readonly string[],
  b: BerthBoundary,
  platform: Platform,
): string[] {
  const why = sandboxUnavailable(platform);
  if (why !== null) throw new SandboxError(why);
  return [SANDBOX_EXEC, "-p", macProfile(b), ...argv];
}

/**
 * Launch arguments a class needs inside the boundary. Codex starts its own Seatbelt sandbox
 * for every command, and a sandbox cannot be started inside another on macOS, so inside
 * the Berth sandbox Codex's own is turned off: the Berth's boundary takes its place.
 */
export function sandboxedClassArgs(className: string): string[] {
  return className === "codex" ? ["--sandbox", "danger-full-access"] : [];
}

export interface SandboxCommandOptions extends FleetHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** `fleetctl sandbox [on|off] [--json]`: show or set the Berth sandbox. */
export function runSandboxCommand(
  args: string[],
  o: SandboxCommandOptions,
): number {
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
  const why = sandboxUnavailable(platform);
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
      ? "Berth sandbox: on. A Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folders."
      : "Berth sandbox: off. Commanders start as before, with no operating-system boundary.",
  );
  if (why !== null) o.out(why);
  return 0;
}
