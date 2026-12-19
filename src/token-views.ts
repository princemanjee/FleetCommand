// What the screens and commands read from the `usage.tokens` records (task P20.SS2.SH1.T2, ADR 0009):
// a Task's totals (plan detail, `fleetctl usage --task`), Tokens by Task on the Spend page with the drift
// flag against OmniRoute, and the per-day totals behind the Dashboard's tokens panel. Pure functions over
// ledger records; nothing here reads a transcript.
import type { LedgerRecord } from "./ledger.ts";

export const USAGE_TOKENS_RECORD = "usage.tokens";
/** The `detail_sources` value of a token field read from the records. */
export const TOKENS_SOURCE = `ledger:${USAGE_TOKENS_RECORD}`;
/** Spend page flag: tokens and OmniRoute disagree by more than this many percent (setting `token_drift_percent`). */
export const DEFAULT_TOKEN_DRIFT_PERCENT = 10;

export interface TokenTotals {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  /** input + cached + cacheWrite + output, the sum `tokens` has always meant. */
  total: number;
  turns: number;
}

export interface TaskTokens extends TokenTotals {
  task: string;
  sessions: number;
  /** Ship classes (programs) that counted tokens for the Task. */
  classes: string[];
  /** Total per ship class. */
  byClass: Record<string, number>;
}

const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

const emptyTotals = (): TokenTotals => ({
  input: 0,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  total: 0,
  turns: 0,
});

function addInto(t: TokenTotals, d: Record<string, unknown>): number {
  const input = num(d.input);
  const cached = num(d.cached);
  const cacheWrite = num(d.cacheWrite);
  const output = num(d.output);
  t.input += input;
  t.cached += cached;
  t.cacheWrite += cacheWrite;
  t.output += output;
  t.turns += 1;
  const sum = input + cached + cacheWrite + output;
  t.total += sum;
  return sum;
}

/** The Task's `usage.tokens` totals, or undefined when it has no records. */
export function taskTokens(
  records: readonly LedgerRecord[],
  task: string,
): TaskTokens | undefined {
  return tokensByTask(records).find((t) => t.task === task);
}

/** One entry per Task that has `usage.tokens` records, in order of first record. */
export function tokensByTask(records: readonly LedgerRecord[]): TaskTokens[] {
  const out = new Map<string, TaskTokens>();
  const sessions = new Map<string, Set<string>>();
  for (const r of records) {
    if (r.kind !== USAGE_TOKENS_RECORD) continue;
    const d = r.data ?? {};
    if (typeof d.task !== "string") continue;
    let t = out.get(d.task);
    if (t === undefined) {
      t = {
        ...emptyTotals(),
        task: d.task,
        sessions: 0,
        classes: [],
        byClass: {},
      };
      out.set(d.task, t);
      sessions.set(d.task, new Set());
    }
    const sum = addInto(t, d);
    const cls = typeof d.class === "string" ? d.class : "unknown";
    if (!t.classes.includes(cls)) t.classes.push(cls);
    t.byClass[cls] = (t.byClass[cls] ?? 0) + sum;
    if (typeof d.session === "string") sessions.get(d.task)?.add(d.session);
  }
  for (const [task, t] of out) t.sessions = sessions.get(task)?.size ?? 0;
  return [...out.values()];
}

/** Tokens per local-time day and ship class, from each record's timestamp (the Dashboard's tokens panel). */
export function tokensPerDay(
  records: readonly LedgerRecord[],
  dayOf: (ts: string) => string = (ts) => ts.slice(0, 10),
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const r of records) {
    if (r.kind !== USAGE_TOKENS_RECORD) continue;
    const d = r.data ?? {};
    const day = dayOf(r.ts);
    if (!day) continue;
    const cls = typeof d.class === "string" ? d.class : "unknown";
    const row = out[day] ?? {};
    out[day] = row;
    const sum =
      num(d.input) + num(d.cached) + num(d.cacheWrite) + num(d.output);
    row[cls] = (row[cls] ?? 0) + sum;
  }
  return out;
}

export interface TokenDrift {
  /** OmniRoute's tokens (input + output) for the Task, or null when it routed nothing for it. */
  omniTokens: number | null;
  /** The ledger's input + output for the Task (what OmniRoute counts: no cache). */
  comparable: number;
  /** Percent apart, of the larger of the two; null when there is nothing to compare. */
  percent: number | null;
  /** True when both counted and they differ by more than the allowed percent. */
  flagged: boolean;
}

/**
 * Compares the ledger's input + output for a Task with OmniRoute's tokens for it. OmniRoute does not see cache
 * reads and writes, so they are left out of the ledger side. A Task OmniRoute never routed (Claude Code stays
 * off it) has nothing to disagree with and is not flagged.
 */
export function tokenDrift(
  t: Pick<TokenTotals, "input" | "output">,
  omniTokens: number | null,
  allowedPercent: number = DEFAULT_TOKEN_DRIFT_PERCENT,
): TokenDrift {
  const comparable = t.input + t.output;
  if (omniTokens === null || omniTokens <= 0 || comparable <= 0)
    return { omniTokens, comparable, percent: null, flagged: false };
  const percent =
    (Math.abs(comparable - omniTokens) / Math.max(comparable, omniTokens)) *
    100;
  const rounded = Math.round(percent * 10) / 10;
  return {
    omniTokens,
    comparable,
    percent: rounded,
    flagged: rounded > allowedPercent,
  };
}

export interface TaskTokenRow extends TaskTokens {
  /** OmniRoute dollars for the Task (the spend panel's `task` dimension), or null when it has none. */
  omni_cost_usd: number | null;
  drift: TokenDrift;
}

/**
 * Tokens by Task beside the dollars: each Task with records, with what OmniRoute says for the same Task
 * (`omni` maps a Task id to its spend bucket) and the drift flag.
 */
export function tokensByTaskRows(
  records: readonly LedgerRecord[],
  omni: ReadonlyMap<string, { tokens: number; cost_usd: number }> = new Map(),
  allowedPercent: number = DEFAULT_TOKEN_DRIFT_PERCENT,
): TaskTokenRow[] {
  return tokensByTask(records)
    .map((t) => {
      const o = omni.get(t.task);
      return {
        ...t,
        omni_cost_usd: o === undefined ? null : o.cost_usd,
        drift: tokenDrift(t, o === undefined ? null : o.tokens, allowedPercent),
      };
    })
    .sort((a, b) => b.total - a.total);
}
