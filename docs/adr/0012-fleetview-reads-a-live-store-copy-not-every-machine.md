# FleetView reads a live store, a copy of the ledgers, not every machine

Status: proposed. Planned in Task P10.SS1.SH1.T166 on 2026-12-19. The owner answered D1 to D10 that day. Spec: `.scratch/live-store/spec.md`.

The owner's words that day: "if it iwqas in a messaging servewr or a central database repository the information could be real time and easily managed and displayedf cutrting down on rendering times in these windows when a screen change occurs."

His answers, quoted exactly:

- D1: "NATS with JetStream on the Mac"
- D2: "A copy: the ledgers and plan.json stay the record"
- D3: "The window connects to the store itself over WebSocket"
- D4: "Draw the last values only, marked 'as of <time>', until the store is back"
- D5: "The watcher on each machine sends each new ledger record and plan change within a second, and replays from where it stopped after an outage"
- D6: "On the Mac in Docker, one copy restarted by Docker; the PC and ROG reach it over the network they already use"
- D7: "Decisions and Dashboard first, then the rest page by page"
- D8: "Yes: the window shows its own change at once; nothing else moves until the store is back"
- D9: "A WebSocket port on the Mac with TLS from the fleet's own CA (the one OmniRoute uses), home network and Tailscale only, a password per machine from fleetctl secret"
- D10: "The last values the window saved on disk, marked 'as of', replaced as soon as the store answers"
- P26.SS1.SH1.T1.D1, which replaces the TLS part of D9: "WebSocket without TLS on the Mac's Tailscale address only, a password per machine"

## What was the choice

Every FleetView window built every page by asking every machine itself (`fleetctl screen fleet`). Measured that day:

- Opening the window on the Decisions page took 34 s on the Mac and 80 to 86 s on the PC and the laptop.
- The Dashboard took 50 s on the Mac, with 72 programs on other machines, and 101 s on the laptop.
- The read behind them brought back 15.3 MB from 10 machines.
- Values on screen were up to about 3.5 minutes old.

The alternatives were:

- a message server that keeps values (NATS with JetStream);
- a central database (Postgres);
- a hub we write ourselves (a fleetctl service with SQLite);
- tuning the polling.

## Decision

1. **One live store on the Mac**: NATS with JetStream (D1), one key per thing a page shows, and a watch that pushes each change.
2. **The store is a copy** (D2). The ledgers and `plan.json` stay the record (ADR 0010). The store can be thrown away and rebuilt from them by `fleetctl livestore rebuild`.
3. **Each machine feeds only its own keys.** Its watcher sends each new ledger record and plan change from a kept position, so a break loses nothing.
4. **Each window connects to the store itself over WebSocket** (D3). It holds its pages' values in memory, and the store pushes each change to it. No per-machine helper process sits in between, and no page data is passed through files.
5. **While the store is down, pages draw their last values only, marked "as of <time>", until it is back** (D4). No page falls back to reading every machine.

## What it rules out

- A page draw that starts programs on other machines on a machine that has joined the store.
- Writing to the store instead of the ledger.
- A store on the PC or the laptop.
- Mixing old and live values on one page while the store is down.

## Consequences

- One new program runs on the Mac and has to be watched. `fleetctl doctor`, the Machines page and `fleetctl status` say whether each machine feeds it and how far behind it is.
- FleetView goes on the network for the first time. Two things must be proved on every machine before anything else is built:
  - the mod can be granted the network capability for the store's address;
  - its WebSocket can reach the store. (P26.SS1.SH1.T1 proved both; it found the WebSocket refuses the fleet CA, so the store's WebSocket has no TLS and listens on the Mac's Tailscale address only.)
- FleetView carries a small NATS client of its own, since no npm package runs in the mod runtime. fleetctl gains the NATS JavaScript client for the feeds.
- Values are designed per thing, never per fleet. The store's 1 MB message limit is a design rule, not a setting to raise.
- While the store is down, another machine's change does not show anywhere until it is back. That is the owner's choice (D4) over keeping a slow fallback.

## Optional backup (P27.SS1.SH2.T2)

- A backup is **optional**, never required. Without one, the live store stays as described above, healthy and without a warning.
- When a backup is configured (Mac primary, ROG backup), a strict majority of the three feeding machines decides a takeover using monotonic-clock leases, each store carries its fenced term (`_.term`) so a stale restarted container is rejected, the backup holds a running copy so each machine replays from the backup's cursor, the backup listens on its Tailscale address only, and windows find the active holder from `services.json` on their own disk without spawning a program.
- While no store answers or only one machine is left (no majority), D4 still applies: pages draw their last saved values marked "as of <time>".
