// The window's live client (task P26.SS3.SH1.T1, ticket .scratch/live-store/issues/07-window-live-client.md).
//
// FleetView keeps one WebSocket to the live store (NATS with JetStream on the Mac) and speaks the NATS client protocol
// over it: CONNECT as this machine's window user, read every key of the buckets the pages use (one ephemeral push
// consumer per bucket, `last_per_subject`, the way a key-value watch works), then follow each change on the same
// consumer. Every value goes into one LiveValues, which lib.js holds as FleetView's source of fleet data.
// On a break it tries again after 1 s, doubling to 30 s, and reads every key again. It saves what it holds to
// <fleet home>/live/last.json, whole and by rename, at most every 5 s.
//
// No imports: the same file runs under Bun (tests, against a temporary nats-server) and in the Herdr mod runtime,
// which has no npm packages, no setTimeout and no TextDecoder. Everything that touches the world (the socket, the
// password, the clock, sleeping, files) comes in as a function; livestart.js passes the window's own.

/** The key buckets the pages read (src/livestore-keys.ts BUCKETS), and the Ship's Log stream. */
export const BUCKETS = ["fleet", "agents", "decisions", "tasks", "spacedocks", "spend", "bugs", "assimilations"];
export const LOG_STREAM = "LOG";
/** The Ship's Log lines read at connect; later lines arrive as they are written. */
export const LOG_TAIL = 200;
/** The most Ship's Log lines held in memory. */
export const LOG_KEEP = 1000;

export const BACKOFF_FIRST_MS = 1000;
export const BACKOFF_MAX_MS = 30000;
export const SAVE_EVERY_MS = 5000;
/** A client PING this often; a PING still unanswered at the next one means the connection is dead. */
export const PING_EVERY_MS = 30000;
/** How long the store has to answer the sign-in or one request (counted from the last thing read, task P10.SS1.SH1.T230). */
export const ANSWER_MS = 10000;
/** How often a bucket that did not exist yet is asked for again while connected. */
export const MISSING_RETRY_MS = 30000;
/** Task P26.SS5.SH1.T1: the window waits at most this long between tries while the store is down, so a store that comes
 * back is read again quickly (the back-off alone reaches 30 s). livestart.js passes it as `retryMaxMs`.
 * Task P10.SS1.SH1.T222: 0.5 s, so live values return within 2 s of the store answering (a refused try costs nothing). */
export const DOWN_RETRY_MAX_MS = 500;

/** Wait before try number `attempt` (0 = the first retry): 1 s, 2 s, 4 s ... at most 30 s. */
export function backoffMs(attempt) {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(n, 15));
}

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

/**
 * Task P10.SS1.SH1.T230: the subjects of the `tasks` values a window reads, the machines given only (the plan home and
 * this machine), or null for every machine. Every machine's plan copy is over 10 MB in the store (12,000 tasks with their
 * write-ups); herdr's websocket in the window closed the socket after about 9 to 10 MB of a first read, every time, on
 * every machine, so no window ever got its tasks and the Plans page had nothing to draw. Another machine's copy of a
 * plan is the plan home's (plan sync), and the Plan page reads the plan file of a copy the store did not send.
 */
export function tasksFilter(machines) {
  const ms = [...new Set((Array.isArray(machines) ? machines : []).filter((m) => typeof m === "string" && m).map((m) => m.replace(/[^A-Za-z0-9_-]/g, "_")))];
  return ms.length ? ms.map((m) => `$KV.tasks.${m}.>`) : null;
}

/** The fields of a `tasks` value the window does not keep: a task's write-up, read whole when its detail is shown. */
export const TASK_DETAIL_FIELDS = ["detail", "detail_sources"];
/**
 * Task P10.SS1.SH1.T230: what the window keeps of a value. A task's write-up (`detail`, `detail_sources`) is a third of
 * its size and only a task's detail panel shows it. Kept for 4,600 tasks it grew the window's script memory until each
 * collection took longer than the window lets one job run: FleetCommand's Plan page never finished reading its plan.
 * The value is marked `detailLeft` so the panel knows to read it whole (`client.get`).
 */
export function keepValue(bucket, v) {
  if (bucket !== "tasks" || !v || typeof v !== "object" || Array.isArray(v)) return v;
  if (!TASK_DETAIL_FIELDS.some((f) => f in v)) return v;
  const out = {};
  for (const k of Object.keys(v)) if (!TASK_DETAIL_FIELDS.includes(k)) out[k] = v[k];
  out.detailLeft = true;
  return out;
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
    return { savedAt: savedAt == null ? null : new Date(savedAt).toISOString(), asOf: this.asOf == null ? null : new Date(this.asOf).toISOString(), buckets };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Saving at most every 5 s. The file itself is written whole by rename: livestart.js writes a new file and
// `fleetctl screen live-save` (src/screen-helpers.ts) renames it over live/last.json.

/** The name of one save's new file in the fleet home, before `fleetctl screen live-save` renames it. */
export function liveTmpName(now = Date.now()) {
  return `live-last.${Math.floor(now).toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`;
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
 * Start the live connection when this machine joined the store: `readJoin()` resolves with join.json's text or null.
 * A machine that never joined gets no connection (null), and its pages keep today's reads.
 * Also saves the values to last.json (`saveFile(text)`) at most every 5 s once they change.
 */
export async function startLive(o) {
  const join = parseJoin(await Promise.resolve(o.readJoin()).catch(() => null));
  if (!join) { try { o.onState?.({ phase: "off", error: null }); } catch {} return null; }
  // Task P10.SS1.SH1.T230: saved only once a read is complete (the connection is live). A save while the first read ran
  // wrote every value held so far into last.json (all of it turned to text at once, seconds in the window's runtime, on its
  // one thread) and kept a part as "the last values": the PC's held the machines and agents and no task or spacedock.
  let client = null;
  let saver = null;
  if (o.saveFile) {
    saver = createSaver({ save: () => o.saveFile(JSON.stringify(o.values.toJSON((o.now ?? Date.now)()))), sleep: o.sleep, now: o.now, every: o.saveEvery });
    o.values.onChange(() => { if (client?.state().phase === "live") saver.changed(); });
  }
  const onLive = o.onLive;
  client = createLiveClient({ ...o, join, onLive: () => { saver?.changed(); onLive?.(); } });
  client.run();
  return client;
}

// ---------------------------------------------------------------------------------------------------------------
// The client.

class AuthError extends Error {}
class StaleError extends Error {}

/** One plain sentence for the screen. Never holds the password. */
export function plainError(e, { host, user, pass } = {}) {
  const where = host ? ` at ${host}` : "";
  let s;
  if (e instanceof AuthError) s = `The live store${where} refused this window's sign-in (${user}); run fleetctl livestore join again.`;
  else if (e?.noPassword) s = `This machine has no live store password; run fleetctl livestore join.`;
  else if (e instanceof StaleError) s = `The live store${where} stopped answering; connecting again.`;
  else if (e?.unreachable) s = `The live store${where} cannot be reached; trying again.`;
  else if (/closed|reset|eof|broken pipe/i.test(String(e?.message ?? e))) s = `The live store${where} closed the connection; connecting again.`;
  else s = `The live connection${where} broke (${String(e?.message ?? e).split(/\r?\n/)[0]}); connecting again.`;
  return pass ? s.split(pass).join("***") : s;
}

/**
 * The live connection. Options:
 * - join: { machine, host, wsPort } from <fleet home>/live-store/join.json
 * - connect(url): resolves with a socket { read(), write(data), close() } (the mod runtime's websocket module)
 * - password(): resolves with { ok, value } or { ok: false, err } (fleetctl secret get livestore-window)
 * - values: the LiveValues to fill
 * - sleep(ms), now()
 * - onState(state): the connection's state changed
 * - onBatch(): a read from the socket changed values (redraw)
 * - onSaved / save(text): writes last.json (optional)
 */
export function createLiveClient(o) {
  const join = o.join;
  const now = o.now ?? Date.now;
  const sleep = o.sleep;
  const values = o.values;
  const host = `${join.host}:${join.wsPort}`;
  const url = o.url ?? `ws://${host}`;
  const user = `${join.machine}-window`;
  const buckets = o.buckets ?? BUCKETS;
  const logTail = o.logTail ?? LOG_TAIL;
  const answerMs = o.answerMs ?? ANSWER_MS;
  const pingMs = o.pingMs ?? PING_EVERY_MS;
  const missingMs = o.missingMs ?? MISSING_RETRY_MS;
  const retryMax = o.retryMaxMs ?? BACKOFF_MAX_MS;
  // What the window keeps of a value as it arrives (task P10.SS1.SH1.T230: livestart.js drops what no list draws; `get`
  // reads one value whole when a page shows it).
  const keep = (bucket, v) => { if (!o.keep) return v; try { return o.keep(bucket, v); } catch { return v; } };
  let getOne = null; // the live session's direct get, or null
  let pass = null;
  let stopped = false;
  let sock = null;
  let sessionNo = 0;
  const state = { phase: "connecting", error: null, user, host, connects: 0, reads: 0, attempt: 0, nextTryAt: null, liveAt: null };
  const setState = (patch) => { Object.assign(state, patch); try { o.onState?.({ ...state }); } catch {} };

  const timeout = (ms, what) => Promise.resolve(sleep(ms)).then(() => { throw new StaleError(`no answer to ${what} in ${ms} ms`); });

  async function session() {
    const my = ++sessionNo;
    const live = () => !stopped && my === sessionNo;
    if (pass == null) {
      const r = await o.password();
      if (!r?.ok || !r.value) { const e = new Error(r?.err ?? "no password"); e.noPassword = true; throw e; }
      pass = r.value;
    }
    try { sock = await o.connect(url); } catch (e) { const x = new Error(String(e?.message ?? e)); x.unreachable = true; throw x; }
    const s = sock;
    const parser = new NatsParser();
    const id = `${Math.random().toString(36).slice(2)}${now().toString(36)}`;
    const inbox = `_INBOX.${id}`;
    const waiting = new Map(); // reply subject -> { resolve, reject }
    const watches = new Map(); // sid -> { bucket, prefix, pending, seen, loaded, isLog }
    let nextSid = 1, seq = 0, pongs = [], failed = null, gotInfo = null, lastWatch = null;
    const infoP = new Promise((res) => { gotInfo = res; });
    const send = (text) => s.write(text);
    const fail = (e) => {
      if (failed) return;
      failed = e;
      for (const w of waiting.values()) w.reject(e);
      waiting.clear();
      for (const p of pongs) p.reject(e);
      pongs = [];
      try { s.close(); } catch {}
    };
    const pong = () => new Promise((resolve, reject) => { if (failed) reject(failed); else pongs.push({ resolve, reject }); });
    const request = (subject, payload) => {
      if (failed) return Promise.reject(failed);
      const reply = `${inbox}.r.${++seq}`;
      const p = new Promise((resolve, reject) => waiting.set(reply, { resolve, reject }));
      send(`PUB ${subject} ${reply} ${utf8Encode(payload).length}\r\n${payload}\r\n`).catch(fail);
      return Promise.race([p, quiet(answerMs, subject)]).finally(() => waiting.delete(reply));
    };
    // Task P10.SS1.SH1.T230: an answer comes behind everything the store sent before it, which the window's script runtime
    // may take longer than answerMs to read on a first load. The store is stale only after answerMs with nothing read.
    let lastIn = now();
    const quiet = async (ms, what) => {
      for (;;) {
        await sleep(Math.max(1, lastIn + ms - now()));
        if (failed) throw failed;
        if (now() - lastIn >= ms) throw new StaleError(`no answer to ${what} in ${ms} ms`);
      }
    };

    // Reading: one loop for the life of the socket.
    let changed = false;
    const onMsg = (m) => {
      const w = waiting.get(m.subject);
      if (w) { waiting.delete(m.subject); w.resolve(m); return; }
      const watch = watches.get(m.sid);
      if (!watch || m.status === 100) return; // a heartbeat or flow-control message: nothing to keep
      if (!m.subject.startsWith(watch.prefix)) return;
      const key = m.subject.slice(watch.prefix.length);
      const kvop = headerOf(m.headers, "KV-Operation");
      const at = now();
      if (kvop === "DEL" || kvop === "PURGE") values.set(watch.bucket, key, undefined, at);
      else {
        values.set(watch.bucket, key, keep(watch.bucket, parseValue(m.data)), at);
        if (watch.isLog) trimLog(watch.bucket);
      }
      changed = true;
      if (!watch.loaded) {
        watch.seen.add(key);
        watch.got++;
        const left = pendingOf(m.reply);
        if (left === 0 || (left == null && watch.created && watch.got >= watch.pending)) loadedOne(watch);
      }
    };
    const pump = (async () => {
      try {
        while (!failed) {
          const data = await s.read();
          if (data == null) throw new Error("the store closed the connection");
          lastIn = now();
          for (const op of parser.push(data)) {
            if (op.op === "MSG") onMsg(op);
            else if (op.op === "PING") send("PONG\r\n").catch(fail);
            else if (op.op === "PONG") pongs.shift()?.resolve();
            else if (op.op === "INFO") gotInfo(op.info);
            else if (op.op === "ERR") {
              const t = op.text.toLowerCase();
              if (t.includes("authorization") || t.includes("authentication")) fail(new AuthError(op.text));
              else if (t.includes("permissions violation")) { /* one subject refused: the request that used it times out */ }
              else fail(new Error(`the store said: ${op.text}`));
            }
          }
          // Task P10.SS1.SH1.T230: no redraw while the first read runs (the pages would build every project again from a part
          // of the values, on the thread that reads the socket); one redraw when it is complete (below, at "live").
          if (changed && state.phase !== "loading") { changed = false; try { o.onBatch?.(); } catch {} }
          else changed = false;
        }
      } catch (e) { fail(e); }
    })();

    // Every key of a bucket has arrived: drop the keys that did not come again (deleted while away).
    let loadedCount = 0, toLoad = 0, allLoaded = null;
    const allP = new Promise((res) => { allLoaded = res; });
    function loadedOne(w) {
      if (w.loaded) return;
      w.loaded = true;
      if (!w.isLog) for (const k of values.keys(w.bucket)) if (!w.seen.has(k)) { values.set(w.bucket, k, undefined, now()); changed = true; }
      w.seen = null;
      w.done?.();
      if (++loadedCount === toLoad) allLoaded();
    }
    function trimLog(bucket) {
      const m = values.bucket(bucket);
      if (m.size <= (o.logKeep ?? LOG_KEEP)) return;
      const drop = m.size - (o.logKeep ?? LOG_KEEP);
      let i = 0;
      for (const k of [...m.keys()]) { if (i++ >= drop) break; m.delete(k); }
    }

    // `filter` is one subject ending in ">", or a list of them (task P10.SS1.SH1.T230: the tasks of some machines only);
    // a key is what follows `prefix`.
    async function watch(stream, bucket, filter, deliver, prefix = null) {
      const sid = String(nextSid++);
      const subject = `${inbox}.w.${sid}`;
      const many = Array.isArray(filter);
      const w = { bucket, prefix: prefix ?? (many ? filter[0] : filter).slice(0, -1), pending: 0, got: 0, seen: new Set(), loaded: false, isLog: stream === LOG_STREAM };
      w.loadedP = new Promise((res) => { w.done = res; });
      lastWatch = w;
      watches.set(sid, w);
      await send(`SUB ${subject} ${sid}\r\n`);
      const cfg = { deliver_subject: subject, ack_policy: "none", max_deliver: 1, ...(many ? { filter_subjects: filter } : { filter_subject: filter }), mem_storage: true, num_replicas: 1, inactive_threshold: 300e9, ...deliver };
      const m = await request(`$JS.API.CONSUMER.CREATE.${stream}`, JSON.stringify({ stream_name: stream, config: cfg }));
      if (m.status === 503) { watches.delete(sid); await send(`UNSUB ${sid}\r\n`); return "missing"; }
      let j = {};
      try { j = JSON.parse(m.data); } catch {}
      if (j.error) {
        watches.delete(sid);
        await send(`UNSUB ${sid}\r\n`);
        if (j.error.err_code === 10059 || j.error.code === 404) return "missing";
        throw new Error(`reading ${bucket}: ${j.error.description ?? j.error.code}`);
      }
      // Deliveries can come before this answer; the reply subject of each says how many are still to come.
      w.pending = Number(j.num_pending ?? 0);
      w.created = true;
      if (w.got === 0 && w.pending === 0) loadedOne(w);
      return "ok";
    }
    async function watchBucket(b) {
      const from = b === "tasks" ? tasksFilter(o.tasksFrom?.()) : null;
      if (from) return watch(`KV_${b}`, b, from, { deliver_policy: "last_per_subject", headers_only: false }, `$KV.${b}.`);
      return watch(`KV_${b}`, b, `$KV.${b}.>`, { deliver_policy: "last_per_subject", headers_only: false });
    }
    async function watchLog() {
      let last = 0;
      try {
        const m = await request(`$JS.API.STREAM.INFO.${LOG_STREAM}`, "");
        const j = JSON.parse(m.data || "{}");
        if (j.error) return "missing";
        last = Number(j.state?.last_seq ?? 0);
      } catch (e) { if (e instanceof StaleError) throw e; return "missing"; }
      return watch(LOG_STREAM, "log", "log.>", { deliver_policy: "by_start_sequence", opt_start_seq: Math.max(1, last - logTail + 1) });
    }

    try {
      setState({ phase: "connecting", nextTryAt: null });
      await Promise.race([infoP, timeout(answerMs, "the first INFO"), pump.then(() => { throw failed; })]);
      if (failed) throw failed;
      const connect = { verbose: false, pedantic: false, tls_required: false, lang: "fleet-view", version: "1", protocol: 1, headers: true, no_responders: true, echo: false, user, pass };
      const signedIn = pong();
      await send(`CONNECT ${JSON.stringify(connect)}\r\nPING\r\n`);
      await Promise.race([signedIn, timeout(answerMs, "the sign-in")]);
      if (failed) throw failed;
      await send(`SUB ${inbox}.r.* 0\r\n`);
      setState({ phase: "loading", error: null, connects: state.connects + 1 });
      const missing = [];
      toLoad = buckets.length + (logTail > 0 ? 1 : 0);
      const all = [...buckets.map((b) => ({ b, f: () => watchBucket(b) })), ...(logTail > 0 ? [{ b: "log", f: watchLog }] : [])];
      for (const { b, f } of all) {
        lastWatch = null;
        const r = await f();
        if (r === "missing") { missing.push({ b, f }); if (++loadedCount === toLoad) allLoaded(); }
        // Task P10.SS1.SH1.T230: one bucket at a time, each read in full before the next is asked for, so the store never
        // has more than one bucket's backlog on its way to the window at once.
        else if (lastWatch) await Promise.race([lastWatch.loadedP, pump.then(() => { throw failed; })]);
      }
      await Promise.race([allP, pump.then(() => { throw failed; })]);
      if (failed) throw failed;
      // One key's value as the store holds it now, whole (a JetStream direct get); undefined when the key has none.
      getOne = async (bucket, key) => {
        const m = await request(`$JS.API.DIRECT.GET.KV_${bucket}.$KV.${bucket}.${key}`, "");
        if (m.status === 404) return undefined;
        if (m.status && m.status >= 400) throw new Error(`the store said ${m.status}`);
        return parseValue(m.data);
      };
      setState({ phase: "live", error: null, attempt: 0, reads: state.reads + 1, liveAt: now(), missing: missing.map((x) => x.b) });
      try { o.onBatch?.(); } catch {}
      try { o.onLive?.(); } catch {}
      // Keep it alive: a PING every pingMs; one unanswered by the next means the link is gone. A bucket that did not
      // exist yet is asked for again.
      let missedAt = now();
      while (live() && !failed) {
        const ok = pong();
        await send("PING\r\n").catch(fail);
        const r = await Promise.race([ok.then(() => "pong"), Promise.resolve(sleep(pingMs)).then(() => "late"), pump.then(() => "closed")]);
        if (r === "late") { fail(new StaleError("no PONG")); break; }
        if (r === "closed" || failed) break;
        if (missing.length && now() - missedAt >= missingMs) {
          missedAt = now();
          for (const x of [...missing]) {
            toLoad = Infinity; // a late bucket's load end must not settle the first read again
            if ((await x.f()) === "ok") { missing.splice(missing.indexOf(x), 1); setState({ missing: missing.map((y) => y.b) }); }
          }
        }
        if (!live()) break;
        await Promise.race([Promise.resolve(sleep(pingMs)), pump]);
      }
      await pump;
      if (failed && !stopped) throw failed;
    } finally {
      getOne = null;
      fail(failed ?? new Error("closed"));
      await pump.catch(() => {});
    }
  }

  async function run() {
    let attempt = 0;
    while (!stopped) {
      try {
        await session();
      } catch (e) {
        if (stopped) break;
        const said = plainError(e, { host, user, pass });
        if (e instanceof AuthError) pass = null; // a join made since may have changed it: read it again next time
        const wait = Math.min(retryMax, backoffMs(attempt));
        // A session that was live starts the back-off again at 1 s.
        attempt = state.phase === "live" ? 1 : attempt + 1;
        setState({ phase: "down", error: said, attempt, nextTryAt: now() + (state.phase === "live" ? BACKOFF_FIRST_MS : wait) });
        await sleep(state.nextTryAt - now());
        continue;
      }
      if (stopped) break;
      setState({ phase: "down", error: plainError(new Error("closed"), { host, user, pass }), nextTryAt: now() + BACKOFF_FIRST_MS });
      await sleep(BACKOFF_FIRST_MS);
      attempt = 1;
    }
    setState({ phase: "stopped" });
  }

  return {
    run,
    state: () => ({ ...state }),
    /** One key's whole value from the store (task P10.SS1.SH1.T230); rejects while not live. */
    get: (bucket, key) => (getOne ? getOne(bucket, key) : Promise.reject(new Error("the live store is not connected"))),
    /** Drop the socket now (the next try follows the back-off). */
    drop() { try { sock?.close(); } catch {} },
    stop() { stopped = true; sessionNo++; try { sock?.close(); } catch {} },
  };
}
