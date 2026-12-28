// The test viewer for the terminal bridge (task P22.SS2.SH1.T1, ticket 24).
// A script can run it against a live `fleetctl term serve` URL:
//   bun test/fixtures/term-viewer.ts "ws://127.0.0.1:<port>/?token=<token>" [--send "echo hi"] [--timeout 3000]
// Tests import `connectViewer`, which decodes the framed protocol and sends INPUT, RESIZE and PING.
// It uses the same frame codec as the server (`src/term-bridge.ts`).
import { decodeFrame, encodeFrame, FRAME } from "../../src/term-bridge.ts";

export interface ViewerFrame {
  kind: number;
  data: Uint8Array;
}

export function frameText(frame: ViewerFrame): string {
  return Buffer.from(frame.data).toString("utf8");
}

export function frameJson<T = unknown>(frame: ViewerFrame): T {
  return JSON.parse(frameText(frame)) as T;
}

export interface HelloData {
  offset: number;
  folder: string;
  shell: string[];
  /** Whether the bridge says for each line what became of it (SENT frames). */
  answers?: boolean;
}

export interface ExitData {
  code: number | null;
  signal: number | null;
  reason: string | null;
}

async function bytesOf(data: unknown): Promise<Uint8Array> {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob)
    return new Uint8Array(await data.arrayBuffer());
  throw new Error(`unknown websocket message: ${String(data)}`);
}

interface Waiter {
  predicate: (frame: ViewerFrame) => boolean;
  resolve: (frame: ViewerFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** A connected WebSocket viewer for the terminal bridge. */
export class TestViewer {
  readonly url: string;
  readonly frames: ViewerFrame[] = [];
  /** The absolute stream offset just past the last byte this viewer received. */
  streamOffset = 0;
  private readonly ws: WebSocket;
  private decoder: Buffer = Buffer.alloc(0);
  private waiters: Waiter[] = [];
  private processing: Promise<void> = Promise.resolve();
  private closedResolve: (() => void) | undefined;
  readonly closed: Promise<void>;

  constructor(url: string, ws: WebSocket) {
    this.url = url;
    this.ws = ws;
    this.closed = new Promise((resolve) => {
      this.closedResolve = resolve;
    });
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      const data = event.data;
      this.processing = this.processing
        .then(() => this.onData(data))
        .catch(() => {});
    });
    ws.addEventListener("close", () => {
      this.closedResolve?.();
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error("viewer closed"));
      }
    });
  }

  private async onData(data: unknown): Promise<void> {
    const bytes = await bytesOf(data);
    this.decoder =
      this.decoder.length === 0
        ? Buffer.from(bytes)
        : Buffer.concat([this.decoder, bytes]);
    for (;;) {
      const got = decodeFrame(this.decoder);
      if (got === null) break;
      this.decoder = Buffer.from(got.rest);
      const frame = got.frame;
      this.frames.push(frame);
      if (frame.kind === FRAME.HELLO) {
        const hello = frameJson<HelloData>(frame);
        this.streamOffset = hello.offset;
      } else if (frame.kind === FRAME.OUTPUT) {
        this.streamOffset += frame.data.length;
      }
      for (const w of [...this.waiters]) {
        if (!w.predicate(frame)) continue;
        this.waiters = this.waiters.filter((x) => x !== w);
        clearTimeout(w.timer);
        w.resolve(frame);
      }
    }
  }

  send(frame: Uint8Array): void {
    this.ws.send(frame);
  }

  sendInput(text: string): void {
    this.send(encodeFrame(FRAME.INPUT, text));
  }

  sendResize(cols: number, rows: number): void {
    this.send(encodeFrame(FRAME.RESIZE, JSON.stringify({ cols, rows })));
  }

  sendPing(data: Uint8Array | string = new Uint8Array()): void {
    this.send(encodeFrame(FRAME.PING, data));
  }

  /** Wait for a frame matching `predicate` (an already received one counts). */
  waitFor(
    predicate: (frame: ViewerFrame) => boolean,
    timeoutMs = 4000,
  ): Promise<ViewerFrame> {
    const found = this.frames.find(predicate);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(
          new Error(
            `no matching frame within ${timeoutMs} ms; got ${JSON.stringify(
              this.frames.map((f) => ({
                kind: f.kind,
                text: frameText(f).slice(0, 200),
              })),
            )}`,
          ),
        );
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  waitKind(kind: number, timeoutMs = 4000): Promise<ViewerFrame> {
    return this.waitFor((f) => f.kind === kind, timeoutMs);
  }

  /** All OUTPUT text received so far. */
  output(): string {
    return this.frames
      .filter((f) => f.kind === FRAME.OUTPUT)
      .map(frameText)
      .join("");
  }

  /** Wait until the concatenated OUTPUT text contains `text`. */
  async waitOutput(text: string, timeoutMs = 4000): Promise<string> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const out = this.output();
      if (out.includes(text)) return out;
      if (Date.now() >= until)
        throw new Error(
          `output never contained ${JSON.stringify(text)} within ${timeoutMs} ms; got ${JSON.stringify(out.slice(-500))}`,
        );
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async hello(timeoutMs = 4000): Promise<HelloData> {
    return frameJson<HelloData>(await this.waitKind(FRAME.HELLO, timeoutMs));
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

/** Connect a viewer; rejects when the server refuses the connection. */
export function connectViewer(
  url: string,
  timeoutMs = 4000,
): Promise<TestViewer> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // closing
      }
      reject(new Error(`viewer did not open within ${timeoutMs} ms`));
    }, timeoutMs);
    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(new TestViewer(url, ws));
    });
    ws.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("viewer connection refused"));
    });
    ws.addEventListener("close", (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`viewer connection closed (${event.code})`));
    });
  });
}

function parseViewerArgs(args: string[]): {
  url: string;
  sends: string[];
  offset?: number;
  timeoutMs?: number;
} {
  const positional: string[] = [];
  const sends: string[] = [];
  let offset: number | undefined;
  let timeoutMs: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--send") sends.push(args[++i] ?? "");
    else if (a === "--offset") offset = Number(args[++i]);
    else if (a === "--timeout") timeoutMs = Number(args[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: bun test/fixtures/term-viewer.ts <ws-url> [--offset <n>] [--send <text>]... [--timeout <ms>]",
      );
      process.exit(0);
    } else positional.push(a);
  }
  if (positional.length !== 1) {
    console.error(
      "Usage: bun test/fixtures/term-viewer.ts <ws-url> [--offset <n>] [--send <text>]... [--timeout <ms>]",
    );
    process.exit(2);
  }
  return { url: positional[0] as string, sends, offset, timeoutMs };
}

async function main(): Promise<void> {
  const opts = parseViewerArgs(process.argv.slice(2));
  const url = new URL(opts.url);
  if (opts.offset !== undefined)
    url.searchParams.set("offset", String(opts.offset));
  const ws = new WebSocket(url.toString());
  ws.binaryType = "arraybuffer";
  let decoder: Buffer = Buffer.alloc(0);
  let finished = false;
  const finish = (code: number) => {
    if (finished) return;
    finished = true;
    try {
      ws.close();
    } catch {
      // already closed
    }
    setTimeout(() => process.exit(code), 50);
  };
  ws.addEventListener("open", () => {
    console.error(`viewer connected to ${url.origin}${url.pathname}`);
    for (const text of opts.sends) {
      ws.send(encodeFrame(FRAME.INPUT, `${text}\n`));
    }
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0)
      setTimeout(() => finish(0), opts.timeoutMs);
  });
  ws.addEventListener("message", (event) => {
    void bytesOf(event.data).then((bytes) => {
      decoder =
        decoder.length === 0
          ? Buffer.from(bytes)
          : Buffer.concat([decoder, bytes]);
      for (;;) {
        const got = decodeFrame(decoder);
        if (got === null) break;
        decoder = Buffer.from(got.rest);
        const { kind, data } = got.frame;
        if (kind === FRAME.OUTPUT) process.stdout.write(Buffer.from(data));
        else if (kind === FRAME.HELLO)
          console.error(`HELLO ${Buffer.from(data).toString("utf8")}`);
        else if (kind === FRAME.EXIT) {
          console.error(`EXIT ${Buffer.from(data).toString("utf8")}`);
          finish(0);
        } else if (kind === FRAME.PING)
          console.error(`PING ${Buffer.from(data).toString("utf8")}`);
      }
    });
  });
  ws.addEventListener("error", () => {
    console.error("viewer connection error");
    finish(1);
  });
  ws.addEventListener("close", () => finish(0));
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    if (ws.readyState === WebSocket.OPEN)
      ws.send(encodeFrame(FRAME.INPUT, chunk));
  });
  process.stdin.resume();
}

if (import.meta.main) void main();
