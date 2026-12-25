// The Windows secret store for sessions with no credential vault (task P10.SS1.SH1.T65). Windows
// Credential Manager answers error 1312 ("a specified logon session does not exist") to a key-based
// ssh session, so a secret set on the ROG by another machine's replication failed. The values then go
// to a DPAPI-protected file in the fleet home instead: each value is encrypted for this Windows user
// (`ProtectedData`, CurrentUser scope, done by Windows PowerShell with the value on standard input),
// so the file holds no plain value and only this user on this machine can read it. A read looks in
// Credential Manager first and then in the file, so a value saved in either place is found.
// Standard library only.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  getSecret,
  removeSecret,
  type SecretKey,
  setSecret,
} from "../spikes/secret-store/secret-store.ts";
import { getFleetHome } from "./fleet-home.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const DPAPI_FILE = "secret-values.dpapi.json";

/** Encrypts or decrypts one string for the current Windows user; the text goes in on standard input. */
export type Dpapi = (
  mode: "protect" | "unprotect",
  text: string,
) => Promise<string>;

const SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "$mode = $env:FC_DPAPI_MODE",
  "$in = [Console]::In.ReadToEnd().Trim()",
  "if ($mode -eq 'protect') {",
  "  $b = [Text.Encoding]::UTF8.GetBytes($in)",
  "  [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))",
  "} else {",
  "  $b = [Convert]::FromBase64String($in)",
  "  [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))",
  "}",
].join("\n");

/** Windows PowerShell does the DPAPI call; the value never appears in its arguments. */
export const powershellDpapi: Dpapi = (mode, text) =>
  new Promise((resolve, reject) => {
    const p = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, FC_DPAPI_MODE: mode },
      },
    );
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.on("error", (e) =>
      reject(new Error(`could not run PowerShell: ${e.message}`)),
    );
    p.on("close", (code) =>
      // Nothing PowerShell printed is repeated: on failure it can hold the value.
      code === 0
        ? resolve(out.replace(/\r?\n$/, ""))
        : reject(new Error(`DPAPI ${mode} failed (PowerShell exit ${code})`)),
    );
    p.stdin.end(
      mode === "protect" ? Buffer.from(text, "utf8").toString("utf8") : text,
    );
  });

interface Store {
  set(key: SecretKey, value: string): Promise<void>;
  get(key: SecretKey): Promise<string | null>;
  remove(key: SecretKey): Promise<boolean>;
}

export interface WindowsSecretOptions {
  /** Credential Manager; tests pass a stand-in. */
  primary?: Store;
  dpapi?: Dpapi;
  /** The folder the protected file lives in (default: the fleet home, read at each call). */
  dir?: () => string;
}

export function windowsSecretBackend(o: WindowsSecretOptions = {}): Store {
  const primary: Store = o.primary ?? {
    set: (k, v) => setSecret(k, v),
    get: (k) => getSecret(k),
    remove: (k) => removeSecret(k),
  };
  const dpapi = o.dpapi ?? powershellDpapi;
  const file = () => join((o.dir ?? (() => getFleetHome()))(), DPAPI_FILE);
  const read = (): Record<string, string> => {
    if (!existsSync(file())) return {};
    try {
      const j = JSON.parse(readFileSync(file(), "utf8")) as {
        values?: Record<string, string>;
      };
      return j.values ?? {};
    } catch {
      throw new Error(`the protected value file ${file()} cannot be read`);
    }
  };
  const write = (values: Record<string, string>): void => {
    mkdirSync(join(file(), ".."), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    refuseRealWrite(tmp, "the real fleet home");
    writeFileSync(tmp, `${JSON.stringify({ version: 1, values }, null, 2)}\n`);
    renameSync(tmp, file());
  };
  return {
    async set(key, value) {
      try {
        await primary.set(key, value);
      } catch {
        // No credential vault in this session (error 1312 over key-based ssh): keep it protected in a file.
        const values = read();
        values[key.name] = await dpapi("protect", value);
        write(values);
        return;
      }
      // Saved in Credential Manager: an older protected copy would be stale.
      const values = read();
      if (key.name in values) {
        delete values[key.name];
        write(values);
      }
    },
    async get(key) {
      let v: string | null = null;
      try {
        v = await primary.get(key);
      } catch {}
      if (v !== null) return v;
      const p = read()[key.name];
      return p === undefined ? null : await dpapi("unprotect", p);
    },
    async remove(key) {
      let removed = false;
      try {
        removed = await primary.remove(key);
      } catch {}
      const values = read();
      if (key.name in values) {
        delete values[key.name];
        write(values);
        removed = true;
      }
      if (Object.keys(values).length === 0 && existsSync(file()))
        rmSync(file(), { force: true });
      return removed;
    },
  };
}
