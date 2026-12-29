// Secret store (plan task 72): a secret's value lives in the operating system's
// secret store. On Windows that is Windows Credential Manager, through `Bun.secrets`
// (`docs/spikes/secret-store.md`). On macOS it is FleetCommand's own keychain file,
// through `security` (`src/mac-secrets.ts`, bug B20): the login keychain `Bun.secrets`
// uses is closed to FleetView's core, to SSH and to calls from another machine. On Linux it is the
// Secret Service where one answers, otherwise FleetCommand's own owner-only value file
// (`src/linux-secrets.ts`, gap G3). Only the metadata — name, kind, owning agent and sharing — is written to
// the fleet home as `secrets.json`, never the value, so a search of the fleet home
// finds names but no value. Each secret is one entry in the OS store under the
// service `fleetctl`. Standard library only.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";
import { type FleetHomeOptions, getFleetHome } from "./fleet-home.ts";
import { readRoster } from "./fleet-roster.ts";
import { linuxSecretBackend } from "./linux-secrets.ts";
import { type MigrateOutcome, macSecretBackend } from "./mac-secrets.ts";
import { isReservedWindowsName, joinPath, type Platform } from "./paths.ts";
import { windowsSecretBackend } from "./windows-secrets.ts";
import { isInTempFolder, refuseRealWrite } from "./test-guard.ts";

/** The service the fleet's entries live under in the operating system's secret store. */
export const SECRET_SERVICE = "fleetctl";

/** The fleet home registry of secret metadata; the value is never written here. */
export const SECRETS_FILE = "secrets.json";

/** The fleet home file of removal marks and what each other machine held (names and times only). */
export const SECRETS_SYNC_FILE = "secrets-sync.json";

/** One record of what the fleet home knows about a secret. */
export interface SecretRecord {
  name: string;
  kind: string;
  /** The agent that owns the secret. */
  owned_by: string;
  /** The agents the secret is shared with. */
  shared_with: string[];
  /** The spacedocks the secret is shared with, by name: the roster is fleet-wide, so the agents alone cannot say it. */
  shared_spacedocks?: string[];
  created_at: string;
  /** When the value (with its kind and owning agent) was last set, in ms; replication keeps the newest. */
  set_ms?: number;
  /** When the sharing last changed, in ms; replication keeps the newest sharing. */
  shared_ms?: number;
}

export class SecretError extends Error {}

/**
 * The value store. The default is the operating system's own (Windows Credential
 * Manager on Windows, FleetCommand's keychain file on macOS, the Secret Service or
 * FleetCommand's value file on Linux); tests inject a fake so they never
 * write to the real one.
 */
export interface SecretBackend {
  set(key: SecretKey, value: string): Promise<void>;
  get(key: SecretKey): Promise<string | null>;
  /** Resolves true if an entry was removed, false if there was none. */
  remove(key: SecretKey): Promise<boolean>;
  /**
   * Bring one value across from where an earlier build kept it (the Mac's login keychain).
   * Absent where values never moved. Throws when the old place will not give the value.
   */
  migrate?(key: SecretKey): Promise<MigrateOutcome>;
}

/**
 * The value store of a platform. A Mac keeps its values in FleetCommand's own keychain file
 * (bug B20): the login keychain is closed to everything outside the owner's screen session.
 * Linux uses the Secret Service where one answers and FleetCommand's own value file where none
 * does, as on a headless Sector (gap G3).
 */
export function osSecretBackendFor(platform: Platform): SecretBackend {
  if (platform === "darwin")
    // A Mac's read moves a value out of the login keychain; a test fleet reads without moving.
    return guardSystemStore(macSecretBackend(), {
      reader: macSecretBackend({ legacy: null }),
    });
  return guardSystemStore(
    platform === "linux" ? linuxSecretBackend() : windowsSecretBackend(),
  );
}

// ---------------------------------------------------------------------------
// A test fleet and the system's store (task P30.SS2.SH1.T17). On 28 Dec 2026 the made-up password of a
// whole-app check reached the real store. So the store itself refuses, whoever calls it.

export const TEST_FLEET_REFUSAL =
  "this is a test fleet, so the machine's real password store is never written to, changed or removed from";

/** A fleet home in a temporary folder, or a whole-app check (FLEET_WINDOW_CHECK_SECRETS): not a real fleet. */
export function isTestFleet(
  homeDir: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    (env.FLEET_WINDOW_CHECK_SECRETS ?? "") !== "" || isInTempFolder(homeDir)
  );
}

interface SystemStore extends SecretBackend {
  /** Marks a system store; a stand-in put in its place (dev/window-check-preload.ts) has no mark. */
  system: true;
}

const isSystemStore = (b: SecretBackend): b is SystemStore =>
  (b as Partial<SystemStore>).system === true;

/** `inner` with every write, change, removal and move refused while the fleet is a test fleet. */
export function guardSystemStore(
  inner: SecretBackend,
  o: {
    /** The fleet home in use; default: the one the environment names. */
    home?: () => string;
    env?: Record<string, string | undefined>;
    /** What a test fleet reads through, where `inner`'s own read can write. */
    reader?: SecretBackend;
  } = {},
): SecretBackend {
  const testFleet = () =>
    isTestFleet((o.home ?? (() => getFleetHome()))(), o.env ?? process.env);
  const check = () => {
    if (testFleet()) throw new SecretError(TEST_FLEET_REFUSAL);
  };
  const guarded: SystemStore = {
    system: true,
    async set(key, value) {
      check();
      await inner.set(key, value);
    },
    get: async (key) => (testFleet() ? (o.reader ?? inner) : inner).get(key),
    async remove(key) {
      check();
      return await inner.remove(key);
    },
  };
  const migrate = inner.migrate?.bind(inner);
  if (migrate !== undefined)
    guarded.migrate = async (key) => {
      check();
      return await migrate(key);
    };
  return guarded;
}

/**
 * The store a command talks to. The system's store is also closed to a command whose own fleet home
 * (`fleetHome`, which the environment may not name) is a test fleet's.
 */
export function backendFor(o: SecretOptions, homeDir: string): SecretBackend {
  const b = o.backend ?? osSecretBackend;
  return isSystemStore(b) ? guardSystemStore(b, { home: () => homeDir }) : b;
}

/** The one that talks to this machine's operating system. */
export const osSecretBackend: SecretBackend = osSecretBackendFor(
  process.platform as Platform,
);

export interface SecretOptions extends FleetHomeOptions {
  /** The value store; defaults to the operating system's own. */
  backend?: SecretBackend;
  /** The clock, in ms (default: now); tests pass their own. */
  clock?: () => number;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function checkName(
  name: string,
  what: string,
  platform: Platform = process.platform as Platform,
): void {
  if (
    !NAME_RE.test(name) ||
    name.length > 64 ||
    isReservedWindowsName(name, platform)
  )
    throw new SecretError(
      `invalid ${what} "${name}": use letters, digits, "-", "_" and "." (up to 64 characters)`,
    );
}

/** The name is what the OS store and the fleet home key the secret by. */
export function checkSecretName(name: string, platform?: Platform): void {
  checkName(name, "secret name", platform);
}

/** The owning agent and the shared-with agents. */
export function checkAgentName(agent: string, platform?: Platform): void {
  checkName(agent, "agent name", platform);
}

/** What the secret is, for example `token`, `key` or `password`. */
export function checkKind(kind: string): void {
  checkName(kind, "kind");
}

/** The OS store key of a secret: one entry per secret under the fleet's service. */
export function secretKey(name: string): SecretKey {
  checkSecretName(name);
  return { service: SECRET_SERVICE, name };
}

// ---------------------------------------------------------------------------
// The fleet home registry of metadata

// The fleet home is a real folder on the running machine, so its paths are
// joined with the running platform; the simulated one only picks the default
// location convention in getFleetHome.
function homePath(homeDir: string, ...segments: string[]): string {
  return joinPath(
    { platform: process.platform as Platform },
    homeDir,
    ...segments,
  );
}

/** `<fleet home>/secrets.json`, native path. */
export function secretsFile(homeDir: string): string {
  return homePath(homeDir, SECRETS_FILE);
}

export function readSecretRegistry(homeDir: string): SecretRecord[] {
  const file = secretsFile(homeDir);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as SecretRecord[]) : [];
  } catch {
    return [];
  }
}

export function writeSecretRegistry(
  homeDir: string,
  records: SecretRecord[],
): void {
  mkdirSync(homeDir, { recursive: true });
  refuseRealWrite(secretsFile(homeDir), "the real fleet home");
  writeFileSync(secretsFile(homeDir), `${JSON.stringify(records, null, 2)}\n`);
}

/**
 * The names removed, with when (ms): a machine that was offline learns of a removal from this, and a
 * set made later than the removal brings the name back. Names and times only, never a value.
 */
export function readTombstones(homeDir: string): Record<string, number> {
  const file = homePath(homeDir, SECRETS_SYNC_FILE);
  if (!existsSync(file)) return {};
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as {
      removed?: Record<string, number>;
    };
    return j.removed && typeof j.removed === "object" ? j.removed : {};
  } catch {
    return {};
  }
}

/** The sync file as a whole, so a writer keeps what it does not change. */
export interface SecretsSyncFile {
  removed?: Record<string, number>;
  /** This machine's herdr-core id, so `secret list` never shows it as another machine. */
  self_id?: string;
  /** What each other machine (by its herdr-core id) held at the last exchange: name to the set time it had. */
  peers?: Record<
    string,
    { name: string; at_ms: number; names: Record<string, number> }
  >;
}

export function readSecretsSync(homeDir: string): SecretsSyncFile {
  const file = homePath(homeDir, SECRETS_SYNC_FILE);
  if (!existsSync(file)) return {};
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    return j && typeof j === "object" ? (j as SecretsSyncFile) : {};
  } catch {
    return {};
  }
}

export function writeSecretsSync(homeDir: string, f: SecretsSyncFile): void {
  mkdirSync(homeDir, { recursive: true });
  refuseRealWrite(homePath(homeDir, SECRETS_SYNC_FILE), "the real fleet home");
  writeFileSync(
    homePath(homeDir, SECRETS_SYNC_FILE),
    `${JSON.stringify(f, null, 2)}
`,
  );
}

/** When a record's value was last set; a record from before the clock counts from its creation. */
export function setMsOf(r: SecretRecord): number {
  return r.set_ms ?? (Date.parse(r.created_at) || 0);
}

// ---------------------------------------------------------------------------
// The store

/** Windows Credential Manager holds a blob of at most 2560 bytes. */
function valueLimit(platform: Platform): number | undefined {
  return platform === "win32" ? 2560 : undefined;
}

export interface StoreSecretOptions extends SecretOptions {
  /** What the secret is; defaults to `token`. */
  kind?: string;
  /** The agent that owns the secret; defaults to `fleet`. */
  agent?: string;
}

/**
 * Store a secret: the value goes to the operating system's secret store, the
 * metadata to the fleet home, and nothing writes the value in between. A name
 * that is already there gets its value replaced and its kind and owning agent
 * updated; its sharing is kept.
 */
export async function storeSecret(
  name: string,
  value: string,
  o: StoreSecretOptions = {},
): Promise<{ created: boolean }> {
  checkSecretName(name);
  const agent = o.agent ?? "fleet";
  checkAgentName(agent);
  const kind = o.kind ?? "token";
  checkKind(kind);
  if (value.trim() === "") throw new SecretError("the value is empty");
  const key = secretKey(name);
  const homeDir = getFleetHome(o);
  const records = readSecretRegistry(homeDir);
  const i = records.findIndex((r) => r.name === name);
  const nowMs = (o.clock ?? Date.now)();
  if (i === -1) {
    records.push({
      name,
      kind,
      owned_by: agent,
      shared_with: [],
      created_at: new Date(nowMs).toISOString(),
      set_ms: nowMs,
    });
  } else {
    const rec = records[i] as SecretRecord;
    rec.kind = kind;
    rec.owned_by = agent;
    rec.set_ms = nowMs;
  }
  const limit = valueLimit(o.platform ?? (process.platform as Platform));
  if (limit !== undefined && Buffer.byteLength(value, "utf8") > limit)
    throw new SecretError(
      `the value is longer than the OS store allows (${limit} bytes)`,
    );
  try {
    await backendFor(o, homeDir).set(key, value);
  } catch (e) {
    if (e instanceof SecretError) throw e;
    throw new SecretError(
      `the OS store refused the value: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  writeSecretRegistry(homeDir, records);
  const sync = readSecretsSync(homeDir);
  if (sync.removed?.[name] !== undefined) {
    delete sync.removed[name];
    writeSecretsSync(homeDir, sync);
  }
  return { created: i === -1 };
}

/**
 * Read a secret's value back from the operating system's secret store. The name
 * must be recorded in the fleet home first, so the value is never fetched for a
 * name the fleet does not know.
 */
export async function readSecret(
  name: string,
  o: SecretOptions = {},
): Promise<string> {
  checkSecretName(name);
  const rec = readSecretRegistry(getFleetHome(o)).find((r) => r.name === name);
  if (rec === undefined) throw new SecretError(`no secret ${name}`);
  let value: string | null;
  try {
    value = await backendFor(o, getFleetHome(o)).get(secretKey(name));
  } catch (e) {
    throw new SecretError(
      `the OS store would not give the value: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (value === null)
    throw new SecretError(
      `the value for ${name} is missing from the operating system's secret store`,
    );
  return value;
}

/** Every secret's metadata, in name order; the values stay in the store. */
export function listSecrets(o: SecretOptions = {}): SecretRecord[] {
  return readSecretRegistry(getFleetHome(o)).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

/**
 * Remove a secret: the value from the operating system's secret store and the
 * metadata from the fleet home. It also cleans up an orphan value whose metadata
 * is already gone. A name that is in neither is an error.
 */
export async function dropSecret(
  name: string,
  o: SecretOptions = {},
): Promise<void> {
  checkSecretName(name);
  const homeDir = getFleetHome(o);
  const backend = backendFor(o, homeDir);
  const records = readSecretRegistry(homeDir);
  const i = records.findIndex((r) => r.name === name);
  const removed = await backend.remove(secretKey(name));
  if (i === -1 && !removed) throw new SecretError(`no secret ${name}`);
  if (i !== -1) {
    records.splice(i, 1);
    writeSecretRegistry(homeDir, records);
  }
  // The removal is marked, so a machine that was offline is told of it and never brings the name back.
  const sync = readSecretsSync(homeDir);
  sync.removed = { ...sync.removed, [name]: (o.clock ?? Date.now)() };
  writeSecretsSync(homeDir, sync);
}

/** What `secret migrate` found for one secret. */
export interface MigrateLine {
  name: string;
  outcome: MigrateOutcome | "failed";
  /** Why it could not be moved; only with `failed`. */
  reason?: string;
}

/**
 * Bring every recorded secret's value across from where an earlier build kept it (on a Mac,
 * the login keychain). A value that cannot be read there is named with the reason; nothing of
 * any value is returned. Empty when this machine's store never moved.
 */
export async function migrateSecrets(
  o: SecretOptions = {},
): Promise<MigrateLine[] | undefined> {
  const backend = backendFor(o, getFleetHome(o));
  if (backend.migrate === undefined) return undefined;
  const lines: MigrateLine[] = [];
  for (const rec of listSecrets(o)) {
    try {
      lines.push({
        name: rec.name,
        outcome: await backend.migrate(secretKey(rec.name)),
      });
    } catch (e) {
      lines.push({
        name: rec.name,
        outcome: "failed",
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return lines;
}

/**
 * Record an agent in a secret's sharing. The secret must be in the fleet home.
 * A repeat changes nothing and reports that it did.
 */
export async function shareSecret(
  name: string,
  agent: string | undefined,
  o: SecretOptions & { spacedock?: string } = {},
): Promise<{ shared: boolean }> {
  checkSecretName(name);
  if (agent !== undefined) checkAgentName(agent);
  if (agent === undefined && o.spacedock === undefined)
    throw new SecretError("share needs --with <agent> or --spacedock <name>");
  const homeDir = getFleetHome(o);
  const records = readSecretRegistry(homeDir);
  const i = records.findIndex((r) => r.name === name);
  if (i === -1) throw new SecretError(`no secret ${name}`);
  const rec = records[i] as SecretRecord;
  let changed = false;
  if (agent !== undefined && !rec.shared_with.includes(agent)) {
    rec.shared_with.push(agent);
    changed = true;
  }
  if (o.spacedock !== undefined) {
    const sds = rec.shared_spacedocks ?? [];
    if (!sds.includes(o.spacedock)) {
      rec.shared_spacedocks = [...sds, o.spacedock];
      changed = true;
    }
  }
  if (changed) {
    rec.shared_ms = (o.clock ?? Date.now)();
    writeSecretRegistry(homeDir, records);
  }
  return { shared: changed };
}

/**
 * Take an agent out of a secret's sharing. The secret must be in the fleet home.
 * An agent it was not shared with changes nothing and reports that it did.
 */
export async function unshareSecret(
  name: string,
  agent: string | undefined,
  o: SecretOptions & { spacedock?: string } = {},
): Promise<{ unshared: boolean }> {
  checkSecretName(name);
  if (agent !== undefined) checkAgentName(agent);
  if (agent === undefined && o.spacedock === undefined)
    throw new SecretError("unshare needs --with <agent> or --spacedock <name>");
  const homeDir = getFleetHome(o);
  const records = readSecretRegistry(homeDir);
  const rec = records.find((r) => r.name === name);
  if (!rec) throw new SecretError(`no secret ${name}`);
  let changed = false;
  if (agent !== undefined && rec.shared_with.includes(agent)) {
    rec.shared_with = rec.shared_with.filter((x) => x !== agent);
    changed = true;
  }
  if (
    o.spacedock !== undefined &&
    (rec.shared_spacedocks ?? []).includes(o.spacedock)
  ) {
    rec.shared_spacedocks = (rec.shared_spacedocks ?? []).filter(
      (x) => x !== o.spacedock,
    );
    changed = true;
    // The roster is fleet-wide: when the last spacedock a secret was shared with lets go, so do the agents
    // that sharing gave it to (an agent shared with by hand, before spacedocks were recorded, is not named
    // by a spacedock and is only taken out with --with).
    if (rec.shared_spacedocks.length === 0 && agent === undefined)
      rec.shared_with = [];
  }
  if (changed) {
    rec.shared_ms = (o.clock ?? Date.now)();
    writeSecretRegistry(homeDir, records);
  }
  return { unshared: changed };
}

// ---------------------------------------------------------------------------
// Sync state, per machine

/** How one secret stands on one other machine: it holds this very value, or it does not yet. */
export type SyncState = "synced" | "pending";

export interface SyncView {
  /** The other machines of the fleet, by name. */
  machines: string[];
  /** Each secret's state on each machine. */
  states: Record<string, Record<string, SyncState>>;
}

/**
 * Where each secret stands on every other machine, from the roster and what each machine held at
 * the last exchange with it. A machine not yet reached, or offline, is `pending` for every secret:
 * it takes them at the next reconcile. Empty when the fleet has no other machine.
 */
export function syncView(
  records: SecretRecord[],
  o: { fleetHome?: string; homeDir: string; hostName?: string },
): SyncView {
  const sync = readSecretsSync(o.homeDir);
  const me = (o.hostName ?? hostname()).toLowerCase();
  const others = new Map<string, string>();
  try {
    for (const m of readRoster(o.fleetHome).members)
      if (!m.removed && m.id !== sync.self_id && m.name.toLowerCase() !== me)
        others.set(m.id, m.name);
  } catch {}
  for (const [id, p] of Object.entries(sync.peers ?? {}))
    if (id !== sync.self_id && !others.has(id)) others.set(id, p.name);
  const ids = [...others.keys()].sort((a, b) =>
    (others.get(a) as string).localeCompare(others.get(b) as string),
  );
  const states: SyncView["states"] = {};
  for (const r of records) {
    const row: Record<string, SyncState> = {};
    for (const id of ids)
      row[others.get(id) as string] =
        sync.peers?.[id]?.names[r.name] === setMsOf(r) ? "synced" : "pending";
    states[r.name] = row;
  }
  return { machines: ids.map((i) => others.get(i) as string), states };
}

/** The names the fleet home lists whose value is not in this machine's secret store. */
export async function namesWithoutValue(
  o: SecretOptions = {},
): Promise<string[]> {
  const backend = backendFor(o, getFleetHome(o));
  const missing: string[] = [];
  for (const r of listSecrets(o)) {
    try {
      if ((await backend.get(secretKey(r.name))) === null) missing.push(r.name);
    } catch {
      missing.push(r.name);
    }
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Command line

export const SECRET_USAGE = [
  "Usage: fleetctl secret set <name> <value|-|--value-file <path>> [--kind <kind>] [--agent <agent>]  (- reads standard input; --value-file reads the file and deletes it)",
  "       fleetctl secret get <name>",
  "       fleetctl secret list [--json]",
  "       fleetctl secret remove <name>",
  "       fleetctl secret share <name> [--with <agent>] [--spacedock <name>]",
  "       fleetctl secret unshare <name> [--with <agent>] [--spacedock <name>]",
  "       fleetctl secret migrate  (on a Mac: move values an earlier build left in the login keychain)",
  "       fleetctl secret sync [--json]  (reconcile the store with every connected machine now)",
  "       fleetctl secret pull <name> [--from <machine>]  (fetch a missing value from a machine that has it)",
  "       fleetctl secret merge --json  (what another machine's sync runs here; reads a store on standard input)",
  "       fleetctl secret request <name> [--env <VAR>]  (from a Berth: ask the owner for a secret; they answer on a FleetView card)",
  "       fleetctl secret requests [--json]",
  "       fleetctl secret answer <id> <--use <stored name>|--value-file <path>|->",
];

export interface SecretCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
  /** The value store the command talks to; defaults to the OS's own. */
  backend?: SecretBackend;
  /** Reads standard input for `secret set <name> -`; defaults to the process's own. */
  stdin?: () => Promise<string>;
  /** The fleet home (default: the fleet home the environment names). */
  fleetHome?: string;
  /** The clock, in ms; tests pass their own. */
  now?: () => number;
  /** The folder `secret request` runs from (default: the process's). */
  cwd?: string;
}

async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

interface ParsedSecretArgs {
  positional: string[];
  kind?: string;
  agent?: string;
  withAgent?: string;
  spacedock?: string;
  valueFile?: string;
  json: boolean;
}

function parseSecretArgs(rest: string[]): ParsedSecretArgs {
  const parsed: ParsedSecretArgs = { positional: [], json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--kind") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SecretError("--kind needs a value");
      parsed.kind = v;
    } else if (a.startsWith("--kind=")) parsed.kind = a.slice(7);
    else if (a === "--agent") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SecretError("--agent needs a value");
      parsed.agent = v;
    } else if (a.startsWith("--agent=")) parsed.agent = a.slice(8);
    else if (a === "--with") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SecretError("--with needs a value");
      parsed.withAgent = v;
    } else if (a.startsWith("--with=")) parsed.withAgent = a.slice(7);
    else if (a === "--spacedock") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SecretError("--spacedock needs a name");
      parsed.spacedock = v;
    } else if (a.startsWith("--spacedock=")) parsed.spacedock = a.slice(12);
    else if (a === "--value-file") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SecretError("--value-file needs a path");
      parsed.valueFile = v;
    } else if (a.startsWith("--value-file=")) parsed.valueFile = a.slice(13);
    else if (a === "--json") parsed.json = true;
    else if (a.startsWith("--")) throw new SecretError(`unknown option ${a}`);
    else parsed.positional.push(a);
  }
  return parsed;
}

/** Run one `secret` command; returns the exit code. */
export async function runSecretCommand(
  args: string[],
  o: SecretCommandOptions,
): Promise<number> {
  const verb = args[0];
  const usageIndex =
    verb === "set"
      ? 0
      : verb === "get"
        ? 1
        : verb === "list" || verb === "ls"
          ? 2
          : verb === "remove"
            ? 3
            : verb === "share"
              ? 4
              : verb === "unshare"
                ? 5
                : verb === "migrate"
                  ? 6
                  : -1;
  if (usageIndex === -1) {
    for (const l of SECRET_USAGE) o.err(l);
    return 1;
  }
  try {
    const parsed = parseSecretArgs(args.slice(1));
    const opts: SecretOptions = {
      platform: o.platform,
      home: o.home,
      backend: o.backend,
      fleetHome: o.fleetHome,
      clock: o.now,
    };
    if (parsed.json && verb !== "list") {
      o.err(SECRET_USAGE[usageIndex] as string);
      return 1;
    }
    if (verb === "set") {
      if (parsed.positional.length !== (parsed.valueFile ? 1 : 2))
        throw new SecretError(SECRET_USAGE[0] as string);
      const name = parsed.positional[0] as string;
      let value: string;
      if (parsed.valueFile) {
        // A caller with no standard input (the screens) hands the value over in a file it made; it is read
        // and deleted at once, so the value never sits on a command line or stays on disk.
        const file = parsed.valueFile;
        try {
          value = readFileSync(file, "utf8").replace(/\r?\n$/, "");
        } catch {
          throw new SecretError(`cannot read --value-file ${file}`);
        } finally {
          try {
            rmSync(file, { force: true });
          } catch {}
        }
      } else {
        value = parsed.positional[1] as string;
        // "-" takes the value from standard input, so it never sits on a command line.
        if (value === "-")
          value = (await (o.stdin ?? readProcessStdin)()).replace(/\r?\n$/, "");
      }
      await storeSecret(name, value, {
        ...opts,
        kind: parsed.kind,
        agent: parsed.agent,
      });
      o.out(`set ${name}`);
      return 0;
    }
    if (verb === "get") {
      if (parsed.positional.length !== 1)
        throw new SecretError(SECRET_USAGE[1] as string);
      const name = parsed.positional[0] as string;
      o.out(await readSecret(name, opts));
      return 0;
    }
    if (verb === "list" || verb === "ls") {
      const records = listSecrets(opts);
      const view = syncView(records, {
        fleetHome: o.fleetHome,
        homeDir: getFleetHome(opts),
      });
      if (parsed.json) {
        o.out(
          JSON.stringify(
            view.machines.length === 0
              ? records
              : records.map((r) => ({ ...r, sync: view.states[r.name] })),
            null,
            2,
          ),
        );
      } else if (records.length === 0) {
        o.out("no secrets");
      } else {
        for (const r of records) {
          const shared =
            r.shared_with.length === 0
              ? ""
              : `  shared: ${r.shared_with.join(", ")}`;
          const sync =
            view.machines.length === 0
              ? ""
              : `  sync: ${view.machines
                  .map(
                    (m) =>
                      `${m} ${view.states[r.name]?.[m] === "synced" ? "ok" : "pending"}`,
                  )
                  .join(", ")}`;
          o.out(
            `${r.name.padEnd(20)} ${r.kind.padEnd(10)} ${r.owned_by}${shared}${sync}`,
          );
        }
      }
      return 0;
    }
    if (verb === "migrate") {
      if (parsed.positional.length !== 0)
        throw new SecretError(SECRET_USAGE[6] as string);
      const lines = await migrateSecrets(opts);
      if (lines === undefined) {
        o.out(
          "nothing to move: this machine's secret store never changed place",
        );
        return 0;
      }
      if (lines.length === 0) o.out("no secrets");
      const WORDS = {
        present: "already in FleetCommand's keychain",
        moved: "moved from the login keychain",
        missing: "in neither keychain; save it again with fleetctl secret set",
      } as const;
      for (const l of lines)
        if (l.outcome === "failed")
          o.err(`${l.name}: not moved: ${l.reason ?? ""}`);
        else o.out(`${l.name}: ${WORDS[l.outcome]}`);
      return lines.some(
        (l) => l.outcome === "failed" || l.outcome === "missing",
      )
        ? 1
        : 0;
    }
    if (verb === "remove") {
      if (parsed.positional.length !== 1)
        throw new SecretError(SECRET_USAGE[3] as string);
      const name = parsed.positional[0] as string;
      await dropSecret(name, opts);
      o.out(`removed ${name}`);
      return 0;
    }
    if (
      parsed.positional.length !== 1 ||
      (parsed.withAgent === undefined && parsed.spacedock === undefined)
    )
      throw new SecretError(SECRET_USAGE[usageIndex] as string);
    const name = parsed.positional[0] as string;
    const agent = parsed.withAgent;
    const who = [agent, parsed.spacedock && `spacedock ${parsed.spacedock}`]
      .filter(Boolean)
      .join(" and ");
    const scoped = { ...opts, spacedock: parsed.spacedock };
    if (verb === "unshare") {
      const u = await unshareSecret(name, agent, scoped);
      o.out(
        u.unshared
          ? `unshared ${name} from ${who}`
          : `${name} was not shared with ${who}`,
      );
      return 0;
    }
    const r = await shareSecret(name, agent, scoped);
    o.out(
      r.shared
        ? `shared ${name} with ${who}`
        : `already shared ${name} with ${who}`,
    );
    return 0;
  } catch (e) {
    if (e instanceof SecretError) {
      o.err(`fleetctl secret ${verb}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
