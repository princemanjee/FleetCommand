// A machine's side of the delta sync (task P30.SS1.SH1.T15, rebuild stage 3): its full copy on disk, the queue of
// changes the master has not confirmed, and the connection that moves both.
//
// Every change is written to this machine's copy first and shows here at once, connected or not. What the master has
// not confirmed waits in the copy's own log, so it survives a restart, and goes when the connection is back. The watcher
// runs one of these on a machine that joined (`fleetctl delta join`). Other programs hand it changes as files in
// `<fleet home>/delta/intake/`, which waits too when no watcher runs.
//
// Every 5 minutes, and on demand, the whole copy is checked against the master's: one pair of hashes per entity type goes
// out, and only what differs comes back.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  DeltaCopy,
  type DeltaEvent,
  type Field,
  hashText,
  machineOf,
  renameOver,
  same,
} from "./delta-copy.ts";
import { bucketOf, compose, flatten, typeOf } from "./delta-fill.js";
import {
  batches,
  DELTA_PORT,
  type FromMaster,
  type ToMaster,
} from "./delta-master.ts";
import type { FeedStore } from "./livestore-feed.ts";
import { type LogLine, OWNER_NAMES } from "./livestore-keys.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const SECRET_DELTA = "delta-sync";
/** The owner's answer to Q6 (23 Dec 2026): a full check every 5 minutes, plus on demand. */
export const CHECK_EVERY_MS = 5 * 60_000;

export const deltaDir = (fleetHome: string): string => join(fleetHome, "delta");
export const copyDir = (fleetHome: string): string =>
  join(deltaDir(fleetHome), "copy");
const intakeDir = (fleetHome: string): string =>
  join(deltaDir(fleetHome), "intake");

/** What `fleetctl delta join` records on its machine. No secret. */
export interface DeltaJoin {
  machine: string;
  /** Where the master answers this machine: the Mac's Tailscale address, or the host's name inside a container. */
  host: string;
  port: number;
  joinedAt: string;
}

export function readDeltaJoin(fleetHome: string): DeltaJoin | null {
  try {
    const j = JSON.parse(
      readFileSync(join(deltaDir(fleetHome), "join.json"), "utf8"),
    ) as Partial<DeltaJoin>;
    if (typeof j.machine !== "string" || typeof j.host !== "string")
      return null;
    return {
      machine: j.machine,
      host: j.host,
      port: Number(j.port ?? DELTA_PORT),
      joinedAt: String(j.joinedAt ?? ""),
    };
  } catch {
    return null;
  }
}

function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, text);
  renameOver(tmp, file);
}

export function writeDeltaJoin(fleetHome: string, j: DeltaJoin): void {
  mkdirSync(deltaDir(fleetHome), { recursive: true });
  writeWhole(
    join(deltaDir(fleetHome), "join.json"),
    `${JSON.stringify(j, null, 2)}\n`,
  );
}

// ------------------------------------------------------------------ changes from other programs

export type Intake =
  | {
      do: "put";
      type: string;
      key: string;
      set?: Record<string, unknown>;
      unset?: string[];
      remove?: boolean;
      owner?: boolean;
    }
  | { do: "check" };

/** Hand a change to the program that holds this machine's copy. It is on disk when this returns. */
export function handIn(fleetHome: string, x: Intake): void {
  const dir = intakeDir(fleetHome);
  mkdirSync(dir, { recursive: true });
  const name = `${Date.now().toString().padStart(14, "0")}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeWhole(join(dir, `${name}.json`), JSON.stringify(x));
}

// ------------------------------------------------------------------ what the owner said

const isOwner = (who: unknown): boolean =>
  typeof who === "string" && OWNER_NAMES.includes(who.toLowerCase());

/** The fields of a fed value that are the owner's own input: never dropped, whatever wins. */
export function ownerFields(
  type: string,
  value: Record<string, unknown>,
): string[] {
  if (type === "hold" || type === "approval") {
    const a = value.answer as { by?: unknown } | undefined;
    // An answer with no name on it is the owner's: the First Mate's carry its own.
    return a && (a.by === undefined || isOwner(a.by)) ? ["answer"] : [];
  }
  if (type === "logentry" && isOwner(value.from)) return Object.keys(value);
  if (type === "ownerinput") return Object.keys(value);
  return [];
}

// ------------------------------------------------------------------ the machine

export interface DeltaState {
  machine: string;
  copy: string;
  master: string;
  connected: boolean;
  /** Changes written here that the master has not confirmed. */
  waiting: number;
  seq: number;
  entities: Record<string, number>;
  /** Owner inputs kept because a newer change won. */
  kept: number;
  clockOffMs: number;
  lastEventAt?: string;
  lastCheck?: { at: string; differed: string[]; got: number; sent: number };
  bytesIn: number;
  bytesOut: number;
  error?: string;
  pid: number;
  at: string;
}

export interface MachineOptions {
  fleetHome: string;
  join: DeltaJoin;
  password: () => Promise<string>;
  now?: () => number;
  log?: (line: string) => void;
  checkEveryMs?: number;
  retryMs?: number;
  retryMaxMs?: number;
  /** Told of each event that arrived from the master, with its size on the wire. */
  onEvents?: (events: DeltaEvent[], bytes: number) => void;
}

/** The lock's holder when it is a live program other than this one. */
function heldBy(file: string): number | null {
  try {
    const { pid, host } = JSON.parse(readFileSync(file, "utf8")) as {
      pid: number;
      host: string;
    };
    if (host !== hostname() || pid === process.pid) return null;
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM" ? -1 : null;
  }
}

const TICK_MS = 250;
const PING_MS = 5_000;
const SILENT_MS = 15_000;

export class DeltaMachine {
  readonly copy: DeltaCopy;
  private ws: WebSocket | undefined;
  private ready = false;
  private helloAt = 0;
  private heardAt = 0;
  private pingAt = 0;
  private retryAt = 0;
  private failures = 0;
  private opening = false;
  /** The last event number of the batch on its way, until the master confirms it. */
  private inFlight: number | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastCheck: DeltaState["lastCheck"];
  private checking: { differed: string[]; got: number; sent: number } | null =
    null;
  private checkAt = 0;
  private wantCheck = false;
  private kept = -1;
  private bytesIn = 0;
  private bytesOut = 0;
  private lastEventAt: string | undefined;
  private error: string | undefined;
  private stateText = "";
  private stateAt = 0;
  private waiters: (() => void)[] = [];
  /** The waiters the running check answers: those who asked before it began. */
  private asked: (() => void)[] = [];
  private readonly lock: string;
  private readonly now: () => number;

  /** Throws when another live program holds this machine's copy. */
  constructor(private readonly o: MachineOptions) {
    this.now = o.now ?? Date.now;
    const dir = deltaDir(o.fleetHome);
    mkdirSync(intakeDir(o.fleetHome), { recursive: true });
    this.lock = join(dir, "lock.json");
    const pid = heldBy(this.lock);
    if (pid !== null)
      throw new Error(`the delta copy is held by another program (${pid})`);
    writeWhole(
      this.lock,
      JSON.stringify({ pid: process.pid, host: hostname() }),
    );
    this.copy = new DeltaCopy({
      dir: copyDir(o.fleetHome),
      machine: o.join.machine,
    });
  }

  start(): this {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
    return this;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    this.ready = false;
    ws?.close();
    this.saveState(true);
    this.copy.close();
    rmSync(this.lock, { force: true });
  }

  get connected(): boolean {
    return this.ready;
  }

  private tick(): void {
    try {
      const t = this.now();
      this.takeIntake();
      if (this.ws === undefined) {
        if (!this.opening && t >= this.retryAt) void this.open();
      } else if (t - this.heardAt > SILENT_MS)
        this.drop("the master stopped answering");
      else if (this.ready) {
        if (t - this.pingAt >= PING_MS) {
          this.pingAt = t;
          this.send({ t: "ping" });
        }
        this.push();
        if (
          (this.wantCheck ||
            t - this.checkAt >= (this.o.checkEveryMs ?? CHECK_EVERY_MS)) &&
          this.checking === null &&
          this.copy.waiting.length === 0
        )
          this.beginCheck();
      }
      this.copy.foldIfLarge();
      this.saveState(false);
    } catch (e) {
      this.o.log?.(`delta: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ---------------------------------------------------------------- changes made here

  /** Write a change here and queue it for the master. It is on this machine's disk when this returns. */
  put(
    type: string,
    key: string,
    set: Record<string, unknown>,
    by: { owner?: boolean; unset?: string[] } = {},
  ): DeltaEvent[] {
    const out = this.copy.local(
      type,
      key,
      { set, unset: by.unset ?? [] },
      { owner: by.owner === true, now: this.now() },
    );
    this.copy.flush();
    this.push();
    return out;
  }

  remove(type: string, key: string, owner = false): DeltaEvent[] {
    if (type === "ownerinput")
      throw new Error("an owner's input is never removed");
    const out = this.copy.local(
      type,
      key,
      { remove: true },
      { owner, now: this.now() },
    );
    this.copy.flush();
    this.push();
    return out;
  }

  /**
   * A value as this machine's records have it now. Only fields the records changed go out: one somebody changed
   * here or on another machine since, and the records did not, keeps that change.
   */
  feed(bucket: string, key: string, value: unknown): DeltaEvent[] {
    const type = typeOf(bucket, key);
    const next = flatten(type, value);
    const ent = this.copy.entity(type, key);
    const set: Record<string, unknown> = {};
    for (const [n, v] of Object.entries(next)) {
      const cur = ent?.f.get(n);
      if (cur !== undefined && "v" in cur && same(cur.v, v)) continue;
      if (ent?.fed?.get(n) === hashText(v)) continue;
      set[n] = v;
    }
    const unset: string[] = [];
    const ours = (f: Field) =>
      f.feed === true && machineOf(f.id) === this.copy.machine;
    for (const [n, f] of ent?.f ?? [])
      if (
        !Object.hasOwn(next, n) &&
        "v" in f &&
        (ours(f) || (ent?.fed?.get(n) ?? "-") !== "-")
      )
        unset.push(n);
    const said =
      value !== null && typeof value === "object"
        ? ownerFields(type, value as Record<string, unknown>)
        : [];
    const now = this.now();
    const mine: Record<string, unknown> = {};
    for (const n of said)
      if (Object.hasOwn(set, n)) {
        mine[n] = set[n];
        delete set[n];
      }
    return [
      ...this.copy.local(
        type,
        key,
        { set: mine },
        { owner: true, feed: true, now },
      ),
      ...this.copy.local(type, key, { set, unset }, { feed: true, now }),
    ];
  }

  /** This machine's copy as the feed's store (src/livestore-feed.ts): it reads and writes with no connection. */
  feedStore(): FeedStore {
    const read = (bucket: string, key: string): unknown => {
      const f = this.copy.fields(typeOf(bucket, key), key);
      return f === undefined ? null : compose(f);
    };
    return {
      get: async (bucket, key) => read(bucket, key),
      values: async (bucket, machine) => {
        const out = new Map<string, Record<string, unknown>>();
        for (const [type, byKey] of this.copy.entities)
          for (const key of byKey.keys()) {
            if (
              !key.startsWith(`${machine}.`) ||
              bucketOf(type, key) !== bucket
            )
              continue;
            const v = read(bucket, key);
            if (v !== null && typeof v === "object")
              out.set(key, v as Record<string, unknown>);
          }
        return out;
      },
      put: async (bucket, key, value) => {
        this.feed(bucket, key, value);
      },
      delete: async (bucket, key) => {
        this.copy.local(
          typeOf(bucket, key),
          key,
          { remove: true },
          { feed: true, now: this.now() },
        );
      },
      append: async (key, line: LogLine) => {
        this.feed("log", key, line);
      },
      confirm: async () => {
        this.copy.flush();
        this.push();
      },
      close: () => {},
    };
  }

  private takeIntake(): void {
    const dir = intakeDir(this.o.fleetHome);
    const names = readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .sort();
    for (const name of names) {
      const file = join(dir, name);
      let x: Intake;
      try {
        x = JSON.parse(readFileSync(file, "utf8")) as Intake;
      } catch (e) {
        // Kept under another name: a change nobody can read is still never thrown away.
        this.o.log?.(`delta: could not read ${file}: ${String(e)}`);
        renameOver(file, `${file}.unread`);
        continue;
      }
      if (x.do === "check") this.wantCheck = true;
      else if (x.remove && x.type !== "ownerinput")
        this.remove(x.type, x.key, x.owner === true);
      else
        this.put(x.type, x.key, x.set ?? {}, {
          owner: x.owner === true,
          unset: x.unset ?? [],
        });
      rmSync(file, { force: true });
    }
  }

  // ---------------------------------------------------------------- the connection

  private async open(): Promise<void> {
    this.opening = true;
    try {
      const token = await this.o.password();
      const ws = new WebSocket(
        `ws://${this.o.join.host}:${this.o.join.port}/sync`,
      );
      this.ws = ws;
      this.heardAt = this.now();
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.helloAt = this.now();
        this.send({
          t: "hello",
          token,
          replica: this.copy.meta.replica,
          epoch: this.copy.meta.epoch,
          seq: this.copy.meta.seq,
        });
      };
      ws.onmessage = (m) => {
        if (this.ws !== ws) return;
        const text = String(m.data);
        this.heardAt = this.now();
        this.bytesIn += Buffer.byteLength(text);
        try {
          this.receive(JSON.parse(text) as FromMaster, text.length);
        } catch (e) {
          this.drop(e instanceof Error ? e.message : String(e));
        }
      };
      ws.onerror = () => {
        if (this.ws === ws) this.drop("the master cannot be reached");
      };
      ws.onclose = () => {
        if (this.ws === ws) this.drop("the connection closed");
      };
    } catch (e) {
      this.drop(e instanceof Error ? e.message : String(e));
    } finally {
      this.opening = false;
    }
  }

  private drop(why: string): void {
    const ws = this.ws;
    this.ws = undefined;
    if (this.ready || this.error === undefined)
      this.o.log?.(`delta: not connected (${why}); changes wait here`);
    // A refusal the master spelled out says more than the close that follows it.
    if (this.error === undefined || this.ready) this.error = why;
    this.ready = false;
    this.inFlight = undefined;
    this.checking = null;
    // The check they asked for is lost with the connection: the next one answers them.
    this.waiters.unshift(...this.asked.splice(0));
    this.failures += 1;
    this.retryAt =
      this.now() +
      Math.min(
        this.o.retryMaxMs ?? 5_000,
        (this.o.retryMs ?? 500) * 2 ** Math.min(this.failures - 1, 10),
      );
    try {
      ws?.close();
    } catch {
      // gone already
    }
  }

  private send(m: ToMaster): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(m);
    this.bytesOut += Buffer.byteLength(text);
    this.ws.send(text);
  }

  private receive(m: FromMaster, chars: number): void {
    const copy = this.copy;
    switch (m.t) {
      case "welcome": {
        const t = this.now();
        const wasNew = copy.meta.epoch !== m.epoch;
        if (wasNew) copy.newMaster(m.epoch);
        copy.clock(Math.round(m.now + (t - this.helloAt) / 2 - t));
        for (const w of [...copy.waiting]) {
          // Confirmed, but the confirmation was lost with the connection.
          if (w.n <= m.taken) copy.confirm(w.n, 0);
          // A state the records have since moved on from: only the last one is worth sending.
          else if (w.e.feed && !w.e.owner && this.passed(w.e))
            copy.confirm(w.n, 0);
        }
        this.ready = true;
        this.failures = 0;
        if (this.error !== undefined) this.o.log?.("delta: connected again");
        this.error = undefined;
        // After a break the whole copy is checked once what waited is in.
        this.wantCheck = true;
        this.push();
        break;
      }
      case "ev":
        for (const e of m.ev) copy.apply(e);
        this.lastEventAt = new Date(this.now()).toISOString();
        this.kept = -1;
        if (this.checking !== null) this.checking.got += m.ev.length;
        this.o.onEvents?.(m.ev, chars);
        break;
      case "ack":
        for (const [n, seq] of m.a) copy.confirm(n, seq);
        if (m.a.some(([n]) => n === this.inFlight)) this.inFlight = undefined;
        this.push();
        break;
      case "same":
        this.endCheck();
        break;
      case "diff":
        for (const [type, theirs] of Object.entries(m.types)) {
          const mine = copy.bucketDigests(type);
          const buckets: number[] = [];
          theirs.forEach((d, i) => {
            if (d.join() !== mine[i]?.join()) buckets.push(i);
          });
          this.checking?.differed.push(type);
          this.send({
            t: "keys",
            type,
            buckets,
            keys: copy.keyDigests(type, buckets),
          });
        }
        this.send({ t: "checked" });
        break;
      case "want": {
        const out: DeltaEvent[] = [];
        for (const key of m.keys) {
          const ent = copy.entity(m.type, key);
          if (ent !== undefined) out.push(...copy.eventsOf(ent));
        }
        if (this.checking !== null) this.checking.sent += out.length;
        for (const ev of batches(out)) this.send({ t: "fix", ev });
        break;
      }
      case "checked":
        this.endCheck();
        break;
      case "no":
        this.error = m.why;
        this.o.log?.(`delta: ${m.why}`);
        break;
    }
  }

  /** Whether no field holds this write any more. */
  private passed(e: DeltaEvent): boolean {
    const ent = this.copy.entity(
      e.type.slice(0, e.type.lastIndexOf(".")),
      e.key,
    );
    if (ent === undefined) return true;
    if (ent.rm?.id === e.id) return false;
    for (const f of ent.f.values()) if (f.id === e.id) return false;
    return true;
  }

  /** Send the next batch of what waits, one batch on its way at a time. */
  private push(): void {
    if (!this.ready || this.inFlight !== undefined) return;
    const first = batches(this.copy.waiting.slice(0, 2000).map((w) => w.e));
    const ev = first.next().value as DeltaEvent[] | undefined;
    if (ev === undefined) return;
    this.copy.flush();
    this.inFlight = this.copy.waiting[ev.length - 1]?.n;
    this.send({ t: "push", ev });
  }

  // ---------------------------------------------------------------- the whole check

  private beginCheck(): void {
    this.wantCheck = false;
    this.checkAt = this.now();
    this.asked = this.waiters.splice(0);
    this.checking = { differed: [], got: 0, sent: 0 };
    this.send({ t: "check", types: this.copy.digests() });
  }

  private endCheck(): void {
    if (this.checking === null) return;
    const c = this.checking;
    this.checking = null;
    this.copy.flush();
    this.lastCheck = { at: new Date(this.now()).toISOString(), ...c };
    if (c.differed.length > 0)
      this.o.log?.(
        `delta: the check mended ${c.differed.join(", ")} (${c.got} changes taken, ${c.sent} sent)`,
      );
    for (const f of this.asked.splice(0)) f();
  }

  /** Check the whole copy against the master's now. Resolves when it is done. */
  check(): Promise<void> {
    this.wantCheck = true;
    return new Promise((res) => {
      this.waiters.push(res);
    });
  }

  // ---------------------------------------------------------------- how it stands

  state(): DeltaState {
    if (this.kept < 0) {
      this.kept = 0;
      for (const ent of this.copy.entities.get("ownerinput")?.values() ?? [])
        if (
          ent.f.get("kind")?.v === "conflict" &&
          ent.f.get("status")?.v !== "sent"
        )
          this.kept += 1;
    }
    return {
      machine: this.copy.machine,
      copy: this.copy.meta.replica,
      master: `${this.o.join.host}:${this.o.join.port}`,
      connected: this.ready,
      waiting: this.copy.waiting.length,
      seq: this.copy.meta.seq,
      entities: this.copy.counts(),
      kept: this.kept,
      clockOffMs: this.copy.meta.off,
      ...(this.lastEventAt !== undefined
        ? { lastEventAt: this.lastEventAt }
        : {}),
      ...(this.lastCheck !== undefined ? { lastCheck: this.lastCheck } : {}),
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
      ...(this.error !== undefined ? { error: this.error } : {}),
      pid: process.pid,
      at: new Date(this.now()).toISOString(),
    };
  }

  /** `<fleet home>/delta/state.json`, for `fleetctl delta status`: at most every 2 s. */
  private saveState(always: boolean): void {
    const t = this.now();
    if (!always && t - this.stateAt < 2000) return;
    this.stateAt = t;
    const text = JSON.stringify(this.state());
    if (text === this.stateText) return;
    this.stateText = text;
    writeWhole(join(deltaDir(this.o.fleetHome), "state.json"), text);
  }
}

export function readDeltaState(fleetHome: string): DeltaState | null {
  const file = join(deltaDir(fleetHome), "state.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeltaState;
  } catch {
    return null;
  }
}
