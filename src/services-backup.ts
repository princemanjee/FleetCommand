// Majority-voted backup takeover, monotonic lease fencing, and hand-back state machine (task P27.SS1.SH2.T2).
//
// Core safety rules:
// - A service with no backup (`backup: null`) is untouched: no election, no lease, no warning.
// - Only a strict majority (`Math.floor(N / 2) + 1`) can confirm a holder or grant a takeover term.
// - With only 2 machines there is no majority that survives one failure: say "a takeover needs a third machine".
// - Leases use a monotonic clock (`performance.now()` by default, never wall-clock). The holder stops before its lease
//   ends (`leaseMs - guardMs`), a voter grants nobody else before its last confirmed lease has surely ended, and the
//   backup starts to serve only after that.
// - Higher `term` always wins when two copies of `active` meet (tie broken deterministically by `holder`).
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

export interface ActiveRecord {
  /** The fleet machine name currently in charge. */
  holder: string;
  /** Strictly increasing term number; higher always wins. */
  term: number;
  /** Wall-clock display timestamp only (never used for ordering). */
  since_ms: number;
  /** Plain-language reason shown on the Services page. */
  reason: string;
}

export interface VoterState {
  term: number;
  votedFor: string | null;
  leaseHolder: string | null;
  /** Monotonic timestamp (ms) until which the last confirmed lease may still be active. */
  leaseUntilMonoMs: number;
  leaseDurationMs: number;
  /** Process boot marker: monotonic clocks reset on restart, so a mismatch waits out leaseDurationMs. */
  bootId: string;
}

export interface VoteRequest {
  candidate: string;
  term: number;
  /** The voter's own independent probe of the current holder (never trust the requester alone). */
  holderAlive: boolean;
  /** The current holder this vote would replace, if known. */
  currentHolder?: string | null;
}

export interface VoteDecision {
  grant: boolean;
  why: string;
  nextState: VoterState;
}

export interface LeaseCheck {
  holderConfirmedMonoMs: number | null;
  nowMonoMs: number;
  leaseMs: number;
  guardMs?: number;
}

export interface TakeoverCheck {
  backup: string | null | undefined;
  voterCount: number;
  votesGranted: number;
  nowMonoMs: number;
  /** Earliest monotonic time after which the previous holder's lease has surely ended. */
  leaseEndsMonoMs: number;
}

export interface HandBackCheck {
  primary: string;
  backup: string;
  syncedSeq: number;
  finalSeq: number;
  confirmations: number;
  voterCount: number;
}

export interface ActiveSummary {
  holder: string | null;
  role: "primary" | "backup" | null;
  term: number;
  reason: string;
  notice: string | null;
}

export const DEFAULT_LEASE_MS = 15_000;
export const DEFAULT_LEASE_GUARD_MS = 3_000;
/** Unique per process so persisted monotonic timestamps are never trusted across restarts. */
export const PROCESS_BOOT_ID = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export const emptyVoterState = (
  leaseDurationMs: number = DEFAULT_LEASE_MS,
  bootId: string = PROCESS_BOOT_ID,
): VoterState => ({
  term: 0,
  votedFor: null,
  leaseHolder: null,
  leaseUntilMonoMs: 0,
  leaseDurationMs,
  bootId,
});

/** Strict majority required for N voters (e.g. 2 of 3). */
export function quorumFor(voterCount: number): number {
  return Math.floor(Math.max(0, voterCount) / 2) + 1;
}

/** Notice shown when a service has a backup but only two machines can vote. */
export function twoMachineNotice(voterCount: number): string | null {
  return voterCount === 2 ? "a takeover needs a third machine" : null;
}

/** Compare two active records: higher term wins; ties break deterministically by holder name. */
export function mergeActive(
  a: ActiveRecord | undefined,
  b: ActiveRecord | undefined,
): ActiveRecord | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.term !== b.term) return a.term > b.term ? a : b;
  if (a.holder !== b.holder) return a.holder > b.holder ? a : b;
  return a;
}

/**
 * Whether the current holder is still allowed to serve. Uses a monotonic clock and stops BEFORE the lease ends
 * (leaving `guardMs` margin so a slow or paused holder yields before any voter can confirm a successor).
 */
export function isLeaseValid(c: LeaseCheck): boolean {
  if (c.holderConfirmedMonoMs === null) return false;
  const guard = c.guardMs ?? DEFAULT_LEASE_GUARD_MS;
  const usable = Math.max(0, c.leaseMs - guard);
  const elapsed = c.nowMonoMs - c.holderConfirmedMonoMs;
  if (elapsed < 0) return false;
  return elapsed < usable;
}

/**
 * Remaining ms a holder may safely serve before it must step down; 0 means stop now.
 */
export function leaseRemainingMs(c: LeaseCheck): number {
  if (c.holderConfirmedMonoMs === null) return 0;
  const guard = c.guardMs ?? DEFAULT_LEASE_GUARD_MS;
  const usable = Math.max(0, c.leaseMs - guard);
  const elapsed = c.nowMonoMs - c.holderConfirmedMonoMs;
  if (elapsed < 0) return 0;
  return Math.max(0, usable - elapsed);
}

/**
 * Record a voter confirming the current holder's lease for `term`. Never extends a stale term.
 */
export function confirmLease(
  state: VoterState,
  holder: string,
  term: number,
  nowMonoMs: number,
  leaseMs: number = state.leaseDurationMs || DEFAULT_LEASE_MS,
): { confirmed: boolean; why: string; nextState: VoterState } {
  if (term < state.term) {
    return {
      confirmed: false,
      why: `term ${term} is lower than known term ${state.term}`,
      nextState: state,
    };
  }
  if (
    state.leaseHolder !== null &&
    state.leaseHolder !== holder &&
    nowMonoMs < state.leaseUntilMonoMs
  ) {
    return {
      confirmed: false,
      why: `lease for ${state.leaseHolder} has not ended yet (${Math.ceil(state.leaseUntilMonoMs - nowMonoMs)} ms left)`,
      nextState: state,
    };
  }
  return {
    confirmed: true,
    why: `confirmed ${holder} for term ${term}`,
    nextState: {
      ...state,
      term,
      votedFor: holder,
      leaseHolder: holder,
      leaseUntilMonoMs: nowMonoMs + leaseMs,
      leaseDurationMs: leaseMs,
    },
  };
}

/**
 * Decide whether this voter grants a vote for `req.candidate` in `req.term`.
 * Enforces: independent holder check, term monotonicity, single vote per term, and full lease expiry.
 */
export function decideVote(
  state: VoterState,
  req: VoteRequest,
  nowMonoMs: number,
  leaseMs: number = state.leaseDurationMs || DEFAULT_LEASE_MS,
): VoteDecision {
  if (req.holderAlive) {
    return {
      grant: false,
      why: `current holder${req.currentHolder ? ` (${req.currentHolder})` : ""} still answers`,
      nextState: state,
    };
  }
  if (req.term < state.term) {
    return {
      grant: false,
      why: `term ${req.term} is lower than known term ${state.term}`,
      nextState: state,
    };
  }
  if (
    req.term === state.term &&
    state.votedFor &&
    state.votedFor !== req.candidate
  ) {
    return {
      grant: false,
      why: `already voted for ${state.votedFor} in term ${req.term}`,
      nextState: state,
    };
  }
  if (
    state.leaseHolder !== null &&
    state.leaseHolder !== req.candidate &&
    nowMonoMs < state.leaseUntilMonoMs
  ) {
    const left = Math.ceil(state.leaseUntilMonoMs - nowMonoMs);
    return {
      grant: false,
      why: `previous lease for ${state.leaseHolder} has not ended yet (${left} ms left)`,
      nextState: state,
    };
  }
  return {
    grant: true,
    why: `granted term ${req.term} to ${req.candidate}`,
    nextState: {
      ...state,
      term: req.term,
      votedFor: req.candidate,
      leaseHolder: req.candidate,
      leaseUntilMonoMs: nowMonoMs + leaseMs,
      leaseDurationMs: leaseMs,
    },
  };
}

/** Whether a candidate holds enough votes AND the previous lease has ended. */
export function canTakeOver(c: TakeoverCheck): { ok: boolean; why: string } {
  if (!c.backup) {
    return { ok: false, why: "no backup configured" };
  }
  const notice = twoMachineNotice(c.voterCount);
  if (notice) return { ok: false, why: notice };
  const need = quorumFor(c.voterCount);
  if (c.votesGranted < need) {
    return {
      ok: false,
      why: `only ${c.votesGranted} of ${c.voterCount} machines agreed (need ${need} to take over)`,
    };
  }
  if (c.nowMonoMs < c.leaseEndsMonoMs) {
    return {
      ok: false,
      why: `waiting ${Math.ceil(c.leaseEndsMonoMs - c.nowMonoMs)} ms for the previous lease to end`,
    };
  }
  return {
    ok: true,
    why: `${c.votesGranted} of ${c.voterCount} agreed and the previous lease ended`,
  };
}

/** Whether the primary has caught up completely and may take control back from the backup. */
export function canHandBack(c: HandBackCheck): { ok: boolean; why: string } {
  if (c.syncedSeq < c.finalSeq) {
    return {
      ok: false,
      why: `${c.primary} is behind ${c.backup} (${c.syncedSeq} of ${c.finalSeq})`,
    };
  }
  const need = quorumFor(c.voterCount);
  if (c.confirmations < need) {
    return {
      ok: false,
      why: `only ${c.confirmations} of ${c.voterCount} confirmed hand-back (need ${need})`,
    };
  }
  return {
    ok: true,
    why: `${c.primary} synced through ${c.finalSeq} and ${c.confirmations} of ${c.voterCount} agreed`,
  };
}

/**
 * Summary shown on the Services page and CLI. Returns null for services with no backup so they stay unchanged with
 * no warning.
 */
export function activeSummary(
  def: {
    primary?: string | null;
    host?: string;
    backup?: string | null;
    active?: ActiveRecord;
  },
  voterCount?: number,
): ActiveSummary | null {
  if (!def.backup) return null;
  const primary = def.primary ?? def.host ?? null;
  const holder = def.active?.holder ?? primary;
  const role: "primary" | "backup" | null =
    holder === null
      ? null
      : holder === primary
        ? "primary"
        : holder === def.backup
          ? "backup"
          : null;
  const notice = voterCount !== undefined ? twoMachineNotice(voterCount) : null;
  return {
    holder,
    role,
    term: def.active?.term ?? 0,
    reason:
      def.active?.reason ??
      (holder ? `${holder} (primary) in charge` : "not set up yet"),
    notice,
  };
}

// ------------------------------------------------------------ voter state persistence

export function voterStatePath(fleetHome: string, service: string): string {
  const safe = service.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(fleetHome, "services", "backup", `${safe}.json`);
}

/**
 * Read persisted voter state. If the process restarted (`bootId` differs), monotonic timestamps from the old process
 * are meaningless, so conservatively wait out a full `leaseDurationMs` from `nowMonoMs`.
 */
export function readVoterState(
  fleetHome: string,
  service: string,
  nowMonoMs: number = performance.now(),
  bootId: string = PROCESS_BOOT_ID,
): VoterState {
  const p = voterStatePath(fleetHome, service);
  if (!existsSync(p)) return emptyVoterState(DEFAULT_LEASE_MS, bootId);
  try {
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<VoterState>;
    const leaseDurationMs =
      typeof raw.leaseDurationMs === "number" && raw.leaseDurationMs > 0
        ? raw.leaseDurationMs
        : DEFAULT_LEASE_MS;
    const sameBoot = raw.bootId === bootId;
    return {
      term: typeof raw.term === "number" ? raw.term : 0,
      votedFor: typeof raw.votedFor === "string" ? raw.votedFor : null,
      leaseHolder: typeof raw.leaseHolder === "string" ? raw.leaseHolder : null,
      leaseUntilMonoMs: sameBoot
        ? Number(raw.leaseUntilMonoMs ?? 0)
        : raw.leaseHolder
          ? nowMonoMs + leaseDurationMs
          : 0,
      leaseDurationMs,
      bootId,
    };
  } catch {
    return emptyVoterState(DEFAULT_LEASE_MS, bootId);
  }
}

export function writeVoterState(
  fleetHome: string,
  service: string,
  state: VoterState,
): void {
  const p = voterStatePath(fleetHome, service);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, p);
}

// ------------------------------------------------------------ failover & hand-back runners

export interface FailoverOptions {
  primary: string;
  backup: string;
  voters: string[];
  currentTerm: number;
  askVote: (
    voter: string,
    term: number,
  ) => Promise<{ grant: boolean; why: string }>;
  startBackup: (term: number) => Promise<void>;
  /** Monotonic time when the previous holder's lease surely ends. */
  leaseEndsMonoMs: number;
  monoMs?: () => number;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface FailoverResult {
  ok: boolean;
  why: string;
  active?: ActiveRecord;
  votes: { voter: string; grant: boolean; why: string }[];
}

/**
 * Try to promote `backup` to active by gathering a strict majority of votes and waiting until the old holder's lease
 * has surely ended before starting the backup.
 */
export async function runFailover(
  opts: FailoverOptions,
): Promise<FailoverResult> {
  const mono = opts.monoMs ?? (() => performance.now());
  const now = opts.nowMs ?? (() => Date.now());
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const notice = twoMachineNotice(opts.voters.length);
  if (notice) return { ok: false, why: notice, votes: [] };

  const nextTerm = opts.currentTerm + 1;
  const votes = await Promise.all(
    opts.voters.map(async (voter) => {
      try {
        const res = await opts.askVote(voter, nextTerm);
        return { voter, grant: res.grant, why: res.why };
      } catch (e) {
        return {
          voter,
          grant: false,
          why: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );

  const granted = votes.filter((v) => v.grant).length;
  const pre = canTakeOver({
    backup: opts.backup,
    voterCount: opts.voters.length,
    votesGranted: granted,
    nowMonoMs: opts.leaseEndsMonoMs,
    leaseEndsMonoMs: opts.leaseEndsMonoMs,
  });
  if (!pre.ok) return { ok: false, why: pre.why, votes };

  const wait = opts.leaseEndsMonoMs - mono();
  if (wait > 0) await sleep(wait);

  const ready = canTakeOver({
    backup: opts.backup,
    voterCount: opts.voters.length,
    votesGranted: granted,
    nowMonoMs: mono(),
    leaseEndsMonoMs: opts.leaseEndsMonoMs,
  });
  if (!ready.ok) return { ok: false, why: ready.why, votes };

  try {
    await opts.startBackup(nextTerm);
  } catch (e) {
    return {
      ok: false,
      why: `could not start backup ${opts.backup}: ${e instanceof Error ? e.message : String(e)}`,
      votes,
    };
  }

  const reason = `${opts.primary} stopped answering; ${granted} of ${opts.voters.length} agreed`;
  return {
    ok: true,
    why: reason,
    active: {
      holder: opts.backup,
      term: nextTerm,
      since_ms: now(),
      reason,
    },
    votes,
  };
}

export interface HandBackOptions {
  primary: string;
  backup: string;
  voters: string[];
  currentTerm: number;
  /** Copy the backup's current state into the primary; returns the primary's synced watermark. */
  catchUp: () => Promise<number>;
  /** Pause writes on backup and copy delta after `watermark`; returns final watermark and primary's confirmed seq. */
  quiesceAndDelta: (
    watermark: number,
  ) => Promise<{ finalSeq: number; syncedSeq: number }>;
  /** Resume the backup if hand-back fails after quiesce. */
  resumeBackup?: () => Promise<void>;
  /** Step down the backup (keep its running copy ready in standby). */
  stepDownBackup: () => Promise<void>;
  /** Promote the primary with the new term. */
  promotePrimary: (term: number) => Promise<void>;
  /** How many voters confirmed the hand-back. */
  confirmations: number;
  nowMs?: () => number;
}

export interface HandBackResult {
  ok: boolean;
  why: string;
  active?: ActiveRecord;
}

/**
 * Sync changes from `backup` back to `primary`, verify the final watermark, step down the backup, and only then
 * promote the primary to `currentTerm + 1`. If any step fails, the backup stays in charge.
 */
export async function runHandBack(
  opts: HandBackOptions,
): Promise<HandBackResult> {
  const now = opts.nowMs ?? (() => Date.now());
  let watermark = 0;
  try {
    watermark = await opts.catchUp();
  } catch (e) {
    return {
      ok: false,
      why: `sync failed; ${opts.backup} stays in charge: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  let finalSeq = 0;
  let syncedSeq = 0;
  try {
    const r = await opts.quiesceAndDelta(watermark);
    finalSeq = r.finalSeq;
    syncedSeq = r.syncedSeq;
  } catch (e) {
    await opts.resumeBackup?.().catch(() => {});
    return {
      ok: false,
      why: `final delta failed; ${opts.backup} stays in charge: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const check = canHandBack({
    primary: opts.primary,
    backup: opts.backup,
    syncedSeq,
    finalSeq,
    confirmations: opts.confirmations,
    voterCount: opts.voters.length,
  });
  if (!check.ok) {
    await opts.resumeBackup?.().catch(() => {});
    return { ok: false, why: `${check.why}; ${opts.backup} stays in charge` };
  }

  const nextTerm = opts.currentTerm + 1;
  try {
    await opts.stepDownBackup();
    await opts.promotePrimary(nextTerm);
  } catch (e) {
    await opts.resumeBackup?.().catch(() => {});
    return {
      ok: false,
      why: `hand-back switch failed; ${opts.backup} stays in charge: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const reason = `${opts.primary} synced through ${finalSeq} and took back control from ${opts.backup}`;
  return {
    ok: true,
    why: reason,
    active: {
      holder: opts.primary,
      term: nextTerm,
      since_ms: now(),
      reason,
    },
  };
}
