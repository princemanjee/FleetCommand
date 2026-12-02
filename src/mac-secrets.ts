// The Mac's secret store (bug B20, task P10.SS1.SH1.T24). `Bun.secrets` keeps a value in the
// login keychain, which macOS opens only inside the owner's own screen session: FleetView's core,
// an SSH session and a call from another machine all get "User interaction is not allowed"
// (-25308), so a secret could be neither saved nor read there. On a Mac the values now live in
// FleetCommand's own keychain file, readable only by the owner's user, with an empty password that
// FleetCommand unlocks itself before each use, exactly as `src/mac-signing.ts` does for the
// signing key. It is not under ~/Library/Keychains, where a keychain stays closed to SSH even once
// unlocked. A value still in the login keychain is moved across the first time it is read from a
// session that can open the login keychain (`fleetctl secret migrate` does every one at once).
// The value never sits on a command line: it reaches `security` as hexadecimal on standard input,
// and nothing `security` prints is ever repeated in an error.
// Every outside effect goes through a runner tests replace.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  getSecret,
  removeSecret,
  type SecretKey,
} from "../spikes/secret-store/secret-store.ts";

export interface SecretRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
/** Runs a program from an argument list; `input` becomes its standard input. */
export type SecretRunner = (
  cmd: string,
  args: string[],
  input?: string,
) => SecretRunResult;

export const realSecretRunner: SecretRunner = (cmd, args, input) => {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 30_000,
    input: input ?? "",
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error) : ""),
  };
};

/** Where the values were before: the login keychain, through `Bun.secrets`. */
export interface LegacySecretStore {
  get(key: SecretKey): Promise<string | null>;
  remove(key: SecretKey): Promise<boolean>;
}

export const loginKeychainStore: LegacySecretStore = {
  get: (key) => getSecret(key),
  remove: (key) => removeSecret(key),
};

/** The keychain file that holds the fleet's secret values on a Mac. */
export function secretsKeychain(home: string = homedir()): string {
  return join(
    home,
    "Library",
    "Application Support",
    "FleetCommand",
    "secrets.keychain-db",
  );
}

/** `security` says 44 when the item is not in the keychain. */
const NOT_FOUND = 44;
/** The most bytes of a value kept in one keychain item. */
export const PART_BYTES = 1024;

function said(r: SecretRunResult): string {
  return (r.stderr || r.stdout).trim();
}

/**
 * Unlock the secrets keychain, making it first when it does not exist (empty password, no
 * auto-lock, owner-only file). Throws with the reason when neither works.
 */
export function openSecretsKeychain(
  keychain: string,
  run: SecretRunner = realSecretRunner,
): void {
  if (run("security", ["unlock-keychain", "-p", "", keychain]).status === 0)
    return;
  run("mkdir", ["-p", "-m", "700", dirname(keychain)]);
  const made = run("security", ["create-keychain", "-p", "", keychain]);
  if (made.status !== 0)
    throw new Error(
      `could not open or make the secrets keychain ${keychain}: ${said(made)}`,
    );
  run("security", ["set-keychain-settings", keychain]);
  // No password guards it, so only the owner may read it.
  run("chmod", ["600", keychain]);
  const opened = run("security", ["unlock-keychain", "-p", "", keychain]);
  if (opened.status !== 0)
    throw new Error(
      `made the secrets keychain ${keychain} but cannot unlock it: ${said(opened)}`,
    );
}

/**
 * The value in `security find-generic-password -g` output (it writes the password line to
 * stderr): `password: "text"` for plain text, `password: 0x<hex>  "..."` for anything else.
 * Undefined when there is no password line.
 */
export function parsePasswordLine(text: string): string | undefined {
  const hex = /^password: 0x([0-9A-Fa-f]*)/m.exec(text);
  if (hex !== null)
    return Buffer.from(hex[1] as string, "hex").toString("utf8");
  const plain = /^password: "(.*)"$/m.exec(text);
  if (plain !== null) return plain[1] as string;
  return /^password: $/m.test(text) ? "" : undefined;
}

export type MigrateOutcome = "present" | "moved" | "missing";

export interface MacSecretBackend {
  set(key: SecretKey, value: string): Promise<void>;
  get(key: SecretKey): Promise<string | null>;
  remove(key: SecretKey): Promise<boolean>;
  /**
   * Move one value from the login keychain into the secrets keychain: `present` when it is
   * already there, `moved` when it was brought across, `missing` when neither has it. Throws when
   * the login keychain will not give it to this session.
   */
  migrate(key: SecretKey): Promise<MigrateOutcome>;
}

export interface MacSecretOptions {
  keychain?: string;
  run?: SecretRunner;
  /** Where values were kept before; null turns the move off. */
  legacy?: LegacySecretStore | null;
}

/** The value store on a Mac: FleetCommand's own keychain file, through `security`. */
export function macSecretBackend(o: MacSecretOptions = {}): MacSecretBackend {
  const keychain = o.keychain ?? secretsKeychain();
  const run = o.run ?? realSecretRunner;
  const legacy = o.legacy === undefined ? loginKeychainStore : o.legacy;
  /** One item of the keychain: its text and how many parts the value was saved in. */
  function item1(
    key: SecretKey,
    account: string,
  ): { text: string; parts: number } | null {
    const r = run("security", [
      "find-generic-password",
      "-s",
      key.service,
      "-a",
      account,
      "-g",
      keychain,
    ]);
    if (r.status === NOT_FOUND) return null;
    // Nothing security said is repeated: its output could hold the value.
    if (r.status !== 0)
      throw new Error(
        `the secrets keychain ${keychain} would not give ${key.name} (security exit ${r.status})`,
      );
    const text = parsePasswordLine(r.stderr);
    if (text === undefined)
      throw new Error(
        `the secrets keychain ${keychain} gave no value for ${key.name}`,
      );
    const parts = /"icmt"<blob>="parts=(\d+)"/.exec(r.stdout);
    return { text, parts: parts === null ? 1 : Number(parts[1]) };
  }

  /** The account of one part of a value: the name itself, then `name#2`, `name#3`. */
  const part = (key: SecretKey, n: number): string =>
    n === 1 ? key.name : `${key.name}#${n}`;

  function own(key: SecretKey): string | null {
    openSecretsKeychain(keychain, run);
    const first = item1(key, key.name);
    if (first === null) return null;
    let value = first.text;
    for (let n = 2; n <= first.parts; n++) {
      const next = item1(key, part(key, n));
      if (next === null)
        throw new Error(
          `the secrets keychain ${keychain} holds only part of ${key.name}; save it again with fleetctl secret set ${key.name} -`,
        );
      value += next.text;
    }
    return value;
  }

  function drop(key: SecretKey, from: number, to: number): boolean {
    let any = false;
    for (let n = from; n <= to; n++) {
      const r = run("security", [
        "delete-generic-password",
        "-s",
        key.service,
        "-a",
        part(key, n),
        keychain,
      ]);
      if (r.status === 0) any = true;
      else if (r.status !== NOT_FOUND)
        throw new Error(
          `the secrets keychain ${keychain} would not remove ${key.name} (security exit ${r.status})`,
        );
    }
    return any;
  }

  function put(key: SecretKey, value: string): void {
    // `security -i` reads one command per line and splits it like a shell; a name or path that
    // could break out of its quotes is refused rather than escaped.
    for (const text of [key.service, key.name, keychain])
      if (/["\\\r\n]/.test(text))
        throw new Error(
          `cannot store under ${text}: it holds a quote, a backslash or a line break`,
        );
    openSecretsKeychain(keychain, run);
    const before = item1(key, key.name)?.parts ?? 0;
    // A line of `security -i` holds 4096 characters and the rest is read as another command
    // (proved on the Mac), so a long value is saved in parts, each well inside one line. The
    // first item's comment says how many there are. Characters are never split across parts.
    const chunks: string[] = [];
    let chunk = "";
    for (const ch of value) {
      if (Buffer.byteLength(chunk + ch, "utf8") > PART_BYTES) {
        chunks.push(chunk);
        chunk = "";
      }
      chunk += ch;
    }
    chunks.push(chunk);
    // The later parts first, so the first item never names parts that are not there yet.
    const lines: string[] = [];
    for (let n = chunks.length; n >= 1; n--)
      lines.push(
        `add-generic-password -U -s "${key.service}" -a "${part(key, n)}"${n === 1 ? ` -j "parts=${chunks.length}"` : ""} -X ${Buffer.from(chunks[n - 1] as string, "utf8").toString("hex")} "${keychain}"\n`,
      );
    run("security", ["-i"], lines.join(""));
    // `security -i` answers with the last command's status only and may repeat a command it
    // could not read, so its status and words are not used: the value is read back instead.
    let back: string | null = null;
    try {
      back = own(key);
    } catch {}
    if (back !== value) {
      try {
        drop(key, 1, Math.max(before, chunks.length));
      } catch {}
      throw new Error(
        `the secrets keychain ${keychain} did not keep ${key.name}: what it holds is not what was saved`,
      );
    }
    drop(key, chunks.length + 1, before);
  }

  async function migrate(key: SecretKey): Promise<MigrateOutcome> {
    if (own(key) !== null) return "present";
    if (legacy === null) return "missing";
    let old: string | null;
    try {
      old = await legacy.get(key);
    } catch (e) {
      throw new Error(
        `${key.name} is still in the login keychain, which is closed to this session (${e instanceof Error ? e.message : String(e)}); run fleetctl secret migrate in Terminal at the Mac, or save it again with fleetctl secret set ${key.name} -`,
      );
    }
    if (old === null) return "missing";
    put(key, old);
    // The old copy goes only once the new one reads back the same.
    if (own(key) === old) await legacy.remove(key).catch(() => false);
    return "moved";
  }

  return {
    async set(key, value) {
      put(key, value);
    },
    async get(key) {
      const value = own(key);
      if (value !== null) return value;
      return (await migrate(key)) === "moved" ? own(key) : null;
    },
    async remove(key) {
      openSecretsKeychain(keychain, run);
      const parts = item1(key, key.name)?.parts ?? 1;
      const gone = drop(key, 1, parts);
      // A copy left in the login keychain would come back on the next read; it goes too when
      // this session can reach it.
      const old =
        legacy === null ? false : await legacy.remove(key).catch(() => false);
      return gone || old;
    },
    migrate,
  };
}
