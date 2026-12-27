// The real herdr-core transports. Two routes to the same JSON-RPC 2.0 line
// protocol (docs/spikes/hc-rpc.md): straight to the core's Unix socket or
// Windows named pipe (plan task 29, `connectHc`), or one `hc connect` child
// process speaking it on its standard streams (plan task 28, `openHcSession`).
// `connectHc` tries the direct route first and falls back to `hc connect`, and
// never starts a core: when nothing is listening it throws
// HcCoreNotRunningError instead of running `hc connect`, which would start one.
// The `hc` program is resolved through PATH, the standard install location as
// fallback. Tests point the session at a fake `hc` or a fake server on a
// temporary pipe or socket, so they need no running core. Standard library only.
import { spawn } from "node:child_process";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  fsIsFile,
  needsShell,
  type Platform,
  resolveProgram,
} from "../paths.ts";
import {
  HcError,
  HcRpcError,
  HcTimeoutError,
  type HcTransport,
} from "./client.ts";
import { resolveEndpoint } from "./endpoint.ts";

export interface HcSessionOptions {
  /** The hc program; resolved through PATH with the standard fallback when omitted. */
  program?: string;
  /** Args for the program (default: ["connect"]). */
  args?: string[];
  /** Give up on a request after this long. Default 10000 ms. */
  timeoutMs?: number;
  /** Extra environment for the child, merged over the process environment. */
  env?: Record<string, string | undefined>;
}

/** A live JSON-RPC 2.0 connection to one herdr-core. */
export interface HcSession extends HcTransport {
  request(method: string, params?: object): Promise<unknown>;
  /** End the connection: rejects the open requests, closes the pipes, kills the process. */
  close(): void;
}

/** A session that also delivers notifications and says when it ends (what every real connection is). */
export interface HcStreamSession extends HcSession {
  /**
   * Call `handler` for each notification (a message with a method and no id)
   * the core sends on this connection, in order. After `events.subscribe` the
   * connection carries only notifications. Returns a function that stops it.
   */
  onNotification(handler: NotificationHandler): () => void;
  /** Call `handler` once when the connection ends, whoever ended it. */
  onClose(handler: (error: Error) => void): void;
}

/** A notification from the core: its method name and params. */
export type NotificationHandler = (method: string, params: unknown) => void;

/** The `hc` program: through PATH first, `~/.local/bin/hc` as fallback. */
export function hcProgram(
  opts: { platform?: Platform; home?: string } = {},
): string {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  return (
    resolveProgram("hc", {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    }) ?? join(home, ".local", "bin", platform === "win32" ? "hc.exe" : "hc")
  );
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface RpcMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message?: string; data?: unknown };
}

/** Added to a request's own time limit: the answer still has to come back (over ssh from a slow machine). */
export const REPLY_MARGIN_MS = 30_000;
/** herdr-core's machine.exec ends its program after this many seconds when the request names none. */
const EXEC_DEFAULT_SECONDS = 60;
/**
 * How long a terminal.send may take before its reply, in seconds (task P10.SS1.SH1.T140). The
 * core pastes after a person sends or clears their draft (at most 60 s after their last key),
 * otherwise after ~3 s of quiet, then watches a few seconds for the turn to start. On 18 Dec on
 * the PC every failed dispatch sent its brief about 1 s after Claude Code started and the core
 * still held it 10 s later (8 of the day's dispatches failed so, ledger ship.dispatch_failed);
 * the client gave up at the session's 10 s and closed the terminal. 60 s plus the margin covers
 * the core's longest hold.
 */
export const SEND_DEFAULT_SECONDS = 60;
/**
 * machine.add answers only after herdr-core has dialled the machine over ssh, which over Tailscale
 * from Windows takes longer than a session's 5 or 10 s (task P10.SS1.SH1.T191: the ROG recorded
 * every add as failed). Its reply is waited for this long plus the margin; the roster's own limit
 * (ADD_TIMEOUT_MS, 60 s) ends first and names the address.
 */
export const MACHINE_ADD_SECONDS = 60;
/** herdr-core's own wait after a send with `wait` and no timeout (its config default). */
const SEND_WAIT_DEFAULT_SECONDS = 180;

/**
 * How long to wait for the reply to one request (bug B49). machine.exec answers only when its
 * program ends, and a request may name how long it may take (`timeout`, in seconds); such a
 * request waits that long plus a margin. terminal.send waits SEND_DEFAULT_SECONDS plus the
 * margin, or with `wait` its own timeout (else the core's 180 s) plus the margin. Every other
 * request waits the session's limit, and no request waits less than that.
 */
export function replyWaitMs(
  method: string,
  params: object,
  sessionMs: number,
): number {
  const t = (params as { timeout?: unknown }).timeout;
  const wait = (params as { wait?: unknown }).wait === true;
  const seconds =
    method === "terminal.send"
      ? SEND_DEFAULT_SECONDS +
        (wait
          ? typeof t === "number" && Number.isFinite(t) && t > 0
            ? t
            : SEND_WAIT_DEFAULT_SECONDS
          : 0)
      : typeof t === "number" && Number.isFinite(t) && t > 0
        ? t
        : method === "machine.exec"
          ? EXEC_DEFAULT_SECONDS
          : method === "machine.add"
            ? MACHINE_ADD_SECONDS
            : undefined;
  return seconds === undefined
    ? sessionMs
    : Math.max(sessionMs, seconds * 1000 + REPLY_MARGIN_MS);
}

/**
 * The JSON-RPC 2.0 line protocol both routes share: requests out through
 * `write`, replies in through `feed`, one message per line. A line that is not
 * a reply (a banner, a note) is ignored.
 */
function createRpc(
  write: (line: string) => void,
  timeoutMs: number,
  isClosed: () => boolean,
) {
  let nextId = 0;
  let buffer = "";
  const decoder = new StringDecoder("utf8");
  const pending = new Map<number, Pending>();
  const notificationHandlers = new Set<NotificationHandler>();
  const closeHandlers: Array<(error: Error) => void> = [];
  let ended = false;

  const failAll = (e: Error): void => {
    if (!ended) {
      ended = true;
      for (const h of closeHandlers) h(e);
    }
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(e);
    }
    pending.clear();
  };

  const feed = (chunk: Buffer): void => {
    // A chunk may end in the middle of a letter: the decoder keeps its first bytes for the next chunk. Decoding
    // each chunk alone damaged such a letter in a large reply, unseen (task P30.SS1.SH1.T108).
    buffer += decoder.write(chunk);
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf("\n");
      if (line === "") continue;
      let message: RpcMessage;
      try {
        message = JSON.parse(line) as RpcMessage;
      } catch {
        continue; // a banner or note line, not a reply
      }
      if (typeof message !== "object" || message === null) continue;
      if (typeof message.method === "string" && message.id === undefined) {
        for (const h of notificationHandlers) h(message.method, message.params);
        continue;
      }
      if (typeof message.id !== "number") continue;
      const entry = pending.get(message.id);
      if (entry === undefined) continue;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error !== undefined)
        entry.reject(new HcRpcError(message.error));
      else entry.resolve(message.result);
    }
  };

  const request = (method: string, params: object = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (isClosed()) {
        reject(new HcError("the session is closed"));
        return;
      }
      const id = ++nextId;
      const waitMs = replyWaitMs(method, params, timeoutMs);
      const on = (params as { on?: unknown }).on;
      const where = typeof on === "string" && on !== "" ? ` on ${on}` : "";
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new HcTimeoutError(
            `timed out after ${waitMs} ms waiting for a reply to ${method}${where}`,
          ),
        );
      }, waitMs);
      pending.set(id, { resolve, reject, timer });
      const line = `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      })}\n`;
      try {
        write(line);
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(
          new HcError(
            `cannot send ${method}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      }
    });

  const onNotification = (handler: NotificationHandler): (() => void) => {
    notificationHandlers.add(handler);
    return () => void notificationHandlers.delete(handler);
  };
  const onClose = (handler: (error: Error) => void): void => {
    closeHandlers.push(handler);
  };

  return { request, feed, failAll, onNotification, onClose };
}

/** One `hc connect` child process behind a JSON-RPC session. */
export function openHcSession(opts: HcSessionOptions = {}): HcStreamSession {
  const platform = process.platform as Platform;
  const program = opts.program ?? hcProgram({ platform });
  const args = opts.args ?? ["connect"];
  const timeoutMs = opts.timeoutMs ?? 10_000;

  // A Windows shim (.cmd/.bat) must run through cmd.exe; a bare program does not.
  const throughShell =
    opts.program === undefined && needsShell(program, platform);
  const command = throughShell ? "cmd.exe" : program;
  const commandArgs = throughShell
    ? ["/d", "/s", "/c", `"${program}"`, ...args]
    : args;

  const child = spawn(command, commandArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, ...opts.env },
  });

  let closed = false;
  let stderr = "";
  const rpc = createRpc(
    (line) => {
      if (child.stdin === null) throw new Error("no stdin pipe");
      child.stdin.write(line);
    },
    timeoutMs,
    () => closed,
  );

  child.stdout?.on("data", (chunk: Buffer) => rpc.feed(chunk));
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  // A pipe dying is reported through the exit handler; do not let it crash.
  child.stdin?.on("error", () => {});
  child.on("error", (e) => {
    rpc.failAll(new HcError(`cannot run ${program}: ${e.message}`));
  });
  child.on("exit", (code, signal) => {
    const how =
      code !== null
        ? ` with code ${code}`
        : signal
          ? ` (signal ${signal})`
          : "";
    const tail = stderr.trim() === "" ? "" : `: ${stderr.trim()}`;
    rpc.failAll(
      new HcError(
        `the hc process exited${how} without answering${
          closed ? " (the session is closed)" : ""
        }${tail}`,
      ),
    );
  });

  const close = (): void => {
    if (closed) return;
    closed = true;
    rpc.failAll(new HcError("the session was closed"));
    try {
      child.stdin?.end();
    } catch {
      // the pipe may already be gone
    }
    child.kill();
  };

  return {
    request: rpc.request,
    onNotification: rpc.onNotification,
    onClose: rpc.onClose,
    fresh: async () => openHcSession(opts),
    close,
  };
}

/** No core is listening where this session's socket or pipe should be. */
export class HcCoreNotRunningError extends HcError {
  readonly kind = "core_not_running";
  readonly endpoint: string;

  constructor(endpoint: string) {
    super(`no herdr-core is running at ${endpoint}; fleetctl never starts one`);
    this.endpoint = endpoint;
  }
}

/**
 * The socket or pipe is there but could not be used (permission denied, or no
 * answer in time). This is the only direct-route failure that proves a core
 * may be listening, so it is the only one `connectHc` falls back on.
 */
export class HcSocketUnusableError extends HcError {}

// The longest Unix socket path the system accepts is below this (macOS 104,
// Linux 108 bytes, with the terminator). A longer path cannot name a socket.
const UNIX_SOCKET_PATH_LIMIT = 104;

/** Map a failed direct connect to the error that says what it proves. */
function classifyConnectError(path: string, e: NodeJS.ErrnoException): HcError {
  const tooLong =
    process.platform !== "win32" &&
    Buffer.byteLength(path) >= UNIX_SOCKET_PATH_LIMIT;
  if (
    e.code === "ENOENT" ||
    e.code === "ECONNREFUSED" ||
    e.code === "ENOTDIR" ||
    e.code === "ENAMETOOLONG" ||
    (e.code === "EINVAL" && tooLong)
  )
    return new HcCoreNotRunningError(path);
  const message = `cannot connect to ${path}: ${e.message}`;
  if (e.code === "EACCES" || e.code === "EPERM")
    return new HcSocketUnusableError(message);
  return new HcError(message);
}

/**
 * Connect straight to the core's Unix socket or Windows named pipe (`node:net`
 * takes both as a path). Resolves once connected. When nothing is listening
 * (no socket file or pipe, or a stale one that refuses) it rejects with
 * HcCoreNotRunningError: the one case where falling back to `hc connect`
 * would be wrong, because `hc connect` starts a core.
 */
export function openSocketSession(
  path: string,
  opts: { timeoutMs?: number } = {},
): Promise<HcStreamSession> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return new Promise((resolveSession, rejectSession) => {
    const socket = net.connect({ path });
    let closed = false;
    let connected = false;
    const rpc = createRpc(
      (line) => {
        socket.write(line);
      },
      timeoutMs,
      () => closed,
    );
    const connectTimer = setTimeout(() => {
      socket.destroy();
      rejectSession(
        new HcSocketUnusableError(
          `timed out after ${timeoutMs} ms connecting to ${path}`,
        ),
      );
    }, timeoutMs);

    socket.on("data", (chunk: Buffer) => rpc.feed(chunk));
    socket.on("error", (e: NodeJS.ErrnoException) => {
      if (!connected) {
        clearTimeout(connectTimer);
        rejectSession(classifyConnectError(path, e));
        return;
      }
      rpc.failAll(
        new HcError(`the connection to ${path} failed: ${e.message}`),
      );
    });
    socket.on("close", () => {
      rpc.failAll(
        new HcError(
          `the connection to ${path} closed without answering${
            closed ? " (the session is closed)" : ""
          }`,
        ),
      );
    });
    socket.on("connect", () => {
      connected = true;
      clearTimeout(connectTimer);
      resolveSession({
        request: rpc.request,
        onNotification: rpc.onNotification,
        onClose: rpc.onClose,
        fresh: () => openSocketSession(path, { timeoutMs }),
        close: () => {
          if (closed) return;
          closed = true;
          rpc.failAll(new HcError("the session was closed"));
          socket.destroy();
        },
      });
    });
  });
}

export interface ConnectOptions {
  /** Where HC_SOCKET, HC_SESSION and the like are read from. Default: the process environment. */
  env?: Record<string, string | undefined>;
  platform?: Platform;
  home?: string;
  /** The account name used in the Windows pipe name. Default: the current user. */
  user?: string;
  timeoutMs?: number;
  /** Options for the `hc connect` fallback (tests point it at a fake). */
  hc?: HcSessionOptions;
  /** The direct route; tests replace it. Default: openSocketSession. */
  openSocket?: typeof openSocketSession;
}

/**
 * Reach the core: directly through its socket or pipe first. If the direct
 * route finds the socket but cannot use it (permission denied, no answer in
 * time), fall back to `hc connect` over standard input and output. Any other
 * failure is thrown as it is: `hc connect` starts a core when none is running,
 * so it is never tried unless a socket is known to be there. When nothing is
 * listening this throws HcCoreNotRunningError and starts nothing.
 */
export async function connectHc(
  opts: ConnectOptions = {},
): Promise<HcStreamSession> {
  const endpoint = resolveEndpoint(opts);
  const timeoutMs = opts.timeoutMs ?? 10_000;
  // Each session reconnects through this same function, so a fresh connection takes the same
  // route and fallback as the first.
  const withFresh = (session: HcStreamSession): HcStreamSession => ({
    ...session,
    fresh: () => connectHc(opts),
  });
  try {
    return withFresh(
      await (opts.openSocket ?? openSocketSession)(endpoint.path, {
        timeoutMs,
      }),
    );
  } catch (e) {
    if (!(e instanceof HcSocketUnusableError)) throw e;
    // The socket exists but could not be used; `hc connect` may still reach it.
    return withFresh(
      await openHcSession({
        timeoutMs,
        ...opts.hc,
        env: { ...endpoint.env, ...opts.hc?.env },
      }),
    );
  }
}
