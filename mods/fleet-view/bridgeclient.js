// FleetView's client of the terminal bridge for a view that types: the Task panel's live shell (termshell.js),
// task P22.SS2.SH1.T2. `fleetctl term serve` serves a herdr-core terminal on a localhost WebSocket.
// P22.SS2.SH1.T3: the bridge is found the two ways termbridge.js has (the herdr API's fleet.bridge label first,
// then hc running `fleetctl term serve --detach`), on every connect and every reconnect, and the view says which
// one it used. A started bridge is detached: it outlives FleetView, and a reopened FleetView finds the same one.
// Wire format (src/term-bridge.ts): kind byte, 4-byte big-endian length, data. To us: OUTPUT 1, EXIT 2, HELLO 3,
// PING 4; from us: INPUT 5 (never sent by a look-only view), PING 4. A look-only view sends nothing but PING, so it
// can neither type nor resize (P1.SS2.SH1.T17).
import { WebSocket } from "websocket";
import { sleepMs } from "./lib.js";
import { connectBridge, bridgeUrl, takeFrames, concatBytes, asBytes, applyOutput, utf8 } from "./termbridge.js";

export const FRAME = { OUTPUT: 1, EXIT: 2, HELLO: 3, PING: 4, INPUT: 5 };

export function encodeFrame(kind, data) {
  const body = asBytes(data) ?? new Uint8Array(0);
  const out = new Uint8Array(5 + body.length);
  out[0] = kind;
  out[1] = (body.length >>> 24) & 0xff; out[2] = (body.length >>> 16) & 0xff;
  out[3] = (body.length >>> 8) & 0xff; out[4] = body.length & 0xff;
  out.set(body, 5);
  return out;
}

// Frames can split or join across WebSocket messages; push bytes in, take whole frames out.
export class FrameReader {
  constructor() { this.buf = new Uint8Array(0); }
  push(bytes) {
    const got = takeFrames(concatBytes(this.buf, bytes));
    this.buf = got.rest;
    return got.frames;
  }
}

const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

// How a view reaches the bridge for `addr`: each connect goes through connectBridge (herdr API, then hc).
export function ensureBridge(addr, { lookOnly, deps } = {}) {
  return { addr, lookOnly: Boolean(lookOnly), deps: deps ?? {} };
}

// One live view: connects, keeps the screen, reconnects from its offset. `onChange` runs after each change.
// `info` is what ensureBridge gives, or a fixed { url, token } (a test, or a bridge found some other way).
export class BridgeView {
  constructor(info, { lookOnly, onChange }) {
    this.info = info; this.lookOnly = lookOnly; this.onChange = onChange;
    this.screen = new Uint8Array(0); this.text = ""; this.offset = 0;
    this.exit = null; this.err = null; this.closed = false; this.sock = null;
    this.live = false; this.path = null; this.failed = null;
  }
  async open() {
    const i = this.info;
    if (i?.url) return WebSocket.connect(`${i.url}?token=${encodeURIComponent(i.token)}&offset=${this.offset}`);
    const c = await connectBridge(i.addr, i.lookOnly, { sleep: sleepMs, ...i.deps, offset: this.offset });
    this.path = c.path; this.failed = c.failed;
    return c.ws;
  }
  async run() {
    let failures = 0;
    while (!this.closed && !this.exit && failures < 5) {
      try {
        this.sock = await this.open();
        this.live = true; this.err = null; failures = 0;
        this.onChange?.();
        const reader = new FrameReader();
        while (!this.closed) {
          const msg = await this.sock.read();
          const bytes = asBytes(msg);
          if (bytes === null) { this.err = `a bridge message FleetView cannot read (${typeof msg})`; this.onChange?.(); continue; }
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
    if (f.kind === FRAME.OUTPUT) {
      this.offset += f.data.length;
      this.screen = applyOutput(this.screen, f.data); // RIS (ESC c) starts the screen over
      this.text = utf8(this.screen);
    } else if (f.kind === FRAME.HELLO) {
      const h = parseJson(utf8(f.data));
      if (h && typeof h.offset === "number") this.offset = h.offset;
    } else if (f.kind === FRAME.EXIT) {
      this.exit = parseJson(utf8(f.data)) ?? {};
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

export { bridgeUrl };
