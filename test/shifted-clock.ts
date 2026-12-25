// A preload that moves the clock the tests see (task P30.SS1.SH1.T57); the machine's clock is never set.
// test/preload.ts imports it first, so `FLEET_TEST_CLOCK_DAYS=60 bun run check` runs the whole suite 60
// days ahead. Without the variable it does nothing.
//
// - `Date.now()`, `new Date()` and `Date()` read the real time plus the shift. A date built from a value
//   is left alone, and instances stay ordinary Dates.
// - A clock a test froze with `setSystemTime` is not moved: it is what that test asked for.
// - Child Bun processes are shifted too, through BUN_OPTIONS.
// - File times stay real, as they would the day before a fixed date expires.

const days = Number(process.env.FLEET_TEST_CLOCK_DAYS || 0);
const marker = Symbol.for("fleet.shiftedClock");
const shared = globalThis as unknown as Record<symbol, boolean>;

if (days && !shared[marker]) {
  shared[marker] = true;
  const shift = days * 86_400_000;
  const RealDate = Date;
  const now = (): number => {
    const t = RealDate.now();
    // `performance` is not moved by setSystemTime, so a difference means the clock is frozen.
    const real = performance.timeOrigin + performance.now();
    return Math.abs(t - real) > 60_000 ? t : t + shift;
  };
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key, receiver) =>
      key === "now" ? now : Reflect.get(target, key, receiver),
  });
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
