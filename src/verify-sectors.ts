#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Sector = "windows" | "macos";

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

/** Map a Node platform name to the Sector it represents, or null if neither. */
export function sectorOf(platform: string): Sector | null {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  return null;
}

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
  if (remote === "macos") {
    const script = `export PATH="$HOME/.bun/bin:$PATH"; cd ${posixQuote(cfg.remotePath)} && ${steps}`;
    return { cmd: "hc", args: [...base, t, "--", "zsh", "-lc", script] };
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

/** Run the check on both Sectors in parallel; local is whichever side we are on. */
export async function verifySectors(opts: {
  platform: string;
  cfg: Config;
  repoRoot: string;
  exec: Exec;
}): Promise<SectorResult[]> {
  const local = sectorOf(opts.platform);
  if (!local) {
    throw new Error(
      `unsupported local platform "${opts.platform}": run from Windows or macOS`,
    );
  }
  const remote = otherSector(local);
  const { cmd, args } = remoteArgv(remote, opts.cfg);
  const [l, r] = await Promise.all([
    runLocal(opts.exec, opts.repoRoot),
    opts.exec(cmd, args),
  ]);
  const results: SectorResult[] = [
    { sector: local, pass: l.code === 0, output: l.output },
    { sector: remote, pass: r.code === 0, output: r.output },
  ];
  return results.sort((a, b) =>
    a.sector === b.sector ? 0 : a.sector === "windows" ? -1 : 1,
  );
}

export function formatLines(results: SectorResult[]): string[] {
  return results.map((r) => `${r.sector}: ${r.pass ? "pass" : "fail"}`);
}

/** Parse `--machine`, `--remote-path`, `--config`; flags win over the file. */
export function resolveConfig(
  args: string[],
  readFile: (p: string) => string | null,
): Config {
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const file = flag("--config") ?? DEFAULT_CONFIG_FILE;
  const raw = readFile(file);
  let fromFile: Partial<Config> = {};
  if (raw !== null) fromFile = JSON.parse(raw) as Partial<Config>;
  const machine = flag("--machine") ?? fromFile.machine;
  const remotePath = flag("--remote-path") ?? fromFile.remotePath;
  if (!machine || !remotePath) {
    throw new Error(
      `need the paired machine and its repository path: pass --machine and --remote-path, or create ${DEFAULT_CONFIG_FILE} from verify-sectors.example.json`,
    );
  }
  return { machine, remotePath };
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

/** Entry point; returns the exit code. */
export async function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (text: string) => void = (t) => process.stderr.write(t),
  exec: Exec = realExec,
  platform: string = process.platform,
): Promise<number> {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let cfg: Config;
  try {
    cfg = resolveConfig(args, (p) => {
      const full = resolve(repoRoot, p);
      return existsSync(full) ? readFileSync(full, "utf8") : null;
    });
  } catch (e) {
    err(`verify:sectors: ${(e as Error).message}\n`);
    return 2;
  }
  let results: SectorResult[];
  try {
    results = await verifySectors({ platform, cfg, repoRoot, exec });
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
