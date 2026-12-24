// The master copy of the data model (task P30.SS1.SH1.T15, rebuild stage 3): the program the delta-store container on
// the Mac runs. Every machine holds one connection to it and sends its changes; the master merges them, numbers them,
// keeps them on its volume and only then confirms them and passes them to the other machines.
//
// It alone decides what is a conflict. When a write of the owner's lost to one made without sight of it, the master adds
// an OwnerInput entity with the owner's value, so every machine gets it and nothing the owner put in is ever dropped.
//
// One message is one JSON text over a WebSocket:
//   machine: hello, push, check, keys, fix, ping       master: welcome, ev, caught, ack, same, diff, want, checked, pong, no
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Server, ServerWebSocket } from "bun";
import {
  DeltaCopy,
  type DeltaEvent,
  entityOf,
  hashText,
  isRemoval,
  machineOf,
  numberOf,
  type OwnerLoss,
  replicaOf,
} from "./delta-copy.ts";
import { PATH } from "./delta-fill.js";

export const DELTA_PORT = 4310;
/** Characters of events in one message. */
export const BATCH_CHARS = 256 * 1024;

export type ToMaster =
  | {
      t: "hello";
      token: string;
      replica: string;
      epoch: string;
      seq: number;
    }
  | { t: "push"; ev: DeltaEvent[] }
  | { t: "check"; types: Record<string, [number, number]> }
  | {
      t: "keys";
      type: string;
      buckets: number[];
      keys: Record<string, string>;
    }
  | { t: "fix"; ev: DeltaEvent[] }
  | { t: "checked" }
  | { t: "ping" };

export type FromMaster =
  | {
      t: "welcome";
      epoch: string;
      seq: number;
      now: number;
      /** The last event of this copy the master has. */
      taken: number;
    }
  | { t: "ev"; ev: DeltaEvent[] }
  | { t: "caught" }
  | { t: "ack"; a: [n: number, seq: number][] }
  | { t: "same" }
  | { t: "diff"; types: Record<string, [number, number][]> }
  | { t: "want"; type: string; keys: string[] }
  | { t: "checked" }
  | { t: "pong"; now: number }
  | { t: "no"; why: string };

/** Events in messages of a size a slow link takes in one go. */
export function* batches(events: DeltaEvent[]): Generator<DeltaEvent[]> {
  let part: DeltaEvent[] = [];
  let chars = 0;
  for (const e of events) {
    const c = JSON.stringify(e).length;
    if (chars > 0 && chars + c > BATCH_CHARS) {
      yield part;
      part = [];
      chars = 0;
    }
    part.push(e);
    chars += c;
  }
  if (part.length > 0) yield part;
}

export interface MasterOptions {
  dir: string;
  /** Machine name to the SHA-256 of its password, asked at each sign-in. */
  tokens: () => Record<string, string>;
  port?: number;
  hostname?: string;
  now?: () => number;
  log?: (line: string) => void;
  foldBytes?: number;
}

interface Conn {
  machine: string;
  replica: string;
  since: string;
  /** Texts not yet given to the socket: it was full. */
  queue: string[];
  full: boolean;
}

export const sha256 = (s: string): string =>
  createHash("sha256").update(s).digest("hex");

function signedIn(
  token: unknown,
  replica: unknown,
  tokens: Record<string, string>,
): string | null {
  if (typeof token !== "string" || typeof replica !== "string") return null;
  const machine = replica.slice(0, replica.indexOf("~"));
  const want = Object.hasOwn(tokens, machine) ? tokens[machine] : undefined;
  if (want === undefined) return null;
  const a = Buffer.from(sha256(token));
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b) ? machine : null;
}

/** The OwnerInput that keeps an owner's value which lost (entity OwnerInput of the model). */
export function keptInput(
  loss: OwnerLoss,
  now: number,
): { key: string; set: Record<string, unknown> } {
  const id = `conflict-${hashText([loss.id, loss.type, loss.key, loss.field]).replace(".", "-")}`;
  const field = loss.field.split(PATH).join(".");
  const winner = machineOf(loss.won.id);
  const said =
    typeof loss.value === "string" ? loss.value : JSON.stringify(loss.value);
  return {
    key: `_._.input.${id}`,
    set: {
      id,
      kind: "conflict",
      where: loss.type,
      to: loss.key,
      task: loss.key.split(".").slice(2).join("."),
      text: said,
      at: new Date(loss.at).toISOString(),
      status: "failed",
      error: loss.won.removed
        ? `Your ${field} was kept, not used: ${winner} removed this at ${new Date(loss.won.at).toISOString()} without having seen it.`
        : `Your ${field} was kept, not used: ${winner} and ${machineOf(loss.id)} changed it while apart, and ${winner}'s change of ${new Date(loss.won.at).toISOString()} is newer.`,
      // What "use mine" needs to put it back.
      conflict: {
        type: loss.type,
        key: loss.key,
        field: loss.field,
        value: loss.value,
        from: machineOf(loss.id),
        ...("value" in loss.won ? { won: loss.won.value } : {}),
        wonBy: winner,
        wonAt: new Date(loss.won.at).toISOString(),
        flaggedAt: new Date(now).toISOString(),
      },
    },
  };
}

export class DeltaMaster {
  readonly copy: DeltaCopy;
  private readonly conns = new Set<ServerWebSocket<Conn>>();
  private server: Server<Conn> | undefined;
  private readonly now: () => number;
  private flagged = 0;

  constructor(private readonly o: MasterOptions) {
    this.now = o.now ?? Date.now;
    this.copy = new DeltaCopy({
      dir: o.dir,
      machine: "master",
      ...(o.foldBytes !== undefined ? { foldBytes: o.foldBytes } : {}),
    });
    if (this.copy.meta.epoch === "") {
      const e = new Uint8Array(8);
      crypto.getRandomValues(e);
      this.copy.setMeta({ epoch: Buffer.from(e).toString("hex") });
      this.copy.flush();
    }
  }

  // ---------------------------------------------------------------- merging

  /**
   * Take one machine's events in order. Returns the confirmations, what the other machines need, and what the sender
   * needs (the values its losing events lost to). `fix`: the events are repairs found by a check, not new writes.
   */
  take(
    events: DeltaEvent[],
    replica: string,
    fix = false,
  ): { acks: [number, number][]; others: DeltaEvent[]; back: DeltaEvent[] } {
    const acks: [number, number][] = [];
    const others: DeltaEvent[] = [];
    const back: DeltaEvent[] = [];
    for (const e0 of events) {
      if (typeof e0?.type !== "string" || typeof e0.key !== "string") continue;
      const n = numberOf(e0.id);
      if (!fix) {
        if (replicaOf(e0.id) !== replica) continue; // nobody writes in another's name
        if (n <= (this.copy.taken.get(replica) ?? 0)) {
          acks.push([n, 0]);
          back.push(...this.standing(e0));
          continue;
        }
      }
      // The owner's inputs are never removed (the model, OwnerInput).
      const refused = isRemoval(e0) && entityOf(e0) === "ownerinput";
      const { seq: _s, more: _m, base, ...plain } = e0;
      const seq = this.copy.meta.seq + 1;
      const e: DeltaEvent = {
        ...plain,
        seq,
        ...(fix ? {} : { base: base ?? 0 }),
      };
      const r = refused
        ? { w: 0 as const, lost: true, ownerLosses: [], moved: false }
        : this.copy.apply(e);
      if (r.moved) {
        const { base: _b, ...told } = e;
        others.push(told);
      }
      if (!fix) {
        this.copy.took(replica, n);
        acks.push([n, r.moved ? seq : 0]);
        if (r.lost) back.push(...this.standing(e));
      }
      for (const loss of r.ownerLosses) {
        const flag = this.flag(loss);
        others.push(...flag);
        back.push(...flag);
      }
    }
    this.copy.flush();
    return { acks, others, back };
  }

  /** The whole entity an event is about, as it stands. */
  private standing(e: DeltaEvent): DeltaEvent[] {
    const ent = this.copy.entity(entityOf(e), e.key);
    return ent === undefined ? [] : this.copy.eventsOf(ent);
  }

  private flag(loss: OwnerLoss): DeltaEvent[] {
    const { key, set } = keptInput(loss, this.now());
    if (this.copy.fields("ownerinput", key) !== undefined) return [];
    this.flagged += 1;
    this.o.log?.(
      `conflict: kept the owner's ${loss.field} of ${loss.key} as ${key}`,
    );
    const n = this.copy.meta.n + 1;
    this.copy.setMeta({ n });
    const e: DeltaEvent = {
      type: "ownerinput.put",
      key,
      set,
      at: this.now(),
      id: `${this.copy.meta.replica}:${n}`,
      owner: true,
      seq: this.copy.meta.seq + 1,
    };
    this.copy.apply(e);
    return [e];
  }

  // ---------------------------------------------------------------- the connections

  private send(ws: ServerWebSocket<Conn>, m: FromMaster): void {
    ws.data.queue.push(JSON.stringify(m));
    this.pump(ws);
  }

  private pump(ws: ServerWebSocket<Conn>): void {
    const c = ws.data;
    while (!c.full && c.queue.length > 0) {
      const sent = ws.send(c.queue.shift() as string);
      // -1: taken, but the socket is full until `drain`. 0: the connection is gone.
      if (sent === -1) c.full = true;
      else if (sent === 0) {
        c.queue.length = 0;
        return;
      }
    }
  }

  private tell(ws: ServerWebSocket<Conn>, events: DeltaEvent[]): void {
    for (const ev of batches(events)) this.send(ws, { t: "ev", ev });
  }

  private others(ws: ServerWebSocket<Conn>, events: DeltaEvent[]): void {
    if (events.length === 0) return;
    for (const other of this.conns) if (other !== ws) this.tell(other, events);
  }

  private receive(ws: ServerWebSocket<Conn>, m: ToMaster): void {
    const c = ws.data;
    if (m.t === "hello") {
      const machine = signedIn(m.token, m.replica, this.o.tokens());
      if (machine === null) {
        this.send(ws, {
          t: "no",
          why: "the master refused this machine's password (run fleetctl delta join)",
        });
        ws.close(4001, "refused");
        return;
      }
      // One connection per copy: an older one of the same copy is dead.
      for (const old of this.conns)
        if (old !== ws && old.data.replica === m.replica) old.close(4000);
      c.machine = machine;
      c.replica = m.replica;
      this.conns.add(ws);
      const known = m.epoch === this.copy.meta.epoch;
      const since = known && m.seq <= this.copy.meta.seq ? m.seq : 0;
      this.send(ws, {
        t: "welcome",
        // A machine ahead of the master (the volume was put back from a backup) has to start from nothing too.
        epoch:
          known && m.seq > this.copy.meta.seq
            ? this.renew()
            : this.copy.meta.epoch,
        seq: this.copy.meta.seq,
        now: this.now(),
        taken: this.copy.taken.get(m.replica) ?? 0,
      });
      this.tell(ws, this.copy.changesSince(since));
      this.send(ws, { t: "caught" });
      this.o.log?.(`${machine}: connected (had ${m.seq}, sent from ${since})`);
      return;
    }
    if (c.machine === "") {
      ws.close(4001, "say hello first");
      return;
    }
    if (m.t === "ping") this.send(ws, { t: "pong", now: this.now() });
    else if (m.t === "push" || m.t === "fix") {
      const r = this.take(m.ev, c.replica, m.t === "fix");
      this.tell(ws, r.back);
      if (r.acks.length > 0) this.send(ws, { t: "ack", a: r.acks });
      this.others(ws, r.others);
      this.copy.foldIfLarge();
    } else if (m.t === "check") {
      const mine = this.copy.digests();
      const types: Record<string, [number, number][]> = {};
      for (const type of new Set([
        ...Object.keys(mine),
        ...Object.keys(m.types),
      ]))
        if (mine[type]?.join() !== m.types[type]?.join())
          types[type] = this.copy.bucketDigests(type);
      if (Object.keys(types).length === 0) this.send(ws, { t: "same" });
      else this.send(ws, { t: "diff", types });
    } else if (m.t === "keys") {
      const mine = this.copy.keyDigests(m.type, m.buckets);
      const want: string[] = [];
      const out: DeltaEvent[] = [];
      for (const key of new Set([
        ...Object.keys(mine),
        ...Object.keys(m.keys),
      ])) {
        if (mine[key] === m.keys[key]) continue;
        const ent = this.copy.entity(m.type, key);
        if (ent !== undefined) out.push(...this.copy.eventsOf(ent));
        if (m.keys[key] !== undefined) want.push(key);
      }
      this.tell(ws, out);
      if (want.length > 0)
        this.send(ws, { t: "want", type: m.type, keys: want });
    } else if (m.t === "checked") this.send(ws, { t: "checked" });
  }

  private renew(): string {
    const epoch = `${this.copy.meta.epoch.slice(0, 16)}-${this.now().toString(36)}`;
    this.copy.setMeta({ epoch });
    this.copy.flush();
    return epoch;
  }

  // ---------------------------------------------------------------- the server

  health(): Record<string, unknown> {
    return {
      ok: true,
      epoch: this.copy.meta.epoch,
      seq: this.copy.meta.seq,
      entities: this.copy.counts(),
      flagged: this.flagged,
      machines: [...this.conns].map((w) => ({
        machine: w.data.machine,
        since: w.data.since,
      })),
    };
  }

  listen(): number {
    const self = this;
    this.server = Bun.serve<Conn>({
      port: this.o.port ?? DELTA_PORT,
      hostname: this.o.hostname ?? "0.0.0.0",
      fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === "/sync") {
          const data: Conn = {
            machine: "",
            replica: "",
            since: new Date(self.now()).toISOString(),
            queue: [],
            full: false,
          };
          return server.upgrade(req, { data })
            ? undefined
            : new Response("a WebSocket is needed here", { status: 426 });
        }
        if (url.pathname === "/health") return Response.json(self.health());
        return new Response("not found", { status: 404 });
      },
      websocket: {
        maxPayloadLength: 64 * 1024 * 1024,
        backpressureLimit: 64 * 1024 * 1024,
        idleTimeout: 60,
        message(ws, text) {
          try {
            self.receive(ws, JSON.parse(String(text)) as ToMaster);
          } catch (e) {
            self.o.log?.(
              `${ws.data.machine || "?"}: ${e instanceof Error ? e.message : String(e)}`,
            );
            ws.close(1011, "could not take that message");
          }
        },
        drain(ws) {
          ws.data.full = false;
          self.pump(ws);
        },
        close(ws) {
          if (self.conns.delete(ws))
            self.o.log?.(`${ws.data.machine}: disconnected`);
        },
      },
    });
    return this.server.port as number;
  }

  async stop(): Promise<void> {
    await this.server?.stop(true);
    this.server = undefined;
    this.copy.close();
  }
}

/** The passwords' hashes from the mounted file, read again whenever it changes, so a join needs no restart. */
export function tokensFrom(file: string): () => Record<string, string> {
  let at = -1;
  let held: Record<string, string> = {};
  return () => {
    try {
      const m = existsSync(file) ? statSync(file).mtimeMs : -1;
      if (m !== at) {
        held =
          m < 0
            ? {}
            : (JSON.parse(readFileSync(file, "utf8")) as Record<
                string,
                string
              >);
        at = m;
      }
    } catch {
      // being replaced: the ones held stand until the next sign-in
    }
    return held;
  };
}
