// The window's live values (task P26.SS3.SH1.T1; reworked by task P10.SS1.SH1.T231 to the owner's spec of 21 Dec 2026).
//
// The owner, 08:50: "all i wanted twas a data store wityh the vaalues chacherd so i would stop[ seeing brroken and
// bloank screeens and instead it always hgad the most reccentr information polled from the cerver updatyed efvery
// copupole m,inute3s or when it was clicked i mean RSSS feedss are that simple.. and work" (docs/decisions.md).
//
// So FleetView polls the live store (NATS with JetStream on the Mac) like a feed reader: every POLL_EVERY_MS, and at
// once when the owner clicks, it opens a WebSocket, signs in as this machine's window user, reads every key of the
// buckets the pages use in pages it asks for one after another (batched direct gets: a bucket keeps one message per
// key), reads the Ship's Log tail, and closes. Every value goes into one LiveValues, which lib.js holds as FleetView's
// source of fleet data; the pages draw from it at once, from live/last.json before the first poll. A poll that fails
// keeps every value and the pages say "as of <time>"; the next try follows in POLL_DOWN_MS. Every wait has a time
// limit, so nothing sits on a dead socket.
// Before this, one push consumer per bucket sent all ~17,000 values (13 MB) at once and then followed each change. The
// Herdr window's socket could not take the burst: the store logged "Write Error" or "Client Closed" for every try,
// and a window whose socket died part way waited forever on "loading" (the PC from 08:08 on 21 Dec 2026, the Mac too).
// Task P30.SS1.SH1.T74: between two polls the window keeps one link open and hears of a change within a second or two. The
// store sends no value by itself: for each stream the page reads the window asks for one notice (the headers of the next
// message that matters to the page, never its value), then reads what came after its place, as a poll does, and asks for
// the next notice. So a burst of any size is one notice and a few pages the window asks for. The poll stays the full check.
// After each poll that changed a value, the values are saved to <fleet home>/live/last.json, whole and by rename.
//
// No imports: the same file runs under Bun (tests, against a temporary nats-server) and in the Herdr mod runtime,
// which has no npm packages, no setTimeout and no TextDecoder. Everything that touches the world (the socket, the
// password, the clock, sleeping, files) comes in as a function; livestart.js passes the window's own.

import { headOf, keyMatches, summedCopies } from "./pagereads.js";

/** The key buckets the pages read (src/livestore-keys.ts BUCKETS), and the Ship's Log stream. */
export const BUCKETS = ["fleet", "agents", "decisions", "tasks", "spacedocks", "spend", "bugs", "assimilations"];
export const LOG_STREAM = "LOG";
/** The Ship's Log lines read by each poll. */
export const LOG_TAIL = 200;
/** The most Ship's Log lines held in memory. */
export const LOG_KEEP = 1000;
/** The first look back for one project's newest lines, in lines of the whole log; four times as far each time it is too few. */
export const LOG_LOOK_BACK = 2000;
// A line of the main chat, as the log holds it: the owner's, the First Mate's, the Orchestrator's or the Director's, or an approval.
const isMain = (v) => /^approval\./.test(v?.kind) || (v?.kind === "message.say" && ["ty", "first-mate", "director", "orchestrator"].includes(v.from));
const isMainLine = (data) => { try { return isMain(JSON.parse(data || "null")); } catch { return false; } };

/** A poll this often (the owner, 23 Dec: every 5 minutes; every 2 was needless load), and at once on a click. */
export const POLL_EVERY_MS = 300000;
/** After a poll that failed, the next one this soon, so a store that comes back is read within seconds. */
// Task P10.SS1.SH1.T230: 3 s, not 10 s: a store that came back after a drop was seen 5 to 10 s later, and the plan read
// after it waited for that.
export const POLL_DOWN_MS = 3000;
/** A poll ends when the store has sent nothing for this long, whatever it waits for; one whose answers come goes on. */
// Task P10.SS1.SH1.T227 (as T64 found): counted from the last read, not the start: many late answers are no broken link.
export const POLL_LIMIT_MS = 120000;
/** How long the store has to answer the sign-in, one request, or the next value of a page being read. */
export const ANSWER_MS = 10000;
/**
 * Task P10.SS1.SH1.T227: a wait fails only after this many ANSWER_MS in a row with no byte from the store. On a loaded PC a
 * timer runs before the data already waiting is read, so one quiet wait says nothing; a late timer still counts once.
 */
export const SILENT_WAITS = 3;
/** Task P10.SS1.SH1.T227: the window says the store is not answering only after this many failed polls in a row. */
export const DOWN_AFTER = 3;
/**
 * Task P30.SS1.SH1.T64: a store that sent nothing for this long is said to be silent (`quiet`), long before the poll fails;
 * the link stays, since an answer 15 s late still counts. One second over, so that such an answer is not told as silence.
 */
export const QUIET_MS = 16000;
/** Between polls the window looks this often whether the store is there, and waits this long for its first word. */
export const PROBE_EVERY_MS = 12000;
export const PROBE_WAIT_MS = 14000;
/** Task P30.SS1.SH1.T74: after a notice the window waits this long, since one write moves several streams at once. */
export const NOTICE_WAIT_MS = 150;
/** It reads for notices at most this often, however fast the store changes. */
export const FOLLOW_GAP_MS = 1000;
/**
 * Task P32.SS1.SH2.T17: every machine's watcher puts its state each 5 s, changed or not, and each one taken was a draw of
 * the whole window: about three a second with ten machines. In the trial this took 0.21 of a processor core before and
 * 0.09 after. A state that differs from the one shown only in its time and figures waits this long, or for the next real
 * change, and they go in together.
 * Well under the 60 s and more after which a page calls a machine quiet.
 */
export const BEAT_HOLD_MS = 15000;
const apartFromBeat = (m) => JSON.stringify({ ...m, watcher: { ...m.watcher, lastPassAt: 0 }, stats: 0, feed: 0 });
/** Whether `next` is the heartbeat after `shown`, and `shown` is recent enough to stay a while: else it goes in at once. */
const onlyBeat = (shown, next, now) =>
  Boolean(shown?.watcher && next?.watcher) && now - Date.parse(shown.watcher.lastPassAt) < 2 * BEAT_HOLD_MS && apartFromBeat(shown) === apartFromBeat(next);
/**
 * Task P32.SS1.SH2.T23: a project's listing is put again at each write of its plan, with another `planAt` and nothing else, and its
 * activity with other `seen` marks; no page shows either by itself. Such a value waits this long, or for the next real change.
 */
export const TIMES_HOLD_MS = 60000;
const UNSEEN = { listing: "planAt", activity: "seen" };
const onlyTimes = (bucket, key, shown, next) => {
  const f = bucket === "spacedocks" ? UNSEEN[key.slice(key.lastIndexOf(".") + 1)] : null;
  return Boolean(f && shown?.[f] && next?.[f]) && JSON.stringify({ ...shown, [f]: 0 }) === JSON.stringify({ ...next, [f]: 0 });
};
/** A quiet link is asked for a sign of life this often (6 bytes); under PROBE_EVERY_MS, so no probe connects beside it. */
export const KEEP_MS = 10000;
/** How often a quiet link tells the window that its values are still current ("as of" moves on; one draw). */
export const TELL_MS = 60000;
/** A follower that gave no sign for this long was cut off by the runtime: another one starts. */
export const FOLLOW_LOST_MS = 120000;
/** More patterns than this on one stream are asked for as the whole stream. */
export const NOTICE_FILTERS = 50;

/** Whether every key of pattern `b` is one of pattern `a`; and whether some key can be one of both. */
const covers = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === ">") return b.length > i;
    if (b[i] === undefined || b[i] === ">" || (a[i] !== "*" && a[i] !== b[i])) return false;
  }
  return a.length === b.length;
};
const meets = (a, b) => {
  for (let i = 0; i < a.length && i < b.length; i++) {
    if (a[i] === ">" || b[i] === ">") return true;
    if (a[i] !== "*" && b[i] !== "*" && a[i] !== b[i]) return false;
  }
  return a.length === b.length;
};
/** The patterns of one stream's notice: none inside another (the store refuses two that share a key), else all of it. */
export function noticeFilters(filters) {
  const all = [...new Set(filters)].map((f) => f.split("."));
  if (all.length > NOTICE_FILTERS) return [">"];
  const kept = all.filter((f, i) => !all.some((g, j) => i !== j && covers(g, f)));
  if (kept.some((f, i) => kept.some((g, j) => j > i && meets(f, g)))) return [">"];
  return kept.map((f) => f.join(".")).sort();
}

/** The place in its stream of a message a consumer sent, from its reply subject ($JS.ACK..., see pendingOf), or 0. */
export function noticeSeq(reply) {
  const t = String(reply ?? "").split(".");
  return Number(t.length === 9 ? t[5] : t.length >= 12 ? t[7] : 0) || 0;
}

/** One page of a bucket: at most this many values, and about this many bytes. */
export const PAGE_BATCH = 400;
export const PAGE_BYTES = 256 * 1024;
/** Exact keys asked for in one batched get. */
export const KEYS_BATCH = 100;
export const SAVE_EVERY_MS = 5000;

// ---------------------------------------------------------------------------------------------------------------
// UTF-8 by hand (the mod runtime has no TextEncoder or TextDecoder).

export function utf8Encode(s) {
  const str = String(s);
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

export function utf8Decode(bytes, start = 0, end = bytes.length) {
  let out = "";
  let chunk = [];
  const flush = () => { out += String.fromCharCode.apply(null, chunk); chunk = []; };
  for (let i = start; i < end; ) {
    const b = bytes[i];
    let cp = 0xfffd, len = 1;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b < 0xe0) len = 2;
    else if (b >= 0xe0 && b < 0xf0) len = 3;
    else if (b >= 0xf0 && b < 0xf5) len = 4;
    if (len > 1) {
      if (i + len > end) { cp = 0xfffd; len = end - i; }
      else {
        cp = b & (0xff >> (len + 1));
        for (let k = 1; k < len; k++) {
          const x = bytes[i + k];
          if ((x & 0xc0) !== 0x80) { cp = 0xfffd; len = k; break; }
          cp = (cp << 6) | (x & 63);
        }
      }
    }
    i += len;
    if (cp >= 0x10000) { cp -= 0x10000; chunk.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023)); }
    else chunk.push(cp);
    if (chunk.length > 8000) flush();
  }
  flush();
  return out;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Decode base64 text to UTF-8 (no Buffer/atob in the Herdr mod runtime). */
export function decodeBase64Utf8(b64) {
  const s = String(b64 || "").replace(/[^A-Za-z0-9+/]/g, "");
  const out = [];
  for (let i = 0; i < s.length; i += 4) {
    const a = B64_CHARS.indexOf(s[i]);
    const b = B64_CHARS.indexOf(s[i + 1]);
    const c = i + 2 < s.length ? B64_CHARS.indexOf(s[i + 2]) : -1;
    const d = i + 3 < s.length ? B64_CHARS.indexOf(s[i + 3]) : -1;
    if (a < 0 || b < 0) break;
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) out.push(((c & 3) << 6) | d);
  }
  return utf8Decode(Uint8Array.from(out));
}

function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === "string") return utf8Encode(data);
  if (data && typeof data === "object" && Number.isInteger(data.length)) return Uint8Array.from(data);
  return new Uint8Array(0);
}

// ---------------------------------------------------------------------------------------------------------------
// The protocol: frames from the server cut into operations. WebSocket messages may split or join them.

/**
 * Push bytes in, take whole operations out:
 * { op: "INFO", info } | { op: "MSG", subject, sid, reply, headers, status, data } | { op: "PING" } | { op: "PONG" }
 * | { op: "OK" } | { op: "ERR", text }. `data` is the payload as text, `headers` the header lines of an HMSG.
 */
export class NatsParser {
  constructor() { this.buf = new Uint8Array(0); }
  push(data) {
    const bytes = asBytes(data);
    if (this.buf.length === 0) this.buf = bytes;
    else { const b = new Uint8Array(this.buf.length + bytes.length); b.set(this.buf, 0); b.set(bytes, this.buf.length); this.buf = b; }
    const ops = [];
    const buf = this.buf;
    let at = 0;
    for (;;) {
      const eol = findCrlf(buf, at);
      if (eol < 0) break;
      const line = utf8Decode(buf, at, eol);
      const sp = line.indexOf(" ");
      const op = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
      if (op === "MSG" || op === "HMSG") {
        const parts = line.split(" ").filter((x) => x !== "");
        const total = Number(parts[parts.length - 1]);
        const hdr = op === "HMSG" ? Number(parts[parts.length - 2]) : 0;
        const fixed = op === "HMSG" ? 5 : 4;
        const need = eol + 2 + total + 2;
        if (buf.length < need) break;
        const body = eol + 2;
        let headers = null, status = null;
        if (op === "HMSG") {
          const head = utf8Decode(buf, body, body + hdr);
          headers = head.split("\r\n").slice(1).filter((x) => x !== "");
          const m = /^NATS\/1\.0\s+(\d+)/.exec(head);
          if (m) status = Number(m[1]);
        }
        ops.push({
          op: "MSG",
          subject: parts[1],
          sid: parts[2],
          reply: parts.length > fixed ? parts[3] : null,
          headers,
          status,
          data: utf8Decode(buf, body + hdr, body + total),
        });
        at = need;
        continue;
      }
      at = eol + 2;
      if (op === "INFO") {
        let info = {};
        try { info = JSON.parse(line.slice(5)); } catch {}
        ops.push({ op: "INFO", info });
      } else if (op === "PING") ops.push({ op: "PING" });
      else if (op === "PONG") ops.push({ op: "PONG" });
      else if (op === "+OK") ops.push({ op: "OK" });
      else if (op === "-ERR") ops.push({ op: "ERR", text: line.slice(5).trim().replace(/^'|'$/g, "") });
    }
    this.buf = at === 0 ? buf : buf.subarray(at);
    if (this.buf.length === 0) this.buf = new Uint8Array(0);
    return ops;
  }
}

function findCrlf(b, from) {
  for (let i = from; i + 1 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10) return i;
  return -1;
}

/** The value of one header (`KV-Operation: DEL`), or null. */
export function headerOf(headers, name) {
  const want = String(name).toLowerCase();
  for (const h of headers ?? []) {
    const c = h.indexOf(":");
    if (c > 0 && h.slice(0, c).trim().toLowerCase() === want) return h.slice(c + 1).trim();
  }
  return null;
}

/** Messages still to come on a consumer, from its delivery's reply subject ($JS.ACK...), or null. */
export function pendingOf(reply) {
  if (!reply || !reply.startsWith("$JS.ACK.")) return null;
  const t = reply.split(".");
  // v1: $JS.ACK.<stream>.<consumer>.<delivered>.<sseq>.<cseq>.<time>.<pending>
  // v2: $JS.ACK.<domain>.<account>.<stream>.<consumer>.<delivered>.<sseq>.<cseq>.<time>.<pending>.<token>
  const n = Number(t.length === 9 ? t[8] : t.length >= 12 ? t[10] : NaN);
  return Number.isFinite(n) ? n : null;
}

// Supervisor's message 15: two 32-bit FNV-1a passes (different seeds) and the length, so a change is told without
// keeping the value's text: the raw texts were a second copy of every value in the window's memory.
export function textSig(text) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13);
  }
  return `${text.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

function parseValue(text) {
  if (text === "") return "";
  try { return JSON.parse(text); } catch { return text; }
}

// ---------------------------------------------------------------------------------------------------------------
// What the window holds.

/** Every value the live connection brought, by bucket and key. lib.js holds the one copy FleetView reads. */
export class LiveValues {
  constructor() {
    this.buckets = new Map();
    this.rev = 0;
    /** How many changes each bucket has had: a page that reads some buckets only redraws when one of those moved. */
    this.bucketRevs = {};
    /** When the last change arrived (ms), for the pages' "as of" note. */
    this.asOf = null;
    /** Task P10.SS1.SH1.T231: every key of every bucket was read once (a first load that finished, or a whole saved copy). */
    this.complete = false;
    /** Task P10.SS1.SH1.T230: each scoped read's progress by its id: { plan, machine, bucket, filter, left, done }. */
    this.progress = new Map();
    /**
     * Task P30.SS1.SH1.T60: the plans and project lists of a store that was started again, by "<bucket>|<filter>", until it is
     * proven whole: { kept }, the keys here that it does not have (yet), or null while it is read.
     */
    this.refill = new Map();
    this.listeners = new Set();
  }
  bucket(name) {
    let m = this.buckets.get(name);
    if (!m) this.buckets.set(name, (m = new Map()));
    return m;
  }
  /** A number that changes whenever one of `buckets` changes (the sum of their change counts). */
  revOf(...buckets) { let n = 0; for (const b of buckets) n += this.bucketRevs[b] ?? 0; return n; }
  get(bucket, key) { return this.buckets.get(bucket)?.get(key); }
  has(bucket, key) { return Boolean(this.buckets.get(bucket)?.has(key)); }
  keys(bucket) { return [...(this.buckets.get(bucket)?.keys() ?? [])]; }
  entries(bucket) { return [...(this.buckets.get(bucket)?.entries() ?? [])]; }
  size() { let n = 0; for (const m of this.buckets.values()) n += m.size; return n; }
  /** Put a value, or remove the key when `value` is undefined. `at` is when it arrived. */
  set(bucket, key, value, at) {
    const m = this.bucket(bucket);
    if (value === undefined) { if (!m.delete(key)) return; } else m.set(key, value);
    this.rev++;
    this.bucketRevs[bucket] = (this.bucketRevs[bucket] ?? 0) + 1;
    if (at != null) this.asOf = at;
    for (const f of this.listeners) { try { f(bucket, key, value); } catch {} }
  }
  onChange(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  /** What live/last.json holds. */
  toJSON(savedAt) {
    const buckets = {};
    for (const [b, m] of this.buckets) { const o = (buckets[b] = {}); for (const [k, v] of m) o[k] = v; }
    return { savedAt: savedAt == null ? null : new Date(savedAt).toISOString(), asOf: this.asOf == null ? null : new Date(this.asOf).toISOString(), complete: this.complete, buckets };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Saving at most every 5 s. The file itself is written whole by rename: livestart.js writes a new file and
// `fleetctl screen live-save` (src/screen-helpers.ts) renames it over live/last.json.

/** The name of one save's new file in the fleet home, before `fleetctl screen live-save` renames it. */
export function liveTmpName(now = Date.now()) {
  return `live-last.${Math.floor(now).toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`;
}

// The window's writeTextFile and readTextFile refuse a file over 1 MiB, and the real values are 16 MB (task
// P10.SS1.SH1.T231: every save failed, so a restarted window drew blank pages). A long copy is saved as parts, and
// last.json is then a small index of them; `fleetctl screen live-save` moves the parts in before the index.

/** Characters in one part: under 1 MiB as UTF-8 even at three bytes a character. */
export const PART_CHARS = 300000;

/**
 * The files one save writes into the fleet home, in order: `[{ name, text }]`, the last one named `tmp` (a
 * liveTmpName) and given to `screen live-save`.
 */
export function savedFiles(text, tmp) {
  if (text.length <= PART_CHARS) return [{ name: tmp, text }];
  const id = tmp.slice("live-last.".length, -".tmp".length);
  const parts = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + PART_CHARS, text.length);
    // Never cut between the two halves of one character.
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last < 0xdc00) end--;
    parts.push({ name: `live-last.${id}.${parts.length}.tmp`, text: text.slice(at, end) });
    at = end;
  }
  return [...parts, { name: tmp, text: JSON.stringify({ liveParts: parts.length, id }) }];
}

/**
 * The saved copy's text: `read(name)` resolves with a file of <fleet home>/live, or null. Null when there is none, or
 * a part stays missing (a save that replaced it mid-read is read again).
 */
export async function readSaved(read) {
  for (let tries = 0; tries < 3; tries++) {
    const text = await read("last.json");
    if (text == null || !text.startsWith('{"liveParts":')) return text ?? null;
    const { liveParts, id } = JSON.parse(text);
    const parts = [];
    for (let n = 0; n < liveParts; n++) {
      const part = await read(`part.${id}.${n}.json`);
      if (part == null) break;
      parts.push(part);
    }
    if (parts.length === liveParts) return parts.join("");
  }
  return null;
}

/**
 * Saves at most every `every` ms: a change saves at once when the last save is older, else one save is kept for when
 * the time is up. `save()` writes; `sleep(ms)` waits.
 */
export function createSaver({ save, sleep, now = Date.now, every = SAVE_EVERY_MS }) {
  let last = -Infinity, waiting = false, busy = false, dirty = false;
  const run = async () => {
    busy = true;
    try {
      while (dirty) {
        dirty = false;
        last = now();
        try { await save(); } catch {}
      }
    } finally { busy = false; }
  };
  return {
    changed() {
      dirty = true;
      if (busy || waiting) return;
      const left = last + every - now();
      if (left <= 0) { run(); return; }
      waiting = true;
      Promise.resolve(sleep(left)).then(() => { waiting = false; if (dirty && !busy) return run(); });
    },
    get lastAt() { return last; },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Starting: only where `fleetctl livestore join` has run.

/** The join record (<fleet home>/live-store/join.json) as { machine, host, wsPort }, or null when absent or unreadable. */
export function parseJoin(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  let j;
  try { j = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return null; }
  if (!j || typeof j.machine !== "string" || !j.machine || typeof j.host !== "string" || !j.host) return null;
  return { machine: j.machine, host: j.host, wsPort: Number(j.wsPort) > 0 ? Number(j.wsPort) : 8080 };
}

/**
 * Task P27.SS1.SH2.T2: the join record with the address of the machine whose store is in charge now, for a store with a
 * backup (<fleet home>/live-store/charge.json, which fleetctl keeps). `term` is 0 for a store without one.
 */
export function joinNow(text, chargeText) {
  const j = parseJoin(text);
  let c = null;
  try { c = JSON.parse(String(chargeText ?? "").replace(/^\uFEFF/, "")); } catch {}
  if (!j || typeof c?.host !== "string" || !c.host || !(Number(c.term) > 0)) return j;
  return { ...j, host: c.host, wsPort: Number(c.wsPort) > 0 ? Number(c.wsPort) : j.wsPort, term: Number(c.term) };
}

/** A store on this computer only (127.0.0.1, ::1, localhost). */
export const isLoopbackHost = (host) => /^(127\.\d+\.\d+\.\d+|::1|\[::1\]|localhost)$/i.test(String(host ?? "").trim());

/** A folder under the machine's temporary folder, where proofs and tests make their homes. */
export function temporaryFolder(path) {
  const p = String(path ?? "").replace(/\\/g, "/").toLowerCase();
  return /\/appdata\/local\/temp\/|^\/tmp\/|^\/private\/tmp\/|^\/var\/folders\/|^\/private\/var\/folders\//.test(p);
}

/**
 * Task P10.SS1.SH1.T231: a window whose Herdr home is a temporary folder (a proof or a test: dev/proof-window.ts makes
 * one with mkdtemp) never signs in to a real store under a real machine's name. It may use a throwaway store on this
 * computer only. Returns the sentence to show when it must not connect, else null.
 */
export function proofWindowRefusal(appHome, join) {
  if (!join || isLoopbackHost(join.host)) return null;
  return temporaryFolder(appHome) ? `This is a proof window (its Herdr home is a temporary folder): it never signs in to the live store at ${join.host}.` : null;
}

/**
 * Start the live connection when this machine joined the store: `readJoin()` resolves with join.json's text or null.
 * A machine that never joined gets no connection (null), and its pages keep today's reads.
 * Saves the values to last.json (`saveFile(text)`) after each poll that changed something.
 */
export async function startLive(o) {
  const join = parseJoin(await Promise.resolve(o.readJoin()).catch(() => null));
  if (!join) { try { o.onState?.({ phase: "off", error: null }); } catch {} return null; }
  const refused = proofWindowRefusal(o.appHome, join);
  if (refused) { try { o.onState?.({ phase: "off", error: refused }); } catch {} return null; }
  let saver = null;
  if (o.saveFile) saver = createSaver({ save: () => o.saveFile(JSON.stringify(o.values.toJSON((o.now ?? Date.now)()))), sleep: o.sleep, now: o.now, every: o.saveEvery });
  const onLive = (changed) => { if (changed) saver?.changed(); try { o.onLive?.(); } catch {} };
  const client = createLiveClient({ ...o, join, onLive });
  client.run();
  return client;
}

// ---------------------------------------------------------------------------------------------------------------
// The client.

class AuthError extends Error {}
class StaleError extends Error {}
class NoNotices extends Error {}

/** One plain sentence for the screen. Never holds the password. */
export function plainError(e, { host, user, pass } = {}) {
  const where = host ? ` at ${host}` : "";
  let s;
  if (e instanceof AuthError) s = `The live store${where} refused this window's sign-in (${user}); run fleetctl livestore join again.`;
  else if (e?.noPassword) s = `This machine has no live store password; run fleetctl livestore join.`;
  // Task P30.SS1.SH1.T64: a password read that ran out of time is a slow machine, asked again, and no missing password.
  else if (e?.slowPassword) s = `This machine is slow and has not given the live store's password yet; asking again shortly.`;
  else if (e instanceof StaleError) s = `The live store${where} stopped answering; asking again shortly.`;
  else if (e?.unreachable) s = `The live store${where} cannot be reached; asking again shortly.`;
  else if (/closed|reset|eof|broken pipe/i.test(String(e?.message ?? e))) s = `The live store${where} closed the connection; asking again shortly.`;
  else s = `The live connection${where} broke (${String(e?.message ?? e).split(/\r?\n/)[0]}); asking again shortly.`;
  return pass ? s.split(pass).join("***") : s;
}

/**
 * The live poller. Options:
 * - join: { machine, host, wsPort } from <fleet home>/live-store/join.json
 * - connect(url): resolves with a socket { read(), write(data), close() } (the mod runtime's websocket module)
 * - password(): resolves with { ok, value } or { ok: false, err } (fleetctl secret get livestore-window)
 * - values: the LiveValues to fill
 * - sleep(ms), now()
 * - onState(state): the poller's state changed
 * - onBatch({ real }): values changed (redraw); `real`: others than a machine's heartbeat
 * - onLive(changed): a poll finished well; `changed` says whether any value changed
 * - own: this machine's own records (ownread.js), or none: a value they gave is not replaced by the store's while they are read
 * - cursors: a Map the caller keeps (and may save): per read, the stream's birth and the last sequence read (pollOne(reads))
 * - everyMs / downMs / pollLimitMs / answerMs / pageBatch / pageBytes: tests shorten them
 * - follow: false for polls only; noticeWaitMs / gapMs / keepMs / tellMs: tests shorten them
 * Returns { run, state(), link(), pollNow(), drop(), stop() }.
 */
export function createLiveClient(o) {
  let join = o.join;
  const now = o.now ?? Date.now;
  const sleep = o.sleep;
  const values = o.values;
  let host = `${join.host}:${join.wsPort}`;
  let url = o.url ?? `ws://${host}`;
  const user = `${join.machine}-window`;
  const quietMs = o.quietMs ?? QUIET_MS;
  const buckets = o.buckets ?? BUCKETS;
  const logTail = o.logTail ?? LOG_TAIL;
  const answerMs = o.answerMs ?? ANSWER_MS;
  const everyMs = o.everyMs ?? POLL_EVERY_MS;
  const downMs = o.downMs ?? POLL_DOWN_MS;
  const pollLimitMs = o.pollLimitMs ?? POLL_LIMIT_MS;
  let pass = null;
  let stopped = false;
  let sock = null;
  let heard = 0; // when the store last sent something, or the poll began (ms)
  let poke = null; // resolves the wait between polls (pollNow)
  // A signature of the text each key last had (textSig), so a poll that brings the same value changes nothing and redraws nothing.
  const raw = new Map();
  // The heartbeats held back (BEAT_HOLD_MS), by raw key, and when the last ones went in.
  const beats = new Map();
  let beatsAt = -Infinity;
  const cursors = o.cursors ?? new Map();
  // Task P30.SS1.SH1.T74: the link kept between polls. `wanted` is what the last good poll read, `known` how far each stream
  // had come by then ({ created, last }), `tailAt` the log's place at the last read of its tail.
  let wanted = null, known = new Map(), tailAt = null;
  const lineSeq = new Map(); // a log line's key -> its place in the log, for the lines read since the window started
  const link = { on: false, sock: null, end: null, wake: null, busy: null, turn: 0, beat: 0, heard: 0, rounds: 0, links: 0, lost: 0, cause: null };
  // Task P10.SS1.SH1.T230: the scoped reads a poll cut off, where each goes on (readScoped).
  // Beside the values: who lets values go forgets how far their read had come too (pagecache.js letGo, task P30.SS2.SH2.T9).
  const partial = (values.partial = new Map());
  const rawKey = (b, k) => `${b}\u0000${k}`;
  // `linked`: the link this one goes on from ({ liveAt }), after a switch of the look: it is live until a poll says otherwise.
  const state = { phase: o.linked ? "live" : values.size() > 0 ? "loading" : "connecting", error: null, quiet: false, user, host, term: join.term ?? 0, polls: 0, reads: 0, polling: false, liveAt: o.linked?.liveAt ?? null, nextPollAt: null };
  const setState = (patch) => { Object.assign(state, patch); try { o.onState?.({ ...state }); } catch {} };
  // Resolves once `ms` have passed by the clock (a caller's sleep may wake early, as the screen check's does).
  const after = async (ms) => { const end = now() + ms; for (let left = ms; left > 0; left = end - now()) await sleep(left); };

  // `hold` (follow): the kept link's own part, run once it is signed in; without it, a poll.
  async function pollOnce(reads = null, urgent = null, hold = null) {
    if (pass == null) {
      const r = await o.password();
      if (!r?.ok || !r.value) { const e = new Error(r?.err ?? "no password"); if (r?.slow) e.slowPassword = true; else e.noPassword = true; throw e; }
      pass = r.value;
    }
    let rx = 0; // reads the socket has given: a wait with one in it was not silent
    // Rejects with `error()` after SILENT_WAITS waits of answerMs in a row with no read; `over()` ends the watch.
    const silent = async (over, error) => {
      for (let quiet = 0, seen = rx; quiet < SILENT_WAITS;) {
        await after(answerMs);
        if (over()) return new Promise(() => {});
        quiet = rx === seen ? quiet + 1 : 0;
        seen = rx;
      }
      throw error();
    };
    const c = Promise.resolve().then(() => o.connect(url));
    let late = false, settled = false;
    let s = null;
    try {
      s = await Promise.race([c, silent(() => settled, () => { late = true; return new Error(`no answer in ${answerMs * SILENT_WAITS} ms`); })]);
      settled = true;
    } catch (e) {
      settled = true;
      if (late) c.then((x) => { try { x.close(); } catch {} }, () => {});
      const x = new Error(String(e?.message ?? e)); x.unreachable = true; throw x;
    }
    if (hold) link.sock = s; else sock = s;
    const parser = new NatsParser();
    const inbox = `_INBOX.${Math.random().toString(36).slice(2)}${now().toString(36)}`;
    const waiting = new Map(); // reply subject -> { take(msg), reject(e) }
    let seq = 0, failed = null, gotInfo = null, onFailed = null;
    const infoP = new Promise((res) => { gotInfo = res; });
    // Settles when the poll fails: every wait races it, so nothing waits on a socket whose read never returns.
    const failedP = new Promise((res) => { onFailed = res; });
    const dead = () => failedP.then(() => { throw failed; });
    const send = (text) => Promise.resolve(s.write(text)).catch((e) => fail(e));
    const fail = (e) => {
      if (failed) return;
      failed = e;
      for (const w of waiting.values()) w.reject(e);
      waiting.clear();
      try { s.close(); } catch {}
      onFailed();
    };
    if (hold) link.end = fail;
    let changed = false, anyChange = false, real = false;
    const put = (bucket, key, data, del) => {
      const rk = rawKey(bucket, key);
      // Task P30.SS1.SH1.T32: the store may still hold this machine's values from before it went away.
      if (o.own?.given(bucket, key)) { raw.delete(rk); beats.delete(rk); return; }
      if (o.own?.took(bucket, key)) raw.delete(rk); // its value here was not the store's
      if (del) { raw.delete(rk); beats.delete(rk); if (values.has(bucket, key)) { values.set(bucket, key, undefined); changed = anyChange = real = true; } return; }
      const sig = textSig(data);
      if (raw.get(rk) === sig && values.has(bucket, key)) return;
      raw.set(rk, sig);
      const v = parseValue(data);
      const next = o.own ? o.own.merge(bucket, key, v) : v;
      const shown = values.get(bucket, key), beat = bucket === "fleet" && key.endsWith("._.machine") && onlyBeat(shown, next, now());
      if (beat && now() - beatsAt < BEAT_HOLD_MS) { beats.set(rk, { bucket, key, next }); return; }
      if (onlyTimes(bucket, key, shown, next)) { beats.set(rk, { bucket, key, next, until: beats.get(rk)?.until ?? now() + TIMES_HOLD_MS }); return; }
      beats.delete(rk);
      if (!beat) real = true;
      values.set(bucket, key, next);
      changed = anyChange = true;
    };
    // What was read is told: one draw. Every held heartbeat goes in with it, and with a real change every other held value.
    const told = () => {
      if (!changed) return;
      changed = false;
      for (const b of beats.values()) if (b.until && b.until <= now()) real = true;
      for (const [rk, b] of beats) {
        if (b.until && !real) continue;
        beats.delete(rk);
        if (!o.own?.given(b.bucket, b.key)) values.set(b.bucket, b.key, b.next);
      }
      beatsAt = now();
      const said = { real };
      real = false;
      try { o.onBatch?.(said); } catch {}
    };
    const pump = (async () => {
      try {
        while (!failed) {
          const data = await s.read();
          if (data == null) throw new Error("the store closed the connection");
          rx++;
          // A poll's time limit counts from what the poll heard, never from the kept link's.
          if (hold) link.heard = now(); else heard = now();
          if (state.quiet && !(hold && state.polling)) setState({ quiet: false });
          for (const op of parser.push(data)) {
            // A notice comes under the subject of the value it tells of, so it is known by its subscription (askNotices).
            if (op.op === "MSG") (waiting.get(`#${op.sid}`) ?? waiting.get(op.subject))?.take(op);
            else if (op.op === "PING") send("PONG\r\n");
            else if (op.op === "PONG") waiting.get("PONG")?.take(op);
            else if (op.op === "INFO") gotInfo(op.info);
            else if (op.op === "ERR") {
              const t = op.text.toLowerCase();
              if (t.includes("authorization") || t.includes("authentication")) fail(new AuthError(op.text));
              else if (!t.includes("permissions violation")) fail(new Error(`the store said: ${op.text}`));
            }
          }
          told();
        }
      } catch (e) { fail(e); }
    })();
    // One answer, or several messages ending in a status (a batched read): `take(msg)` returns true when done. Fails the
    // poll when the store stays silent (SILENT_WAITS).
    // `before`: what goes out with the question, in one write. A failed poll rejects what waits, so nothing here hangs on
    // `failedP`: on a link kept for hours every question would leave its own reaction there.
    const ask = (subject, payload, take, before = "") => {
      if (failed) return Promise.reject(failed);
      const reply = subject === "PING" ? "PONG" : `${inbox}.${++seq}`;
      let done = null, refuse = null;
      const p = new Promise((res, rej) => { done = res; refuse = rej; });
      waiting.set(reply, { reject: (e) => refuse(e), take(m) { try { const r = take(m); if (r !== undefined) { waiting.delete(reply); done(r); } } catch (e) { waiting.delete(reply); refuse(e); } } });
      if (subject === "PING") send("PING\r\n");
      else send(`${before}PUB ${subject} ${reply} ${utf8Encode(payload).length}\r\n${payload}\r\n`);
      const stall = silent(() => !waiting.has(reply) || failed, () => new StaleError(`no answer to ${subject}`));
      return Promise.race([p, stall]).finally(() => waiting.delete(reply));
    };
    // One page of a batched direct get: up to `batch` messages, then "204 EOB" (Nats-Num-Pending: how many are left) or
    // "404" (nothing left). Resolves { last, left } or { missing } (no such stream).
    const page = (stream, prefix, from, batch, onMsg, filter = ">") => {
      let last = 0;
      const body = JSON.stringify({ seq: Math.max(1, from), batch, max_bytes: o.pageBytes ?? PAGE_BYTES, next_by_subj: `${prefix}${filter}` });
      return ask(`$JS.API.DIRECT.GET.${stream}`, body, (m) => {
        if (m.status === 204) { const n = Number(headerOf(m.headers, "Nats-Num-Pending") ?? 0); return { last, left: Number.isFinite(n) ? n : 0 }; }
        if (m.status === 404) return { last, left: 0 };
        if (m.status === 503) return { missing: true };
        if (m.status != null && m.status >= 300) throw new Error(`reading ${stream}: the store answered ${m.status}`);
        const sq = Number(headerOf(m.headers, "Nats-Sequence") ?? 0);
        if (sq > last) last = sq;
        const subj = headerOf(m.headers, "Nats-Subject") ?? "";
        if (subj.startsWith(prefix)) onMsg(subj.slice(prefix.length), m);
        return undefined;
      });
    };
    async function readBucket(b) {
      const seen = new Set();
      const prefix = `$KV.${b}.`;
      for (let from = 1; ;) {
        const r = await page(`KV_${b}`, prefix, from, o.pageBatch ?? PAGE_BATCH, (key, m) => {
          const op = headerOf(m.headers, "KV-Operation");
          const del = op === "DEL" || op === "PURGE";
          if (!del) seen.add(key);
          put(b, key, m.data, del);
        });
        if (r.missing) return;
        if (r.left <= 0 || r.last === 0) break;
        from = r.last + 1;
      }
      // Every key came: the ones that did not come again were deleted meanwhile.
      for (const k of values.keys(b)) if (!seen.has(k)) put(b, k, null, true);
    }
    // Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): one read of a page. The first time every key of its pattern;
    // after that only what came after the last sequence read (a delete comes as a message too). The stream's own last
    // sequence is asked first, so a store where nothing changed sends no value at all. A stream made again (another birth, or
    // shorter than what was read) is read whole.
    async function streamOf(b, had) {
      if (had.has(b)) return had.get(b);
      const info = await ask(`$JS.API.STREAM.INFO.${b === "log" ? LOG_STREAM : `KV_${b}`}`, "", (m) => m);
      let j = {};
      try { j = JSON.parse(info.data || "{}"); } catch {}
      const st = j.error || info.status === 503 ? null : { created: String(j.created ?? ""), first: Math.max(1, Number(j.state?.first_seq ?? 1)), last: Number(j.state?.last_seq ?? 0) };
      had.set(b, st);
      return st;
    }
    // A read has every value of its pattern in. `at` is how many changes its bucket had had by then: what is drawn from
    // values older than that holds a part of it only (task P30.SS1.SH1.T60).
    const ended = (prog) => { prog.done = true; prog.left = 0; prog.at = values.revOf?.(prog.bucket) ?? 0; };
    // The reads `urgent()` names (an opened Planet's tasks), run now: between two reads, and between two pages of one.
    // `read` is readScoped, handed in: functions that name each other hold themselves, and fill the window's memory (P30.SS1.SH1.T94).
    async function readUrgent(streams, read) {
      for (const r of urgent?.() ?? []) { if (typeof r === "function") r(); else if (r.keys) await readKeys(r, streams); else await read(r, streams); }
    }
    // Task P30.SS1.SH1.T60: a store started again is empty until the machines have written to it once more, so what it lacks was
    // not deleted. Those rows stay until it is proven whole: a plan when every item is back, or when the project's new summary,
    // which its watcher puts after the plan, counts what is here; a project's listing when its machine put lists and summaries
    // again. How long nothing came proves nothing.
    const refills = (values.refill ??= new Map());
    const wholeOf = (r) => (r.bucket === "tasks" ? r.filter.split(".").slice(0, 2).join(".") + ".>" : r.bucket === "spacedocks" ? r.filter : null);
    const isOld = (k) => [...refills].some(([id, e]) => id.startsWith("spacedocks|") && (e.kept ? e.kept.has(k) : keyMatches(id.slice(11), k)));
    function settleRefills() {
      for (const [id, e] of refills) {
        if (!e.kept) continue;
        const cut = id.indexOf("|"), bucket = id.slice(0, cut), filter = id.slice(cut + 1);
        const news = values.keys("spacedocks").filter((k) => !isOld(k));
        let gone;
        if (bucket === "tasks") {
          const fresh = new Set(news);
          const sums = [...summedCopies(values)]
            .filter((at) => keyMatches(`${filter.slice(0, -1)}summary`, `${at}.summary`) && (fresh.has(`${at}.head`) || fresh.has(`${at}.summary`)))
            .map((at) => headOf(values, at)?.counts).filter(Boolean);
          const told = sums.length ? sums.reduce((n, c) => n + Object.values(c).reduce((a, b) => a + Number(b || 0), 0), 0) : null;
          // Its watcher has a plan (planAt) or has put a summary: a new summary will come. Else nothing will ever prove it whole,
          // and what the read lacks is gone.
          const of = (what) => values.keys("spacedocks").filter((k) => keyMatches(`${filter.slice(0, -1)}${what}`, k)).map((k) => values.get("spacedocks", k));
          const canTell = of("listing").some((v) => v?.planAt) || [...of("head"), ...of("summary")].some((v) => v?.counts);
          const here = values.keys("tasks").filter((k) => keyMatches(filter, k) && !e.kept.has(k) && k.split(".").slice(2).join(".") !== "plan").length;
          if (e.kept.size && canTell && told !== here) continue;
          gone = [...e.kept];
        } else {
          const wrote = (m, what) => news.some((k) => k.startsWith(`${m}.`) && k.endsWith(`.${what}`));
          gone = [...e.kept].filter((k) => { const m = k.split(".")[0]; return wrote(m, "listing") && (wrote(m, "head") || wrote(m, "summary")); });
        }
        for (const k of gone) { e.kept.delete(k); put(bucket, k, null, true); }
        if (!e.kept.size) refills.delete(id);
      }
    }
    // It hands on its own inner name, never the outer one.
    const readScoped = async function readScoped(r, streams) {
      await readScopedNow(r, streams, () => readUrgent(streams, readScoped));
      settleRefills();
    };
    async function readScopedNow(r, streams, between) {
      const st = await streamOf(r.bucket, streams);
      const id = `${r.bucket}|${r.filter}`;
      const whole = wholeOf(r), wholeId = `${r.bucket}|${whole}`, was = whole ? cursors.get(wholeId) : null;
      if (was && !refills.has(wholeId) && (!st || was.created !== st.created || was.seq > st.last)) refills.set(wholeId, { kept: null });
      const refill = whole ? refills.get(wholeId) : null;
      // Task P10.SS1.SH1.T230: how far this read has come, so a page can say "N of about T" while it reads (values.progress).
      const prog = { plan: r.plan ?? null, machine: r.machine ?? null, bucket: r.bucket, filter: r.filter, left: null, done: false };
      values.progress?.set(id, prog);
      if (!st) return ended(prog);
      const cur = cursors.get(id);
      const delta = Boolean(cur) && cur.created === st.created && cur.seq <= st.last;
      prog.fresh = !delta; // every value comes again: until the end the values are a part (task P30.SS1.SH1.T60)
      if (delta && cur.seq === st.last) return ended(prog);
      const prefix = `$KV.${r.bucket}.`;
      // Task P10.SS1.SH1.T230: a read that a poll cut off (the connection closed, a poll ran out) goes on from its last page
      // next time, with the keys it has seen so far, rather than from the first page again (a plan is many pages).
      const resume = !delta && partial.get(id)?.created === st.created ? partial.get(id) : null;
      const seen = delta ? null : resume?.seen ?? new Set();
      for (let from = delta ? cur.seq + 1 : resume?.from ?? 1; ;) {
        const got = await page(`KV_${r.bucket}`, prefix, from, o.pageBatch ?? PAGE_BATCH, (key, m) => {
          const op = headerOf(m.headers, "KV-Operation");
          const del = op === "DEL" || op === "PURGE";
          if (!del) seen?.add(key);
          refill?.kept?.delete(key);
          put(r.bucket, key, m.data, del);
        }, r.filter);
        if (got.missing) { partial.delete(id); return ended(prog); }
        prog.left = got.left;
        if (got.last > st.last) st.last = got.last; // written while this read ran: its place is past it
        if (got.left <= 0 || got.last === 0) break;
        from = got.last + 1;
        if (seen) partial.set(id, { created: st.created, from, seen });
        // Task P30.SS1.SH1.T60: a Planet opened while a long read runs is read between two of its pages, not after it.
        await between();
      }
      partial.delete(id);
      if (seen) {
        const lacks = values.keys(r.bucket).filter((k) => keyMatches(r.filter, k) && !seen.has(k));
        if (!refill) for (const k of lacks) put(r.bucket, k, null, true);
        else if (r.filter === whole) refill.kept = new Set(lacks);
      }
      // Only now, with every message in: a read that broke off is asked again from where it was.
      cursors.set(id, { created: st.created, seq: st.last });
      ended(prog);
    }
    // Exact keys (the open decisions a summary names): asked again only when the bucket moved or the list changed. A key that
    // left the list since is asked for once more, so its last value (answered) is what the window holds.
    async function readKeys(r, streams) {
      const st = await streamOf(r.bucket, streams);
      if (!st) return;
      const id = `${r.bucket}|keys|${r.name ?? ""}`;
      const cur = cursors.get(id);
      const list = [...new Set(r.keys)].sort();
      const same = Boolean(cur) && cur.created === st.created && JSON.stringify(cur.keys) === JSON.stringify(list);
      if (same && cur.seq === st.last) return;
      const want = [...new Set([...list, ...(cur?.keys ?? [])])];
      const prefix = `$KV.${r.bucket}.`;
      const seen = new Set();
      for (let i = 0; i < want.length; i += KEYS_BATCH) {
        const some = want.slice(i, i + KEYS_BATCH);
        await ask(`$JS.API.DIRECT.GET.KV_${r.bucket}`, JSON.stringify({ multi_last: some.map((k) => prefix + k), batch: some.length }), (m) => {
          if (m.status === 204 || m.status === 404) return true;
          if (m.status != null && m.status >= 300) throw new Error(`reading ${r.bucket}: the store answered ${m.status}`);
          const subj = headerOf(m.headers, "Nats-Subject") ?? "";
          if (!subj.startsWith(prefix)) return undefined;
          const op = headerOf(m.headers, "KV-Operation");
          const del = op === "DEL" || op === "PURGE";
          const key = subj.slice(prefix.length);
          if (!del) seen.add(key);
          put(r.bucket, key, m.data, del);
          return undefined;
        });
      }
      for (const k of want) if (!seen.has(k) && values.has(r.bucket, k)) put(r.bucket, k, null, true);
      cursors.set(id, { created: st.created, seq: st.last, keys: list });
    }
    // Task P30.SS1.SH1.T13 (message 29): the newest `r.last` lines of one project, on whichever machine they were written; after
    // that only the new ones. The project's lines are spread over the whole log, so it is read back from its end.
    async function readLogOf(r, streams) {
      const st = await streamOf("log", streams);
      if (!st) return;
      const { last, first, created } = st;
      const id = `log|${r.filter}`, cur = cursors.get(id);
      const wider = Boolean(cur) && r.last > (cur.last ?? r.last);
      const delta = !wider && Boolean(cur) && cur.created === created && cur.seq <= last;
      if (delta && cur.seq === last) return;
      // Task P30.SS1.SH1.T96: with `r.main` the main chat's lines stay beyond the newest `r.last` (the third of a row says it is one).
      const newest = (got) => (got.length <= r.last ? got : got.filter((x, i) => i >= got.length - r.last || x[2]));
      const read = async (start) => {
        let got = [], cutAt = r.last * 2;
        for (let from = start; ;) {
          const p = await page(LOG_STREAM, "log.", from, o.pageBatch ?? PAGE_BATCH, (key, m) => {
            got.push([key, m.data, Boolean(r.main) && isMainLine(m.data), m]);
            if (got.length > cutAt) { got = newest(got); cutAt = got.length + r.last; }
          }, r.filter);
          if (p.last > st.last) st.last = p.last;
          if (p.missing || p.left <= 0 || p.last === 0) return got;
          from = p.last + 1;
        }
      };
      let got = [];
      if (delta) got = await read(cur.seq + 1);
      else for (let back = o.logLookBack ?? LOG_LOOK_BACK; last > 0; back *= 4) {
        const start = Math.max(first, last - back + 1);
        got = await read(start);
        if (got.length >= r.last || start <= first) break;
      }
      for (const [key, data, , m] of newest(got)) { lineAt(key, m); put("log", key, data, false); }
      cursors.set(id, { created, seq: st.last, last: Math.max(wider ? 0 : (cur?.last ?? 0), r.last) });
    }
    const lineAt = (key, m) => lineSeq.set(key, Number(headerOf(m.headers, "Nats-Sequence") ?? 0));
    // A poll reads the whole tail; the kept link only the lines after the last read of it.
    async function readLog(streams) {
      const st = await streamOf("log", streams);
      if (!st?.last) return;
      const { last, created } = st;
      const on = hold && tailAt?.created === created && tailAt.seq <= last;
      if (on && tailAt.seq === last) return;
      const got = await page(LOG_STREAM, "log.", Math.max(1, last - logTail + 1, on ? tailAt.seq + 1 : 1), logTail, (key, m) => { lineAt(key, m); put("log", key, m.data, false); });
      tailAt = { created, seq: Math.max(last, got.last) };
      if (got.last > last) st.last = got.last;
      trimLog();
    }
    // Task P30.SS1.SH1.T74: each read of a chat brings its new lines, and none went: a window open for a day held every line
    // since. Once enough came, the lines beyond the newest of every read go, as they would for a window opened now.
    function trimChats(did) {
      const chats = did.filter((r) => r.last && !r.tail), m = values.bucket("log");
      if (!chats.length || did.some((r) => r.tail) || m.size <= (o.logKeep ?? LOG_KEEP) || m.size < (link.trimmed ?? 0) + (o.logSlack ?? LOG_TAIL)) return;
      const keys = [...m.keys()].map((k, i) => [k, lineSeq.get(k) ?? 0, i]).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
      const keep = new Set();
      for (const r of chats) {
        let n = 0;
        for (const [k] of keys) if (keyMatches(r.filter, k) && (n++ < r.last || (r.main && isMain(m.get(k))))) keep.add(k);
      }
      for (const [k] of keys) if (!keep.has(k) && chats.some((r) => keyMatches(r.filter, k))) { values.set("log", k, undefined); raw.delete(rawKey("log", k)); lineSeq.delete(k); }
      link.trimmed = m.size;
    }
    function trimLog() {
      const m = values.bucket("log");
      const keep = o.logKeep ?? LOG_KEEP;
      if (m.size <= keep) return;
      let drop = m.size - keep;
      for (const k of [...m.keys()]) { if (drop-- <= 0) break; values.set("log", k, undefined); raw.delete(rawKey("log", k)); lineSeq.delete(k); }
    }
    // Task P10.SS1.SH1.T230: the reads in the order given (the plan's Planets first). A function read is worked out only
    // after the reads before it are in (it may name none). One read at a time: the window's
    // socket refuses a second outstanding request in a poll and closes, so parallel reads broke the connection.
    async function readAll(list, streams) {
      const did = [];
      for (const x of list) {
        for (const r of typeof x === "function" ? x() : [x]) {
          await readUrgent(streams, readScoped);
          if (r.tail) await readLog(streams);
          else if (r.last) await readLogOf(r, streams);
          else if (r.keys) await readKeys(r, streams);
          else await readScoped(r, streams);
          did.push(r);
        }
      }
      trimChats(did);
      return did;
    }
    // Task P30.SS1.SH1.T74: asks for one notice on each stream that `did` read, of the first message past the place of the
    // reads that is one of theirs: one written meanwhile is told at once. The subscription ends with that one message
    // (UNSUB <sid> 1), and with it the store's consumer, so no change storm reaches this socket.
    const doors = new Map(); // bucket -> { sig, sid }
    let sids = 1;
    async function askNotices(did, streams, rung) {
      const by = new Map();
      for (const r of did) {
        const st = streams.get(r.bucket);
        if (!st) continue;
        const id = r.keys ? `${r.bucket}|keys|${r.name ?? ""}` : `${r.bucket}|${r.filter}`;
        const from = r.tail ? tailAt?.seq ?? st.last : cursors.get(id)?.seq ?? st.last;
        const e = by.get(r.bucket) ?? by.set(r.bucket, { st, from, filters: [] }).get(r.bucket);
        e.from = Math.min(e.from, from);
        e.filters.push(...(r.tail ? [">"] : r.keys ?? [r.filter]));
      }
      for (const [b, d] of doors) if (!by.get(b)?.filters.length) { doors.delete(b); waiting.delete(`#${d.sid}`); await send(`UNSUB ${d.sid}\r\n`); }
      for (const [b, e] of by) {
        if (!e.filters.length) continue;
        const stream = b === "log" ? LOG_STREAM : `KV_${b}`, prefix = b === "log" ? "log." : `$KV.${b}.`;
        const filters = noticeFilters(e.filters), sig = `${e.st.created}|${filters.join(" ")}`, was = doors.get(b);
        if (was?.sig === sig) continue; // still waited for
        const sid = ++sids, to = `${inbox}.n.${sid}`;
        if (was) waiting.delete(`#${was.sid}`);
        doors.set(b, { sig, sid });
        waiting.set(`#${sid}`, { reject() {}, take(m) {
          waiting.delete(`#${sid}`);
          if (doors.get(b)?.sid === sid) doors.delete(b);
          rung.set(b, Math.max(rung.get(b) ?? 0, noticeSeq(m.reply)));
          link.wake?.();
        } });
        const config = { deliver_subject: to, deliver_policy: "by_start_sequence", opt_start_seq: e.from + 1, ack_policy: "none", max_deliver: 1, headers_only: true, mem_storage: true, num_replicas: 1, filter_subjects: filters.map((f) => prefix + f) };
        const said = await ask(`$JS.API.CONSUMER.CREATE.${stream}`, JSON.stringify({ stream_name: stream, config }), (m) => m,
          `${was ? `UNSUB ${was.sid}\r\n` : ""}SUB ${to} ${sid}\r\nUNSUB ${sid} 1\r\n`);
        let j = null;
        try { j = JSON.parse(said.data || "null"); } catch {}
        if (!j || j.error) throw new NoNotices(j?.error?.description ?? `status ${said.status}`);
      }
    }

    try {
      let greeted = false;
      await Promise.race([infoP, silent(() => greeted || failed, () => new StaleError("no INFO from the store")), dead()]);
      greeted = true;
      const connect = { verbose: false, pedantic: false, tls_required: false, lang: "fleet-view", version: "2", protocol: 1, headers: true, no_responders: true, echo: false, user, pass };
      // Task P10.SS1.SH1.T230: a write the socket never completes fails the poll after answerMs, as a lost reply does.
      let written = false;
      await Promise.race([send(`CONNECT ${JSON.stringify(connect)}\r\nSUB ${inbox}.* 1\r\n`), silent(() => written || failed, () => new Error("no answer to CONNECT"))]);
      written = true;
      await ask("PING", "", () => true); // the sign-in: a refused one answers -ERR, a good one PONG
      // Task P27.SS1.SH2.T2: a store that lost its place to a later one is not read.
      const expectedTerm = join.term ?? 0;
      if (expectedTerm > 0) {
        const tm = await ask("$JS.API.STREAM.MSG.GET.KV_charge", JSON.stringify({ last_by_subj: "$KV.charge._.term" }), (m) => m);
        let actualTerm = 0;
        try {
          const j = JSON.parse(tm.data || "{}");
          if (j.message?.data) {
            const rec = JSON.parse(decodeBase64Utf8(j.message.data));
            if (typeof rec?.term === "number") actualTerm = rec.term;
          }
        } catch {}
        if (actualTerm < expectedTerm) {
          throw new Error(`it is not in charge any more: term ${actualTerm}, and ${expectedTerm} is known`);
        }
      }
      // Task P30.SS1.SH1.T64: a store that answers again is being read, not down, though all of it may take a while.
      if (state.phase === "down") setState({ phase: "loading", error: null });
      if (hold) {
        await hold({
          round: async (rung) => {
            urgent = wanted.urgent;
            for (const [b, seq] of rung) { const st = known.get(b); if (st && seq > st.last) st.last = seq; }
            rung.clear();
            const streams = known, did = await readAll(wanted.reads, streams);
            told();
            return () => askNotices(did, streams, rung);
          },
          ping: () => ask("PING", "", () => true),
          failed: () => failed,
          failedP,
        });
      } else if (reads) {
        const streams = new Map();
        await readAll(reads, streams);
        known = streams;
      } else {
        for (const b of buckets) await readBucket(b);
        if (logTail > 0) await readLog(new Map());
      }
      told();
      return anyChange;
    } finally {
      fail(failed ?? new Error("closed"));
      await Promise.race([pump.catch(() => {}), sleep(50)]);
    }
  }

  // Read again where the store is; true when the next poll goes somewhere else, or to a later term.
  async function follow() {
    const j = o.rejoin ? await o.rejoin().catch(() => null) : null;
    if (!j || (j.host === join.host && j.wsPort === join.wsPort && (j.term ?? 0) === (join.term ?? 0))) return false;
    join = j; host = `${j.host}:${j.wsPort}`; url = o.url ?? `ws://${host}`;
    setState({ host, term: j.term ?? 0 });
    link.end?.(new Error("the store is somewhere else now"));
    return true;
  }

  let missed = 0; // failed polls in a row
  // One poll, with its time limit: resolves { ok, changed, error }. Task P30.SS1.SH1.T13: the local copy's fill runs it.
  // `reads` (pagereads.js): only those, and only what changed since the last time; without it every bucket, whole.
  async function pollOne(reads = null, urgent = null) {
    setState({ polling: true, nextPollAt: null });
    let over = false;
    try {
      // One reader at a time: two on the same places could put an older value over a newer one.
      if (link.busy) {
        await Promise.race([link.busy, sleep(answerMs)]);
        if (link.busy) link.end?.(new Error("a poll goes first"));
      }
      heard = now();
      const watch = async () => {
        while (!over && !stopped) {
          const left = heard + quietMs - now();
          if (left <= 0 && !state.quiet) setState({ quiet: true });
          await sleep(left > 0 ? left : 1000);
        }
      };
      watch().catch(() => {});
      const limit = async () => {
        for (let left = pollLimitMs; left > 0; left = heard + pollLimitMs - now()) {
          await sleep(left);
          if (over) return new Promise(() => {});
        }
        throw new StaleError(`nothing came for ${pollLimitMs} ms`);
      };
      const changed = await Promise.race([pollOnce(reads, urgent), limit()]);
      values.complete = true;
      values.asOf = now();
      missed = 0;
      setState({ phase: "live", error: null, quiet: false, polling: false, polls: state.polls + 1, reads: state.reads + 1, liveAt: now() });
      try { o.onBatch?.({ real: false }); } catch {} // what it changed was told as it came
      try { o.onLive?.(changed); } catch {}
      if (reads?.length && o.follow !== false) { wanted = { reads, urgent }; keepLink(); }
      return { ok: true, changed };
    } catch (e) {
      if (stopped) return { ok: false, changed: false, error: e };
      try { sock?.close(); } catch {}
      // Task P27.SS1.SH2.T2: a store in standby refuses every window, so with a backup that is no wrong password.
      const refused = e instanceof AuthError && !join.term;
      if (refused) pass = null; // a join made since may have changed it: read it again next time
      const error = plainError(e instanceof AuthError && !refused ? new Error("it is not in charge now") : e, { host, user, pass });
      // Task P10.SS1.SH1.T227: the sentence is set at the first failed poll (the status bar says it), but the phase, and
      // with it the link and the values, stays until DOWN_AFTER in a row (a sign-in that cannot work is down at once).
      // A read that broke off comes to no more for now: what was whole before it is what there is (P30.SS1.SH1.T60).
      for (const g of values.progress?.values() ?? []) if (!g.done) g.fresh = false;
      const down = ++missed >= DOWN_AFTER || refused || Boolean(e?.noPassword);
      // Task P30.SS1.SH1.T64: the plain sentence hides which wait or socket failed; `cause` keeps the last one's own words.
      const said = String(e?.message ?? e).split(/\r?\n/)[0];
      const cause = `${pass ? said.replaceAll(pass, "…") : said}`.slice(0, 160);
      if (!refused && !e?.noPassword && !e?.slowPassword) await follow();
      setState({ ...(down ? { phase: "down" } : {}), quiet: !e?.slowPassword && !e?.noPassword, error, cause, polling: false, polls: state.polls + 1 });
      return { ok: false, changed: false, error };
    } finally { over = true; }
  }

  // Task P30.SS1.SH1.T74: the link between polls. Started by a good poll, and by the next one when the runtime cut it off;
  // while it runs, a good poll only wakes it, since the page may read something else now.
  function keepLink() {
    if (link.on && now() - link.beat < (o.followLostMs ?? FOLLOW_LOST_MS)) { link.wake?.(); return; }
    link.end?.(new Error("another one follows"));
    link.busy = null;
    link.on = true;
    link.beat = now();
    const mine = ++link.turn;
    followLoop(mine).catch(() => {}).finally(() => { if (link.turn === mine) link.on = false; });
  }
  async function followLoop(mine) {
    const gapMs = o.gapMs ?? FOLLOW_GAP_MS, keepMs = o.keepMs ?? KEEP_MS, tellMs = o.tellMs ?? TELL_MS;
    const over = () => stopped || link.turn !== mine;
    const beat = () => { link.beat = now(); };
    // Waits for a notice, a good poll or the end of the link, `ms` at most.
    const rest = async (ms) => { await Promise.race([new Promise((res) => { link.wake = res; }), sleep(ms)]); link.wake = null; beat(); };
    const current = () => { values.asOf = now(); };
    let told = now(), failures = 0;
    await sleep(o.noticeWaitMs ?? NOTICE_WAIT_MS);
    while (!over()) {
      beat();
      // While the store is down or a poll runs, the polls are the ones to ask it.
      if (state.polling || state.phase !== "live") { await sleep(Math.min(200, gapMs)); continue; }
      // The window's sleep never ends once a newer start took over (livestart.js). One that ended just before that still came
      // back, and the old start opened a link of its own: so a last one, right before.
      await sleep(1);
      if (over() || state.polling) continue;
      try {
        await pollOnce(null, null, async ({ round, ping, failed, failedP }) => {
          if (over()) return;
          known = new Map(); // what was written while there was no link: each stream is asked how far it is
          link.links++;
          const rung = new Map();
          failedP.then(() => link.wake?.());
          let read = null, at = -Infinity;
          while (!over() && !failed()) {
            beat();
            if (state.polling) { await sleep(Math.min(50, gapMs)); continue; }
            if (state.phase !== "live") return;
            if (rung.size || read !== wanted) {
              const wait = Math.max(rung.size ? o.noticeWaitMs ?? NOTICE_WAIT_MS : 0, at + gapMs - now());
              if (wait > 0) await sleep(wait);
              await sleep(1); // as before a connect: a start that another took over from reads no more
              if (state.polling || over() || failed()) continue;
              at = now();
              let done = null;
              link.busy = new Promise((res) => { done = res; });
              const want = wanted, rev = values.rev;
              try { await (await round(rung))(); } finally { link.busy = null; done(); }
              read = want;
              link.rounds++;
              failures = 0;
              current();
              // The words of a link that was lost go; what changed was drawn already (onBatch).
              if (state.error || values.rev !== rev || now() - told >= tellMs) { told = now(); setState({ error: null, cause: null, liveAt: now() }); }
              continue;
            }
            await rest(keepMs);
            if (over() || failed() || rung.size || read !== wanted || state.polling) continue;
            // A bucket that was not there may be made since.
            for (const [b, st] of known) if (!st) { known.delete(b); read = null; }
            await ping();
            current();
            if (now() - told >= tellMs) { told = now(); setState({ liveAt: now() }); }
          }
          if (failed()) throw failed();
        });
      } catch (e) {
        if (over()) return;
        // A store that gives no notices, or refuses the sign-in, is polled as before: nothing to say, and the next good poll tries again.
        if (e instanceof NoNotices || e instanceof AuthError || e?.noPassword) { link.cause = String(e.message); return; }
        link.lost++;
        link.cause = String(e?.message ?? e).split(/\r?\n/)[0];
        // The second failure in a row: the values stand still, and the status bar says from when they are.
        if (++failures > 1 && !state.polling && state.phase === "live" && !state.quiet) setState({ quiet: true });
        await sleep(failures > 1 ? downMs : gapMs);
      }
    }
  }

  async function run() {
    while (!stopped) {
      const { ok } = await pollOne();
      if (stopped) break;
      const wait = ok ? everyMs : downMs;
      setState({ nextPollAt: now() + wait });
      await Promise.race([Promise.resolve(sleep(wait)), new Promise((res) => { poke = res; })]);
      poke = null;
    }
    setState({ phase: "stopped", polling: false });
  }

  return {
    run,
    pollOne,
    follow,
    state: () => ({ ...state }),
    /** When the store last sent something, or a poll began (ms): what a poll's time limit is counted from. */
    heardAt: () => heard,
    /** The link kept between polls: { on, rounds, links, lost, cause, heard }. */
    link: () => ({ on: link.on, rounds: link.rounds, links: link.links, lost: link.lost, cause: link.cause, heard: link.heard }),
    /**
     * Whether the store is there: a connection and its first word, nothing asked. True while a poll runs or was just heard.
     * False too for a store that is back while the window still says it is silent: only a poll ends that.
     */
    async probe() {
      if (stopped || state.polling || now() - Math.max(heard, link.heard) < (o.probeEveryMs ?? PROBE_EVERY_MS)) return true;
      let s = null, over = false;
      const word = (async () => {
        s = await o.connect(url);
        if (over) { try { s.close(); } catch {} return false; }
        return (await s.read()) != null;
      })().catch(() => false);
      const ok = await Promise.race([word, Promise.resolve(sleep(o.probeWaitMs ?? PROBE_WAIT_MS)).then(() => false)]);
      over = true;
      try { s?.close(); } catch {}
      if (!ok && !state.polling && !stopped) setState({ quiet: true });
      return ok && !state.quiet;
    },
    /** Poll now (the owner clicked), unless a poll runs already. */
    pollNow() { if (poke) poke(); },
    /** Drop the socket of a poll that runs (it fails and the next one follows). */
    drop() { try { sock?.close(); } catch {} try { link.sock?.close(); } catch {} },
    stop() { stopped = true; try { sock?.close(); } catch {} link.end?.(new Error("stopped")); link.wake?.(); if (poke) poke(); },
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./livestore.js";
import { registerMod } from "./modreg.js";
registerMod("livestore", SELF_MOD);
