# FleetView reads a live store, a copy of the ledgers, not every machine

Status: proposed. Planned in Task P10.SS1.SH1.T166 on 2026-12-19; waits on the owner's answers to D1 to D7 on the Decisions page. Spec: `.scratch/live-store/spec.md`.

The owner's words that day: "if it iwqas in a messaging servewr or a central database repository the information could be real time and easily managed and displayedf cutrting down on rendering times in these windows when a screen change occurs."

## What was the choice

Every FleetView window built every page by asking every machine itself (`fleetctl screen fleet`). Measured that day: the Decisions page took 34 s to draw cold on the Mac, the Dashboard 50 s with 72 programs on other machines, and the read behind them brought back 15.3 MB from 10 machines. Values on screen were up to about 3.5 minutes old.

The alternatives were:

- a message server that keeps values (NATS with JetStream);
- a central database (Postgres);
- a hub we write ourselves (a fleetctl service with SQLite);
- tuning the polling.

## Decision

1. **One live store on the Mac, in Docker**: NATS with JetStream, one key per thing a page shows, and a watch that pushes each change.
2. **The store is a copy.** The ledgers and `plan.json` stay the record (ADR 0010). The store can be thrown away and rebuilt from them by `fleetctl livestore rebuild`.
3. **Each machine feeds only its own keys.** Its watcher sends each new ledger record and plan change within a second, from a kept position, so a break loses nothing.
4. **The window never talks to the store.** On each machine a view keeper writes one small page view file per page in the fleet home; the window watches that folder and reads the file.
5. **A store that is down never blanks a page.** Pages show the last page views with their age, this machine stays live from its own ledgers, and other machines are read the old way until the store is back.

## What it rules out

- A page draw that starts programs on other machines while the store is up.
- Writing to the store instead of the ledger.
- A store on the PC or the ROG.
- The FleetView mod opening network connections for page data.

## Consequences

- One new program runs on the Mac and has to be watched: `fleetctl doctor`, the Machines page and `fleetctl status` say whether each machine feeds it and how far behind it is.
- fleetctl gains a dependency on the NATS JavaScript client. fleetctl with no store configured behaves as before.
- Values are designed per thing, never per fleet: the store's 1 MB message limit is a design rule, not a setting to raise.
- A store kind other than NATS (if the owner picks one on D1) keeps points 2 to 5 unchanged; only point 1 and the feed's client change.
