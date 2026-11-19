// Where one herdr-core listens (plan task 29), worked out without calling hc
// (docs/spikes/hc-rpc.md). The session name comes from HC_SESSION ("default"
// when unset). On macOS and Linux the socket is
// `<state>/herdr-core/<session>/<session>.sock`, state being XDG_STATE_HOME or
// `~/.local/state`; on Windows it is the named pipe
// `\\.\pipe\herdr-core-<user>-<session>.sock`. HC_SOCKET names the endpoint
// outright; inside a core's own terminal, HC_TERMINAL_SOCKET does when no
// session is named. Standard library only.
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { Platform } from "../paths.ts";

export interface EndpointOptions {
  env?: Record<string, string | undefined>;
  platform?: Platform;
  home?: string;
  /** The account name used in the Windows pipe name. Default: the current user. */
  user?: string;
}

export interface HcEndpoint {
  session: string;
  /** The socket path or pipe name to connect to. */
  path: string;
  /** Environment that points an `hc` child at this same session. */
  env: Record<string, string>;
}

function nonEmpty(v: string | undefined): string | undefined {
  return v === undefined || v === "" ? undefined : v;
}

export function resolveEndpoint(opts: EndpointOptions = {}): HcEndpoint {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? (process.platform as Platform);
  const named = nonEmpty(env.HC_SESSION);
  const session = named ?? "default";
  const childEnv: Record<string, string> = {};
  if (named !== undefined) childEnv.HC_SESSION = named;

  const socket = nonEmpty(env.HC_SOCKET);
  if (socket !== undefined) {
    childEnv.HC_SOCKET = socket;
    return { session, path: socket, env: childEnv };
  }
  const terminalSocket = nonEmpty(env.HC_TERMINAL_SOCKET);
  if (named === undefined && terminalSocket !== undefined)
    return { session, path: terminalSocket, env: childEnv };

  if (platform === "win32") {
    const user = opts.user ?? userInfo().username;
    return {
      session,
      path: `\\\\.\\pipe\\herdr-core-${user}-${session}.sock`,
      env: childEnv,
    };
  }
  const state =
    nonEmpty(env.XDG_STATE_HOME) ??
    join(opts.home ?? homedir(), ".local", "state");
  return {
    session,
    path: join(state, "herdr-core", session, `${session}.sock`),
    env: childEnv,
  };
}
