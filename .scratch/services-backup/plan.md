# P27.SS1.SH2.T2: Backup takeover, sync, and hand-back plan

Draft for supervisor approval before building. Machine names in examples are `mac` (primary), `rog` (backup), and `pc` (witness).

## Goals & constraints

1. **Optional backup.** A service with `backup: null` (including the live store) stays exactly as it is today: healthy, no failover machinery, no warning.
2. **Never two in charge; nothing lost.** At most one machine holds the active role for a service at any moment, and changes written while the backup is in charge reach the primary before hand-back completes.
3. **Live store first.** The live store (`livestore`, ADR 0012) is the first service supported, with `mac` as primary and `rog` as backup in production. **Nothing is turned on for the owner's real store in this task**; everything is built and proved with throwaway stores, homes, and containers on other names and ports, removed afterwards.
4. **One machine name everywhere.** On the Services page, every read (`list`, `choices`, `here`, `active`, `saw`) maps names through `fleetNameOf()` / `hereIn()` so this machine never appears as `macos` in one read and its fleet name in another.

## 1. Who decides the primary is gone (majority vote)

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
- **Term ordering:** higher `term` always wins when two copies of `services.json` meet (tie broken deterministically by `holder`, never wall-clock time). Each voter persists `{ term, votedFor }` on disk so a restart cannot double-vote in the same term.
- **Trigger:** a backup probes the current `holder`. After consecutive failures (default 3 misses, e.g. 15 s total), the backup asks the other voters via `fleetctl services vote`:
  - "Can you reach `<holder>` right now? Will you grant term `T + 1` to `<backup>`?"
- **Independent check:** every voter probes `<holder>` itself before voting — it never trusts the requester's claim alone.
- **Network split between primary and backup:**
  - The witness (`pc`) breaks the tie.
  - If `pc` sees `mac` up → `pc` denies `rog`'s vote. `rog` stays at 1 of 3 (< 2) and does **not** take over. `mac` keeps majority with `pc` (2 of 3) and stays in charge.
  - If `pc` sees `mac` down and `rog` up → `pc` grants `rog`'s vote. `rog` has 2 of 3, increments `term` to `T + 1`, starts its store, and takes over.
- **Primary self-fence:** if the current holder cannot confirm it still sees a majority of voters on its renewal check, it steps down (marks itself paused/fenced rather than accepting the active role). Combined with quorum, two machines can never hold the active role simultaneously.

## 2. What happens when only one machine is left

- A lone machine has only **1 of 3** votes (< quorum).
- **If the lone machine is the backup:** it does **not** promote itself, because it cannot distinguish "primary is down" from "I am cut off from the other two." It stays standing by, and the Services page shows `standing by: only 1 of 3 machines reachable (need 2 to take over)`.
- **If the lone machine is the primary:** it cannot renew its majority lease, so it reports `no majority (1 of 3 reachable)` and does not start a new term. For the live store, windows keep ADR 0012 D4 (last saved values marked `as of <time>`) until a store answers again.
- No automatic single-machine promotion; a manual override flag (`--force`) is left out unless the supervisor asks for one.

## 3. What each machine and window does at failover

**Backup (`rog`), once it holds quorum:**
1. Persist `term = T + 1`, `votedFor = rog`.
2. Start its pre-created container/service (for the live store: the backup NATS container configured with the same `users.conf` bcrypt hashes, no plaintext passwords).
3. Update `services.json`: `active = { holder: "rog", term: T + 1, since_ms, reason: "<primary> stopped answering; <k> of <N> agreed" }`, bump `changed.rev`.
4. Push `services.json` to every reachable machine (`syncList`).
5. Feed its local watcher into its own store from the kept cursor position.

**Other machines (`pc`, witness):**
1. Receive the new `active` via `services.json` (or when probing the old primary fails).
2. Re-point their watcher to `active.holder` (`rog`), keeping their cursor position — every record written during the outage replays immediately into the backup store.

**FleetView windows:**
1. Keep drawing last saved values marked `as of <time>` (ADR 0012 D4) during the switchover.
2. Read the current `active.holder` from `fleetctl services list --json` / `livestore status`.
3. Reconnect WebSocket to `ws://<holder>:<port>` using the existing `livestore-window` secret (same bcrypt hash on both stores, no re-join needed), then show live values again.

**Services page:**
- Shows who is in charge (`active.holder`), whether it is the `primary` or `backup`, and why (`active.reason`).
- Shows one consistent machine name everywhere (via `fleetNameOf()` / `hereIn()`).

## 4. Sync and hand-back when the primary returns

When `mac` (the configured `primary`) comes back online and sees `active.holder === "rog"` with `term >= localTerm`:

1. **Stay standby first.** `mac` does **not** grab control. It starts its local store in catch-up mode (not advertised as `active.holder`).
2. **Catch up.** `mac` copies every key/value currently in `rog`'s `fleet` bucket (and any other live-store bucket) into `mac`'s store, recording the backup's sequence/revision watermark. Because the live store is a copy of the ledgers and `plan.json` (ADR 0012 D2), this is direct KV copy + watcher cursor replay.
3. **Final delta & quiesce.** `mac` asks `rog` to hand back (checked with quorum: `mac` and `rog` both up = 2 of 3). `rog` pauses taking the active role, sends any keys updated after the step-2 watermark, and waits for `mac` to confirm receipt up to the final sequence number.
4. **Atomic hand-back.**
   - `rog` stops serving as active (container stopped, volume kept).
   - `mac` increments `term` to `T + 2`, writes `active = { holder: "mac", term: T + 2, since_ms, reason: "mac (primary) synced and took back control from rog" }`, bumps `changed.rev`, and pushes `services.json` to all reachable machines.
5. **Re-point.** Every machine's watcher and every window re-point back to `mac`. Any write queued during the brief switchover replays from each watcher's cursor.
6. **Failure safety.** If sync or hand-back fails at any step, `rog` stays `active.holder`, `mac` stays standby, and the reason is recorded and shown on the Services page.

## 5. Planned module seams & tests

- `src/services-backup.ts` (or inside existing `src/services-setup.ts` / `src/services-store.ts` to stay within the file list): pure election/quorum/term state machine (`decideVote`, `mergeActive`, `canTakeOver`, `canHandBack`, `activeSummary`), persisted voter state, and the failover/hand-back runner.
- `src/livestore-backup.ts` (or in `src/livestore-nats.ts` / `src/live-store-cli.ts`): KV snapshot copy between two NATS stores (with watermark delta for hand-back), backup container config sync (`users.conf` hashes only), and active-host resolution for watchers/windows.
- `src/services-cli.ts`, `src/services-fleet.ts`, `src/services.ts`: `services vote` / `services failover` / `services handback` commands, `active` field in `services list --json`, and consistent `fleetNameOf()` naming.
- `mods/fleet-view/servicesview.js`: display who is in charge and why, and use one consistent machine name everywhere.
- `docs/adr/0012-fleetview-reads-a-live-store-copy-not-every-machine.md`: note the optional backup on another machine (Mac primary, ROG backup) while preserving D2 and D4.
- Tests: `test/services-backup.test.ts`, `test/livestore-backup.test.ts`, `test/services-page.test.ts`, `test/services-setup.test.ts`.
