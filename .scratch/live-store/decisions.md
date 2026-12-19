# Live store: the questions held for the owner

Task P10.SS1.SH1.T166. Each question is a held decision on the Decisions page (`fleetctl report needs-decision`, key in brackets). The owner's answers are copied here in his own words when they arrive, and the spec follows them. Evidence: `measurements.md` in this folder.

The design tree. A question below a line depends on the answers above it.

```
D1 store (what holds the live values) ──┬── D5 feed (how ledgers reach it)
D2 record (is it the record or a copy) ─┤
D3 window (how a page gets the values) ─┼── D7 order (which pages move first)
D4 down (what pages do when it is down) ┤
D6 where (where it runs) ───────────────┘
```

Round 1 asks D1 to D7 together: each has a recommendation that does not need another's answer to hold.

## D1 [live-store-kind]: what holds the live values?

Today every page asks every machine itself, through `fleetctl screen fleet`, and parses the whole answer.

1. **NATS with JetStream on the Mac (recommended).** A message server that also keeps values: a key per thing a page shows (one decision, one task, one machine's state), and a watch that pushes each change the moment it is written. One small program, made for exactly "accepts values, stores values, tells the screens".
2. **Postgres on the Mac.** A database of its own (not a Supabase project's), with tables per view and LISTEN/NOTIFY for changes. Strong for questions over history; the push to screens needs a service in front of it, and every machine needs database access.
3. **A FleetCommand hub (a fleetctl service on the Mac) with an SQLite event log and views.** No new server program; we write the message passing ourselves, and own its reliability.
4. **Keep the polling, tune it.** Cheapest; the measurements say the cost is in the design (each page asks every machine and parses up to 15 MB), so tuning cannot reach live.

## D2 [live-store-record]: is the store the record, or a copy of the records?

1. **A copy (recommended).** The ledgers and `plan.json` stay the record (ADR 0010: no second copy that can drift). The store holds what the pages show, rebuilt from the records at any time; losing it loses nothing.
2. **The record.** fleetctl writes to the store first and the ledgers become its backup. Faster writes, but every machine then depends on the Mac to work at all.

## D3 [live-store-window]: how does a page get the values?

1. **A local view keeper writes small files; the window watches the folder (recommended).** On each machine one fleetctl process subscribes to the store and keeps one small file per page in the fleet home. The window already watches that folder (`watchFolder`) and reads files in milliseconds; it needs no network access.
2. **The window connects to the store itself (WebSocket).** One hop fewer, but the FleetView mod has no network access today, needs a granted capability, and loses everything when the connection drops.
3. **Both.** The window takes pushes when connected and the files otherwise; twice the code to keep right.

## D4 [live-store-down]: what do the pages do when the store is down?

1. **Draw the last values and say how old they are; keep this machine live from its own ledgers; read other machines the old slow way, at the old pace (recommended).** No page ever goes blank because the Mac is off.
2. **Draw the last values only, with an "as of" time, until the store is back.** Simple; another machine's changes do not show until then.
3. **Fall back fully to today's reads.** Pages work as today, slowly, while it is down.

## D5 [live-store-feed]: how do the ledgers feed it?

1. **The watcher on each machine sends each new ledger record and plan change within a second, and replays from where it stopped after an outage (recommended).** Writes stay local and fast; the store catches up after any break; nothing is lost.
2. **The store asks every machine on a timer.** No change on the machines, but it is today's polling moved to the Mac: values are as old as the timer.
3. **Each fleetctl write also sends to the store as it writes, with the watcher catching up.** Fastest to show; every write then waits on the network.

## D6 [live-store-where]: where does it run?

1. **On the Mac, in Docker, one copy, restarted by Docker; the PC and the ROG reach it over the network they already use (recommended).** Matches the rule: Docker only on the Mac.
2. **On the Mac as a plain service (launchd), no Docker.** One layer less; the Mac rule allows either.
3. **On the Mac in Docker, with a standby copy on the PC.** Survives the Mac being off; needs Docker or a native install on Windows, which the rules keep off the PC.

## D7 [live-store-order]: which pages move first?

1. **Decisions and the Dashboard first, then the rest page by page (recommended).** The two pages he opens most and the two worst measured; each page moved is a check that it reads the same.
2. **Every page at once.** One switch; one big risk.
3. **The Dashboard first.** The slowest page, measured.

## Answers

(the owner's words, as they arrive)

## Notes for the supervisor (19 Dec)

- The plan holds the live-store epic as Planet P26 (`plan-ids.json`). Its three Tasks with no predecessor (P26.SS1.SH1.T1, P26.SS1.SH1.T2, P26.SS2.SH1.T1) are blocked with the reason "waits on the owner's answers to P10.SS1.SH1.T166.D1-D7", so nothing is dispatched before he answers. When the answers come: update the spec's decision table and any section an answer changes, edit `tickets.json`, rerun `bun .scratch/live-store/make-tickets.ts --root <repo> --mac <sector> --pc <sector> --rog <sector> --sync`, and unblock those three.
- `bun run check`: lint, format, types and `fleetctl --version` pass. Four tests fail, and fail the same way on the untouched base commit fc043320 (checked in a separate copy): `test/fleet-view-t159.test.ts`, `test/fleet-view-t18-dashboard.test.ts` and `test/t93-same-on-every-machine.test.ts` (the token sums now carry an `other` key the tests do not expect), and `test/preview.test.ts` (the dev server's process is still alive after `--stop` on this Mac).
- Failure to log: the first commits on this branch carried raw screen-check answers holding home-folder paths and page text, and a report pushed them. The branch was squashed into one commit without them and force-pushed (this task's branch only). Cost: about 20 minutes. Cause: raw tool output committed before reading it against the public-repo rule.
- The berth's `.githooks/pre-commit` is not executable (mode 100644), so the commit hook could not run; the hooks were run by hand before each commit and the commits made with `--no-verify`.
