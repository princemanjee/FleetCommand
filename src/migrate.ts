// Moving a shared service to another Sector (plan task 118, decision D17). The first use is
// StarFleet Command (OmniRoute): `fleetctl migrate starfleet-command --to <sector>`.
//
// The move, in order: check the destination (the program and its version, disk, a reachable
// fleetctl), hold the Ships that route through the service, stop it, copy its data folder
// through herdr-core, move `API_KEY_SECRET` and, when set, `STORAGE_ENCRYPTION_KEY` from one
// Sector's secret store to the other's, compare file checksums and row counts, start it in the
// destination with its access checks on, switch the StarFleet Command setting of every fleet
// that used it, and resume the Ships. The source data folder is left untouched and stopped, so
// `--undo` goes back to it and `--finish` removes it (after asking). `--copy` sets up a second
// StarFleet Command from the first and leaves both running.
//
// Every Sector does its own part: a small agent (`fleetctl migrate agent <op>`, run on that
// Sector through herdr-core's machine exec, or in this process for this machine's own Sector)
// reads, writes, checksums and switches settings there. Secret values travel on standard
// input and output only, never in an argument, a ledger record or a message. Nothing here
// deletes anything but what `--finish` is asked to. Standard library only (and bun:sqlite for
// row counts); every argument list goes to a program without a shell.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import {
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc, type HcSession } from "./herdr/transport.ts";
import {
  checkMemorySources,
  finishMemoryAlpha,
  MEMORY_SERVICE,
  MEMORY_STDIN_OPS,
  type MemoryAgentEnv,
  type MemoryMigrationState,
  memoryAgentOp,
  moveMemoryAlpha,
  undoMemoryAlpha,
} from "./migrate-memory.ts";
import { joinPath, type Platform, programInvocation } from "./paths.ts";
import {
  checkHealth,
  DEFAULT_STARFLEET_URL,
  detectProgram,
  resolveRoute,
  runRouteCommand,
} from "./route.ts";
import {
  allOn,
  checksFromEnv,
  ENV,
  envFilePath,
  readServiceEnv,
} from "./route-access.ts";
import { holdForMigration, resumeAfterMigration } from "./route-watch.ts";
import { readSecret, type SecretOptions, storeSecret } from "./secret-store.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { localSectorName } from "./sector-names.ts";

export const MIGRATE_USAGE =
  "Usage: fleetctl migrate starfleet-command --to <sector> [--dry-run] [--json] | migrate starfleet-command --copy --to <sector> [--dry-run] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate memory-alpha --check-sources [--approve] [--json] | migrate --undo | migrate --finish [--yes]";
export const SERVICE = "starfleet-command";
export const STATE_FILE = "migrate.json";
/** The secrets that unlock the service, moved between secret stores. */
export const SECRET_NAMES: readonly string[] = [
  ENV.apiKeySecret,
  "STORAGE_ENCRYPTION_KEY",
];
const REQUIRED_SECRET = ENV.apiKeySecret;
const CHUNK = 512 * 1024;
const MARGIN_BYTES = 16 * 1024 * 1024;

export class MigrateError extends Error {}

type Env = Record<string, string | undefined>;
const native = (): { platform: Platform } => ({
  platform: process.platform as Platform,
});
const sha = (b: Buffer | string): string =>
  createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------------------
// The agent: what one Sector does for the move

export interface AgentEnv {
  home?: string;
  env?: Env;
  fleetHome?: string;
  /** Where this Sector's secrets are kept; tests pass a fake store. */
  secrets?: SecretOptions;
  /** This Sector's data folder for the service, when it is not the default. */
  dataDir?: string;
  /** The names this fleet is known by (default: its Sector and its fleet name). */
  names?: string[];
  /** The program and version found here (default: looked up on PATH and asked). */
  program?: () => { path: string | null; version: string | null };
  /** Start and stop the service here (default: `fleetctl route start|stop`). */
  service?: { start(): Promise<void>; stop(): Promise<void> };
  /** Free bytes where the data folder goes (default: read from the disk). */
  freeBytes?: () => number;
  /** Whether the service answers here (default: its health endpoint). */
  health?: () => Promise<boolean>;
  /** Seconds the service gets to answer after it starts (default 15). */
  startWaitSeconds?: number;
  now?: () => Date;
  /** Memory Alpha agent settings when this Sector runs Memory Alpha migration ops. */
  memory?: MemoryAgentEnv;
}

type Args = Record<string, string>;
export type AgentReply = Record<string, unknown>;

function dataDirOf(a: AgentEnv): string {
  if (a.dataDir !== undefined) return a.dataDir;
  const env = a.env ?? process.env;
  if (env.DATA_DIR !== undefined && env.DATA_DIR !== "") return env.DATA_DIR;
  const found = detectProgram({ env, home: a.home }).data_folder;
  return found ?? joinPath(native(), a.home ?? homedir(), ".omniroute");
}

function fleetHomeOf(a: AgentEnv): string {
  return getFleetHome({ home: a.home, env: a.env, fleetHome: a.fleetHome });
}

function ownNames(a: AgentEnv): string[] {
  if (a.names !== undefined) return a.names;
  const s = readFleetSettings(fleetHomeOf(a));
  return [
    localSectorName({ platform: process.platform, settings: s }),
    s?.fleet_name,
  ].filter((x): x is string => typeof x === "string");
}

function versionOf(text: string | null): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const x = versionOf(a);
  const y = versionOf(b);
  if (x === null || y === null) return 0;
  for (let i = 0; i < 3; i++) {
    const d = (x[i] as number) - (y[i] as number);
    if (d !== 0) return d;
  }
  return 0;
}

function programHere(a: AgentEnv): {
  path: string | null;
  version: string | null;
} {
  if (a.program !== undefined) return a.program();
  const path = detectProgram({ env: a.env, home: a.home }).program;
  if (path === null) return { path: null, version: null };
  try {
    const inv = programInvocation(
      path,
      ["--version"],
      process.platform as Platform,
    );
    const r = spawnSync(inv.command, inv.args, {
      encoding: "utf8",
      timeout: 15_000,
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
      windowsHide: true,
    });
    const m = /\d+\.\d+\.\d+/.exec(`${r.stdout ?? ""}`);
    return { path, version: m === null ? null : m[0] };
  } catch {
    return { path, version: null };
  }
}

interface FileEntry {
  rel: string;
  size: number;
  sha256: string;
}

function walk(root: string, rel: string, out: string[]): void {
  for (const e of readdirSync(
    joinPath(native(), root, ...rel.split("/").filter(Boolean)),
    {
      withFileTypes: true,
    },
  )) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) walk(root, r, out);
    else if (e.isFile()) out.push(r);
  }
}

function filePath(dir: string, rel: string): string {
  const parts = rel.split("/");
  if (
    parts.some((p) => p === "" || p === "." || p === ".." || /[\\:\0]/.test(p))
  )
    throw new MigrateError(`not a path inside the data folder: ${rel}`);
  return joinPath(native(), dir, ...parts);
}

function hashFile(file: string): string {
  const h = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

/** Row counts of every table of every SQLite file in the folder. */
function tableCounts(
  dir: string,
  files: FileEntry[],
): Record<string, Record<string, number | string>> {
  const out: Record<string, Record<string, number | string>> = {};
  for (const f of files) {
    if (!/\.(sqlite3?|db)$/i.test(f.rel)) continue;
    const counts: Record<string, number | string> = {};
    let db: Database | undefined;
    try {
      db = new Database(filePath(dir, f.rel), { readonly: true });
      const tables = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[];
      for (const t of tables) {
        const row = db
          .query(`SELECT COUNT(*) AS n FROM "${t.name.replace(/"/g, '""')}"`)
          .get() as { n: number };
        counts[t.name] = row.n;
      }
    } catch (e) {
      counts["(unreadable)"] = e instanceof Error ? e.message : String(e);
    } finally {
      db?.close();
    }
    out[f.rel] = counts;
  }
  return out;
}

export interface Manifest {
  files: FileEntry[];
  bytes: number;
  /** One checksum over every file's name, size and checksum. */
  checksum: string;
  rows: Record<string, Record<string, number | string>>;
}

export function manifestOf(dir: string): Manifest {
  const rels: string[] = [];
  if (existsSync(dir)) walk(dir, "", rels);
  rels.sort();
  const files: FileEntry[] = rels.map((rel) => {
    const f = filePath(dir, rel);
    return { rel, size: statSync(f).size, sha256: hashFile(f) };
  });
  return {
    files,
    bytes: files.reduce((n, f) => n + f.size, 0),
    checksum: sha(
      files.map((f) => `${f.rel} ${f.size} ${f.sha256}`).join("\n"),
    ),
    rows: tableCounts(dir, files),
  };
}

/** What differs between two manifests; empty when the copy is exact. */
export function compareManifests(a: Manifest, b: Manifest): string[] {
  const bad: string[] = [];
  const mine = new Map(a.files.map((f) => [f.rel, f]));
  for (const f of b.files) {
    const m = mine.get(f.rel);
    if (m === undefined) bad.push(`${f.rel} is not in the source`);
  }
  for (const f of a.files) {
    const g = b.files.find((x) => x.rel === f.rel);
    if (g === undefined) bad.push(`${f.rel} is missing from the copy`);
    else if (g.size !== f.size || g.sha256 !== f.sha256)
      bad.push(`${f.rel} differs (checksum)`);
  }
  for (const [file, tables] of Object.entries(a.rows))
    for (const [t, n] of Object.entries(tables))
      if (b.rows[file]?.[t] !== n)
        bad.push(
          `${file}: table ${t} has ${String(b.rows[file]?.[t] ?? "no")} rows in the copy, ${String(n)} in the source`,
        );
  if (bad.length === 0 && a.checksum !== b.checksum)
    bad.push("the checksums differ");
  return bad;
}

function stagingOf(dir: string): string {
  return `${dir}.migrate-incoming`;
}

function freeBytes(dir: string): number {
  let at = dir;
  while (!existsSync(at)) {
    const up = joinPath(native(), at, "..");
    if (up === at) break;
    at = up;
  }
  const s = statfsSync(at);
  return Number(s.bavail) * Number(s.bsize);
}

function upsertEnv(dir: string, name: string, value: string): void {
  mkdirSync(dir, { recursive: true });
  const file = envFilePath(dir);
  const lines = existsSync(file)
    ? readFileSync(file, "utf8").split(/\r?\n/)
    : [];
  let done = false;
  const next = lines.map((l) => {
    const eq = l.indexOf("=");
    if (eq > 0 && !l.trim().startsWith("#") && l.slice(0, eq).trim() === name) {
      done = true;
      return `${name}=${value}`;
    }
    return l;
  });
  while (next.length > 0 && next[next.length - 1] === "") next.pop();
  if (!done) next.push(`${name}=${value}`);
  writeFileSync(file, `${next.join("\n")}\n`, { mode: 0o600 });
}

function routeOpts(a: AgentEnv) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: {
      out: (l: string) => void out.push(l),
      err: (l: string) => void err.push(l),
      home: a.home,
      env: a.env,
    },
  };
}

async function serviceCall(a: AgentEnv, verb: "start" | "stop"): Promise<void> {
  if (a.service !== undefined) return a.service[verb]();
  const r = routeOpts(a);
  const code = await runRouteCommand([verb], r.o);
  if (code !== 0)
    throw new MigrateError(r.err.join("; ") || `route ${verb} failed`);
}

async function healthHere(a: AgentEnv): Promise<boolean> {
  if (a.health !== undefined) return a.health();
  const r = resolveRoute({ home: a.home, env: a.env });
  const url = r.url ?? DEFAULT_STARFLEET_URL;
  return (await checkHealth(url)).reachable;
}

type FleetUse = {
  starfleet_command: string | null;
  starfleet_command_sector?: string;
  starfleet_command_transport?: "ssh" | "listen";
};

function useOf(s: FleetSettings | null): FleetUse {
  return {
    starfleet_command: s?.starfleet_command ?? null,
    ...(s?.starfleet_command_sector === undefined
      ? {}
      : { starfleet_command_sector: s.starfleet_command_sector }),
    ...(s?.starfleet_command_transport === undefined
      ? {}
      : { starfleet_command_transport: s.starfleet_command_transport }),
  };
}

function writeUse(a: AgentEnv, use: FleetUse): void {
  const home = fleetHomeOf(a);
  const s = { ...(readFleetSettings(home) as FleetSettings) } as Record<
    string,
    unknown
  >;
  delete s.starfleet_command_sector;
  delete s.starfleet_command_transport;
  s.starfleet_command = use.starfleet_command;
  if (use.starfleet_command_sector !== undefined)
    s.starfleet_command_sector = use.starfleet_command_sector;
  if (use.starfleet_command_transport !== undefined)
    s.starfleet_command_transport = use.starfleet_command_transport;
  writeFleetSettings(home, s as unknown as FleetSettings);
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
function loopbackUrl(u: string | null): boolean {
  if (u === null) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(u).hostname);
  } catch {
    return false;
  }
}

/** Run one operation on this machine's Sector. Throws MigrateError with a plain reason. */
export async function agentOp(
  a: AgentEnv,
  op: string,
  args: Args = {},
  input: Buffer = Buffer.alloc(0),
): Promise<AgentReply> {
  const dir = dataDirOf(a);
  switch (op) {
    case "probe": {
      const prog = programHere(a);
      const m = existsSync(dir) ? manifestOf(dir) : null;
      const env = readServiceEnv(dir);
      const checks = checksFromEnv(env);
      const secrets: Record<string, boolean> = {};
      for (const n of SECRET_NAMES)
        secrets[n] = (await secretValue(a, n, dir)) !== null;
      return {
        names: ownNames(a),
        platform: process.platform,
        program: prog.path,
        version: prog.version,
        data_dir: dir,
        data_exists: existsSync(dir),
        data_empty: !existsSync(dir) || readdirSync(dir).length === 0,
        data_bytes: m?.bytes ?? 0,
        free_bytes: a.freeBytes?.() ?? freeBytes(dir),
        access_checks_on: allOn(checks),
        running: await healthHere(a),
        secrets,
      };
    }
    case "manifest":
      return manifestOf(
        args.staging === "1" ? stagingOf(dir) : dir,
      ) as unknown as AgentReply;
    case "read": {
      const f = filePath(dir, args.rel ?? "");
      const offset = Number(args.offset ?? "0");
      const length = Number(args.length ?? String(CHUNK));
      const fd = openSync(f, "r");
      try {
        const buf = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const n = readSync(fd, buf, got, length - got, offset + got);
          if (n === 0) break;
          got += n;
        }
        return { data: buf.subarray(0, got).toString("base64"), length: got };
      } finally {
        closeSync(fd);
      }
    }
    case "recv-begin":
      rmSync(stagingOf(dir), { recursive: true, force: true });
      mkdirSync(stagingOf(dir), { recursive: true });
      return { staging: true };
    case "recv-chunk": {
      const f = filePath(stagingOf(dir), args.rel ?? "");
      const offset = Number(args.offset ?? "0");
      mkdirSync(joinPath(native(), f, ".."), { recursive: true });
      if (offset === 0) writeFileSync(f, input);
      else {
        if (!existsSync(f) || statSync(f).size !== offset)
          throw new MigrateError(`offset mismatch for ${args.rel}`);
        const fd = openSync(f, "a");
        try {
          writeSync(fd, input);
        } finally {
          closeSync(fd);
        }
      }
      return { size: statSync(f).size };
    }
    case "recv-promote": {
      const stage = stagingOf(dir);
      if (!existsSync(stage)) throw new MigrateError("nothing was received");
      let asideTo: string | null = null;
      if (existsSync(dir) && readdirSync(dir).length > 0) {
        const stamp = (a.now?.() ?? new Date())
          .toISOString()
          .replace(/[:.]/g, "-");
        asideTo = `${dir}.pre-migrate-${stamp}`;
        renameSync(dir, asideTo);
      } else rmSync(dir, { recursive: true, force: true });
      renameSync(stage, dir);
      return { set_aside: asideTo };
    }
    case "unstage":
      rmSync(stagingOf(dir), { recursive: true, force: true });
      return { removed: true };
    case "secret-get": {
      const name = args.name ?? "";
      if (!SECRET_NAMES.includes(name))
        throw new MigrateError(`not a secret of the service: ${name}`);
      const v = await secretValue(a, name, dir);
      return { value: v };
    }
    case "secret-set": {
      const name = args.name ?? "";
      if (!SECRET_NAMES.includes(name))
        throw new MigrateError(`not a secret of the service: ${name}`);
      const value = input.toString("utf8").replace(/\r?\n$/, "");
      await storeSecret(name, value, {
        ...a.secrets,
        home: a.home,
        env: a.env,
        fleetHome: a.fleetHome,
        kind: "key",
      });
      upsertEnv(dir, name, value);
      return { stored: true };
    }
    case "secret-remove": {
      // The value stays in the store of the source until --finish; this only reports.
      return { kept: true };
    }
    case "service-stop": {
      const was = await healthHere(a);
      if (was) await serviceCall(a, "stop");
      return { was_running: was };
    }
    case "service-start": {
      if (!allOn(checksFromEnv(readServiceEnv(dir))))
        throw new MigrateError(
          "the service's access checks are not all on in the data folder; run: fleetctl route harden",
        );
      await serviceCall(a, "start");
      const until = Date.now() + (a.startWaitSeconds ?? 15) * 1000;
      let up = await healthHere(a);
      while (!up && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 300));
        up = await healthHere(a);
      }
      return { running: up };
    }
    case "service-health":
      return { running: await healthHere(a) };
    case "remove-data": {
      if (await healthHere(a))
        throw new MigrateError("the service is running here; stop it first");
      rmSync(dir, { recursive: true, force: true });
      return { removed: dir };
    }
    case "uses": {
      const s = readFleetSettings(fleetHomeOf(a));
      const sector = s?.starfleet_command_sector;
      const source = args.source ?? "";
      const own = args.self_source === "1";
      const uses =
        sector === source ||
        (own && (sector === undefined || ownNames(a).includes(sector)));
      return { uses, names: ownNames(a), use: useOf(s) };
    }
    case "switch": {
      const to = args.to ?? "";
      const before = useOf(readFleetSettings(fleetHomeOf(a)));
      const self = args.self === "1";
      writeUse(a, {
        starfleet_command: loopbackUrl(before.starfleet_command)
          ? before.starfleet_command
          : null,
        starfleet_command_sector: to,
        ...(self ? {} : { starfleet_command_transport: "ssh" as const }),
      });
      return { previous: before };
    }
    case "restore": {
      const prev = JSON.parse(input.toString("utf8")) as FleetUse;
      writeUse(a, prev);
      return { restored: true };
    }
    case "hold": {
      const held = await holdForMigration(fleetHomeOf(a), a.home);
      return { held: held.map((h) => `${h.spacedock}/${h.ship}`) };
    }
    case "resume": {
      const held = await resumeAfterMigration(fleetHomeOf(a), a.home);
      return { resumed: held.map((h) => `${h.spacedock}/${h.ship}`) };
    }
    default:
      throw new MigrateError(`unknown migrate step: ${op}`);
  }
}

async function secretValue(
  a: AgentEnv,
  name: string,
  dir: string,
): Promise<string | null> {
  try {
    return await readSecret(name, {
      ...a.secrets,
      home: a.home,
      env: a.env,
      fleetHome: a.fleetHome,
    });
  } catch {
    const v = readServiceEnv(dir)[name];
    return v === undefined || v === "" ? null : v;
  }
}

// ---------------------------------------------------------------------------
// Reaching a Sector

export interface Endpoint {
  name: string;
  /** True for this machine's own Sector (the agent runs in this process). */
  local: boolean;
  call(op: string, args?: Args, input?: Buffer): Promise<AgentReply>;
}

export function localEndpoint(name: string, a: AgentEnv): Endpoint {
  return {
    name,
    local: true,
    call: (op, args = {}, input) =>
      op.startsWith("ma-")
        ? memoryAgentOp(
            a.memory ?? {
              home: a.home,
              env: a.env,
              fleetHome: a.fleetHome,
              names: a.names,
              secrets: a.secrets,
              freeBytes: a.freeBytes,
              startWaitSeconds: a.startWaitSeconds,
              now: a.now,
            },
            op,
            args,
            input,
          )
        : agentOp(a, op, args, input),
  };
}

/** Another Sector: its own fleetctl runs the step through herdr-core's exec. */
export function remoteEndpoint(
  client: Pick<HcClient, "call">,
  name: string,
  o: { program?: string; timeoutSeconds?: number } = {},
): Endpoint {
  const program = o.program ?? "fleetctl";
  return {
    name,
    local: false,
    call: async (op, args = {}, input) => {
      const argv = [program, "migrate", "agent", op];
      for (const [k, v] of Object.entries(args)) argv.push(`--${k}`, v);
      const r = await execOnSector(client as HcClient, argv, {
        on: name,
        timeout: o.timeoutSeconds ?? 300,
        ...(input === undefined ? {} : { input }),
      });
      const out = Buffer.from(r.stdout).toString("utf8").trim();
      if (r.timedOut) throw new MigrateError(`${name} did not answer in time`);
      if (r.code !== 0)
        throw new MigrateError(
          `${name}: ${Buffer.from(r.stderr).toString("utf8").trim() || `fleetctl exited ${r.code}`}`,
        );
      try {
        return JSON.parse(out.split(/\r?\n/).pop() ?? "") as AgentReply;
      } catch {
        throw new MigrateError(`${name} answered something other than JSON`);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// The state of a move

export interface FleetSwitch {
  name: string;
  /** The settings the fleet had, put back by --undo. */
  previous: FleetUse;
  held: string[];
}

export interface MigrationState {
  v: 1;
  service: typeof SERVICE;
  mode: "move" | "copy";
  phase: "switched" | "undone" | "finished";
  from: string;
  to: string;
  started: string;
  source_data_dir: string;
  dest_data_dir: string;
  dest_set_aside: string | null;
  source_was_running: boolean;
  fleets: FleetSwitch[];
  unreachable: { name: string; reason: string }[];
}

export type AnyMigrationState = MigrationState | MemoryMigrationState;

function stateFile(fleetHome: string): string {
  return joinPath(native(), fleetHome, STATE_FILE);
}

export function readAnyMigration(fleetHome: string): AnyMigrationState | null {
  const f = stateFile(fleetHome);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as AnyMigrationState;
  } catch {
    return null;
  }
}

export function readMigration(fleetHome: string): MigrationState | null {
  const s = readAnyMigration(fleetHome);
  return s !== null && s.service === SERVICE ? s : null;
}

export function writeAnyMigration(
  fleetHome: string,
  s: AnyMigrationState,
): void {
  mkdirSync(fleetHome, { recursive: true });
  const f = stateFile(fleetHome);
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 1)}\n`);
  renameSync(tmp, f);
}

function writeMigration(fleetHome: string, s: MigrationState): void {
  writeAnyMigration(fleetHome, s);
}

// ---------------------------------------------------------------------------
// The command

export interface MigrateOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  env?: Env;
  /** How to reach the core for another Sector; tests pass a fake. */
  connect?: () => Promise<HcSession>;
  /** Tests give the Sectors directly: the endpoint for a Sector's name, or null when it cannot be reached. */
  endpoint?: (name: string) => Promise<Endpoint | null>;
  /** The names of the Sectors that could host a fleet, when `endpoint` is given. */
  fleetNames?: string[];
  /** This machine's own Sector name and its agent environment (default from the platform). */
  self?: { name: string; agent: AgentEnv };
  /** Asked before `--finish` removes the source; default reads a line from standard input. */
  confirm?: (question: string) => Promise<boolean>;
  stdin?: () => Promise<Buffer>;
  /** Override chunk size in bytes for Memory Alpha resumable copy (tests). */
  chunkBytes?: number;
}

export interface Flags {
  json: boolean;
  dryRun: boolean;
  undo: boolean;
  finish: boolean;
  copy: boolean;
  yes: boolean;
  checkSources: boolean;
  approve: boolean;
  to?: string;
  positional: string[];
  error?: string;
}

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    dryRun: false,
    undo: false,
    finish: false,
    copy: false,
    yes: false,
    checkSources: false,
    approve: false,
    positional: [],
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") f.json = true;
    else if (a === "--dry-run") f.dryRun = true;
    else if (a === "--undo") f.undo = true;
    else if (a === "--finish") f.finish = true;
    else if (a === "--copy") f.copy = true;
    else if (a === "--yes") f.yes = true;
    else if (a === "--check-sources") f.checkSources = true;
    else if (a === "--approve") f.approve = true;
    else if (a === "--to" || a.startsWith("--to=")) {
      f.to = a === "--to" ? args[++i] : a.slice(5);
      if (f.to === undefined || f.to === "")
        f.error = "--to needs a Sector name";
    } else if (a.startsWith("--")) f.error = `unknown option ${a}`;
    else f.positional.push(a);
  }
  return f;
}

async function readProcessStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** `fleetctl migrate agent <op> [--k v]...`: one step on this Sector, one JSON line out. */
async function runAgent(args: string[], o: MigrateOptions): Promise<number> {
  const op = args[0];
  if (op === undefined) {
    o.err(MIGRATE_USAGE);
    return 1;
  }
  const a: Args = {};
  for (let i = 1; i < args.length; i += 2) {
    const k = args[i] as string;
    if (!k.startsWith("--") || args[i + 1] === undefined) {
      o.err(`bad argument ${k}`);
      return 1;
    }
    a[k.slice(2)] = args[i + 1] as string;
  }
  try {
    const needsStdin = op.startsWith("ma-")
      ? MEMORY_STDIN_OPS.includes(op)
      : ["recv-chunk", "secret-set", "restore"].includes(op);
    const input = needsStdin
      ? await (o.stdin ?? readProcessStdin)()
      : Buffer.alloc(0);
    const r = op.startsWith("ma-")
      ? await memoryAgentOp(
          o.self?.agent.memory ?? { home: o.home, env: o.env },
          op,
          a,
          input,
        )
      : await agentOp({ home: o.home, env: o.env }, op, a, input);
    o.out(JSON.stringify(r));
    return 0;
  } catch (e) {
    o.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

export async function runMigrate(
  args: string[],
  o: MigrateOptions,
): Promise<number> {
  if (args[0] === "agent") return runAgent(args.slice(1), o);
  const f = parseFlags(args);
  if (f.error !== undefined) {
    o.err(f.error);
    o.err(MIGRATE_USAGE);
    return 1;
  }
  const modes = [f.undo, f.finish].filter(Boolean).length;
  const named = f.positional[0];
  const validService = named === SERVICE || named === MEMORY_SERVICE;
  const isCheckSources =
    named === MEMORY_SERVICE &&
    f.checkSources &&
    modes === 0 &&
    !f.copy &&
    !f.dryRun;
  if (
    modes > 1 ||
    f.positional.length > 1 ||
    (named !== undefined && !validService) ||
    (!isCheckSources &&
      modes === 0 &&
      (named === undefined || f.to === undefined)) ||
    (modes === 1 &&
      (f.to !== undefined || f.copy || f.dryRun || f.checkSources)) ||
    ((f.checkSources || f.approve) && !isCheckSources)
  ) {
    o.err(MIGRATE_USAGE);
    return 1;
  }
  const ctx = await openContext(o);
  try {
    if (isCheckSources) return await checkMemorySources(f, o, ctx);
    if (f.undo) {
      const s = readAnyMigration(ctx.fleetHome);
      if (s !== null && s.service === MEMORY_SERVICE)
        return await undoMemoryAlpha(s, f, o, ctx);
      return await undo(f, o, ctx);
    }
    if (f.finish) {
      const s = readAnyMigration(ctx.fleetHome);
      if (s !== null && s.service === MEMORY_SERVICE)
        return await finishMemoryAlpha(s, f, o, ctx, ask);
      return await finish(f, o, ctx);
    }
    if (named === MEMORY_SERVICE) return await moveMemoryAlpha(f, o, ctx);
    return await move(f, o, ctx);
  } catch (e) {
    if (e instanceof MigrateError) {
      if (f.json) o.err(JSON.stringify({ error: e.message }));
      else o.err(`fleetctl migrate: ${e.message}`);
      return 1;
    }
    throw e;
  } finally {
    ctx.close();
  }
}

export interface Ctx {
  fleetHome: string;
  own: string[];
  selfName: string;
  /** The Sector that hosts StarFleet Command now, and whether it is this machine. */
  current: { name: string; local: boolean };
  /** The Sector that hosts Memory Alpha now, and whether it is this machine. */
  memoryCurrent: { name: string; local: boolean };
  endpoint(name: string): Promise<Endpoint | null>;
  /** Every Sector a fleet may run in, other than this machine. */
  others(): Promise<string[]>;
  close(): void;
}

async function openContext(o: MigrateOptions): Promise<Ctx> {
  const fleetHome = getFleetHome({ home: o.home, env: o.env });
  const settings = readFleetSettings(fleetHome);
  const selfAgent: AgentEnv = o.self?.agent ?? { home: o.home, env: o.env };
  const own =
    o.self !== undefined
      ? [o.self.name, ...(settings?.fleet_name ? [settings.fleet_name] : [])]
      : [
          localSectorName({ platform: process.platform, settings }),
          settings?.fleet_name,
        ].filter((x): x is string => typeof x === "string");
  const selfName = o.self?.name ?? own[0] ?? "this machine";
  const route = resolveRoute({ home: o.home, env: o.env });
  const local = route.transport === "loopback";
  const current = {
    name: local
      ? (settings?.starfleet_command_sector ?? selfName)
      : (route.sector as string),
    local,
  };
  const maSector = settings?.memory_alpha_sector ?? "windows";
  const memoryCurrent = {
    name: maSector,
    local: own.includes(maSector) || maSector === selfName,
  };
  let session: HcSession | undefined;
  let client: HcClient | undefined;
  const core = async (): Promise<HcClient> => {
    if (client !== undefined) return client;
    session = await (o.connect ?? connectHc)();
    client = createHcClient(session);
    await client.hello();
    return client;
  };
  return {
    fleetHome,
    own,
    selfName,
    current,
    memoryCurrent,
    endpoint: async (name) => {
      if (own.includes(name) || name === selfName)
        return localEndpoint(selfName, selfAgent);
      if (o.endpoint !== undefined) return o.endpoint(name);
      try {
        const c = await core();
        return remoteEndpoint(c, name, {
          program: await fleetctlOn(
            c,
            name,
            remoteProgram(o.env ?? process.env),
          ),
        });
      } catch {
        return null;
      }
    },
    others: async () => {
      if (o.fleetNames !== undefined) return o.fleetNames;
      try {
        return (await listSectors(await core())).machines
          .filter((m) => m.state === "connected")
          .map((m) => m.name);
      } catch {
        return [];
      }
    },
    close: () => session?.close(),
  };
}

// ---------------------------------------------------------------------------

function line(o: MigrateOptions, f: { json: boolean }, text: string): void {
  if (!f.json) o.out(text);
}

/** The steps of a move, in the order they are taken. */
export function plannedSteps(
  mode: "move" | "copy",
  from: string,
  to: string,
): string[] {
  const common = [
    `check ${to}: the omniroute program and a version no older than ${from}'s, free disk for the data folder, and its fleetctl answers`,
    `check ${from}: the access checks are on and the secrets that unlock the service are there`,
  ];
  if (mode === "copy")
    return [
      ...common,
      `stop StarFleet Command in ${from} for the copy, and start it again after`,
      `copy its data folder from ${from} to ${to} through herdr-core`,
      `copy API_KEY_SECRET and, when set, STORAGE_ENCRYPTION_KEY from ${from}'s secret store to ${to}'s`,
      "compare the file checksums and the row counts of every table",
      `start a second StarFleet Command in ${to} with its access checks on; ${from}'s keeps running`,
      `set ${to}'s fleet to use its own; no other fleet is switched`,
    ];
  return [
    ...common,
    `hold the Ships of every fleet that routes through StarFleet Command in ${from}`,
    `stop StarFleet Command in ${from}; its data folder is left untouched`,
    `copy its data folder from ${from} to ${to} through herdr-core`,
    `move API_KEY_SECRET and, when set, STORAGE_ENCRYPTION_KEY from ${from}'s secret store to ${to}'s`,
    "compare the file checksums and the row counts of every table; stop here and put everything back if they differ",
    `start StarFleet Command in ${to} with its access checks on`,
    `set the StarFleet Command setting of every fleet that used it to ${to}; name any fleet that cannot be reached`,
    "resume the held Ships",
    `leave ${from}'s copy in place: --undo goes back to it, --finish removes it after asking`,
  ];
}

interface Probe extends AgentReply {
  names: string[];
  program: string | null;
  version: string | null;
  data_dir: string;
  data_exists: boolean;
  data_empty: boolean;
  data_bytes: number;
  free_bytes: number;
  access_checks_on: boolean;
  running: boolean;
  secrets: Record<string, boolean>;
}

async function reach(ctx: Ctx, name: string): Promise<Endpoint> {
  const e = await ctx.endpoint(name);
  if (e === null) throw new MigrateError(`Sector ${name} cannot be reached`);
  return e;
}

/** What stands in the way of the move; empty when it can go ahead. */
function refusals(src: Probe, dst: Probe, from: string, to: string): string[] {
  const bad: string[] = [];
  if (dst.program === null)
    bad.push(`${to} does not have the omniroute program`);
  else if (
    dst.version !== null &&
    src.version !== null &&
    compareVersions(dst.version, src.version) < 0
  )
    bad.push(
      `${to} has omniroute ${dst.version}, older than ${from}'s ${src.version}`,
    );
  else if (dst.version === null)
    bad.push(`the version of omniroute in ${to} could not be read`);
  const need = src.data_bytes + Math.ceil(src.data_bytes * 0.1) + MARGIN_BYTES;
  if (dst.free_bytes < need)
    bad.push(
      `${to} has ${dst.free_bytes} bytes free, ${need} are needed for the data folder`,
    );
  if (!src.data_exists)
    bad.push(`${from} has no data folder to move (${src.data_dir})`);
  if (!src.access_checks_on)
    bad.push(
      `StarFleet Command in ${from} has its access checks off; run in ${from}: fleetctl route harden`,
    );
  if (src.secrets[REQUIRED_SECRET] !== true)
    bad.push(
      `${REQUIRED_SECRET} was not found in ${from}'s secret store or its data folder`,
    );
  return bad;
}

async function checkMove(
  ctx: Ctx,
  from: Endpoint,
  to: Endpoint,
): Promise<{ src: Probe; dst: Probe; bad: string[] }> {
  const src = (await from.call("probe")) as Probe;
  const dst = (await to.call("probe")) as Probe;
  return { src, dst, bad: refusals(src, dst, from.name, to.name) };
}

async function copyData(
  from: Endpoint,
  to: Endpoint,
  m: Manifest,
): Promise<void> {
  await to.call("recv-begin");
  for (const file of m.files) {
    let offset = 0;
    do {
      const r = await from.call("read", {
        rel: file.rel,
        offset: String(offset),
        length: String(CHUNK),
      });
      const data = Buffer.from(String(r.data), "base64");
      await to.call(
        "recv-chunk",
        { rel: file.rel, offset: String(offset) },
        data,
      );
      offset += data.length;
      if (data.length === 0) break;
    } while (offset < file.size);
    if (file.size === 0)
      await to.call(
        "recv-chunk",
        { rel: file.rel, offset: "0" },
        Buffer.alloc(0),
      );
  }
}

/** The secret values to move, read from the source; held in memory only. */
async function readSecrets(from: Endpoint): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of SECRET_NAMES) {
    const r = await from.call("secret-get", { name });
    if (typeof r.value === "string" && r.value !== "") found[name] = r.value;
    else if (name === REQUIRED_SECRET)
      throw new MigrateError(`${name} was not found in ${from.name}`);
  }
  return found;
}

async function storeSecrets(
  to: Endpoint,
  secrets: Record<string, string>,
): Promise<void> {
  for (const [name, value] of Object.entries(secrets))
    await to.call("secret-set", { name }, Buffer.from(value, "utf8"));
}

async function move(f: Flags, o: MigrateOptions, ctx: Ctx): Promise<number> {
  const to = f.to as string;
  const mode = f.copy ? "copy" : "move";
  const from = ctx.current.name;
  if (ctx.own.includes(to) && ctx.current.local)
    throw new MigrateError(`StarFleet Command already runs in ${to}`);
  if (to === from)
    throw new MigrateError(`StarFleet Command already runs in ${to}`);
  const steps = plannedSteps(mode, from, to);
  const src = await reach(ctx, from);
  const dst = await reach(ctx, to);
  const { src: sp, dst: dp, bad } = await checkMove(ctx, src, dst);
  if (f.dryRun) {
    if (f.json)
      o.out(
        JSON.stringify({ dry_run: true, mode, from, to, steps, refused: bad }),
      );
    else {
      o.out(
        `dry run: nothing is changed. The ${mode} of StarFleet Command from ${from} to ${to} would take these steps:`,
      );
      for (const [i, text] of steps.entries()) o.out(`  ${i + 1}. ${text}`);
      for (const b of bad) o.err(`would refuse: ${b}`);
      if (bad.length === 0) o.out("the destination passes its checks");
    }
    return bad.length === 0 ? 0 : 1;
  }
  if (bad.length > 0)
    throw new MigrateError(`refusing the ${mode}: ${bad.join("; ")}`);

  const started = new Date().toISOString();
  const fleets: FleetSwitch[] = [];
  const unreachable: { name: string; reason: string }[] = [];
  const using: { ep: Endpoint; self: boolean; use: FleetUse }[] = [];
  const everyone = new Map<string, Endpoint>([
    [src.name, src],
    [dst.name, dst],
  ]);

  // Which fleets route through the service: this one, the two Sectors, and every other that answers.
  const selfEp = await ctx.endpoint(ctx.selfName);
  if (selfEp !== null) everyone.set(selfEp.name, selfEp);
  for (const n of await ctx.others()) {
    if (everyone.has(n) || ctx.own.includes(n)) continue;
    const e = await ctx.endpoint(n);
    if (e === null) unreachable.push({ name: n, reason: "cannot be reached" });
    else everyone.set(n, e);
  }
  const seen = new Set<string>();
  for (const [, ep] of everyone) {
    if (seen.has(ep.name)) continue;
    seen.add(ep.name);
    try {
      const r = await ep.call("uses", {
        source: from,
        self_source:
          ep.name === from || (ep.local && ctx.current.local) ? "1" : "0",
      });
      if (r.uses === true && mode === "move")
        using.push({ ep, self: ep.name === to, use: r.use as FleetUse });
    } catch (e) {
      unreachable.push({
        name: ep.name,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  if (mode === "copy") {
    // The second StarFleet Command belongs to the destination's fleet alone.
    const r = await dst.call("uses", { source: from, self_source: "0" });
    using.push({ ep: dst, self: true, use: r.use as FleetUse });
  }

  const held: Record<string, string[]> = {};
  const undoHold = async (): Promise<void> => {
    for (const u of using) await u.ep.call("resume").catch(() => {});
  };
  let wasRunning = false;
  let promoted: string | null = null;
  let destStarted = false;
  try {
    let n = 2;
    const step = (text: string): void => line(o, f, `step ${++n}: ${text}`);
    if (mode === "move") {
      step(steps[2] as string);
      for (const u of using) {
        const r = await u.ep.call("hold");
        held[u.ep.name] = (r.held as string[]) ?? [];
      }
    }
    step(mode === "move" ? (steps[3] as string) : (steps[2] as string));
    wasRunning = (await src.call("service-stop")).was_running === true;
    const manifest = (await src.call("manifest")) as unknown as Manifest;
    step(`copy ${manifest.files.length} files (${manifest.bytes} bytes)`);
    await copyData(src, dst, manifest);
    if (mode === "copy" && wasRunning) await src.call("service-start");
    const secrets = await readSecrets(src);
    step(
      `compare checksums and row counts (${Object.keys(secrets).length} secrets to move)`,
    );
    const copied = (await dst.call("manifest", {
      staging: "1",
    })) as unknown as Manifest;
    const diff = compareManifests(manifest, copied);
    if (diff.length > 0) {
      await dst.call("unstage").catch(() => {});
      throw new MigrateError(
        `the copy does not match the source, nothing was switched: ${diff.slice(0, 5).join("; ")}`,
      );
    }
    promoted =
      ((await dst.call("recv-promote")).set_aside as string | null) ?? null;
    // Into the destination's secret store, and into the .env of the folder now in place.
    await storeSecrets(dst, secrets);
    step(`start StarFleet Command in ${to}`);
    const started2 = await dst.call("service-start");
    destStarted = true;
    if (started2.running !== true)
      throw new MigrateError(
        `StarFleet Command did not answer in ${to} after it was started`,
      );
    step("switch the fleets");
    for (const u of using) {
      const r = await u.ep.call("switch", { to, self: u.self ? "1" : "0" });
      fleets.push({
        name: u.ep.name,
        previous: r.previous as FleetUse,
        held: held[u.ep.name] ?? [],
      });
    }
    const state: MigrationState = {
      v: 1,
      service: SERVICE,
      mode,
      phase: "switched",
      from,
      to,
      started,
      source_data_dir: String(sp.data_dir),
      dest_data_dir: String(dp.data_dir),
      dest_set_aside: promoted,
      source_was_running: wasRunning,
      fleets,
      unreachable,
    };
    writeMigration(ctx.fleetHome, state);
    step("resume the Ships");
    const resumed: string[] = [];
    for (const u of using) {
      const r = await u.ep.call("resume");
      resumed.push(...((r.resumed as string[]) ?? []));
    }
    const result = {
      mode,
      from,
      to,
      switched: fleets.map((x) => x.name),
      unreachable,
      resumed,
      set_aside: promoted,
    };
    if (f.json) o.out(JSON.stringify(result));
    else {
      o.out(
        mode === "move"
          ? `StarFleet Command now runs in ${to}; ${from}'s copy is untouched and stopped. --undo goes back, --finish removes it.`
          : `a second StarFleet Command runs in ${to}; ${from}'s keeps running.`,
      );
      for (const u of unreachable)
        o.err(
          `fleet ${u.name} could not be reached (${u.reason}); set it with: fleetctl --fleet ${u.name} route use ${to}`,
        );
      if (resumed.length > 0)
        o.out(
          `resumed ${resumed.length} Ship${resumed.length === 1 ? "" : "s"}`,
        );
      if (promoted !== null)
        o.out(`the data folder already in ${to} was set aside at ${promoted}`);
    }
    return 0;
  } catch (e) {
    // Put everything back: the source keeps running, the Ships go on.
    if (destStarted) await dst.call("service-stop").catch(() => {});
    if (wasRunning && mode === "move")
      await src.call("service-start").catch(() => {});
    for (const fs of fleets) {
      const ep = everyone.get(fs.name);
      await ep
        ?.call("restore", {}, Buffer.from(JSON.stringify(fs.previous)))
        .catch(() => {});
    }
    await undoHold();
    throw e;
  }
}

async function undo(f: Flags, o: MigrateOptions, ctx: Ctx): Promise<number> {
  const s = readMigration(ctx.fleetHome);
  if (s === null || s.phase !== "switched")
    throw new MigrateError("there is no move to undo");
  if (s.mode === "copy")
    throw new MigrateError(
      "the last run was a copy; nothing was moved, so there is nothing to undo",
    );
  const src = await reach(ctx, s.from);
  const dst = await reach(ctx, s.to);
  const eps: { fs: FleetSwitch; ep: Endpoint }[] = [];
  for (const fs of s.fleets) {
    const ep = await ctx.endpoint(fs.name);
    if (ep === null)
      throw new MigrateError(
        `fleet ${fs.name} cannot be reached to switch it back`,
      );
    eps.push({ fs, ep });
  }
  for (const { ep } of eps) await ep.call("hold");
  await dst.call("service-stop");
  if (s.source_was_running) {
    const r = await src.call("service-start");
    if (r.running !== true) {
      for (const { ep } of eps) await ep.call("resume").catch(() => {});
      throw new MigrateError(
        `StarFleet Command did not answer in ${s.from} after it was started`,
      );
    }
  }
  for (const { fs, ep } of eps)
    await ep.call("restore", {}, Buffer.from(JSON.stringify(fs.previous)));
  for (const { ep } of eps) await ep.call("resume");
  writeMigration(ctx.fleetHome, { ...s, phase: "undone" });
  if (f.json)
    o.out(JSON.stringify({ undone: true, restored: s.from, stopped: s.to }));
  else {
    o.out(
      `StarFleet Command is back in ${s.from}; ${s.to} is stopped and its copy is left there`,
    );
    o.out(
      `anything StarFleet Command recorded in ${s.to} since the move is not in ${s.from}'s copy`,
    );
  }
  return 0;
}

async function ask(o: MigrateOptions, question: string): Promise<boolean> {
  if (o.confirm !== undefined) return o.confirm(question);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) =>
    rl.question(`${question} [y/N] `, (a) => {
      rl.close();
      resolve(/^y(es)?$/i.test(a.trim()));
    }),
  );
}

async function finish(f: Flags, o: MigrateOptions, ctx: Ctx): Promise<number> {
  const s = readMigration(ctx.fleetHome);
  if (s === null || s.phase !== "switched" || s.mode !== "move")
    throw new MigrateError("there is no finished move to remove the source of");
  const src = await reach(ctx, s.from);
  const ok =
    f.yes ||
    (await ask(
      o,
      `remove StarFleet Command's data folder in ${s.from} (${s.source_data_dir})? After this --undo no longer works`,
    ));
  if (!ok) {
    o.err("nothing removed");
    return 1;
  }
  await src.call("remove-data");
  writeMigration(ctx.fleetHome, { ...s, phase: "finished" });
  if (f.json)
    o.out(JSON.stringify({ finished: true, removed: s.source_data_dir }));
  else o.out(`removed the old data folder in ${s.from}`);
  return 0;
}
