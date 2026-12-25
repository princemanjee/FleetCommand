// What a piece of work costs, on a busy machine too (task P30.SS1.SH1.T81).
//
// One reading of the clock around a draw also counts the time the processor gave to other programs meanwhile, so a test
// that held one reading to a budget failed on a busy machine with nothing wrong in the draw. The same work done a few
// times costs the same each time; only the waiting differs. The shortest run is the nearest to the work's own cost, and
// work that is really over its budget is over it in every run.

/** The shortest time, in ms, that `work` took in `runs` runs. Each run must do the same work: `i` picks fresh input. */
export function leastMs(runs: number, work: (i: number) => void): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    work(i);
    least = Math.min(least, performance.now() - t0);
  }
  return least;
}
