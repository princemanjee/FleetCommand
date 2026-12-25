// Task P30.SS1.SH1.T38: the times the watcher was not running, and the stop given by hand.
//
// On 24 Dec 2026 the watcher was down for 2 h 45 min and nothing said so. Now a watcher that takes the lock works out
// how long none ran, from what the last one left in `<fleet home>/watcher/`:
//   watch.pid     a lock left behind: that watcher was ended from outside; the file's time is its last heartbeat
//   beat.json     { at }: the running watcher's own time, every BEAT_EVERY_MS. For FleetView, which cannot see a file's
//                 time outside the user's home folder; the lock's time stays the exact one
//   ended.json    { at }: the last watcher ended by itself or was restarted (`failed`: on an error it could not go on from)
//   ends.jsonl    every end, one line each, with why (task P30.SS1.SH1.T44): the watcher writes its own, and the next one
//                 writes that of a watcher that ended without a word
//   stopped.json  { at }: `fleetctl watch stop` was given; `watch --ensure` starts nothing while it is there
//   stopping.json { at, pid, token }: fleetctl is ending that watcher now, for a stop or a restart (task P30.SS1.SH1.T58)
//   outage.json   the last time down worth telling, with when the First Mate was told; FleetView reads it
//                 (mods/fleet-view/watcherdown.js)
// Standard library only.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { WakeEntry } from "./wake-queue.ts";
import { refuseRealWrite } from "./test-guard.ts";

export interface Outage {
  /** The last sign of a running watcher, and when the next one started. */
  from: string;
  to: string;
  ms: number;
  /**
   * `died`: ended from outside or on an error; `silent`: its process was there but gave no sign; `stopped`:
   * `fleetctl watch stop`; `ended`: it ended by itself.
   */
  how: "died" | "silent" | "stopped" | "ended";
  /** The machine itself was started again in between. */
  rebooted?: boolean;
}

/** A restart takes seconds: a watcher that ended in good order is told only when none ran for this long. */
export const TELL_AFTER_MS = 2 * 60_000;
/** A watcher that dies again and again is told at most this often. */
export const TELL_EVERY_MS = 10 * 60_000;

/** How often the running watcher writes beat.json. */
export const BEAT_EVERY_MS = 10_000;

const BEAT = "beat.json";
const STOPPED = "stopped.json";
const STOPPING = "stopping.json";
const ENDED = "ended.json";
const OUTAGE = "outage.json";

export function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return typeof v === "object" && v !== null ? v : undefined;
  } catch {
    return undefined;
  }
}

export function writeJson(dir: string, name: string, value: unknown): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}.tmp`);
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, join(dir, name));
}

const timeIn = (file: string): number | undefined => {
  const at = Date.parse(String(readJson(file)?.at));
  return Number.isFinite(at) ? at : undefined;
};

export function markStoppedByHand(dir: string, now = Date.now()): void {
  writeJson(dir, STOPPED, { at: new Date(now).toISOString() });
}

/** When `fleetctl watch stop` was given (ms), or undefined when it was not or a watcher was started since. */
export function stoppedByHand(dir: string): number | undefined {
  return timeIn(join(dir, STOPPED));
}

/**
 * A watcher that still gave a sign this long after a stop began outlived that stop (`stopWatcher` takes 15 s at most):
 * its end later on is another matter.
 */
const STOPPING_MS = 20_000;

/** `fleetctl` is about to end this watcher: whoever finds its lock left behind knows it did not crash. */
export function markStopping(
  dir: string,
  w: { pid: number; token: string },
  now = Date.now(),
): void {
  writeJson(dir, STOPPING, {
    at: new Date(now).toISOString(),
    pid: w.pid,
    token: w.token,
  });
}

/** Whether fleetctl was ending the watcher of this lock when it gave its last sign (`beat`, ms). */
export function wasStopping(dir: string, token: string, beat: number): boolean {
  const file = join(dir, STOPPING);
  const at = timeIn(file);
  return (
    at !== undefined &&
    readJson(file)?.token === token &&
    beat <= at + STOPPING_MS
  );
}

/** The stop is over; with `token`, only when the mark is still that watcher's. */
export function clearStopping(dir: string, token?: string): void {
  const file = join(dir, STOPPING);
  if (token === undefined || readJson(file)?.token === token)
    rmSync(file, { force: true });
}

/** The memory goes with it, so the record of a watcher that was killed can say how much it had taken. */
export function markBeat(dir: string, now = Date.now()): void {
  writeJson(dir, BEAT, {
    at: new Date(now).toISOString(),
    pid: process.pid,
    memoryMb: memoryMb(),
  });
}

export function markEnded(dir: string, now = Date.now(), failed = false): void {
  writeJson(dir, ENDED, {
    at: new Date(now).toISOString(),
    ...(failed ? { failed } : {}),
  });
}

/** This process's resident memory. */
export const memoryMb = (): number =>
  Math.round(process.memoryUsage.rss() / 1024 / 1024);

/** One watcher's end (task P30.SS1.SH1.T44). */
export interface WatcherEnd {
  /** When it ended; for one that left no word, its last heartbeat. */
  at: string;
  pid: number;
  started?: string;
  build?: string;
  by: "itself" | "the next watcher" | "fleetctl watch stop";
  why: string;
  /** Its resident memory when it ended, or at its last beat. */
  memoryMb?: number;
}

export const ENDS_FILE = "ends.jsonl";
const ENDS_BYTES = 64 * 1024;
const ENDS_KEPT = 100;

/** Add an end to the record; past ENDS_BYTES only the last ENDS_KEPT stay. Never throws: an end goes on without it. */
export function recordEnd(dir: string, e: WatcherEnd): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, ENDS_FILE);
    refuseRealWrite(file, "the real fleet home");
    appendFileSync(file, `${JSON.stringify(e)}\n`);
    if (statSync(file).size <= ENDS_BYTES) return;
    const tmp = join(dir, `.${ENDS_FILE}.${process.pid}.tmp`);
    const kept = readEnds(dir).slice(-ENDS_KEPT);
    refuseRealWrite(tmp, "the real fleet home");
    writeFileSync(tmp, kept.map((k) => `${JSON.stringify(k)}\n`).join(""));
    renameSync(tmp, file);
  } catch {
    // no room or no right to write
  }
}

/** The ends on record, oldest first. */
export function readEnds(dir: string): WatcherEnd[] {
  let text: string;
  try {
    text = readFileSync(join(dir, ENDS_FILE), "utf8");
  } catch {
    return [];
  }
  const out: WatcherEnd[] = [];
  for (const line of text.split("\n"))
    try {
      const e = JSON.parse(line) as WatcherEnd | null;
      if (typeof e?.pid === "number" && typeof e.at === "string") out.push(e);
    } catch {
      // a damaged line, or the empty one at the end
    }
  return out;
}

/** What a watcher that left its lock behind is recorded with, by the one that found it. */
export function silentEnd(
  dir: string,
  last: { pid: number; started?: string; build?: string },
  beat: number,
  /** Its process was still there: it was hung, or busy past any limit. */
  there: boolean,
  now = Date.now(),
  bootedAt = now - uptime() * 1000,
): WatcherEnd {
  const seen = readJson(join(dir, BEAT));
  const why = there
    ? `it gave no sign of life for ${duration(now - beat)} though its process was still there; another watcher took over`
    : bootedAt > beat
      ? "it ended without a word: the machine was started again"
      : "it ended without a word: ended from outside, or crashed";
  return {
    at: new Date(beat).toISOString(),
    pid: last.pid,
    ...(last.started === undefined ? {} : { started: last.started }),
    ...(last.build === undefined ? {} : { build: last.build }),
    by: "the next watcher",
    why,
    ...(seen?.pid === last.pid && typeof seen.memoryMb === "number"
      ? { memoryMb: seen.memoryMb }
      : {}),
  };
}

/** The last time down worth telling. */
export function readOutage(
  dir: string,
): (Outage & { toldAt?: string }) | undefined {
  const o = readJson(join(dir, OUTAGE));
  return typeof o?.ms === "number"
    ? (o as unknown as Outage & { toldAt?: string })
    : undefined;
}

/**
 * How long no watcher ran, for the watcher that has just won the lock; the marks of the last one are taken away.
 * `lastBeat`: the time of a lock left behind, when there was one.
 */
export function endOutage(
  dir: string,
  lastBeat: number | undefined,
  now = Date.now(),
  bootedAt = now - uptime() * 1000,
  /** The process of the lock left behind is still there. */
  there = false,
): Outage | undefined {
  const stopped = stoppedByHand(dir);
  const from = stopped ?? lastBeat ?? timeIn(join(dir, ENDED));
  const failed = readJson(join(dir, ENDED))?.failed === true;
  for (const n of [STOPPED, ENDED]) rmSync(join(dir, n), { force: true });
  if (from === undefined || from > now) return undefined;
  const outage: Outage = {
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    ms: now - from,
    how:
      stopped !== undefined
        ? "stopped"
        : lastBeat !== undefined && there
          ? "silent"
          : lastBeat !== undefined || failed
            ? "died"
            : "ended",
    ...(bootedAt > from ? { rebooted: true } : {}),
  };
  const told = Date.parse(String(readOutage(dir)?.toldAt));
  if (!tellOutage(outage, Number.isFinite(told) ? told : undefined))
    return undefined;
  writeJson(dir, OUTAGE, { ...outage, toldAt: outage.to });
  return outage;
}

/** Whether a time down is worth a message, `toldAt` (ms) being when the last one was told. */
export function tellOutage(o: Outage, toldAt: number | undefined): boolean {
  if (o.ms >= TELL_AFTER_MS) return true;
  return (
    (o.how === "died" || o.how === "silent") &&
    (toldAt === undefined || Date.parse(o.to) - toldAt >= TELL_EVERY_MS)
  );
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const two = (a: string, n: number, unit: string) =>
    n === 0 ? a : `${a} ${n} ${unit}`;
  if (h < 48) return two(`${h} h`, min % 60, "min");
  return two(`${Math.floor(h / 24)} days`, h % 24, "h");
}

export const clock = (at: string | number) => {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function outageLine(o: Outage, machine: string): string {
  const why =
    o.how === "stopped"
      ? "It had been stopped by hand"
      : o.rebooted
        ? "In between the machine was started again"
        : o.how === "silent"
          ? "Its process was still there but gave no sign of life"
          : o.how === "died"
            ? "It was ended from outside or crashed"
            : "It had ended by itself";
  return `the fleet watcher on ${machine} is running again after ${duration(o.ms)} without one (${clock(o.from)} to ${clock(o.to)}). ${why}. Meanwhile no agent here was resumed and nothing from this machine reached the live store`;
}

export function outageWake(o: Outage, machine: string): WakeEntry {
  return {
    id: `watcher-back-${Date.parse(o.from)}`,
    ts: o.to,
    spacedock: "fleet",
    state: "watcher back",
    line: outageLine(o, machine),
    reason: "watcher-back",
  };
}
