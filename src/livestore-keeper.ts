// The loop that keeps exactly one of the live store's two machines in charge (task P27.SS1.SH2.T2). It runs on every
// machine that joined the store, in the feeds' thread (src/feeds.ts): the watcher's own loop stands still for seconds
// while git runs, and a lease cannot wait for that. Without a backup in the services list it does nothing at all.
//
// Three things go on beside each other, each at its own pace:
//   look   every machine: find the store in charge, give this machine's vote for its lease, and tell the feed, the
//          windows and the Services page who it is
//   lead   the primary and the backup: hold the lease, ask for it when nobody has it, hand it back
//   copy   the one of the two that is in standby: copy the other's store, and ask for control when it is the primary
// The rules of a vote are in src/services-backup.ts, the design in .scratch/services-backup/plan.md.

import {
  type BackupSetup,
  backupSetup,
  backupTaken,
  CHARGE_BUCKET,
  COPY_KEY,
  copyRound,
  forgetCharge,
  joinedSetup,
  LEASE_KEY,
  type Lease,
  LIVE_STORE,
  listActive,
  listedActive,
  noteCharge,
  putCharge,
  RELEASED_KEY,
  readChargeKey,
  readCopy,
  readStoreTerm,
  type StoreTerm,
  staleStore,
  storeAddress,
  writeStoreTerm,
} from "./livestore-backup.ts";
import { passGrantsOn } from "./livestore-backup-cli.ts";
import {
  type Connect,
  feedUser,
  type JoinRecord,
  keeperSecret,
  SECRET_FEED,
} from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import {
  grantStore,
  readTick,
  stopStore,
  type Tick,
} from "./livestore-lease.ts";
import {
  connectNats,
  ensureBucket,
  kvDelete,
  type NatsConn,
} from "./livestore-nats.ts";
import { readSecret } from "./secret-store.ts";
import {
  type ActiveRecord,
  type AskKind,
  castVote,
  nextTerm,
  quorumFor,
  type Said,
  startWait,
  usableMsOf,
  voterNow,
} from "./services-backup.ts";
import { openFleet, type ServicesFleet } from "./services-fleet.ts";
import { steadyMs } from "./steady-clock.ts";

/** A store that does not answer a sign-in within this is taken as not there. */
const TRY_MS = 2_500;
/** The longest one round of votes waits: a voter tries the holder itself first (TRY_MS), and starts fleetctl. */
const ANSWER_MS = 6_000;
/** So many looks in a row without the store in charge before anyone asks for its place. */
export const MISSES = 3;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Sign in to `machine`'s store as this machine's feed. Null when it is not there, in standby, or of an old term. */
export async function tryStore(
  machine: string,
  known: number,
  joined: JoinRecord,
  setup: BackupSetup,
  password: string,
  connect: Connect = (url, auth) => connectNats(url, auth, TRY_MS),
): Promise<{ conn: NatsConn; term: StoreTerm } | null> {
  const at = storeAddress(setup, joined, machine);
  let conn: NatsConn | undefined;
  try {
    conn = await connect(`nats://${at.host}:${at.tcpPort}`, {
      user: feedUser(joined.machine),
      pass: password,
    });
    const term = await readStoreTerm(conn);
    if (term?.holder === machine && staleStore(term, known) === null)
      return { conn, term };
  } catch {
    // not reachable from here, or it lets nobody in
  }
  conn?.close();
  return null;
}

/** This machine's vote on the live store: the holder is tried from here, whatever the asker says. */
export async function voteHere(
  fleetHome: string,
  kind: AskKind,
  machine: string,
  term: number,
  password: () => Promise<string> = () => readSecret(SECRET_FEED, {}),
): Promise<Said> {
  const j = joinedSetup(fleetHome);
  if (j === null) throw new Error("the live store has no backup here");
  const { joined, setup } = j;
  if (machine !== setup.primary && machine !== setup.backup)
    throw new Error(
      `${machine} is neither the live store's primary nor its backup`,
    );
  return castVote(
    fleetHome,
    LIVE_STORE,
    { kind, machine, term },
    {
      leaseMs: setup.leaseMs,
      isPrimary: machine === setup.primary,
      known: listedActive(fleetHome),
      holderAnswers: async (holder, known) => {
        const got = await tryStore(
          holder,
          known,
          joined,
          setup,
          await password(),
        );
        got?.conn.close();
        return got !== null;
      },
    },
  );
}

export interface KeeperOptions {
  fleetHome: string;
  log?: (line: string) => void;
  /** Tests: the passwords, in place of the ones in the secret store. */
  password?: (secret: string) => Promise<string>;
  /** Tests: the fleet the votes are asked over. */
  fleet?: () => Promise<ServicesFleet>;
}

export interface Keeper {
  stop(): Promise<void>;
}

interface Asked {
  tick: Tick;
  at: number;
}

/** This machine is in charge, or was and still tries to be under the same term. */
interface Hold {
  term: number;
  since: number;
  reason: string;
  /** The number last given out, and when each was: the container's time, and this machine's. */
  n: number;
  asked: Map<number, Asked>;
  /**
   * Until when its store may be active, by this machine's clock. The container has the same time by its own, but a Docker
   * that sleeps with its machine (a Mac) does not count the sleep.
   */
  until: number;
  /** The highest number a majority answered, and when that was seen. */
  ok: number;
  okAt: number;
  /** `_.term` was written into the store since it went active. */
  told: boolean;
}

export function startKeeper(o: KeeperOptions): Keeper {
  const home = o.fleetHome;
  const password =
    o.password ?? ((name: string) => readSecret(name, {}) as Promise<string>);
  let stopped = false;

  // ---------------------------------------------------------------- what this machine knows
  let setup: BackupSetup | null = null;
  let joined: JoinRecord | undefined;
  /** The store in charge as this machine reaches it. */
  let seen: { conn: NatsConn; term: StoreTerm; n: number } | undefined;
  let misses = 0;
  let missedSince = 0;
  let notice: string | null = null;
  let hold: Hold | undefined;
  /** This machine gave its term up then, and lets the primary go first. */
  let gaveUpAt = Number.NEGATIVE_INFINITY;
  /** The holder gave this term up and everything it had is here. */
  let handover: number | undefined;
  let own: NatsConn | undefined;

  const me = () => joined?.machine ?? "";
  const leads = (s: BackupSetup) => me() === s.primary || me() === s.backup;
  const known = (s: BackupSetup) =>
    voterNow(home, LIVE_STORE, s.leaseMs, steadyMs(), listedActive(home)).state;
  const say = (line: string) => o.log?.(`live store: ${line}`);

  /** This machine's own store, as its keeper. */
  async function ownStore(s: BackupSetup): Promise<NatsConn> {
    if (own !== undefined && own.closed !== true) return own;
    own = await connectNats(
      `nats://127.0.0.1:${s.stores[me()]?.tcpPort}`,
      { user: `${me()}-keeper`, pass: await password(keeperSecret(me())) },
      TRY_MS,
    );
    await ensureBucket(own, CHARGE_BUCKET);
    return own;
  }

  const dropOwn = () => {
    own?.close();
    own = undefined;
  };

  /** Tell the feed, the windows and the Services page of this machine. */
  function tell(s: BackupSetup, t?: ActiveRecord): void {
    if (joined === undefined) return;
    // A machine without a list knows the setup from the store alone: it says nothing the store did not say.
    if (t === undefined && backupSetup(home) === null) return;
    const last = t ?? listedActive(home);
    const holder = last ? nameToken(last.holder) : s.primary;
    const at = storeAddress(s, joined, holder);
    noteCharge(home, {
      holder: t === undefined ? null : holder,
      term: last?.term ?? 0,
      since_ms: last?.since_ms ?? 0,
      reason: last?.reason ?? "",
      host: at.host,
      tcpPort: at.tcpPort,
      wsPort: at.wsPort,
      notice,
      setup: s,
    });
    if (t !== undefined)
      listActive(home, {
        holder,
        term: t.term,
        since_ms: t.since_ms,
        reason: t.reason,
      });
  }

  // ---------------------------------------------------------------- asking the other voters

  let asking = 0;
  /** Ask every other voter over the fleet's own connection; ends as soon as `enough` of them said yes. */
  async function askOthers(
    s: BackupSetup,
    kind: AskKind,
    term: number,
    enough: number,
  ): Promise<{ yes: number; said: Said[] }> {
    const said: Said[] = [];
    let yes = 0;
    const open: ServicesFleet[] = [];
    // Each over a connection of its own: on one, a frozen machine holds up every question after the one to it.
    const ask = async (voter: string) => {
      const fleet = await (o.fleet ?? (() => openFleet(home)))();
      open.push(fleet);
      const m = fleet.machines.find((x) => nameToken(x.name) === voter);
      if (m === undefined || m.away) return;
      const r = await fleet.fleetctl(
        m.name,
        [
          ...["services", "vote", LIVE_STORE, "--ask", kind],
          ...["--machine", me(), "--term", String(term), "--json"],
        ],
        { timeoutMs: ANSWER_MS },
      );
      const line = r.out.split(/\r?\n/).find((l) => l.startsWith("{"));
      if (line === undefined) return;
      const a = JSON.parse(line) as Said;
      said.push(a);
      if (a.ok) yes++;
    };
    const others = s.voters.filter((v) => v !== me());
    asking++;
    // A frozen machine answers nothing for as long as its connection is believed in, and must not hold the others up.
    const enoughOfWaiting = Bun.sleep(ANSWER_MS);
    const heard = new Promise<void>((resolve) => {
      let left = others.length;
      for (const v of others)
        ask(v)
          .catch(() => {})
          .finally(() => {
            left--;
            if (yes >= enough || left === 0) resolve();
          });
    });
    await Promise.race([heard, enoughOfWaiting]);
    asking--;
    for (const f of open) f.close();
    return { yes, said: [...said] };
  }

  const voteOwn = (kind: AskKind, machine: string, term: number) =>
    voteHere(home, kind, machine, term, () => password(SECRET_FEED));

  // ---------------------------------------------------------------- look

  async function look(s: BackupSetup): Promise<void> {
    if (joined === undefined) return;
    if (hold?.told === true && readTick(home)?.mode === "active") {
      seen?.conn.close();
      seen = undefined;
      misses = 0;
      notice = null;
      tell(s, { ...hold, holder: me(), since_ms: hold.since });
      return;
    }
    const floor = Math.max(known(s).term, listedActive(home)?.term ?? 0);
    if (seen !== undefined && (seen.conn.closed || seen.term.term < floor)) {
      seen.conn.close();
      seen = undefined;
    }
    if (seen === undefined) {
      const last = known(s).holder ?? s.primary;
      const pass = await password(SECRET_FEED);
      for (const m of [last, last === s.primary ? s.backup : s.primary]) {
        if (m === me()) continue;
        const got = await tryStore(m, floor, joined, s, pass);
        if (got === null) continue;
        seen = { ...got, n: -1 };
        break;
      }
    }
    if (seen === undefined) {
      if (misses++ === 0) missedSince = steadyMs();
      // One of the two that could take over says more (maybeTake).
      if (!leads(s) || notice === null)
        notice = `${me()} reaches no live store that is in charge; its pages keep the last values`;
      if (misses >= MISSES) tell(s);
      return;
    }
    const at = seen;
    if (hold !== undefined && at.term.term > hold.term)
      lose(`${at.term.holder} has term ${at.term.term}`);
    try {
      const lease = await readChargeKey<Lease>(at.conn, LEASE_KEY);
      const { holder, term } = at.term;
      if (lease !== null && lease.n !== at.n) {
        if (s.voters.includes(me())) {
          const v = await voteOwn("renew", holder, term);
          await putCharge(at.conn, `${me()}.vote`, {
            n: lease.n,
            term,
            ok: v.ok,
            known: v.term,
          });
        }
        at.n = lease.n;
      }
      misses = 0;
      if (hold === undefined) notice = copyNotice(s);
      tell(s, at.term);
    } catch {
      at.conn.close();
      if (seen === at) seen = undefined;
      if (misses++ === 0) missedSince = steadyMs();
    }
  }

  /** What the page says of the copy on this machine when it does not go on. */
  let copyTrouble: string | null = null;
  const copyNotice = (s: BackupSetup) => (leads(s) ? copyTrouble : null);

  // ---------------------------------------------------------------- lead

  /** Whether the container beside this program runs now: its clock moves. */
  let lastTick: { tick: Tick; at: number } | undefined;
  function storeRuns(): Tick | null {
    const t = readTick(home);
    if (
      t !== null &&
      (lastTick?.tick.now !== t.now || lastTick.tick.boot !== t.boot)
    )
      lastTick = { tick: t, at: steadyMs() };
    // One that could not be read this once (Windows, while it is replaced) counts as the one before.
    return lastTick !== undefined && steadyMs() - lastTick.at < 2_000
      ? lastTick.tick
      : null;
  }

  function take(s: BackupSetup, term: number, reason: string, asked: Asked) {
    hold = {
      term,
      since: Date.now(),
      reason,
      n: 0,
      asked: new Map([[0, asked]]),
      until: asked.at + usableMsOf(s.leaseMs),
      ok: 0,
      okAt: steadyMs(),
      told: false,
    };
    grantStore(home, asked.tick, usableMsOf(s.leaseMs), term);
    say(`this machine is in charge (term ${term}): ${reason}`);
  }

  function lose(why: string): void {
    stopStore(home);
    say(`this machine is no longer in charge: ${why}`);
    hold = undefined;
  }

  let renewedAt = Number.NEGATIVE_INFINITY;
  let askedOver = Number.NEGATIVE_INFINITY;
  async function keepLease(s: BackupSetup, h: Hold): Promise<void> {
    const tick = storeRuns();
    if (tick === null) {
      h.told = false;
      notice = `${me()} does not run its store`;
      return;
    }
    const now = steadyMs();
    let active = tick.mode === "active" && tick.term === h.term;
    if (active && now >= h.until) {
      stopStore(home);
      active = false;
    }
    if (now - renewedAt >= Math.min(3_000, s.leaseMs / 10)) {
      renewedAt = now;
      h.n++;
      h.asked.set(h.n, { tick, at: now });
      for (const n of h.asked.keys()) if (n < h.ok) h.asked.delete(n);
      const mine = await voteOwn("renew", me(), h.term);
      if (!mine.ok && mine.term > h.term)
        return lose(`${mine.holder} has term ${mine.term}`);
      if (!mine.ok) h.asked.delete(h.n);
    }
    if (active) {
      const c = await ownStore(s);
      if (!h.told) {
        // What this store was copied from no longer says what it holds.
        await kvDelete(c, CHARGE_BUCKET, COPY_KEY);
        await kvDelete(c, CHARGE_BUCKET, RELEASED_KEY);
        await putCharge(c, LEASE_KEY, { n: h.n, ok: h.ok, term: h.term });
        await writeStoreTerm(c, {
          holder: me(),
          term: h.term,
          since_ms: h.since,
          reason: h.reason,
          setup: s,
        });
        h.told = true;
      }
      const votes: number[] = [];
      for (const v of s.voters.filter((x) => x !== me())) {
        const a = await readChargeKey<{
          n: number;
          term: number;
          ok: boolean;
          known: number;
        }>(c, `${v}.vote`);
        if (a === null || a.term !== h.term) continue;
        if (!a.ok && a.known > h.term) return lose(`${v} knows a later term`);
        // A number this program did not give out yet is an answer to nothing.
        if (a.ok && a.n <= h.n) votes.push(a.n);
      }
      votes.sort((a, b) => b - a);
      const need = quorumFor(s.voters.length) - 1;
      // This machine's own promise covers every number still in `asked`.
      confirm(s, h, votes[need - 1] ?? -1);
      await putCharge(c, LEASE_KEY, { n: h.n, ok: h.ok, term: h.term });
      if (me() === s.backup) await maybeHandBack(s, h, c);
      if (hold !== h) return;
    } else h.told = false;
    // The answers do not come through the store: ask over the fleet's connection, beside this loop.
    if (
      steadyMs() - h.okAt > s.leaseMs / 3 &&
      steadyMs() - askedOver > s.leaseMs / 6 &&
      asking === 0 &&
      h.asked.has(h.n)
    ) {
      askedOver = steadyMs();
      const n = h.n;
      const need = quorumFor(s.voters.length) - 1;
      void askOthers(s, "renew", h.term, need)
        .then(({ yes, said }) => {
          if (hold !== h) return;
          const later = said.find((x) => !x.ok && x.term > h.term);
          if (later) lose(`${later.holder} has term ${later.term}`);
          else if (yes >= need) confirm(s, h, n);
        })
        .catch(() => {});
    }
    if (!active && steadyMs() - h.okAt > s.leaseMs)
      notice = `no majority: ${me()} reaches too few of the ${s.voters.length} machines that vote, so its store waits`;
  }

  /** A majority answered number `n`: the store may be active for a lease from when that number was given out. */
  function confirm(s: BackupSetup, h: Hold, n: number): void {
    const asked = h.asked.get(n);
    if (n <= h.ok || asked === undefined) return;
    h.ok = n;
    h.okAt = steadyMs();
    h.until = asked.at + usableMsOf(s.leaseMs);
    if (h.okAt < h.until)
      grantStore(home, asked.tick, usableMsOf(s.leaseMs), h.term);
  }

  async function maybeHandBack(
    s: BackupSetup,
    h: Hold,
    c: NatsConn,
  ): Promise<void> {
    const b = await readChargeKey<{ term: number; n: number }>(
      c,
      `${s.primary}.back`,
    );
    // An old wish does not count: it names a number this machine gave out a moment ago.
    if (b === null || b.term !== h.term || b.n < h.n - 3) return;
    say(`${s.primary} is back and has every change; handing control back`);
    hold = undefined;
    stopStore(home);
    const from = steadyMs();
    while (readTick(home)?.mode !== "standby") {
      // The container does not answer: the voters are told nothing, and wait until their promises end.
      if (stopped || steadyMs() - from > s.leaseMs) return;
      await Bun.sleep(100);
    }
    // From here nothing can be written to this store, so it is true to say that the term is given up.
    gaveUpAt = steadyMs();
    await voteOwn("release", me(), h.term);
    dropOwn();
    for (let i = 0; i < 50; i++) {
      try {
        await putCharge(await ownStore(s), RELEASED_KEY, { term: h.term });
        break;
      } catch {
        dropOwn();
        await Bun.sleep(200); // the server starts again
      }
    }
    await askOthers(s, "release", h.term, s.voters.length - 1);
  }

  let nextTry = Number.NEGATIVE_INFINITY;
  async function maybeTake(s: BackupSetup): Promise<void> {
    const v = known(s);
    const tick = storeRuns();
    const at = steadyMs();
    if (tick === null) {
      if (seen === undefined) notice = `${me()} does not run its store`;
      return;
    }
    // A watcher that was started again goes on under the term this machine still has.
    if (
      v.holder === me() &&
      !v.released &&
      tick.mode === "active" &&
      tick.term === v.term
    ) {
      const c = await ownStore(s);
      const l = await readChargeKey<Lease>(c, LEASE_KEY);
      const was = await readStoreTerm(c);
      if (l === null || was?.term !== v.term) return;
      // Its store stays active only for the time it already had: nothing but an answer makes that longer.
      hold = {
        term: v.term,
        since: was.since_ms,
        reason: was.reason,
        n: l.n,
        asked: new Map(),
        until: steadyMs() + usableMsOf(s.leaseMs),
        ok: l.ok,
        okAt: steadyMs(),
        told: true,
      };
      say(`this machine goes on in charge (term ${v.term})`);
      return;
    }
    const free = handover !== undefined && handover === v.term;
    if (!free && misses < MISSES) return;
    const now = steadyMs();
    if (now < nextTry || now - gaveUpAt < s.leaseMs) return;
    const last = v.holder === me();
    const first = v.term === 0 && me() === s.primary;
    const c = await ownStore(s);
    const copy = await readCopy(c);
    if (!last && !first && copy?.complete !== true) {
      notice = `${me()} has no whole copy of the store yet, so it cannot take over`;
      return;
    }
    // The machine with the newer copy goes first.
    if (
      !last &&
      !first &&
      !free &&
      (copy?.term ?? 0) < v.term &&
      now - missedSince < 2 * s.leaseMs
    )
      return;
    const need = quorumFor(s.voters.length) - 1;
    const term = nextTerm(v.term, me() === s.primary);
    // Read before anyone is asked: the lease runs from here.
    const asked: Asked = { tick, at };
    const { yes, said } = await askOthers(s, "take", term, need);
    if (stopped) return;
    const later = Math.max(0, ...said.map((x) => x.term));
    if (yes >= need) {
      const mine = await voteOwn("take", me(), term);
      said.push(mine);
      if (mine.ok) {
        const agreed = `${yes + 1} of ${s.voters.length} agreed`;
        const other = me() === s.primary ? s.backup : s.primary;
        take(
          s,
          term,
          free
            ? `${me()} is back, took the changes made meanwhile and got control back from ${other}; ${agreed}`
            : first
              ? `${me()} is the primary; ${agreed}`
              : last
                ? `${me()} is in charge again after a break; ${agreed}`
                : `${v.holder ?? other} stopped answering; ${agreed}`,
          asked,
        );
        notice = null;
        handover = undefined;
        return;
      }
    }
    const no = said.find((x) => !x.ok);
    notice = `${me()} would take over, but it takes ${need + 1} of the ${s.voters.length} machines and ${yes === 0 ? "no other one" : `only ${yes} other`} agreed${no ? ` (${no.why})` : ""}`;
    // One that knows a later term is asked again above it at once.
    nextTry = steadyMs() + (later > term ? 200 : 1_000 + Math.random() * 1_000);
  }

  async function lead(s: BackupSetup): Promise<void> {
    if (!leads(s)) return;
    if (hold !== undefined) await keepLease(s, hold);
    else await maybeTake(s);
  }

  // ---------------------------------------------------------------- copy

  let from: { conn: NatsConn; machine: string } | undefined;
  let wholeSince: number | undefined;
  const dropSource = () => {
    from?.conn.close();
    from = undefined;
  };
  async function copy(s: BackupSetup): Promise<void> {
    if (!leads(s) || hold !== undefined || storeRuns()?.mode !== "standby") {
      dropSource();
      wholeSince = undefined;
      return;
    }
    const other = me() === s.primary ? s.backup : s.primary;
    try {
      if (from === undefined || from.conn.closed) {
        const at = s.stores[other];
        from = {
          machine: other,
          conn: await connectNats(
            `nats://${at?.host}:${at?.tcpPort}`,
            {
              user: `${me()}-keeper`,
              pass: await password(keeperSecret(me())),
            },
            TRY_MS,
          ),
        };
      }
      const v = known(s);
      const t = await readStoreTerm(from.conn);
      // Only what the machine in charge has is copied: an old store must not write over a newer one.
      if (t === null || t.holder !== other || t.term < v.term) return;
      // Read before the round: what is given up does not change any more, so the round then has all of it.
      const gone = await readChargeKey<{ term: number }>(
        from.conn,
        RELEASED_KEY,
      );
      await copyRound(from.conn, await ownStore(s), other, t.term);
      copyTrouble = null;
      if (gone?.term === t.term) {
        // The holder said so in its own store, which counts as well as if it had told this voter.
        await voteOwn("release", other, t.term);
        handover = t.term;
        return;
      }
      if (me() !== s.primary) return;
      wholeSince ??= steadyMs();
      if (
        steadyMs() - wholeSince >= s.leaseMs &&
        seen?.term.holder === other &&
        seen.n >= 0
      )
        await putCharge(seen.conn, `${me()}.back`, {
          term: t.term,
          n: seen.n,
        });
    } catch (e) {
      dropSource();
      wholeSince = undefined;
      copyTrouble = `the copy on ${me()} stands still: ${messageOf(e)}`;
    }
  }

  // ---------------------------------------------------------------- the paces

  let trouble = "";
  const every = async (
    ms: (s: BackupSetup) => number,
    f: (s: BackupSetup) => Promise<void>,
  ): Promise<void> => {
    while (!stopped) {
      const s = setup;
      if (s === null) {
        await Bun.sleep(250);
        continue;
      }
      try {
        await f(s);
      } catch (e) {
        const m = messageOf(e);
        if (m !== trouble) say(m);
        trouble = m;
        dropOwn();
      }
      await Bun.sleep(ms(s));
    }
  };
  const read = async () => {
    while (!stopped) {
      // The list says there is no backup (any more): what was known of one is over.
      if (backupTaken(home)) forgetCharge(home);
      const j = joinedSetup(home);
      if (j === null && setup !== null) {
        seen?.conn.close();
        seen = undefined;
        dropSource();
        hold = undefined;
      }
      joined = j?.joined;
      setup = j?.setup ?? null;
      if (setup !== null && setup.voters.includes(me()))
        await startWait(
          home,
          LIVE_STORE,
          setup.leaseMs,
          listedActive(home),
        ).catch(() => {}); // the first question does it too
      await Bun.sleep(1_000);
    }
  };
  const pace = (s: BackupSetup) => Math.min(1_000, s.leaseMs / 20);
  const all = [
    read(),
    every(pace, look),
    every((s) => pace(s) / 2, lead),
    every((s) => pace(s) / 2, copy),
    every(
      () => 15_000,
      async (s) => {
        if (me() === s.primary)
          await passGrantsOn(home, s, o.fleet ?? (() => openFleet(home)));
      },
    ),
  ];

  return {
    async stop() {
      stopped = true;
      await Promise.race([Promise.all(all), Bun.sleep(3_000)]);
      seen?.conn.close();
      dropOwn();
      dropSource();
    },
  };
}
