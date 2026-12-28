// A small in-memory live store that speaks the NATS protocol the window's client uses (stream info and batched direct
// gets), and counts what it was asked for and what it sent (task P30.SS1.SH1.T13).

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const enc = new TextEncoder();

interface Msg {
  seq: number;
  subject: string;
  data: string;
  del: boolean;
}

/** Buckets as streams of one message per subject, each with its own sequence. */
export class FakeStore {
  /** A smaller page than the client asks for, when set (a store may cap its replies); none when undefined. */
  pageBytes?: number;
  streams = new Map<string, { created: string; last: number; msgs: Msg[] }>();
  sent: string[] = [];
  asked: { stream: string; filter: string; from: number }[] = [];
  /** The streams whose state was asked for (task P30.SS1.SH1.T74). */
  infos: string[] = [];
  /** Every connection opened, open ones among them; and the notices sent (headers only, no value). */
  connects = 0;
  open = new Set<{ close(): void }>();
  notices: string[] = [];
  /** Down: every connection is refused. */
  down = false;
  /** An older store that refuses to say what changes. */
  noNotices = false;
  private doors = new Set<{
    sid: string;
    stream: string;
    filters: string[];
    from: number;
    tell(m: Msg): void;
  }>();
  /** The notices still waited for. */
  waitingDoors() {
    return [...this.doors].map((d) => ({
      stream: d.stream,
      filters: d.filters,
      from: d.from,
    }));
  }
  /** Take the store away: every connection ends and no new one opens, until `down` is false again. */
  stop() {
    this.down = true;
    for (const c of [...this.open]) c.close();
  }
  private ring(stream: string, m: Msg) {
    for (const d of [...this.doors])
      if (
        d.stream === stream &&
        m.seq >= d.from &&
        d.filters.some((f) => FakeStore.matches(f, m.subject))
      )
        d.tell(m);
  }
  stream(b: string) {
    const name = `KV_${b}`;
    let s = this.streams.get(name);
    if (!s) {
      s = { created: "2026-12-01T00:00:00Z", last: 0, msgs: [] };
      this.streams.set(name, s);
    }
    return s;
  }
  put(b: string, key: string, value: unknown, del = false) {
    const s = this.stream(b);
    const subject = `$KV.${b}.${key}`;
    s.msgs = s.msgs.filter((m) => m.subject !== subject);
    s.msgs.push({
      seq: ++s.last,
      subject,
      data: del ? "" : JSON.stringify(value),
      del,
    });
    this.ring(`KV_${b}`, s.msgs.at(-1) as Msg);
  }
  /** A line of the Ship's Log stream (`log.<machine>.<spacedock>.<id>`). */
  log(key: string, value: unknown) {
    let s = this.streams.get("LOG");
    if (!s) {
      s = { created: "2026-12-01T00:00:00Z", last: 0, msgs: [] };
      this.streams.set("LOG", s);
    }
    s.msgs.push({
      seq: ++s.last,
      subject: `log.${key}`,
      data: JSON.stringify(value),
      del: false,
    });
    this.ring("LOG", s.msgs.at(-1) as Msg);
  }
  del(b: string, key: string) {
    this.put(b, key, null, true);
  }
  private static matches(filter: string, subject: string) {
    const f = filter.split(".");
    const s = subject.split(".");
    for (let i = 0; i < f.length; i++) {
      if (f[i] === ">") return s.length > i;
      if (s[i] === undefined || (f[i] !== "*" && f[i] !== s[i])) return false;
    }
    return f.length === s.length;
  }
  connect() {
    if (this.down) throw new Error("connection refused");
    this.connects++;
    const mine: (typeof this.doors extends Set<infer D> ? D : never)[] = [];
    const out: Uint8Array[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const push = (text: string) => {
      out.push(enc.encode(text));
      wake?.();
    };
    push('INFO {"headers":true}\r\n');
    const reply = (subject: string, head: string, data = "") => {
      const h = enc.encode(`${head}\r\n\r\n`).length;
      const n = enc.encode(data).length;
      push(`HMSG ${subject} 1 ${h} ${h + n}\r\n${head}\r\n\r\n${data}\r\n`);
    };
    const conn = {
      read: async () => {
        while (!out.length && !closed)
          await new Promise<void>((r) => {
            wake = r;
          });
        return out.shift() ?? null;
      },
      write: async (text: string) => {
        if (closed) throw new Error("the socket is closed");
        if (text === "PING\r\n") return push("PONG\r\n");
        // A subscription given up (no count after its number): its notice comes no more.
        for (const [, sid] of text.matchAll(/^UNSUB (\d+)\r$/gm))
          for (const d of mine) if (d.sid === sid) this.doors.delete(d);
        const m =
          /^(?:SUB \S+ \S+\r\n|UNSUB [^\r]+\r\n)*PUB (\S+) (\S+) \d+\r\n([\s\S]*)\r\n$/.exec(
            text,
          );
        if (!m) return;
        const [, subject, to, body] = m as unknown as string[];
        const info = /^\$JS\.API\.STREAM\.INFO\.(.+)$/.exec(subject as string);
        if (info) {
          this.infos.push(info[1] as string);
          const s = this.streams.get(info[1] as string);
          const j = s
            ? { created: s.created, state: { last_seq: s.last } }
            : { error: { code: 404 } };
          const d = JSON.stringify(j);
          push(`MSG ${to} 1 ${enc.encode(d).length}\r\n${d}\r\n`);
          return;
        }
        const make = /^\$JS\.API\.CONSUMER\.CREATE\.(.+)$/.exec(
          subject as string,
        );
        if (make) {
          const cfg = JSON.parse(body as string).config;
          const said = (j: unknown) => {
            const d = JSON.stringify(j);
            push(`MSG ${to} 1 ${enc.encode(d).length}\r\n${d}\r\n`);
          };
          if (this.noNotices)
            return said({ error: { code: 403, description: "refused" } });
          const stream = make[1] as string;
          const door = {
            sid: String(/\.n\.(\d+)$/.exec(cfg.deliver_subject)?.[1]),
            stream,
            filters: cfg.filter_subjects as string[],
            from: cfg.opt_start_seq as number,
            // One notice, then its subscription is over (UNSUB <sid> 1).
            tell: (x: Msg) => {
              this.doors.delete(door);
              this.notices.push(x.subject);
              const head = `NATS/1.0\r\nNats-Msg-Size: ${x.data.length}\r\n\r\n`;
              const n = enc.encode(head).length;
              push(
                // As the real server: under the value's own subject, by the number of the subscription.
                `HMSG ${x.subject} ${door.sid} $JS.ACK.${stream}.c.1.${x.seq}.1.0.0 ${n} ${n}\r\n${head}\r\n`,
              );
            },
          };
          said({ name: "c" });
          this.doors.add(door);
          mine.push(door);
          const old = this.streams
            .get(stream)
            ?.msgs.find(
              (x) =>
                x.seq >= door.from &&
                door.filters.some((f) => FakeStore.matches(f, x.subject)),
            );
          if (old) door.tell(old);
          return;
        }
        const get = /^\$JS\.API\.DIRECT\.GET\.(.+)$/.exec(subject as string);
        if (!get) return;
        const q = JSON.parse(body as string);
        if (Array.isArray(q.multi_last)) {
          this.asked.push({
            stream: get[1] as string,
            filter: `${q.multi_last.length} keys`,
            from: 0,
          });
          const hit = (this.streams.get(get[1] as string)?.msgs ?? []).filter(
            (x) => q.multi_last.includes(x.subject),
          );
          if (!hit.length)
            return reply(to as string, "NATS/1.0 404 No Results");
          for (const x of hit) {
            this.sent.push(x.subject);
            reply(
              to as string,
              `NATS/1.0\r\nNats-Subject: ${x.subject}\r\nNats-Sequence: ${x.seq}${x.del ? "\r\nKV-Operation: DEL" : ""}`,
              x.data,
            );
          }
          return reply(to as string, "NATS/1.0 204 EOB\r\nNats-Num-Pending: 0");
        }
        const filter = q.next_by_subj as string;
        this.asked.push({ stream: get[1] as string, filter, from: q.seq });
        const all = (this.streams.get(get[1] as string)?.msgs ?? []).filter(
          (x) => x.seq >= q.seq && FakeStore.matches(filter, x.subject),
        );
        if (!all.length) return reply(to as string, "NATS/1.0 404 No Results");
        // A page ends at `batch` messages or `max_bytes`, whichever comes first (as the real store does): the rest
        // waits for the next request, which the Nats-Num-Pending in the end-of-batch status says.
        const now: typeof all = [];
        let bytes = 0;
        const cap = this.pageBytes
          ? Math.min(q.max_bytes || Infinity, this.pageBytes)
          : q.max_bytes;
        for (const x of all) {
          if (now.length >= q.batch) break;
          const size = x.data.length + x.subject.length;
          if (cap && now.length > 0 && bytes + size > cap) break;
          now.push(x);
          bytes += size;
        }
        for (const x of now) {
          this.sent.push(x.subject);
          reply(
            to as string,
            `NATS/1.0\r\nNats-Subject: ${x.subject}\r\nNats-Sequence: ${x.seq}${x.del ? "\r\nKV-Operation: DEL" : ""}`,
            x.data,
          );
        }
        reply(
          to as string,
          `NATS/1.0 204 EOB\r\nNats-Num-Pending: ${all.length - now.length}`,
        );
      },
      close: () => {
        closed = true;
        for (const d of mine) this.doors.delete(d);
        this.open.delete(conn);
        wake?.();
      },
    };
    this.open.add(conn);
    return conn;
  }
}

export function clientOf(
  s: FakeStore,
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  values: any,
  cursors = new Map(),
  own?: unknown,
) {
  return store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors,
    own,
    pageBatch: 3,
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    answerMs: 1000,
    pollLimitMs: 5000,
  });
}

/**
 * Take what a test put into the window's live values away again. The check runs many test files in one process and
 * lib.js is loaded once there, so values left behind show up as projects in the next file's pages.
 */
export function forgetLive(
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  lib: any,
  shared: { delete(key: string): unknown },
): void {
  const v = lib.liveValues();
  for (const [name, m] of v.buckets)
    for (const key of [...m.keys()]) v.set(name, key, undefined);
  lib.setLivePages(null);
  lib.setLiveWho({ here: null, home: null });
  lib.setLiveState({ phase: "off", error: null });
  shared.delete("mp.view");
  shared.delete("mp.project");
  // The start's steps: the next test file reads its own.
  // biome-ignore lint/suspicious/noExplicitAny: the mod's own state
  const steps = (globalThis as any).__fvCopyTrace;
  if (steps) steps.length = 0;
}
