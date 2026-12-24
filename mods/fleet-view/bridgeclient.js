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

// Typing goes out one write at a time (task P10.SS1.SH1.T213): in the proof window the app's socket kept the first
// 8 writes of a quick burst and lost the rest ("echo hi-t213" arrived as "echo hi-"). Text typed while a write is
// out waits and goes in the next frame, together. `write(text)` returns at once.
export function inputWriter(ws) {
  let pending = "";
  let busy = false;
  const flush = async () => {
    busy = true;
    while (pending !== "") {
      const chunk = pending;
      pending = "";
      try { await ws.write(encodeFrame(FRAME.INPUT, chunk)); } catch {}
    }
    busy = false;
  };
  return { write(text) { pending += String(text ?? ""); if (!busy) flush(); }, pending: () => pending };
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

// Task P10.SS1.SH1.T213: herdr-core has no call that types raw bytes (only `terminal.send`, a pasted line with
// Enter, and `terminal.keys`, named keys), so the bridge keeps the line being typed and sends it on Enter
// (src/term-bridge.ts handleInput). Nothing reached the screen until Enter, so typing looked dead. A view keeps
// the same line here, by the same rules, and draws it at the prompt. Returns the line after `text` is typed.
export function draftAfter(draft, text) {
  let line = String(draft ?? "");
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\r" || ch === "\n" || ch === "\u0003") line = "";
    else if (ch === "\u007f" || ch === "\b") line = line.slice(0, -1);
    else if (ch === "\t") { if (line !== "") line += "\t"; }
    else if (ch === "\u001b") { if (s[i + 1] === "[" && s[i + 2] !== undefined) i += 2; }
    else if (ch < " ") { /* another Ctrl key: pressed at once, the line stays */ }
    else line += ch;
  }
  return line;
}

// Pasted text as the bridge takes it: line breaks become Enter (\r\n and \n alike), other control characters go.
export function pasteText(text) {
  return String(text ?? "").replace(/\r\n?|\n/g, "\r").replace(/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f]/g, "");
}
const ARROWS = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", home: "\u001b[H", end: "\u001b[F" };
// What a key press types into a terminal, or null when it types nothing (the Task panel's shell and the peek).
export function keyText(e) {
  const k = String(e?.key ?? ""), m = e?.modifiers ?? {};
  if (m.platform) return null;
  if (m.control && /^[a-z]$/.test(k)) return String.fromCharCode(k.charCodeAt(0) - 96);
  if (k === "enter") return "\r";
  if (k === "backspace") return "\u007f";
  if (k === "tab") return m.shift ? "\u001b[Z" : "\t";
  if (k === "escape") return "\u001b";
  if (k === "space") return " ";
  if (k === "delete") return "\u001b[3~";
  if (ARROWS[k]) return ARROWS[k];
  const ch = e?.key_char ?? (k.length === 1 ? (m.shift ? k.toUpperCase() : k) : null);
  return ch && !m.alt ? String(ch) : null;
}

// The screen's rows with the typed line drawn after the last one (where the prompt is) and a cursor, so what is
// typed shows before Enter sends it. `cursor` false leaves the cursor off (not focused, not live).
export const CURSOR = "\u258f";
export function typedRows(lines, draft, cursor = true) {
  const rows = [...(lines ?? [])];
  const tail = `${String(draft ?? "").replace(/\t/g, "  ")}${cursor ? CURSOR : ""}`;
  if (tail === "") return rows;
  if (rows.length === 0) rows.push("");
  const last = rows[rows.length - 1];
  // A prompt with a right-aligned part (the PC's shell prompt ends its row with the battery and the time, 200
  // columns over): the typed line goes after the prompt, before that gap, not off the right edge. The core's text
  // has no cursor position, so the gap (three spaces or more, then text to the end) stands for it.
  const right = /^(.*?\S)( {3,}\S.*)$/.exec(last);
  if (right) rows[rows.length - 1] = `${right[1]} ${tail}${right[2]}`;
  else rows[rows.length - 1] = `${last}${last === "" || /\s$/.test(last) ? "" : " "}${tail}`;
  return rows;
}

// Ctrl+V, Cmd+V or Ctrl+Shift+V: paste the clipboard.
export const isPasteKey = (e) => {
  const k = String(e?.key ?? "").toLowerCase(), m = e?.modifiers ?? {};
  return k === "v" && Boolean(m.control || m.platform) && !m.alt;
};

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
    this.draft = ""; // the line typed and not yet sent (the bridge sends it on Enter)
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
        this.writer = inputWriter(this.sock);
        this.live = true; this.err = null; failures = 0;
        this.draft = ""; // a new connection is a new line on the bridge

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
    (this.writer ??= inputWriter(this.sock)).write(text);
    this.draft = draftAfter(this.draft, text);
    return true;
  }
  paste(text) { const t = pasteText(text); return t === "" ? false : this.send(t); }
  close() { this.closed = true; try { this.sock?.close(); } catch {} }
}

export { bridgeUrl };

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./bridgeclient.js";
import { registerMod } from "./modreg.js";
registerMod("bridgeclient", SELF_MOD);
