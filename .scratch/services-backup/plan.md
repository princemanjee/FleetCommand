# P27.SS1.SH2.T2: Backup takeover, sync, and hand-back plan

Approved by the supervisor on 26 Dec 2026 with corrections 1–6 folded in below. Machine names in examples are `mac` (primary), `rog` (backup), and `pc` (witness).

## Goals & constraints

1. **Optional backup.** A service with `backup: null` (including the live store) stays exactly as it is today: healthy, no failover machinery, no warning.
2. **Never two in charge; nothing lost.** At most one machine holds the active role for a service at any moment, and changes written while the backup is in charge reach the primary before hand-back completes.
3. **Live store first.** The live store (`livestore`, ADR 0012) is the first service supported, with `mac` as primary and `rog` as backup in production. **Nothing is turned on for the owner's real store in this task**; everything is built and proved with throwaway stores, homes, and containers on other names and ports, removed afterwards.
4. **One machine name everywhere.** On the Services page, every read (`list`, `choices`, `here`, `active`, `saw`) maps names through `fleetNameOf()` / `hereIn()` so this machine never appears as `macos` in one read and its fleet name in another.
5. **No `--force`.** Never auto-promote or force-promote without a majority.
6. **Deferred integration files.** Do not modify `src/livestore-feed.ts`, `src/livestore-rebuild.ts`, or `mods/fleet-view/livestore.js` until the supervisor clears them (paused work changes them). Build and prove everything else first, then report `needs-decision`.

## 1. Who decides the primary is gone (majority vote + monotonic lease)

A service with a `backup` has a voter set (the machines feeding it — for the live store, the members that have joined; 3 machines in the standard fleet: `mac`, `rog`, `pc`) and an active record carried with `services.json`:

```json
"active": {
  "holder": "rog",
  "term": 4,
  "since_ms": 1766788000000,
  "reason": "mac (primary) stopped answering; 2 of 3 agreed"
}
```

- **Quorum:** strictly more than half the voters (`Math.floor(voters.length / 2) + 1`, so **2 of 3**).
- **Two machines only:** with only 2 machines there is **no majority** that can survive one machine going down (quorum is 2 of 2, so if either goes down the other has only 1). The Services page explicitly says: **"a takeover needs a third machine"**.
- **Term ordering:** higher `term` always wins when two copies of `services.json` meet (tie broken deterministically by `holder`, never wall-clock time). Each voter persists `{ term, votedFor, leaseUntilMonoMs, leaseDurationMs, leaseHolder }` on disk so a restart cannot double-vote in the same term.
- **Monotonic lease (correction 2):**
  - The current holder serves **only while a majority confirmed it within the lease time**, measured with a **clock that never jumps** (`performance.now()` / injected monotonic clock `monoMs()`).
  - The holder **stops serving before its lease time ends** (safety margin: e.g. `leaseMs - guardMs`).
  - A voter **grants nobody else before the lease it last confirmed has surely ended** (using its own monotonic clock + full lease duration).
  - A backup **starts to serve only after** it has quorum confirmations **and** the previous holder's lease window has surely expired.
  - Tested explicitly with a **frozen holder** and a **slow holder** (clock jumps or delayed renewals cannot produce overlapping leadership).
- **Trigger:** a backup probes the current `holder`. After consecutive failures (default 3 misses), the backup asks the other voters via `fleetctl services vote`:
  - "Can you reach `<holder>` right now? Will you grant term `T + 1` to `<backup>`?"
- **Independent check:** every voter probes `<holder>` itself before voting — it never trusts the requester's claim alone.
- **Network split between primary and backup:**
  - The witness (`pc`) breaks the tie.
  - If `pc` sees `mac` up → `pc` denies `rog`'s vote. `rog` stays at 1 of 3 (< 2) and does **not** take over. `mac` keeps majority with `pc` (2 of 3) and stays in charge.
  - If `pc` sees `mac` down and `rog` up → `pc` grants `rog`'s vote. `rog` waits until the lease it last confirmed has ended, then has 2 of 3, increments `term` to `T + 1`, writes the new term into its store, and takes over.

## 2. Store term fencing (correction 3)

Because a store's Docker container can keep running — or be restarted by Docker — while `fleetctl` on that machine is dead:

- **Every store carries its term** (stored in JetStream KV key `fleet._.term` as `{ term, holder, since_ms, reason }`).
- **Every feed and window checks the store's term** before reading or writing. Nobody reads from or writes to a store whose term is **lower** than the highest term that machine/window knows (via `services.json` or prior contact).
- **A primary that restarts** comes up in **standby** until it obtains and holds the active term (via hand-back or election). It must never advertise or accept an active term simply because Docker restarted its container.

## 3. Running copy on the backup & replay position (correction 1)

- **Before anything fails**, the backup holds a **running copy** of the primary's store (receiving replicated KV state continuously / on sync from the primary).
- **At a takeover**, each machine replays from the position that the **backup's copy** holds for it — **never** from its own cursor with the primary. Using the machine's own primary cursor would silently lose records that the primary accepted but had not yet copied to the backup before failing.
- For the live store, each machine's replay position is persisted/readable in the backup store (e.g. `fleet.<machine>._.cursor` or equivalent per-machine sequence/offset key copied with the store).

## 4. What happens when only one machine is left

- A lone machine has only **1 of 3** votes (< quorum).
- **If the lone machine is the backup:** it does **not** promote itself. It stays standing by, and the Services page shows `standing by: only 1 of 3 machines reachable (need 2 to take over)`.
- **If the lone machine is the primary:** it cannot renew its majority lease, so it stops serving before the lease ends, reports `no majority (1 of 3 reachable)`, and does not start a new term. For the live store, windows keep ADR 0012 D4 (last saved values marked `as of <time>`) until a store answers again.

## 5. What each machine and window does at failover

**Backup (`rog`), once it holds quorum and the old lease has ended:**
1. Persist `term = T + 1`, `votedFor = rog`.
2. Ensure its backup store container is running (**listening on its Tailscale address only, as the primary does** — correction 6) with the same `users.conf` bcrypt hashes (no plaintext passwords).
3. Write the new term `{ term: T + 1, holder: "rog", since_ms, reason }` into the backup store's `fleet._.term`.
4. Update `services.json`: `active = { holder: "rog", term: T + 1, since_ms, reason: "<primary> stopped answering; <k> of <N> agreed" }`, bump `changed.rev`, and push `services.json` to every reachable machine (`syncList`).
5. Read its own replay position from the **backup's copy** and replay any missing records into the backup store.

**Other machines (`pc`, witness):**
1. Receive the new `active` via `services.json`.
2. Check the backup store's term (`storeTerm >= knownTerm`).
3. Replay from the position that the **backup's copy** holds for them (correction 1), then continue feeding the backup.

**FleetView windows (correction 5):**
1. Read `active.holder` (and `term`) from `services.json` **on their own disk** — never start a program for each read.
2. Keep drawing last saved values marked `as of <time>` (ADR 0012 D4) during the switchover.
3. Connect WebSocket to `ws://<holder>:<port>` using the existing `livestore-window` secret, verify the store's term is not lower than the known term, then replace `as of` with live values.

**Services page:**
- Shows who is in charge (`active.holder`), whether it is the `primary` or `backup`, its `term`, and why (`active.reason`).
- With only 2 machines: says that a takeover needs a third machine.
- Shows one consistent machine name everywhere (via `fleetNameOf()` / `hereIn()`).

## 6. Sync and hand-back when the primary returns

When `mac` (the configured `primary`) comes back online and sees `active.holder === "rog"` with `term >= localTerm`:

1. **Stay standby first.** `mac` does **not** grab control and does **not** accept active reads/writes while its term is lower than `rog`'s.
2. **Catch up.** `mac` copies every key/value currently in `rog`'s `fleet` bucket into `mac`'s store, recording the backup's sequence/revision watermark.
3. **Final delta & quiesce.** `mac` asks `rog` to hand back (checked with quorum: `mac` and `rog` both up = 2 of 3). `rog` pauses accepting the active role, sends any keys updated after the step-2 watermark, and waits for `mac` to confirm receipt up to the final sequence number.
4. **Atomic hand-back.**
   - `rog` stops serving as active (container stopped or put in standby; volume kept).
   - `mac` increments `term` to `T + 2`, writes `fleet._.term` with `term: T + 2, holder: "mac"`, updates `services.json` `active`, bumps `changed.rev`, and pushes `services.json` to all reachable machines.
5. **Re-point.** Every machine checks the new term, replays from `mac`'s position if needed, and resumes feeding `mac`. Windows read the new `active` from `services.json` on disk.
6. **Failure safety.** If sync or hand-back fails at any step, `rog` stays `active.holder`, `mac` stays standby, and the reason is recorded and shown on the Services page.

## 7. Modules & files

- `src/services-backup.ts` (new): pure quorum/election/monotonic-lease state machine (`quorumFor`, `decideVote`, `mergeActive`, `leaseState`, `canTakeOver`, `canHandBack`, `twoMachineNotice`, `activeSummary`), persisted voter state, and failover/hand-back orchestration.
- `src/livestore-backup.ts` (new): store term read/write/check (`STORE_TERM_KEY`, `readStoreTerm`, `writeStoreTerm`, `acceptStoreTerm`), per-machine replay position lookup from the backup copy (`backupCursorFor`), KV snapshot & delta sync between two NATS stores (`syncStoreFrom`, `copyKvSnapshot`, `copyKvDelta`), Tailscale-only backup listen-address builder, and active endpoint resolution from disk (`activeLiveStoreFromDisk`).
- `src/services-store.ts`, `src/services.ts`, `src/services-cli.ts`, `src/services-choose-cli.ts`, `src/services-fleet.ts`: carry optional `active` record on services with `backup`, `services vote` / `services failover` / `services handback` commands, `active` and consistent `fleetNameOf()` naming in `services list --json`.
- `src/livestore-nats.ts`: expose `kvKeys` / `kvList` / `kvGet` / `kvPut` / `kvStreamSeq` helpers needed for snapshot/delta copy and term checks.
- `mods/fleet-view/servicesview.js`: display who is in charge and why, two-machine notice, and one consistent machine name everywhere.
- `docs/adr/0012-fleetview-reads-a-live-store-copy-not-every-machine.md`: document the optional backup (Mac primary, ROG backup) while preserving D2 and D4.
- **Not touched until supervisor clears:** `src/livestore-feed.ts`, `src/livestore-rebuild.ts`, `mods/fleet-view/livestore.js`.
- Tests: `test/services-backup.test.ts`, `test/livestore-backup.test.ts`, `test/services-page.test.ts`, `test/services-setup.test.ts`.
