// Deflector shields (plan task 84, decision D16): a budget for each Ship that is enforced. The
// limits are set on each Ship's StarFleet Command keys through its budget API (not the MCP
// budget-guard tool, which enforces nothing): the daily, weekly and monthly dollars of the Ship's
// bridge log, split equally across the Ship's rank keys. The service then refuses a request over a
// limit with `budget_exceeded`; `recordBudgetRefusal` turns that failure into one ledger record, one
// message to the Ship's commanding officer and one wake for the First Mate per exhausted key.
// The keys come from `fleetctl route sync` (src/route-sync.ts). Standard library only.
import {
  type BridgeLog,
  BridgeLogError,
  readBridgeLog,
  writeBridgeLog,
} from "./bridge-log.ts";
import { loadCharter } from "./charter.ts";
import { getFleetHome } from "./fleet-home.ts";
import { sendInbox } from "./inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { resolveTarget } from "./route.ts";
import {
  ADMIN_SECRET,
  call,
  KEYS_PATH,
  keyName,
  listOf,
  SYNC_RANKS,
  type SyncRank,
} from "./route-sync.ts";
import { listSecrets, readSecret, type SecretOptions } from "./secret-store.ts";
import { listShips } from "./ship.ts";
import {
  BUDGET_KIND,
  enqueueWake,
  wakeFromRecord,
  wakeQueuePaths,
} from "./wake-queue.ts";

export { BUDGET_KIND };
/** StarFleet Command's budget interface: one entry per API key id. */
export const BUDGET_PATH = "/api/usage/budget";
export const REFUSAL_CODE = "budget_exceeded";

export class ShieldError extends Error {}

export interface Limits {
  daily: number;
  weekly: number;
  monthly: number;
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The Ship's limits: `daily_usd`, `weekly_usd`, `monthly_usd`, each defaulting to `shield_usd`. */
export function shipLimits(log: BridgeLog): Limits | undefined {
  const b = log.budget;
  if (b === undefined) return undefined;
  return {
    daily: b.daily_usd ?? b.shield_usd,
    weekly: b.weekly_usd ?? b.shield_usd,
    monthly: b.monthly_usd ?? b.shield_usd,
  };
}

/** One key's share when the Ship's limits are split equally across `keys` rank keys. */
export function splitLimits(l: Limits, keys: number): Limits {
  if (keys < 1)
    throw new ShieldError("a Ship needs at least one key to shield");
  return {
    daily: round(l.daily / keys),
    weekly: round(l.weekly / keys),
    monthly: round(l.monthly / keys),
  };
}

export interface ShieldChange {
  ship: string;
  rank: SyncRank;
  key: string;
  action: "set" | "update";
  limits: Limits;
}

export interface ShieldResult {
  changes: ShieldChange[];
  problems: string[];
  applied: boolean;
}

export interface ShieldOptions extends SecretOptions {
  root?: string;
  url?: string;
  sector?: string;
  dryRun?: boolean;
  fetch?: typeof fetch;
}

interface BudgetEntry {
  dailyLimitUsd?: number;
  weeklyLimitUsd?: number;
  monthlyLimitUsd?: number;
}

const same = (e: BudgetEntry | undefined, l: Limits): boolean =>
  e !== undefined &&
  e.dailyLimitUsd === l.daily &&
  e.weeklyLimitUsd === l.weekly &&
  e.monthlyLimitUsd === l.monthly;

/**
 * Set the budget limits on the keys of every launched Ship that has a budget shield, and record
 * the shield in each bridge log. A second run, or `dryRun`, changes nothing.
 */
export async function applyShields(
  o: ShieldOptions = {},
): Promise<ShieldResult> {
  const root = o.root ?? ".";
  const { charter } = loadCharter(root);
  const target = resolveTarget(o);
  const f = o.fetch ?? fetch;
  const ranks = SYNC_RANKS.filter((r) => charter.routes[r] !== undefined);
  const result: ShieldResult = { changes: [], problems: [], applied: false };
  if (ranks.length === 0) {
    result.problems.push("the charter has no route for any rank, so no keys");
    return result;
  }
  let token: string | null = null;
  if (listSecrets(o).some((s) => s.name === ADMIN_SECRET))
    token = await readSecret(ADMIN_SECRET, o);
  const keys = listOf(
    await call(f, target.url, KEYS_PATH, token, "GET"),
    "keys",
  ) as { id?: string; name: string }[];
  const doApply = o.dryRun !== true;
  const { ships } = listShips(root);
  for (const ship of ships) {
    const log = readBridgeLog(root, ship.sprint);
    const total = log === undefined ? undefined : shipLimits(log);
    if (log === undefined || total === undefined) continue;
    const share = splitLimits(total, ranks.length);
    let changed = false;
    for (const rank of ranks) {
      const name = keyName(ship.sprint, rank);
      const key = keys.find((k) => k.name === name);
      if (key === undefined || key.id === undefined) {
        result.problems.push(
          `${name} is not in StarFleet Command; run fleetctl route sync first`,
        );
        continue;
      }
      const have = listOf(
        await call(
          f,
          target.url,
          `${BUDGET_PATH}?apiKeyId=${encodeURIComponent(key.id)}`,
          token,
          "GET",
        ),
        "budgets",
      )[0] as BudgetEntry | undefined;
      if (same(have, share)) continue;
      result.changes.push({
        ship: ship.sprint,
        rank,
        key: name,
        action: have === undefined ? "set" : "update",
        limits: share,
      });
      changed = true;
      if (doApply)
        await call(f, target.url, BUDGET_PATH, token, "POST", {
          apiKeyId: key.id,
          dailyLimitUsd: share.daily,
          weeklyLimitUsd: share.weekly,
          monthlyLimitUsd: share.monthly,
        });
    }
    if (changed && doApply && log.budget !== undefined) {
      try {
        writeBridgeLog(root, {
          ...log,
          budget: { ...log.budget, shielded_at: new Date().toISOString() },
        });
      } catch (e) {
        if (e instanceof BridgeLogError) result.problems.push(e.message);
        else throw e;
      }
    }
  }
  result.applied = doApply;
  return result;
}

/** Does this failure text carry the service's `budget_exceeded` refusal? */
export function isBudgetRefusal(text: string): boolean {
  return text.includes(REFUSAL_CODE);
}

export interface RefusalInput {
  root: string;
  ship: string;
  rank: SyncRank;
  /** The failure text the Commander or Lieutenant got. */
  text: string;
}

export interface RefusalResult {
  /** False when the text is no budget refusal, or this key already has a record today. */
  recorded: boolean;
  record?: string;
  messaged?: string;
  woke?: boolean;
  reason?: string;
}

const dayOf = (iso: string): string => iso.slice(0, 10);

/**
 * Turn a `budget_exceeded` failure into a ledger record (`budget.exceeded`), one message to the
 * Ship's commanding officer and one wake for the First Mate. It acts once per key per UTC day, so
 * a Commander retrying a refused request does not pile up records or wakes.
 */
export async function recordBudgetRefusal(
  i: RefusalInput,
  o: SecretOptions = {},
): Promise<RefusalResult> {
  if (!isBudgetRefusal(i.text))
    return { recorded: false, reason: "not a budget refusal" };
  if (!(SYNC_RANKS as readonly string[]).includes(i.rank))
    throw new ShieldError(`unknown rank ${i.rank}`);
  const log = readBridgeLog(i.root, i.ship, o);
  if (log === undefined)
    throw new ShieldError(`Ship ${i.ship} is not launched`);
  const key = keyName(i.ship, i.rank);
  const today = dayOf(new Date().toISOString());
  const seen = readLedger(ledgerPath(i.root, o)).records.some(
    (r) =>
      r.kind === BUDGET_KIND && r.data?.key === key && dayOf(r.ts) === today,
  );
  if (seen) return { recorded: false, reason: "already recorded today" };

  const line = `Ship ${i.ship}: the budget shield is used up on the ${i.rank} key (${REFUSAL_CODE}); requests are refused until the limit resets or the First Mate raises it`;
  const { record } = await appendEvent(
    i.root,
    {
      kind: BUDGET_KIND,
      actor: `${i.rank}-${i.ship}`,
      data: {
        ship: i.ship,
        rank: i.rank,
        key,
        state: "blocked",
        line,
        status: "open",
        code: REFUSAL_CODE,
      },
    },
    o,
  );
  const co = log.commanding_officer;
  const inbox = co.rank === "captain" ? i.ship : co.task;
  let messaged: string | undefined;
  if (inbox !== undefined) {
    await sendInbox(i.root, inbox, line, o);
    messaged = inbox;
  }
  const wake = wakeFromRecord(i.root, record);
  if (wake !== undefined) enqueueWake(wakeQueuePaths(getFleetHome(o)), wake);
  return {
    recorded: true,
    record: record.id,
    ...(messaged === undefined ? {} : { messaged }),
    woke: wake !== undefined,
  };
}
