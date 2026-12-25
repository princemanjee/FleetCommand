// The painted screen of a terminal, with its styling (task P30.SS1.SH1.T39). `terminal.read` gives
// plain text, where Claude Code's dim suggested line looks the same as words somebody typed. The
// core sends the styling only on a stream: this opens one that watches only (`observe`: it never
// types and never resizes), keeps the first paint and closes it. A terminal on another machine
// (`machine/t7`) is reached through this machine's core, as every other call is.
// The stream needs framed mode: after the reply to `hello` with `framed`, every message is a frame
// of channel (u32), kind (u8), length (u32), little-endian, then the payload. Channel 0 carries the
// JSON-RPC; the attached terminal's bytes are DATA frames on the channel its reply names.
// Standard library only.
import net from "node:net";
import { HcError } from "./client.ts";
import { type EndpointOptions, resolveEndpoint } from "./endpoint.ts";

const HEADER = 9;
const KIND_DATA = 0;
const KIND_CREDIT = 4;
/** The first paint is over when nothing more came for this long. */
const QUIET_MS = 120;
/** A screen that keeps changing is read for no longer than this after its first bytes. */
const PAINT_MS = 1_000;

export interface PaintOptions extends EndpointOptions {
  /** Give up when no paint has come after this long. Default 5000 ms. */
  timeoutMs?: number;
}

function frame(channel: number, kind: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(HEADER);
  head.writeUInt32LE(channel, 0);
  head.writeUInt8(kind, 4);
  head.writeUInt32LE(payload.length, 5);
  return Buffer.concat([head, payload]);
}

/** The bytes herdr-core paints a new watcher of `terminal` with: rows of text with their styling. */
export function readPaint(
  terminal: string,
  o: PaintOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ path: resolveEndpoint(o).path });
    let buffer: Buffer = Buffer.alloc(0);
    let framed = false;
    let channel: number | undefined;
    const paint: Buffer[] = [];
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let longest: ReturnType<typeof setTimeout> | undefined;

    const end = (e?: Error): void => {
      clearTimeout(limit);
      clearTimeout(quiet);
      clearTimeout(longest);
      socket.destroy();
      if (e === undefined) resolve(Buffer.concat(paint).toString("utf8"));
      else reject(e);
    };
    const limit = setTimeout(
      () => end(new HcError(`no painted screen of ${terminal} in time`)),
      o.timeoutMs ?? 5_000,
    );

    const reply = (text: string): Record<string, unknown> => {
      const m = JSON.parse(text) as {
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (m.result === undefined)
        throw new HcError(
          `cannot watch ${terminal}: ${m.error?.message ?? "no result"}`,
        );
      return m.result;
    };

    const feed = (): void => {
      if (!framed) {
        const at = buffer.indexOf(0x0a);
        if (at < 0) return;
        const hello = reply(buffer.subarray(0, at).toString("utf8"));
        if (hello.framed !== true)
          throw new HcError("this herdr-core has no framed mode");
        buffer = buffer.subarray(at + 1);
        framed = true;
        const attach = {
          jsonrpc: "2.0",
          id: 2,
          method: "terminal.attach",
          params: { terminal, cols: 200, rows: 60, observe: true },
        };
        socket.write(frame(0, KIND_DATA, Buffer.from(JSON.stringify(attach))));
      }
      while (buffer.length >= HEADER) {
        const from = buffer.readUInt32LE(0);
        const kind = buffer.readUInt8(4);
        const size = buffer.readUInt32LE(5);
        if (buffer.length < HEADER + size) return;
        const payload = buffer.subarray(HEADER, HEADER + size);
        buffer = buffer.subarray(HEADER + size);
        if (kind !== KIND_DATA) continue;
        if (from === 0) {
          const text = payload.toString("utf8");
          if ((JSON.parse(text) as { id?: number }).id === 2)
            channel = reply(text).channel as number;
          continue;
        }
        if (from !== channel) continue;
        paint.push(Buffer.from(payload));
        const credit = Buffer.alloc(4);
        credit.writeUInt32LE(size, 0);
        socket.write(frame(channel, KIND_CREDIT, credit));
        clearTimeout(limit);
        clearTimeout(quiet);
        quiet = setTimeout(() => end(), QUIET_MS);
        longest ??= setTimeout(() => end(), PAINT_MS);
      }
    };

    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { framed: true } })}\n`,
      );
    });
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        feed();
      } catch (e) {
        end(e instanceof Error ? e : new HcError(String(e)));
      }
    });
    socket.on("error", (e) => end(e));
    socket.on("close", () =>
      end(
        paint.length > 0
          ? undefined
          : new HcError(`the connection closed before ${terminal} was painted`),
      ),
    );
  });
}
