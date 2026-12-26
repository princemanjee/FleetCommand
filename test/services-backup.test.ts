import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activeSummary,
  canHandBack,
  canTakeOver,
  confirmLease,
  DEFAULT_LEASE_GUARD_MS,
  DEFAULT_LEASE_MS,
  decideVote,
  emptyVoterState,
  isLeaseValid,
  leaseRemainingMs,
  mergeActive,
  quorumFor,
  readVoterState,
  runFailover,
  runHandBack,
  twoMachineNotice,
  writeVoterState,
} from "../src/services-backup.ts";

const tempHomes: string[] = [];
const makeHome = () => {
  const d = mkdtempSync(join(tmpdir(), "fleet-backup-test-"));
  tempHomes.push(d);
  return d;
};
afterEach(() => {
  for (const d of tempHomes.splice(0))
    rmSync(d, { recursive: true, force: true });
});

describe("quorum and active records", () => {
  test("majority quorum for 3 and 5 machines; notice for 2", () => {
    expect(quorumFor(1)).toBe(1);
    expect(quorumFor(2)).toBe(2);
    expect(quorumFor(3)).toBe(2);
    expect(quorumFor(5)).toBe(3);
    expect(twoMachineNotice(2)).toBe("a takeover needs a third machine");
    expect(twoMachineNotice(3)).toBeNull();
    expect(twoMachineNotice(1)).toBeNull();
  });

  test("mergeActive prefers higher term over newer wall-clock time", () => {
    const a = { holder: "mac", term: 2, since_ms: 9_999_999, reason: "old" };
    const b = { holder: "rog", term: 3, since_ms: 1_000, reason: "new" };
    expect(mergeActive(a, b)).toEqual(b);
    expect(mergeActive(b, a)).toEqual(b);
    // Same term breaks ties deterministically by holder name.
    const c = { holder: "mac", term: 4, since_ms: 100, reason: "c" };
    const d = { holder: "rog", term: 4, since_ms: 200, reason: "d" };
    expect(mergeActive(c, d)).toEqual(d);
    expect(mergeActive(d, c)).toEqual(d);
  });

  test("service without a backup has no active summary and no warning", () => {
    expect(
      activeSummary({
        name: "livestore",
        primary: "mac",
        backup: null,
      } as never),
    ).toBeNull();
    expect(activeSummary({ primary: "mac", backup: "rog" }, 2)?.notice).toBe(
      "a takeover needs a third machine",
    );
    expect(
      activeSummary(
        {
          primary: "mac",
          backup: "rog",
          active: { holder: "rog", term: 5, since_ms: 10, reason: "mac down" },
        },
        3,
      ),
    ).toEqual({
      holder: "rog",
      role: "backup",
      term: 5,
      reason: "mac down",
      notice: null,
    });
  });
});

describe("monotonic lease fencing (frozen and slow holder)", () => {
  test("holder stops serving before lease time ends (guard margin)", () => {
    const leaseMs = 10_000;
    const guardMs = 2_000;
    const confirmedAt = 1_000;
    // Usable window is [1000, 9000)
    expect(
      isLeaseValid({
        holderConfirmedMonoMs: confirmedAt,
        nowMonoMs: 8_999,
        leaseMs,
        guardMs,
      }),
    ).toBe(true);
    expect(
      leaseRemainingMs({
        holderConfirmedMonoMs: confirmedAt,
        nowMonoMs: 8_500,
        leaseMs,
        guardMs,
      }),
    ).toBe(500);
    // At usable boundary, holder must stop BEFORE the 10_000 ms voter expiry.
    expect(
      isLeaseValid({
        holderConfirmedMonoMs: confirmedAt,
        nowMonoMs: 9_000,
        leaseMs,
        guardMs,
      }),
    ).toBe(false);
    expect(
      leaseRemainingMs({
        holderConfirmedMonoMs: confirmedAt,
        nowMonoMs: 9_000,
        leaseMs,
        guardMs,
      }),
    ).toBe(0);
  });

  test("frozen holder wakes up past lease expiry and must not serve", () => {
    const confirmedAt = 500;
    const wokeAt = confirmedAt + DEFAULT_LEASE_MS + 5_000;
    expect(
      isLeaseValid({
        holderConfirmedMonoMs: confirmedAt,
        nowMonoMs: wokeAt,
        leaseMs: DEFAULT_LEASE_MS,
        guardMs: DEFAULT_LEASE_GUARD_MS,
      }),
    ).toBe(false);
  });

  test("slow holder cannot overlap with backup: voter blocks successor until lease surely ends", () => {
    const leaseMs = 10_000;
    const start = 1_000;
    const s0 = emptyVoterState(leaseMs, "boot-1");
    const c = confirmLease(s0, "mac", 1, start, leaseMs);
    expect(c.confirmed).toBe(true);

    // At t = 9_500 ms, mac is already stopped (past 8_000 ms guard), but voter STILL refuses rog until 11_000 ms.
    const early = decideVote(
      c.nextState,
      { candidate: "rog", term: 2, holderAlive: false, currentHolder: "mac" },
      9_500,
      leaseMs,
    );
    expect(early.grant).toBe(false);
    expect(early.why).toContain("has not ended yet");

    // At t = 11_000 ms, lease has surely ended; voter grants rog term 2.
    const ok = decideVote(
      c.nextState,
      { candidate: "rog", term: 2, holderAlive: false, currentHolder: "mac" },
      11_000,
      leaseMs,
    );
    expect(ok.grant).toBe(true);
    expect(ok.nextState.term).toBe(2);
    expect(ok.nextState.votedFor).toBe("rog");
  });

  test("voter denies vote when its own probe sees the current holder alive", () => {
    const s0 = emptyVoterState(10_000, "boot-1");
    const d = decideVote(
      s0,
      { candidate: "rog", term: 2, holderAlive: true, currentHolder: "mac" },
      50_000,
    );
    expect(d.grant).toBe(false);
    expect(d.why).toContain("still answers");
  });

  test("voter enforces single vote per term and rejects lower terms", () => {
    const s0 = emptyVoterState(10_000, "boot-1");
    const v1 = decideVote(
      s0,
      { candidate: "rog", term: 3, holderAlive: false },
      0,
    );
    expect(v1.grant).toBe(true);
    const vDup = decideVote(
      v1.nextState,
      { candidate: "pc", term: 3, holderAlive: false },
      20_000,
    );
    expect(vDup.grant).toBe(false);
    const vOld = decideVote(
      v1.nextState,
      { candidate: "mac", term: 2, holderAlive: false },
      20_000,
    );
    expect(vOld.grant).toBe(false);
  });

  test("persisted voter state waits out full lease duration after a process restart", () => {
    const home = makeHome();
    writeVoterState(home, "livestore", {
      term: 2,
      votedFor: "mac",
      leaseHolder: "mac",
      leaseUntilMonoMs: 5_000,
      leaseDurationMs: 10_000,
      bootId: "old-boot",
    });
    // Same boot keeps saved leaseUntilMonoMs.
    expect(
      readVoterState(home, "livestore", 1_000, "old-boot").leaseUntilMonoMs,
    ).toBe(5_000);
    // New boot resets monotonic clock -> conservatively waits out full 10_000 ms from now.
    expect(
      readVoterState(home, "livestore", 1_000, "new-boot").leaseUntilMonoMs,
    ).toBe(11_000);
  });
});

describe("runFailover and runHandBack", () => {
  test("failover succeeds with 2 of 3 votes and waits for lease expiry before starting backup", async () => {
    let mono = 1_000;
    const events: string[] = [];
    const res = await runFailover({
      primary: "mac",
      backup: "rog",
      voters: ["mac", "rog", "pc"],
      currentTerm: 1,
      leaseEndsMonoMs: 5_000,
      monoMs: () => mono,
      nowMs: () => 123_456,
      sleep: async (ms) => {
        events.push(`sleep:${ms}`);
        mono += ms;
      },
      askVote: async (v) =>
        v === "mac"
          ? { grant: false, why: "unreachable" }
          : { grant: true, why: "mac is down" },
      startBackup: async (term) => {
        events.push(`start:${term}`);
      },
    });
    expect(res.ok).toBe(true);
    expect(events).toEqual(["sleep:4000", "start:2"]);
    expect(res.active).toEqual({
      holder: "rog",
      term: 2,
      since_ms: 123_456,
      reason: "mac stopped answering; 2 of 3 agreed",
    });
  });

  test("network split or single machine left does not take over", async () => {
    let started = false;
    const res = await runFailover({
      primary: "mac",
      backup: "rog",
      voters: ["mac", "rog", "pc"],
      currentTerm: 1,
      leaseEndsMonoMs: 0,
      monoMs: () => 1_000,
      askVote: async (v) =>
        v === "rog"
          ? { grant: true, why: "self" }
          : { grant: false, why: "witness sees mac up" },
      startBackup: async () => {
        started = true;
      },
    });
    expect(res.ok).toBe(false);
    expect(started).toBe(false);
    expect(res.why).toContain("only 1 of 3");
  });

  test("two machines cannot take over and say why", async () => {
    const res = await runFailover({
      primary: "mac",
      backup: "rog",
      voters: ["mac", "rog"],
      currentTerm: 1,
      leaseEndsMonoMs: 0,
      monoMs: () => 1_000,
      askVote: async () => ({ grant: true, why: "ok" }),
      startBackup: async () => {},
    });
    expect(res.ok).toBe(false);
    expect(res.why).toBe("a takeover needs a third machine");
    expect(
      canTakeOver({
        backup: "rog",
        voterCount: 2,
        votesGranted: 2,
        nowMonoMs: 5_000,
        leaseEndsMonoMs: 0,
      }).why,
    ).toBe("a takeover needs a third machine");
  });

  test("hand-back syncs, verifies delta, steps down backup, and promotes primary", async () => {
    const order: string[] = [];
    const res = await runHandBack({
      primary: "mac",
      backup: "rog",
      voters: ["mac", "rog", "pc"],
      currentTerm: 2,
      confirmations: 2,
      nowMs: () => 500_000,
      catchUp: async () => {
        order.push("catchUp");
        return 10;
      },
      quiesceAndDelta: async (w) => {
        order.push(`quiesce:${w}`);
        return { finalSeq: 12, syncedSeq: 12 };
      },
      stepDownBackup: async () => {
        order.push("stepDown");
      },
      promotePrimary: async (term) => {
        order.push(`promote:${term}`);
      },
    });
    expect(res.ok).toBe(true);
    expect(order).toEqual(["catchUp", "quiesce:10", "stepDown", "promote:3"]);
    expect(res.active?.holder).toBe("mac");
    expect(res.active?.term).toBe(3);
  });

  test("hand-back aborts and leaves backup in charge when primary is behind", async () => {
    let resumed = false;
    let steppedDown = false;
    const res = await runHandBack({
      primary: "mac",
      backup: "rog",
      voters: ["mac", "rog", "pc"],
      currentTerm: 2,
      confirmations: 2,
      catchUp: async () => 5,
      quiesceAndDelta: async () => ({ finalSeq: 12, syncedSeq: 10 }),
      resumeBackup: async () => {
        resumed = true;
      },
      stepDownBackup: async () => {
        steppedDown = true;
      },
      promotePrimary: async () => {},
    });
    expect(res.ok).toBe(false);
    expect(resumed).toBe(true);
    expect(steppedDown).toBe(false);
    expect(res.why).toContain("rog stays in charge");
    expect(
      canHandBack({
        primary: "mac",
        backup: "rog",
        syncedSeq: 10,
        finalSeq: 12,
        confirmations: 2,
        voterCount: 3,
      }).ok,
    ).toBe(false);
  });
});
