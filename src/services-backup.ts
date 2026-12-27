// A service's backup: who may be in charge, and how each machine votes on it (task P27.SS1.SH2.T2).
//
// The rules only; the loop that uses them is src/livestore-keeper.ts, and the design is in .scratch/services-backup/plan.md.
// - A machine is in charge only while a majority of the voters promised to give the service to nobody else.
// - A promise is on disk before it is given. Its times are on the machine's steady clock (src/steady-clock.ts).
// - The primary's terms are odd and the backup's even, so no term ever belongs to two machines, also after a voter
//   lost its memory.
// - A service without a backup has none of this.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { withLedgerLock } from "./ledger.ts";
import { steadyMs } from "./steady-clock.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** Who is in charge, as the services list carries it. */
export interface ActiveRecord {
  holder: string;
  /** The higher one always wins; a wall clock never decides. */
  term: number;
  /** For display only. */
  since_ms: number;
  /** Why, in plain words for the page. */
  reason: string;
}

export interface StoreAddress {
  host: string;
  tcpPort: number;
  wsPort: number;
}

/** What every voter must agree on, so it is written in the list and never worked out by each machine for itself. */
export interface Voting {
  voters: string[];
  lease_ms: number;
  /** Where the service runs on the primary and on the backup. */
  stores: Record<string, StoreAddress>;
}

export const DEFAULT_LEASE_MS = 30_000;
/** The fewest voters with which a majority outlives the loss of one machine. */
export const FEWEST_VOTERS = 3;

/** Strict majority of `voters` (2 of 3). */
export function quorumFor(voters: number): number {
  return Math.floor(Math.max(0, voters) / 2) + 1;
}

/** How much earlier than a voter's promise the holder stops: time for its store to notice and to end. */
export function guardMsOf(leaseMs: number): number {
  return Math.max(2_000, Math.round(leaseMs / 6));
}

/** How long the holder may serve from the moment it asked for the lease. */
export function usableMsOf(leaseMs: number): number {
  return leaseMs - guardMsOf(leaseMs);
}

/** The lowest term above `known` that belongs to the primary (odd) or to the backup (even). */
export function nextTerm(known: number, isPrimary: boolean): number {
  const t = known + 1;
  return (t % 2 === 1) === isPrimary ? t : t + 1;
}

export function twoMachineNotice(voters: number): string | null {
  return voters < FEWEST_VOTERS ? "a takeover needs a third machine" : null;
}

/** The later of two records: the higher term. A term belongs to one machine, so equal terms are the same record. */
export function mergeActive(
  a: ActiveRecord | undefined,
  b: ActiveRecord | undefined,
): ActiveRecord | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.term !== b.term) return a.term > b.term ? a : b;
  return a.holder >= b.holder ? a : b;
}

// ------------------------------------------------------------ one voter

/** What a voter keeps: the highest term it gave its word for, to whom, and until when (steady clock). */
export interface VoterState {
  term: number;
  holder: string | null;
  untilMs: number;
  /** The holder itself gave this term up. */
  released: boolean;
}

export type AskKind = "take" | "renew" | "release";
export interface Ask {
  kind: AskKind;
  machine: string;
  term: number;
}

export interface Said {
  ok: boolean;
  why: string;
  /** The highest term this voter knows, and whose it is. */
  term: number;
  holder: string | null;
}

export const NO_VOTES: VoterState = {
  term: 0,
  holder: null,
  untilMs: 0,
  released: false,
};

/**
 * What a voter answers, and what it must have on disk before it says so. `holderAnswers`: what this voter saw when it
 * tried the holder itself; it is never the asker's word.
 */
export function decide(
  s: VoterState,
  ask: Ask,
  now: number,
  leaseMs: number,
  isPrimary: boolean,
  holderAnswers: boolean,
): { ok: boolean; why: string; next: VoterState } {
  const no = (why: string) => ({ ok: false, why, next: s });
  const promise = (why: string) => ({
    ok: true,
    why,
    next: {
      term: ask.term,
      holder: ask.machine,
      untilMs: Math.max(
        now + leaseMs,
        s.holder === ask.machine ? s.untilMs : 0,
      ),
      released: false,
    },
  });
  const mine = s.holder === ask.machine;
  const left = Math.ceil((s.untilMs - now) / 1000);
  const running =
    s.holder === null
      ? `this machine lost its record of its votes and gives none for ${left} s`
      : `its promise to ${s.holder} runs for ${left} s more`;

  if ((ask.term % 2 === 1) !== isPrimary)
    return no(`term ${ask.term} is not one of ${ask.machine}'s`);
  if (ask.term < s.term)
    return no(
      `term ${ask.term} is over: ${s.holder ?? "another"} has ${s.term}`,
    );

  if (ask.kind === "release") {
    if (ask.term > s.term && !mine && now < s.untilMs) return no(running);
    return {
      ok: true,
      why: `${ask.machine} gave up term ${ask.term}`,
      next: {
        term: ask.term,
        holder: ask.machine,
        untilMs: 0,
        released: true,
      },
    };
  }
  if (ask.term === s.term && s.released)
    return no(`${ask.machine} gave up term ${ask.term}`);
  if (!mine && now < s.untilMs) return no(running);
  if (ask.kind === "renew")
    return promise(`${ask.machine} keeps term ${ask.term}`);
  if (!mine && s.holder !== null && !s.released && holderAnswers)
    return no(`${s.holder} still answers this machine`);
  return promise(`term ${ask.term} is ${ask.machine}'s`);
}

// ------------------------------------------------------------ on disk

export function voterStatePath(fleetHome: string, service: string): string {
  return join(
    fleetHome,
    "services",
    "backup",
    `${service.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`,
  );
}
/** The state before the last change: what a damaged file's term is read from. */
const twinOf = (file: string) => `${file}.last`;

function readState(file: string): VoterState | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as VoterState;
    const good =
      Number.isInteger(v.term) &&
      v.term >= 0 &&
      (v.holder === null || typeof v.holder === "string") &&
      Number.isFinite(v.untilMs) &&
      typeof v.released === "boolean";
    return good
      ? {
          term: v.term,
          holder: v.holder,
          untilMs: v.untilMs,
          released: v.released,
        }
      : null;
  } catch {
    return null;
  }
}

/** Whole, on the disk itself, then in place: a promise must outlive a power cut. */
function writeState(file: string, s: VoterState): void {
  mkdirSync(dirname(file), { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  if (readState(file) !== null)
    writeFileSync(twinOf(file), readFileSync(file, "utf8"));
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, `${JSON.stringify(s)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/**
 * A voter's state as it is safe to use now. A time further off than one lease is from before the machine started again;
 * then one whole lease from now is the longest that promise can still run. (A time that has passed on the new clock has
 * really passed: the machine has run for longer than that since it started.)
 *
 * A damaged or missing file is no empty one: the voter promised something it no longer knows. It keeps the highest term
 * it can still find and gives nothing for a whole lease.
 */
export function voterNow(
  fleetHome: string,
  service: string,
  leaseMs: number,
  now: number = steadyMs(),
  known?: Pick<ActiveRecord, "term">,
): { state: VoterState; lost: boolean } {
  const file = voterStatePath(fleetHome, service);
  const s = readState(file);
  if (s !== null)
    return {
      state: { ...s, untilMs: Math.min(s.untilMs, now + leaseMs) },
      lost: false,
    };
  const twin = readState(twinOf(file)) ?? NO_VOTES;
  return {
    state: {
      term: Math.max(twin.term, known?.term ?? 0),
      // Nobody, not the last one known: the promise that was lost may be to a later one, and still run.
      holder: null,
      untilMs: now + leaseMs,
      released: false,
    },
    lost: true,
  };
}

/**
 * A voter without a record that can be read starts its wait now, and not when it is first asked. Its loop calls this, so
 * that a new voter is ready one lease after the backup was set up.
 */
export async function startWait(
  fleetHome: string,
  service: string,
  leaseMs: number,
  known?: Pick<ActiveRecord, "term">,
): Promise<void> {
  const file = voterStatePath(fleetHome, service);
  const read = () => voterNow(fleetHome, service, leaseMs, steadyMs(), known);
  if (!read().lost) return;
  await withLedgerLock(
    file,
    { lockTimeoutMs: 5_000, staleMs: 2 * leaseMs },
    () => {
      const { state, lost } = read();
      if (lost) writeState(file, state);
    },
  );
}

export interface VoterOptions {
  leaseMs: number;
  /** Whether the machine that asks is the service's primary. */
  isPrimary: boolean;
  /** Try `holder` from this machine, now. */
  holderAnswers: (holder: string, term: number) => Promise<boolean>;
  known?: Pick<ActiveRecord, "term">;
  now?: () => number;
}

/** This machine's vote: decided and written under a lock, one at a time over all its processes. */
export async function castVote(
  fleetHome: string,
  service: string,
  ask: Ask,
  o: VoterOptions,
): Promise<Said> {
  const now = o.now ?? steadyMs;
  const file = voterStatePath(fleetHome, service);
  const read = () => voterNow(fleetHome, service, o.leaseMs, now(), o.known);
  const said = (r: ReturnType<typeof decide>): Said => ({
    ok: r.ok,
    why: r.why,
    term: r.next.term,
    holder: r.next.holder,
  });
  const answer = (s: VoterState, answers: boolean) =>
    decide(s, ask, now(), o.leaseMs, o.isPrimary, answers);

  // The holder is tried before the lock is taken: that can take seconds.
  let tried: { holder: string; term: number; answers: boolean } | undefined;
  if (ask.kind === "take") {
    const { state: s, lost } = read();
    const plain = answer(s, false);
    if (!lost && !plain.ok) return said(plain);
    if (plain.ok && s.holder !== null && s.holder !== ask.machine)
      tried = {
        holder: s.holder,
        term: s.term,
        answers: s.released ? false : await o.holderAnswers(s.holder, s.term),
      };
  }
  // A lock is broken only when its process is gone, or when every promise that process could be making is over.
  return withLedgerLock(
    file,
    { lockTimeoutMs: 5_000, staleMs: 2 * o.leaseMs },
    () => {
      const began = now();
      const { state: s, lost } = read();
      // The wait starts when the loss is found, not again at every question.
      if (lost) writeState(file, s);
      if (
        tried !== undefined &&
        (tried.holder !== s.holder || tried.term !== s.term)
      )
        return {
          ok: false,
          why: "another vote was given meanwhile",
          term: s.term,
          holder: s.holder,
        };
      const r = answer(s, tried?.answers ?? false);
      if (r.ok) {
        // A process that was frozen since it read the state must not write over what came after it.
        if (now() - began >= o.leaseMs)
          return { ...said(r), ok: false, why: "this machine stood still" };
        writeState(file, r.next);
      }
      return said(r);
    },
  );
}

// ------------------------------------------------------------ for the page

export interface ActiveSummary {
  holder: string | null;
  role: "primary" | "backup" | null;
  term: number;
  reason: string;
  /** What is not as it should be now, or null. */
  notice: string | null;
}

/** Who is in charge and why; null for a service without a backup that can take over, which says nothing. */
export function activeSummary(
  def: {
    primary?: string | null;
    host?: string;
    backup?: string | null;
    active?: ActiveRecord;
    voting?: Voting;
  },
  notice: string | null = null,
): ActiveSummary | null {
  if (!def.backup || !def.voting) return null;
  const primary = def.primary ?? def.host ?? null;
  const holder = def.active?.holder ?? null;
  return {
    holder,
    role:
      holder === null
        ? null
        : holder === primary
          ? "primary"
          : holder === def.backup
            ? "backup"
            : null,
    term: def.active?.term ?? 0,
    reason: def.active?.reason ?? "no machine was given charge of it yet",
    notice: twoMachineNotice(def.voting.voters.length) ?? notice,
  };
}
