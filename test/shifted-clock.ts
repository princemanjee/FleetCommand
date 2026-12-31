// A preload that moves the clock the tests see (task P30.SS1.SH1.T57); the machine's clock is never set.
// test/preload.ts imports it first, so `FLEET_TEST_CLOCK_DAYS=60 bun run check` runs the whole suite 60
// days ahead. Without the variable it does nothing.
//
// - `Date.now()`, `new Date()` and `Date()` read the real time plus the shift. A date built from a value
//   is left alone, and instances stay ordinary Dates.
// - A clock a test froze with `setSystemTime` is not moved: it is what that test asked for.
// - Child Bun processes are shifted too, through BUN_OPTIONS.
// - File times move with the clock (stat adds the shift, utimes takes it off), so a file just written
//   still looks new. Times kept by other programs (git, ps) stay real.

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// biome-ignore lint/suspicious/noExplicitAny: every overload of the fs calls goes through these
type Any = any;

// A file time before 1973 is a test's plain order number (5 s, 6 s), not a moment: it is left as it is.
const NEAR_1970 = 100_000_000_000;

function shiftFileTimes(RealDate: DateConstructor, shift: number): void {
  const moved = (s: Any): Any => {
    if (!s) return s;
    for (const name of ["atime", "mtime", "ctime", "birthtime"]) {
      const ms = s[`${name}Ms`];
      if (Number(ms) < NEAR_1970) continue;
      const big = typeof ms === "bigint";
      const at = ms + (big ? BigInt(shift) : shift);
      const put = (key: string, value: unknown): void => {
        Object.defineProperty(s, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      };
      const date = new RealDate(Number(s[name].getTime()) + shift);
      put(`${name}Ms`, at);
      put(name, date);
      if (big) put(`${name}Ns`, s[`${name}Ns`] + BigInt(shift) * 1_000_000n);
    }
    return s;
  };
  // A time given to utimes: a Date, or seconds as a number or a string.
  const back = (t: Any): Any => {
    const ms = t instanceof RealDate ? t.getTime() : Number(t) * 1000;
    if (ms < NEAR_1970) return t;
    return t instanceof RealDate
      ? new RealDate(ms - shift)
      : (ms - shift) / 1000;
  };
  const wrap = (on: Any, name: string, make: (real: Any) => Any): void => {
    const real = on[name];
    if (real) on[name] = Object.assign(make(real), real);
  };
  for (const name of ["stat", "lstat", "fstat"]) {
    wrap(
      fs,
      `${name}Sync`,
      (real) =>
        (...a: Any[]) =>
          moved(real(...a)),
    );
    wrap(fs, name, (real) => (...a: Any[]) => {
      const done = a.pop();
      real(...a, (e: unknown, s: Any) => done(e, e ? s : moved(s)));
    });
    wrap(
      fs.promises,
      name,
      (real) =>
        async (...a: Any[]) =>
          moved(await real(...a)),
    );
  }
  for (const name of ["utimes", "lutimes", "futimes"]) {
    const make =
      (real: Any) =>
      (file: Any, atime: Any, mtime: Any, ...rest: Any[]) =>
        real(file, back(atime), back(mtime), ...rest);
    wrap(fs, `${name}Sync`, make);
    wrap(fs, name, make);
    wrap(fs.promises, name, make);
  }
  syncBuiltinESMExports();
}

const days = Number(process.env.FLEET_TEST_CLOCK_DAYS || 0);
const marker = Symbol.for("fleet.shiftedClock");
const shared = globalThis as unknown as Record<symbol, boolean>;

if (days && !shared[marker]) {
  shared[marker] = true;
  // Whole milliseconds: a part of a day (scripts/test-shifted.ts) must still work for file times.
  const shift = Math.round(days * 86_400_000);
  const RealDate = Date;
  const realNow = RealDate.now;
  const now = (): number => {
    const t = realNow();
    // `performance` is not moved by setSystemTime, so a difference means the clock is frozen.
    const real = performance.timeOrigin + performance.now();
    return Math.abs(t - real) > 60_000 ? t : t + shift;
  };
  // Set on Date itself, so a test that stubs Date.now and puts it back gets this one again.
  RealDate.now = now;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new RealDate(now()).toString(),
  });
  shiftFileTimes(RealDate, shift);
  const preload = `--preload=${import.meta.path}`;
  // BUN_OPTIONS is split on spaces, so a path with a space is quoted.
  if (!process.env.BUN_OPTIONS?.includes(import.meta.path))
    process.env.BUN_OPTIONS = [
      process.env.BUN_OPTIONS,
      import.meta.path.includes(" ") ? `"${preload}"` : preload,
    ]
      .filter(Boolean)
      .join(" ");
}
