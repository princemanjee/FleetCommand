// The schedule of a loop (task P19.SS1.SH1.T1): when the watcher runs it next. Two forms:
//   every minute | every <n> minute(s)|hour(s)|day(s) | every <n>m|h|d | @every <n>m|h|d
//   a five-field cron line `minute hour day-of-month month day-of-week` (UTC), each field `*`, `*/n`,
//   a number, a range `a-b`, or a comma list of those.
// The smallest step is one minute. Pure functions; standard library only.

export type Schedule =
  | { kind: "every"; ms: number }
  | { kind: "cron"; fields: number[][] };

const MINUTE = 60_000;
const UNIT_MS: Record<string, number> = {
  m: MINUTE,
  min: MINUTE,
  mins: MINUTE,
  minute: MINUTE,
  minutes: MINUTE,
  h: 60 * MINUTE,
  hr: 60 * MINUTE,
  hrs: 60 * MINUTE,
  hour: 60 * MINUTE,
  hours: 60 * MINUTE,
  d: 24 * 60 * MINUTE,
  day: 24 * 60 * MINUTE,
  days: 24 * 60 * MINUTE,
};
/** The range of each cron field: minute, hour, day of month, month, day of week (0 or 7 is Sunday). */
const RANGES: readonly [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

export class ScheduleError extends Error {}

function cronField(text: string, [lo, hi]: [number, number]): number[] {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (m === null) throw new ScheduleError(`"${part}" is not a cron field`);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1)
      throw new ScheduleError(`step in "${part}" must be 1 or more`);
    let a = lo;
    let b = hi;
    if (m[1] !== "*") {
      const [x, y] = (m[1] as string).split("-");
      a = Number(x);
      b = y === undefined ? (m[2] === undefined ? a : hi) : Number(y);
    }
    if (a < lo || b > hi || a > b)
      throw new ScheduleError(`"${part}" is outside ${lo}-${hi}`);
    for (let v = a; v <= b; v += step) out.add(v === 7 && hi === 7 ? 0 : v);
  }
  return [...out].sort((x, y) => x - y);
}

/** Parse a schedule; throws ScheduleError saying what is wrong. */
export function parseSchedule(text: string): Schedule {
  const t = text.trim().toLowerCase();
  if (t === "") throw new ScheduleError("the schedule is empty");
  const every = /^(?:@?every)\s+(?:(\d+)\s*)?([a-z]+)$/.exec(t);
  if (every !== null) {
    const n = every[1] === undefined ? 1 : Number(every[1]);
    const unit = UNIT_MS[every[2] as string];
    if (unit === undefined || n < 1)
      throw new ScheduleError(
        `"${text}": use every <n> minutes, hours or days (the smallest step is one minute)`,
      );
    return { kind: "every", ms: n * unit };
  }
  const parts = t.split(/\s+/);
  if (parts.length !== 5)
    throw new ScheduleError(
      `"${text}": expected "every <n> minutes|hours|days" or a five-field cron line`,
    );
  return {
    kind: "cron",
    fields: parts.map((p, i) => cronField(p, RANGES[i] as [number, number])),
  };
}

function matches(fields: number[][], d: Date): boolean {
  const [min, hour, dom, mon, dow] = fields as [
    number[],
    number[],
    number[],
    number[],
    number[],
  ];
  return (
    min.includes(d.getUTCMinutes()) &&
    hour.includes(d.getUTCHours()) &&
    dom.includes(d.getUTCDate()) &&
    mon.includes(d.getUTCMonth() + 1) &&
    dow.includes(d.getUTCDay())
  );
}

/**
 * Whether a loop is due at `now` (ms): an interval loop that never ran is due at once, otherwise one
 * interval after its last run; a cron loop when a matching minute fell after its last run (a loop that
 * never ran looks back one minute). A missed run is made up once, never once per missed minute.
 */
export function isDue(
  schedule: Schedule,
  lastRunMs: number | undefined,
  now: number,
): boolean {
  if (schedule.kind === "every")
    return lastRunMs === undefined || now - lastRunMs >= schedule.ms;
  const from = Math.floor((lastRunMs ?? now - MINUTE) / MINUTE) + 1;
  const to = Math.floor(now / MINUTE);
  // At most a week back: a loop idle for longer is due when anything matched, which a week always holds.
  for (let m = Math.max(from, to - 7 * 24 * 60); m <= to; m++)
    if (matches(schedule.fields, new Date(m * MINUTE))) return true;
  return false;
}
