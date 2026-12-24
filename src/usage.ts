// Usage and limits (plan task 70): tokens and cost per agent and day, from the session logs.
// Cost is an estimate from a built-in table of list prices in dollars per million tokens;
// a model the table does not know is counted in tokens and flagged, not priced.
import { homedir } from "node:os";
import { loadCharter } from "./charter.ts";
import { normalizePath, type Platform, toForwardSlashes } from "./paths.ts";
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
}

// Anthropic first-party list prices, dollars per million tokens (P10.SS1.SH1.T9, bug B7). Each generation has
// its own price: every "opus" was priced at Opus 4's $15 / $75, so claude-opus-5-5 ($4 / $20, cache reads $0.20)
// read about 5 times too dear. A cache write costs 1.25 times the input price for the 5-minute cache and 2 times
// for the 1-hour cache (Claude Code writes the 1-hour one); see rowCost. A version not listed here is not priced
// (counted in tokens and named as unpriced) rather than priced as some other model.
const p = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheRead,
});
/** Matched in order against the model name, lower-cased, with any `[1m]` tag and `-YYYYMMDD` date taken off. */
const PRICES: { match: RegExp; price: Price }[] = [
  { match: /(fable|mythos)-5-2$/, price: p(8, 40, 0.2) },
  { match: /(fable|mythos)-5-1$/, price: p(10, 50, 0.25) },
  { match: /(fable|mythos)-5$/, price: p(10, 50, 1) },
  { match: /opus-5-[56]$/, price: p(4, 20, 0.2) },
  { match: /opus-5$|opus-4-[5-9]$/, price: p(5, 25, 0.5) },
  { match: /opus-4(-[01])?$|claude-3-opus$/, price: p(15, 75, 1.5) },
  { match: /sonnet-5-[56]$/, price: p(2, 10, 0.1) },
  { match: /sonnet-5$/, price: p(2, 10, 0.2) },
  {
    match: /sonnet-4(-[0-9])?$|claude-3-[57]-sonnet$|claude-3-sonnet$/,
    price: p(3, 15, 0.3),
  },
  { match: /haiku-5-5$/, price: p(0.1, 0.5, 0.01) },
  { match: /haiku-4-5$/, price: p(1, 5, 0.1) },
  { match: /claude-3-5-haiku$/, price: p(0.8, 4, 0.08) },
  { match: /claude-3-haiku$/, price: p(0.25, 1.25, 0.03) },
  { match: /gpt-5.*(mini|nano)/, price: p(0.25, 2, 0.025) },
  { match: /gpt-5|codex/, price: p(1.25, 10, 0.125) },
];

export function priceFor(model: string): Price | undefined {
  const m = model
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .trim()
    .replace(/-\d{8}$/, "");
  return PRICES.find((x) => x.match.test(m))?.price;
}

/** Estimated dollars for a row, or undefined when the model has no price. */
export function rowCost(r: UsageRow): number | undefined {
  const p = priceFor(r.model);
  if (p === undefined) return undefined;
  const hour = Math.min(r.cacheWrite1h ?? 0, r.cacheWrite);
  return (
    (r.input * p.input +
      r.output * p.output +
      r.cacheRead * p.cacheRead +
      (r.cacheWrite - hour) * p.input * 1.25 +
      hour * p.input * 2) /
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
  /** Session logs that hold usage in this total (only the report's total and its folders count them). */
  sessions: number;
  /** Models seen with no price in the table; their cost is not in `costUsd`. */
  unpriced: string[];
}

export interface UsageDay extends UsageTotals {
  day: string;
  agents: Partial<Record<AgentKind, UsageTotals>>;
}

/** What one folder's sessions used (`--under`): an agent's berth, or a spacedock's own folder. */
export interface UsageFolder extends UsageTotals {
  agent: AgentKind;
  cwd: string;
}

export interface UsageReport {
  days: UsageDay[];
  /** With `under`: the totals of each folder the sessions ran in. */
  folders?: UsageFolder[];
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
    sessions: 0,
    unpriced: [],
  };
}

/** Whether `cwd` is `root` or inside it. Case is ignored only where the file system ignores it. */
export function isUnder(
  cwd: string,
  root: string,
  platform: Platform = process.platform as Platform,
): boolean {
  if (cwd === "") return false;
  const p = { platform, home: "" };
  const fold = (v: string): string => {
    const f = toForwardSlashes(normalizePath(v, p)).replace(/\/+$/, "");
    return platform === "win32" ? f.toLowerCase() : f;
  };
  const a = fold(cwd);
  const b = fold(root);
  return a === b || a.startsWith(`${b}/`);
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

function round<T extends UsageTotals>(t: T): T {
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
  /** Only sessions that ran in this folder or inside it. */
  under?: string;
  /** T124: leave out sessions that ran in or under this folder (the fleet home, where the First Mate supervises). */
  exclude?: string;
}

export function buildUsage(o: UsageOptions): UsageReport {
  checkRealDate(o.since);
  checkRealDate(o.day);
  const read = readSessionUsage(o);
  const inScope = (cwd: string): boolean =>
    (o.under === undefined || isUnder(cwd, o.under, o.platform)) &&
    (o.exclude === undefined || !isUnder(cwd, o.exclude, o.platform));
  const rows = read.rows.filter(
    (r) =>
      inScope(r.cwd) &&
      (o.day === undefined || r.day === o.day) &&
      (o.since === undefined || r.day >= o.since),
  );
  const folders = new Map<string, UsageFolder>();
  const sessionsOf = (agent: AgentKind, cwd: string): number =>
    read.sessions.filter((x) => x.agent === agent && x.cwd === cwd).length;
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
    if (o.under !== undefined) {
      const k = `${r.agent}\u0000${r.cwd}`;
      let f = folders.get(k);
      if (f === undefined) {
        f = { ...empty(), agent: r.agent, cwd: r.cwd };
        folders.set(k, f);
      }
      add(f, r);
    }
  }
  for (const f of folders.values()) f.sessions = sessionsOf(f.agent, f.cwd);
  for (const s of read.sessions)
    if (inScope(s.cwd)) {
      total.sessions += 1;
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
    ...(o.under === undefined
      ? {}
      : { folders: [...folders.values()].map(round) }),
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
