// One machine's upgrade upgrades the whole fleet (task P10.SS1.SH1.T131). The owner: "make upgrades automatic once
// one node updates make all nodes update automatically, but if a node fails it should still be part of the fleet
// just marked as degraded but not offline."
//
// When a machine installs a new build (`bun run upgrade`, `fleetctl upgrade`, a release install), its upgrade starts
// `fleetctl fleet upgrade-all` in the background. That asks every other machine herdr-core reaches to take the same
// build, all at once, and records each one's outcome in `upgrade-spread.json` (src/upgrade-record.ts):
//
//   - A machine with a FleetCommand checkout builds the build's commit in a clean copy of its own, a git worktree at
//     `<checkout>/.fleet/upgrade`, and runs `bun run upgrade` there. The checkout itself is never touched: the Mac's
//     `~/Code/GitHub/FleetCommand` is the owner's session, with his uncommitted work on his branch. Only its local
//     `main` is moved forward to the build, and only when no worktree has `main` checked out and the move is a fast
//     forward: the Linux containers mount that repository and install its `main` (containers/linux/fleet-install.sh).
//     The commit must be on origin's `main`; a test build from a branch is never spread.
//   - A Linux container (it has `fleet-install`) runs `fleet-install`, which installs its host's `main`.
//   - A machine that follows (`FLEETCTL_UPGRADE_FOLLOW=1`, set by the follower step) spreads only to the machines it
//     hosts (the containers on the Mac's loopback), so the fleet is upgraded once, not in a loop.
//
// After each one, its `fleetctl --version` is asked again: upgraded, or failed with the step's last lines. A failed
// member stays in the fleet and is shown degraded with that reason (src/fleets.ts markDegraded); the record is sent
// to every member that took the build, so their pages say the same.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { commitOf, releaseOf, sameBuild } from "./fleet-protocol.ts";
import { onlyFromReporter } from "./fleet-roster.ts";
import { askVersion, fleetctlOn, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import { POSIX_INSTALL_CHECKOUT } from "./land-sectors.ts";
import { execOnSector, listSectors } from "./sector.ts";
import {
  cleanRecord,
  type MemberUpgrade,
  readUpgradeRecord,
  type UpgradeRecord,
  writeUpgradeRecord,
} from "./upgrade-record.ts";
import { posixQuote } from "./verify-sectors.ts";
import {
  psFolder,
  psQuote,
  WINDOWS_INSTALL_CHECKOUT,
  windowsShellArgv,
} from "./windows-path.ts";

export const UPGRADE_ALL_USAGE =
  "Usage: fleetctl fleet upgrade-all [--hosted] [--json] | fleet upgrade-record [--json] (the record on standard input)";

/** The environment variable the follower step sets: this upgrade follows another machine's. */
export const FOLLOW_ENV = "FLEETCTL_UPGRADE_FOLLOW";
/** Set to 1 to keep an upgrade from spreading to the rest of the fleet. */
export const NO_SPREAD_ENV = "FLEETCTL_NO_SPREAD";

/** What a FleetCommand Linux container's image installs (containers/linux/*.Dockerfile). */
export const CONTAINER_KEEPER = "/usr/local/bin/fleet-install";
/** herdr-core's longest single exec, in seconds: a build there must finish within it. */
export const FOLLOW_TIMEOUT = 600;
/** Where the clean copy lives in a checkout. */
export const UPGRADE_COPY = ".fleet/upgrade";

/** The last few lines a step printed, in one line. */
export function lastLines(text: string, n = 3): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(" | ")
    .slice(0, 400);
}

/**
 * The POSIX step that brings a machine to build `commit`: a container runs `fleet-install`; any other machine builds
 * the commit in a clean worktree of its checkout `dir` and runs `bun run upgrade` there as a follower. Exit 75 when
 * another upgrade is already running there.
 */
export function posixFollowScript(dir: string, commit: string): string {
  const d = posixQuote(dir);
  const c = posixQuote(commit);
  const wt = posixQuote(`${dir}/${UPGRADE_COPY}`);
  const lock = posixQuote(`${dir}/.fleet/upgrade.lock`);
  return [
    'export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    // A Linux container keeps itself on its host's main: fleet-install installs it now.
    "if command -v fleet-install >/dev/null 2>&1; then fleet-install; exit $?; fi",
    `cd ${d} 2>/dev/null || { echo "no FleetCommand checkout at "${d} >&2; exit 2; }`,
    "mkdir -p .fleet",
    // A lock left by a step that was killed (herdr-core's 600 s limit) is taken over after 30 minutes.
    `find ${lock} -maxdepth 0 -mmin +30 -exec rm -rf {} \\; 2>/dev/null`,
    `mkdir ${lock} 2>/dev/null || { echo "another upgrade is already running here" >&2; exit 75; }`,
    `trap 'rm -rf ${lock.replaceAll("'", "'\\''")}' EXIT`,
    `git fetch --quiet origin || { echo "git fetch origin failed" >&2; exit 3; }`,
    `git merge-base --is-ancestor ${c} origin/main 2>/dev/null || { echo "build "${c}" is not on origin's main, so it is not spread" >&2; exit 3; }`,
    `if [ -e ${wt}/.git ]; then git -C ${wt} checkout --quiet --detach --force ${c} || exit 4; else git worktree prune; git worktree add --quiet --detach ${wt} ${c} || exit 4; fi`,
    // The containers mount this repository and install its main: move main forward, never a checked-out branch.
    `if ! git worktree list --porcelain | grep -qx 'branch refs/heads/main' && git merge-base --is-ancestor main ${c} 2>/dev/null; then git update-ref refs/heads/main "$(git rev-parse ${c})"; fi`,
    // No window on the owner's screens: the follower's `install ui` leaves his window layout alone.
    `cd ${wt} && bun install --silent && ${FOLLOW_ENV}=1 FLEETCTL_NO_WINDOW_SWITCH=1 bun run upgrade`,
  ].join("\n");
}

/** The PowerShell step that brings a Windows machine to build `commit` from a clean worktree of checkout `dir`. */
export function windowsFollowScript(dir: string, commit: string): string {
  const d = psFolder(dir);
  const c = psQuote(commit);
  const step = (cmd: string, code: number, why: string) =>
    `${cmd}; if (-not $? -or $LASTEXITCODE) { [Console]::Error.WriteLine(${psQuote(why)}); exit ${code} }`;
  return [
    `$d = ${d}`,
    `if (-not (Test-Path -LiteralPath (Join-Path $d '.git'))) { [Console]::Error.WriteLine("no FleetCommand checkout at $d"); exit 2 }`,
    "Set-Location -LiteralPath $d",
    "New-Item -ItemType Directory -Force -Path (Join-Path $d '.fleet') | Out-Null",
    "$lock = Join-Path $d '.fleet\\upgrade.lock'",
    "if ((Test-Path -LiteralPath $lock) -and ((Get-Item -LiteralPath $lock).LastWriteTime -lt (Get-Date).AddMinutes(-30))) { Remove-Item -Recurse -Force -LiteralPath $lock }",
    "try { New-Item -ItemType Directory -Path $lock -ErrorAction Stop | Out-Null } catch { [Console]::Error.WriteLine('another upgrade is already running here'); exit 75 }",
    "try {",
    step("git fetch --quiet origin", 3, "git fetch origin failed"),
    step(
      `git merge-base --is-ancestor ${c} origin/main`,
      3,
      `build ${commit} is not on origin's main, so it is not spread`,
    ),
    "$wt = Join-Path $d '.fleet\\upgrade'",
    `if (Test-Path -LiteralPath (Join-Path $wt '.git')) { ${step(`git -C $wt checkout --quiet --detach --force ${c}`, 4, "could not check out the build in the clean copy")} } else { git worktree prune; ${step(`git worktree add --quiet --detach $wt ${c}`, 4, "could not make the clean copy")} }`,
    `$onMain = (git worktree list --porcelain) -contains 'branch refs/heads/main'; git merge-base --is-ancestor main ${c} 2>$null; if (-not $onMain -and $LASTEXITCODE -eq 0) { git update-ref refs/heads/main (git rev-parse ${c}) }`,
    "Set-Location -LiteralPath $wt",
    step("bun install --silent", 5, "bun install failed in the clean copy"),
    `$env:${FOLLOW_ENV} = '1'`,
    "$env:FLEETCTL_NO_WINDOW_SWITCH = '1'",
    "bun run upgrade; exit $LASTEXITCODE",
    "} finally { Set-Location -LiteralPath $d; Remove-Item -Recurse -Force -LiteralPath $lock -ErrorAction SilentlyContinue }",
  ].join("\n");
}

/** The program and arguments of the follower step for a machine of `os`. */
export function followArgv(os: string, dir: string, commit: string): string[] {
  if (os === "Windows")
    return windowsShellArgv(windowsFollowScript(dir, commit));
  return [os === "macOS" ? "zsh" : "sh", "-lc", posixFollowScript(dir, commit)];
}

function text(b: Uint8Array): string {
  return Buffer.from(b).toString("utf8");
}

/** A machine this spread asks to upgrade. */
export interface SpreadTarget {
  name: string;
  /** On this machine's loopback, a `via` command or temporary: a container this machine hosts. */
  hosted: boolean;
  connected: boolean;
  state: string;
}

/** Which of herdr-core's machines a spread asks: every one, or (a follower) only those this machine hosts. */
export function spreadTargets(
  machines: {
    name: string;
    target: string;
    via?: boolean | null;
    state: string;
    temporary?: boolean | null;
  }[],
  hostedOnly: boolean,
): SpreadTarget[] {
  const out: SpreadTarget[] = [];
  for (const m of machines) {
    if (m.temporary === true) continue;
    const hosted = onlyFromReporter({ target: m.target, via: m.via === true });
    if (hostedOnly && !hosted) continue;
    out.push({
      name: m.name,
      hosted,
      connected: m.state === "connected",
      state: m.state,
    });
  }
  return out;
}

export interface SpreadDeps {
  client: HcClient;
  /** This machine's `fleetctl --version`. */
  build: string;
  /** This machine's name, as the record names who asked. */
  here: string;
  hostedOnly: boolean;
  env?: Record<string, string | undefined>;
  fleetHome?: string;
  now?: () => Date;
  out?: (line: string) => void;
}

/** Where FleetCommand is checked out on a machine: its spacedock, else the installer's clone. */
async function checkoutOn(
  client: HcClient,
  machine: string,
  program: string,
  os: string,
): Promise<string> {
  try {
    const r = await execOnSector(
      client,
      [program, "spacedock", "ls", "--json"],
      {
        on: machine,
        timeout: 60,
      },
    );
    if (!r.timedOut && r.code === 0) {
      const docks = JSON.parse(text(r.stdout)) as {
        name?: string;
        path?: string;
      }[];
      const p = docks.find((x) => x.name === "FleetCommand")?.path;
      if (typeof p === "string" && p !== "") return p;
    }
  } catch {}
  return os === "Windows" ? WINDOWS_INSTALL_CHECKOUT : POSIX_INSTALL_CHECKOUT;
}

/** The system a machine runs, from its own fleetctl (`sector here`); "Linux" when it does not say. */
async function osOn(
  client: HcClient,
  machine: string,
  program: string,
): Promise<string> {
  try {
    const r = await execOnSector(
      client,
      [program, "sector", "here", "--json"],
      {
        on: machine,
        timeout: 60,
      },
    );
    if (!r.timedOut && r.code === 0) {
      const os = (
        JSON.parse(text(r.stdout).trim().split(/\r?\n/)[0] ?? "{}") as {
          os?: string;
        }
      ).os;
      if (typeof os === "string" && os !== "") return os;
    }
  } catch {}
  return "Linux";
}

/** Bring one machine to this build; what happened, in the record's terms. */
export async function upgradeOne(
  d: SpreadDeps,
  t: SpreadTarget,
  commit: string,
): Promise<MemberUpgrade> {
  const at = () => (d.now ?? (() => new Date()))().toISOString();
  const base = { build: d.build, by: d.here };
  if (!t.connected)
    return {
      ...base,
      state: "skipped",
      reason: `its machine is ${t.state}`,
      at: at(),
    };
  const program = remoteProgram(d.env ?? process.env);
  const before = await askVersion(d.client, t.name, program);
  if ("version" in before && sameBuild(before.version, d.build))
    return { ...base, state: "already", version: before.version, at: at() };
  const fleetctl =
    "program" in before
      ? before.program
      : await fleetctlOn(d.client, t.name, program);
  const os = await osOn(d.client, t.name, fleetctl);
  const dir = await checkoutOn(d.client, t.name, fleetctl, os);
  let output = "";
  let code: number | null = null;
  try {
    const r = await execOnSector(d.client, followArgv(os, dir, commit), {
      on: t.name,
      timeout: FOLLOW_TIMEOUT,
    });
    output = `${text(r.stdout)}\n${text(r.stderr)}`;
    code = r.timedOut ? 124 : (r.code ?? 1);
    if (r.timedOut) output += `\ntimed out after ${r.ms} ms`;
  } catch (e) {
    output = e instanceof Error ? e.message : String(e);
    code = 1;
  }
  const after = await askVersion(d.client, t.name, program);
  if ("version" in after && sameBuild(after.version, d.build))
    return { ...base, state: "upgraded", version: after.version, at: at() };
  const now =
    "version" in after
      ? `it still runs ${releaseOf(after.version)}`
      : `its fleetctl does not answer (${after.reason})`;
  const why =
    code === 0
      ? `the upgrade step finished but ${now}: ${lastLines(output) || "no output"}`
      : code === 75
        ? `another upgrade is already running there; ${now}`
        : `the upgrade step exited ${code}; ${now}: ${lastLines(output) || "no output"}`;
  return {
    ...base,
    state: "failed",
    reason: why,
    ...("version" in after ? { version: after.version } : {}),
    at: at(),
  };
}

/** Send the record to a member that took the build, so its pages say the same (it may not know the command). */
async function sendRecord(
  d: SpreadDeps,
  machine: string,
  record: UpgradeRecord,
): Promise<void> {
  try {
    const program = await fleetctlOn(
      d.client,
      machine,
      remoteProgram(d.env ?? process.env),
    );
    await execOnSector(d.client, [program, "fleet", "upgrade-record"], {
      on: machine,
      input: new Uint8Array(Buffer.from(JSON.stringify(record), "utf8")),
      timeout: 60,
    });
  } catch {}
}

/** Ask every target to take this build, at once; record and return each one's outcome. */
export async function spreadUpgrade(d: SpreadDeps): Promise<UpgradeRecord> {
  const home = d.fleetHome ?? getFleetHome();
  const say = d.out ?? (() => {});
  const commit = commitOf(d.build);
  const at = (d.now ?? (() => new Date()))().toISOString();
  if (commit === undefined) {
    say(
      `fleetctl fleet upgrade-all: this build (${d.build}) names no commit, so the others cannot take it`,
    );
    return { members: {} };
  }
  const { machines } = await listSectors(d.client);
  const targets = spreadTargets(machines, d.hostedOnly);
  // Every target is shown upgrading at once, so a page read meanwhile says so.
  writeUpgradeRecord(home, {
    members: Object.fromEntries(
      targets
        .filter((t) => t.connected)
        .map((t) => [
          t.name,
          { state: "running", build: d.build, by: d.here, at } as MemberUpgrade,
        ]),
    ),
  });
  const results = await Promise.all(
    targets.map((t) => upgradeOne(d, t, commit)),
  );
  const record: UpgradeRecord = {
    members: Object.fromEntries(
      targets.map((t, i) => [t.name, results[i] as MemberUpgrade]),
    ),
  };
  const merged = writeUpgradeRecord(home, record);
  for (const [name, m] of Object.entries(record.members))
    say(
      `${name.padEnd(24)} ${m.state}${m.version ? ` (${m.version})` : ""}${m.reason ? `: ${m.reason}` : ""}`,
    );
  await Promise.all(
    Object.entries(record.members)
      .filter(([, m]) => m.state === "upgraded" || m.state === "already")
      .map(([name]) => sendRecord(d, name, merged)),
  );
  return record;
}

/**
 * Whether this build may be spread: a test build from a branch is not. With a FleetCommand checkout here, the build's
 * commit must be on origin's main as this machine last fetched it; a release install has no checkout and is spread.
 */
export function spreadableHere(build: string): string | undefined {
  const commit = commitOf(build);
  if (commit === undefined) return `this build (${build}) names no commit`;
  const dock = listSpacedocks().find(
    (s) => s.name === "FleetCommand" && s.exists,
  );
  if (dock === undefined) return undefined;
  const r = spawnSync(
    "git",
    ["-C", dock.path, "merge-base", "--is-ancestor", commit, "origin/main"],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
    },
  );
  return r.status === 0
    ? undefined
    : `build ${commit} is not on origin's main in ${dock.path}, so it is a test build and is not spread`;
}

/**
 * After an upgrade placed `program`: start `fleet upgrade-all` with it in the background (its output goes to
 * `upgrade-spread.log` in the fleet home), unless spreading is turned off or this is a throwaway install. Returns the
 * line to print.
 */
export function startSpread(o: {
  program: string;
  env: Record<string, string | undefined>;
  throwaway: () => string | undefined;
  fleetHome?: string;
  spawnIt?: (argv: string[], log: string) => void;
  /** Whether this is a FleetCommand Linux container (kept by `fleet-install`); tests pass a stand-in. */
  isContainer?: () => boolean;
}): string {
  if (o.env[NO_SPREAD_ENV] === "1")
    return `fleetctl: the other machines are not upgraded (${NO_SPREAD_ENV}=1)`;
  // A container installs its host's main on its own (fleet-install's catch-up); it never spreads to the fleet.
  if ((o.isContainer ?? (() => existsSync(CONTAINER_KEEPER)))())
    return "fleetctl: this is a container kept by fleet-install, which follows its host; the other machines are not upgraded from here";
  const throwaway = o.throwaway();
  if (throwaway !== undefined)
    return `fleetctl: the other machines are not upgraded (${throwaway}); a throwaway install changes only itself`;
  const follower = o.env[FOLLOW_ENV] === "1";
  const argv = [
    o.program,
    "fleet",
    "upgrade-all",
    ...(follower ? ["--hosted"] : []),
  ];
  const log = join(o.fleetHome ?? getFleetHome(), "upgrade-spread.log");
  try {
    (o.spawnIt ?? spawnDetached)(argv, log);
  } catch (e) {
    return `fleetctl: could not start upgrading the other machines: ${e instanceof Error ? e.message : String(e)}`;
  }
  return follower
    ? `fleetctl: upgrading the machines this one hosts in the background (${log})`
    : `fleetctl: upgrading every other machine in the fleet to this build in the background (${log}); \`fleetctl fleet ls\` shows each one`;
}

function spawnDetached(argv: string[], log: string): void {
  const fd = openSync(log, "a");
  try {
    const child = spawn(argv[0] as string, argv.slice(1), {
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
}

/** `fleetctl fleet upgrade-record [--json]`: merge a record sent on standard input into this machine's. */
export function runUpgradeRecord(
  args: string[],
  o: {
    out: (l: string) => void;
    err: (l: string) => void;
    readStdin?: () => string;
    fleetHome?: string;
  },
): number {
  if (args.some((a) => a !== "--json")) {
    o.err(UPGRADE_ALL_USAGE);
    return 1;
  }
  const home = o.fleetHome ?? getFleetHome();
  let incoming: unknown = null;
  try {
    const raw = (o.readStdin ?? (() => ""))();
    incoming = raw.trim() === "" ? null : JSON.parse(raw);
  } catch {
    o.err("fleetctl fleet upgrade-record: standard input is not a record");
    return 1;
  }
  const merged =
    incoming === null
      ? readUpgradeRecord(home)
      : writeUpgradeRecord(home, cleanRecord(incoming));
  if (args.includes("--json")) o.out(JSON.stringify(merged));
  else
    for (const [name, m] of Object.entries(merged.members))
      o.out(
        `${name.padEnd(24)} ${m.state} ${m.at}${m.reason ? `: ${m.reason}` : ""}`,
      );
  return 0;
}
