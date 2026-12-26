// The rules of a vote (task P27.SS1.SH2.T2): who may be in charge of a service with a backup, and that it is never two.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Ask,
  activeSummary,
  castVote,
  decide,
  mergeActive,
  NO_VOTES,
  nextTerm,
  quorumFor,
  twoMachineNotice,
  usableMsOf,
  type VoterState,
  voterStatePath,
} from "../src/services-backup.ts";

const LEASE = 30_000;
const homes: string[] = [];
const makeHome = () => {
  const d = mkdtempSync(join(tmpdir(), "fleet-vote-test-"));
  homes.push(d);
  return d;
};
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** One voter with its own clock, which `at` moves. */
function voter(o: { answers?: () => boolean; known?: number } = {}) {
  const home = makeHome();
  let now = 1_000_000;
  const tried: string[] = [];
  return {
    home,
    tried,
    at: (ms: number) => {
      now += ms;
    },
    file: voterStatePath(home, "svc"),
    ask: (kind: Ask["kind"], machine: string, term: number) =>
      castVote(
        home,
        "svc",
        { kind, machine, term },
        {
          leaseMs: LEASE,
          isPrimary: machine === "mac",
          now: () => now,
          holderAnswers: async (h) => {
            tried.push(h);
            return o.answers?.() ?? false;
          },
          ...(o.known ? { known: { term: o.known } } : {}),
        },
      ),
  };
}

/** A voter that lived through the first wait and promised term 1 to the primary. */
async function voterOfMac(o: Parameters<typeof voter>[0] = {}) {
  const v = voter(o);
  await v.ask("take", "mac", 1);
  v.at(LEASE);
  expect((await v.ask("take", "mac", 1)).ok).toBe(true);
  return v;
}

describe("a voter", () => {
  test("promises one machine at a time, and the next only when that promise is over", async () => {
    const v = await voterOfMac();
    expect((await v.ask("take", "rog", 2)).ok).toBe(false);
    v.at(LEASE - 1);
    expect((await v.ask("take", "rog", 2)).ok).toBe(false);
    v.at(1);
    expect(await v.ask("take", "rog", 2)).toMatchObject({
      ok: true,
      holder: "rog",
      term: 2,
    });
    // The old holder does not come back under its old term, nor above it while the promise runs.
    expect((await v.ask("renew", "mac", 1)).ok).toBe(false);
    expect((await v.ask("take", "mac", 3)).ok).toBe(false);
  });

  test("tries the holder itself, whatever the asker says", async () => {
    let up = true;
    const v = await voterOfMac({ answers: () => up });
    v.at(LEASE);
    const no = await v.ask("take", "rog", 2);
    expect(no).toMatchObject({
      ok: false,
      why: "mac still answers this machine",
    });
    expect(v.tried).toEqual(["mac"]);
    up = false;
    expect((await v.ask("take", "rog", 2)).ok).toBe(true);
  });

  test("a damaged record is no empty one: it waits a whole lease and keeps the term", async () => {
    const v = await voterOfMac();
    v.at(LEASE);
    expect((await v.ask("take", "rog", 2)).ok).toBe(true);
    writeFileSync(v.file, '{"term":2,"hol');
    const no = await v.ask("take", "mac", 3);
    expect(no.ok).toBe(false);
    expect(no.why).toContain("lost its record");
    v.at(LEASE - 1);
    expect((await v.ask("take", "mac", 3)).ok).toBe(false);
    v.at(1);
    // The term before the damage is still known from the copy beside it.
    expect((await v.ask("take", "mac", 3)).ok).toBe(true);
  });

  test("with its record and the copy gone it goes by the term in the list", async () => {
    const v = voter({ known: 8 });
    expect(existsSync(v.file)).toBe(false);
    expect((await v.ask("take", "mac", 9)).ok).toBe(false);
    v.at(LEASE);
    expect((await v.ask("take", "mac", 7)).ok).toBe(false);
    expect((await v.ask("take", "mac", 9)).ok).toBe(true);
  });

  test("a release lets the other one in at once, and the one that gave up cannot renew", async () => {
    const v = await voterOfMac({ answers: () => true });
    v.at(LEASE);
    // Its store in standby may still answer something: a release counts more than that.
    expect((await v.ask("release", "mac", 1)).ok).toBe(true);
    expect((await v.ask("renew", "mac", 1)).ok).toBe(false);
    expect((await v.ask("take", "rog", 2)).ok).toBe(true);
    expect(v.tried).toEqual([]);
  });

  test("a term belongs to one machine: the primary's are odd, the backup's even", async () => {
    expect([nextTerm(0, true), nextTerm(1, true), nextTerm(2, true)]).toEqual([
      1, 3, 3,
    ]);
    expect([
      nextTerm(0, false),
      nextTerm(1, false),
      nextTerm(2, false),
    ]).toEqual([2, 2, 4]);
    const v = voter();
    await v.ask("take", "mac", 1);
    v.at(LEASE);
    expect((await v.ask("take", "rog", 1)).ok).toBe(false);
  });
});

describe("never two in charge", () => {
  // Hand-back included: its answer may be lost, and its asker may be gone. Every message may be lost or come late, and
  // every clock runs from another start. What a holder counts on is its own time when it asked, plus the usable part.
  test("in 300 random runs of two candidates, three voters, lost answers and hand-backs", () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let reigns = 0;
    let handed = 0;
    for (let run = 0; run < 300; run++) {
      const voters: VoterState[] = [0, 1, 2].map(() => ({ ...NO_VOTES }));
      /** Until when each machine's store may be active (true time), and its term. */
      const store = {
        mac: { until: -1, term: 0 },
        rog: { until: -1, term: 0 },
      };
      let t = 1_000_000;
      for (let step = 0; step < 120; step++) {
        t += rnd() * LEASE * 0.4;
        const me = rnd() < 0.5 ? "mac" : "rog";
        const s = store[me];
        const asked = t;
        const active = s.until > t;
        let kind: Ask["kind"] = active ? "renew" : "take";
        if (active && rnd() < 0.2) {
          kind = "release";
          s.until = -1; // the store is stopped before anyone is told
          handed++;
        }
        const seen = Math.max(...voters.map((v) => v.term));
        const term = kind === "take" ? nextTerm(seen, me === "mac") : s.term;
        let yes = 0;
        for (const i of [0, 1, 2]) {
          t += rnd() * 1_500; // the question is on its way
          if (rnd() < 0.25) continue; // lost
          const v = voters[i] as VoterState;
          const holder = v.holder as "mac" | "rog" | null;
          const sees = holder !== null && store[holder].until > t;
          const r = decide(
            v,
            { kind, machine: me, term },
            t,
            LEASE,
            me === "mac",
            sees && rnd() < 0.5, // it may miss a holder that is there
          );
          if (r.ok) voters[i] = r.next;
          if (r.ok && rnd() > 0.25) yes++; // the answer itself may be lost
        }
        if (kind !== "release" && yes >= quorumFor(3)) {
          s.until = asked + usableMsOf(LEASE);
          s.term = term;
          reigns++;
        }
        expect(store.mac.until > t && store.rog.until > t).toBe(false);
      }
    }
    // The runs did something: many reigns, many hand-backs.
    expect(reigns).toBeGreaterThan(1_000);
    expect(handed).toBeGreaterThan(300);
  });
});

describe("what the page and the list say", () => {
  test("a majority, and fewer than three machines", () => {
    expect([1, 2, 3, 4, 5].map(quorumFor)).toEqual([1, 2, 2, 3, 3]);
    expect(twoMachineNotice(2)).toBe("a takeover needs a third machine");
    expect(twoMachineNotice(3)).toBeNull();
  });

  test("the higher term wins over the later clock, in both orders", () => {
    const a = { holder: "mac", term: 2, since_ms: 9_999_999, reason: "old" };
    const b = { holder: "rog", term: 3, since_ms: 1_000, reason: "new" };
    expect(mergeActive(a, b)).toEqual(b);
    expect(mergeActive(b, a)).toEqual(b);
  });

  test("a service without a backup says nothing and warns of nothing", () => {
    expect(activeSummary({ primary: "mac", backup: null })).toBeNull();
    // A backup that was only chosen (no voting set up) keeps no copy and takes nothing over: no word of it here either.
    expect(activeSummary({ primary: "mac", backup: "rog" })).toBeNull();
  });

  test("with a backup it says who is in charge and why", () => {
    const def = {
      primary: "mac",
      backup: "rog",
      voting: { voters: ["mac", "rog", "pc"], lease_ms: LEASE, stores: {} },
      active: { holder: "rog", term: 2, since_ms: 5, reason: "mac went" },
    };
    expect(activeSummary(def)).toEqual({
      holder: "rog",
      role: "backup",
      term: 2,
      reason: "mac went",
      notice: null,
    });
  });
});
