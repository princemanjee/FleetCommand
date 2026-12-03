// A private herdr-core for tests that must change state (plan task 30). It
// starts a core under its own unique HC_SESSION with its own state folder, so it
// never touches the core in use (the default session): the session name is never
// `default`, the state folder is a fresh temporary one, and the HC_* variables
// that would point a child at the caller's own core (HC_SOCKET,
// HC_TERMINAL_SOCKET, HC_TERMINAL_ID, HC_SCOPE) are removed. The state folder is
// `%LOCALAPPDATA%` on Windows and `XDG_STATE_HOME` elsewhere, and on macOS it is
// made under /tmp so the socket path stays below the 104-byte limit.
// `findHc()` is undefined where there is no `hc` program: tests skip then.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectHc, type HcStreamSession } from "../src/herdr/transport.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";

const platform = process.platform as Platform;

/** The `hc` program on PATH, or undefined when there is none. */
export function findHc(): string | undefined {
  return resolveProgram("hc", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
}

export interface PrivateCore {
  /** The session name, never "default". */
  session: string;
  /** The environment that points `hc` and the client at this core only. */
  env: Record<string, string | undefined>;
  /** The state folder, under the temporary base. */
  stateRoot: string;
  /** A connection to this core; `timeoutMs` bounds each request. */
  connect(timeoutMs?: number): Promise<HcStreamSession>;
  /**
   * Stop this core and start it again on the same state folder, as a restart of the
   * machine's core would: its terminals come back as finished records with their labels.
   * Open sessions to it are dead afterwards; connect again.
   */
  restart(): void;
  /** Stop the core and delete its folder. Safe to call twice. */
  stop(): void;
}

let counter = 0;

/**
 * Start a core in a private session; throws when it cannot be started.
 * `extraEnv` is set in the core's environment, as a login profile would set it.
 */
export function startPrivateCore(
  hc: string,
  extraEnv: Record<string, string> = {},
): PrivateCore {
  // /tmp on macOS and Linux: the system temp folder there can be too long for a socket path.
  const parent = platform === "win32" ? tmpdir() : "/tmp";
  const stateRoot = mkdtempSync(join(parent, "fc-"));
  const session = `fc${process.pid.toString(36)}${(++counter).toString(36)}`;
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of [
    "HC_SOCKET",
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
  ])
    delete env[name];
  Object.assign(env, extraEnv);
  env.HC_SESSION = session;
  if (platform === "win32") env.LOCALAPPDATA = stateRoot;
  else env.XDG_STATE_HOME = stateRoot;

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    spawnSync(hc, ["server", "stop"], {
      env,
      windowsHide: true,
      timeout: 30_000,
    });
    try {
      rmSync(stateRoot, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // a stopping core may still hold a file for a moment; the folder is temporary
    }
  };

  const started = spawnSync(hc, ["server", "start"], {
    env,
    windowsHide: true,
    timeout: 60_000,
    encoding: "utf8",
  });
  if (started.status !== 0) {
    stop();
    throw new Error(
      `cannot start a private core in session ${session}: ${started.stderr || started.stdout || started.error}`,
    );
  }
  // The state must be in the folder made here, or this is not a private core.
  if (!existsSync(join(stateRoot, "herdr-core", session))) {
    stop();
    throw new Error(
      `the private core in session ${session} did not keep its state under ${stateRoot}`,
    );
  }
  const restart = (): void => {
    const run = (verb: string) =>
      spawnSync(hc, ["server", verb], {
        env,
        windowsHide: true,
        timeout: 60_000,
        encoding: "utf8",
      });
    const down = run("stop");
    if (down.status !== 0)
      throw new Error(
        `cannot stop the private core ${session}: ${down.stderr}`,
      );
    const up = run("start");
    if (up.status !== 0)
      throw new Error(
        `cannot restart the private core ${session}: ${up.stderr}`,
      );
  };
  return {
    session,
    env,
    stateRoot,
    connect: (timeoutMs = 60_000) => connectHc({ env, timeoutMs }),
    restart,
    stop,
  };
}
