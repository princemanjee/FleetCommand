// `fleetctl spend` (plan tasks 86 and 122): spend read-back from StarFleet Command's usage
// and analytics APIs. Reads request usage by key and by task id (`/api/usage/history`, falling
// back to `/api/usage/requests`), totals by spacedock, Ship, rank or task for a period, and
// reconciles the total against StarFleet Command's own analytics (`/api/usage/analytics`) to
// the cent. Requests to a local provider (oMLX) carry tokens and no dollar cost and are left
// out of Ship shields. Uses the optional `starfleet-admin` secret as a bearer token, with field
// names read leniently. Standard library only; every path goes through ./paths.ts.
import { existsSync } from "node:fs";
import { flagString, type ParsedArgs, parseArgs } from "./args.ts";
import { listLoggedShips, readBridgeLog } from "./bridge-log.ts";
import { SILO_DIR } from "./commission.ts";
import {
  type FleetHomeOptions,
  listSpacedocks,
  repoName,
} from "./fleet-home.ts";
import { USAGE_PATH as REQUESTS_PATH } from "./launch-route.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { findRepoRoot, readPlan } from "./plan-store.ts";
import { readProviders } from "./providers.ts";
import { resolveTarget } from "./route.ts";
import {
  ADMIN_SECRET,
  KEYS_PATH,
  listOf,
  SYNC_RANKS,
  type SyncRank,
} from "./route-sync.ts";
import { listSecrets, readSecret, type SecretOptions } from "./secret-store.ts";
import { buildMonthEstimate, buildSpendHistory } from "./spend-history.ts";

export const USAGE_PATH = "/api/usage/history";
export const ANALYTICS_PATH = "/api/usage/analytics";

/** The one command that sets up the read: the admin key from the dashboard into the fleet's secret store. */
export const USAGE_SETUP_COMMAND = "fleetctl secret set starfleet-admin -";
/** A 401 or 403 from the usage endpoints, said plainly, with the command that sets it up. */
export const NOT_AUTHORIZED_MESSAGE =
  "StarFleet Command is running but FleetCommand is not authorised to read usage; create an admin key in its dashboard, then save it with " +
  USAGE_SETUP_COMMAND;

/** A 401 or 403 from StarFleet Command: it runs, but FleetCommand holds no key to read its usage record. */
export class UsageUnauthorizedError extends Error {
  readonly status: number;
  constructor(status: number = 401) {
    super(NOT_AUTHORIZED_MESSAGE);
    this.name = "UsageUnauthorizedError";
    this.status = status;
  }
}
export const SPEND_DIMENSIONS = ["spacedock", "ship", "rank", "task"] as const;
export type SpendDimension = (typeof SPEND_DIMENSIONS)[number];
export const UNATTRIBUTED = "unattributed";

export interface UsageEntry {
  id?: string | null;
  key: string;
  provider: string;
  model: string;
  input: number;
  output: number;
  /** Dollars the service priced the request at; null when it priced none. */
  costUsd: number | null;
  /** UTC ISO 8601 timestamp of the request, when present. */
  ts?: string | null;
  /** Task / session id (from the session header or task key), when present. */
  task?: string | null;
  /** Rank when present on the row or derivable from its key or combo. */
  rank?: SyncRank | null;
  /** Ship id when present on the row or derivable from its key. */
  ship?: string | null;
  /** Spacedock name when present on the row. */
  spacedock?: string | null;
}

const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;
const maybeNum = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const KEY_RE = /^fleet-(.+)-(captain|commander|lieutenant)$/;
const TASK_KEY_RE = /^fleet-task-(.+)$/;

export const shipOfKey = (key: string): string | null =>
  KEY_RE.exec(key)?.[1] ?? null;
export const rankOfKey = (key: string): SyncRank | null =>
  (KEY_RE.exec(key)?.[2] as SyncRank | undefined) ?? null;
export const taskOfKey = (key: string): string | null =>
  TASK_KEY_RE.exec(key)?.[1] ?? null;

/** Map a rank or combo name (`commander`, `fleet-commander`) to a SyncRank, or null. */
export function rankOfCombo(name: string): SyncRank | null {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/^fleet-/, "");
  return (SYNC_RANKS as readonly string[]).includes(clean)
    ? (clean as SyncRank)
    : null;
}

function readTimestamp(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v === "string" && v.trim() !== "") {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

/** One usage row from the service's record, tolerant of the field names it may use. */
export function readEntry(raw: unknown): UsageEntry | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const key =
    text(r.apiKeyName) ||
    text(r.keyName) ||
    text(r.api_key_name) ||
    text((r.apiKey as { name?: unknown } | undefined)?.name) ||
    text(r.key);
  const model = text(r.model);
  const headers = (r.headers ?? {}) as Record<string, unknown>;
  const session =
    text(r.session) ||
    text(r.sessionId) ||
    text(r.session_id) ||
    text(r.taskId) ||
    text(r.task_id) ||
    text(r.task) ||
    text(headers["x-session-id"]) ||
    text(headers["X-Session-Id"]);
  const task = session || taskOfKey(key);
  if (key === "" && model === "" && task === null) return null;
  const tokens = (r.tokens ?? {}) as Record<string, unknown>;
  const cost = r.cost ?? r.costUsd ?? r.cost_usd ?? r.totalCost ?? r.total_cost;
  const ts = readTimestamp(
    r.timestamp ?? r.createdAt ?? r.created_at ?? r.ts ?? r.time ?? r.date,
  );
  const id = text(r.id) || text(r.requestId) || text(r.request_id) || null;
  const ship = shipOfKey(key) ?? (text(r.ship) || text(r.sprint) || null);
  const rank =
    rankOfKey(key) ??
    rankOfCombo(text(r.rank)) ??
    rankOfCombo(text(r.combo)) ??
    null;
  const spacedock = text(r.spacedock) || text(r.project) || null;
  return {
    id,
    key,
    provider:
      text(r.provider) ||
      (model.includes("/") ? (model.split("/")[0] as string) : ""),
    model,
    input: num(
      r.promptTokens ??
        r.inputTokens ??
        r.input_tokens ??
        tokens.input ??
        tokens.prompt,
    ),
    output: num(
      r.completionTokens ??
        r.outputTokens ??
        r.output_tokens ??
        tokens.output ??
        tokens.completion,
    ),
    costUsd: maybeNum(cost),
    ts,
    task,
    rank,
    ship,
    spacedock,
  };
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Convert US dollars to integer cents without IEEE-754 half-cent drift (e.g. 1.005 -> 101). */
export const toCents = (usd: number): number =>
  Math.round(Number((usd * 100).toFixed(6)));

// ---------------------------------------------------------------------------
// Period parsing and filtering

export interface SpendPeriod {
  since: string | null;
  until: string | null;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REL_PERIOD_RE = /^(\d+)([hd])$/i;

/** Parse a YYYY-MM-DD date or ISO-8601 timestamp into a UTC ISO-8601 bound. */
export function parsePeriodBound(raw: string, edge: "start" | "end"): string {
  const s = raw.trim();
  const m = DATE_ONLY_RE.exec(s);
  if (m !== null) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    )
      throw new Error(`invalid date "${raw}"`);
    return edge === "start" ? `${s}T00:00:00.000Z` : `${s}T23:59:59.999Z`;
  }
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new Error(`invalid date/time "${raw}"`);
  return new Date(ms).toISOString();
}

/** Resolve `--since`, `--until` or `--period` into UTC ISO-8601 bounds. */
export function resolvePeriod(o: {
  since?: string;
  until?: string;
  period?: string;
  now?: Date;
}): SpendPeriod {
  if (
    o.period !== undefined &&
    (o.since !== undefined || o.until !== undefined)
  )
    throw new Error("cannot combine --period with --since or --until");
  if (o.period !== undefined) {
    const p = o.period.trim().toLowerCase();
    const now = o.now ?? new Date();
    if (p === "all") return { since: null, until: null };
    // P8.SS1.SH1.T47: the calendar month to date (UTC, as "today" is).
    if (p === "month") {
      const day = now.toISOString().slice(0, 10);
      return {
        since: `${day.slice(0, 8)}01T00:00:00.000Z`,
        until: `${day}T23:59:59.999Z`,
      };
    }
    if (p === "today") {
      const day = now.toISOString().slice(0, 10);
      return {
        since: `${day}T00:00:00.000Z`,
        until: `${day}T23:59:59.999Z`,
      };
    }
    const m = REL_PERIOD_RE.exec(p);
    if (m === null)
      throw new Error(
        `unknown --period "${o.period}"; use 24h, 7d, 30d, today, month, history, all, or <N>h / <N>d`,
      );
    const n = Number(m[1]);
    if (n <= 0) throw new Error(`--period must be positive, got "${o.period}"`);
    const unitMs = m[2] === "h" ? 3_600_000 : 86_400_000;
    return {
      since: new Date(now.getTime() - n * unitMs).toISOString(),
      until: now.toISOString(),
    };
  }
  const since =
    o.since === undefined ? null : parsePeriodBound(o.since, "start");
  const until = o.until === undefined ? null : parsePeriodBound(o.until, "end");
  if (since !== null && until !== null && Date.parse(since) > Date.parse(until))
    throw new Error(`--since (${since}) is after --until (${until})`);
  return { since, until };
}

/** True when `ts` falls inside `period` (inclusive). Unbounded periods include everything. */
export function inPeriod(
  ts: string | null | undefined,
  period: SpendPeriod,
): boolean {
  if (period.since === null && period.until === null) return true;
  if (ts === null || ts === undefined) return false;
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return false;
  if (period.since !== null && ms < Date.parse(period.since)) return false;
  if (period.until !== null && ms > Date.parse(period.until)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// StarFleet Command HTTP client helpers

export interface ApiOptions extends SecretOptions {
  fetch?: typeof fetch;
  /** Optional pre-read admin bearer token; when omitted, read from secret `starfleet-admin`. */
  token?: string | null;
}

export interface UsageQuery {
  key?: string;
  task?: string;
  since?: string | null;
  until?: string | null;
}

export interface AnalyticsSummary {
  cost_usd: number;
  requests: number | null;
  input: number | null;
  output: number | null;
}

export async function resolveAdminToken(o: ApiOptions): Promise<string | null> {
  if (o.token !== undefined) return o.token;
  if (listSecrets(o).some((s) => s.name === ADMIN_SECRET))
    return await readSecret(ADMIN_SECRET, o);
  return null;
}

async function getJson(
  f: typeof fetch,
  base: string,
  path: string,
  token: string | null,
): Promise<{ status: number; data: unknown }> {
  let res: Response;
  try {
    res = await f(new URL(path, base).toString(), {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    // The spend is StarFleet Command's usage record: say plainly that it is not running and how to start it.
    throw new Error(
      `StarFleet Command is not reachable at ${base} (${e instanceof Error ? e.message : String(e)}), so no spend can be read; start it with \`fleetctl route start\`, or use another Sector's with \`fleetctl route use <sector>\``,
    );
  }
  const body = await res.text();
  if (res.status === 404) return { status: 404, data: null };
  if (res.status === 401 || res.status === 403)
    throw new UsageUnauthorizedError(res.status);
  if (!res.ok) throw new Error(`GET ${path} answered ${res.status}`);
  try {
    return { status: res.status, data: body === "" ? {} : JSON.parse(body) };
  } catch {
    throw new Error(`GET ${path} did not answer JSON`);
  }
}

function pathWithQuery(
  basePath: string,
  params: Record<string, string | null | undefined>,
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== "") sp.set(k, v);
  const qs = sp.toString();
  return qs === "" ? basePath : `${basePath}?${qs}`;
}

function extractRows(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data !== null && typeof data === "object") {
    for (const k of ["requests", "history", "entries", "data"]) {
      const list = listOf(data, k);
      if (
        k in (data as Record<string, unknown>) &&
        Array.isArray((data as Record<string, unknown>)[k])
      )
        return list;
    }
  }
  return [];
}

/**
 * Read usage rows from StarFleet Command (`/api/usage/history`, falling back to
 * `/api/usage/requests` on 404). Applies `key`, `task` (`session`) and period bounds both as
 * query parameters and client-side so services that ignore query parameters still filter cleanly.
 */
export async function readUsage(
  base: string,
  q: UsageQuery = {},
  o: ApiOptions = {},
): Promise<UsageEntry[]> {
  const f = o.fetch ?? fetch;
  const token = await resolveAdminToken(o);
  const params = {
    key: q.key,
    session: q.task,
    since: q.since,
    until: q.until,
  };
  let res = await getJson(f, base, pathWithQuery(USAGE_PATH, params), token);
  if (res.status === 404) {
    res = await getJson(f, base, pathWithQuery(REQUESTS_PATH, params), token);
    if (res.status === 404) throw new Error(`GET ${USAGE_PATH} answered 404`);
  }
  const period: SpendPeriod = {
    since: q.since ?? null,
    until: q.until ?? null,
  };
  return extractRows(res.data).flatMap((x) => {
    const e = readEntry(x);
    if (e === null) return [];
    if (q.key !== undefined && e.key !== q.key) return [];
    if (q.task !== undefined && e.task !== q.task) return [];
    if (!inPeriod(e.ts, period)) return [];
    return [e];
  });
}

/** Query StarFleet Command's usage endpoint by API key name. */
export async function readUsageByKey(
  base: string,
  key: string,
  period: SpendPeriod = { since: null, until: null },
  o: ApiOptions = {},
): Promise<UsageEntry[]> {
  return readUsage(base, { key, since: period.since, until: period.until }, o);
}

export interface UsageReadProbe {
  /** True when the usage endpoints answer a request with the fleet's admin key. */
  readable: boolean;
  /** The HTTP status of the request, or null when none was reported. */
  status: number | null;
  /** Plain words: what was read, or why not, with the setup command when not authorised. */
  detail: string;
}

/** Does the usage record answer with the fleet's admin key? `route status` reports it; it never throws. */
export async function probeUsageRead(
  base: string,
  o: ApiOptions = {},
): Promise<UsageReadProbe> {
  let token: string | null = null;
  try {
    token = await resolveAdminToken(o);
  } catch {
    token = null;
  }
  try {
    await readUsage(base, {}, { ...o, token });
    return {
      readable: true,
      status: 200,
      detail:
        token === null
          ? "readable without an admin key set"
          : "readable with the admin key",
    };
  } catch (e) {
    if (e instanceof UsageUnauthorizedError)
      return {
        readable: false,
        status: e.status,
        detail: NOT_AUTHORIZED_MESSAGE,
      };
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("answered 404"))
      return {
        readable: false,
        status: 404,
        detail: "the usage endpoints did not answer (404)",
      };
    if (msg.includes("not reachable"))
      return {
        readable: false,
        status: null,
        detail: "the service is not reachable",
      };
    return { readable: false, status: null, detail: msg };
  }
}

function entryDedupeKey(e: UsageEntry): string {
  if (e.id !== null && e.id !== undefined && e.id !== "") return `id:${e.id}`;
  return [
    e.ts ?? "",
    e.key,
    e.task ?? "",
    e.provider,
    e.model,
    String(e.input),
    String(e.output),
    e.costUsd === null ? "" : String(e.costUsd),
  ].join("\0");
}

/**
 * Query StarFleet Command's usage endpoint by task id: combines session-tagged requests
 * (`session=<task>`) and task-key requests (`key=fleet-task-<task>`), deduplicated so a request
 * carrying both is counted once.
 */
export async function readUsageByTask(
  base: string,
  task: string,
  period: SpendPeriod = { since: null, until: null },
  o: ApiOptions = {},
): Promise<UsageEntry[]> {
  const bySession = await readUsage(
    base,
    { task, since: period.since, until: period.until },
    o,
  );
  const byTaskKey = await readUsage(
    base,
    { key: `fleet-task-${task}`, since: period.since, until: period.until },
    o,
  );
  const seen = new Set<string>();
  const out: UsageEntry[] = [];
  for (const e of [...bySession, ...byTaskKey]) {
    const k = entryDedupeKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/** Read key metadata from `/api/keys` to resolve rank for task-scoped keys (`fleet-task-<id>`). */
export async function readKeyRanks(
  base: string,
  o: ApiOptions = {},
): Promise<Map<string, SyncRank>> {
  const ranks = new Map<string, SyncRank>();
  const f = o.fetch ?? fetch;
  const token = await resolveAdminToken(o);
  const res = await getJson(f, base, KEYS_PATH, token);
  if (res.status === 404) return ranks;
  for (const raw of listOf(res.data, "keys")) {
    const k = (raw ?? {}) as { name?: unknown; allowedModels?: unknown };
    const name = text(k.name);
    if (name === "") continue;
    const fromName = rankOfKey(name);
    if (fromName !== null) {
      ranks.set(name, fromName);
      continue;
    }
    if (Array.isArray(k.allowedModels)) {
      for (const m of k.allowedModels) {
        const label =
          typeof m === "string"
            ? m
            : text((m as { model?: unknown } | null)?.model);
        const r = rankOfCombo(label);
        if (r !== null) {
          ranks.set(name, r);
          break;
        }
      }
    }
  }
  return ranks;
}

function readCostField(obj: Record<string, unknown>): number | null {
  for (const k of [
    "totalCostUsd",
    "total_cost_usd",
    "totalCost",
    "total_cost",
    "costUsd",
    "cost_usd",
    "cost",
  ]) {
    const n = maybeNum(obj[k]);
    if (n !== null) return n;
  }
  return null;
}

function readIntField(
  obj: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const k of keys) {
    const n = maybeNum(obj[k]);
    if (n !== null) return n;
  }
  return null;
}

/**
 * Read StarFleet Command's own analytics total for a period (`/api/usage/analytics`).
 * Returns `null` when the service answers 404 (endpoint not present).
 */
export async function readAnalytics(
  base: string,
  period: SpendPeriod = { since: null, until: null },
  o: ApiOptions = {},
): Promise<AnalyticsSummary | null> {
  const f = o.fetch ?? fetch;
  const token = await resolveAdminToken(o);
  const path = pathWithQuery(ANALYTICS_PATH, {
    since: period.since,
    until: period.until,
  });
  const res = await getJson(f, base, path, token);
  if (res.status === 404) return null;
  const root = (res.data ?? {}) as Record<string, unknown>;
  const candidates: Record<string, unknown>[] = [root];
  for (const sub of ["total", "summary", "totals", "analytics"]) {
    const v = root[sub];
    if (v !== null && typeof v === "object" && !Array.isArray(v))
      candidates.push(v as Record<string, unknown>);
  }
  let cost: number | null = null;
  let requests: number | null = null;
  let input: number | null = null;
  let output: number | null = null;
  for (const c of candidates) {
    if (cost === null) cost = readCostField(c);
    if (requests === null)
      requests = readIntField(c, [
        "totalRequests",
        "total_requests",
        "requests",
      ]);
    if (input === null)
      input = readIntField(c, [
        "promptTokens",
        "inputTokens",
        "input_tokens",
        "input",
      ]);
    if (output === null)
      output = readIntField(c, [
        "completionTokens",
        "outputTokens",
        "output_tokens",
        "output",
      ]);
  }
  if (cost === null)
    throw new Error(`GET ${ANALYTICS_PATH} returned no total cost`);
  return { cost_usd: round(cost), requests, input, output };
}

// ---------------------------------------------------------------------------
// Reconciliation

export interface Reconciliation {
  spend_usd: number;
  analytics_usd: number;
  spend_cents: number;
  analytics_cents: number;
  diff_usd: number;
  diff_cents: number;
  /** True when FleetCommand's total equals StarFleet Command's analytics total to the cent. */
  matched: boolean;
}

/** Compare FleetCommand's spend total against StarFleet Command's analytics total to the cent. */
export function reconcileSpend(
  spendUsd: number,
  analyticsUsd: number,
): Reconciliation {
  const spend = round(spendUsd);
  const analytics = round(analyticsUsd);
  const spendCents = toCents(spend);
  const analyticsCents = toCents(analytics);
  return {
    spend_usd: spend,
    analytics_usd: analytics,
    spend_cents: spendCents,
    analytics_cents: analyticsCents,
    diff_usd: round(spend - analytics),
    diff_cents: spendCents - analyticsCents,
    matched: spendCents === analyticsCents,
  };
}

// ---------------------------------------------------------------------------
// Fleet attribution catalog (spacedocks, Ships, Tasks, shields)

export interface FleetCatalog {
  shipToSpacedock: Map<string, string>;
  taskToSpacedock: Map<string, string>;
  taskToShip: Map<string, string>;
  shields: Map<string, number | null>;
  keyToRank: Map<string, SyncRank>;
}

export function emptyCatalog(): FleetCatalog {
  return {
    shipToSpacedock: new Map(),
    taskToSpacedock: new Map(),
    taskToShip: new Map(),
    shields: new Map(),
    keyToRank: new Map(),
  };
}

function indexSpacedock(
  cat: FleetCatalog,
  name: string,
  root: string,
  home?: string,
): void {
  for (const id of listLoggedShips(root, { home })) {
    if (!cat.shipToSpacedock.has(id)) cat.shipToSpacedock.set(id, name);
    try {
      const shield =
        readBridgeLog(root, id, { home })?.budget?.shield_usd ?? null;
      if (!cat.shields.has(id)) cat.shields.set(id, shield);
    } catch {
      // Unreadable bridge log: keep going with the rest of the catalog.
    }
  }
  try {
    const plan = readPlan(root, { home });
    if (plan !== undefined) {
      const sprints = new Set(
        plan.items.filter((i) => i.level === "sprint").map((i) => i.id),
      );
      for (const s of sprints)
        if (!cat.shipToSpacedock.has(s)) cat.shipToSpacedock.set(s, name);
      for (const item of plan.items) {
        if (item.level !== "task") continue;
        if (!cat.taskToSpacedock.has(item.id))
          cat.taskToSpacedock.set(item.id, name);
        if (
          item.parent !== null &&
          sprints.has(item.parent) &&
          !cat.taskToShip.has(item.id)
        )
          cat.taskToShip.set(item.id, item.parent);
      }
    }
  } catch {
    // Missing or unreadable plan: spacedock still indexed from bridge logs.
  }
}

/**
 * Build the attribution catalog across all registered spacedocks in the fleet home, plus `--repo`
 * (or the current repository when no spacedocks are registered).
 */
export function buildFleetCatalog(
  o: FleetHomeOptions & { repo?: string; cwd?: string } = {},
): FleetCatalog {
  const cat = emptyCatalog();
  const platform = process.platform as Platform;
  const p = { platform, home: o.home };
  const seen = new Set<string>();
  const add = (name: string, root: string): void => {
    const norm = normalizePath(root, p);
    const key = platform === "win32" ? norm.toLowerCase() : norm;
    if (seen.has(key)) return;
    seen.add(key);
    indexSpacedock(cat, name, norm, o.home);
  };

  const registered = listSpacedocks(o);
  for (const s of registered) if (s.exists) add(s.name, s.path);

  const tryRepo = (target: string): void => {
    try {
      const root = findRepoRoot(target, { home: o.home });
      const norm = normalizePath(root, p);
      const match = registered.find(
        (s) =>
          (platform === "win32" ? s.path.toLowerCase() : s.path) ===
          (platform === "win32" ? norm.toLowerCase() : norm),
      );
      add(match?.name ?? repoName(norm, platform), norm);
    } catch {
      const norm = normalizePath(target, p);
      if (existsSync(joinPath(p, norm, SILO_DIR)))
        add(repoName(norm, platform), norm);
    }
  };

  if (o.repo !== undefined) tryRepo(o.repo);
  else if (registered.length === 0) tryRepo(o.cwd ?? ".");

  return cat;
}

// ---------------------------------------------------------------------------
// Aggregation: rows/shields (task 122) and grouped spend (task 86)

export interface SpendRow {
  ship: string | null;
  key: string;
  provider: string;
  model: string;
  local: boolean;
  requests: number;
  input: number;
  output: number;
  /** Null for a local provider (no dollar cost) and when the service priced nothing. */
  cost_usd: number | null;
}

export interface ShipShield {
  ship: string;
  shield_usd: number | null;
  /** Dollars spent through hosted providers; local requests are not counted. */
  spent_usd: number;
  remaining_usd: number | null;
  local_requests: number;
  local_tokens: number;
}

export interface SpendTotals {
  requests: number;
  input: number;
  output: number;
  cost_usd: number;
  cost_cents: number;
  local_requests: number;
  local_tokens: number;
}

export interface SpendReport {
  rows: SpendRow[];
  ships: ShipShield[];
  period?: SpendPeriod;
  total?: SpendTotals;
  reconciliation?: Reconciliation | null;
}

export interface SpendBucket extends SpendTotals {
  id: string;
  attributed: boolean;
}

export interface SpendByReport {
  by: SpendDimension;
  period: SpendPeriod;
  groups: SpendBucket[];
  total: SpendTotals;
  reconciliation: Reconciliation | null;
}

function isLocalEntry(
  e: UsageEntry,
  localProviders: readonly string[],
): boolean {
  return (
    localProviders.includes(e.provider) ||
    localProviders.some((p) => e.model.startsWith(`${p}/`))
  );
}

/** Resolve one usage entry's attributed spacedock, Ship, rank and task. */
export function attributeEntry(
  e: UsageEntry,
  cat: FleetCatalog,
): {
  spacedock: string | null;
  ship: string | null;
  rank: SyncRank | null;
  task: string | null;
} {
  const task = e.task ?? taskOfKey(e.key);
  const ship =
    e.ship ??
    shipOfKey(e.key) ??
    (task !== null ? (cat.taskToShip.get(task) ?? null) : null);
  const rank = e.rank ?? rankOfKey(e.key) ?? cat.keyToRank.get(e.key) ?? null;
  const spacedock =
    e.spacedock ??
    (ship !== null ? (cat.shipToSpacedock.get(ship) ?? null) : null) ??
    (task !== null ? (cat.taskToSpacedock.get(task) ?? null) : null);
  return { spacedock, ship, rank, task };
}

/** Total usage entries across requests, tokens and hosted dollar cost. */
export function totalEntries(
  entries: readonly UsageEntry[],
  localProviders: readonly string[],
): SpendTotals {
  let requests = 0;
  let input = 0;
  let output = 0;
  let rawCost = 0;
  let local_requests = 0;
  let local_tokens = 0;
  for (const e of entries) {
    const local = isLocalEntry(e, localProviders);
    requests++;
    input += e.input;
    output += e.output;
    if (local) {
      local_requests++;
      local_tokens += e.input + e.output;
    } else if (e.costUsd !== null) {
      rawCost += e.costUsd;
    }
  }
  const cost_usd = round(rawCost);
  return {
    requests,
    input,
    output,
    cost_usd,
    cost_cents: toCents(cost_usd),
    local_requests,
    local_tokens,
  };
}

/** Total usage rows by spacedock, Ship, rank or task, preserving exact sum to the cent. */
export function buildSpendBy(
  entries: readonly UsageEntry[],
  by: SpendDimension,
  o: {
    localProviders?: readonly string[];
    catalog?: FleetCatalog;
    period?: SpendPeriod;
    analyticsUsd?: number | null;
  } = {},
): SpendByReport {
  const localProviders = o.localProviders ?? [];
  const cat = o.catalog ?? emptyCatalog();
  const period = o.period ?? { since: null, until: null };

  interface Acc {
    id: string;
    attributed: boolean;
    requests: number;
    input: number;
    output: number;
    rawCost: number;
    local_requests: number;
    local_tokens: number;
  }

  const buckets = new Map<string, Acc>();
  let totalRequests = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalRawCost = 0;
  let totalLocalRequests = 0;
  let totalLocalTokens = 0;

  for (const e of entries) {
    const attr = attributeEntry(e, cat);
    const val = attr[by];
    const id = val ?? UNATTRIBUTED;
    const attributed = val !== null;
    const key = `${attributed ? "1" : "0"}\0${id}`;
    let acc = buckets.get(key);
    if (acc === undefined) {
      acc = {
        id,
        attributed,
        requests: 0,
        input: 0,
        output: 0,
        rawCost: 0,
        local_requests: 0,
        local_tokens: 0,
      };
      buckets.set(key, acc);
    }
    const local = isLocalEntry(e, localProviders);
    acc.requests++;
    acc.input += e.input;
    acc.output += e.output;
    totalRequests++;
    totalInput += e.input;
    totalOutput += e.output;
    if (local) {
      acc.local_requests++;
      acc.local_tokens += e.input + e.output;
      totalLocalRequests++;
      totalLocalTokens += e.input + e.output;
    } else if (e.costUsd !== null) {
      acc.rawCost += e.costUsd;
      totalRawCost += e.costUsd;
    }
  }

  const groups: SpendBucket[] = [...buckets.values()]
    .sort((a, b) => {
      if (a.attributed !== b.attributed) return a.attributed ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((acc) => {
      const cost_usd = round(acc.rawCost);
      return {
        id: acc.id,
        attributed: acc.attributed,
        requests: acc.requests,
        input: acc.input,
        output: acc.output,
        cost_usd,
        cost_cents: toCents(cost_usd),
        local_requests: acc.local_requests,
        local_tokens: acc.local_tokens,
      };
    });

  const totalCost = round(totalRawCost);
  const total: SpendTotals = {
    requests: totalRequests,
    input: totalInput,
    output: totalOutput,
    cost_usd: totalCost,
    cost_cents: toCents(totalCost),
    local_requests: totalLocalRequests,
    local_tokens: totalLocalTokens,
  };
  const reconciliation =
    o.analyticsUsd === undefined || o.analyticsUsd === null
      ? null
      : reconcileSpend(total.cost_usd, o.analyticsUsd);

  return { by, period, groups, total, reconciliation };
}

/** Total the usage rows by key, provider and model, and each Ship's shield from its hosted spend only. */
export function buildSpend(
  entries: UsageEntry[],
  localProviders: readonly string[],
  shields: ReadonlyMap<string, number | null>,
  only?: string,
): SpendReport {
  const rows = new Map<string, SpendRow>();
  for (const e of entries) {
    const ship = shipOfKey(e.key);
    if (only !== undefined && ship !== only) continue;
    const local = isLocalEntry(e, localProviders);
    const id = `${e.key}\0${e.provider}\0${e.model}`;
    let r = rows.get(id);
    if (r === undefined) {
      r = {
        ship,
        key: e.key,
        provider: e.provider,
        model: e.model,
        local,
        requests: 0,
        input: 0,
        output: 0,
        cost_usd: null,
      };
      rows.set(id, r);
    }
    r.requests++;
    r.input += e.input;
    r.output += e.output;
    if (!local && e.costUsd !== null)
      r.cost_usd = round((r.cost_usd ?? 0) + e.costUsd);
  }
  const list = [...rows.values()];
  const ids = new Set(list.flatMap((r) => (r.ship === null ? [] : [r.ship])));
  for (const s of shields.keys())
    if (only === undefined || s === only) ids.add(s);
  const ships = [...ids].sort().map((ship): ShipShield => {
    const mine = list.filter((r) => r.ship === ship);
    const spent = round(
      mine.filter((r) => !r.local).reduce((a, r) => a + (r.cost_usd ?? 0), 0),
    );
    const shield = shields.get(ship) ?? null;
    const loc = mine.filter((r) => r.local);
    return {
      ship,
      shield_usd: shield,
      spent_usd: spent,
      remaining_usd: shield === null ? null : round(shield - spent),
      local_requests: loc.reduce((a, r) => a + r.requests, 0),
      local_tokens: loc.reduce((a, r) => a + r.input + r.output, 0),
    };
  });
  return { rows: list, ships };
}

// ---------------------------------------------------------------------------
// Command

export interface SpendCommandOptions extends FleetHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
  secrets?: SecretOptions;
  /** Override current time for `--period` (tests). */
  now?: Date;
  /** Override working folder when discovering a repository (tests). */
  cwd?: string;
}

export const SPEND_USAGE =
  "Usage: fleetctl spend [--by spacedock|ship|rank|task] [--since <date>] [--until <date>] [--period 24h|7d|30d|today|month|history|all] [--refresh] [--ship <sprint-id>] [--key <key-name>] [--task <task-id>] [--reconcile] [--repo <path>] [--url <address>] [--sector <name>] [--json]";

/** `fleetctl spend`; returns the exit code. */
export async function runSpendCommand(
  args: string[],
  o: SpendCommandOptions,
): Promise<number> {
  const a = parseArgs(
    args,
    [
      "by",
      "since",
      "until",
      "period",
      "ship",
      "key",
      "task",
      "repo",
      "url",
      "sector",
    ],
    ["json", "reconcile", "refresh"],
  );
  if (a.error !== undefined || a.positional.length > 0) {
    o.err(a.error ?? SPEND_USAGE);
    return 1;
  }
  const periodFlag = flagString(a.flags, "period")?.trim().toLowerCase();
  // P8.SS1.SH1.T47: since the first record, an estimate from the session logs and MemPalace.
  if (periodFlag === "history") return runSpendHistory(a.flags, o);
  const byRaw = flagString(a.flags, "by");
  if (
    byRaw !== undefined &&
    !(SPEND_DIMENSIONS as readonly string[]).includes(byRaw)
  ) {
    o.err(
      `fleetctl spend: --by must be one of ${SPEND_DIMENSIONS.join(", ")}, got "${byRaw}"`,
    );
    return 1;
  }
  const by = byRaw as SpendDimension | undefined;
  const wantReconcile = a.flags.has("reconcile");
  const isJson = a.flags.has("json");
  const shipFilter = flagString(a.flags, "ship");
  const keyFilter = flagString(a.flags, "key");
  const taskFilter = flagString(a.flags, "task");
  const repoFlag = flagString(a.flags, "repo");

  let period: SpendPeriod;
  try {
    period = resolvePeriod({
      since: flagString(a.flags, "since"),
      until: flagString(a.flags, "until"),
      period: flagString(a.flags, "period"),
      now: o.now,
    });
  } catch (e) {
    o.err(`fleetctl spend: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  try {
    const so: SecretOptions = {
      home: o.home,
      fleetHome: o.fleetHome,
      env: o.env,
      ...o.secrets,
    };
    const target = resolveTarget({
      url: flagString(a.flags, "url"),
      sector: flagString(a.flags, "sector"),
      home: o.home,
      fleetHome: o.fleetHome,
      env: o.env,
    });
    const token = await resolveAdminToken(so);
    const apiOpts: ApiOptions = { ...so, fetch: o.fetch, token };

    let entries: UsageEntry[];
    if (taskFilter !== undefined && keyFilter === undefined) {
      entries = await readUsageByTask(target.url, taskFilter, period, apiOpts);
    } else if (keyFilter !== undefined && taskFilter === undefined) {
      entries = await readUsageByKey(target.url, keyFilter, period, apiOpts);
    } else {
      entries = await readUsage(
        target.url,
        {
          key: keyFilter,
          task: taskFilter,
          since: period.since,
          until: period.until,
        },
        apiOpts,
      );
    }

    const catalog = buildFleetCatalog({
      home: o.home,
      fleetHome: o.fleetHome,
      env: o.env,
      platform: o.platform,
      repo: repoFlag,
      cwd: o.cwd,
    });

    if (
      by !== undefined &&
      entries.some(
        (e) => e.rank == null && rankOfKey(e.key) === null && e.key !== "",
      )
    ) {
      const keyRanks = await readKeyRanks(target.url, apiOpts);
      for (const [k, r] of keyRanks) catalog.keyToRank.set(k, r);
    }

    if (shipFilter !== undefined) {
      entries = entries.filter(
        (e) => attributeEntry(e, catalog).ship === shipFilter,
      );
    }

    const localProviders = readProviders(o).map((p) => p.name);
    const subsetFiltered =
      shipFilter !== undefined ||
      keyFilter !== undefined ||
      taskFilter !== undefined;

    let analyticsUsd: number | null = null;
    if (wantReconcile || (by !== undefined && !subsetFiltered)) {
      const summary = await readAnalytics(target.url, period, apiOpts);
      if (summary === null) {
        if (wantReconcile) {
          o.err(
            `fleetctl spend: StarFleet Command analytics endpoint (${ANALYTICS_PATH}) is not available`,
          );
          return 1;
        }
      } else {
        analyticsUsd = summary.cost_usd;
      }
    }

    if (by !== undefined) {
      const report = buildSpendBy(entries, by, {
        localProviders,
        catalog,
        period,
        analyticsUsd,
      });
      if (isJson) o.out(JSON.stringify(report));
      else {
        if (report.groups.length === 0) o.out("no requests recorded");
        for (const g of report.groups) {
          const localPart =
            g.local_requests > 0
              ? ` (${g.local_requests} local, ${g.local_tokens} tokens)`
              : "";
          o.out(
            `${by} ${g.id}: ${g.requests} request(s), in ${g.input} out ${g.output}, $${g.cost_usd.toFixed(4)}${localPart}`,
          );
        }
        o.out(
          `total: ${report.total.requests} request(s), in ${report.total.input} out ${report.total.output}, $${report.total.cost_usd.toFixed(4)}`,
        );
        if (report.reconciliation !== null) {
          const rec = report.reconciliation;
          o.out(
            rec.matched
              ? `reconcile: matched StarFleet Command analytics ($${(rec.spend_cents / 100).toFixed(2)} vs $${(rec.analytics_cents / 100).toFixed(2)})`
              : `reconcile: MISMATCH with StarFleet Command analytics ($${(rec.spend_cents / 100).toFixed(2)} vs $${(rec.analytics_cents / 100).toFixed(2)}, diff ${rec.diff_cents > 0 ? "+" : ""}${rec.diff_cents} cent(s))`,
          );
        }
      }
      if (wantReconcile && report.reconciliation?.matched !== true) {
        const rec = report.reconciliation;
        o.err(
          `fleetctl spend: total $${rec?.spend_usd.toFixed(4) ?? "0.0000"} does not match StarFleet Command analytics $${rec?.analytics_usd.toFixed(4) ?? "unknown"}`,
        );
        return 1;
      }
      return 0;
    }

    const baseReport = buildSpend(
      entries,
      localProviders,
      catalog.shields,
      shipFilter,
    );
    const total = totalEntries(entries, localProviders);
    const reconciliation =
      analyticsUsd === null
        ? null
        : reconcileSpend(total.cost_usd, analyticsUsd);
    const report: SpendReport = {
      ...baseReport,
      period,
      total,
      ...(reconciliation !== null ? { reconciliation } : {}),
    };

    if (isJson) o.out(JSON.stringify(report));
    else {
      if (report.rows.length === 0) o.out("no requests recorded");
      for (const r of report.rows)
        o.out(
          `${r.key || "(no key)"} ${r.provider || "-"}/${r.model} ${r.requests} request(s) in ${r.input} out ${r.output} ${r.local ? "no cost (local)" : r.cost_usd === null ? "cost unknown" : `$${r.cost_usd.toFixed(4)}`}`,
        );
      for (const s of report.ships)
        o.out(
          `ship ${s.ship}: shield ${s.shield_usd === null ? "none" : `$${s.shield_usd}`}, spent $${s.spent_usd} hosted${s.remaining_usd === null ? "" : `, $${s.remaining_usd} left`}; ${s.local_requests} local request(s), ${s.local_tokens} tokens, not counted`,
        );
      if (reconciliation !== null) {
        o.out(
          reconciliation.matched
            ? `reconcile: matched StarFleet Command analytics ($${(reconciliation.spend_cents / 100).toFixed(2)} vs $${(reconciliation.analytics_cents / 100).toFixed(2)})`
            : `reconcile: MISMATCH with StarFleet Command analytics ($${(reconciliation.spend_cents / 100).toFixed(2)} vs $${(reconciliation.analytics_cents / 100).toFixed(2)}, diff ${reconciliation.diff_cents > 0 ? "+" : ""}${reconciliation.diff_cents} cent(s))`,
        );
      }
    }
    if (wantReconcile && reconciliation?.matched !== true) {
      o.err(
        `fleetctl spend: total $${total.cost_usd.toFixed(4)} does not match StarFleet Command analytics $${reconciliation?.analytics_usd.toFixed(4) ?? "unknown"}`,
      );
      return 1;
    }
    return 0;
  } catch (e) {
    // P8.SS1.SH1.T47: the month when StarFleet Command cannot be read is the session-log estimate,
    // the number the screens show then.
    if (
      periodFlag === "month" &&
      by === undefined &&
      shipFilter === undefined &&
      keyFilter === undefined &&
      taskFilter === undefined &&
      !wantReconcile &&
      (e instanceof UsageUnauthorizedError ||
        String(e instanceof Error ? e.message : e).includes("not reachable"))
    ) {
      const m = buildMonthEstimate({
        home: o.home,
        platform: o.platform,
        now: o.now,
      });
      const why = e instanceof Error ? e.message : String(e);
      if (isJson) o.out(JSON.stringify({ period, ...m, gateway_error: why }));
      else {
        o.out(
          `${m.since} to ${m.until}: ~$${m.total.cost_usd.toFixed(2)} (estimate from the session logs; StarFleet Command not read)`,
        );
        for (const g of m.agents)
          o.out(`${g.agent}: ${g.tokens} token(s), ~$${g.cost_usd.toFixed(2)}`);
      }
      return 0;
    }
    o.err(`fleetctl spend: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

function runSpendHistory(
  flags: ParsedArgs["flags"],
  o: SpendCommandOptions,
): number {
  for (const f of ["by", "since", "until", "ship", "key", "task", "reconcile"])
    if (flags.has(f)) {
      o.err(`fleetctl spend: --period history cannot be combined with --${f}`);
      return 1;
    }
  try {
    const h = buildSpendHistory({
      home: o.home,
      fleetHome: o.fleetHome,
      env: o.env,
      platform: o.platform,
      now: o.now,
      refresh: flags.has("refresh"),
    });
    if (flags.has("json")) {
      o.out(
        JSON.stringify({ period: { since: h.since, until: h.until }, ...h }),
      );
      return 0;
    }
    o.out(
      `since ${h.since ?? "(no record)"} to ${h.until}: ~$${h.total.cost_usd.toFixed(2)}, ${h.total.tokens} token(s) (estimate)`,
    );
    for (const s of h.sources)
      o.out(
        `${s.counted ? "" : "not counted: "}${s.label}: ${s.since ?? "undated"} to ${s.until ?? "undated"}, ~$${s.cost_usd.toFixed(2)}, ${s.tokens} token(s); ${s.how}; ${s.priced}`,
      );
    if (h.palace_note !== undefined) o.out(`MemPalace: ${h.palace_note}`);
    else if (h.palace_read_at !== null)
      o.out(
        `MemPalace read ${h.palace_read_at} (kept; --refresh reads it again)`,
      );
    return 0;
  } catch (e) {
    o.err(`fleetctl spend: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
