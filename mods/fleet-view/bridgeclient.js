// FleetView's client of the terminal bridge (task P22.SS2.SH1.T2): `fleetctl term serve` serves a herdr-core
// terminal on a localhost WebSocket; this file starts that server in a kept Herdr terminal (so it outlives
// FleetView and a reopened FleetView finds it again), connects, decodes the frames and keeps the text.
// Wire format (src/term-bridge.ts): kind byte, 4-byte big-endian length, data. To us: OUTPUT 1, EXIT 2, HELLO 3,
// PING 4; from us: INPUT 5 (never sent by a look-only view), PING 4. A look-only view sends nothing but PING, so it
// can neither type nor resize (P1.SS2.SH1.T17).
import { hc } from "herdr";
import { WebSocket } from "websocket";
import { fleetctlArgv, fleetctlBin, sleepMs } from "./lib.js";

export const FRAME = { OUTPUT: 1, EXIT: 2, HELLO: 3, PING: 4, INPUT: 5 };
const KEEP_CHARS = 400_000; // the text kept; the bridge itself replays up to 1 MiB
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

export function encodeFrame(kind, data) {
  const body = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const out = new Uint8Array(5 + body.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, body.length);
  out.set(body, 5);
  return out;
}

// Frames can split or join across WebSocket messages; push bytes in, take whole frames out.
export class FrameReader {
  constructor() { this.buf = new Uint8Array(0); }
  push(bytes) {
    const b = new Uint8Array(this.buf.length + bytes.length);
    b.set(this.buf); b.set(bytes, this.buf.length);
    this.buf = b;
    const out = [];
    while (this.buf.length >= 5) {
      const len = new DataView(this.buf.buffer, this.buf.byteOffset).getUint32(1);
      if (this.buf.length < 5 + len) break;
      out.push({ kind: this.buf[0], data: this.buf.slice(5, 5 + len) });
      this.buf = this.buf.slice(5 + len);
    }
    return out;
  }
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 40);
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
export const bridgeName = (addr, lookOnly) => `fv-bridge-${lookOnly ? "look" : "shell"}-${slug(addr)}`;

// The bridge's own line (`{"url":..,"token":..}`) from what its terminal shows.
export function bridgeInfoOf(text) {
  for (const line of String(text ?? "").split("\n")) {
    const j = line.trim().startsWith("{") ? parseJson(line.trim()) : null;
    if (j?.url && j?.token) return j;
  }
  return null;
}

// Starts (or finds) the bridge for `addr`. The server runs in a kept, parentless Herdr terminal named for the
// terminal it serves, so closing FleetView leaves it running and the next call finds the same one.
export async function ensureBridge(addr, { lookOnly }) {
  const name = bridgeName(addr, lookOnly);
  const got = parseJson((await hc(["get", name, "--json"]).catch(() => ({ stdout: "" }))).stdout);
  if (!got || got.state !== "live") {
    if (got) await hc(["rm", name]).catch(() => {});
    const argv = [fleetctlBin(), ...fleetctlArgv(["term", "serve", "--terminal", addr, ...(lookOnly ? ["--look-only"] : []), "--json"])];
    const r = await hc(["run", "--bg", "--json", "--name", name, "--no-parent", "--outlive-parent", "--", ...argv]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "could not start the bridge").trim().split("\n")[0]);
  }
  for (let i = 0; i < 25; i++) {
    const r = await hc(["read", "--json", name]).catch(() => ({ code: 1, stdout: "" }));
    const info = bridgeInfoOf(r.code === 0 ? (parseJson(r.stdout)?.text ?? "") : "");
    if (info) return info;
    await sleepMs(300);
  }
  throw new Error("the bridge did not report a port");
}

// One live view: connects, keeps `text`, reconnects from its offset. `onChange` runs after each change.
export class BridgeView {
  constructor(info, { lookOnly, onChange }) {
    this.info = info; this.lookOnly = lookOnly; this.onChange = onChange;
    this.text = ""; this.offset = 0; this.exit = null; this.err = null; this.closed = false; this.sock = null;
    this.live = false;
  }
  async run() {
    let failures = 0;
    while (!this.closed && !this.exit && failures < 5) {
      try {
        const url = `${this.info.url}?token=${encodeURIComponent(this.info.token)}&offset=${this.offset}`;
        this.sock = await WebSocket.connect(url);
        this.live = true; this.err = null; failures = 0;
        const reader = new FrameReader();
        while (!this.closed) {
          const msg = await this.sock.read();
          const bytes = typeof msg === "string" ? new TextEncoder().encode(msg) : msg;
          for (const f of reader.push(bytes)) this.frame(f);
          this.onChange?.();
          if (this.exit) break;
        }
      } catch (e) {
        if (this.closed) break;
        failures++;
        this.err = String(e?.message ?? e);
      }
      this.live = false;
      this.onChange?.();
      if (!this.closed && !this.exit) await sleepMs(Math.min(5000, 500 * 2 ** failures));
    }
  }
  frame(f) {
    const dec = (d) => new TextDecoder().decode(d);
    if (f.kind === FRAME.OUTPUT) {
      this.offset += f.data.length;
      this.text = (this.text + dec(f.data).replace(ANSI, "")).slice(-KEEP_CHARS);
    } else if (f.kind === FRAME.HELLO) {
      const h = parseJson(dec(f.data));
      if (h && typeof h.offset === "number") this.offset = h.offset;
    } else if (f.kind === FRAME.EXIT) {
      this.exit = parseJson(dec(f.data)) ?? {};
    } else if (f.kind === FRAME.PING) {
      this.sock?.write(encodeFrame(FRAME.PING, f.data)).catch(() => {});
    }
  }
  // Typing: refused here too when look-only, as the bridge refuses it.
  send(text) {
    if (this.lookOnly || !this.sock || !this.live) return false;
    this.sock.write(encodeFrame(FRAME.INPUT, text)).catch(() => {});
    return true;
  }
  close() { this.closed = true; try { this.sock?.close(); } catch {} }
}
