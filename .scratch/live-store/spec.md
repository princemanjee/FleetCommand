# Live store: FleetView's pages read live values from one place

Status: ready. D1 to D10 and P26.SS1.SH1.T1.D1 answered by the owner on 19 Dec (his words below); the P26 Tasks are set to todo.

Plan Task: P10.SS1.SH1.T166. This Task only plans: measure, grill, spec and tickets. Nothing is built in it beyond `scripts/measure-screens.ts`.
Owner's order, 19 Dec 12:15: "we need ot cdreate3 a datrabase or a messaging service/server that acfcepts values and stores values that dashboards and screens need ot look up and display information, awhat ever process is beingf used now sucks and details are not being displayed when needed and its slowing thigns down and everytim i click a screen it has ot make requests across all machines and is slowing things down as it has to parse dataa, if it iwqas in a messaging servewr or a central database repository the information could be real time and easily managed and displayedf cutrting down on rendering times in these windows when a screen change occurs."
Evidence: `measurements.md` in this folder. Questions: `decisions.md`. Decision record: ADR 0012. Terms: `GLOSSARY.md` (live store, live connection).

## Problem Statement

Every FleetView window builds every page by asking every machine itself. Measured on 19 Dec (`measurements.md`):

- Opening the window on the Decisions page takes 34 s on the Mac and 80 to 86 s on the PC and the ROG. The Dashboard takes 50 s on the Mac (83 fleetctl programs, 72 of them on other machines) and 101 s on the ROG. Tasks, Map and Spacedocks take 32 to 44 s on the Mac and 80 to 94 s on the PC and the ROG.
- The read behind them, `fleetctl screen fleet --snapshots`, reaches all 10 machines and brings back 15.3 MB of JSON, which the window then parses. Without snapshots it is still 24 s on the Mac and 36 s on the ROG.
- "Cold" happens every time the owner changes something from the window (Decide, Assign, Remove): every kept answer is dropped and the next page waits for a whole new fleet-wide read.
- Between changes, the window refreshes only after 10 times the last read's length, at most 3 minutes. With 24 to 34 s reads, **what is on screen is up to about 3.5 minutes old**.
- Each window (Mac, PC, ROG) runs the whole fan-out itself.
- What changes is small (one decision record is a few hundred bytes); what is read to show it is large.

## Solution

One **live store** on the Mac holds the values the pages show, one key per thing (a decision, a task, an agent, a machine's state). Each machine's watcher sends its own ledger records and plan changes into it within a second of their being written. Every FleetView window keeps one **live connection** to the store over WebSocket (D3): it holds the values its pages need in memory, the store pushes each change down that connection, and a page click draws from memory. A screen change starts no program and reads nothing from another machine.

```
 PC watcher ─┐                                          ┌──── WebSocket ──── PC window
 ROG watcher ┼─► live store (NATS JetStream, Docker  ───┼──── WebSocket ──── ROG window
 Mac watcher ┘    on the Mac; TCP for feeds,            └──── WebSocket ──── Mac window
                  WebSocket for windows)
   (ledger records, plan changes,       (one key per thing a page shows;
    agent and machine state)             each change pushed to every window)
```

The ledgers and `plan.json` stay the record (D2, ADR 0010). The store is a copy that can be rebuilt from them at any time. When the store is down, pages draw the last values only, marked "as of <time>", until it is back (D4); the window saves its last values on disk so that holds after a restart too (D10).

### The options compared

| | NATS with JetStream (chosen, D1) | Postgres | FleetCommand hub (fleetctl + SQLite) | Tune today's polling |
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
3. As the owner, I want my own change (Decide, Assign) on screen at once, without waiting for a fleet-wide read (while the store is down: D8).
4. As the owner, I want the pages to keep their last values, marked "as of <time>", when the Mac is off or the store restarts, until it is back (D4).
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

Round 1 asked on 19 Dec, round 2 the same day after D3 and D4 were answered. The owner's answers are quoted exactly; an open question is built as recommended until he answers it.

| Id | Key | Question | The owner's answer |
| --- | --- | --- | --- |
| D1 | live-store-kind | What holds the live values | "NATS with JetStream on the Mac" |
| D2 | live-store-record | Record or copy | "A copy: the ledgers and plan.json stay the record" |
| D3 | live-store-window | How a page gets the values | "The window connects to the store itself over WebSocket" |
| D4 | live-store-down | Pages while the store is down | "Draw the last values only, marked 'as of <time>', until the store is back" |
| D5 | live-store-feed | How the ledgers feed it | "The watcher on each machine sends each new ledger record and plan change within a second, and replays from where it stopped after an outage" |
| D6 | live-store-where | Where it runs | "On the Mac in Docker, one copy restarted by Docker; the PC and ROG reach it over the network they already use" |
| D7 | live-store-order | Which pages first | "Decisions and Dashboard first, then the rest page by page" |
| D8 | live-store-own-change | While down, does the window show its own change | "Yes: the window shows its own change at once; nothing else moves until the store is back" |
| D9 | live-store-reach | How the PC's and ROG's windows reach the store | "A WebSocket port on the Mac with TLS from the fleet's own CA (the one OmniRoute uses), home network and Tailscale only, a password per machine from fleetctl secret" (its TLS part replaced by P26.SS1.SH1.T1.D1) |
| D10 | live-store-opening | What a page shows before the store answers | "The last values the window saved on disk, marked 'as of', replaced as soon as the store answers" |
| P26.SS1.SH1.T1.D1 | live-store-window-tls | How the window reaches the store, after its WebSocket refused the fleet CA (replaces D9's TLS) | "WebSocket without TLS on the Mac's Tailscale address only, a password per machine" |

D3 and D4 were not the options recommended in round 1 (a view keeper writing page view files; this machine kept live from its own ledgers). The sections below follow the owner's answers; the view keeper and page view files are gone from the design.

Elected under the answers (obvious, not asked): the window's writes still go through fleetctl to the ledger (D2); the window reads its store password with `fleetctl secret get` at start and keeps it in memory only, as the Security tab reads secrets; no fallback to today's fleet-wide reads while the store is down (D4).

### The store (D1, D6)

- A NATS server with JetStream, in Docker on the Mac (`containers/live-store/`, `restart: unless-stopped`), its data in a Docker volume. It listens on the Mac's address the other machines already reach; nothing listens on the PC or the ROG.
- Buckets, one per kind of thing: `fleet` (each machine's state: version, reachable, watcher, stats), `agents`, `decisions` (held decisions and approvals), `tasks` (one key per task, the fields the pages show), `spacedocks`, `spend`, `log` (Ship's Log lines, a stream with a cap, not a bucket). Keys are `<machine>.<spacedock>.<id>`.
- A value is the one thing's fields, never a whole fleet; the 1 MB message limit is never approached.
- Two listeners: plain NATS (TCP) for the watchers' feeds, and a WebSocket listener for the windows (D3). The WebSocket listener has no TLS and listens on the Mac's Tailscale address only; Tailscale encrypts every packet (P26.SS1.SH1.T1.D1, which replaces D9's TLS: Herdr's WebSocket trusts only public CAs and refused the fleet CA on all three machines).
- Two users per machine, each password kept in `fleetctl secret` on that machine: a feed user that may write only keys under its own machine's name, and a window user that may only read and watch.
- `fleetctl livestore up|down|status` on the Mac; `fleetctl livestore join` on another machine makes its two users, stores their passwords and checks it can reach both listeners.

### The feed (D5)

- Each machine's watcher tails each spacedock's `.fleet/ledger/events.jsonl` from a kept position (`<fleet home>/live-store/positions.json`), turns each record into the keys it changes, and puts them. The position moves only after the store confirmed the put, so a break resends from there and nothing is lost; a record sent twice changes nothing (puts are by key).
- Plan changes: on a change to `plan.json` (its write time), the watcher puts every task whose fields differ from the last put (it keeps their hashes).
- Machine and agent state: the watcher already reads agents, bearings and stats every pass; it puts what changed.
- `fleetctl livestore rebuild [--machine <name>]` re-puts every key from the records. It is run twice in a row in its test; the second run changes nothing (ADR 0010).
- Containers (the Linux test fleets) feed like any machine. A machine with no key configured does not feed; nothing fails.

### The window's live connection (D3)

- FleetView opens one WebSocket to the store when the window starts, using the `websocket` module the Herdr mod runtime provides, and keeps it open. It speaks the NATS client protocol over it: connect with the machine's window user, read every key of the buckets its pages use once, then follow changes on the buckets' subjects. The protocol part is small and kept in one module (`mods/fleet-view/livestore.js`) with its own tests; no npm package runs in the mod runtime.
- The values live in memory in FleetView's one source of fleet data (`fleetData`, `spacedockData` in `mods/fleet-view/lib.js`), which pages already read. A pushed change updates memory and redraws the page on screen.
- The window saves the values it holds to `<fleet home>/live/last.json` (written whole, by rename) at most every 5 s, so a restart can show them at once (D10).
- A change made from the window still runs its fleetctl write; the write goes to the ledger, the watcher puts it, the store pushes it back. While the store is up the window also applies its own change at once (as it does today for a removed agent), so the owner never waits for the round trip.
- The connection drops and comes back on its own: on a break it tries again with a back-off (1 s, doubling, at most 30 s) and on reconnect reads every key once more.
- Two facts are proved first, by the first Task, on the Mac, the PC and the ROG, before anything depends on them: that FleetView can be granted the network capability for the store's address (the mod declares no capability today; `fetch`, `net` and `websocket` are capability-gated), and that its WebSocket can reach the store. If either fails, the finding goes back to the owner as a held decision before more is built.

### When the store is down (D4)

- When the connection is lost, every page keeps drawing the last values it holds and shows "as of <time>" (the time of the last change received) in its header, until the connection is back.
- No page falls back to today's fleet-wide reads; no other machine's change shows until the store is back.
- A change made from the window while the store is down: its own change shows at once, nothing else moves (D8). The write itself goes to the ledger as always and reaches the store when it is back.
- A window opened while the store is down draws from `live/last.json`, marked "as of" (D10). With no such file (a new machine) the page says the live store cannot be reached and draws nothing.
- When the store is back, the feeds resend from their positions, the window reads every key once, and the "as of" notes go.
- A machine with no store joined (a Linux test container, a new machine) keeps today's reads: the live connection is used only where `fleetctl livestore join` has run.

### The order (D7)

1. Shadow: the window's live connection fills memory while every page still reads the old way. A check (the screen check's headless draw, with a stand-in for the window's WebSocket) draws each page from both and lists differences until none remain on all three machines.
2. Decisions and the Dashboard read from the live connection.
3. Tasks, Map and Spacedocks.
4. Machines, Ship's Log, Topology, Bugs, Assimilations and Spend.
5. The fan-out refresh runs only on machines with no store joined.

### Targets

- A page click draws from the values in memory in under 200 ms on the Mac, the PC and the ROG.
- A change written on any machine shows on every window within 2 s while the store is up.
- No cross-machine program is started by a page draw while the store is up.
- A window opened while the store is up shows live values within 1 s.
- Measured with `scripts/measure-screens.ts` (extended to draw from the live connection) before and after, on all three machines.

## Testing Decisions

- A good test drives the real code paths with a stand-in store: a temporary NATS server started by the test (no Docker in tests), real ledgers in temporary folders, and the window's live client talking to that server's WebSocket listener.
- The feed: records appended, the store stopped and started, records appended while it is down; every key arrives once the store is back, and a record sent twice changes nothing.
- Rebuild run twice in a row changes nothing the second time; run against a copy of a real fleet home with before-and-after counts recorded (ADR 0010).
- The live client: connect, read every key, follow changes, a dropped connection retried with back-off, every key read again on reconnect; a wrong password or an unreachable store each give a plain sentence.
- FleetView: the store layer with values from the live connection, from `live/last.json`, and with neither; each page draws the same from the live connection as from today's reads (the screen check's recorders compare counts and rows).
- Down: the store stopped mid-run; pages keep their last values with "as of", no fleet-wide read starts, this window's own change shows (D8), and the note goes when the store is back.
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
- The FleetView mod runtime has `watchFolder`, file reads, `fetch`, `net` and a `websocket` module; network use is governed by the mod's `capabilities.network` policy, which FleetView does not declare today. D3's answer puts the window on the network, so proving that capability on all three machines is the first Task.
- NATS's WebSocket listener wants TLS unless `no_tls` is set; the store sets `no_tls` and binds the Mac's Tailscale address. P26.SS1.SH1.T1 found Herdr's WebSocket refuses the fleet CA (UnknownIssuer) even where the system trusts it; plain WebSocket worked on all three machines, median 52 to 59 ms.
- `screen fleet --snapshots` on the ROG was over 8 MiB already on 16 Dec (task P10.SS1.SH1.T109); it grows with every spacedock and ledger.
