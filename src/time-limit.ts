// A time limit on a promise (bug B42): a call to herdr-core or another machine that never answers
// must end with a message that says what did not answer, never leave a command hanging with no
// output. Standard library only.

/** Thrown when `withTimeLimit` gives up waiting. */
export class TimeLimitError extends Error {
  constructor(
    readonly what: string,
    readonly ms: number,
  ) {
    super(`${what} did not answer within ${seconds(ms)}`);
  }
}

/** `ms` as words: "90 s", "2 min". */
export function seconds(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s >= 120 && s % 60 === 0 ? `${s / 60} min` : `${s} s`;
}

/**
 * `p`, or a TimeLimitError naming `what` once `ms` pass first. The work behind `p` is not
 * stopped (a promise cannot be); only the wait for it ends.
 */
export function withTimeLimit<T>(
  p: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError(what, ms)), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}
