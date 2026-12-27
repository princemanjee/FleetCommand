// A small NATS client for the live store's join, doctor and status checks (P26.SS1.SH1.T3).
// It speaks the text protocol over a TCP socket or a WebSocket and does the few JetStream key-value calls those
// checks need: make a bucket, put a key, read a key. No package: the same module runs on Bun everywhere.
import { connect as netConnect } from "node:net";

export interface NatsAuth {
  user: string;
  pass: string;
}

export interface NatsMessage {
  subject: string;
  data: string;
  /** The status of a header-only message (503: nobody is listening). */
  status?: number;
}

export interface NatsConn {
  /** Errors the server sent (`-ERR`), oldest first. */
  errors: string[];
  /** Send one message and wait for the first answer. Rejects early on a permission refusal. */
  request(
    subject: string,
    payload: string,
    ms?: number,
    /** Header lines such as `KV-Operation: DEL`; sent as a header message. */
    headers?: string[],
  ): Promise<NatsMessage>;
  close(): void;
  /** True once the connection ended, from either side. */
  readonly closed?: boolean;
}

export class NatsError extends Error {
  /** True when the server refused this user the subject. */
  readonly refused: boolean;
  constructor(message: string, refused = false) {
    super(message);
    this.refused = refused;
  }
}

interface Wire {
  send(text: string): void;
  close(): void;
}

/** Cut as many whole protocol frames as the buffer holds. */
function frames(
  buf: Buffer,
  onLine: (line: string) => void,
  onMsg: (m: NatsMessage, sid: string) => void,
): Buffer {
  let b = buf;
  for (;;) {
    const eol = b.indexOf("\r\n");
    if (eol < 0) return b;
    const line = b.subarray(0, eol).toString("utf8");
    const parts = line.split(" ");
    const op = parts[0] as string;
    if (op === "MSG" || op === "HMSG") {
      const hm = op === "HMSG";
      // MSG <subject> <sid> [reply] <#bytes>; HMSG <subject> <sid> [reply] <#hdr> <#total>
      const nums = hm ? 2 : 1;
      const total = Number(parts[parts.length - 1]);
      const hdr = hm ? Number(parts[parts.length - 2]) : 0;
      const need = eol + 2 + total + 2;
      if (b.length < need) return b;
      void nums;
      const payload = b.subarray(eol + 2, eol + 2 + total);
      let status: number | undefined;
      if (hm) {
        const head = payload.subarray(0, hdr).toString("utf8");
        const m = /^NATS\/1\.0\s+(\d+)/.exec(head);
        if (m) status = Number(m[1]);
      }
      onMsg(
        {
          subject: parts[1] as string,
          data: payload.subarray(hdr).toString("utf8"),
          status,
        },
        parts[2] as string,
      );
      b = b.subarray(need);
      continue;
    }
    onLine(line);
    b = b.subarray(eol + 2);
  }
}

/**
 * Connect and sign in. `url` is `nats://host:port` (TCP) or `ws://host:port` (WebSocket). Rejects when the server
 * refuses the user or does not answer within `ms`.
 */
export function connectNats(
  url: string,
  auth: NatsAuth,
  ms = 4000,
): Promise<NatsConn> {
  return new Promise((resolve, reject) => {
    const errors: string[] = [];
    const waiting = new Map<
      string,
      { resolve: (m: NatsMessage) => void; reject: (e: Error) => void }
    >();
    let wire: Wire | undefined;
    let ready = false;
    let closed = false;
    let buf: Buffer = Buffer.alloc(0);
    let seq = 0;
    const inbox = `_INBOX.${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const fail = (e: Error): void => {
      if (!ready) {
        done();
        reject(e);
      }
      for (const w of waiting.values()) w.reject(e);
      waiting.clear();
    };
    const done = (): void => {
      closed = true;
      clearTimeout(timer);
      try {
        wire?.close();
      } catch {
        /* already closed */
      }
    };
    const timer = setTimeout(
      () => fail(new NatsError(`no answer from ${url} in ${ms} ms`)),
      ms,
    );
    const onLine = (line: string): void => {
      if (line.startsWith("INFO ")) {
        wire?.send(
          `CONNECT ${JSON.stringify({
            verbose: false,
            pedantic: false,
            user: auth.user,
            pass: auth.pass,
            protocol: 1,
            headers: true,
            no_responders: true,
            lang: "fleetctl",
            version: "1",
          })}\r\nSUB ${inbox}.* 1\r\nPING\r\n`,
        );
      } else if (line === "PING") wire?.send("PONG\r\n");
      else if (line === "PONG") {
        if (!ready) {
          ready = true;
          clearTimeout(timer);
          resolve(conn);
        }
      } else if (line.startsWith("-ERR")) {
        const text = line.slice(4).trim().replace(/^'|'$/g, "");
        errors.push(text);
        if (/Authorization|Authentication/i.test(text) || !ready)
          fail(new NatsError(text));
        else if (/Permissions Violation/i.test(text)) {
          const e = new NatsError(text, true);
          // an answer that is waiting will never come
          for (const w of waiting.values()) w.reject(e);
          waiting.clear();
        }
      }
    };
    const onMsg = (m: NatsMessage): void => {
      const w = waiting.get(m.subject);
      if (w === undefined) return;
      waiting.delete(m.subject);
      w.resolve(m);
    };
    const onBytes = (chunk: Buffer): void => {
      buf = frames(Buffer.concat([buf, chunk]), onLine, onMsg);
    };
    const conn: NatsConn = {
      errors,
      request(subject, payload, wait = 3000, headers) {
        const reply = `${inbox}.${++seq}`;
        return new Promise<NatsMessage>((res, rej) => {
          const t = setTimeout(() => {
            waiting.delete(reply);
            rej(new NatsError(`no answer to ${subject} in ${wait} ms`));
          }, wait);
          waiting.set(reply, {
            resolve: (m) => {
              clearTimeout(t);
              res(m);
            },
            reject: (e) => {
              clearTimeout(t);
              rej(e);
            },
          });
          const bytes = Buffer.byteLength(payload);
          if (headers !== undefined && headers.length > 0) {
            const head = `NATS/1.0\r\n${headers.join("\r\n")}\r\n\r\n`;
            const hb = Buffer.byteLength(head);
            wire?.send(
              `HPUB ${subject} ${reply} ${hb} ${hb + bytes}\r\n${head}${payload}\r\n`,
            );
          } else
            wire?.send(`PUB ${subject} ${reply} ${bytes}\r\n${payload}\r\n`);
        });
      },
      close: done,
      get closed() {
        return closed;
      },
    };
    try {
      if (url.startsWith("ws://") || url.startsWith("wss://")) {
        const ws = new WebSocket(url);
        ws.binaryType = "arraybuffer";
        wire = { send: (t) => ws.send(t), close: () => ws.close() };
        ws.onmessage = (ev) => {
          const d = ev.data;
          onBytes(
            typeof d === "string"
              ? Buffer.from(d)
              : Buffer.from(d as ArrayBuffer),
          );
        };
        ws.onerror = () => fail(new NatsError(`cannot reach ${url}`));
        ws.onclose = () => {
          if (closed) return;
          fail(new NatsError(`${url} closed the connection`));
          closed = true;
        };
      } else {
        const m = /^nats:\/\/([^:/]+):(\d+)$/.exec(url);
        if (m === null) throw new NatsError(`not a NATS address: ${url}`);
        const sock = netConnect({ host: m[1] as string, port: Number(m[2]) });
        wire = {
          send: (t) => void sock.write(t),
          close: () => void sock.destroy(),
        };
        sock.on("data", (d: string | Buffer) =>
          onBytes(typeof d === "string" ? Buffer.from(d) : d),
        );
        sock.on("error", (e) =>
          fail(new NatsError(`cannot reach ${url}: ${e.message}`)),
        );
        sock.on("close", () => {
          if (closed) return;
          fail(new NatsError(`${url} closed the connection`));
          closed = true;
        });
      }
    } catch (e) {
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

// ----------------------------------------------------------------- JetStream key-value

const BUCKET = /^[A-Za-z0-9_-]+$/;

function api(m: NatsMessage): Record<string, unknown> {
  if (m.status === 503)
    throw new NatsError("the store has no JetStream for this user");
  try {
    return JSON.parse(m.data) as Record<string, unknown>;
  } catch {
    throw new NatsError(`unreadable answer: ${m.data.slice(0, 80)}`);
  }
}

function apiError(
  j: Record<string, unknown>,
): { code: number; err: number } | null {
  const e = j.error as { code?: number; err_code?: number } | undefined;
  return e === undefined ? null : { code: e.code ?? 0, err: e.err_code ?? 0 };
}

/** Make the key bucket if it is not there: the same stream a key-value client makes (one value per key kept). */
export async function ensureBucket(c: NatsConn, bucket: string): Promise<void> {
  if (!BUCKET.test(bucket)) throw new NatsError(`bad bucket name ${bucket}`);
  const cfg = {
    name: `KV_${bucket}`,
    subjects: [`$KV.${bucket}.>`],
    retention: "limits",
    max_consumers: -1,
    max_msgs: -1,
    max_bytes: -1,
    max_age: 0,
    max_msgs_per_subject: 1,
    max_msg_size: -1,
    storage: "file",
    discard: "new",
    num_replicas: 1,
    duplicate_window: 120_000_000_000,
    allow_rollup_hdrs: true,
    allow_direct: true,
    deny_delete: true,
  };
  const j = api(
    await c.request(`$JS.API.STREAM.CREATE.KV_${bucket}`, JSON.stringify(cfg)),
  );
  const e = apiError(j);
  // 10058: the stream already exists with this name; fine.
  if (e !== null && e.err !== 10058)
    throw new NatsError(
      `could not make bucket ${bucket}: error ${e.err || e.code}`,
    );
}

/** Put one key; resolves with the stream sequence. Rejects with `refused` when the user may not write it. */
export async function kvPut(
  c: NatsConn,
  bucket: string,
  key: string,
  value: string,
): Promise<number> {
  const m = await c.request(`$KV.${bucket}.${key}`, value);
  if (m.status === 503) throw new NatsError(`bucket ${bucket} does not exist`);
  const j = api(m);
  const e = apiError(j);
  if (e !== null)
    throw new NatsError(`put ${key} failed: error ${e.err || e.code}`);
  return Number(j.seq ?? 0);
}

/** Read one key's last value and the time it was put; null when the key is not there. */
export async function kvGet(
  c: NatsConn,
  bucket: string,
  key: string,
): Promise<{ value: string; time: string } | null> {
  const j = api(
    await c.request(
      `$JS.API.STREAM.MSG.GET.KV_${bucket}`,
      JSON.stringify({ last_by_subj: `$KV.${bucket}.${key}` }),
    ),
  );
  const e = apiError(j);
  if (e !== null) {
    if (e.code === 404 || e.err === 10037 || e.err === 10059) return null;
    throw new NatsError(`get ${key} failed: error ${e.err || e.code}`);
  }
  const msg = j.message as { data?: string; time?: string; hdrs?: string };
  // A deleted or purged key keeps its last message as a marker: that is no value.
  if (
    typeof msg.hdrs === "string" &&
    /KV-Operation:\s*(DEL|PURGE)/i.test(
      Buffer.from(msg.hdrs, "base64").toString("utf8"),
    )
  )
    return null;
  return {
    value: Buffer.from(msg.data ?? "", "base64").toString("utf8"),
    time: msg.time ?? "",
  };
}

/**
 * Every subject a stream holds that matches `filter` (a key bucket's subjects are `$KV.<bucket>.<key>`; a
 * deleted key's marker still counts). The server answers in pages; every page is read.
 */
export async function streamSubjects(
  c: NatsConn,
  stream: string,
  filter: string,
): Promise<string[]> {
  const out: string[] = [];
  for (let offset = 0, guard = 0; guard < 10_000; guard++) {
    const j = api(
      await c.request(
        `$JS.API.STREAM.INFO.${stream}`,
        JSON.stringify({ subjects_filter: filter, offset }),
        10_000,
      ),
    );
    const e = apiError(j);
    if (e !== null) {
      // 10059: no such stream; it holds nothing.
      if (e.code === 404 || e.err === 10059) return out;
      throw new NatsError(`could not list ${stream}: error ${e.err || e.code}`);
    }
    const subjects =
      (j.state as { subjects?: Record<string, number> } | undefined)
        ?.subjects ?? {};
    const page = Object.keys(subjects);
    out.push(...page);
    offset += page.length;
    const total = Number(j.total ?? offset);
    if (page.length === 0 || offset >= total) return out;
  }
  throw new NatsError(`could not list ${stream}: too many pages`);
}

export interface StreamState {
  name: string;
  /** When the stream was made: another one of the same name has another. */
  created: string;
  firstSeq: number;
  lastSeq: number;
}

/** Every stream of the store with its first and last sequence, in one question (pages of 256). */
export async function streamStates(c: NatsConn): Promise<StreamState[]> {
  const out: StreamState[] = [];
  for (;;) {
    const j = api(
      await c.request(
        "$JS.API.STREAM.LIST",
        JSON.stringify({ offset: out.length }),
        10_000,
      ),
    );
    const e = apiError(j);
    if (e !== null)
      throw new NatsError(`could not list the streams: ${e.err || e.code}`);
    const page = (j.streams ?? []) as {
      config?: { name?: string };
      created?: string;
      state?: { first_seq?: number; last_seq?: number };
    }[];
    for (const s of page)
      out.push({
        name: String(s.config?.name ?? ""),
        created: String(s.created ?? ""),
        firstSeq: Number(s.state?.first_seq ?? 0),
        lastSeq: Number(s.state?.last_seq ?? 0),
      });
    if (page.length === 0 || out.length >= Number(j.total ?? 0)) return out;
  }
}

/** Remove one subject's messages from a stream, with no marker left (a log line). */
export async function purgeSubject(
  c: NatsConn,
  stream: string,
  subject: string,
): Promise<void> {
  const e = apiError(
    api(
      await c.request(
        `$JS.API.STREAM.PURGE.${stream}`,
        JSON.stringify({ filter: subject }),
      ),
    ),
  );
  if (e !== null)
    throw new NatsError(`could not remove ${subject}: ${e.err || e.code}`);
}

/** The message with exactly this sequence; null when a later one of its subject replaced it. */
export async function exactSeq(
  c: NatsConn,
  stream: string,
  seq: number,
): Promise<{
  seq: number;
  subject: string;
  value: string;
  deleted: boolean;
} | null> {
  const j = api(
    await c.request(
      `$JS.API.STREAM.MSG.GET.${stream}`,
      JSON.stringify({ seq }),
      10_000,
    ),
  );
  const e = apiError(j);
  if (e !== null) {
    if (e.code === 404 || e.err === 10037) return null;
    throw new NatsError(`get seq ${seq} failed: error ${e.err || e.code}`);
  }
  const msg = j.message as {
    subject?: string;
    data?: string;
    hdrs?: string;
  };
  const deleted =
    typeof msg.hdrs === "string" &&
    /KV-Operation:\s*(DEL|PURGE)/i.test(
      Buffer.from(msg.hdrs, "base64").toString("utf8"),
    );
  return {
    seq,
    subject: msg.subject ?? "",
    value: deleted
      ? ""
      : Buffer.from(msg.data ?? "", "base64").toString("utf8"),
    deleted,
  };
}

/** Delete one key: the same delete marker a key-value client leaves, so a watcher sees the key go. */
export async function kvDelete(
  c: NatsConn,
  bucket: string,
  key: string,
): Promise<void> {
  const m = await c.request(`$KV.${bucket}.${key}`, "", 3000, [
    "KV-Operation: DEL",
  ]);
  if (m.status === 503) throw new NatsError(`bucket ${bucket} does not exist`);
  const e = apiError(api(m));
  if (e !== null)
    throw new NatsError(`delete ${key} failed: error ${e.err || e.code}`);
}

/** The most Ship's Log lines the store keeps; the oldest go first. */
export const LOG_STREAM = "LOG";
export const LOG_MAX_MSGS = 50_000;

/**
 * Make the Ship's Log stream if it is not there: one line per subject (`log.<key>`), so a line sent twice is
 * still one line, and capped, the oldest dropped.
 */
export async function ensureLogStream(c: NatsConn): Promise<void> {
  const cfg = {
    name: LOG_STREAM,
    subjects: ["log.>"],
    retention: "limits",
    max_consumers: -1,
    max_msgs: LOG_MAX_MSGS,
    max_bytes: -1,
    max_age: 0,
    max_msgs_per_subject: 1,
    max_msg_size: -1,
    storage: "file",
    discard: "old",
    num_replicas: 1,
    allow_direct: true,
  };
  const e = apiError(
    api(
      await c.request(
        `$JS.API.STREAM.CREATE.${LOG_STREAM}`,
        JSON.stringify(cfg),
      ),
    ),
  );
  if (e !== null && e.err !== 10058)
    throw new NatsError(
      `could not make the log stream: error ${e.err || e.code}`,
    );
}

/** Append one Ship's Log line under `log.<key>`; resolves with the stream sequence. */
export async function logAppend(
  c: NatsConn,
  key: string,
  value: string,
): Promise<number> {
  const m = await c.request(`log.${key}`, value);
  if (m.status === 503) throw new NatsError("the log stream does not exist");
  const j = api(m);
  const e = apiError(j);
  if (e !== null)
    throw new NatsError(`log ${key} failed: error ${e.err || e.code}`);
  return Number(j.seq ?? 0);
}
