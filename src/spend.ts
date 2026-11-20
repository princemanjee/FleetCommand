// `fleetctl spend` (plan task 122): what each Ship's keys used at StarFleet Command, by
// provider and model. Requests to a local provider (oMLX) are shown with token counts and no
// dollar cost, and they are left out of a Ship's shield: the shield is a dollar amount and a
// local request costs none. The service's usage record is read over its management API
// (`/api/usage/history`, the same optional `starfleet-admin` token as route sync); each row
// names the key (`fleet-<ship>-<rank>`), provider, model and token counts, with the field
// names read leniently. Standard library only.
import { flagString, parseArgs } from "./args.ts";
import { listLoggedShips, readBridgeLog } from "./bridge-log.ts";
import type { FleetHomeOptions } from "./fleet-home.ts";
import { findRepoRoot } from "./plan-store.ts";
import { readProviders } from "./providers.ts";
import { resolveTarget } from "./route.ts";
import { ADMIN_SECRET, call, listOf } from "./route-sync.ts";
import { listSecrets, readSecret, type SecretOptions } from "./secret-store.ts";

export const USAGE_PATH = "/api/usage/history";

export interface UsageEntry {
  key: string;
  provider: string;
  model: string;
  input: number;
  output: number;
  /** Dollars the service priced the request at; null when it priced none. */
  costUsd: number | null;
}

const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** One usage row from the service's record, tolerant of the field names it may use. */
export function readEntry(raw: unknown): UsageEntry | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const key =
    text(r.apiKeyName) ||
    text(r.keyName) ||
    text(r.api_key_name) ||
    text((r.apiKey as { name?: unknown } | undefined)?.name);
  const model = text(r.model);
  if (key === "" && model === "") return null;
  const tokens = (r.tokens ?? {}) as Record<string, unknown>;
  const cost = r.cost ?? r.costUsd ?? r.cost_usd;
  return {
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
    costUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
  };
}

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

export interface SpendReport {
  rows: SpendRow[];
  ships: ShipShield[];
}

const KEY_RE = /^fleet-(.+)-(captain|commander|lieutenant)$/;
export const shipOfKey = (key: string): string | null =>
  KEY_RE.exec(key)?.[1] ?? null;

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Total the usage rows by key, provider and model, and each Ship's shield from its hosted spend only. */
export function buildSpend(
  entries: UsageEntry[],
  localProviders: readonly string[],
  shields: ReadonlyMap<string, number | null>,
  only?: string,
): SpendReport {
  const isLocal = (e: UsageEntry): boolean =>
    localProviders.includes(e.provider) ||
    localProviders.some((p) => e.model.startsWith(`${p}/`));
  const rows = new Map<string, SpendRow>();
  for (const e of entries) {
    const ship = shipOfKey(e.key);
    if (only !== undefined && ship !== only) continue;
    const local = isLocal(e);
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

export interface SpendCommandOptions extends FleetHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
  secrets?: SecretOptions;
}

export const SPEND_USAGE =
  "Usage: fleetctl spend [--ship <sprint-id>] [--repo <path>] [--url <address>] [--json]";

/** `fleetctl spend`; returns the exit code. */
export async function runSpendCommand(
  args: string[],
  o: SpendCommandOptions,
): Promise<number> {
  const a = parseArgs(args, ["ship", "repo", "url"], ["json"]);
  if (a.error !== undefined || a.positional.length > 0) {
    o.err(a.error ?? SPEND_USAGE);
    return 1;
  }
  try {
    const so: SecretOptions = { ...o, ...o.secrets };
    const target = resolveTarget({
      url: flagString(a.flags, "url"),
      home: o.home,
      fleetHome: o.fleetHome,
    });
    let token: string | null = null;
    if (listSecrets(so).some((s) => s.name === ADMIN_SECRET))
      token = await readSecret(ADMIN_SECRET, so);
    const data = await call(
      o.fetch ?? fetch,
      target.url,
      USAGE_PATH,
      token,
      "GET",
    );
    const raw: unknown[] = Array.isArray(data)
      ? data
      : ["requests", "history", "entries", "data"].flatMap((k) =>
          listOf(data, k),
        );
    const entries = raw.flatMap((x) => {
      const e = readEntry(x);
      return e === null ? [] : [e];
    });
    const shields = new Map<string, number | null>();
    try {
      const repo = findRepoRoot(flagString(a.flags, "repo") ?? ".", {
        home: o.home,
      });
      for (const id of listLoggedShips(repo, { home: o.home }))
        shields.set(
          id,
          readBridgeLog(repo, id, { home: o.home })?.budget?.shield_usd ?? null,
        );
    } catch {
      // Not in a repository: no shields to show.
    }
    const report = buildSpend(
      entries,
      readProviders(o).map((p) => p.name),
      shields,
      flagString(a.flags, "ship"),
    );
    if (a.flags.has("json")) o.out(JSON.stringify(report));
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
    }
    return 0;
  } catch (e) {
    o.err(`fleetctl spend: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
