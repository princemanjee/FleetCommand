// Task P30.SS1.SH1.T38: the times the watcher was not running, and the stop given by hand.
//
// On 24 Dec 2026 the watcher was down for 2 h 45 min and nothing said so. Now a watcher that takes the lock works out
// how long none ran, from what the last one left in `<fleet home>/watcher/`:
//   watch.pid     a lock left behind: that watcher was ended from outside; the file's time is its last heartbeat
//   beat.json     { at }: the running watcher's own time, every BEAT_EVERY_MS. For FleetView, which cannot see a file's
//                 time outside the user's home folder; the lock's time stays the exact one
//   ended.json    { at }: the last watcher ended by itself or was restarted
//   stopped.json  { at }: `fleetctl watch stop` was given; `watch --ensure` starts nothing while it is there
//   outage.json   the last time down worth telling, with when the First Mate was told; FleetView reads it
//                 (mods/fleet-view/watcherdown.js)
// Standard library only.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { WakeEntry } from "./wake-queue.ts";

export interface Outage {
  /** The last sign of a running watcher, and when the next one started. */
  from: string;
  to: string;
  ms: number;
  /** `died`: ended from outside; `stopped`: `fleetctl watch stop`; `ended`: it ended by itself. */
  how: "died" | "stopped" | "ended";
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
const ENDED = "ended.json";
const OUTAGE = "outage.json";

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return typeof v === "object" && v !== null ? v : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(dir: string, name: string, value: unknown): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}.tmp`);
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

export function markBeat(dir: string, now = Date.now()): void {
  writeJson(dir, BEAT, { at: new Date(now).toISOString() });
}

export function markEnded(dir: string, now = Date.now()): void {
  writeJson(dir, ENDED, { at: new Date(now).toISOString() });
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
): Outage | undefined {
  const stopped = stoppedByHand(dir);
  const from = stopped ?? lastBeat ?? timeIn(join(dir, ENDED));
  for (const n of [STOPPED, ENDED]) rmSync(join(dir, n), { force: true });
  if (from === undefined || from > now) return undefined;
  const outage: Outage = {
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    ms: now - from,
    how:
      stopped !== undefined
        ? "stopped"
        : lastBeat !== undefined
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
    o.how === "died" &&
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

const clock = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function outageLine(o: Outage, machine: string): string {
  const why =
    o.how === "stopped"
      ? "It had been stopped by hand"
      : o.rebooted
        ? "In between the machine was started again"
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
