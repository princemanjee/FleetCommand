// Token counts for ACP programs (task P20.SS2.SH1.T3, ADR 0009). The ACP host feeds each usage
// update a program sends to the counter in token-count.ts, and each turn's change becomes one
// `usage.tokens` record on the Task (source "acp").
//
// A program's usage update carries its running totals. Programs name them in different ways, so
// `usageReading` takes the usual spellings (ACP's own `inputTokens`, `outputTokens`,
// `cachedReadTokens`, `cachedWriteTokens`, the snake_case ones, and `cacheRead` / `cacheWrite`).
// An update with only a context-window fill (`used`, `size`) has no token totals and gives null.
// Totals that restart with the program's process are the counter's reset guard's case: the delta
// is zero and the base moves, so nothing is negative and nothing counts twice.
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { resolveSpacedock } from "./report.ts";
import { taskOfBerth } from "./reported-decisions.ts";
import {
  type CounterState,
  isZero,
  NEW_COUNTER,
  nextDelta,
  type Reading,
  type Tokens,
} from "./token-count.ts";

export const USAGE_TOKENS_KIND = "usage.tokens";
export const ACP_TOKEN_SOURCE = "acp";

const num = (
  o: Record<string, unknown>,
  keys: string[],
): number | undefined => {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  return undefined;
};

/** A usage update's running totals as a reading, or null when it carries no token totals. */
export function usageReading(data: Record<string, unknown>): Reading | null {
  const nested =
    typeof data.usage === "object" &&
    data.usage !== null &&
    !Array.isArray(data.usage)
      ? (data.usage as Record<string, unknown>)
      : data;
  const input = num(nested, ["inputTokens", "input_tokens", "input"]);
  const output = num(nested, ["outputTokens", "output_tokens", "output"]);
  const cached = num(nested, [
    "cachedReadTokens",
    "cached_read_tokens",
    "cache_read_input_tokens",
    "cacheRead",
    "cached",
  ]);
  const cacheWrite = num(nested, [
    "cachedWriteTokens",
    "cached_write_tokens",
    "cache_creation_input_tokens",
    "cacheWrite",
  ]);
  if (
    input === undefined &&
    output === undefined &&
    cached === undefined &&
    cacheWrite === undefined
  )
    return null;
  return {
    input: input ?? 0,
    cached: cached ?? 0,
    cacheWrite: cacheWrite ?? 0,
    output: output ?? 0,
  };
}

/** One turn's change, ready to record. */
export interface AcpTurnUsage {
  session: string;
  turn: number;
  model: string;
  delta: Tokens;
}

/** Keeps the counter's state for one ACP session; `usage` each update, `endTurn` at each turn's end. */
export class AcpUsageCounter {
  private state: CounterState = NEW_COUNTER;
  private latest: Reading | null = null;

  /**
   * `restored`: the session was loaded with its earlier conversation, so the program's first
   * totals carry history already counted and only set the base.
   */
  constructor(private readonly restored: boolean) {}

  /** A usage update came: keep its totals (the last one of a turn is the turn's reading). */
  usage(data: Record<string, unknown>): void {
    const r = usageReading(data);
    if (r !== null) this.latest = r;
  }

  /** The turn ended: its non-zero change, or null (no update came, or nothing changed). */
  endTurn(): Tokens | null {
    const r = this.latest;
    this.latest = null;
    if (r === null) return null;
    const n = nextDelta(
      this.state,
      r,
      this.state.last === null ? { restored: this.restored } : {},
    );
    this.state = n.state;
    return isZero(n.delta) ? null : n.delta;
  }
}

/** Where a turn's record goes. */
export type UsageSink = (u: AcpTurnUsage) => Promise<void> | void;

/** The Task's ledger, found from the Berth; undefined outside a Berth. */
export function berthUsageSink(
  cwd: string,
  cls: string,
  ledger?: LedgerOptions,
): UsageSink | undefined {
  try {
    const { root, berth } = resolveSpacedock(cwd);
    const task = taskOfBerth(berth);
    if (task === undefined) return undefined;
    return async (u) => {
      await appendEvent(
        root,
        {
          kind: USAGE_TOKENS_KIND,
          data: {
            task,
            session: u.session,
            class: cls,
            model: u.model,
            turn: u.turn,
            input: u.delta.input,
            cached: u.delta.cached,
            cacheWrite: u.delta.cacheWrite,
            output: u.delta.output,
            source: ACP_TOKEN_SOURCE,
          },
        },
        ledger,
      );
    };
  } catch {
    return undefined;
  }
}
