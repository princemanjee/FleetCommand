// FleetView's client of the terminal bridge for a view that types: the Task panel's live shell (termshell.js),
// task P22.SS2.SH1.T2. `fleetctl term serve` serves a herdr-core terminal on a localhost WebSocket.
// P22.SS2.SH1.T3: the bridge is found the two ways termbridge.js has (the herdr API's fleet.bridge label first,
// then hc running `fleetctl term serve --detach`), on every connect and every reconnect, and the view says which
// one it used. A started bridge is detached: it outlives FleetView, and a reopened FleetView finds the same one.
// Wire format (src/term-bridge.ts): kind byte, 4-byte big-endian length, data. To us: OUTPUT 1, EXIT 2, HELLO 3,
// PING 4, SENT 7 (what became of a line, task P30.SS2.SH4.T13); from us: INPUT 5 (never sent by a look-only view), PING 4. A look-only view sends nothing but PING, so it
// can neither type nor resize (P1.SS2.SH1.T17).
import { WebSocket } from "websocket";
import { sleepMs } from "./lib.js";
import { connectBridge, bridgeUrl, takeFrames, concatBytes, asBytes, applyOutput, utf8, logWhy } from "./termbridge.js";

export const FRAME = { OUTPUT: 1, EXIT: 2, HELLO: 3, PING: 4, INPUT: 5, SENT: 7 };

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

// ------------------------------------------------------------ what is typed, until it is known to have arrived
// Task P30.SS2.SH4.T13: the owner, 28 Dec, "it doesnt work to type from PC to mac". A key typed while no bridge was
// connected was dropped, and a line the core refused was dropped too, both without a word. A view now keeps what is typed
// here: it waits while no bridge is connected and goes in order once one is, and each line sent is held until the bridge
// says what became of it. A line is sent again only when it is sure that it did not arrive.
/** With no bridge for this long, a line typed is said to be not sent. */
export const CONNECT_WAIT_MS = 30000;
/** A bridge started by an older fleetctl gives no answers: its lines count as sent after this long. */
const OLD_BRIDGE_MS = 2000;
/** The core holds a line for at most 60 s and its answer has 30 s to come (src/herdr/transport.ts); after this nobody can tell. */
const NO_ANSWER_MS = 95000;
/** A line the terminal has not taken after this long is named, so it does not seem gone. */
const SLOW_MS = 1500;

/** What a view says when a connection it had is gone. */
const CUT = "the connection was cut";

/** What is typed, cut into keys: an arrow key's three characters are one. */
const keysOf = (text) => String(text ?? "").match(/\u001b\[[\s\S]|[\s\S]/gu) ?? [];
/** Whether the bridge does something at this key (src/term-bridge.ts handleInput), with `line` typed before it. */
export function keyActs(line, k) {
  if (k === "\r" || k === "\u0003") return true;
  if (k === "\t" || k === "\u001b") return line === "";
  if (k.length === 3) return line === "" && "ABCDHF".includes(k[2]);
  return k >= "\u0001" && k <= "\u001a" && k !== "\b";
}
const KEY_NAMES = { "\r": "Enter", "\t": "Tab", "\u001b": "Esc", "\u001b[A": "Up", "\u001b[B": "Down", "\u001b[C": "Right", "\u001b[D": "Left", "\u001b[H": "Home", "\u001b[F": "End" };
const keyName = (k) => KEY_NAMES[k] ?? `Ctrl+${String.fromCharCode(k.charCodeAt(0) + 64)}`;
/** What a key that acts sends: `text` to send it again, `name` to say it. */
const lineOf = (line, k) => (k === "\r" && line !== "" ? { text: `${line}\r`, name: line } : { text: k, name: keyName(k) });

export class TypedLines {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.waiting = []; // keys not yet written to a bridge
    this.line = ""; // on this connection: typed, no Enter yet (the bridge holds the same line)
    this.sent = []; // written, no answer yet: { n, text, name, at }
    this.notSent = []; // sure not to have arrived: { text, name, why, kind }
    this.unsure = []; // nobody can tell: { n, conn, text, name }
    this.ws = null;
    this.conn = 0;
    this.n = 0;
    this.busy = null;
    this.answers = false;
    this.down = false; // no bridge came in time: a line typed now is not sent
    this.why = null;
    this.since = now();
    this.rev = 0; // moves with every change, so a view knows when to draw
  }

  /** The line being typed, its Enter not pressed. */
  get draft() { return this.waiting.reduce((line, k) => draftAfter(line, k), this.line); }

  /** The lines and keys that wait for a bridge, in order. */
  held() {
    const out = [];
    let line = this.line;
    for (const k of this.waiting) { if (keyActs(line, k)) out.push(lineOf(line, k)); line = draftAfter(line, k); }
    return out;
  }

  /** What is drawn at the prompt: the lines that wait for a bridge, then the one being typed. */
  shown() {
    const held = this.ws ? [] : this.held();
    return `${held.map((x) => (x.name === "Enter" ? "\u23ce " : `${x.name} \u23ce `)).join("")}${this.draft}`;
  }

  type(text) {
    for (const k of keysOf(String(text ?? "").replace(/\r\n?|\n/g, "\r"))) {
      if (k === "\u007f" || k === "\b") {
        const last = this.waiting[this.waiting.length - 1];
        if (last !== undefined && last >= " " && last !== "\u007f") { this.waiting.pop(); continue; }
        if (this.draft === "") continue;
      }
      this.waiting.push(k);
    }
    if (this.ws) this.flush();
    else if (this.down) this.sweep();
    this.rev++;
  }

  // One write at a time (task P10.SS1.SH1.T213): in the proof window the app's socket kept the first 8 writes of a quick
  // burst and lost the rest. What is typed while a write is out goes in the next frame. A frame ends at a key that acts,
  // so the bridge's answer to a frame is about one line.
  async flush() {
    const ws = this.ws;
    if (!ws || this.busy === ws) return;
    this.busy = ws;
    while (this.ws === ws && this.waiting.length > 0) {
      let text = "", entry = null;
      while (this.waiting.length > 0 && entry === null) {
        const k = this.waiting.shift();
        if (keyActs(this.line, k)) entry = { ...lineOf(this.line, k), conn: this.conn, at: this.now() };
        this.line = draftAfter(this.line, k);
        text += k;
      }
      const n = ++this.n;
      if (entry) this.sent.push(Object.assign(entry, { n }));
      try { await ws.write(encodeFrame(FRAME.INPUT, text)); } catch (e) {
        // Not written whole, so the bridge never read it: it waits for the next connection.
        logWhy(e);
        if (this.ws === ws) {
          this.sent = this.sent.filter((x) => x !== entry);
          this.waiting = [...keysOf(this.line), ...keysOf(entry?.text), ...this.waiting];
          this.line = "";
          this.dropped(ws);
          try { ws.close()?.catch?.(() => {}); } catch {}
        } else if (entry && this.unsure.includes(entry)) {
          this.unsure = this.unsure.filter((x) => x !== entry);
          this.notSent.push({ ...entry, why: CUT });
        }
        this.rev++;
      }
    }
    if (this.busy === ws) this.busy = null;
  }

  connected(ws) {
    this.ws = ws;
    this.conn++;
    this.n = 0;
    this.line = "";
    this.answers = false;
    this.down = false;
    this.why = null;
    this.rev++;
    this.flush();
  }

  /** The bridge's HELLO: whether it answers for each line. */
  hello(h) { this.answers = h?.answers === true; }

  /** The bridge's SENT: what became of the line that input frame `n` ended. */
  answer(said) {
    const mine = (x) => x.conn === this.conn && x.n === said?.n;
    const entry = this.sent.find(mine) ?? this.unsure.find(mine);
    if (!entry) return;
    this.sent = this.sent.filter((x) => x !== entry);
    this.unsure = this.unsure.filter((x) => x !== entry);
    if (!said.ok) {
      logWhy(said.why);
      (said.sure ? this.notSent : this.unsure).push({ ...entry, why: REFUSALS[said.kind] ?? "the terminal refused it" });
    }
    this.rev++;
  }

  /** The connection went. The line with no Enter yet never reached the terminal, so it waits again; one that went and has no answer may have arrived. */
  dropped(ws) {
    if (!this.ws || ws !== this.ws) return;
    this.tick();
    this.ws = null;
    this.unsure.push(...this.sent);
    this.sent = [];
    this.waiting = [...keysOf(this.line), ...this.waiting];
    this.line = "";
    this.since = this.now();
    this.why = CUT;
    this.rev++;
  }

  /** No bridge comes: the lines that wait are not sent, and stay so until the person sends them again. `why`: in plain words. */
  giveUp(why, plain = "there is no connection") {
    this.down = true;
    this.why = this.why ?? why;
    this.plain = plain; // the red line's own reason
    this.sweep();
    this.rev++;
  }
  sweep() {
    let line = "", keep = [];
    for (const k of this.waiting) {
      if (keyActs(line, k)) this.notSent.push({ ...lineOf(line, k), why: this.plain });
      else keep.push(k);
      line = draftAfter(line, k);
      if (k === "\r" || k === "\u0003") keep = [];
    }
    this.waiting = keep;
  }

  /** What only time tells. A view calls it a few times a second. */
  tick() {
    const now = this.now();
    if (!this.ws && !this.down && now - this.since >= CONNECT_WAIT_MS) this.giveUp(`no connection after ${Math.round(CONNECT_WAIT_MS / 1000)} s`);
    const old = this.sent.filter((x) => now - x.at >= (this.answers ? NO_ANSWER_MS : OLD_BRIDGE_MS));
    if (old.length > 0) {
      this.sent = this.sent.filter((x) => !old.includes(x));
      if (this.answers) this.unsure.push(...old);
      this.rev++;
    }
    const slow = this.slow().length;
    if (slow !== this.wasSlow) { this.wasSlow = slow; this.rev++; }
  }
  slow() { return this.answers ? this.sent.filter((x) => this.now() - x.at >= SLOW_MS) : []; }

  /** The person's "Send again": the lines that did not arrive go first, then the line being typed. */
  sendAgain() {
    const texts = this.notSent.flatMap((x) => keysOf(x.text));
    this.notSent = [];
    // The bridge holds the line being typed: it is taken back, and typed again after them.
    if (this.ws && texts.length > 0) this.waiting = [...Array(this.line.length).fill("\u007f"), ...texts, ...keysOf(this.line), ...this.waiting];
    else this.waiting = [...texts, ...this.waiting];
    this.down = false;
    this.since = this.now();
    this.rev++;
    this.flush();
  }
  clear() { this.notSent = []; this.unsure = []; this.rev++; }
}

const quoted = (list) => {
  const say = (x) => `"${x.name.length > 60 ? `${x.name.slice(0, 60)}\u2026` : x.name}"`;
  return `${list.slice(0, 3).map(say).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;
};
/** Why the core did not type a line, by the kind of its refusal (src/term-bridge.ts inputFate). */
const REFUSALS = {
  blocked: "the agent asks a question and takes no line until it is answered. Answer it with the arrow keys and Enter, or leave it with Esc",
  finished: "the terminal has finished",
  not_found: "the terminal is gone",
  machine_unknown: "its machine is not known here",
};
/** What a view says about the typed lines: [{ tone: "bad" | "warn" | "dim", text }]. */
export function typedNotes(typed) {
  const out = [];
  if (typed.notSent.length > 0) {
    const why = typed.notSent[typed.notSent.length - 1].why;
    out.push({ tone: "bad", text: `NOT sent: ${quoted(typed.notSent)}${why ? ` (${why})` : ""}.` });
  }
  if (typed.unsure.length > 0) out.push({ tone: "bad", text: `Not known whether it arrived: ${quoted(typed.unsure)}. Look at the screen before you type it again.` });
  const held = typed.ws ? [] : typed.held();
  if (held.length > 0) out.push({ tone: "warn", text: `Not sent yet: ${quoted(held)}. It goes once connected.` });
  const slow = typed.slow();
  if (slow.length > 0) out.push({ tone: "dim", text: `Waiting for the terminal to take ${quoted(slow)}.` });
  return out;
}
/** The line under a view's title while no bridge is connected. */
export function connectingNote(typed) {
  if (typed.down) return `Not connected${typed.why ? ` (${typed.why})` : ""}. A line typed now is not sent.`;
  return `Connecting: what you type is kept and sent.${typed.why ? ` ${typed.why[0].toUpperCase()}${typed.why.slice(1)}.` : ""}`;
}

// How a view reaches the bridge for `addr`: each connect goes through connectBridge (herdr API, then hc).
export function ensureBridge(addr, { lookOnly, deps } = {}) {
  return { addr, lookOnly: Boolean(lookOnly), deps: deps ?? {} };
}

// One live view: connects, keeps the screen, reconnects from its offset. `onChange` runs after each change.
// `info` is what ensureBridge gives, or a fixed { url, token } (a test, or a bridge found some other way).
export class BridgeView {
  constructor(info, { lookOnly, onChange, typed }) {
    this.info = info; this.lookOnly = lookOnly; this.onChange = onChange;
    this.screen = new Uint8Array(0); this.text = ""; this.offset = 0;
    this.exit = null; this.err = null; this.closed = false; this.sock = null;
    this.live = false; this.path = null; this.failed = null;
    this.typed = typed ?? new TypedLines();
    this.token = null; this.turn = 0;
  }
  get draft() { return this.typed.draft; }
  async open() {
    const i = this.info;
    if (i?.url) return { ws: await WebSocket.connect(`${i.url}?token=${encodeURIComponent(i.token)}&offset=${this.offset}`), token: i.token, path: this.path, failed: this.failed };
    const c = await connectBridge(i.addr, i.lookOnly, { sleep: sleepMs, ...i.deps, offset: (token) => (token === this.token ? this.offset : 0) });
    return c;
  }
  async run() {
    const turn = ++this.turn; // "Send again" starts a new run; one that still waits for its bridge ends
    const over = () => this.closed || turn !== this.turn;
    let failures = 0;
    while (!over() && !this.exit && failures < 5) {
      let sock = null;
      try {
        const c = await this.open();
        if (over()) { try { c.ws.close()?.catch?.(() => {}); } catch {} return; }
        sock = this.sock = c.ws;
        this.path = c.path; this.failed = c.failed;
        if (c.token !== this.token) { this.token = c.token; this.offset = 0; this.screen = new Uint8Array(0); }
        this.live = true; this.err = null; failures = 0;
        if (!this.lookOnly) this.typed.connected(sock);
        this.onChange?.();
        const reader = new FrameReader();
        while (!over()) {
          const msg = await sock.read();
          const bytes = asBytes(msg);
          if (bytes === null) { this.err = `a bridge message FleetView cannot read (${typeof msg})`; this.onChange?.(); continue; }
          for (const f of reader.push(bytes)) this.frame(f);
          this.onChange?.();
          if (this.exit) break;
        }
      } catch (e) {
        if (over()) break;
        failures++;
        this.err = logWhy(e);
      }
      if (over()) break;
      this.live = false;
      this.typed.dropped(sock);
      if (this.exit) this.typed.giveUp("the shell ended", "the shell ended");
      this.onChange?.();
      if (!this.exit) await sleepMs(Math.min(5000, 500 * 2 ** failures));
    }
    if (!over() && !this.exit) { this.typed.giveUp("no connection could be made"); this.onChange?.(); }
  }
  /** The person's "Send again": over the connection there is, else over a new one. */
  again() {
    this.typed.sendAgain();
    if (!this.live && !this.exit) this.run();
  }
  frame(f) {
    if (f.kind === FRAME.OUTPUT) {
      this.offset += f.data.length;
      this.screen = applyOutput(this.screen, f.data); // RIS (ESC c) starts the screen over
      this.text = utf8(this.screen);
    } else if (f.kind === FRAME.HELLO) {
      const h = parseJson(utf8(f.data));
      if (h && typeof h.offset === "number") this.offset = h.offset;
      this.typed.hello(h);
    } else if (f.kind === FRAME.SENT) {
      this.typed.answer(parseJson(utf8(f.data)));
    } else if (f.kind === FRAME.EXIT) {
      this.exit = parseJson(utf8(f.data)) ?? {};
    } else if (f.kind === FRAME.PING) {
      this.sock?.write(encodeFrame(FRAME.PING, f.data)).catch(() => {});
    }
  }
  // Typing: refused here too when look-only, as the bridge refuses it. With no connection it is kept (TypedLines).
  send(text) {
    if (this.lookOnly || this.exit) return false;
    this.typed.type(text);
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
