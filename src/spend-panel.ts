// `fleetctl spend panel` (plan task 95): the data behind the Spend and usage panel in the
// fleet-view mod. One read of StarFleet Command's usage for one day gives the day's total
// (the very total `fleetctl spend --period today --json` prints, from the same functions),
// the same usage grouped by spacedock, Ship, rank and task, each Ship's shield, and, beside
// it, the day's Claude Code and Codex usage from the session logs. An agent is marked as
// outside the gateway when its session logs show more tokens than StarFleet Command served
// for it. Standard library only; every path goes through ./paths.ts.
import { homedir } from "node:os";
import { flagString, parseArgs } from "./args.ts";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import type { LedgerRecord } from "./ledger.ts";
import { readProviders } from "./providers.ts";
import { resolveTarget } from "./route.ts";
import type { SecretOptions } from "./secret-store.ts";
import type { AgentKind } from "./session-logs.ts";
import {
  type ApiOptions,
  buildFleetCatalog,
  buildSpend,
  buildSpendBy,
  rankOfKey,
  readKeyRanks,
  readUsage,
  resolveAdminToken,
  resolvePeriod,
  type ShipShield,
  SPEND_DIMENSIONS,
  type SpendBucket,
  type SpendCommandOptions,
  type SpendDimension,
  type SpendPeriod,
  type SpendTotals,
  totalEntries,
  type UsageEntry,
  UsageUnauthorizedError,
} from "./spend.ts";
import {
  DEFAULT_TOKEN_DRIFT_PERCENT,
  type TaskTokenRow,
  tokensByTaskRows,
} from "./token-views.ts";
import { buildUsage } from "./usage.ts";
import { recordsOfKinds, tokenRecordsOf } from "./usage-tokens-cli.ts";
import { WORKFLOW_CALL_KIND, WORKFLOW_RUN_KIND } from "./workflow-run.ts";
import { workflowBuckets, workflowOfTasks } from "./workflow-views.ts";

export interface AgentUsage {
  agent: AgentKind;
  /** Tokens (input and output) in the agent's session logs for the day. */
  log_tokens: number;
  /** Estimated dollars from the list-price table; models it does not know are left out. */
  log_cost_usd: number;
  /** Tokens (input and output) StarFleet Command served for the agent that day. */
  gateway_tokens: number;
  /** Tokens in the logs that StarFleet Command did not serve; 0 when it served all of them. */
  outside_tokens: number;
  /** True when some of the agent's work did not pass through StarFleet Command. */
  outside_gateway: boolean;
}

export interface SpendPanel {
  day: string;
  period: SpendPeriod;
  /** Equals `total` of `fleetctl spend --period today --json` for the same day. */
  total: SpendTotals;
  by: Record<SpendDimension | "workflow", SpendBucket[]>;
  ships: ShipShield[];
  agents: AgentUsage[];
  /** P8.SS1.SH1.T42: the last 7 UTC days ending with `day` (`week.since` .. `day`), for the dashboards'
   * "this week". Null when that read failed; the day's numbers above do not depend on it. */
  week: { since: string; until: string; total: SpendTotals } | null;
  /** P8.SS1.SH1.T47: the calendar month of `day` to `day` (UTC), for "this month"; null when that read failed. */
  month: { since: string; until: string; total: SpendTotals } | null;
  /**
   * Task P20.SS2.SH1.T2: Tokens by Task for `day`, every program, from the `usage.tokens` records, each beside what
   * OmniRoute spent on the same Task and flagged where the two disagree by more than `token_drift_percent`.
   */
  tokens_by_task: TaskTokenRow[];
  token_drift_percent: number;
}

/** The records of one UTC day (the panel's day is a UTC day, as StarFleet Command counts it). */
export function recordsOfDay(
  records: readonly LedgerRecord[],
  day: string,
): LedgerRecord[] {
  return records.filter((r) => r.ts.slice(0, 10) === day);
}

/** The first day of the calendar month of `day` (YYYY-MM-DD). */
export function monthStart(day: string): string {
  return `${day.slice(0, 8)}01`;
}

/** The first day of the 7-day week ending with `day` (YYYY-MM-DD). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 6);
  return d.toISOString().slice(0, 10);
}

/** Which agent a gateway request belongs to, from its provider and model; null when unknown. */
export function agentOfEntry(e: UsageEntry): AgentKind | null {
  const s = `${e.provider}/${e.model}`.toLowerCase();
  if (/claude|anthropic/.test(s)) return "claude";
  if (/codex|openai|gpt|\bo[1-9]\b/.test(s)) return "codex";
  return null;
}

/** Compare the session logs' tokens with what the gateway served, per agent. */
export function markOutsideGateway(
  logs: Partial<Record<AgentKind, { tokens: number; costUsd: number }>>,
  entries: readonly UsageEntry[],
): AgentUsage[] {
  const gateway: Record<AgentKind, number> = { claude: 0, codex: 0 };
  for (const e of entries) {
    const a = agentOfEntry(e);
    if (a !== null) gateway[a] += e.input + e.output;
  }
  return (["claude", "codex"] as const).map((agent) => {
    const log = logs[agent]?.tokens ?? 0;
    const outside = Math.max(0, log - gateway[agent]);
    return {
      agent,
      log_tokens: log,
      log_cost_usd: logs[agent]?.costUsd ?? 0,
      gateway_tokens: gateway[agent],
      outside_tokens: outside,
      outside_gateway: outside > 0,
    };
  });
}

export interface SpendPanelOptions
  extends Omit<SpendCommandOptions, "out" | "err"> {
  /** The UTC day to show, YYYY-MM-DD; default today. */
  date?: string;
  url?: string;
  repo?: string;
  sector?: string;
}

export async function buildSpendPanel(
  o: SpendPanelOptions,
): Promise<SpendPanel> {
  const day = o.date ?? (o.now ?? new Date()).toISOString().slice(0, 10);
  const period = resolvePeriod({ since: day, until: day });
  const so: SecretOptions = {
    home: o.home,
    fleetHome: o.fleetHome,
    env: o.env,
    ...o.secrets,
  };
  const target = resolveTarget({
    url: o.url,
    sector: o.sector,
    home: o.home,
    fleetHome: o.fleetHome,
    env: o.env,
  });
  const token = await resolveAdminToken(so);
  const apiOpts: ApiOptions = { ...so, fetch: o.fetch, token };
  const entries = await readUsage(
    target.url,
    { since: period.since, until: period.until },
    apiOpts,
  );
  const catalog = buildFleetCatalog({
    home: o.home,
    fleetHome: o.fleetHome,
    env: o.env,
    platform: o.platform,
    repo: o.repo,
    cwd: o.cwd,
  });
  if (entries.some((e) => e.key !== "" && rankOfKey(e.key) === null)) {
    for (const [k, r] of await readKeyRanks(target.url, apiOpts))
      catalog.keyToRank.set(k, r);
  }
  const localProviders = readProviders(o).map((p) => p.name);
  const by = {} as Record<SpendDimension | "workflow", SpendBucket[]>;
  for (const d of SPEND_DIMENSIONS)
    by[d] = buildSpendBy(entries, d, {
      localProviders,
      catalog,
      period,
    }).groups;
  // Task P21.SS4.SH1.T3: the Task buckets summed by the workflow run their Task belongs to.
  by.workflow = [];
  try {
    by.workflow = workflowBuckets(
      by.task,
      workflowOfTasks(
        recordsOfKinds(
          o.home ?? homedir(),
          [WORKFLOW_RUN_KIND, WORKFLOW_CALL_KIND],
          o.repo,
          o.cwd,
        ),
      ),
    );
  } catch {
    // no ledger to read: no workflow group
  }
  const usage = buildUsage({
    home: o.home ?? "",
    platform: o.platform,
    day,
    repo: o.repo,
  });
  const logs: Partial<Record<AgentKind, { tokens: number; costUsd: number }>> =
    {};
  const today = usage.days.find((d) => d.day === day);
  for (const [agent, t] of Object.entries(today?.agents ?? {}))
    logs[agent as AgentKind] = {
      tokens: (t?.input ?? 0) + (t?.output ?? 0),
      costUsd: t?.costUsd ?? 0,
    };
  let week: SpendPanel["week"] = null;
  try {
    const since = weekStart(day);
    const wp = resolvePeriod({ since, until: day });
    const wk = await readUsage(
      target.url,
      { since: wp.since, until: wp.until },
      apiOpts,
    );
    week = { since, until: day, total: totalEntries(wk, localProviders) };
  } catch {
    week = null;
  }
  let month: SpendPanel["month"] = null;
  try {
    const since = monthStart(day);
    const mp = resolvePeriod({ since, until: day });
    const mo = await readUsage(
      target.url,
      { since: mp.since, until: mp.until },
      apiOpts,
    );
    month = { since, until: day, total: totalEntries(mo, localProviders) };
  } catch {
    month = null;
  }
  const drift =
    readFleetSettings(getFleetHome(o))?.token_drift_percent ??
    DEFAULT_TOKEN_DRIFT_PERCENT;
  let tokensByTask: TaskTokenRow[] = [];
  try {
    const omni = new Map(
      by.task.map((b) => [
        b.id,
        { tokens: b.input + b.output, cost_usd: b.cost_usd },
      ]),
    );
    tokensByTask = tokensByTaskRows(
      recordsOfDay(tokenRecordsOf(o.home ?? homedir(), o.repo, o.cwd), day),
      omni,
      drift,
    );
  } catch {
    // no ledger to read: the page says there are no token records
  }
  return {
    day,
    period,
    tokens_by_task: tokensByTask,
    token_drift_percent: drift,
    total: totalEntries(entries, localProviders),
    week,
    month,
    by,
    ships: buildSpend(entries, localProviders, catalog.shields).ships,
    agents: markOutsideGateway(logs, entries),
  };
}

export const SPEND_PANEL_USAGE =
  "Usage: fleetctl spend panel [--date YYYY-MM-DD] [--repo <path>] [--url <address>] [--sector <name>] [--json]";

/** `fleetctl spend panel`; returns the exit code. */
export async function runSpendPanelCommand(
  args: string[],
  o: SpendCommandOptions,
): Promise<number> {
  const a = parseArgs(args, ["date", "repo", "url", "sector"], ["json"]);
  if (a.error !== undefined || a.positional.length > 0) {
    o.err(a.error ?? SPEND_PANEL_USAGE);
    return 1;
  }
  const isJson = a.flags.has("json");
  const day =
    flagString(a.flags, "date") ??
    (o.now ?? new Date()).toISOString().slice(0, 10);
  try {
    const panel = await buildSpendPanel({
      ...o,
      date: flagString(a.flags, "date"),
      repo: flagString(a.flags, "repo"),
      url: flagString(a.flags, "url"),
      sector: flagString(a.flags, "sector"),
    });
    if (a.flags.has("json")) {
      o.out(JSON.stringify(panel));
      return 0;
    }
    o.out(
      `${panel.day}: ${panel.total.requests} request(s), $${panel.total.cost_usd.toFixed(4)}`,
    );
    for (const d of [...SPEND_DIMENSIONS, "workflow" as const])
      for (const g of panel.by[d])
        o.out(
          `${d} ${g.id}: $${g.cost_usd.toFixed(4)}, ${g.requests} request(s)`,
        );
    for (const s of panel.ships)
      o.out(
        `ship ${s.ship}: shield ${s.shield_usd === null ? "none" : `$${s.shield_usd}`}, spent $${s.spent_usd}`,
      );
    for (const g of panel.agents)
      o.out(
        `${g.agent}: ${g.log_tokens} token(s) in session logs, ${g.gateway_tokens} through StarFleet Command${g.outside_gateway ? `, ${g.outside_tokens} outside it` : ""}`,
      );
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // The page tells the cases apart: the service down, the read not authorised, an empty day.
    const status =
      e instanceof UsageUnauthorizedError
        ? "unauthorised"
        : message.includes("not reachable")
          ? "down"
          : null;
    if (status !== null && isJson)
      o.out(
        JSON.stringify({
          status,
          day,
          message,
          error: { kind: status, message },
        }),
      );
    o.err(`fleetctl spend panel: ${message}`);
    return 1;
  }
}
