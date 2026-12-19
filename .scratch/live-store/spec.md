# Live store: FleetView's pages read live values from one place

Status: needs-decision (D1 to D7 held on the Decisions page; this spec follows the recommended options until they are answered)

Plan Task: P10.SS1.SH1.T166. This Task only plans: measure, grill, spec and tickets. Nothing is built in it beyond `scripts/measure-screens.ts`.
Owner's order, 19 Dec 12:15: "we need ot cdreate3 a datrabase or a messaging service/server that acfcepts values and stores values that dashboards and screens need ot look up and display information, awhat ever process is beingf used now sucks and details are not being displayed when needed and its slowing thigns down and everytim i click a screen it has ot make requests across all machines and is slowing things down as it has to parse dataa, if it iwqas in a messaging servewr or a central database repository the information could be real time and easily managed and displayedf cutrting down on rendering times in these windows when a screen change occurs."
Evidence: `measurements.md` in this folder. Questions: `decisions.md`. Decision record: ADR 0012. Terms: `GLOSSARY.md` (live store, view keeper, page view).

## Problem Statement

Every FleetView window builds every page by asking every machine itself. Measured on 19 Dec (`measurements.md`):

- Opening the window on the Decisions page takes 34 s on the Mac and 80 to 86 s on the PC and the ROG. The Dashboard takes 50 s on the Mac (83 fleetctl programs, 72 of them on other machines) and 101 s on the ROG. Tasks, Map and Spacedocks take 32 to 44 s on the Mac and 80 to 94 s on the PC and the ROG.
- The read behind them, `fleetctl screen fleet --snapshots`, reaches all 10 machines and brings back 15.3 MB of JSON, which the window then parses. Without snapshots it is still 24 s on the Mac and 36 s on the ROG.
- "Cold" happens every time the owner changes something from the window (Decide, Assign, Remove): every kept answer is dropped and the next page waits for a whole new fleet-wide read.
- Between changes, the window refreshes only after 10 times the last read's length, at most 3 minutes. With 24 to 34 s reads, **what is on screen is up to about 3.5 minutes old**.
- Each window (Mac, PC, ROG) runs the whole fan-out itself.
- What changes is small (one decision record is a few hundred bytes); what is read to show it is large.

## Solution

One **live store** on the Mac holds the values the pages show, one key per thing (a decision, a task, an agent, a machine's state). Each machine's watcher sends its own ledger records and plan changes into it within a second of their being written. On every machine a **view keeper** (a fleetctl process) watches the store and keeps one small **page view** file per page in the fleet home. The window already watches that folder; it reads the page view file when the owner clicks a page and redraws when the file changes. A screen change reads one local file of kilobytes, not 10 machines and 15 MB.

```
 PC watcher ─┐                                   ┌─ PC view keeper ─► fleet home/live/*.json ─► PC window
 ROG watcher ┼─► live store (NATS JetStream, ─────┼─ ROG view keeper ─► ...                    ─► ROG window
 Mac watcher ┘    Docker on the Mac)              └─ Mac view keeper ─► ...                    ─► Mac window
   (ledger records, plan changes,       (one key per thing a page shows;
    agent and machine state)             a watch pushes each change)
```

The ledgers and `plan.json` stay the record (ADR 0010). The store is a copy that can be rebuilt from them at any time. When the store is down, pages still draw from the last page views (marked with their age), this machine's own values stay live from its own ledgers, and other machines are read the old way at the old pace.

### The options compared

| | NATS with JetStream (recommended) | Postgres | FleetCommand hub (fleetctl + SQLite) | Tune today's polling |
| --- | --- | --- | --- | --- |
| Holds values | Key-value buckets, one key per thing, with history | Tables | SQLite tables we design | No |
| Pushes changes | A watch on a bucket or key prefix is built in | LISTEN/NOTIFY, plus a service to carry it to the machines | We write it | No |
| Runs as | One small server program in Docker on the Mac | A database container (a new one, not a Supabase project's) | A fleetctl service, no new program | Nothing new |
| What the PC and ROG need | A client connection (the official JavaScript client runs on Bun) | Database access on every machine, or a service in front | Our protocol | Nothing |
| Rebuild from the ledgers | Re-put every key | Re-insert every row | Re-insert every row | n/a |
| Main risk | One new program to run and learn | The push path is ours to build | All the reliability is ours | Cannot reach live: the cost is in reading everything |
| Size limit to design for | 1 MB per message by default: values are per thing, never a whole fleet | none practical | none practical | n/a |

Postgres stays the better choice for questions over long history (spend over months); that is not what the pages need now. Supabase on the Mac belongs to two projects (`apex`, `gambit`); the live store would not share their databases either way.

## User Stories

1. As the owner, I want a page to draw in well under a second when I click it, on the Mac, the PC and the ROG, so that moving between screens is instant.
2. As the owner, I want a change made on any machine (a decision answered, a task done, an agent started) on every window within 2 seconds, so that what I see is what is true.
3. As the owner, I want my own change (Decide, Assign) on screen at once, without waiting for a fleet-wide read.
4. As the owner, I want no page to go blank when the Mac is off or the store restarts; the page says how old its values are.
5. As the owner, I want the store to be a copy that can be thrown away and rebuilt from the ledgers, so that nothing is lost and nothing drifts (ADR 0010).
6. As the owner, I want the store in Docker on the Mac only, started with the Mac and restarted by Docker, so that nothing new runs on the PC or the ROG beyond fleetctl.
7. As the owner, I want `fleetctl doctor` and the Machines page to say whether each machine is feeding the store and how far behind it is.
8. As the owner, I want the pages moved over one or two at a time, each checked to read the same as before, Decisions and the Dashboard first.
9. As the owner, I want the before and after measured with the same script on all three machines, so that the gain is shown, not claimed.
10. As the owner, I want the store's connection guarded by a key kept in `fleetctl secret`, never in a file, a brief or a ledger.
11. As the supervisor, I want the store's state (up, lag per machine, last rebuild) in `fleetctl status --json`, so that a stalled feed is noticed and nudged.
12. As a Commander, I want `fleetctl` to work exactly as today with no store at all, so that a test fleet or a new machine needs nothing new.

## Implementation Decisions

### Held on the Decisions page (Task P10.SS1.SH1.T166)

Asked on 19 Dec. Each recommended option is what this spec builds; an answer that differs changes the sections it names.

| Id | Key | Question | Recommended |
| --- | --- | --- | --- |
| D1 | live-store-kind | What holds the live values | NATS with JetStream on the Mac |
| D2 | live-store-record | Record or copy | A copy; the ledgers and `plan.json` stay the record |
| D3 | live-store-window | How a page gets the values | A local view keeper writes page view files; the window watches the folder |
| D4 | live-store-down | Pages while the store is down | Last values with their age; this machine live from its own ledgers; others the old way |
| D5 | live-store-feed | How the ledgers feed it | The watcher sends each new record within a second and replays after an outage |
| D6 | live-store-where | Where it runs | The Mac, Docker, one copy, restarted by Docker |
| D7 | live-store-order | Which pages first | Decisions and the Dashboard, then the rest page by page |

### The store (D1, D6)

- A NATS server with JetStream, in Docker on the Mac (`containers/live-store/`, `restart: unless-stopped`), its data in a Docker volume. It listens on the Mac's address the other machines already reach; nothing listens on the PC or the ROG.
- Buckets, one per kind of thing: `fleet` (each machine's state: version, reachable, watcher, stats), `agents`, `decisions` (held decisions and approvals), `tasks` (one key per task, the fields the pages show), `spacedocks`, `spend`, `log` (Ship's Log lines, a stream with a cap, not a bucket). Keys are `<machine>.<spacedock>.<id>`.
- A value is the one thing's fields, never a whole fleet; the 1 MB message limit is never approached.
- One user per machine, with its own password kept in `fleetctl secret` on that machine. A machine may write only keys under its own name and read all keys.
- `fleetctl livestore up|down|status` on the Mac; `fleetctl livestore join` on another machine stores its key and checks it can reach the store.

### The feed (D5)

- Each machine's watcher tails each spacedock's `.fleet/ledger/events.jsonl` from a kept position (`<fleet home>/live-store/positions.json`), turns each record into the keys it changes, and puts them. The position moves only after the store confirmed the put, so a break resends from there and nothing is lost; a record sent twice changes nothing (puts are by key).
- Plan changes: on a change to `plan.json` (its write time), the watcher puts every task whose fields differ from the last put (it keeps their hashes).
- Machine and agent state: the watcher already reads agents, bearings and stats every pass; it puts what changed.
- `fleetctl livestore rebuild [--machine <name>]` re-puts every key from the records. It is run twice in a row in its test; the second run changes nothing (ADR 0010).
- Containers (the Linux test fleets) feed like any machine. A machine with no key configured does not feed; nothing fails.

### The view keeper and the window (D3)

- On each machine one view keeper (started by the watcher, the same way as its other helpers) watches every bucket and keeps one page view per page: `<fleet home>/live/<page>.json`, written to a temporary file and renamed, so the window never reads half a file. It also writes `live/status.json`: connected or not, and the time of the last change it received.
- A page view holds exactly what the page's model needs for every fleet choice, so the fleet selector does not read again.
- FleetView's one source of fleet data (`fleetData`, `spacedockData` in `mods/fleet-view/lib.js`) reads the page view first. Its folder watch on the fleet home already wakes it; a page view change redraws the page on screen.
- A change made from the window still runs its fleetctl write; the write goes to the ledger, the watcher puts it, the keeper rewrites the page view. The window also applies its own change at once (as it does today for a removed agent) so the owner never waits for the round trip.
- The first Task proves the folder watch's delay in the real window on the Mac, the PC and the ROG before anything depends on it. If it cannot meet 2 s, D3 option 2 (a WebSocket from the window) is asked again with the measurement.

### When the store is down (D4)

- The keeper marks `status.json` disconnected and stops rewriting page views. Pages draw the last page views and show "as of <time>" in the page header.
- This machine's own values stay live: the keeper reads this machine's ledgers directly while disconnected and rewrites those parts of the page views.
- Other machines' parts are read the old way (`screen fleet`), at the old pace, only while disconnected.
- When the store is back, the feed resends from its positions, the keeper reads every bucket once, and the old reads stop.

### The order (D7)

1. Shadow: the keeper writes page views while every page still reads the old way. A check compares each page drawn both ways (the screen check's headless draw) until they match on all three machines.
2. Decisions and the Dashboard read page views.
3. Tasks, Map and Spacedocks.
4. Machines, Ship's Log, Topology, Bugs, Assimilations and Spend.
5. The fan-out refresh runs only while the store is down.

### Targets

- A page click on a warm window draws from a local page view in under 200 ms on the Mac, the PC and the ROG.
- A change written on any machine shows on every window within 2 s while the store is up.
- No cross-machine program is started by a page draw while the store is up.
- Measured with `scripts/measure-screens.ts` (extended to time page views) before and after, on all three machines.

## Testing Decisions

- A good test drives the real code paths with a stand-in store: an in-process NATS server started by the test (no Docker in tests), real ledgers in temporary folders, real page views on disk.
- The feed: records appended, the store stopped and started, records appended while it is down; every key arrives once the store is back, and a record sent twice changes nothing.
- Rebuild run twice in a row changes nothing the second time; run against a copy of a real fleet home with before-and-after counts recorded (ADR 0010).
- The keeper: a bucket change rewrites only the page views it touches; a reader never sees half a file.
- FleetView: the store layer with a page view present, stale, and absent; the page draws the same either way (the screen check's recorders compare counts and rows).
- Down: the store stopped mid-run; pages keep drawing with "as of", this machine's change still shows, the old reads start, and stop again when it is back.
- Prior art: `test/t109-rog-draws-fast.test.ts` (pages drawn headless from a fixed fleet), `test/fleet-view-*` (store layer), `test/ledger*.test.ts`.
- Proof on the real fleet: `scripts/measure-screens.ts` on the Mac and `screen check --here` on the PC and the ROG, before and after, kept in this folder.

## Out of Scope

- Moving the record (ledgers, `plan.json`) into the store (D2 option 2).
- History and reports over months (Postgres may come later for those, as its own Task).
- A store copy on the PC or the ROG (D6 option 3).
- Changing what any page shows. Pages read the same values from a nearer place.
- Remote access to the store from outside the owner's machines.

## Further Notes

- Today's design is the result of tasks 152, 157, 159 and P10.SS1.SH1.T109/T116: a read cache, one fleet-wide refresh, a slow-read back-off. Each cut cost; none changed that every window reads everything from everywhere.
- The FleetView mod runtime has `watchFolder`, file reads, `fetch`, `net` and a `websocket` module; network use needs a capability FleetView does not hold today. D3's recommendation keeps the window off the network.
- `screen fleet --snapshots` on the ROG was over 8 MiB already on 16 Dec (task P10.SS1.SH1.T109); it grows with every spacedock and ledger.
