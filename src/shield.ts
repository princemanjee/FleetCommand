// Deflector shields (plan tasks 84 and 108, decision D16): a budget for each Ship that is
// enforced. The limits are set on each Ship's StarFleet Command keys through its budget API (not
// the MCP budget-guard tool, which enforces nothing): the daily, weekly and monthly dollars of the
// Ship's bridge log, split equally across the Ship's rank keys. The service then refuses a request
// over a limit with `budget_exceeded`. On the first refusal for a Ship, `recordBudgetRefusal`
// marks the Ship held for budget in its bridge log (recording the limit reached and when its
// window resets), interrupts the Ship's working agents through herdr-core, appends one
// `budget.exceeded` record, messages the Ship's commanding officer and queues one wake for the
// First Mate. When the limit is raised (`resumeShip` or `applyShields`) or the window resets
// (`resumeShip` or `resumeExpiredShips`), the hold is cleared and each held agent receives one
// message to continue. The keys come from `fleetctl route sync` (src/route-sync.ts). Standard
// library only.
import { agentMissing, agentState } from "./adapters.ts";
import {
  type BridgeLog,
  BridgeLogError,
  BUDGET_WINDOWS,
  type BudgetHold,
  type BudgetWindow,
  readBridgeLog,
  updateBridgeLog,
} from "./bridge-log.ts";
import { loadCharter } from "./charter.ts";
import { LABEL_ROLE, LABEL_SHIP, LABEL_SPACEDOCK } from "./dispatch.ts";
import { getFleetHome, listSpacedocks, repoName } from "./fleet-home.ts";
import { createHcClient, type HcClient, HcError } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import {
  type ConnectOptions,
  connectHc,
  type HcSession,
} from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import { sendInbox } from "./inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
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
/** Ledger record written when a Ship's budget hold is cleared and its agents resumed. */
export const BUDGET_RESUMED_KIND = "budget.resumed";
/** StarFleet Command's budget interface: one entry per API key id. */
export const BUDGET_PATH = "/api/usage/budget";
export const REFUSAL_CODE = "budget_exceeded";

/** Agent roles that belong to a Ship and are paused/resumed with its budget hold. */
const SHIP_AGENT_ROLES = new Set(["commander", "captain", "fighter"]);

export class ShieldError extends Error {}

export interface Limits {
  daily: number;
  weekly: number;
  monthly: number;
}

export interface CoreAccessOptions {
  /** Existing herdr-core client (tests or callers that already hold one). */
  client?: Pick<HcClient, "call">;
  /** Connector to herdr-core; pass `null` to skip touching herdr-core. */
  connect?: ((o?: ConnectOptions) => Promise<HcSession>) | null;
  connectOptions?: ConnectOptions;
  /** Seconds to wait for `terminal.interrupt` to take effect (default 5). */
  interruptTimeoutSec?: number;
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

/** Infer which budget window was reached from refusal text; defaults to `"daily"`. */
export function inferBudgetWindow(text: string): BudgetWindow {
  const lower = text.toLowerCase();
  if (/\bmonthly\b/.test(lower)) return "monthly";
  if (/\bweekly\b/.test(lower)) return "weekly";
  return "daily";
}

/**
 * When the given UTC budget window next resets, as an ISO 8601 UTC timestamp:
 * - `daily`: next UTC midnight
 * - `weekly`: next Monday 00:00:00.000Z UTC
 * - `monthly`: first of the next UTC month at 00:00:00.000Z
 */
export function windowResetAt(
  window: BudgetWindow,
  at: Date = new Date(),
): string {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  const d = at.getUTCDate();
  if (window === "daily")
    return new Date(Date.UTC(y, m, d + 1, 0, 0, 0, 0)).toISOString();
  if (window === "weekly") {
    const days = (8 - at.getUTCDay()) % 7 || 7;
    return new Date(Date.UTC(y, m, d + days, 0, 0, 0, 0)).toISOString();
  }
  return new Date(Date.UTC(y, m + 1, 1, 0, 0, 0, 0)).toISOString();
}

function spacedockNameOf(
  root: string,
  o: { platform?: Platform; home?: string } = {},
): string {
  const platform = o.platform ?? (process.platform as Platform);
  try {
    const { charter } = loadCharter(root, { platform, home: o.home });
    if (charter.name !== undefined && charter.name !== "") return charter.name;
  } catch {
    // fall back to the repository's folder name
  }
  return repoName(root, platform);
}

/** Live agent terminals (Commanders, Captain, Fighters) belonging to a Ship. */
export async function listShipAgents(
  client: Pick<HcClient, "call">,
  ship: string,
  spacedock?: string,
): Promise<Terminal[]> {
  const labels: Record<string, string> = {
    [LABEL_SHIP]: ship,
    ...(spacedock === undefined ? {} : { [LABEL_SPACEDOCK]: spacedock }),
  };
  const { terminals } = await client.call("terminal.list", { labels });
  return terminals.filter((t) => {
    // Text typed into a terminal left with only a shell would run there (task P30.SS1.SH1.T30).
    if (t.state === "finished" || agentMissing(t)) return false;
    const role = t.labels?.[LABEL_ROLE];
    if (role === undefined || !SHIP_AGENT_ROLES.has(role)) return false;
    if (t.labels?.[LABEL_SHIP] !== ship) return false;
    if (spacedock !== undefined && t.labels?.[LABEL_SPACEDOCK] !== spacedock)
      return false;
    return true;
  });
}

async function withOptionalCore<T>(
  o: CoreAccessOptions,
  fn: (client: Pick<HcClient, "call">) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
  if (o.client !== undefined) return { ok: true, value: await fn(o.client) };
  if (o.connect === null) return { ok: false, reason: "core disabled" };
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)({
      timeoutMs: 15_000,
      ...o.connectOptions,
    });
    const client = createHcClient(session);
    await client.hello();
    return { ok: true, value: await fn(client) };
  } catch (e) {
    if (
      e instanceof HcError &&
      (e as { kind?: string }).kind === "core_not_running"
    )
      return { ok: false, reason: "herdr-core is not running" };
    return {
      ok: false,
      reason: e instanceof Error ? e.message : String(e),
    };
  } finally {
    session?.close();
  }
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
  /** Ships whose budget hold was automatically cleared because their limit was raised or reset. */
  resumed: string[];
}

export interface ShieldOptions extends SecretOptions, CoreAccessOptions {
  root?: string;
  url?: string;
  sector?: string;
  /** When set, apply limits only to this Ship. */
  ship?: string;
  dryRun?: boolean;
  fetch?: typeof fetch;
  now?: Date;
  /** Internal: skip auto-resuming held Ships (used when called from `resumeShip`). */
  skipResume?: boolean;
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

function holdCanResume(
  hold: BudgetHold,
  limits: Limits | undefined,
  now: Date,
):
  | { ok: false }
  | {
      ok: true;
      reason: "limit_raised" | "window_reset";
      newLimitUsd?: number;
    } {
  const current = limits?.[hold.limit];
  if (
    current !== undefined &&
    (hold.limit_usd === undefined || current > hold.limit_usd)
  )
    return { ok: true, reason: "limit_raised", newLimitUsd: current };
  if (Date.parse(hold.resets_at) <= now.getTime())
    return { ok: true, reason: "window_reset", newLimitUsd: current };
  return { ok: false };
}

/**
 * Set the budget limits on the keys of every launched Ship that has a budget shield, and record
 * the shield in each bridge log. If a held Ship's limit was raised above its reached limit (or its
 * window has reset), the Ship is resumed automatically. A second run, or `dryRun`, changes nothing.
 */
export async function applyShields(
  o: ShieldOptions = {},
): Promise<ShieldResult> {
  const root = o.root ?? ".";
  const { charter } = loadCharter(root);
  const target = resolveTarget(o);
  const f = o.fetch ?? fetch;
  const ranks = SYNC_RANKS.filter((r) => charter.routes[r] !== undefined);
  const result: ShieldResult = {
    changes: [],
    problems: [],
    applied: false,
    resumed: [],
  };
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
  const { ships } = listShips(root, o);
  const now = o.now ?? new Date();
  for (const ship of ships) {
    if (o.ship !== undefined && ship.sprint !== o.ship) continue;
    const log = readBridgeLog(root, ship.sprint, o);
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
    if (changed && doApply) {
      try {
        updateBridgeLog(root, ship.sprint, o, (cur) => {
          if (cur.budget === undefined) return { write: false, result: null };
          cur.budget = { ...cur.budget, shielded_at: now.toISOString() };
          return { write: true, result: null };
        });
      } catch (e) {
        if (e instanceof BridgeLogError) result.problems.push(e.message);
        else throw e;
      }
    }
    if (
      doApply &&
      o.skipResume !== true &&
      log.hold?.reason === "budget" &&
      holdCanResume(log.hold, total, now).ok
    ) {
      const resumed = await resumeShip(
        { root, ship: ship.sprint, skipShieldSync: true },
        o,
      );
      if (resumed.resumed) result.resumed.push(ship.sprint);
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
  /** Which limit window was reached; inferred from `text` (default `"daily"`) when omitted. */
  limit?: BudgetWindow;
}

export interface RefusalOptions extends SecretOptions, CoreAccessOptions {
  now?: Date;
}

export interface RefusalResult {
  /** False when the text is no budget refusal, or the Ship is already held / key recorded today. */
  recorded: boolean;
  /** True when the Ship is now (or already was) held for budget. */
  held?: boolean;
  hold?: BudgetHold;
  /** Working agent terminal addresses that were interrupted through herdr-core. */
  interrupted?: string[];
  record?: string;
  messaged?: string;
  woke?: boolean;
  reason?: string;
}

const dayOf = (iso: string): string => iso.slice(0, 10);

/**
 * Turn the first `budget_exceeded` failure for a Ship into:
 * 1. A budget hold in the Ship's bridge log (naming the limit reached and when its window resets),
 * 2. Interrupting all working agents of that Ship through herdr-core so they stop asking,
 * 3. One ledger record (`budget.exceeded`), one inbox message to the Ship's commanding officer,
 *    and one wake for the First Mate.
 * While the Ship is already held (or a key was already recorded today without a subsequent resume),
 * retries add no record, no interrupt and no second wake.
 */
export async function recordBudgetRefusal(
  i: RefusalInput,
  o: RefusalOptions = {},
): Promise<RefusalResult> {
  if (!isBudgetRefusal(i.text))
    return { recorded: false, reason: "not a budget refusal" };
  if (!(SYNC_RANKS as readonly string[]).includes(i.rank))
    throw new ShieldError(`unknown rank ${i.rank}`);
  if (
    i.limit !== undefined &&
    !(BUDGET_WINDOWS as readonly string[]).includes(i.limit)
  )
    throw new ShieldError(
      `unknown limit window "${i.limit}" (expected ${BUDGET_WINDOWS.join(", ")})`,
    );

  const now = o.now ?? new Date();
  const nowIso = now.toISOString();
  const limit = i.limit ?? inferBudgetWindow(i.text);
  const key = keyName(i.ship, i.rank);
  const today = dayOf(nowIso);

  // Atomically check whether the Ship is already held and place the hold under its bridge-log lock,
  // so two Commanders hitting `budget_exceeded` at the same instant produce only one hold and wake.
  type HoldOutcome =
    | { kind: "already_held"; hold: BudgetHold; log: BridgeLog }
    | { kind: "already_recorded"; log: BridgeLog }
    | { kind: "held"; hold: BudgetHold; log: BridgeLog };
  const locked = updateBridgeLog<HoldOutcome>(i.root, i.ship, o, (log) => {
    if (log.hold?.reason === "budget")
      return {
        write: false,
        result: { kind: "already_held" as const, hold: log.hold, log },
      };
    const records = readLedger(ledgerPath(i.root, o)).records;
    let lastResumedTs = "";
    for (const r of records) {
      if (r.kind === BUDGET_RESUMED_KIND && r.data?.ship === i.ship)
        lastResumedTs = r.ts;
    }
    const seen = records.some(
      (r) =>
        r.kind === BUDGET_KIND &&
        r.data?.key === key &&
        dayOf(r.ts) === today &&
        r.ts > lastResumedTs,
    );
    if (seen)
      return {
        write: false,
        result: { kind: "already_recorded" as const, log },
      };

    const limits = shipLimits(log);
    const limitUsd = limits?.[limit];
    const hold: BudgetHold = {
      reason: "budget",
      limit,
      ...(limitUsd === undefined ? {} : { limit_usd: limitUsd }),
      rank: i.rank,
      key,
      held_at: nowIso,
      resets_at: windowResetAt(limit, now),
      held_agents: [],
    };
    log.hold = hold;
    return { write: true, result: { kind: "held" as const, hold, log } };
  });

  if (!locked.found) throw new ShieldError(`Ship ${i.ship} is not launched`);
  if (locked.result.kind === "already_held") {
    // Still interrupt any straggler agent that became working right after the hold was set,
    // without appending a second record or wake.
    let existingHold = locked.result.hold;
    const spacedock = spacedockNameOf(i.root, o);
    const interrupted: string[] = [];
    const extraAgents: string[] = [];
    await withOptionalCore(o, async (client) => {
      const agents = await listShipAgents(client, i.ship, spacedock);
      const ops = createTerminalOps(client);
      const working = agents.filter((t) => agentState(t) === "working");
      await Promise.all(
        working.map(async (t) => {
          extraAgents.push(t.address);
          try {
            await ops.interrupt(t.address, o.interruptTimeoutSec ?? 5);
            interrupted.push(t.address);
          } catch {
            // terminal may have just finished
          }
        }),
      );
    });
    if (extraAgents.length > 0) {
      updateBridgeLog(i.root, i.ship, o, (cur) => {
        if (cur.hold?.held_at !== existingHold.held_at)
          return { write: false, result: null };
        const merged = [...new Set([...cur.hold.held_agents, ...extraAgents])];
        if (merged.length === cur.hold.held_agents.length)
          return { write: false, result: null };
        cur.hold = { ...cur.hold, held_agents: merged };
        existingHold = cur.hold;
        return { write: true, result: null };
      });
    }
    return {
      recorded: false,
      held: true,
      hold: existingHold,
      ...(interrupted.length > 0 ? { interrupted } : {}),
      reason: "Ship is already held for budget",
    };
  }
  if (locked.result.kind === "already_recorded")
    return { recorded: false, reason: "already recorded today" };

  const { log } = locked.result;
  let hold: BudgetHold = locked.result.hold;

  // Remember all live agents of this Ship, so resume can send each one a single message to
  // continue, then interrupt the working ones through herdr-core. The agents are written to the
  // hold before any is interrupted: an idle agent under a hold is then always a held agent, never
  // one the hold has yet to name (a race seen under load in the Linux containers, P2.SS1.SH1.T53),
  // and a run that dies mid-interrupt still leaves resume the list.
  const spacedock = spacedockNameOf(i.root, o);
  const interrupted: string[] = [];
  await withOptionalCore(o, async (client) => {
    const agents = await listShipAgents(client, i.ship, spacedock);
    const heldAgents = agents.map((t) => t.address);
    if (heldAgents.length > 0)
      updateBridgeLog(i.root, i.ship, o, (cur) => {
        if (cur.hold?.held_at !== hold.held_at)
          return { write: false, result: null };
        const merged = [...new Set([...cur.hold.held_agents, ...heldAgents])];
        cur.hold = { ...cur.hold, held_agents: merged };
        hold = cur.hold;
        return { write: true, result: null };
      });
    const ops = createTerminalOps(client);
    const working = agents.filter((t) => agentState(t) === "working");
    await Promise.all(
      working.map(async (t) => {
        try {
          await ops.interrupt(t.address, o.interruptTimeoutSec ?? 5);
          interrupted.push(t.address);
        } catch {
          // terminal may have finished just before the interrupt
        }
      }),
    );
  });

  const amount = hold.limit_usd === undefined ? "" : ` ($${hold.limit_usd})`;
  const line = `Ship ${i.ship}: held for budget (${hold.limit} limit${amount} reached on the ${i.rank} key, ${REFUSAL_CODE}); resets ${hold.resets_at}; agents paused until the limit is raised or resets`;
  const { record } = await appendEvent(
    i.root,
    {
      kind: BUDGET_KIND,
      actor: `${i.rank}-${i.ship}`,
      data: {
        ship: i.ship,
        rank: i.rank,
        key,
        limit: hold.limit,
        ...(hold.limit_usd === undefined ? {} : { limit_usd: hold.limit_usd }),
        resets_at: hold.resets_at,
        held_agents: hold.held_agents,
        interrupted,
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
    held: true,
    hold,
    interrupted,
    record: record.id,
    ...(messaged === undefined ? {} : { messaged }),
    woke: wake !== undefined,
  };
}

export interface BudgetPatch {
  shield_usd?: number;
  daily_usd?: number;
  weekly_usd?: number;
  monthly_usd?: number;
}

export interface ResumeInput {
  root: string;
  ship: string;
  /** Optional raised budget limits to write to the bridge log and sync to StarFleet Command. */
  budget?: BudgetPatch;
  /** Allow clearing the hold even when the limit was not raised and the window has not reset. */
  force?: boolean;
  /** Skip syncing raised limits to StarFleet Command (used when already synced). */
  skipShieldSync?: boolean;
}

export interface ResumeOptions extends SecretOptions, CoreAccessOptions {
  url?: string;
  sector?: string;
  fetch?: typeof fetch;
  now?: Date;
}

export interface ResumeResult {
  resumed: boolean;
  ship: string;
  reason: "limit_raised" | "window_reset" | "forced" | "not_held";
  limit?: BudgetWindow;
  previousLimitUsd?: number;
  newLimitUsd?: number;
  /** Held live agent terminal addresses that received the one resume message. */
  resumedAgents: string[];
  record?: string;
  warnings: string[];
}

function validatePositive(name: string, v: number | undefined): void {
  if (v !== undefined && (!Number.isFinite(v) || v <= 0))
    throw new ShieldError(`${name} must be a number of dollars above 0`);
}

function hasPatch(p: BudgetPatch | undefined): boolean {
  return (
    p !== undefined &&
    (p.shield_usd !== undefined ||
      p.daily_usd !== undefined ||
      p.weekly_usd !== undefined ||
      p.monthly_usd !== undefined)
  );
}

/**
 * Resume a Ship held for budget once its limit has been raised or its window has reset (or with
 * `force`): updates any new budget limits in the bridge log and StarFleet Command, clears the hold,
 * records `budget.resumed`, and sends each held live agent one message to continue.
 */
export async function resumeShip(
  i: ResumeInput,
  o: ResumeOptions = {},
): Promise<ResumeResult> {
  const warnings: string[] = [];
  if (i.budget !== undefined) {
    validatePositive("shield_usd", i.budget.shield_usd);
    validatePositive("daily_usd", i.budget.daily_usd);
    validatePositive("weekly_usd", i.budget.weekly_usd);
    validatePositive("monthly_usd", i.budget.monthly_usd);
  }
  const existing = readBridgeLog(i.root, i.ship, o);
  if (existing === undefined)
    throw new ShieldError(`Ship ${i.ship} is not launched`);

  // Step 1: apply any raised limits to the bridge log, then push them to StarFleet Command before
  // waking agents so their very next request is accepted.
  if (hasPatch(i.budget)) {
    const patch = i.budget as BudgetPatch;
    updateBridgeLog(i.root, i.ship, o, (log) => {
      const cur = log.budget;
      const baseShield =
        patch.shield_usd ??
        cur?.shield_usd ??
        patch.daily_usd ??
        patch.weekly_usd ??
        patch.monthly_usd;
      if (baseShield === undefined) return { write: false, result: null };
      const next: NonNullable<BridgeLog["budget"]> = {
        ...(cur ?? { shield_usd: baseShield }),
        shield_usd: patch.shield_usd ?? cur?.shield_usd ?? baseShield,
        ...(patch.daily_usd === undefined
          ? {}
          : { daily_usd: patch.daily_usd }),
        ...(patch.weekly_usd === undefined
          ? {}
          : { weekly_usd: patch.weekly_usd }),
        ...(patch.monthly_usd === undefined
          ? {}
          : { monthly_usd: patch.monthly_usd }),
      };
      // If `--budget` raised `shield_usd` above the held period's explicit limit, bump that period too.
      if (patch.shield_usd !== undefined && log.hold?.reason === "budget") {
        const key = `${log.hold.limit}_usd` as
          | "daily_usd"
          | "weekly_usd"
          | "monthly_usd";
        if (
          patch[key] === undefined &&
          next[key] !== undefined &&
          (next[key] as number) < patch.shield_usd
        )
          next[key] = patch.shield_usd;
      }
      log.budget = next;
      return { write: true, result: null };
    });

    if (i.skipShieldSync !== true) {
      try {
        const synced = await applyShields({
          ...o,
          root: i.root,
          ship: i.ship,
          skipResume: true,
        });
        for (const p of synced.problems) {
          if (o.url !== undefined) throw new ShieldError(p);
          warnings.push(`shield sync: ${p}`);
        }
      } catch (e) {
        if (o.url !== undefined) throw e;
        warnings.push(
          `shield sync skipped: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  // Step 2: atomically check eligibility and clear the hold under the bridge-log lock so two
  // concurrent resumes never send duplicate continuation messages.
  const now = o.now ?? new Date();
  type ClearOutcome =
    | { kind: "not_held" }
    | { kind: "ineligible"; hold: BudgetHold }
    | {
        kind: "resumed";
        previousHold: BudgetHold;
        reason: "limit_raised" | "window_reset" | "forced";
        newLimitUsd?: number;
      };
  const cleared = updateBridgeLog<ClearOutcome>(i.root, i.ship, o, (log) => {
    const hold = log.hold;
    if (hold?.reason !== "budget")
      return { write: false, result: { kind: "not_held" as const } };
    const limits = shipLimits(log);
    const check = holdCanResume(hold, limits, now);
    if (!check.ok && i.force !== true)
      return {
        write: false,
        result: { kind: "ineligible" as const, hold },
      };
    const reason: "limit_raised" | "window_reset" | "forced" = check.ok
      ? check.reason
      : "forced";
    const newLimitUsd = check.ok ? check.newLimitUsd : limits?.[hold.limit];
    delete log.hold;
    return {
      write: true,
      result: {
        kind: "resumed" as const,
        previousHold: hold,
        reason,
        newLimitUsd,
      },
    };
  });

  if (!cleared.found) throw new ShieldError(`Ship ${i.ship} is not launched`);
  if (cleared.result.kind === "not_held")
    return {
      resumed: false,
      ship: i.ship,
      reason: "not_held",
      resumedAgents: [],
      warnings,
    };
  if (cleared.result.kind === "ineligible") {
    const h = cleared.result.hold;
    const amt = h.limit_usd === undefined ? "" : ` ($${h.limit_usd})`;
    throw new ShieldError(
      `Ship ${i.ship} is still held for budget (${h.limit} limit${amt} reached; resets ${h.resets_at}); raise the ${h.limit} limit, wait for reset, or pass --force`,
    );
  }

  const { previousHold, reason, newLimitUsd } = cleared.result;
  const message =
    reason === "limit_raised"
      ? `Ship ${i.ship}: budget hold cleared (${previousHold.limit} limit raised to $${newLimitUsd}); continue your task.`
      : reason === "window_reset"
        ? `Ship ${i.ship}: budget hold cleared (${previousHold.limit} limit window reset); continue your task.`
        : `Ship ${i.ship}: budget hold cleared; continue your task.`;

  // Step 3: send each held live agent one message to continue.
  const spacedock = spacedockNameOf(i.root, o);
  const resumedAgents: string[] = [];
  const core = await withOptionalCore(o, async (client) => {
    const shipAgents = await listShipAgents(client, i.ship, spacedock);
    const targets = new Map<string, Terminal>();
    for (const t of shipAgents) targets.set(t.address, t);
    if (previousHold.held_agents.length > 0) {
      const missing = previousHold.held_agents.filter((a) => !targets.has(a));
      if (missing.length > 0) {
        const { terminals } = await client.call("terminal.list", {});
        for (const t of terminals) {
          if (
            t.state !== "finished" &&
            !agentMissing(t) &&
            missing.includes(t.address)
          )
            targets.set(t.address, t);
        }
      }
    }
    const ops = createTerminalOps(client);
    for (const [address, t] of targets) {
      try {
        await ops.send(
          address,
          message,
          agentState(t) === "blocked" ? { force: true } : {},
        );
        resumedAgents.push(address);
      } catch (e) {
        warnings.push(
          `could not resume ${address}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  });
  if (!core.ok && previousHold.held_agents.length > 0)
    warnings.push(`held agents were not messaged: ${core.reason}`);

  const { record } = await appendEvent(
    i.root,
    {
      kind: BUDGET_RESUMED_KIND,
      actor: "fleetctl",
      data: {
        ship: i.ship,
        reason,
        limit: previousHold.limit,
        ...(previousHold.limit_usd === undefined
          ? {}
          : { previous_limit_usd: previousHold.limit_usd }),
        ...(newLimitUsd === undefined ? {} : { new_limit_usd: newLimitUsd }),
        resets_at: previousHold.resets_at,
        resumed_agents: resumedAgents,
        line: message,
      },
    },
    o,
  );

  return {
    resumed: true,
    ship: i.ship,
    reason,
    limit: previousHold.limit,
    previousLimitUsd: previousHold.limit_usd,
    newLimitUsd,
    resumedAgents,
    record: record.id,
    warnings,
  };
}

export interface ExpiredScanOptions extends ResumeOptions {
  /** Limit the scan to one repository; defaults to every registered spacedock. */
  root?: string;
}

/**
 * Resume every held Ship whose budget window has reset (`resets_at <= now`). Called periodically
 * by the watcher (with no model) and available directly for tests.
 */
export async function resumeExpiredShips(
  o: ExpiredScanOptions = {},
): Promise<ResumeResult[]> {
  const now = o.now ?? new Date();
  const roots =
    o.root !== undefined
      ? [o.root]
      : listSpacedocks({ fleetHome: o.fleetHome, home: o.home })
          .filter((s) => s.exists)
          .map((s) => s.path);
  const out: ResumeResult[] = [];
  for (const root of roots) {
    let ships: ReturnType<typeof listShips>["ships"];
    try {
      ({ ships } = listShips(root, o));
    } catch {
      continue;
    }
    for (const s of ships) {
      if (
        s.hold?.reason === "budget" &&
        Date.parse(s.hold.resets_at) <= now.getTime()
      ) {
        const r = await resumeShip(
          { root, ship: s.sprint, skipShieldSync: true },
          { ...o, now },
        );
        if (r.resumed) out.push(r);
      }
    }
  }
  return out;
}
