// The Linux secret store (gap G3, task P2.SS1.SH1.T30). `Bun.secrets` on Linux needs libsecret and a
// running Secret Service (a D-Bus session and a keyring such as GNOME Keyring or KWallet). A desktop
// has one; a headless Linux Sector (a server, a container, an SSH-only machine) usually has none,
// and every `fleetctl secret` failed there with `libsecret not available` or `Cannot spawn a message
// bus without a machine-id`. So the store is chosen once per process:
//
// - Where a Secret Service answers, the values stay in it, through `Bun.secrets`, as before.
// - Where none answers, they live in FleetCommand's own value file,
//   `$XDG_DATA_HOME/FleetCommand/secret-values.json` (default `~/.local/share/...`), in a folder of
//   mode 700 and a file of mode 600, like the Mac's own keychain file (bug B20): what guards a value
//   is the owner-only permission, as for an SSH private key. A value is kept base64-encoded, so a
//   search for the plain value finds nothing; that is not encryption.
// - `FLEETCTL_SECRET_STORE=file` or `=secret-service` forces one or the other.
//
// A value saved while no Secret Service answered is still read when one later does, and a save to
// the Secret Service takes the file's copy away, so one name never holds two values. Nothing here
// ever puts a value in an error, a log line or a command line.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  getSecret,
  removeSecret,
  type SecretKey,
  setSecret,
} from "../spikes/secret-store/secret-store.ts";

/** Which store a Linux machine keeps its values in. */
export type LinuxStoreKind = "secret-service" | "file";

/** The value store's three calls; the same shape as `SecretBackend` in ./secret-store.ts. */
export interface ValueStore {
  set(key: SecretKey, value: string): Promise<void>;
  get(key: SecretKey): Promise<string | null>;
  remove(key: SecretKey): Promise<boolean>;
}

/** `Bun.secrets`: the Secret Service, through libsecret. */
export const secretServiceStore: ValueStore = {
  set: (key, value) => setSecret(key, value),
  get: (key) => getSecret(key),
  remove: (key) => removeSecret(key),
};

/** The value file of a Linux machine. */
export function secretValuesFile(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const data =
    env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME.startsWith("/")
      ? env.XDG_DATA_HOME
      : join(home, ".local", "share");
  return join(data, "FleetCommand", "secret-values.json");
}

interface ValueFile {
  version: 1;
  /** `<service>/<name>` to the value in base64. */
  values: Record<string, string>;
}

const entry = (key: SecretKey): string => `${key.service}/${key.name}`;

/** Sleep without an event loop: the file store is synchronous, like the Mac's. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/**
 * FleetCommand's own value file: owner-only, written whole to a temporary file and renamed into
 * place, under a lock folder so two processes never lose each other's change.
 */
export function fileValueStore(file: string = secretValuesFile()): ValueStore {
  const dir = dirname(file);
  const lock = `${file}.lock`;

  function ensureDir(): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A folder made earlier by something else may be wider; only the owner may look in.
    if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
  }

  function read(): ValueFile {
    if (!existsSync(file)) return { version: 1, values: {} };
    if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // Nothing of the file's text is repeated: it holds values.
      throw new Error(`the secret value file ${file} cannot be read as JSON`);
    }
    const values = (parsed as { values?: unknown } | null)?.values;
    if (values === null || typeof values !== "object" || Array.isArray(values))
      throw new Error(`the secret value file ${file} is not in the known form`);
    return { version: 1, values: values as Record<string, string> };
  }

  function write(data: ValueFile): void {
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, {
        mode: 0o600,
      });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw new Error(
        `could not write the secret value file ${file}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  function locked<T>(change: () => T): T {
    ensureDir();
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        try {
          if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS)
            rmdirSync(lock);
        } catch {}
        if (Date.now() > until)
          throw new Error(
            `the secret value file ${file} is locked by another fleetctl (${lock})`,
          );
        pause(25);
      }
    }
    try {
      return change();
    } finally {
      try {
        rmdirSync(lock);
      } catch {}
    }
  }

  return {
    async set(key, value) {
      locked(() => {
        const data = read();
        data.values[entry(key)] = Buffer.from(value, "utf8").toString("base64");
        write(data);
      });
    },
    async get(key) {
      const coded = read().values[entry(key)];
      return typeof coded === "string"
        ? Buffer.from(coded, "base64").toString("utf8")
        : null;
    },
    async remove(key) {
      if (!existsSync(file)) return false;
      return locked(() => {
        const data = read();
        if (!(entry(key) in data.values)) return false;
        delete data.values[entry(key)];
        write(data);
        return true;
      });
    },
  };
}

/** A key no secret can have (`_` cannot start a secret name), asked for only to see if the store answers. */
const PROBE_KEY: SecretKey = { service: "fleetctl", name: "_probe" };
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Whether a Secret Service answers: one read of a key that is never set. Undefined when it does,
 * the reason when it does not (libsecret missing, no D-Bus session, no keyring, or no answer in
 * five seconds).
 */
export async function secretServiceProblem(
  store: ValueStore = secretServiceStore,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      store.get(PROBE_KEY),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${timeoutMs / 1000} s`)),
          timeoutMs,
        );
      }),
    ]);
    return undefined;
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)).split("\n")[0];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Which store is in use and why; what `fleetctl doctor` prints. */
export interface LinuxStoreChoice {
  kind: LinuxStoreKind;
  /** Why the file is used: the Secret Service's own words, or the setting that forced it. */
  reason?: string;
}

export interface LinuxSecretOptions {
  env?: Record<string, string | undefined>;
  /** The value file; defaults to `secretValuesFile(env)`. */
  file?: string;
  /** The Secret Service; tests pass a stand-in. */
  secretService?: ValueStore;
}

/** Decide the store: the setting first, then whether a Secret Service answers. */
export async function chooseLinuxStore(
  o: LinuxSecretOptions = {},
): Promise<LinuxStoreChoice> {
  const env = o.env ?? process.env;
  const forced = env.FLEETCTL_SECRET_STORE;
  if (forced === "file")
    return { kind: "file", reason: "FLEETCTL_SECRET_STORE=file" };
  if (forced === "secret-service") return { kind: "secret-service" };
  const problem = await secretServiceProblem(o.secretService);
  return problem === undefined
    ? { kind: "secret-service" }
    : { kind: "file", reason: `no Secret Service: ${problem}` };
}

/** One line naming the store in use, for `fleetctl doctor`. Never names a value. */
export function linuxStoreLine(choice: LinuxStoreChoice, file: string): string {
  return choice.kind === "secret-service"
    ? "secret store: ok, the Secret Service (libsecret)"
    : `secret store: ok, FleetCommand's value file ${file} (owner-only; ${choice.reason ?? "no Secret Service"})`;
}

/**
 * The value store on Linux. The choice is made at the first call and kept for the process, so a
 * command never saves to one store and reads from the other.
 */
export function linuxSecretBackend(o: LinuxSecretOptions = {}): ValueStore & {
  choice(): Promise<LinuxStoreChoice>;
} {
  const file = o.file ?? secretValuesFile(o.env);
  const ss = o.secretService ?? secretServiceStore;
  const own = fileValueStore(file);
  let chosen: Promise<LinuxStoreChoice> | undefined;
  const choice = (): Promise<LinuxStoreChoice> => {
    chosen ??= chooseLinuxStore({ ...o, secretService: ss });
    return chosen;
  };
  return {
    choice,
    async set(key, value) {
      if ((await choice()).kind === "file") return own.set(key, value);
      await ss.set(key, value);
      // The file's older copy would only confuse a later headless read.
      await own.remove(key).catch(() => false);
    },
    async get(key) {
      if ((await choice()).kind === "file") return own.get(key);
      // A value saved while no Secret Service answered is still found.
      return (await ss.get(key)) ?? (await own.get(key));
    },
    async remove(key) {
      const fromFile = await own.remove(key);
      if ((await choice()).kind === "file") return fromFile;
      const fromService = await ss.remove(key);
      return fromService || fromFile;
    },
  };
}
