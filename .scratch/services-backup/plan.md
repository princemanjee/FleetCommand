# P27.SS1.SH2.T2: the backup takes over, syncs and hands back

Approved by the supervisor on 26 Dec 2026 with corrections 1 to 6. Changed the same day after the review of 6bf7b9cd (messages 7 to 14): the rules were there, but nothing ran them. This is the design as it is built. Machine names in examples: `mac` (primary), `rog` (backup), `pc` (the third machine).

## The rules that stay

1. A backup is an option. A service without one, the live store too, stays exactly as it is: no loop, no guard, no warning.
2. Never two in charge at once. Nothing written meanwhile is lost.
3. A takeover needs a majority of the voters. With two machines there is none, so the live store takes no backup before three machines have joined, and the page says why.
4. No force option.
5. Nothing is turned on for the owner's own store. All proofs use throwaway stores, homes and containers.
6. One name for a machine everywhere on the Services page.

## Who runs it

**The feeds' thread of the watcher** (`src/feeds.ts`), on every machine that joined the store. Not the watcher's own loop: git holds that up for seconds at a time (one block was measured at 7 s), and a lease cannot wait for it. The loop is `src/livestore-keeper.ts`. It reads the live store's row in `services.json`; without a backup there it does nothing.

The row carries what every voter must agree on, so no machine works it out for itself:

```json
"backup": "rog",
"voting": {
  "voters": ["mac", "pc", "rog"],
  "lease_ms": 30000,
  "stores": { "mac": { "host": "100.x", "tcpPort": 4222, "wsPort": 8080 }, "rog": { "host": "100.y", "tcpPort": 4222, "wsPort": 8080 } }
}
```

## The lease

- **Clock:** `src/steady-clock.ts`, the time since the machine started, sleep included. `performance.now()` stands still while a Mac sleeps, and it starts at 0 in every process, so a vote given by one process meant nothing to the next.
- **A voter's promise** is on disk (written and flushed) before it is given: "until this time I give the store to nobody else". The primary's terms are odd and the backup's even, so two machines can never hold the same term, also after a voter lost its memory.
- **The holder** counts up a number in the store (`charge` bucket, `_.lease`). Each voter sees it over its own connection to the store, makes its promise, and answers with that number. When a majority answered, the holder may serve until *the moment it gave out that number* plus the lease, less a guard. If the answers do not come that way, it asks for them over the fleet's own connection.
- **The store stops by itself.** Its container runs `containers/live-store/guard.sh`, which starts the server in one of two ways: *active* (every feed and window may sign in) or *standby* (only the two keepers may). It is active only until a time the holder wrote into a shared folder, in the container's own clock. So when fleetctl is dead or frozen, the store goes to standby on its own and drops every connection. The time is counted from a clock reading the holder took *before* it asked, so a late or frozen writer can never lengthen it.
- **A feed checks too.** It counts a write as done only while it has seen the lease renewed recently enough. A write to a store that was frozen or whose machine slept is not counted, its position does not move, and the feed sends it again to the store in charge.
- **A damaged or missing voter file** is never read as "free". That voter gives nothing for a whole lease and keeps the highest term it can still find.

## Taking over

1. The backup's loop no longer gets into the store in charge, three times in a row.
2. It asks the voters over the fleet's own connection (`fleetctl services vote`). Each voter tries the holder itself and never takes the asker's word. It refuses while the holder answers it, or while its own promise to the holder still runs. Each voter is asked over a connection of its own: a frozen machine held up every question on a shared one for 45 s. A voter with no record begins to wait its whole lease as soon as it knows of the backup, not at the first question.
3. With a majority the backup's store goes active under the new term.
4. The feeds and windows follow: each machine's loop writes who is in charge into `live-store/charge.json`, which both read from disk.

A machine whose copy never finished does not ask. One whose copy is older than the last term waits longer, so the machine with the newer copy goes first.

**Only the network between primary and backup is cut:** the third machine still reaches the primary and refuses. The primary keeps two of three.

**One machine left:** no majority. The store goes to standby, also when that machine is the primary; pages keep the last values marked "as of" (ADR 0012, D4), and the page says why.

## The copy, and nothing lost

- The machine in standby copies all the time from the store in charge: every bucket and the Ship's Log. A first or broken-off copy is whole, and it also removes keys the source no longer has.
- After every confirmed batch each feed writes its position into the store (`<machine>.cursor`): how far each ledger was read, and a mark for each plan. The copy reads these positions first and writes them last, so a copy never claims more than it holds.
- When the store in charge changes, a feed takes the position *that store* holds for it and sends everything after it again. For a plan whose mark differs, it compares with what the store holds and also deletes what is gone.

## Handing back

1. The primary comes back in standby. It copies until nothing is missing, and stays that way for one lease.
2. It says so in the store in charge. The backup checks that this is fresh, puts its own store in standby, and waits until the container says it is.
3. Only then the backup tells the voters that it gave up its term. A voter that does not hear it waits until its promise ends.
4. The primary copies the last changes and asks the voters for the next term.

There is no "resume". If the primary fails after step 2, or its answers are lost, the backup asks for a new term like anyone else, and the voters give it only when no promise to the primary runs. Two in charge would need two majorities at the same time.

## Turning it on (not done in this Task)

`fleetctl livestore backup <machine>` on the primary, and `fleetctl livestore backup none` to turn it off. It makes a keeper user on both machines (`fleetctl secret`, a name for each: the fleet shares its secrets and keeps the newest of two values under one name; the command itself sends only hashes), starts both stores with the guard, and gives the row to every machine. On the page the live store stays locked, with this command as the way.

## Known limits

- A Docker VM that sleeps with its Mac does not count the sleep. For a moment after the Mac wakes, its store may still accept a sign-in. The keeper on the Mac counts the sleep and puts the store in standby at once, and a feed does not count a write made then.
- A watcher that is started again goes on under the lease its machine still has, but counts it from the restart, not from the last answer of the voters: it does not know when that was. The container's own clock normally ends the lease in time. That clock stops while the Mac sleeps, so when the watcher was started again just before its Mac went to sleep, the keeper may put the store in standby later after the wake than it should, by at most the time between the last answer and the restart.
- A backup in charge while the primary is off has the primary's changes only up to its last copy. The rest is in the primary's own ledger and comes when it is back.
- If the watchers of two of the three machines are off and neither machine can be reached, the store stops. That is the price of rule 2.

## Proof

`dev/p27-sh2-t2-three-machines.ts`: three Linux containers with their own herdr-core, fleetctl and fleet home, joined over SSH, and a store container beside two of them. It stops, freezes and cuts real programs and networks and hands nothing in. An observer writes down every second which stores accept a feed. Steps: the four of the Task, the holder frozen past its lease and woken, the store running while its fleetctl is dead, the primary lost in the middle of the hand-back, and the backup taken away.

`dev/p27-sh2-t2-services-window.ts`: the real Herdr window, never shown, with Machines > Services open while a throwaway primary is killed and comes back.

Tests: `test/services-backup.test.ts` (the voter's rules), `test/livestore-backup.test.ts` (copy, positions, fence, the loop against real stores), `test/services-page.test.ts`.
