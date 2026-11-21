// Secret store (plan task 72): a secret's value lives in the operating system's
// secret store — Windows Credential Manager on Windows, the Keychain on macOS —
// through `Bun.secrets`, the one mechanism the spike chose
// (`docs/spikes/secret-store.md`), so the whole thing stays behind the one Bun-only
// module. Only the metadata — name, kind, owning agent and sharing — is written to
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
import { getFleetHome, type FleetHomeOptions } from "./fleet-home.ts";
import { isReservedWindowsName, joinPath, type Platform } from "./paths.ts";
import {
  getSecret,
  removeSecret,
  setSecret,
  type SecretKey,
} from "../spikes/secret-store/secret-store.ts";

/** The service the fleet's entries live under in the operating system's secret store. */
export const SECRET_SERVICE = "fleetctl";

/** The fleet home registry of secret metadata; the value is never written here. */
export const SECRETS_FILE = "secrets.json";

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
}

export class SecretError extends Error {}

/**
 * The value store. The default is the operating system's own (Windows Credential
 * Manager on Windows, the Keychain on macOS); tests inject a fake so they never
 * write to the real one.
 */
export interface SecretBackend {
  set(key: SecretKey, value: string): Promise<void>;
  get(key: SecretKey): Promise<string | null>;
  /** Resolves true if an entry was removed, false if there was none. */
  remove(key: SecretKey): Promise<boolean>;
}

/** The one that talks to the operating system, through the spike's module. */
export const osSecretBackend: SecretBackend = {
  set: (key, value) => setSecret(key, value),
  get: (key) => getSecret(key),
  remove: (key) => removeSecret(key),
};

export interface SecretOptions extends FleetHomeOptions {
  /** The value store; defaults to the operating system's own. */
  backend?: SecretBackend;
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

function writeSecretRegistry(homeDir: string, records: SecretRecord[]): void {
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(secretsFile(homeDir), `${JSON.stringify(records, null, 2)}\n`);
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
  if (i === -1) {
    records.push({
      name,
      kind,
      owned_by: agent,
      shared_with: [],
      created_at: new Date().toISOString(),
    });
  } else {
    const rec = records[i] as SecretRecord;
    rec.kind = kind;
    rec.owned_by = agent;
  }
  const limit = valueLimit(o.platform ?? (process.platform as Platform));
  if (limit !== undefined && Buffer.byteLength(value, "utf8") > limit)
    throw new SecretError(
      `the value is longer than the OS store allows (${limit} bytes)`,
    );
  try {
    await (o.backend ?? osSecretBackend).set(key, value);
  } catch (e) {
    throw new SecretError(
      `the OS store refused the value: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  writeSecretRegistry(homeDir, records);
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
  const value = await (o.backend ?? osSecretBackend).get(secretKey(name));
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
  const backend = o.backend ?? osSecretBackend;
  const homeDir = getFleetHome(o);
  const records = readSecretRegistry(homeDir);
  const i = records.findIndex((r) => r.name === name);
  const removed = await backend.remove(secretKey(name));
  if (i === -1 && !removed) throw new SecretError(`no secret ${name}`);
  if (i !== -1) {
    records.splice(i, 1);
    writeSecretRegistry(homeDir, records);
  }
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
  if (changed) writeSecretRegistry(homeDir, records);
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
  if (changed) writeSecretRegistry(homeDir, records);
  return { unshared: changed };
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
      if (parsed.json) {
        o.out(JSON.stringify(records, null, 2));
      } else if (records.length === 0) {
        o.out("no secrets");
      } else {
        for (const r of records) {
          const shared =
            r.shared_with.length === 0
              ? ""
              : `  shared: ${r.shared_with.join(", ")}`;
          o.out(
            `${r.name.padEnd(20)} ${r.kind.padEnd(10)} ${r.owned_by}${shared}`,
          );
        }
      }
      return 0;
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
