// A full copy of the data model that merges change events (task P30.SS1.SH1.T15, rebuild stage 3).
//
// The master (src/delta-master.ts, in Docker on the Mac) and every machine (src/delta-machine.ts) each hold one. All of
// them merge the same way, so they end the same whatever order the events came in:
//
// - Every field carries when it was written and by whom. The newest write wins, field by field; at the same time the
//   greater event id wins.
// - A removal carries a time too: fields written before it go, a field written after it brings the entity back.
// - `base` on an event is the last change of the master its writer had seen. A write that replaces one its writer had
//   not seen is a conflict; when the losing side is the owner's, it is reported so the master keeps and flags it.
//
// The copy lives in a folder: a whole copy in parts plus a log of every change since, in files small enough for the
// window's runtime to read. Every change is in the log before anything else is told of it.
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { partName, segName } from "./delta-fill.js";

/** One change in the model's shape (docs/design/fleetview-data-model.md, "Rules of the model"), with what merging needs. */
export interface DeltaEvent {
  /** `<entity type>.put` or `<entity type>.removed`. */
  type: string;
  key: string;
  /** The changed fields only. */
  set?: Record<string, unknown>;
  /** Fields that are not known any more. */
  unset?: string[];
  /** When it was written, in the master's time (ms). */
  at: number;
  /** `<machine>~<copy>:<n>`: who wrote it, and its number there. */
  id: string;
  /** The owner's own words or answer. */
  owner?: true;
  /** Put by the machine's feed from its records, not typed into the copy. */
  feed?: true;
  /** The master's number for it. */
  seq?: number;
  /** The last change of the master its writer had seen. */
  base?: number;
  /** Another part of the same write follows: its seq is reached only with the last part. */
  more?: true;
}

export interface Field {
  /** Absent when the field was removed. */
  v?: unknown;
  at: number;
  id: string;
  owner?: true;
  feed?: true;
  seq: number;
}

export interface Entity {
  type: string;
  key: string;
  f: Map<string, Field>;
  rm?: { at: number; id: string; seq: number };
  /** What this machine's feed last put in a field somebody else has since changed: a hash of the value. */
  fed?: Map<string, string>;
  /** The greatest seq in it. */
  seq: number;
  digest?: [number, number];
}

/** An owner's write that lost to one that had not seen it, or that it had not seen. */
export interface OwnerLoss {
  type: string;
  key: string;
  field: string;
  value: unknown;
  at: number;
  id: string;
  won: { value?: unknown; at: number; id: string; removed?: true };
}

export interface Applied {
  /** 1: every field took; "x": the entity went; lists: only these did; 0: nothing did. */
  w: 0 | 1 | "x" | [string[], string[]];
  /** The event, or part of it, lost to what the copy holds. */
  lost: boolean;
  ownerLosses: OwnerLoss[];
  /** The clocks moved, also when no value did. */
  moved: boolean;
}

export interface Waiting {
  n: number;
  /** The clock correction it was written with (ms). */
  off: number;
  e: DeltaEvent;
}

/** What a copy knows about itself. */
export interface Meta {
  /** This copy's own name in event ids. */
  replica: string;
  /** The master's own mark: a new one means the master started from nothing. */
  epoch: string;
  /** The last seq taken from the master (on the master: the last given). */
  seq: number;
  /** The last number this copy gave an event of its own. */
  n: number;
  /** Master time less this machine's time (ms). */
  off: number;
}

const later = (aAt: number, aId: string, bAt: number, bId: string): boolean =>
  aAt !== bAt ? aAt > bAt : aId > bId;

/** The copy's name in an event id, and the machine's. */
export const replicaOf = (id: string): string => id.slice(0, id.indexOf(":"));
export const machineOf = (id: string): string => id.slice(0, id.indexOf("~"));
export const numberOf = (id: string): number =>
  Number(id.slice(id.indexOf(":") + 1));

export const entityOf = (e: DeltaEvent): string =>
  e.type.slice(0, e.type.lastIndexOf("."));
export const isRemoval = (e: DeltaEvent): boolean =>
  e.type.endsWith(".removed");

export const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** Two 32-bit hashes of a text, for telling copies apart cheaply. */
export function hashPair(s: string): [number, number] {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return [(a ^ (a >>> 15)) >>> 0, (b ^ (b >>> 16)) >>> 0];
}
export const hashText = (v: unknown): string =>
  hashPair(JSON.stringify(v) ?? "").join(".");

/** Buckets of keys a type is split into when two copies look for what differs. */
export const DIGEST_BUCKETS = 64;
export const digestBucket = (key: string): number =>
  hashPair(key)[0] % DIGEST_BUCKETS;

/** An event with no more than about this many characters of fields is sent and logged in one piece. */
export const EVENT_CHARS = 200_000;

/** One event as several when its fields are too large for one line of the log. */
export function splitEvent(e: DeltaEvent): DeltaEvent[] {
  const set = e.set ?? {};
  if (JSON.stringify(set).length <= EVENT_CHARS) return [e];
  const out: DeltaEvent[] = [];
  let part: Record<string, unknown> = {};
  let chars = 0;
  const { unset, ...rest } = e;
  const flush = () => {
    if (chars > 0) out.push({ ...rest, set: part });
    part = {};
    chars = 0;
  };
  for (const [k, v] of Object.entries(set)) {
    const c = k.length + (JSON.stringify(v)?.length ?? 0);
    if (chars > 0 && chars + c > EVENT_CHARS) flush();
    part[k] = v;
    chars += c;
  }
  flush();
  if (unset !== undefined && unset.length > 0) out.push({ ...rest, unset });
  return out;
}

// ------------------------------------------------------------------ the files

/** A log file is closed for a new one past this size, and the copy's parts are cut at it. */
export const SEGMENT_BYTES = 256 * 1024;

interface Head {
  v: 1;
  gen: number;
  parts: number;
  /** The copy this one replaced, and how many log files it ended with: a reader finishes those and goes on. */
  from?: number;
  segs?: number;
}

/** A log line as it is kept. */
interface Line {
  e?: DeltaEvent;
  w?: Applied["w"];
  /** Written here and not confirmed by the master yet: its number and clock correction. */
  o?: [number, number];
  /** Confirmed: [number, seq]. */
  a?: [number, number];
  /** Given a corrected time: [number, at, clock correction]. */
  r?: [number, number, number];
  m?: Partial<Meta>;
  /** Every seq starts again at 0 (a new master). */
  z?: 1;
  /** The master took everything of a copy up to this number. */
  k?: [string, number];
}

type FieldCells = [
  at: number,
  id: string,
  flags: number,
  seq: number,
  value?: unknown,
];

const toCells = (f: Field): FieldCells => {
  const flags = (f.owner ? 1 : 0) | (f.feed ? 2 : 0);
  return "v" in f
    ? [f.at, f.id, flags, f.seq, f.v]
    : [f.at, f.id, flags, f.seq];
};
const fromCells = (c: FieldCells): Field => ({
  at: c[0],
  id: c[1],
  seq: c[3],
  ...(c[2] & 1 ? { owner: true as const } : {}),
  ...(c[2] & 2 ? { feed: true as const } : {}),
  ...(c.length > 4 ? { v: c[4] } : {}),
});

function writeAll(fd: number, text: string): number {
  const b = Buffer.from(text, "utf8");
  let at = 0;
  while (at < b.length) at += writeSync(fd, b, at, b.length - at);
  return b.length;
}

export interface CopyOptions {
  dir: string;
  /** The machine's name (the master's is `master`), as one key token. */
  machine: string;
  /** The log is folded into a new whole copy past this many bytes. */
  foldBytes?: number;
  log?: (line: string) => void;
}

export class DeltaCopy {
  readonly entities = new Map<string, Map<string, Entity>>();
  readonly waiting: Waiting[] = [];
  /** On the master: the last event number taken from each copy. */
  readonly taken = new Map<string, number>();
  meta: Meta;
  private head: Head = { v: 1, gen: 0, parts: 0 };
  private fd: number | undefined;
  private seg = 0;
  private segBytes = 0;
  private logBytes = 0;
  private dirty = false;

  constructor(private readonly o: CopyOptions) {
    const rand = Math.random().toString(36).slice(2, 7).padEnd(5, "0");
    this.meta = {
      replica: `${o.machine}~${rand}`,
      epoch: "",
      seq: 0,
      n: 0,
      off: 0,
    };
    mkdirSync(o.dir, { recursive: true });
    this.load();
  }

  get machine(): string {
    return this.o.machine;
  }

  entity(type: string, key: string): Entity | undefined {
    return this.entities.get(type)?.get(key);
  }

  /** The fields an entity holds now, or undefined when it is not there. */
  fields(type: string, key: string): Record<string, unknown> | undefined {
    const ent = this.entity(type, key);
    if (ent === undefined) return undefined;
    const out: Record<string, unknown> = {};
    let any = false;
    for (const [n, f] of ent.f)
      if ("v" in f) {
        out[n] = f.v;
        any = true;
      }
    return any ? out : undefined;
  }

  *all(): Generator<Entity> {
    for (const m of this.entities.values()) yield* m.values();
  }

  /** Entities that hold a value, by type. */
  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [type, m] of this.entities) {
      let n = 0;
      for (const ent of m.values()) if (live(ent)) n++;
      if (n > 0) out[type] = n;
    }
    return out;
  }

  // ---------------------------------------------------------------- merging

  /** Merge one event into memory. `mine`: this machine's name, so what its feed put is remembered when it is replaced. */
  private merge(e: DeltaEvent): Applied {
    const type = entityOf(e);
    let byKey = this.entities.get(type);
    if (byKey === undefined) {
      byKey = new Map();
      this.entities.set(type, byKey);
    }
    let ent = byKey.get(e.key);
    if (ent === undefined) {
      ent = { type, key: e.key, f: new Map(), seq: 0 };
      byKey.set(e.key, ent);
    }
    const seq = e.seq ?? 0;
    const out: Applied = { w: 0, lost: false, ownerLosses: [], moved: false };
    const base = e.base ?? Number.POSITIVE_INFINITY;
    // Neither side had seen the other: a different copy wrote it, after the last change this writer knew.
    const unseen = (id: string, s: number): boolean =>
      s > base && replicaOf(id) !== replicaOf(e.id);
    const mine = (f: Field): boolean =>
      f.feed === true && machineOf(f.id) === this.o.machine;
    const ownFeed = e.feed === true && machineOf(e.id) === this.o.machine;
    const remember = (name: string, f: Field): void => {
      if (ownFeed || !mine(f)) return;
      (ent as Entity).fed ??= new Map();
      const fed = (ent as Entity).fed as Map<string, string>;
      if (!fed.has(name)) fed.set(name, "v" in f ? hashText(f.v) : "-");
    };

    if (isRemoval(e)) {
      if (ent.rm !== undefined && !later(e.at, e.id, ent.rm.at, ent.rm.id)) {
        out.lost = e.id !== ent.rm.id;
        if (!out.lost && seq > ent.rm.seq) ent.rm.seq = seq;
        ent.seq = Math.max(ent.seq, seq);
        return out;
      }
      const gone: string[] = [];
      for (const [name, f] of ent.f) {
        if (later(f.at, f.id, e.at, e.id)) {
          out.lost = true;
          continue;
        }
        if (f.owner && "v" in f && unseen(f.id, f.seq))
          out.ownerLosses.push(
            lossOf(type, e.key, name, f, {
              at: e.at,
              id: e.id,
              removed: true,
            }),
          );
        remember(name, f);
        if ("v" in f) gone.push(name);
        ent.f.delete(name);
      }
      ent.rm = { at: e.at, id: e.id, seq };
      out.moved = true;
      if (gone.length > 0) out.w = live(ent) ? [[], gone] : "x";
    } else {
      const took: string[] = [];
      const dropped: string[] = [];
      let whole = true;
      const one = (name: string, has: boolean, v: unknown): void => {
        const e1 = ent as Entity;
        const cur = e1.f.get(name);
        if (cur !== undefined && cur.id === e.id) {
          // The same write again (its number from the master, or a resend).
          if (seq > cur.seq) cur.seq = seq;
          whole = false;
          return;
        }
        const next: Field = {
          at: e.at,
          id: e.id,
          seq,
          ...(e.owner ? { owner: true as const } : {}),
          ...(e.feed ? { feed: true as const } : {}),
          ...(has ? { v } : {}),
        };
        const rm = e1.rm;
        if (rm !== undefined && !later(e.at, e.id, rm.at, rm.id)) {
          whole = false;
          out.lost = true;
          if (e.owner && has && unseen(rm.id, rm.seq))
            out.ownerLosses.push(
              lossOf(type, e.key, name, next, {
                at: rm.at,
                id: rm.id,
                removed: true,
              }),
            );
          return;
        }
        if (cur !== undefined && !later(e.at, e.id, cur.at, cur.id)) {
          whole = false;
          out.lost = true;
          if (e.owner && has && unseen(cur.id, cur.seq) && !same(cur.v, v))
            out.ownerLosses.push(
              lossOf(type, e.key, name, next, {
                at: cur.at,
                id: cur.id,
                ...("v" in cur ? { value: cur.v } : {}),
              }),
            );
          return;
        }
        if (cur !== undefined) {
          if (
            cur.owner &&
            "v" in cur &&
            unseen(cur.id, cur.seq) &&
            !(has && same(cur.v, v))
          )
            out.ownerLosses.push(
              lossOf(type, e.key, name, cur, {
                at: e.at,
                id: e.id,
                ...(has ? { value: v } : {}),
              }),
            );
          remember(name, cur);
        }
        if (ownFeed) e1.fed?.delete(name);
        e1.f.set(name, next);
        out.moved = true;
        if (has) {
          if (cur !== undefined && "v" in cur && same(cur.v, v)) whole = false;
          else took.push(name);
        } else if (cur !== undefined && "v" in cur) dropped.push(name);
        else whole = false;
      };
      for (const [name, v] of Object.entries(e.set ?? {})) one(name, true, v);
      for (const name of e.unset ?? []) one(name, false, undefined);
      if (took.length + dropped.length > 0)
        out.w = !live(ent) ? "x" : whole ? 1 : [took, dropped];
    }
    ent.seq = Math.max(ent.seq, seq);
    ent.digest = undefined;
    return out;
  }

  private reached(e: DeltaEvent): void {
    if (e.more !== true && (e.seq ?? 0) > this.meta.seq)
      this.meta.seq = e.seq as number;
  }

  /** Merge one event and keep it in the log. */
  apply(e: DeltaEvent): Applied {
    const r = this.merge(e);
    this.reached(e);
    const { base: _base, ...kept } = e;
    this.write({ e: kept, w: r.w });
    return r;
  }

  // ---------------------------------------------------------------- this copy's own writes

  /**
   * Write a change made here: stamped, merged, kept in the log and queued for the master. Fields that already hold the
   * value are left out; null when nothing is left.
   */
  local(
    type: string,
    key: string,
    change: {
      set?: Record<string, unknown>;
      unset?: string[];
      remove?: boolean;
    },
    by: { owner?: boolean; feed?: boolean; now: number },
  ): DeltaEvent[] {
    const ent = this.entity(type, key);
    let at = Math.round(by.now + this.meta.off);
    const after = (x: { at: number } | undefined) => {
      if (x !== undefined && x.at >= at) at = x.at + 1;
    };
    const marks = {
      ...(by.owner ? { owner: true as const } : {}),
      ...(by.feed ? { feed: true as const } : {}),
    };
    let made: Omit<DeltaEvent, "at" | "id" | "base">;
    if (change.remove) {
      if (ent === undefined || !live(ent)) return [];
      for (const f of ent.f.values()) after(f);
      after(ent.rm);
      made = { type: `${type}.removed`, key, ...marks };
    } else {
      const set: Record<string, unknown> = {};
      for (const [n, v] of Object.entries(change.set ?? {})) {
        if (v === undefined) continue;
        const cur = ent?.f.get(n);
        if (cur !== undefined && "v" in cur && same(cur.v, v)) continue;
        set[n] = v;
        after(cur);
      }
      const unset = (change.unset ?? []).filter((n) => {
        const cur = ent?.f.get(n);
        if (cur === undefined || !("v" in cur)) return false;
        after(cur);
        return true;
      });
      if (Object.keys(set).length === 0 && unset.length === 0) return [];
      after(ent?.rm);
      made = {
        type: `${type}.put`,
        key,
        ...(Object.keys(set).length > 0 ? { set } : {}),
        ...(unset.length > 0 ? { unset } : {}),
        ...marks,
      };
    }
    const out: DeltaEvent[] = [];
    for (const part of splitEvent({ ...made, at, id: "" })) {
      const n = ++this.meta.n;
      const e: DeltaEvent = {
        ...part,
        id: `${this.meta.replica}:${n}`,
        base: this.meta.seq,
      };
      const r = this.merge(e);
      this.waiting.push({ n, off: this.meta.off, e });
      this.write({ e, w: r.w, o: [n, this.meta.off] });
      out.push(e);
    }
    return out;
  }

  /** The master confirmed event `n` as change `seq`. */
  confirm(n: number, seq: number): void {
    this.confirmed(n, seq);
    if (seq > this.meta.seq) this.meta.seq = seq;
    this.write({ a: [n, seq] });
  }

  private confirmed(n: number, seq: number): void {
    const i = this.waiting.findIndex((w) => w.n === n);
    if (i < 0) return;
    const [w] = this.waiting.splice(i, 1) as [Waiting];
    if (seq === 0) return;
    const ent = this.entity(entityOf(w.e), w.e.key);
    if (ent === undefined) return;
    for (const f of ent.f.values()) if (f.id === w.e.id) f.seq = seq;
    if (ent.rm?.id === w.e.id) ent.rm.seq = seq;
    ent.seq = Math.max(ent.seq, seq);
  }

  /**
   * The master's clock is now known to be `off` ahead of this one. Events still waiting that were stamped with another
   * correction get the right time, so a machine whose clock was wrong while it was cut off neither wins nor loses by it.
   */
  clock(off: number, slackMs = 1000): number {
    let moved = 0;
    for (const w of this.waiting) {
      const by = off - w.off;
      if (Math.abs(by) <= slackMs) continue;
      const at = Math.round(w.e.at + by);
      this.restamp(w, at, off);
      this.write({ r: [w.n, at, off] });
      moved++;
    }
    if (Math.abs(off - this.meta.off) > slackMs / 10) this.setMeta({ off });
    return moved;
  }

  private restamp(w: Waiting, at: number, off: number): void {
    const ent = this.entity(entityOf(w.e), w.e.key);
    if (ent !== undefined) {
      for (const f of ent.f.values()) if (f.id === w.e.id) f.at = at;
      if (ent.rm?.id === w.e.id) ent.rm.at = at;
      ent.digest = undefined;
    }
    w.e = { ...w.e, at };
    w.off = off;
  }

  setMeta(m: Partial<Meta>): void {
    Object.assign(this.meta, m);
    this.write({ m });
  }

  /** A new master: nothing of it is held yet, and what waits was written against no change of it. */
  newMaster(epoch: string): void {
    this.forgetSeqs();
    this.meta.epoch = epoch;
    this.write({ z: 1, m: { epoch } });
  }

  private forgetSeqs(): void {
    this.meta.seq = 0;
    for (const w of this.waiting) w.e = { ...w.e, base: 0 };
    for (const ent of this.all()) {
      ent.seq = 0;
      for (const f of ent.f.values()) f.seq = 0;
      if (ent.rm !== undefined) ent.rm.seq = 0;
    }
  }

  /** On the master: everything of `replica` up to `n` is in. */
  took(replica: string, n: number): void {
    this.taken.set(replica, n);
    this.write({ k: [replica, n] });
  }

  // ---------------------------------------------------------------- telling another copy

  /** An entity as events: one per write that still stands, only those after `since`. */
  eventsOf(ent: Entity, since = -1): DeltaEvent[] {
    const by = new Map<string, DeltaEvent>();
    const out: DeltaEvent[] = [];
    if (ent.rm !== undefined && ent.rm.seq > since)
      out.push({
        type: `${ent.type}.removed`,
        key: ent.key,
        at: ent.rm.at,
        id: ent.rm.id,
        seq: ent.rm.seq,
      });
    for (const [name, f] of ent.f) {
      if (f.seq <= since) continue;
      let e = by.get(f.id);
      if (e === undefined) {
        e = {
          type: `${ent.type}.put`,
          key: ent.key,
          at: f.at,
          id: f.id,
          seq: f.seq,
          ...(f.owner ? { owner: true as const } : {}),
          ...(f.feed ? { feed: true as const } : {}),
        };
        by.set(f.id, e);
      }
      if ("v" in f) {
        e.set ??= {};
        e.set[name] = f.v;
      } else {
        e.unset ??= [];
        e.unset.push(name);
      }
    }
    for (const e of by.values()) {
      const parts = splitEvent(e);
      parts.forEach((p, i) => {
        out.push(i < parts.length - 1 ? { ...p, more: true } : p);
      });
    }
    return out;
  }

  /** Every standing change after `since`, oldest first. */
  changesSince(since: number): DeltaEvent[] {
    const out: DeltaEvent[] = [];
    for (const ent of this.all())
      if (ent.seq > since) out.push(...this.eventsOf(ent, since));
    return out.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }

  digest(ent: Entity): [number, number] {
    if (ent.digest !== undefined) return ent.digest;
    let a = 0;
    let b = 0;
    const add = (s: string) => {
      const h = hashPair(s);
      a = (a ^ h[0]) >>> 0;
      b = (b ^ h[1]) >>> 0;
    };
    for (const [n, f] of ent.f) add(`${ent.key}|${n}|${f.id}|${f.at}`);
    if (ent.rm !== undefined) add(`${ent.key}||${ent.rm.id}|${ent.rm.at}`);
    ent.digest = [a, b];
    return ent.digest;
  }

  /** One pair per type, for the check of a whole copy in a few hundred bytes. */
  digests(): Record<string, [number, number]> {
    const out: Record<string, [number, number]> = {};
    for (const [type, m] of this.entities) {
      let a = 0;
      let b = 0;
      for (const ent of m.values()) {
        const d = this.digest(ent);
        a = (a ^ d[0]) >>> 0;
        b = (b ^ d[1]) >>> 0;
      }
      if (m.size > 0) out[type] = [a, b];
    }
    return out;
  }

  /** The digests of a type's 64 buckets of keys. */
  bucketDigests(type: string): [number, number][] {
    const out: [number, number][] = Array.from(
      { length: DIGEST_BUCKETS },
      () => [0, 0],
    );
    for (const ent of this.entities.get(type)?.values() ?? []) {
      const d = this.digest(ent);
      const b = out[digestBucket(ent.key)] as [number, number];
      b[0] = (b[0] ^ d[0]) >>> 0;
      b[1] = (b[1] ^ d[1]) >>> 0;
    }
    return out;
  }

  /** Each key of some buckets of a type with its digest. */
  keyDigests(type: string, buckets: number[]): Record<string, string> {
    const want = new Set(buckets);
    const out: Record<string, string> = {};
    for (const ent of this.entities.get(type)?.values() ?? [])
      if (want.has(digestBucket(ent.key)))
        out[ent.key] = this.digest(ent).join(".");
    return out;
  }

  // ---------------------------------------------------------------- the files

  private file(name: string): string {
    return join(this.o.dir, name);
  }

  private load(): void {
    const headFile = this.file("head.json");
    if (!existsSync(headFile)) {
      this.fold();
      return;
    }
    this.head = JSON.parse(readFileSync(headFile, "utf8")) as Head;
    const { gen, parts } = this.head;
    for (let i = 0; i < parts; i++)
      for (const line of readFileSync(
        this.file(partName(gen, i)),
        "utf8",
      ).split("\n"))
        if (line !== "") this.loadPart(JSON.parse(line));
    let i = 0;
    for (; existsSync(this.file(segName(gen, i))); i++) {
      const file = this.file(segName(gen, i));
      const bytes = readFileSync(file);
      const end = bytes.lastIndexOf(0x0a) + 1;
      // A line cut off by a stop was never confirmed to anyone.
      if (end < bytes.length) truncateSync(file, end);
      for (const line of bytes.subarray(0, end).toString("utf8").split("\n"))
        if (line !== "") this.replay(JSON.parse(line) as Line);
      this.logBytes += end;
      this.segBytes = end;
    }
    this.seg = Math.max(0, i - 1);
    this.fd = openSync(this.file(segName(gen, this.seg)), "a");
  }

  private loadPart(j: Record<string, unknown>): void {
    if (j.t === undefined) {
      Object.assign(this.meta, j.m);
      for (const [r, n] of (j.k as [string, number][] | undefined) ?? [])
        this.taken.set(r, n);
      for (const w of (j.w as Waiting[] | undefined) ?? [])
        this.waiting.push(w);
      return;
    }
    const type = j.t as string;
    const key = j.k as string;
    let m = this.entities.get(type);
    if (m === undefined) {
      m = new Map();
      this.entities.set(type, m);
    }
    let ent = m.get(key);
    if (ent === undefined) {
      ent = { type, key, f: new Map(), seq: 0 };
      m.set(key, ent);
    }
    for (const [n, c] of Object.entries(j.f as Record<string, FieldCells>)) {
      const f = fromCells(c);
      ent.f.set(n, f);
      ent.seq = Math.max(ent.seq, f.seq);
    }
    if (j.r !== undefined) {
      const [at, id, seq] = j.r as [number, string, number];
      ent.rm = { at, id, seq };
      ent.seq = Math.max(ent.seq, seq);
    }
    if (j.d !== undefined)
      ent.fed = new Map(Object.entries(j.d as Record<string, string>));
  }

  private replay(l: Line): void {
    if (l.e !== undefined) {
      this.merge(l.e);
      this.reached(l.e);
      if (l.o !== undefined) {
        this.meta.n = Math.max(this.meta.n, l.o[0]);
        this.waiting.push({ n: l.o[0], off: l.o[1], e: l.e });
      }
    }
    if (l.a !== undefined) {
      this.confirmed(l.a[0], l.a[1]);
      this.meta.seq = Math.max(this.meta.seq, l.a[1]);
    }
    if (l.r !== undefined) {
      const w = this.waiting.find((x) => x.n === (l.r as number[])[0]);
      if (w !== undefined) this.restamp(w, l.r[1], l.r[2]);
    }
    if (l.z !== undefined) this.forgetSeqs();
    if (l.m !== undefined) Object.assign(this.meta, l.m);
    if (l.k !== undefined) this.taken.set(l.k[0], l.k[1]);
  }

  private write(line: Line): void {
    if (this.segBytes >= SEGMENT_BYTES) {
      this.flush();
      closeSync(this.fd as number);
      this.seg += 1;
      this.segBytes = 0;
      this.fd = openSync(this.file(segName(this.head.gen, this.seg)), "a");
    }
    const n = writeAll(this.fd as number, `${JSON.stringify(line)}\n`);
    this.segBytes += n;
    this.logBytes += n;
    this.dirty = true;
  }

  /** What was written is on the disk itself when this returns. */
  flush(): void {
    if (!this.dirty || this.fd === undefined) return;
    fsyncSync(this.fd);
    this.dirty = false;
  }

  /** Fold the log into a new whole copy when it has grown past its size. Call between events. */
  foldIfLarge(): boolean {
    if (this.logBytes < (this.o.foldBytes ?? 16 * 1024 * 1024)) return false;
    this.fold();
    return true;
  }

  /** Write the whole copy anew and start an empty log; a reader of the old log finishes it and goes on. */
  fold(): void {
    this.flush();
    if (this.fd !== undefined) closeSync(this.fd);
    const old = this.head;
    const gen = old.gen + 1;
    let part = 0;
    let bytes = 0;
    let fd = openSync(this.file(partName(gen, 0)), "w");
    const line = (j: unknown): void => {
      if (bytes >= SEGMENT_BYTES) {
        fsyncSync(fd);
        closeSync(fd);
        part += 1;
        bytes = 0;
        fd = openSync(this.file(partName(gen, part)), "w");
      }
      bytes += writeAll(fd, `${JSON.stringify(j)}\n`);
    };
    line({ m: this.meta, k: [...this.taken] });
    for (const w of this.waiting) line({ w: [w] });
    for (const ent of this.all()) {
      const extra = {
        ...(ent.rm !== undefined
          ? { r: [ent.rm.at, ent.rm.id, ent.rm.seq] }
          : {}),
        ...(ent.fed !== undefined && ent.fed.size > 0
          ? { d: Object.fromEntries(ent.fed) }
          : {}),
      };
      let f: Record<string, FieldCells> = {};
      let chars = 0;
      for (const [n, x] of ent.f) {
        const c = toCells(x);
        const size = JSON.stringify(c).length;
        if (chars > 0 && chars + size > EVENT_CHARS) {
          line({ t: ent.type, k: ent.key, f });
          f = {};
          chars = 0;
        }
        f[n] = c;
        chars += size;
      }
      line({ t: ent.type, k: ent.key, f, ...extra });
    }
    fsyncSync(fd);
    closeSync(fd);
    const segs = old.gen > 0 ? this.seg + 1 : 0;
    this.fd = openSync(this.file(segName(gen, 0)), "w");
    this.seg = 0;
    this.segBytes = 0;
    this.logBytes = 0;
    this.dirty = false;
    this.head = {
      v: 1,
      gen,
      parts: part + 1,
      ...(old.gen > 0 ? { from: old.gen, segs } : {}),
    };
    const tmp = this.file("head.json.tmp");
    const hfd = openSync(tmp, "w");
    writeAll(hfd, JSON.stringify(this.head));
    fsyncSync(hfd);
    closeSync(hfd);
    renameOver(tmp, this.file("head.json"));
    this.clean();
  }

  /** Files of copies before the last one go; the last one's log stays for a reader still in it. */
  private clean(): void {
    const { gen, from } = this.head;
    for (const name of readdirSync(this.o.dir)) {
      const m = /^(copy|log)\.(\d+)\.\d+\.jsonl$/.exec(name);
      if (m === null) continue;
      const g = Number(m[2]);
      if (g === gen || (g === from && m[1] === "log")) continue;
      try {
        rmSync(this.file(name), { force: true });
      } catch {
        // a reader has it open (Windows): the next fold takes it
      }
    }
  }

  close(): void {
    if (this.fd === undefined) return;
    this.flush();
    closeSync(this.fd);
    this.fd = undefined;
  }
}

/** Rename over a file another program may be reading: Windows refuses for the moment it is open. */
export function renameOver(from: string, to: string): void {
  for (let i = 0; ; i++)
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (i >= 20) throw e;
      Bun.sleepSync(10);
    }
}

export function live(ent: Entity): boolean {
  for (const f of ent.f.values()) if ("v" in f) return true;
  return false;
}

function lossOf(
  type: string,
  key: string,
  field: string,
  f: Field,
  won: OwnerLoss["won"],
): OwnerLoss {
  return { type, key, field, value: f.v, at: f.at, id: f.id, won };
}
