# Live store: the questions held for the owner

Task P10.SS1.SH1.T166. Each question is a held decision on the Decisions page (`fleetctl report needs-decision`, key in brackets). The owner's answers are copied here in his own words when they arrive, and the spec follows them. Evidence: `measurements.md` in this folder.

The design tree. A question below a line depends on the answers above it.

```
D1 store (what holds the live values) ──┬── D5 feed (how ledgers reach it)
D2 record (is it the record or a copy) ─┤
D3 window (how a page gets the values) ─┼── D7 order (which pages move first)
D4 down (what pages do when it is down) ┤
D6 where (where it runs) ───────────────┘

after D3 "over WebSocket" and D4 "last values only":
D3 + D4 ── D8 own change while down (does the window show its own change)
D3 ────── D9 reach (how the window on the PC and ROG reaches the Mac's store)
D3 + D4 ── D10 opening (what the window shows before the store answers)
```

Round 1 asked D1 to D7 together: each has a recommendation that does not need another's answer to hold. Round 2 (D8 to D10) asks what the answers to D3 and D4 opened up; D5 to D7 were answered with round 1.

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

## Round 2

### D8 [live-store-own-change]: while the store is down, does the window show a change made in it?

D4's answer keeps pages on their last values until the store is back. A scenario: the Mac is off; on the PC the owner answers a decision. The write goes to the PC's ledger as always; it reaches the store when the store is back.

1. **The window shows its own change at once; nothing else moves until the store is back (recommended).** The decision leaves the PC's Decisions page when he answers it, as the window already does for a removed agent; other machines' changes wait. Without this, an answered decision stays on screen and invites a second answer.
2. **Nothing moves, not even his own change, until the store is back.** Exactly "the last values only"; the answered row stays, marked "as of".

### D9 [live-store-reach]: how does the window on the PC and the ROG reach the store on the Mac?

D3's answer has each window open a WebSocket to the store. The store's WebSocket wants TLS unless told not to.

1. **A WebSocket port on the Mac, TLS with the fleet's own CA (the one OmniRoute already uses), reachable on the home network and Tailscale only, each machine with its own password from `fleetctl secret` (recommended).** Nothing readable on the network; nothing new to trust.
2. **The same port without TLS, home network and Tailscale only.** Simpler; anyone on the network could read the values and the password.
3. **No open port: each machine's fleetctl forwards a local port to the Mac over SSH, and the window connects to localhost.** Nothing exposed; one more process per machine that has to stay up.

### D10 [live-store-opening]: what does a page show when the window opens, before the store has answered?

1. **The last values the window saved on disk, marked "as of", replaced as soon as the store answers (recommended).** Every page draws at once, also after a restart while the store is down (D4 needs the last values to be on disk anyway).
2. **Nothing until the store answers (expected under a second).** No old values ever on screen; a blank page whenever the store is slow or down.

## Answers

The owner's words, from the Decisions page (relayed by the First Mate, inbox message 0001, and read from the plan's held decisions):

- **D1** (19 Dec 20:17 UTC): "NATS with JetStream on the Mac"
- **D2** (19 Dec 20:17 UTC): "A copy: the ledgers and plan.json stay the record"
- **D3** (19 Dec 20:17 UTC): "The window connects to the store itself over WebSocket"
- **D4** (19 Dec 20:18 UTC): "Draw the last values only, marked 'as of <time>', until the store is back"
- **D5** (19 Dec 20:19 UTC): "The watcher on each machine sends each new ledger record and plan change within a second, and replays from where it stopped after an outage"
- **D6** (19 Dec 20:19 UTC): "On the Mac in Docker, one copy restarted by Docker; the PC and ROG reach it over the network they already use"
- **D7** (19 Dec 20:20 UTC): "Decisions and Dashboard first, then the rest page by page"
- **D8** (19 Dec 20:31 UTC): "Yes: the window shows its own change at once; nothing else moves until the store is back"
- **D9** (19 Dec 20:31 UTC): "A WebSocket port on the Mac with TLS from the fleet's own CA (the one OmniRoute uses), home network and Tailscale only, a password per machine from fleetctl secret"
- **D10** (19 Dec 20:32 UTC): "The last values the window saved on disk, marked 'as of', replaced as soon as the store answers"

D3 and D4 are not the options recommended in round 1; the spec, ADR 0012 and the tickets now follow them. D5 to D7 are the recommended options, which the spec already built, so only the record changed. D4 to D7 were answered in the plan but not named in the inbox messages (0001, 0002); message 0002 asked to keep D4 to D7 waiting, but the owner had already answered them.

### Elected here (obvious under the answers, recorded in the spec)

- The window's writes still go through fleetctl to the ledger (follows D2).
- The window reads its store password with `fleetctl secret get` when it starts and keeps it in memory only (the Security tab already reads secrets this way).
- No per-machine view keeper and no page view files (D3 replaced them).
- No fallback to today's fleet-wide reads while the store is down (D4).

## Notes for the supervisor, inbox 0006 (19 Dec)

- P26.SS1.SH1.T1 found Herdr's WebSocket refuses the fleet CA on all three machines. The owner answered its held decision P26.SS1.SH1.T1.D1 (20:47 UTC): "WebSocket without TLS on the Mac's Tailscale address only, a password per machine". It replaces D9's TLS; the home network goes too (Tailscale only). Recorded verbatim in the spec and ADR 0012; P26.SS1.SH1.T2, T3 and P26.SS3.SH1.T1 changed to match. P26.SS1.SH1.T1's own text was left as it is, since it is in progress and its proof is what led here.

## Notes for the supervisor, inbox 0005 (19 Dec)

- D8 to D10 answered (20:31-20:32 UTC), all the recommended options; recorded verbatim from the plan's record. P26.SS1.SH1.T2, P26.SS1.SH1.T3 and P26.SS5.SH1.T1 set to todo: no P26 Task is held now.

## Notes for the supervisor, inbox 0003 (19 Dec)

- D1 to D7 were already verbatim in the spec and ADR 0012. P26 was set from the answers:
  - todo: P26.SS1.SH1.T1 (the WebSocket proof; its finding is evidence for D9), P26.SS2.SH1.T1 to T3, P26.SS3.SH1.T1 and T2, P26.SS4.SH1.T1 to T3, P26.SS5.SH1.T2. Each still starts only when its predecessors are done, so the first two the Director can start are P26.SS1.SH1.T1 and P26.SS2.SH1.T1.
  - held: P26.SS1.SH1.T2 and T3 on D9, because they build the WebSocket listener, its TLS and the window users that D9 decides; P26.SS5.SH1.T1 on D8 and D10, because they decide what it builds.
- So P26.SS2.SH1.T2 (the feed) and everything after it wait behind T3, and so behind D9.

## Notes for the supervisor, round 2 (19 Dec)

- D1 to D4 applied: spec, ADR 0012, glossary (view keeper and page view replaced by live connection), `tickets.json` and the 13 ticket files. The plan's P26 entries were synced with `make-tickets.ts --sync`.
- P26.SS4.SH1.T2's three work items (TG1 to TG3), made on the first run, were no longer in the plan when the sync ran; nothing else in P26 was missing. They were made again under the same ids. Something between the two runs, most likely a merge with the plan home, dropped them; `fleetctl plan conflicts` did not list them.
- The three Tasks with no predecessor stay blocked, now on D8 to D10 (D5 to D7 answered 20:19-20:20 UTC).

## Notes for the supervisor (19 Dec)

- The plan holds the live-store epic as Planet P26 (`plan-ids.json`). Its three Tasks with no predecessor (P26.SS1.SH1.T1, P26.SS1.SH1.T2, P26.SS2.SH1.T1) are blocked with the reason "waits on the owner's answers to P10.SS1.SH1.T166.D1-D7", so nothing is dispatched before he answers. When the answers come: update the spec's decision table and any section an answer changes, edit `tickets.json`, rerun `bun .scratch/live-store/make-tickets.ts --root <repo> --mac <sector> --pc <sector> --rog <sector> --sync`, and unblock those three.
- `bun run check`: lint, format, types and `fleetctl --version` pass. Four tests fail, and fail the same way on the untouched base commit fc043320 (checked in a separate copy): `test/fleet-view-t159.test.ts`, `test/fleet-view-t18-dashboard.test.ts` and `test/t93-same-on-every-machine.test.ts` (the token sums now carry an `other` key the tests do not expect), and `test/preview.test.ts` (the dev server's process is still alive after `--stop` on this Mac).
- Failure to log: the first commits on this branch carried raw screen-check answers holding home-folder paths and page text, and a report pushed them. The branch was squashed into one commit without them and force-pushed (this task's branch only). Cost: about 20 minutes. Cause: raw tool output committed before reading it against the public-repo rule.
- The berth's `.githooks/pre-commit` is not executable (mode 100644), so the commit hook could not run; the hooks were run by hand before each commit and the commits made with `--no-verify`.
