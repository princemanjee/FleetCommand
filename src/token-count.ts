// Token counts from an agent program's own usage (task P20.SS2.SH1.T1, ADR 0009).
//
// A program reports cumulative readings: its running total so far. This pure function turns
// them into per-turn deltas { input, cached, cacheWrite, output }, and guards against the two
// ways a running total lies:
//   - A counter reset: when the output total falls below the last reading, the program started
//     counting again from zero. The delta is zero and the base moves to the new reading, so
//     nothing is negative and nothing is counted twice.
//   - A restored history: after a resume, teleport or fork a conversation is copied in, and the
//     first reading carries what was already counted. With `restored` the first reading only sets
//     the base.
// `input` never includes cache reads: a program that reports input with them (Codex) is turned
// with `codexReading`, which subtracts the cached part.

export interface Tokens {
  /** New input, without cache reads. */
  input: number;
  /** Cache reads. */
  cached: number;
  cacheWrite: number;
  output: number;
}

/** A program's running total at one turn. */
export type Reading = Tokens;

export const ZERO_TOKENS: Readonly<Tokens> = Object.freeze({
  input: 0,
  cached: 0,
  cacheWrite: 0,
  output: 0,
});

function nat(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** A Codex total (its input includes the cached part) as a reading whose input excludes it. */
export function codexReading(u: {
  input_tokens?: unknown;
  cached_input_tokens?: unknown;
  output_tokens?: unknown;
}): Reading {
  const cached = nat(u.cached_input_tokens);
  return {
    input: Math.max(0, nat(u.input_tokens) - cached),
    cached,
    cacheWrite: 0,
    output: nat(u.output_tokens),
  };
}

/** What the counter remembers between readings: the last reading, or none yet. */
export interface CounterState {
  last: Reading | null;
}

export const NEW_COUNTER: CounterState = { last: null };

export interface DeltaOptions {
  /**
   * The reading comes from a conversation that was copied in by a resume, teleport or fork, so
   * it carries history already counted. Only matters for the first reading.
   */
  restored?: boolean;
}

export function isZero(t: Tokens): boolean {
  return (
    t.input === 0 && t.cached === 0 && t.cacheWrite === 0 && t.output === 0
  );
}

export function sum(a: Tokens, b: Tokens): Tokens {
  return {
    input: a.input + b.input,
    cached: a.cached + b.cached,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
  };
}

/** One reading in: the delta since the last one and the state to carry on with. Never negative. */
export function nextDelta(
  state: CounterState,
  reading: Reading,
  o: DeltaOptions = {},
): { delta: Tokens; state: CounterState } {
  const now: Reading = {
    input: nat(reading.input),
    cached: nat(reading.cached),
    cacheWrite: nat(reading.cacheWrite),
    output: nat(reading.output),
  };
  const last = state.last;
  if (last === null) {
    // The first reading: from a fresh session it is all new; from a restored one it only sets the base.
    return {
      delta: o.restored === true ? { ...ZERO_TOKENS } : now,
      state: { last: now },
    };
  }
  if (now.output < last.output)
    return { delta: { ...ZERO_TOKENS }, state: { last: now } };
  return {
    delta: {
      input: Math.max(0, now.input - last.input),
      cached: Math.max(0, now.cached - last.cached),
      cacheWrite: Math.max(0, now.cacheWrite - last.cacheWrite),
      output: now.output - last.output,
    },
    state: { last: now },
  };
}

/** A whole feed of readings in order: one delta per reading (zero ones included). */
export function deltasOf(
  readings: readonly Reading[],
  o: DeltaOptions = {},
  from: CounterState = NEW_COUNTER,
): Tokens[] {
  const out: Tokens[] = [];
  let st = from;
  for (const r of readings) {
    const n = nextDelta(st, r, st.last === null ? o : {});
    out.push(n.delta);
    st = n.state;
  }
  return out;
}
