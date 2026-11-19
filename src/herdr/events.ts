// Event subscription (plan task 31): `events.subscribe` as a stream. It yields
// the snapshot first, then each change in the order the core reports it, and
// reconnects by itself: when the connection drops (or goes quiet past the
// heartbeat window, or the core says the subscriber fell behind) it connects
// again, takes a fresh snapshot, and yields only what differs from what the
// stream last knew, then carries on with changes.
//
// The protocol (herdr-core 0.1.21): the connection that sent `events.subscribe`
// carries only notifications afterwards, so each (re)subscribe uses a connection
// of its own. A notification is `event` with params `{ seq, terminal, type,
// data }`, `heartbeat` (every 15 s) or `missed`. The reply holds the snapshot and
// its `seq`; only events with a higher `seq` follow it. Event types and their
// data, as observed: `created` (the terminal), `labels` ({labels}), `status`
// ({status, reported, records}: a program's OSC 7501 report), `turn` ({state,
// turn}), `foreground`, `finished` ({exit_code, finished_ms, reason, signal}),
// `removed`; `lost`, `restarted`, `keep`, `title`, `size` and `doc` are passed
// through as they come. Standard library only.
import { createHcClient, HcError } from "./client.ts";
import type { HcStreamSession } from "./transport.ts";
import type { EventsSubscribeRequest, Terminal } from "./types.ts";

/** One item of the stream, in the order the consumer must apply it. */
export type HcEventItem =
  /** The first subscription's snapshot, and the sequence changes follow from. */
  | { type: "snapshot"; seq: number; terminals: Terminal[] }
  /** After a reconnect: only what differs from what the stream last knew. */
  | {
      type: "diff";
      seq: number;
      added: Terminal[];
      changed: Terminal[];
      removed: string[];
    }
  /** One change the core reported. */
  | {
      type: "change";
      seq: number;
      /** The event type: `labels`, `status`, `turn`, `created`, `finished`, ... */
      event: string;
      terminal: string;
      data: unknown;
    };

export interface HcEventsOptions {
  /** A new connection to the core for each (re)subscribe; the stream owns it and closes it. */
  connect: () => Promise<HcStreamSession>;
  /** Only one terminal, the children of one, or terminals with these labels. */
  filter?: EventsSubscribeRequest;
  /** A connection with no line (heartbeats included) for this long is dead. Default 45000 ms (three heartbeats). */
  staleMs?: number;
  /** Wait this long after a failed reconnect before the next try. Default 1000 ms. */
  retryMs?: number;
  /** Aborting ends the stream at once, also while it waits for the next event. */
  signal?: AbortSignal;
}

interface EventParams {
  seq?: unknown;
  terminal?: unknown;
  type?: unknown;
  data?: unknown;
}

type Mail =
  | { kind: "event"; params: EventParams }
  | { kind: "missed" }
  | { kind: "ended" };

/** The notifications of one connection, in order, with a wait that can time out or be woken. */
class Mailbox {
  private items: Mail[] = [];
  private waiter: ((m: Mail | "timeout") => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private staleMs: number;

  constructor(staleMs: number) {
    this.staleMs = staleMs;
  }

  push(m: Mail): void {
    if (this.waiter !== null) this.settle(m);
    else this.items.push(m);
  }

  /** Any line at all (a heartbeat) proves the connection alive: restart the window. */
  alive(): void {
    if (this.waiter !== null) this.arm();
  }

  next(): Promise<Mail | "timeout"> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => {
      this.waiter = resolve;
      this.arm();
    });
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle("timeout"), this.staleMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private settle(m: Mail | "timeout"): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const w = this.waiter;
    this.waiter = null;
    w?.(m);
  }
}

// The state the stream believes each terminal is in, so a reconnect can say
// what really changed. Events are applied as they pass; one this module does not
// understand marks the terminal dirty, so the next diff reports it (never missed,
// at worst reported once too often).
interface Known {
  terminal: Terminal | null; // null: only known to exist
  dirty: boolean;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** Apply one event to the known terminals. */
function apply(
  known: Map<string, Known>,
  terminal: string,
  type: string,
  data: unknown,
): void {
  if (type === "removed") {
    known.delete(terminal);
    return;
  }
  const d = asRecord(data);
  if (type === "created") {
    known.set(
      terminal,
      d !== null && typeof d.address === "string"
        ? { terminal: d as unknown as Terminal, dirty: false }
        : { terminal: null, dirty: true },
    );
    return;
  }
  const k = known.get(terminal);
  if (k === undefined) return; // not one this stream follows
  if (k.terminal === null || d === null) {
    k.dirty = true;
    return;
  }
  const t = k.terminal as unknown as Record<string, unknown>;
  switch (type) {
    case "labels":
      t.labels = d.labels ?? {};
      break;
    case "status":
      t.status = d.status ?? null;
      if ("reported" in d) t.reported = d.reported;
      if ("records" in d) t.records = d.records;
      break;
    case "turn":
      t.turn = d.turn;
      break;
    case "foreground":
      t.foreground = d;
      break;
    case "finished":
      Object.assign(t, d, { state: "finished" });
      break;
    default:
      k.dirty = true; // lost, restarted, keep, title, size, doc, or new
  }
}

/** Fields of a terminal that move without an event of their own. */
const VOLATILE = new Set(["status_ms"]);

function same(a: Terminal, b: Terminal): boolean {
  const norm = (t: Terminal): string =>
    JSON.stringify(
      Object.entries(t as unknown as Record<string, unknown>)
        .filter(([key, v]) => !VOLATILE.has(key) && v !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : 1)),
    );
  return norm(a) === norm(b);
}

function diffOf(known: Map<string, Known>, snapshot: Terminal[]) {
  const added: Terminal[] = [];
  const changed: Terminal[] = [];
  const seen = new Set<string>();
  for (const t of snapshot) {
    seen.add(t.address);
    const k = known.get(t.address);
    if (k === undefined) added.push(t);
    else if (k.dirty || k.terminal === null || !same(k.terminal, t))
      changed.push(t);
  }
  const removed = [...known.keys()].filter((a) => !seen.has(a));
  return { added, changed, removed };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/**
 * Stream the core's events. The first item is the snapshot; the changes
 * follow in order. On a dropped connection the stream reconnects and yields a
 * `diff` (only if something differs) before the changes continue. The first
 * connection failing is thrown (the core is not running, say); after that it
 * retries until the consumer stops. End it with `signal` or the generator's
 * `return`.
 */
export async function* subscribeEvents(
  options: HcEventsOptions,
): AsyncGenerator<HcEventItem, void, undefined> {
  const staleMs = options.staleMs ?? 45_000;
  const retryMs = options.retryMs ?? 1_000;
  const filter = options.filter ?? {};
  const signal = options.signal;
  const known = new Map<string, Known>();
  let first = true;
  let session: HcStreamSession | undefined;
  let mailbox: Mailbox | undefined;
  const wake = (): void => mailbox?.push({ kind: "ended" });
  signal?.addEventListener("abort", wake, { once: true });

  try {
    for (;;) {
      if (signal?.aborted) return;
      const box = new Mailbox(staleMs);
      mailbox = box;
      let snapshot: { seq: number; terminals: Terminal[] };
      try {
        session = await options.connect();
        session.onNotification((method, params) => {
          box.alive();
          if (method === "event") {
            const p = asRecord(params);
            if (p !== null) box.push({ kind: "event", params: p });
          } else if (method === "missed") box.push({ kind: "missed" });
        });
        session.onClose(() => box.push({ kind: "ended" }));
        const client = createHcClient(session);
        await client.hello();
        snapshot = await client.call("events.subscribe", { ...filter });
      } catch (e) {
        session?.close();
        session = undefined;
        if (first || !(e instanceof HcError)) throw e;
        if (signal?.aborted) return;
        await sleep(retryMs);
        continue;
      }
      if (signal?.aborted) return;

      // The snapshot, or what a reconnect's snapshot adds to what is known.
      let lastSeq = snapshot.seq;
      if (first) {
        first = false;
        for (const t of snapshot.terminals)
          known.set(t.address, { terminal: t, dirty: false });
        yield {
          type: "snapshot",
          seq: snapshot.seq,
          terminals: snapshot.terminals,
        };
      } else {
        const d = diffOf(known, snapshot.terminals);
        known.clear();
        for (const t of snapshot.terminals)
          known.set(t.address, { terminal: t, dirty: false });
        if (d.added.length + d.changed.length + d.removed.length > 0)
          yield { type: "diff", seq: snapshot.seq, ...d };
      }

      // Changes, in order, until this connection ends.
      for (;;) {
        const m = await box.next();
        if (m === "timeout" || m.kind === "missed" || m.kind === "ended") break;
        const p = m.params;
        const seq = typeof p.seq === "number" ? p.seq : 0;
        if (seq !== 0 && seq <= lastSeq) continue; // the snapshot already holds it
        if (seq !== 0) lastSeq = seq;
        const terminal = typeof p.terminal === "string" ? p.terminal : "";
        const type = typeof p.type === "string" ? p.type : "event";
        apply(known, terminal, type, p.data);
        yield {
          type: "change",
          seq,
          event: type,
          terminal,
          data: p.data ?? null,
        };
      }
      session.close();
      session = undefined;
      if (signal?.aborted) return;
    }
  } finally {
    signal?.removeEventListener("abort", wake);
    session?.close();
  }
}
