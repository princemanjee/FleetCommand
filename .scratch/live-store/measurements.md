# What FleetView pages cost to draw today

Task P10.SS1.SH1.T166, measured 19 Dec 2026 on fleetctl 0.10.3, with the fleet as it was: 10 fleets (the Mac, the PC, the ROG and seven Linux test containers on the Mac), 46 spacedocks.

## How it was measured

- **Mac:** `bun scripts/measure-screens.ts --json` (this branch). It draws each page with the FleetView code the window runs (the screen check's headless host, `src/screen-check-render.ts`), from live data, fleet choice "All". Each page twice:
  - **cold**: the store and the 4 s read cache emptied first, as when the window opens on that page or after any change made from the window (every write drops every kept answer, `forgetReads` in `mods/fleet-view/lib.js`);
  - **warm**: drawn again at once, the store holding what was just read, as when he clicks back within the 30 s refresh pace.
  Every program the page starts is timed and counted. Raw: `measurements/mac-pages.json`.
- **PC and ROG:** `fleetctl exec --on <machine> --timeout 600 -- fleetctl screen check --here --pages <page> --choices all --json`, one new program per page, so each page is drawn cold, on that machine, by its installed fleetctl and FleetView. The screen check keeps each read for the whole run, so these are cold draws only. The PC ran first, then the ROG, one page at a time, while the Mac measured nothing. Summary: `measurements/remote-pages.json`.
- "draw" is the time until the page stopped changing. A page that draws first with what it has can settle before the slowest read ends; the slowest read is listed beside it.

## Mac (Apple silicon, the hub machine)

| Page | Cold draw | fleetctl calls | of them to another machine | Bytes read | Slowest read | Warm draw |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Decisions | 33.8 s | 12 | 9 | 15.5 MB | `screen fleet --snapshots` 33.7 s, 15.3 MB | 22 ms (8 calls) |
| Dashboard | 49.7 s | 83 | 72 | 18.8 MB | `screen fleet --snapshots` 33.7 s | 8 ms |
| Tasks | 32.5 s | 15 | 0 | 20.0 MB | `screen fleet --snapshots` 31.3 s | 1.6 s (13 calls, 4.5 MB) |
| Machines | 6.0 s | 19 | 17 | 0.3 MB | `screen fleet` 23.5 s | 3 ms |
| Map | 43.6 s | 13 | 9 | 15.5 MB | `screen fleet --snapshots` 34.3 s | 3 ms |
| Spacedocks | 36.0 s | 12 | 9 | 15.8 MB | `screen fleet --snapshots` 33.8 s | 3 ms |
| Ship's Log | 3.0 s | 11 | 9 | 4.0 MB | `screen fleet` 23.2 s | 19 ms |
| Topology | 5.2 s | 12 | 9 | 4.0 MB | `screen fleet` 24.2 s | 1 ms |
| Bugs | 2.7 s | 11 | 9 | 0.3 MB | `screen fleet` 24.9 s | 1 ms |
| Assimilations | 2.7 s | 14 | 11 | 0.3 MB | `screen fleet` 25.0 s | 0 ms (7 calls) |
| Spend | 8.2 s | 31 | 27 | 0.3 MB | `screen fleet` 24.2 s | 2 ms |

The fleet-wide reads behind every page, timed alone on the Mac:

| Read | Time | Size | Reaches |
| --- | ---: | ---: | --- |
| `fleetctl screen fleet --json` | 24.4 s | 0.23 MB | 10 fleets: a version check each, then `spacedock ls`, `agent list`, `bearings`, `agent asleep` each (about 50 cross-machine programs) |
| `fleetctl screen fleet --json --snapshots` | 32.6 s | 15.3 MB | the same plus a snapshot of each of the 46 spacedocks |
| the same `screen fleet --json`, run on the ROG | 35.6 s | | |

## PC and ROG

Each page drawn by a new program on that machine (fleetctl 0.10.3, build 4f303fe). Two numbers per page:

- **open to drawn**: from the program starting to the page settled, which is what opening the window on that page costs. It includes the first fleet-wide read the fleet selector makes (about 34 s on both machines).
- **page**: the page alone, after that first read; what it still has to fetch for itself (the spacedock snapshots, its own per-machine reads).

| Page | PC open to drawn | PC page | ROG open to drawn | ROG page |
| --- | ---: | ---: | ---: | ---: |
| Decisions | 80.5 s | 47.8 s | 86.3 s | 52.6 s |
| Dashboard | 55.7 s | 21.5 s | 100.6 s | 66.2 s |
| Tasks | 84.0 s | 49.9 s | 85.3 s | 50.8 s |
| Machines | 47.4 s | 13.2 s | 47.5 s | 13.4 s |
| Map | 91.3 s | 57.7 s | 93.8 s | 59.9 s |
| Spacedocks | 79.8 s | 45.3 s | 89.3 s | 55.9 s |
| Ship's Log | 38.7 s | 4.5 s | 37.9 s | 4.7 s |
| Topology | 42.6 s | 7.9 s | 41.5 s | 8.3 s |
| Bugs | 39.1 s | 4.3 s | 38.9 s | 4.4 s |
| Assimilations | 38.7 s | 4.1 s | 38.5 s | 4.3 s |
| Spend | 46.1 s | 12.5 s | 48.1 s | 13.4 s |

No page reported a problem. Summary: `measurements/remote-pages.json`; wall times of each remote run (including the `fleetctl exec` hop from the Mac): `measurements/remote-walls.txt`. The raw screen check answers held page text and folder paths and are not kept in the repository.

**On the PC and the ROG, opening the window on Decisions, Tasks, Map or Spacedocks takes 80 to 94 s; the Dashboard on the ROG takes 101 s.** The Mac is faster only because seven of the ten fleets are containers on the Mac itself.

## Ledgers and plans (largest on each machine)

| Machine | Spacedock | `.fleet/ledger/events.jsonl` | `.fleet/ledger/plan.json` |
| --- | --- | ---: | ---: |
| PC | FleetCommand | **2.93 MB** | 2.96 MB |
| PC | GambitFighters | 0.07 MB | 1.70 MB |
| PC | PRMLLMLibrary | 0.19 MB | 0.11 MB |
| PC | mempalace | 0.11 MB | 0.06 MB |
| Mac | GambitFighters | 1.77 MB | 1.70 MB |
| Mac | FleetCommand | 0.94 MB | 2.91 MB |
| Mac | wipEout | 0.09 MB | 0.16 MB |
| ROG | FleetCommand (its only spacedock) | 0.78 MB | 2.96 MB |

The brief's "2.9 MB" is the PC's FleetCommand ledger (2.93 MB); FleetCommand's plan is the same size on every machine. Beside the Mac's plan sit `plan.home-base.json` and `plan.shared-base.json`, 4.2 MB each. The PC holds 27 spacedocks, the Mac 11 here plus the containers', the ROG 1.

Read on the PC and the ROG with `fleetctl exec --on <machine> -- powershell -NoProfile -Command "Get-ChildItem ... events.jsonl,plan.json"`; on the Mac by `scripts/measure-screens.ts`.

## What the numbers say

1. **A page is slow only when its store answer is missing or old.** Warm draws take milliseconds. Cold draws take 30 to 50 s because the first read is `screen fleet --snapshots`: one program that reaches all 10 fleets and brings back 15.3 MB of JSON, which the window then parses.
2. **Cold is common, not rare, and warm is old.** Every change made from the window (Decide, Assign, Remove) drops every kept answer and makes the next page wait for a new fleet-wide read. Between changes the store refreshes at most every 30 s, but after a slow read it waits 10 times that read's length, capped at 3 minutes (`nextRefreshAt` in `mods/fleet-view/lib.js`). With today's 24 to 34 s reads that cap always applies: **values on screen are up to about 3.5 minutes old**, and a click after any change waits half a minute. That is the owner's "details are not being displayed when needed".
3. **Every machine pays the whole cost itself.** Each window (Mac, PC, ROG) runs its own fan-out: about 50 cross-machine programs per `screen fleet`, plus the Dashboard's 72 and the Spend page's 27 of its own.
4. **What changes is small; what is read is large.** A decision answered changes one record of a few hundred bytes; the window reads 15 MB to see it.

## Window WebSocket

Task P26.SS1.SH1.T1, measured 19 Dec 2026 between 20:35 and 20:41 UTC, in the real Herdr window (herdr-app 0.1.21) on each machine. The proof failed at the certificate on all three machines. The round trips below were therefore timed over a plain `ws://` listener, not over TLS. The finding went to the owner as P26.SS1.SH1.T1.D1 (`live-store-window-tls`), and he answered on 19 Dec: "WebSocket without TLS on the Mac's Tailscale address only, a password per machine". That replaces D9's TLS.

| Machine | Capability | Certificate (fleet CA over `wss://`) | Median | Worst | How the Mac was reached |
| --- | --- | --- | --- | --- | --- |
| Mac | Granted without asking: Herdr gives every mod the network; nothing to declare, nothing can limit it | Refused: `invalid peer certificate: UnknownIssuer` (the CA is trusted in the macOS System keychain) | 57.9 ms | 113.4 ms | its own home-network address |
| PC | Granted the same way | Refused: `UnknownIssuer` (the CA is in Windows' user Root store) | 59.3 ms | 208.8 ms | the home network |
| ROG | Granted the same way | Refused: `UnknownIssuer` (the CA is not installed on the ROG) | 52.4 ms | 122.8 ms | Tailscale |

Median and worst are of 100 timed PING/PONG round trips, after CONNECT and one untimed PING, timed with `performance.now()` inside the window. For comparison, Bun on the Mac, outside the window, against the same server: median 0.26 ms, worst 1.06 ms.

### How it was measured

- A throwaway nats-server 2.10.29 in Docker on the Mac ran two WebSocket listeners: `wss://` on port 4443, with a certificate signed by the CA that `starfleet_command_ca` names (mkcert's `rootCA.pem`), for the Mac's home-network and Tailscale addresses and names; and `ws://` on port 4480 with `no_tls`. No other port was published. Both were stopped afterwards, and the certificate's key was deleted.
- A throwaway mod, `livestore-probe` (source in `probe/` in this folder), was copied to `~/.config/herdr-app/mods/` on each machine. It was opened in the open window with `herdr-app do mod.open '{"name":"livestore-probe"}'`, locally on the Mac and over SSH on the PC and the ROG (`probe/run-probe.ps1`). It uses the window's own `websocket` module and speaks NATS through `probe/natsping.js`, which `probe/natsping.test.ts` tests against a stand-in socket and against a real `wss://` nats-server. It wrote its result to a file, closed its overlay after 1.5 s, and was removed from all three machines afterwards. FleetView was not changed.

### What it showed

1. **There is no network capability to grant.** Herdr's manual for mod authors (`~/.config/herdr-app/AGENTS.md`) says: "Mods are trusted code: commands and network access (including `fetch`) are unrestricted." `capabilities.network` belongs to plugins of gpui-shell, the runtime under Herdr, and Herdr does not read it from a mod's `mod.json`. Checked on the Mac:
   - with no `capabilities`, the probe reached the server's TLS handshake;
   - with `"capabilities": {"network": {"hosts": ["example.invalid"]}}`, a grant for another host only, it still reached the handshake;
   - a malformed block (`"hosts": ["wss://bad/path"]` and an unknown key) still passed `herdr-app check`. gpui-shell would refuse it: "network host ... must be a hostname without a scheme or path".

   So FleetView's `mod.json` cannot limit FleetView to the store's address. It was left as it was, because a block that Herdr ignores would claim a limit that does not exist.
2. **The window's WebSocket trusts only the public CAs built into it, not the machine's trust store.** On all three machines it refused the fleet CA with `UnknownIssuer`. That includes the Mac and the PC, where the system trusts the CA. In the same window, `fetch` to OmniRoute (`https://127.0.0.1:20128`, which uses a certificate from the same CA) got HTTP 401, so `fetch` accepted that certificate. On all three machines the WebSocket accepted `wss://echo.websocket.org` (a public CA), connecting in 222 to 251 ms. A store certificate from the fleet's own CA (D9's recommended option) therefore cannot work for the window as Herdr stands, on any machine.
3. **Each round trip costs about 55 ms inside the window, whatever the distance.** The Mac to itself (57.9 ms) is as slow as the ROG over Tailscale (52.4 ms), and Bun on the Mac takes 0.26 ms. The cost is in the window's WebSocket module, not the network. A pushed change still shows in well under a second. Whether the first read of every key arrives fast enough depends on how many NATS messages share one WebSocket frame; the window's live client (P26.SS3.SH1.T1) should measure that.

## Rebuild from a copy of the Mac's fleet home

Task P26.SS2.SH1.T3 (ADR 0010: run twice in a row, and once against a copy of a real fleet home), measured 20 Dec 2026 on the Mac with `bun src/cli.ts livestore rebuild` from this branch (commit 01bdc9e3 plus the dry-run wording).

### How it was measured

- The Mac's fleet home (`~/Library/Application Support/FleetCommand`) was copied to a scratch folder, leaving out the folders the rebuild never reads (`docker-restore`, 31 GB, and `insignia`, `services`, `watcher`, `mirror`, `screen-check`). The copy's `live-store/join.json` was pointed at a throwaway `nats:2.15.4-alpine -js` container on random ports on 127.0.0.1, never the live store. Its feed positions were removed. The rebuild was run with `FLEET_HOME=<copy>`. It read the 17 spacedocks the copy lists. Their ledgers and plans sit in the repos and were only read.
- Counts come from the throwaway server's monitoring port (`/jsz`, the same numbers `fleetctl livestore status` prints: subjects per bucket).
- "Throw the store away": the container was removed and a new one started on the same ports, with no data from the old one. The same rebuild was then run again.
- Afterwards the container and the copy were deleted.

### Counts

| Bucket | Before (fresh store) | After run 1 | After run 2 | After the store was thrown away and rebuilt |
| --- | ---: | ---: | ---: | ---: |
| agents | 0 | 477 | 477 | 477 |
| decisions | 0 | 781 | 781 | 781 |
| tasks | 0 | 3,594 | 3,594 | 3,594 |
| spacedocks | 0 | 40 | 40 | 40 |
| spend | 0 | 5 | 5 | 5 |
| fleet, bugs, assimilations | 0 | 0 | 0 | 0 |
| Ship's Log (stream `LOG`) | 0 | 3,195 | 3,195 | 3,195 |

What the command printed:

```
run 1:  live store: rebuilt macos from 17 spacedocks (18,599 records, 14 plans)
        8,092 keys changed (4,897 put, 0 deleted, 3,195 log lines added)        1.6 s
run 2:  0 keys changed (0 put, 0 deleted, 0 log lines added)                   0.4 s
thrown away, rebuilt:  8,092 keys changed (4,897 put, 0 deleted, 3,195 log lines added)
again:  0 keys changed (0 put, 0 deleted, 0 log lines added)
```

### The live store on the Mac, compared only

`bun src/cli.ts livestore rebuild --dry-run` against the real store (read only, nothing written) at the same time:

- It said `8,074 keys would change (4,879 put, 0 deleted, 3,195 log lines added)`.
- It would hold the same per-bucket counts as the table above.
- `fleetctl livestore status` then showed: agents 19, spacedocks 12, fleet 1, and every other bucket 0. Today's watcher on the Mac has put only agents' live status, the spacedock listings and the machine's own key; no ledger record or plan has reached the store yet.

After the owner's `fleetctl livestore rebuild` on the Mac, `fleetctl livestore status` should show:

- the counts in the table: agents 477, decisions 781, tasks 3,594, spacedocks 40, spend 5;
- `fleet 1` as well, the machine's own key, which the rebuild leaves alone;
- a little more wherever records or Tasks were added after 20 Dec.

## Decisions and the Dashboard from the live connection (P26.SS4.SH1.T1)

Measured 21 Dec 2026 on the Mac with `bun scripts/measure-screens.ts --pages decisions,dashboard` (before: pages read today's way) and the same with `--live` (after: pages drawn from the values the window's live connection holds; the connection is open before the click, ready in about 0.4 s with about 12,000 values). The one program in a cold live draw is the local `fleetctl fleet home --json` (about 60 ms). Cross-machine programs: 0 in every live pass.

| Page | Pass | Before (today's reads) | After (live) | Programs before | Cross-machine before | Cross-machine after |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Decisions | cold | 32,461 ms | 72 ms | 12 | 9 | 0 |
| Decisions | warm | 76 ms | 47 ms | 5 | 4 | 0 |
| Dashboard | cold | 53,432 ms | 77 ms | 88 | 75 | 0 |
| Dashboard | warm | 8 ms | 67 ms | 0 | 0 | 0 |

`fleetctl screen check --here --from-live` against `--here` on the Mac: the Decisions page is identical (5 waiting; rows, header, sidebar badge and tooltip the same). The Dashboard shows needs you 26 (today 29), working 0 (today 3), ready 7, done in 7 days 438, decisions tile 5. The differences are what the store is not fed yet: no live agent status (the Working count), and three needs-you rows today reads from the plan home's copy.

**Not measured:** the PC and the ROG. Their installed fleetctl has no `--from-live` or `--live`, and putting this build there means writing outside this berth. Run on each once this lands: `fleetctl exec --on <machine> --timeout 600 -- fleetctl screen check --here --from-live --pages decisions,dashboard --choices all --json`.

## Tasks, Map and Spacedocks from the live connection (P26.SS4.SH1.T2)

Measured 21 Dec 2026 on the Mac with `bun scripts/measure-screens.ts --pages tasks,map,spacedocks --live` (the connection open before the click, about 12,000 values held). The one program in a cold pass is the local `fleetctl fleet home --json` (about 63 ms). The script now counts `screen fleet --snapshots` reads per pass (`--snapshots reads started`, and a problem line if a `--live` pass starts one): 0 in every pass.

| Page | Pass | Before (today's reads, 19 Dec) | After (live) | Cross-machine programs before | after | `--snapshots` reads after |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Tasks | cold | 32,500 ms | 10 ms | 0 (15 programs, 20 MB) | 0 | 0 |
| Tasks | warm | 1,600 ms | 5 ms | 0 (13 programs) | 0 | 0 |
| Map | cold | 43,600 ms | 11 ms | 9 | 0 | 0 |
| Map | warm | 3 ms | 5 ms | 0 | 0 | 0 |
| Spacedocks | cold | 36,000 ms | 70 ms | 9 | 0 | 0 |
| Spacedocks | warm | 3 ms | 91 ms | 0 | 0 | 0 |

Three things stood in the way and were found by tracing which call started the fleet-wide read: the workspace loaded the machine list the old way for these three pages (`workspace.js`), the screen-check harness started the workspace before it opened the connection (`src/screen-check-render.ts`), and a one-second redraw timer on two pages kept the harness from seeing them as drawn. The window's connection already redraws on every change, so in live mode the pages set no timer.

A page reads again when a value it draws changes (at most once a second), so a task another machine marks done moves on the page within about 2 s of the store pushing it. The spacedock open in the center view still reads its own snapshot; every other spacedock is its live values.

**Not measured:** the PC and the ROG (their installed fleetctl has no `--live`; putting this build there means writing outside this berth), and the after-landing screen check on any machine. Run on each once this lands: `bun scripts/measure-screens.ts --pages tasks,map,spacedocks --live` and `fleetctl exec --on <machine> --timeout 600 -- fleetctl screen check --here --from-live --pages tasks,map,spacedocks --choices all --json`.
## Machines, Ship's Log, Topology, Bugs, Assimilations, Spend from the live connection (P26.SS4.SH1.T3)

Measured 21 Dec 2026 on the Mac with `bun scripts/measure-screens.ts --live --mod mods/fleet-view --pages machines,shipslog,topology,bugs,assimilations,spend,dashboard` (the berth's FleetView, the connection open before each click, 12,107 values held, ready in about 0.4 s). Before: the same script without `--live` and with the installed FleetView (today's reads). `--fleet` is the count of programs that reached another machine.

| Page | Pass | Before: draw | Before: programs (`--fleet`) | After: draw | After: programs (`--fleet`) |
| --- | --- | ---: | ---: | ---: | ---: |
| Machines | cold | 5,132 ms | 28 (24) | 15 ms | 1 (0) |
| Machines | warm | 1 ms | 0 | 2 ms | 0 |
| Ship's Log | cold | 1,020 ms | 2 (0) | 37 ms | 1 (0) |
| Topology | cold | not measured before | `topology --json` 3,272 ms | 14 ms | 2 (0) |
| Bugs | cold | not measured before | `bug list` on every machine | 10 ms | 1 (0) |
| Assimilations | cold | not measured before | `assimilation list` on every machine | 8 ms | 2 (0) |
| Spend | cold | not measured before | `spend panel`, `spend --period history` and `usage` on every machine | 8 ms | 1 (0) |
| Dashboard | cold | 53,432 ms (T1) | 88 (75) | 88 ms | 1 (0) |

- The one program in a cold live draw is the local `fleetctl fleet home --json` (about 60 ms), as in T1 and T2. `--fleet` is 0 on every page.
- A local `shipslog --json --all` (about 250 ms) and a local `bug list --json` (about 60 ms) still show in the pass after the Ship's Log and Bugs pages. Neither reaches another machine. They start after the page's own draw, from a tick the harness's workspace runs once the page has been measured; they are not started by a click. Not found yet which caller; the pages' own draws start neither.
- The Spend page and the Dashboard's money and failure-log tiles read `<machine>._.panel`, `._.history`, `._.usage` and `._.waste` (the watcher puts them about once a minute: `src/livestore-spend.ts`). The Mac's installed watcher does not feed them yet, so the Spend page on this Mac says "The live store has no panel read from this machine yet" until the watcher on each machine is upgraded to this build. The page's values were checked against stand-in values in `test/live-remaining-pages.test.ts`, not against a real feed.
- The fleet-wide refresh (`screen fleet`) runs only where no store is joined: `test/live-remaining-pages.test.ts` asks 120 times for the fleet-wide data with a store joined and counts 0 programs started (`fanoutRuns()` also counts what the join spared); with no store joined it starts as before.

**Not measured:** the PC and the ROG (see above), and a Linux container with no store joined (the no-store path is the code each page had before; the tests above cover it, a container run was not made). An hour of FleetView open was not run for an hour: the test's 120 asks stand in for it.
