// Usage and limits (plan task 70): tokens and cost per agent and day, from the session logs.
// Cost is an estimate from a built-in table of list prices in dollars per million tokens;
// a model the table does not know is counted in tokens and flagged, not priced.
import { homedir } from "node:os";
import { loadCharter } from "./charter.ts";
import {
  type AgentKind,
  type LogOptions,
  readSessionUsage,
  type UsageRow,
} from "./session-logs.ts";

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Matched in order against the lower-cased model name. */
const PRICES: { match: RegExp; price: Price }[] = [
  {
    match: /opus/,
    price: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  },
  {
    match: /sonnet/,
    price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  },
  {
    match: /haiku/,
    price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  },
  {
    match: /gpt-5.*(mini|nano)/,
    price: { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 },
  },
  {
    match: /gpt-5|codex/,
    price: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
  },
];

export function priceFor(model: string): Price | undefined {
  const m = model.toLowerCase();
  return PRICES.find((p) => p.match.test(m))?.price;
}

/** Estimated dollars for a row, or undefined when the model has no price. */
export function rowCost(r: UsageRow): number | undefined {
  const p = priceFor(r.model);
  if (p === undefined) return undefined;
  return (
    (r.input * p.input +
      r.output * p.output +
      r.cacheRead * p.cacheRead +
      r.cacheWrite * p.cacheWrite) /
    1e6
  );
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  costUsd: number;
  /** Models seen with no price in the table; their cost is not in `costUsd`. */
  unpriced: string[];
}

export interface UsageDay extends UsageTotals {
  day: string;
  agents: Partial<Record<AgentKind, UsageTotals>>;
}

export interface UsageReport {
  days: UsageDay[];
  total: UsageTotals;
  limits: {
    /** The charter's default Ship budget, when the repository has a charter that sets one. */
    shipBudgetUsd: number | null;
    /** Spend over the days reported. */
    spentUsd: number;
    remainingUsd: number | null;
    /** The logs hold no plan limit: what the subscription allows is not recorded locally. */
    planLimit: null;
  };
  /** Logs found and logs read this time (the rest came from the cache). */
  logs: { found: number; read: number };
}

function empty(): UsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tokens: 0,
    costUsd: 0,
    unpriced: [],
  };
}

function add(t: UsageTotals, r: UsageRow): void {
  t.input += r.input;
  t.output += r.output;
  t.cacheRead += r.cacheRead;
  t.cacheWrite += r.cacheWrite;
  t.tokens += r.input + r.output + r.cacheRead + r.cacheWrite;
  const c = rowCost(r);
  if (c === undefined) {
    if (!t.unpriced.includes(r.model)) t.unpriced.push(r.model);
  } else t.costUsd += c;
}

function round(t: UsageTotals): UsageTotals {
  t.costUsd = Math.round(t.costUsd * 1e4) / 1e4;
  return t;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isRealDate(v: string): boolean {
  if (!DAY_PATTERN.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v;
}

export function checkRealDate(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (!isRealDate(v))
    throw new Error("the date must be a real date as YYYY-MM-DD");
  return v;
}

export interface UsageOptions extends LogOptions {
  /** Only days from this one (YYYY-MM-DD) on. */
  since?: string;
  /** Only this one day. */
  day?: string;
  /** Repository whose charter supplies the budget. */
  repo?: string;
}

export function buildUsage(o: UsageOptions): UsageReport {
  checkRealDate(o.since);
  checkRealDate(o.day);
  const read = readSessionUsage(o);
  const rows = read.rows.filter(
    (r) =>
      (o.day === undefined || r.day === o.day) &&
      (o.since === undefined || r.day >= o.since),
  );
  const byDay = new Map<string, UsageDay>();
  const total = empty();
  for (const r of rows) {
    let d = byDay.get(r.day);
    if (d === undefined) {
      d = { day: r.day, ...empty(), agents: {} };
      byDay.set(r.day, d);
    }
    add(d, r);
    let a = d.agents[r.agent];
    if (a === undefined) {
      a = empty();
      d.agents[r.agent] = a;
    }
    add(a, r);
    add(total, r);
  }
  const days = [...byDay.values()];
  for (const d of days) {
    round(d);
    for (const a of Object.values(d.agents)) round(a);
  }
  round(total);
  let budget: number | null = null;
  try {
    const c = loadCharter(o.repo ?? ".", { home: o.home ?? homedir() }).charter;
    budget = c.ship.default_budget_usd ?? null;
  } catch {
    // No charter here: there is no budget to show.
  }
  return {
    days,
    total,
    limits: {
      shipBudgetUsd: budget,
      spentUsd: total.costUsd,
      remainingUsd:
        budget === null
          ? null
          : Math.round((budget - total.costUsd) * 1e4) / 1e4,
      planLimit: null,
    },
    logs: { found: read.files, read: read.filesRead },
  };
}
