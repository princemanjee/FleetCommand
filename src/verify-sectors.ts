#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import {
  localSectorName,
  pairedSectors,
  type Sector,
  type SectorOs,
  type SectorSettings,
  sectorOf,
  sectorOsOf,
} from "./sector-names.ts";

export type { Sector } from "./sector-names.ts";
export { sectorOf };

export interface RunResult {
  code: number;
  output: string;
}

/** Run a program to completion; never rejects (a spawn failure is code 127). */
export type Exec = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string },
) => Promise<RunResult>;

export interface Config {
  /** herdr-core machine name of the paired Sector (see `hc machine ls`). */
  machine: string;
  /** Path to this repository on the paired Sector. */
  remotePath: string;
  /** Its system, when its name does not say (ADR 0003): decides the shell the check runs in. */
  os?: SectorOs;
}

/**
 * `.verify-sectors.json` and the flags (ADR 0003). The old form, `machine` and `remotePath`,
 * names the one other Sector when there is exactly one; `sectors` names each by its Sector
 * name, whose `machine` defaults to that name. A top-level `remotePath` is every Sector's default.
 */
export interface ConfigSource {
  machine?: string;
  remotePath?: string;
  sectors?: Record<
    string,
    { machine?: string; remotePath?: string; os?: string }
  >;
}

export interface SectorResult {
  sector: Sector;
  pass: boolean;
  output: string;
}

export const DEFAULT_CONFIG_FILE = ".verify-sectors.json";
export const CHECK_STEPS = ["bun install", "bun run check"];
/** herdr-core caps a single exec at 600 seconds. */
export const REMOTE_TIMEOUT_SECONDS = 600;

/** The other of the two built-in Sectors: `macos` for `windows`, else `windows`. */
export function otherSector(s: Sector): Sector {
  return s === "windows" ? "macos" : "windows";
}

/** Quote for POSIX sh/zsh; a leading `~/` stays expandable. */
const BACKSLASH = String.fromCharCode(92);
const escapeSingle = (s: string): string =>
  s.replaceAll("'", `'${BACKSLASH}''`);

export function posixQuote(path: string): string {
  if (path === "~") return '"$HOME"';
  if (path.startsWith("~/")) {
    return `"$HOME"/'${escapeSingle(path.slice(2))}'`;
  }
  return `'${escapeSingle(path)}'`;
}

/** The program and arguments that run the check on the remote Sector. */
export function remoteArgv(
  remote: Sector,
  cfg: Config,
  checkSteps: string[] = CHECK_STEPS,
): { cmd: string; args: string[] } {
  const steps = checkSteps.join(" && ");
  const base = ["exec", "--on", cfg.machine, "--timeout"];
  const t = String(REMOTE_TIMEOUT_SECONDS);
  const os = sectorOsOf(remote, cfg.os);
  if (os !== "windows") {
    const script = `export PATH="$HOME/.bun/bin:$PATH"; cd ${posixQuote(cfg.remotePath)} && ${steps}`;
    const shell = os === "macos" ? "zsh" : "sh";
    return { cmd: "hc", args: [...base, t, "--", shell, "-lc", script] };
  }
  const quoted = `'${cfg.remotePath.replaceAll("'", "''")}'`;
  const guarded = checkSteps
    .map((step) => `${step}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`)
    .join("; ");
  const script = `Set-Location -LiteralPath ${quoted}; ${guarded}; exit 0`;
  return {
    cmd: "hc",
    args: [...base, t, "--", "pwsh", "-NoProfile", "-Command", script],
  };
}

/** Run the check steps here, in the repository root. */
export async function runLocal(
  exec: Exec,
  repoRoot: string,
  checkSteps: string[] = CHECK_STEPS,
): Promise<RunResult> {
  let output = "";
  for (const step of checkSteps) {
    const [cmd, ...args] = step.split(" ") as [string, ...string[]];
    const r = await exec(cmd, args, { cwd: repoRoot });
    output += r.output;
    if (r.code !== 0) return { code: r.code, output };
  }
  return { code: 0, output };
}

/**
 * Run the check on every paired Sector in parallel (ADR 0003): here when this machine is one of
 * them, through herdr-core on each other one. Results come in the order of `sectors`.
 */
export async function verifySectors(opts: {
  /** This machine's Sector name. */
  local: Sector;
  /** The Sectors to check. */
  sectors: Sector[];
  source: ConfigSource;
  repoRoot: string;
  exec: Exec;
}): Promise<SectorResult[]> {
  const remotes = opts.sectors.filter((s) => s !== opts.local);
  const configs = remotes.map((s) => configFor(opts.source, s, remotes));
  return Promise.all(
    opts.sectors.map(async (sector): Promise<SectorResult> => {
      if (sector === opts.local) {
        const l = await runLocal(opts.exec, opts.repoRoot);
        return { sector, pass: l.code === 0, output: l.output };
      }
      const cfg = configs[remotes.indexOf(sector)] as Config;
      const { cmd, args } = remoteArgv(sector, cfg);
      const r = await opts.exec(cmd, args);
      return { sector, pass: r.code === 0, output: r.output };
    }),
  );
}

export function formatLines(results: SectorResult[]): string[] {
  return results.map((r) => `${r.sector}: ${r.pass ? "pass" : "fail"}`);
}

function flagOf(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Read `--config` (default `.verify-sectors.json`); `--machine` and `--remote-path` win over it. */
export function loadConfigSource(
  args: string[],
  readFile: (p: string) => string | null,
): ConfigSource {
  const file = flagOf(args, "--config") ?? DEFAULT_CONFIG_FILE;
  const raw = readFile(file);
  let fromFile: ConfigSource = {};
  if (raw !== null) fromFile = JSON.parse(raw) as ConfigSource;
  const machine = flagOf(args, "--machine") ?? fromFile.machine;
  const remotePath = flagOf(args, "--remote-path") ?? fromFile.remotePath;
  return {
    ...(machine === undefined ? {} : { machine }),
    ...(remotePath === undefined ? {} : { remotePath }),
    ...(fromFile.sectors === undefined ? {} : { sectors: fromFile.sectors }),
  };
}

/** How to reach one paired Sector; `remotes` is every Sector run remotely. Throws when unknown. */
export function configFor(
  src: ConfigSource,
  sector: Sector,
  remotes: Sector[] = [sector],
): Config {
  const entry = src.sectors?.[sector];
  const single = remotes.length === 1;
  const machine =
    entry?.machine ??
    (single ? src.machine : undefined) ??
    (entry !== undefined || src.remotePath !== undefined ? sector : undefined);
  const remotePath = entry?.remotePath ?? src.remotePath;
  if (!machine || !remotePath) {
    throw new Error(
      `need the ${sector} Sector's machine and its repository path: pass --machine and --remote-path, or create ${DEFAULT_CONFIG_FILE} from verify-sectors.example.json`,
    );
  }
  const os = entry?.os;
  return {
    machine,
    remotePath,
    ...(os === "windows" || os === "macos" || os === "linux" ? { os } : {}),
  };
}

/** The one other Sector's config, from flags or the file (the old two-machine form). */
export function resolveConfig(
  args: string[],
  readFile: (p: string) => string | null,
  remote: Sector = "remote",
): Config {
  return configFor(loadConfigSource(args, readFile), remote);
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Read a file relative to the repository root; null when it is absent. */
export function readRepoFile(p: string): string | null {
  const full = resolve(REPO_ROOT, p);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}

function fleetSettings(): SectorSettings | null {
  try {
    return readFleetSettings(getFleetHome());
  } catch {
    return null;
  }
}

const realExec: Exec = (cmd, args, opts) =>
  new Promise((done) => {
    let output = "";
    const p = spawn(cmd, args, { cwd: opts?.cwd, windowsHide: true });
    p.stdout.on("data", (d) => {
      output += d;
    });
    p.stderr.on("data", (d) => {
      output += d;
    });
    p.on("error", (e) =>
      done({ code: 127, output: `${output}${e.message}\n` }),
    );
    p.on("close", (code) => done({ code: code ?? 1, output }));
  });

/**
 * Entry point; returns the exit code. `--sectors a,b` overrides the fleet setting
 * `paired_sectors` and `--sector <name>` this machine's Sector name (ADR 0003).
 */
export async function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (text: string) => void = (t) => process.stderr.write(t),
  exec: Exec = realExec,
  platform: string = process.platform,
  settings: SectorSettings | null = fleetSettings(),
  readConfig: (p: string) => string | null = readRepoFile,
): Promise<number> {
  const repoRoot = REPO_ROOT;
  const listFlag = flagOf(args, "--sectors");
  const sectors =
    listFlag === undefined
      ? pairedSectors(settings)
      : pairedSectors({ paired_sectors: listFlag.split(",") });
  const local =
    flagOf(args, "--sector") ?? localSectorName({ platform, settings });
  let results: SectorResult[];
  try {
    const source = loadConfigSource(args, readConfig);
    results = await verifySectors({ local, sectors, source, repoRoot, exec });
  } catch (e) {
    err(`verify:sectors: ${(e as Error).message}\n`);
    return 2;
  }
  for (const line of formatLines(results)) out(line);
  for (const r of results) {
    if (!r.pass) err(`--- ${r.sector} output ---\n${r.output}\n`);
  }
  return results.every((r) => r.pass) ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
