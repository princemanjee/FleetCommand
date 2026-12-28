// The terminal bridge (task P22.SS2.SH1.T1, ticket 24): a localhost-only WebSocket server that
// shows a herdr-core terminal to a viewer. herdr-core still holds every terminal: the bridge
// only polls `terminal.read`, and types through `terminal.send` / `terminal.keys` (the operations
// in `src/herdr/terminal.ts`). It never starts a terminal and never writes a shell line.
//
// Wire format: one kind byte, then a 4-byte big-endian length, then that many bytes of data.
//   to the viewer:   OUTPUT (1, raw bytes), EXIT (2, JSON), HELLO (3, JSON), PING (4, bytes),
//                    SENT (7, JSON)
//   from the viewer: INPUT (5, UTF-8 text), RESIZE (6, JSON {cols, rows}), PING (4, bytes)
// SENT data is JSON `{ n, ok, sure, kind, why }`: what became of the line or key that the viewer's `n`th INPUT
// frame of this connection finished (task P30.SS2.SH4.T13). `ok` false with `sure` true: the terminal did not
// get it. `sure` false: nobody can tell. HELLO's `answers: true` says this bridge sends them.
// HELLO data is JSON `{ offset, folder, shell, answers }`: `offset` is the absolute byte offset of the
// first byte the viewer will receive (the replay starts there), `folder` is where the terminal
// works, and `shell` is its argument list. EXIT data is JSON `{ code, signal, reason }`.
// A screen that does not extend the last one (a redraw, a clear) is sent whole after RIS (ESC c,
// `RESET`), so a viewer drops what it had (task P22.SS2.SH1.T3).
// Up to 1 MiB of output is kept and replayed: a viewer reconnecting with `?offset=<n>` gets the
// bytes it missed from that offset (or from the oldest kept byte when it fell behind the window).
//
// A look-only bridge never resizes and refuses INPUT and RESIZE: a peek must not change the
// terminal's size or type into it (P1.SS2.SH1.T17). herdr-core exposes no direct resize method
// (only a framed attach), so a non-look-only bridge calls the injected `resize` hook, if given;
// look-only never calls it whatever it does.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { HcRpcError } from "./herdr/client.ts";
import type { TerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";

/** The only address the bridge listens on. */
export const BRIDGE_HOST = "127.0.0.1";
/** The output stream kept for reconnect; at most this many bytes are replayed. */
export const MAX_REPLAY_BYTES = 1024 * 1024;
/** Incoming frames larger than this are refused before buffering. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const OUTPUT_CHUNK_BYTES = 64 * 1024;
/** RIS (ESC c): sent before a whole screen that replaces the one before it. */
export const RESET = "\x1bc";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/** Frame kinds on the wire; see the module header. */
export const FRAME = {
  OUTPUT: 1,
  EXIT: 2,
  HELLO: 3,
  PING: 4,
  INPUT: 5,
  RESIZE: 6,
  SENT: 7,
} as const;

export type FrameKind = (typeof FRAME)[keyof typeof FRAME];

/** A frame that violates the wire format (too large, or a bad kind when checked). */
export class FrameError extends Error {}

export interface Frame {
  kind: number;
  data: Uint8Array;
}

/** One frame: kind byte, 4-byte big-endian length, data. */
export function encodeFrame(
  kind: number,
  data: Uint8Array | string = new Uint8Array(),
): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 255)
    throw new FrameError(`frame kind must be one byte, got ${String(kind)}`);
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  if (bytes.length > MAX_FRAME_BYTES)
    throw new FrameError(
      `frame data is ${bytes.length} bytes, larger than ${MAX_FRAME_BYTES}`,
    );
  const out = new Uint8Array(5 + bytes.length);
  out[0] = kind;
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(
    1,
    bytes.length,
    false,
  );
  out.set(bytes, 5);
  return out;
}

/**
 * Decode one frame from the front of `buf`. Returns null when `buf` does not yet hold a whole
 * frame; otherwise the frame and the bytes left after it.
 */
export function decodeFrame(
  buf: Uint8Array,
): { frame: Frame; rest: Uint8Array } | null {
  if (buf.length < 5) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const length = view.getUint32(1, false);
  if (length > MAX_FRAME_BYTES)
    throw new FrameError(
      `frame length ${length} is larger than ${MAX_FRAME_BYTES}`,
    );
  const end = 5 + length;
  if (buf.length < end) return null;
  return {
    frame: {
      kind: buf[0] as number,
      data: buf.slice(5, end),
    },
    rest: buf.slice(end),
  };
}

/** Decode every whole frame in `bytes`; throws FrameError on a malformed length. */
export function decodeFrames(bytes: Uint8Array): Frame[] {
  const frames: Frame[] = [];
  let rest = bytes;
  for (;;) {
    const got = decodeFrame(rest);
    if (got === null) return frames;
    frames.push(got.frame);
    rest = got.rest;
  }
}

/** A fresh per-session token: 32 URL-safe characters (24 random bytes). */
export function generateBridgeToken(): string {
  return randomBytes(24).toString("base64url");
}

function sameToken(got: string, expected: string): boolean {
  const a = Buffer.from(got, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Whether a request carries the bridge token: `?token=`, `x-fleet-token`, or
 * `Authorization: Bearer <token>`. Missing or wrong is false.
 */
export function requestHasToken(req: Request, expected: string): boolean {
  const candidates: string[] = [];
  const q = new URL(req.url).searchParams.get("token");
  if (q !== null && q !== "") candidates.push(q);
  const header = req.headers.get("x-fleet-token");
  if (header !== null && header.trim() !== "") candidates.push(header.trim());
  const auth = req.headers.get("authorization");
  if (auth !== null && /^Bearer\s+/i.test(auth))
    candidates.push(auth.replace(/^Bearer\s+/i, "").trim());
  return candidates.some((c) => sameToken(c, expected));
}

/** The offset query parameter of a viewer connection, else undefined when absent or malformed. */
function requestedOffset(url: URL): number | undefined {
  const raw = url.searchParams.get("offset");
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** The terminal facts the bridge needs for HELLO and EXIT. */
export type BridgeTerminalInfo = Pick<
  Terminal,
  "state" | "cwd" | "foreground" | "argv"
> &
  Partial<Pick<Terminal, "exit_code" | "signal" | "reason">>;

export interface TermBridgeOptions {
  /** The terminal to serve: `t7`, a name, or `machine/t7`. */
  terminal: string;
  /** Terminal operations over the core client (only read, send and keys are used). */
  ops: Pick<TerminalOps, "read" | "send" | "keys">;
  /** The per-session token a viewer must present. */
  token: string;
  /** Look-only: never resizes and refuses INPUT and RESIZE. */
  lookOnly?: boolean;
  /** Local port; 0 (default) picks a free one. */
  port?: number;
  /** Loopback address to listen on. Default and normal value: BRIDGE_HOST. */
  hostname?: string;
  /** Output poll interval in ms; 0 starts no timer (tests call poll()). Default 100. */
  pollMs?: number;
  /** Read the terminal's current facts for HELLO/EXIT; called at start and every infoEveryMs. */
  info?: () => Promise<BridgeTerminalInfo | undefined>;
  /** How often info is read while polling; 0 reads on every poll. Default 1000 ms. */
  infoEveryMs?: number;
  /** Applies a viewer's RESIZE (never called in look-only mode). */
  resize?: (cols: number, rows: number) => Promise<void> | void;
  /** Bytes of output kept for replay; default MAX_REPLAY_BYTES (1 MiB). */
  replayBytes?: number;
  /** Called when a poll or read fails; never throws into the timer. */
  onError?: (error: unknown) => void;
}

export interface TermBridge {
  readonly terminal: string;
  readonly hostname: string;
  readonly port: number;
  readonly token: string;
  /** `ws://127.0.0.1:<port>/` (the token is the viewer's to add). */
  readonly url: string;
  readonly lookOnly: boolean;
  /** Poll the terminal once; broadcasts new output and EXIT if it finished. */
  poll(): Promise<void>;
  /** Send a PING frame to every connected viewer. */
  ping(data?: Uint8Array | string): void;
  /** How many viewers are connected now. */
  clients(): number;
  /** Close every viewer and stop listening. */
  stop(): Promise<void>;
}

class OutputLog {
  private readonly limit: number;
  private bytes: Buffer = Buffer.alloc(0);
  /** Absolute offset just past the last output byte ever appended. */
  total = 0;

  constructor(limit: number) {
    this.limit = Math.max(0, Math.floor(limit));
  }

  /** The absolute offset of the first byte still kept. */
  get base(): number {
    return this.total - this.bytes.length;
  }

  append(data: Uint8Array): void {
    if (data.length === 0) return;
    const next = Buffer.from(data);
    this.total += next.length;
    if (this.limit === 0) {
      this.bytes = Buffer.alloc(0);
      return;
    }
    if (next.length >= this.limit) {
      this.bytes = Buffer.from(next.subarray(next.length - this.limit));
      return;
    }
    this.bytes = Buffer.concat([this.bytes, next]);
    if (this.bytes.length > this.limit)
      this.bytes = Buffer.from(
        this.bytes.subarray(this.bytes.length - this.limit),
      );
  }

  /** Bytes from `offset` (clamped to what is kept) to the current end. */
  from(offset: number): Buffer {
    const start = Math.min(this.total, Math.max(this.base, Math.floor(offset)));
    return Buffer.from(this.bytes.subarray(start - this.base));
  }

  /** Where a viewer asking for `offset` (or nothing) starts receiving. */
  startFor(offset: number | undefined): number {
    if (offset === undefined) return this.base;
    return Math.min(this.total, Math.max(this.base, Math.floor(offset)));
  }
}

interface ClientData {
  offset: number | undefined;
  decoder: Buffer;
  line: string;
  lastWasCr: boolean;
  queue: Promise<void>;
  /** How many INPUT frames came over this connection. */
  inputs: number;
}

type Answer = (said: object) => void;

interface ExitInfo {
  code: number | null;
  signal: number | null;
  reason: string | null;
}

function shellOf(info: BridgeTerminalInfo | undefined): string[] {
  return Array.isArray(info?.argv) ? [...info.argv] : [];
}

function folderOf(info: BridgeTerminalInfo | undefined): string {
  return String(info?.foreground?.cwd ?? info?.cwd ?? "");
}

function exitOf(info: BridgeTerminalInfo): ExitInfo {
  return {
    code: typeof info.exit_code === "number" ? info.exit_code : null,
    signal: typeof info.signal === "number" ? info.signal : null,
    reason: typeof info.reason === "string" ? info.reason : null,
  };
}

function sendOutput(
  ws: { send(data: Uint8Array): unknown },
  bytes: Uint8Array,
): void {
  for (let at = 0; at < bytes.length; at += OUTPUT_CHUNK_BYTES)
    ws.send(
      encodeFrame(
        FRAME.OUTPUT,
        bytes.slice(at, Math.min(bytes.length, at + OUTPUT_CHUNK_BYTES)),
      ),
    );
}

/** The core's refusals that come before anything is typed, so a line refused so never reached the terminal. */
const REFUSED = new Set([
  "not_found",
  "machine_unknown",
  "finished",
  "blocked",
  "status_mismatch",
  "invalid_params",
  "config",
]);

/** What a failed send or key press says of the line: refused for sure, or nobody can tell whether it arrived. */
export function inputFate(e: unknown): {
  sure: boolean;
  kind: string | null;
  why: string;
} {
  const kind = (e as { kind?: unknown } | null)?.kind;
  return {
    sure: e instanceof HcRpcError && REFUSED.has(String(kind)),
    kind: typeof kind === "string" ? kind : null,
    why: e instanceof Error ? e.message : String(e),
  };
}

/** Start the localhost-only bridge WebSocket server for one terminal. */
export async function startTermBridge(
  options: TermBridgeOptions,
): Promise<TermBridge> {
  const hostname = options.hostname ?? BRIDGE_HOST;
  if (!LOOPBACK_HOSTS.has(hostname.toLowerCase()))
    throw new Error(
      `the terminal bridge listens on localhost only, not ${hostname}`,
    );
  if (!options.token)
    throw new Error("the terminal bridge needs a per-session token");
  const lookOnly = options.lookOnly === true;
  const log = new OutputLog(options.replayBytes ?? MAX_REPLAY_BYTES);
  const clients = new Set<{ send(data: Uint8Array): unknown; close(): void }>();
  let initialInfo: BridgeTerminalInfo | undefined;
  try {
    initialInfo = await options.info?.();
  } catch (e) {
    options.onError?.(e);
  }
  let lastInfo = initialInfo;
  let lastInfoAt = Date.now();
  let previous = "";
  let finished = false;
  let stopped = false;

  function broadcastOutput(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    for (const ws of clients) {
      try {
        sendOutput(ws, bytes);
      } catch (e) {
        options.onError?.(e);
      }
    }
  }

  function broadcastExit(exit: ExitInfo): void {
    const frame = encodeFrame(FRAME.EXIT, JSON.stringify(exit));
    for (const ws of clients) {
      try {
        ws.send(frame);
      } catch (e) {
        options.onError?.(e);
      }
    }
  }

  async function poll(): Promise<void> {
    if (stopped) return;
    try {
      const read = await options.ops.read(options.terminal);
      const text = typeof read?.text === "string" ? read.text : "";
      if (text !== previous) {
        // A screen that is not the last one plus more (a redraw, a clear) goes out whole after
        // RIS (ESC c, reset to initial state), so a viewer drops what it had and shows only this.
        const delta = text.startsWith(previous)
          ? text.slice(previous.length)
          : `${RESET}${text}`;
        previous = text;
        if (delta !== "") {
          const bytes = Buffer.from(delta, "utf8");
          log.append(bytes);
          broadcastOutput(bytes);
        }
      }
    } catch (e) {
      options.onError?.(e);
    }
    const infoEvery = options.infoEveryMs ?? 1000;
    try {
      if (options.info !== undefined && Date.now() - lastInfoAt >= infoEvery) {
        lastInfo = await options.info();
        lastInfoAt = Date.now();
      }
    } catch (e) {
      options.onError?.(e);
    }
    if (!finished && lastInfo?.state === "finished") {
      finished = true;
      broadcastExit(exitOf(lastInfo));
    }
  }

  const pump = async (): Promise<void> => {
    await poll();
  };

  // Initial read before listening so the first viewer gets the screen at once.
  await poll();

  function enqueue(
    data: ClientData,
    work: () => Promise<unknown>,
    answer: Answer,
  ): void {
    data.queue = data.queue.then(work).then(
      () => answer({ ok: true }),
      (e) => {
        options.onError?.(e);
        answer({ ok: false, ...inputFate(e) });
      },
    );
  }

  function handleInput(data: ClientData, text: string, answer: Answer): void {
    if (lookOnly) return;
    const keys = (names: string[]) =>
      enqueue(data, () => options.ops.keys(options.terminal, names), answer);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i] as string;
      if (ch === "\r" || ch === "\n") {
        if (ch === "\n" && data.lastWasCr) {
          data.lastWasCr = false;
          continue;
        }
        data.lastWasCr = ch === "\r";
        const line = data.line;
        data.line = "";
        if (line === "") keys(["enter"]);
        else
          enqueue(data, () => options.ops.send(options.terminal, line), answer);
      } else if (ch === "\x7f" || ch === "\b") {
        data.lastWasCr = false;
        data.line = data.line.slice(0, -1);
      } else if (ch === "\x03") {
        data.lastWasCr = false;
        data.line = "";
        keys(["ctrl+c"]);
      } else if (ch === "\t") {
        data.lastWasCr = false;
        if (data.line === "") keys(["tab"]);
        else data.line += "\t";
      } else if (ch === "\x1b") {
        data.lastWasCr = false;
        const next = text[i + 1];
        // Arrow and home/end keys a viewer sends as ESC [ <letter>.
        if (next === "[") {
          const code = text[i + 2];
          const named: Record<string, string> = {
            A: "up",
            B: "down",
            C: "right",
            D: "left",
            H: "home",
            F: "end",
          };
          const key = code === undefined ? undefined : named[code];
          if (code !== undefined) i += 2;
          if (key !== undefined && data.line === "") keys([key]);
        } else if (data.line === "") keys(["esc"]);
      } else if (ch < " ") {
        // Another Ctrl key (Ctrl+D, Ctrl+Z, Ctrl+L...): pressed at once, the line kept (task P10.SS1.SH1.T213).
        // It went into the line as a control character before, and was pasted with the next Enter.
        data.lastWasCr = false;
        const code = ch.charCodeAt(0);
        if (code >= 1 && code <= 26)
          keys([`ctrl+${String.fromCharCode(code + 96)}`]);
      } else {
        data.lastWasCr = false;
        data.line += ch;
      }
    }
  }

  function handleResize(data: Uint8Array): void {
    if (lookOnly) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const cols = Number((parsed as { cols?: unknown }).cols);
    const rows = Number((parsed as { rows?: unknown }).rows);
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 0 ||
      rows < 0 ||
      cols > 65535 ||
      rows > 65535
    )
      return;
    try {
      void Promise.resolve(options.resize?.(cols, rows)).catch((e) => {
        options.onError?.(e);
      });
    } catch (e) {
      options.onError?.(e);
    }
  }

  const server = Bun.serve<ClientData>({
    hostname,
    port: options.port ?? 0,
    fetch(req, srv) {
      const hostHeader = (req.headers.get("host") ?? "").split(":")[0] ?? "";
      if (hostHeader !== "" && !LOOPBACK_HOSTS.has(hostHeader.toLowerCase()))
        return new Response(JSON.stringify({ error: "forbidden host" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      if (!requestHasToken(req, options.token))
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      const url = new URL(req.url);
      if (url.pathname !== "/" && url.pathname !== "/ws")
        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response(
          JSON.stringify({
            ok: true,
            terminal: options.terminal,
            lookOnly,
            offset: log.startFor(requestedOffset(url)),
          }),
          { headers: { "content-type": "application/json" } },
        );
      const upgraded = srv.upgrade(req, {
        data: {
          offset: requestedOffset(url),
          decoder: Buffer.alloc(0),
          line: "",
          lastWasCr: false,
          queue: Promise.resolve(),
          inputs: 0,
        },
      });
      if (!upgraded)
        return new Response(JSON.stringify({ error: "upgrade refused" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      return undefined;
    },
    websocket: {
      open(ws) {
        const start = log.startFor(ws.data.offset);
        ws.send(
          encodeFrame(
            FRAME.HELLO,
            JSON.stringify({
              offset: start,
              folder: folderOf(lastInfo),
              shell: shellOf(lastInfo),
              answers: true,
            }),
          ),
        );
        clients.add(ws);
        const replay = log.from(start);
        if (replay.length > 0) {
          try {
            sendOutput(ws, replay);
          } catch (e) {
            options.onError?.(e);
          }
        }
        if (finished && lastInfo !== undefined)
          ws.send(encodeFrame(FRAME.EXIT, JSON.stringify(exitOf(lastInfo))));
      },
      message(ws, message) {
        const bytes =
          typeof message === "string"
            ? Buffer.from(message, "utf8")
            : Buffer.from(
                message instanceof Uint8Array
                  ? message
                  : new Uint8Array(message as ArrayBuffer),
              );
        let combined: Buffer;
        if (ws.data.decoder.length === 0) combined = bytes;
        else combined = Buffer.concat([ws.data.decoder, bytes]);
        let rest: Uint8Array = combined;
        try {
          for (;;) {
            const got = decodeFrame(rest);
            if (got === null) break;
            rest = got.rest;
            const { frame } = got;
            if (frame.kind === FRAME.PING) {
              ws.send(encodeFrame(FRAME.PING, frame.data));
            } else if (frame.kind === FRAME.INPUT) {
              const n = ++ws.data.inputs;
              handleInput(
                ws.data,
                Buffer.from(frame.data).toString("utf8"),
                (said) => {
                  try {
                    ws.send(
                      encodeFrame(FRAME.SENT, JSON.stringify({ n, ...said })),
                    );
                  } catch {
                    // the viewer left: it says itself that it had no answer
                  }
                },
              );
            } else if (frame.kind === FRAME.RESIZE) {
              handleResize(frame.data);
            }
          }
          ws.data.decoder = Buffer.from(rest);
        } catch (e) {
          ws.data.decoder = Buffer.alloc(0);
          options.onError?.(e);
          ws.close(1002, "malformed frame");
        }
      },
      close(ws) {
        clients.delete(ws);
      },
    },
  });

  let timer: ReturnType<typeof setInterval> | undefined;
  const pollMs = options.pollMs ?? 100;
  if (pollMs > 0)
    timer = setInterval(() => {
      void pump();
    }, pollMs);

  return {
    terminal: options.terminal,
    hostname,
    port: server.port ?? options.port ?? 0,
    token: options.token,
    url: `ws://${BRIDGE_HOST}:${server.port ?? options.port ?? 0}/`,
    lookOnly,
    poll,
    ping(data: Uint8Array | string = new Uint8Array()) {
      const frame = encodeFrame(FRAME.PING, data);
      for (const ws of clients) {
        try {
          ws.send(frame);
        } catch (e) {
          options.onError?.(e);
        }
      }
    },
    clients: () => clients.size,
    async stop() {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      for (const ws of clients) {
        try {
          ws.close();
        } catch {
          // already closing
        }
      }
      clients.clear();
      await server.stop(true);
    },
  };
}
