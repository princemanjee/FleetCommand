// Where the owner's Antigravity sign-in is, read from his own store (task P10.SS1.SH1.T229).
//
// The owner signs in by running `agy` himself. agy keeps that sign-in in the system store: the macOS
// login Keychain and Windows Credential Manager, both under the name `gemini` / `antigravity` (read
// on the Mac, the PC and the ROG on 21 Dec 2026). Workers use that same sign-in. This check never
// starts agy, never reads the secret (only whether the entry is there), and never calls a machine
// signed out on the worker file (`~/.gemini/antigravity-cli/antigravity-oauth-token-unified`) alone:
// that file exists only in agy's file mode, which FleetCommand no longer forces.
//
//   signed-in    the entry is there and a worker here can read it
//   signed-out   the store answered that there is no entry
//   unreachable  the entry is there but no worker here can read it (a Mac with nobody at its desktop)
//   unknown      the store could not be read from here (a Windows ssh logon); not a sign-out
// Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type AgyStoreState =
  | "signed-in"
  | "signed-out"
  | "unreachable"
  | "unknown";

export interface AgyStoreCheck {
  state: AgyStoreState;
  /** True when a process in this very session reads the store (no hop to the desktop session). */
  direct: boolean;
  /** One line: what the store answered. */
  detail: string;
  /** The store, in words. */
  store: string;
}

export interface StoreDeps {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  env: Record<string, string | undefined>;
  exists: (path: string) => boolean;
  /** Runs a system tool with no standard input; status null when it could not run. */
  run: (argv: string[]) => { status: number | null; out: string };
}

/** The name agy gives its entry in the system store. */
export const AGY_STORE_SERVICE = "gemini";
export const AGY_STORE_ACCOUNT = "antigravity";

/** The macOS answer for an item that is not there (errSecItemNotFound, as `security` exits). */
const MAC_NOT_FOUND = 44;

function runTool(argv: string[]): { status: number | null; out: string } {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    windowsHide: true,
  });
  return {
    status: r.error ? null : r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
}

export function defaultStoreDeps(): StoreDeps {
  return {
    platform: process.platform,
    home: process.env.HOME ?? process.env.USERPROFILE ?? homedir(),
    uid: process.getuid?.() ?? -1,
    env: process.env,
    exists: existsSync,
    run: runTool,
  };
}

/** The login Keychain's file. */
export function loginKeychain(home: string): string {
  return join(home, "Library", "Keychains", "login.keychain-db");
}

/** True when a process in this session can use the login Keychain (it answers 36 where it may not). */
export function keychainReadableHere(
  d: StoreDeps = defaultStoreDeps(),
): boolean {
  return (
    d.run(["security", "show-keychain-info", loginKeychain(d.home)]).status ===
    0
  );
}

/** True when the owner is logged in at the Mac's desktop: his launchd GUI domain is there. */
export function desktopSessionHere(d: StoreDeps = defaultStoreDeps()): boolean {
  return d.run(["launchctl", "print", `gui/${d.uid}`]).status === 0;
}

function mac(d: StoreDeps): AgyStoreCheck {
  const store = "the login Keychain";
  const item = d.run([
    "security",
    "find-generic-password",
    "-s",
    AGY_STORE_SERVICE,
    "-a",
    AGY_STORE_ACCOUNT,
  ]);
  if (item.status === MAC_NOT_FOUND)
    return {
      state: "signed-out",
      direct: false,
      store,
      detail: `no Antigravity sign-in (${AGY_STORE_SERVICE}/${AGY_STORE_ACCOUNT}) in ${store}`,
    };
  if (item.status !== 0)
    return {
      state: "unknown",
      direct: false,
      store,
      detail: `${store} did not answer (security exited ${item.status ?? "without starting"})`,
    };
  if (keychainReadableHere(d))
    return {
      state: "signed-in",
      direct: true,
      store,
      detail: `the owner's sign-in is in ${store}`,
    };
  if (desktopSessionHere(d))
    return {
      state: "signed-in",
      direct: false,
      store,
      detail: `the owner's sign-in is in ${store}; workers read it through his desktop session`,
    };
  return {
    state: "unreachable",
    direct: false,
    store,
    detail: `the owner's sign-in is in ${store}, but this session cannot read it (error 36) and nobody is logged in at the Mac's desktop`,
  };
}

function windows(d: StoreDeps): AgyStoreCheck {
  const store = "Windows Credential Manager";
  const list = d.run(["cmdkey", "/list"]);
  const target =
    `target=${AGY_STORE_SERVICE}:${AGY_STORE_ACCOUNT}`.toLowerCase();
  if (list.status === 0 && list.out.toLowerCase().includes(target))
    return {
      state: "signed-in",
      direct: true,
      store,
      detail: `the owner's sign-in is in ${store}`,
    };
  // An ssh logon with a key has no access to the owner's vault: it lists nothing. Not a sign-out.
  const ssh = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].some(
    (v) => (d.env[v] ?? "") !== "",
  );
  if (list.status !== 0 || ssh)
    return {
      state: "unknown",
      direct: false,
      store,
      detail:
        list.status !== 0
          ? `${store} did not answer (cmdkey exited ${list.status ?? "without starting"})`
          : `${store} cannot be read from an ssh logon; workers run in the owner's session`,
    };
  return {
    state: "signed-out",
    direct: false,
    store,
    detail: `no Antigravity sign-in (${AGY_STORE_SERVICE}:${AGY_STORE_ACCOUNT}) in ${store}`,
  };
}

function other(d: StoreDeps): AgyStoreCheck {
  const file = join(
    d.home,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token-unified",
  );
  return d.exists(file)
    ? {
        state: "signed-in",
        direct: true,
        store: "agy's file store",
        detail: `the sign-in file is at ${file}`,
      }
    : {
        state: "unknown",
        direct: false,
        store: "the system's secret store",
        detail:
          "no sign-in file; agy may keep it in the system's secret store, which is not read here",
      };
}

/** Reads where the owner's Antigravity sign-in is on this machine. Never starts agy. */
export function checkAgyStore(
  d: StoreDeps = defaultStoreDeps(),
): AgyStoreCheck {
  if (d.platform === "darwin") return mac(d);
  if (d.platform === "win32") return windows(d);
  return other(d);
}
