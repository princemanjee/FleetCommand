// Other fleets (plan task 58). Each Sector that has FleetCommand is its own fleet
// with its own ledger, watcher and First Mate. This machine lists them
// (`fleetctl fleet ls`) and commands one by having that Sector's own fleetctl run
// the command through herdr-core's exec (`fleetctl --fleet <sector> <command>`),
// so the other fleet keeps working while this machine is off. A fleet of another
// release is commanded too (task P10.SS1.SH1.T131); only a protocol break
// (src/fleet-protocol.ts: a different major release) is listed and not commanded,
// and a member behind the fleet's newest release is marked degraded. Nothing here
// creates, signals or removes a terminal. Standard library only.

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { chatCarryCalls } from "./chat-files.ts";
import {
  defaultFleetSettings,
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import {
  compareRelease,
  newestRelease,
  protocolBreak,
  releaseOf,
} from "./fleet-protocol.ts";
import { onlyFromReporter } from "./fleet-roster.ts";
import { HcRpcError } from "./herdr/client.ts";
import {
  EXPECT_FLAG,
  flagUnknown,
  type KeptVersions,
  versionChanged,
} from "./kept-versions.ts";
import { runLeftovers, runMoveHome } from "./move-home.ts";
import { normalizePath, type Platform } from "./paths.ts";
import { projectsRoot } from "./portable-path.ts";
import { isReadOnlyCall } from "./screen-check-host.ts";
import {
  execLineOnSector,
  execOnSector,
  listSectors,
  type SectorCommandOptions,
  withClient,
  writeStderr,
  writeStdout,
} from "./sector.ts";
import { membersHere } from "./sector-members.ts";
import { plainText } from "./tailnet-trust.ts";
import { readUpgradeRecord, type UpgradeRecord } from "./upgrade-record.ts";
import { getVersion } from "./version.ts";
import { windowsShellArgv, windowsWhichScript } from "./windows-path.ts";

export const FLEET_USAGE =
  "Usage: fleetctl fleet ls [--json] [--direct] | fleet home [--json] | fleet root [<folder> | --clear] [--json] | fleet move-home [--dry-run] [--json] | fleet leftovers [--json]";
export const FLEET_FLAG_USAGE =
  "Usage: fleetctl --fleet <sector> [--fleet-cwd <dir>] <command> [args...]";

/** The fleetctl program on the other Sector; FLEETCTL_REMOTE_PROGRAM overrides the name. */
export function remoteProgram(env: Record<string, string | undefined>): string {
  const v = env.FLEETCTL_REMOTE_PROGRAM;
  return v === undefined || v === "" ? "fleetctl" : v;
}

export interface FleetsOptions extends SectorCommandOptions {
  /** This fleetctl's version; default: the package's. */
  version?: string;
  env?: Record<string, string | undefined>;
  /** Seconds a remote command may run (core limit 600). */
  commandTimeout?: number;
  /** Standard input of a chat attachment part passed on through a relay; default: this process's. */
  readStdin?: () => Uint8Array;
  /** `--fleet`: each machine's kept `--version` answer (task P10.SS1.SH1.T237); none: asked before every command. */
  keptVersions?: KeptVersions;
}

export interface FleetEntry {
  /** `local` for this machine's own fleet, else the Sector's name. */
  name: string;
  local: boolean;
  version: string;
  reachable: true;
  /**
   * No protocol break with this fleetctl (task P10.SS1.SH1.T131): a fleet of another minor or patch release is
   * compatible and commanded; only a different major release is not (src/fleet-protocol.ts).
   */
  compatible: boolean;
  /** Its release is not this fleetctl's (it is still commanded when compatible). */
  differs?: boolean;
  /**
   * Why it is degraded, when it is: behind the fleet's newest release (an upgrade that has not finished or failed),
   * or a protocol break. A degraded member stays in the fleet; it is never shown offline.
   */
  degraded?: string;
  /** Reached through this machine (its core holds it; this one's cannot reach it itself). */
  via?: string;
  /** A local container or sandbox hosted on a machine (loopback, --via or temporary), not a standalone peer. */
  hosted?: boolean;
}

export interface FleetListing {
  fleets: FleetEntry[];
  /** Sectors the core knows whose own fleetctl did not answer. */
  unreachable: {
    name: string;
    reason: string;
    via?: string;
    hosted?: boolean;
    /**
     * Its machine is connected but its fleetctl did not answer (task P10.SS1.SH1.T131: a failed upgrade can leave
     * it so): degraded, with this reason, not offline.
     */
    degraded?: string;
  }[];
}

/**
 * Whether two `fleetctl --version` answers are the same release. The answer names the build
 * after the version (`0.1.0 (abc1234 2026-11-24)`), so only the version before the build is
 * compared. Since task P10.SS1.SH1.T131 this no longer decides who is commanded (see
 * `protocolBreak`); it only says whether the release differs.
 */
export function sameRelease(a: string, b: string): boolean {
  return a.split(" ")[0] === b.split(" ")[0];
}

/**
 * Mark each member that is degraded (task P10.SS1.SH1.T131): behind the newest release any member of the fleet
 * runs, with the reason the last fleet-wide upgrade recorded for it when there is one; or one with a protocol
 * break. A reason a relay already gave for its own member is kept.
 */
export function markDegraded(
  listing: FleetListing,
  record: UpgradeRecord = { members: {} },
): FleetListing {
  const newest = newestRelease(listing.fleets.map((f) => f.version));
  const mine = listing.fleets.find((f) => f.local)?.version;
  const fleets = listing.fleets.map((f): FleetEntry => {
    const rec = record.members[f.name];
    let why: string | undefined;
    if (newest !== undefined && compareRelease(f.version, newest) < 0) {
      const behind = `runs fleetctl ${releaseOf(f.version)}, behind the fleet's ${releaseOf(newest)}`;
      why =
        rec !== undefined && rec.state === "failed"
          ? `${behind}: its upgrade failed (${rec.reason ?? "no reason given"})`
          : rec !== undefined && rec.state === "running"
            ? `${behind}: upgrading since ${rec.at}`
            : rec !== undefined && rec.state === "skipped"
              ? `${behind}: not upgraded (${rec.reason ?? "skipped"})`
              : (f.degraded ?? `${behind}: its upgrade has not finished`);
    }
    if (!f.local && !f.compatible)
      why =
        why ??
        protocolBreak(f.version, mine ?? f.version) ??
        "it cannot be commanded (protocol break)";
    const degraded = why;
    const { degraded: _d, ...rest } = f;
    return degraded === undefined ? rest : { ...rest, degraded };
  });
  return { ...listing, fleets };
}

/**
 * Where an install puts fleetctl when it is not on the core's PATH (task P10.SS1.SH1.T10). A
 * Sector's herdr-core is started by the system (launchd on a Mac), so its PATH is only
 * `/usr/bin:/bin:/usr/sbin:/sbin` and the bare name `fleetctl` cannot start; these are looked
 * for, in order, in the Sector's own shell, the first runnable one is used.
 */
export const FLEETCTL_INSTALL_PATHS = [
  '"$HOME/.local/bin/fleetctl"',
  "/opt/homebrew/bin/fleetctl",
  "/usr/local/bin/fleetctl",
];

/** The shell line that prints the first runnable install path of fleetctl, else exits 1. */
export function findFleetctlLine(): string {
  return `for p in ${FLEETCTL_INSTALL_PATHS.join(" ")}; do if [ -x "$p" ]; then printf '%s' "$p"; exit 0; fi; done; exit 1`;
}

/** Whether the core said the program could not be started (not on its PATH). */
export function isSpawnFailed(e: unknown): boolean {
  return e instanceof HcRpcError && e.kind === "spawn_failed";
}

/** The full path of fleetctl on a Sector, from its install paths; undefined when none runs. */
export async function findInstalledFleetctl(
  client: Parameters<typeof execOnSector>[0],
  sector: string,
): Promise<string | undefined> {
  const firstLine = (b: Uint8Array) =>
    Buffer.from(b).toString("utf8").trim().split(/\r?\n/)[0] ?? "";
  try {
    const r = await execLineOnSector(client, findFleetctlLine(), {
      on: sector,
      timeout: 20,
      idempotent: true,
    });
    const path = firstLine(r.stdout);
    if (!r.timedOut && r.code === 0 && path.startsWith("/")) return path;
  } catch {}
  // A Windows Sector (bug B41): the core's PATH is the one it started with, so the user PATH is
  // read from the registry and fleetctl looked up there.
  try {
    const r = await execOnSector(
      client,
      windowsShellArgv(windowsWhichScript("fleetctl")),
      { on: sector, timeout: 20, idempotent: true },
    );
    const path = firstLine(r.stdout);
    if (!r.timedOut && r.code === 0 && WINDOWS_ABSOLUTE.test(path)) return path;
  } catch {}
  return undefined;
}

/** A Windows full path: a drive (`C:\`) or a share (`\\host\`). */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

async function versionOnce(
  client: Parameters<typeof execOnSector>[0],
  sector: string,
  program: string,
): Promise<{ version: string } | { reason: string }> {
  const r = await execOnSector(client, [program, "--version"], {
    on: sector,
    timeout: 20,
    idempotent: true,
  });
  const text = Buffer.from(r.stdout).toString("utf8").trim();
  if (r.timedOut) return { reason: "timed out" };
  if (r.code !== 0 || text === "")
    return { reason: `fleetctl exited ${r.code ?? "abnormally"}` };
  return { version: text.split(/\r?\n/)[0] as string };
}

/** Per core connection: each Sector's fleetctl program, once found. */
const found = new WeakMap<object, Map<string, string>>();

/**
 * What a Sector's `fleetctl --version` printed and the program that answered, or why it did not
 * answer. When the bare name `fleetctl` cannot start there (not on the core's PATH), the
 * install paths are tried; a program named by FLEETCTL_REMOTE_PROGRAM is used as given.
 */
export async function askVersion(
  client: Parameters<typeof execOnSector>[0],
  sector: string,
  program: string,
): Promise<{ version: string; program: string } | { reason: string }> {
  try {
    const known = found.get(client)?.get(sector) ?? program;
    let used = known;
    let a: { version: string } | { reason: string };
    try {
      a = await versionOnce(client, sector, used);
    } catch (e) {
      if (!isSpawnFailed(e) || used !== "fleetctl") throw e;
      const path = await findInstalledFleetctl(client, sector);
      if (path === undefined) throw e;
      used = path;
      a = await versionOnce(client, sector, used);
    }
    if ("reason" in a) return a;
    let m = found.get(client);
    if (!m) {
      m = new Map();
      found.set(client, m);
    }
    m.set(sector, used);
    return { version: a.version, program: used };
  } catch (e) {
    return { reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The fleetctl program to run on a Sector: the one that answered `--version` on this core
 * connection, else found now; the bare name when the Sector's fleetctl does not answer.
 */
export async function fleetctlOn(
  client: Parameters<typeof execOnSector>[0],
  sector: string,
  program: string,
): Promise<string> {
  const known = found.get(client)?.get(sector);
  if (known !== undefined) return known;
  const a = await askVersion(client, sector, program);
  return "program" in a ? a.program : program;
}

/** This machine's fleet plus one for each connected Sector whose fleetctl answers. */
export async function listFleets(
  client: Parameters<typeof execOnSector>[0] &
    Parameters<typeof listSectors>[0],
  o: {
    version?: string;
    env?: Record<string, string | undefined>;
    /** Only the machines this core reaches itself: no member through another machine. */
    direct?: boolean;
    fleetHome?: string;
  } = {},
): Promise<FleetListing> {
  const mine = o.version ?? getVersion();
  const program = remoteProgram(o.env ?? process.env);
  const fleets: FleetEntry[] = [
    {
      name: "local",
      local: true,
      version: mine,
      reachable: true,
      compatible: true,
    },
  ];
  const unreachable: FleetListing["unreachable"] = [];
  const { machines } = await listSectors(client);
  const answers = await Promise.all(
    machines.map(async (m) =>
      m.state === "connected"
        ? askVersion(client, m.name, program)
        : { reason: `sector is ${m.state}` },
    ),
  );
  machines.forEach((m, i) => {
    const a = answers[i] as Awaited<ReturnType<typeof askVersion>>;
    const hosted =
      onlyFromReporter({ target: m.target, via: m.via }) ||
      m.temporary === true;
    if ("version" in a) fleets.push(entryFor(m.name, a.version, mine, hosted));
    else
      unreachable.push({
        name: m.name,
        reason: a.reason,
        ...(hosted ? { hosted: true } : {}),
        // The machine answers; only its fleetctl does not (T131): degraded, not offline.
        ...(m.state === "connected"
          ? {
              degraded: `its machine is connected but its fleetctl did not answer: ${a.reason}`,
            }
          : {}),
      });
  });
  if (o.direct !== true)
    await addMembersThrough(client, machines, fleets, unreachable, {
      mine,
      program,
      fleetHome: o.fleetHome,
    });
  let record: UpgradeRecord = { members: {} };
  try {
    record = readUpgradeRecord(o.fleetHome ?? getFleetHome());
  } catch {}
  return markDegraded({ fleets, unreachable }, record);
}

/** A member whose fleetctl answered `version`. */
function entryFor(
  name: string,
  version: string,
  mine: string,
  hosted: boolean,
  via?: string,
): FleetEntry {
  return {
    name,
    local: false,
    version,
    reachable: true,
    compatible: protocolBreak(version, mine) === null,
    ...(sameRelease(version, mine) ? {} : { differs: true }),
    ...(via === undefined ? {} : { via }),
    ...(hosted ? { hosted: true } : {}),
  };
}

/**
 * The fleet's members this core does not reach itself (task P2.SS1.SH1.T65): one reached through
 * another machine (a container at 127.0.0.1 on the Mac) is taken from that machine's own
 * `fleet ls --json --direct`, one not added here yet is listed as not reachable with why.
 */
async function addMembersThrough(
  client: Parameters<typeof execOnSector>[0] &
    Parameters<typeof listSectors>[0],
  machines: Awaited<ReturnType<typeof listSectors>>["machines"],
  fleets: FleetEntry[],
  unreachable: FleetListing["unreachable"],
  o: { mine: string; program: string; fleetHome?: string },
): Promise<void> {
  const members = await membersHere(client, machines, o.fleetHome);
  if (members === null) return;
  const relays = new Map<string, string[]>();
  for (const r of members.rows) {
    if (r.how === "waiting")
      unreachable.push({ name: r.name, reason: r.why ?? "not added here" });
    // Held here, not connected, and not reached through Tailscale for a reason that is known.
    const held = unreachable.find((u) => u.name === r.name);
    if (r.how === "direct" && r.why !== undefined && held !== undefined)
      held.reason = `${held.reason}. ${r.why}`;
    if (r.how !== "through" || r.through === undefined) continue;
    // B43: a member this core already lists (a direct machine) is one row, not two.
    if (fleets.some((f) => f.name === r.name)) continue;
    relays.set(r.through, [...(relays.get(r.through) ?? []), r.name]);
  }
  await Promise.all(
    [...relays].map(async ([relay, names]) => {
      const gone = (reason: string) => {
        for (const name of names)
          unreachable.push({ name, reason, via: relay, hosted: true });
      };
      if (!fleets.some((f) => !f.local && f.name === relay))
        return gone(
          `reached through ${relay}, which is not reachable from here`,
        );
      try {
        const program = await fleetctlOn(client, relay, o.program);
        const r = await execOnSector(
          client,
          [program, "fleet", "ls", "--json", "--direct"],
          { on: relay, timeout: 60, idempotent: true },
        );
        if (r.timedOut || r.code !== 0)
          return gone(
            `through ${relay}: its fleet ls ${r.timedOut ? "timed out" : `exited ${r.code}`}`,
          );
        const there = JSON.parse(
          Buffer.from(r.stdout).toString("utf8"),
        ) as FleetListing;
        for (const name of names) {
          const f = there.fleets?.find((x) => x.name === name && !x.local);
          const u = there.unreachable?.find((x) => x.name === name);
          if (f !== undefined)
            fleets.push({
              ...entryFor(name, f.version, o.mine, true, relay),
              // Why the relay calls its own member degraded (its last upgrade of it failed), kept.
              ...(typeof f.degraded === "string"
                ? { degraded: f.degraded }
                : {}),
            });
          else
            unreachable.push({
              name,
              reason: `through ${relay}: ${u?.reason ?? `${relay} does not list it`}`,
              via: relay,
              hosted: true,
              ...(typeof u?.degraded === "string"
                ? { degraded: `through ${relay}: ${u.degraded}` }
                : {}),
            });
        }
      } catch (e) {
        gone(`through ${relay}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );
}

/** The machine a fleet is reached through, when this core does not hold it but a member does. */
export async function relayOf(
  client: Parameters<typeof execOnSector>[0] &
    Parameters<typeof listSectors>[0],
  fleet: string,
  fleetHome?: string,
): Promise<string | undefined> {
  let machines: Awaited<ReturnType<typeof listSectors>>["machines"];
  try {
    machines = (await listSectors(client)).machines;
  } catch {
    return undefined;
  }
  if (machines.some((m) => m.name === fleet)) return undefined;
  const members = await membersHere(client, machines, fleetHome).catch(
    () => null,
  );
  const row = members?.rows.find(
    (r) => r.name === fleet && r.how === "through",
  );
  const relay = row?.through;
  return relay !== undefined && machines.some((m) => m.name === relay)
    ? relay
    : undefined;
}

/** `fleetctl fleet ls [--json]`. */
export async function runFleetCommand(
  args: string[],
  o: FleetsOptions,
): Promise<number> {
  if (args[0] === "home" && args.slice(1).every((a) => a === "--json")) {
    // This machine's fleet home: where its secrets, spacedocks and screen data live.
    const home = getFleetHome();
    o.out(args.includes("--json") ? JSON.stringify({ home }) : home);
    return 0;
  }
  if (args[0] === "root") return runFleetRoot(args.slice(1), o);
  if (args[0] === "move-home") return runMoveHome(args.slice(1), o);
  if (args[0] === "leftovers") return runLeftovers(args.slice(1), o);
  // Task P10.SS1.SH1.T131: one machine's upgrade upgrades the rest of the fleet.
  if (args[0] === "upgrade-record") {
    const { runUpgradeRecord } = await import("./fleet-upgrade.ts");
    return runUpgradeRecord(args.slice(1), {
      ...o,
      readStdin:
        o.readStdin !== undefined
          ? () =>
              Buffer.from(o.readStdin?.() ?? new Uint8Array()).toString("utf8")
          : process.stdin.isTTY
            ? () => ""
            : () => readFileSync(0, "utf8"),
    });
  }
  if (args[0] === "upgrade-all") {
    const rest = args.slice(1);
    const { spreadUpgrade, spreadableHere, UPGRADE_ALL_USAGE } = await import(
      "./fleet-upgrade.ts"
    );
    if (rest.some((a) => a !== "--json" && a !== "--hosted")) {
      o.err(UPGRADE_ALL_USAGE);
      return 1;
    }
    const build = o.version ?? getVersion();
    const hosted = rest.includes("--hosted");
    // A follower's build was checked on origin's main by the step that built it.
    const why = hosted ? undefined : spreadableHere(build);
    if (why !== undefined) {
      o.err(`fleetctl fleet upgrade-all: ${why}`);
      return 1;
    }
    const { hereMachine } = await import("./sector.ts");
    return withClient(
      {
        ...o,
        connectOptions: {
          ...o.connectOptions,
          timeoutMs: Math.max(o.connectOptions?.timeoutMs ?? 0, 640_000),
        },
      },
      rest.includes("--json"),
      async (client) => {
        o.out(
          `fleetctl fleet upgrade-all: ${new Date().toISOString()} spreading ${build}`,
        );
        const record = await spreadUpgrade({
          client,
          build,
          here: hereMachine({ fleetHome: o.fleetHome }).name,
          hostedOnly: hosted,
          env: o.env,
          fleetHome: o.fleetHome,
          out: rest.includes("--json") ? undefined : o.out,
        });
        if (rest.includes("--json")) o.out(JSON.stringify(record));
        return Object.values(record.members).some((m) => m.state === "failed")
          ? 1
          : 0;
      },
      "fleet upgrade-all",
    );
  }
  if (
    args[0] !== "ls" ||
    args.slice(1).some((a) => a !== "--json" && a !== "--direct")
  ) {
    o.err(FLEET_USAGE);
    return 1;
  }
  const json = args.includes("--json");
  const direct = args.includes("--direct");
  return withClient(
    o,
    json,
    async (client) => {
      const listing = await listFleets(client, {
        ...o,
        direct,
        fleetHome: o.fleetHome,
      });
      if (json) o.out(JSON.stringify(listing));
      else {
        for (const f of listing.fleets)
          o.out(
            `${plainText(f.name).padEnd(24)} ${f.version.padEnd(30)} reachable${f.via === undefined ? "" : ` through ${f.via}`}${f.compatible ? "" : " (protocol break: not commanded)"}${f.degraded === undefined ? "" : ` DEGRADED: ${f.degraded}`}`,
          );
        for (const u of listing.unreachable)
          o.out(
            u.degraded === undefined
              ? `${plainText(u.name).padEnd(24)} ${"-".padEnd(30)} not reachable: ${u.reason}`
              : `${plainText(u.name).padEnd(24)} ${"-".padEnd(30)} DEGRADED: ${u.degraded}`,
          );
      }
      return 0;
    },
    "fleet ls",
  );
}

export interface FleetFlag {
  fleet?: string;
  cwd?: string;
  /** The words left for the command, the `--` part untouched. */
  rest: string[];
  error?: string;
}

/** Take `--fleet <sector>` and `--fleet-cwd <dir>` out of the words before any `--`. */
export function extractFleetFlag(args: string[]): FleetFlag {
  const stop = args.indexOf("--");
  const own = stop < 0 ? args : args.slice(0, stop);
  const tail = stop < 0 ? [] : args.slice(stop);
  const rest: string[] = [];
  let fleet: string | undefined;
  let cwd: string | undefined;
  for (let i = 0; i < own.length; i++) {
    const a = own[i] as string;
    const take = (name: string): string | undefined =>
      a === name ? own[++i] : a.slice(name.length + 1);
    if (a === "--fleet" || a.startsWith("--fleet=")) {
      fleet = take("--fleet");
      if (fleet === undefined || fleet === "")
        return { rest, error: "--fleet needs a sector name" };
    } else if (a === "--fleet-cwd" || a.startsWith("--fleet-cwd=")) {
      cwd = take("--fleet-cwd");
      if (cwd === undefined || cwd === "")
        return { rest, error: "--fleet-cwd needs a folder" };
    } else rest.push(a);
  }
  return { fleet, cwd, rest: [...rest, ...tail] };
}

/**
 * `secret set <name> --value-file <path>` names a file on this machine, which the
 * other Sector cannot read (bug B18: the New Secret form saves on each fleet the
 * owner picks). The value is read and the file deleted here, and it goes to the
 * other fleetctl on its standard input as `secret set <name> -`, never on a
 * command line. The file of `task split <id> --file <path>` and of `plan regroup
 * --file <path>` goes the same way, as `--file -`, and stays here: it is the
 * caller's. Any other command passes through unchanged.
 */
export function carryValueFile(
  args: string[],
): { args: string[]; input?: Uint8Array } | { error: string } {
  if (["task split", "plan regroup"].includes(args.slice(0, 2).join(" "))) {
    const at = args.findIndex((a) => a === "--file" || a.startsWith("--file="));
    if (at < 0) return { args };
    const joined = args[at] !== "--file";
    const path = joined ? (args[at] as string).slice(7) : args[at + 1];
    if (!path) return { error: "--file needs a path" };
    if (path === "-") return { args };
    try {
      const input = new Uint8Array(readFileSync(path));
      const rest = args.slice(at + (joined ? 1 : 2));
      return { args: [...args.slice(0, at), "--file", "-", ...rest], input };
    } catch {
      return { error: `cannot read --file ${path}` };
    }
  }
  if (args[0] !== "secret" || args[1] !== "set") return { args };
  const out: string[] = [];
  let file: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--value-file") file = args[++i];
    else if (a.startsWith("--value-file=")) file = a.slice(13);
    else out.push(a);
  }
  if (file === undefined) return { args };
  if (file === "") return { error: "--value-file needs a path" };
  let value: string;
  try {
    value = readFileSync(file, "utf8");
  } catch {
    return { error: `cannot read --value-file ${file}` };
  } finally {
    try {
      rmSync(file, { force: true });
    } catch {}
  }
  // The name stays where it was; "-" takes the value's place after it.
  let at = -1;
  for (let i = 2; i < out.length && at < 0; i++) {
    const a = out[i] as string;
    if (a === "--kind" || a === "--agent") i++;
    else if (!a.startsWith("--")) at = i;
  }
  if (at < 0) return { error: "secret set needs a name" };
  out.splice(at + 1, 0, "-");
  return { args: out, input: new Uint8Array(Buffer.from(value, "utf8")) };
}

/**
 * Git Bash's own install folders, as it writes them when it rewrites a POSIX path (`/Users/<you>` becomes
 * `C:/Program Files/Git/Users/<you>`): from EXEPATH (`C:\Program Files\Git\bin`) and from PATH entries in
 * the install (`...\Git\usr\bin`, `...\Git\mingw64\bin`). Empty outside Git Bash (no MSYSTEM).
 */
export function msysRoots(env: Record<string, string | undefined>): string[] {
  if (!env.MSYSTEM) return [];
  const roots = new Set<string>();
  const add = (dir: string, tail: RegExp) => {
    const d = dir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (tail.test(d)) roots.add(d.replace(tail, ""));
  };
  if (env.EXEPATH) add(env.EXEPATH, /\/(usr\/)?bin$/i);
  for (const dir of String(env.PATH ?? env.Path ?? "").split(";"))
    add(dir, /\/(usr\/bin|mingw64\/bin|mingw32\/bin|cmd)$/i);
  return [...roots].filter((r) => /^[A-Za-z]:\//.test(r));
}

/**
 * Task P8.SS1.SH1.T81: from Git Bash, `fleetctl --fleet <mac> answer <id> --root /Users/<you>/...` reached the
 * Mac as `--root C:/Program Files/Git/Users/<you>/...` (Git Bash rewrites a word that looks like a POSIX path
 * before the program starts) and the Mac said "not a folder"; only MSYS_NO_PATHCONV=1 got it through. A word
 * for another machine that starts with Git Bash's install folder is put back as the POSIX path it was typed as
 * (also after `--name=`). Nothing else changes, and nothing changes outside Git Bash.
 */
export function undoMsysPaths(
  args: string[],
  env: Record<string, string | undefined>,
): string[] {
  const roots = msysRoots(env);
  if (roots.length === 0) return args;
  const back = (w: string): string => {
    const f = w.replace(/\\/g, "/");
    for (const r of roots)
      if (f.toLowerCase().startsWith(`${r.toLowerCase()}/`))
        return f.slice(r.length);
    return w;
  };
  return args.map((a) => {
    const eq = /^(--[A-Za-z0-9-]+=)(.*)$/.exec(a);
    return eq ? `${eq[1]}${back(eq[2] as string)}` : back(a);
  });
}

/**
 * Run a fleetctl command in another fleet: that Sector's own fleetctl runs it
 * through herdr-core, its output and exit code come back unchanged. Refuses a
 * fleet that does not answer or that has a protocol break with this one (a
 * different major release); another minor or patch release is commanded.
 */
export async function runInFleet(
  fleet: string,
  args: string[],
  o: FleetsOptions & { cwd?: string },
): Promise<number> {
  if (args.length === 0 || args[0] === "fleet") {
    o.err(FLEET_FLAG_USAGE);
    return 1;
  }
  const carried = carryValueFile(undoMsysPaths(args, o.env ?? process.env));
  if ("error" in carried) {
    o.err(`fleetctl secret set: ${carried.error}`);
    return 1;
  }
  // A chat attachment (task P4.SS1.SH1.T21): the file's bytes go to that machine in chunks on standard input, and
  // its fleetctl writes them into its own fleet home. A part already carried here (through a relay) passes on its input.
  const chat = chatCarryCalls(carried.args);
  if (chat !== null && "error" in chat) {
    o.err(`fleetctl chat: ${chat.error}`);
    return 1;
  }
  const relayedPart =
    carried.args[0] === "chat" &&
    carried.args[1] === "attach" &&
    carried.args.includes("-")
      ? (o.readStdin ?? (() => new Uint8Array(readFileSync(0))))()
      : undefined;
  const calls = chat?.calls ?? [
    { args: carried.args, input: carried.input ?? relayedPart },
  ];
  // A read-only fleetctl command on another Sector is idempotent: a stalled one may be sent
  // once more on a fresh connection. Anything that writes is never marked.
  const readOnly = isReadOnlyCall(carried.args);
  const mine = o.version ?? getVersion();
  const program = remoteProgram(o.env ?? process.env);
  const seconds = o.commandTimeout ?? 600;
  return withClient(
    // Bug B49: the session waits for each reply 10 s by default, so a command that ran longer (a
    // `screen check --here`, the Decisions page's `screen fleet` drawn with another machine's data) failed
    // with "timed out after 10000 ms waiting for a reply to machine.exec" while it was still running there.
    // The wait now outlasts the command's own time limit.
    {
      ...o,
      connectOptions: {
        ...o.connectOptions,
        timeoutMs: Math.max(
          o.connectOptions?.timeoutMs ?? 0,
          seconds * 1000 + 20_000,
        ),
      },
    },
    false,
    async (client) => {
      // A member reached through another machine is commanded through it (task P2.SS1.SH1.T65).
      const relay = await relayOf(client, fleet, o.fleetHome);
      const on = relay ?? fleet;
      // Task P10.SS1.SH1.T237: that machine's version is kept (o.keptVersions) and asked again only when its program
      // changed, which the first call learns from EXPECT_FLAG.
      const kept = o.keptVersions;
      let held = kept?.usable(on);
      let asked: { version: string; program: string } | undefined = held;
      const askNow = async (): Promise<boolean> => {
        const a = await askVersion(client, on, program);
        if ("reason" in a) {
          kept?.drop(on);
          o.err(
            relay === undefined
              ? `fleet ${fleet} is not reachable: ${a.reason}`
              : `fleet ${fleet} is reached through ${relay}, which is not reachable: ${a.reason}`,
          );
          return false;
        }
        asked = a;
        held = undefined;
        kept?.set(on, { version: a.version, program: a.program });
        return true;
      };
      if (asked === undefined && !(await askNow())) return 1;
      const runCall = async (call: (typeof calls)[number], check: boolean) => {
        const v = asked as { version: string; program: string };
        const head = check ? [v.program, EXPECT_FLAG, v.version] : [v.program];
        const argv =
          relay === undefined
            ? [...head, ...call.args]
            : [
                ...head,
                "--fleet",
                fleet,
                ...(o.cwd === undefined ? [] : ["--fleet-cwd", o.cwd]),
                ...call.args,
              ];
        return execOnSector(client, argv, {
          on,
          input: call.input ?? null,
          cwd: relay === undefined ? (o.cwd ?? null) : null,
          timeout: seconds,
          idempotent: readOnly && call.input == null,
        });
      };
      let code = 0;
      for (const [k, call] of calls.entries()) {
        const broken = protocolBreak(
          (asked as { version: string }).version,
          mine,
        );
        if (broken !== null) {
          o.err(`fleet ${fleet}: ${broken}: not commanding it`);
          return 1;
        }
        // Only the first call carries the check: it tells whether the kept answer still holds.
        const check =
          k === 0 && kept !== undefined && kept.get(on)?.checks !== false;
        let r: Awaited<ReturnType<typeof execOnSector>>;
        try {
          r = await runCall(call, check);
        } catch (e) {
          // The kept program could not be started there (moved or removed): ask again and send once more.
          if (k !== 0 || held === undefined || !isSpawnFailed(e)) throw e;
          kept?.drop(on);
          if (!(await askNow())) return 1;
          r = await runCall(call, true);
        }
        if (check && !r.timedOut) {
          const errText = () => Buffer.from(r.stderr).toString("utf8");
          if (versionChanged(r.code, errText())) {
            kept?.drop(on);
            if (!(await askNow())) return 1;
            const again = protocolBreak(
              (asked as { version: string }).version,
              mine,
            );
            if (again !== null) {
              o.err(`fleet ${fleet}: ${again}: not commanding it`);
              return 1;
            }
            r = await runCall(call, true);
          }
          if (!r.timedOut && flagUnknown(r.code, errText())) {
            const v = asked as { version: string; program: string };
            kept?.set(on, { ...v, checks: false });
            r = await runCall(call, false);
          }
        }
        // Only the last part's answer names the whole file; an earlier part's is shown only when it failed.
        const last = k === calls.length - 1;
        if (r.timedOut || r.code !== 0 || last) {
          await (o.writeOut ?? writeStdout)(r.stdout);
          await (o.writeErr ?? writeStderr)(r.stderr);
        }
        if (r.timedOut) {
          o.err(`fleet ${fleet} timed out after ${r.ms} ms`);
          return 124;
        }
        // Task P10.SS1.SH1.T93: herdr-core cuts an answer at its size limit (8 MiB) and says so. The cut answer was
        // passed on as a success, so a page drawn with it showed that machine empty instead of saying it was not read.
        if (r.truncated) {
          o.err(
            `fleet ${fleet}: the answer was cut off at herdr-core's size limit after ${r.stdout.length} bytes, so it cannot be used`,
          );
          return 1;
        }
        code = r.code != null ? r.code : r.signal != null ? 128 + r.signal : 1;
        if (code !== 0) return code;
      }
      return code;
    },
    `--fleet ${fleet}`,
  );
}

/**
 * `fleetctl fleet root [<folder> | --clear] [--json]`: this machine's projects folder. A folder
 * under it is written `~/<rest>` on every machine, so the same project reads the same everywhere
 * and `--root ~/<rest>` finds it on any of them. With no argument it prints the folder and each
 * spacedock's portable path.
 */
export function runFleetRoot(args: string[], o: FleetsOptions): number {
  const json = args.includes("--json");
  const clear = args.includes("--clear");
  const rest = args.filter((a) => a !== "--json" && a !== "--clear");
  if (
    rest.length > 1 ||
    rest.some((a) => a.startsWith("--")) ||
    (clear && rest.length > 0)
  ) {
    o.err(FLEET_USAGE);
    return 1;
  }
  const home = getFleetHome();
  if (clear || rest.length === 1) {
    const settings = readFleetSettings(home) ?? defaultFleetSettings();
    const next = { ...settings };
    delete next.projects_root;
    if (rest.length === 1) {
      const dir = normalizePath(rest[0] as string, {
        platform: process.platform as Platform,
        home: homedir(),
      });
      let isDir = false;
      try {
        isDir = existsSync(dir) && statSync(dir).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        o.err(`fleetctl fleet root: not a folder on this machine: ${rest[0]}`);
        return 1;
      }
      next.projects_root = dir;
    }
    writeFleetSettings(home, next);
  }
  const root = projectsRoot({ fleetHome: home });
  const spacedocks = listSpacedocks().map((s) => ({
    name: s.name,
    path: s.path,
    portable: s.portable,
  }));
  if (json) o.out(JSON.stringify({ root, home: homedir(), spacedocks }));
  else {
    o.out(
      root === null
        ? `no projects folder set: ~ is the home folder (${homedir()})`
        : `projects folder: ${root} (shown as ~ on every machine)`,
    );
    for (const s of spacedocks) o.out(`${s.name.padEnd(20)} ${s.portable}`);
  }
  return 0;
}
