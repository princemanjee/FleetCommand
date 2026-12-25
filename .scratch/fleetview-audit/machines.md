# FleetView audit: Machines, Services, VMs, Spend, Tokens & Access, Settings, status bar

Task P30.SS1.SH1.T4 (scout). Findings only: no code, config, plan or fleet state was changed.
Date of the run: 21 Dec 2026, 08:17 to 08:40 local, on the PC (`prince-desktop`, Windows).

## What the owner asked for

"Half the views doint work, chat is blank AGAIN. Agents run burt just sit ther ein loops burning tokens and nothiung is getting fixed improving or even providing me with the smallest bvit ofg feedback ... dispatchj agents to test ever view/screen/button and maker sure the expected desired outcome is what a user will experience from the tests and if not... lets take those borkenm trest results and write a plan to FIX this ... once and for all and not 230 times over and over again"

## Verdict in three lines

1. **One root cause explains almost every non-PASS row in this area.** The window's live-store connection never settles (it flaps between "connecting", "reading every value…" and "closed the connection; connecting again" for the whole 16+ minutes I watched). While it is not "up", `mods/fleet-view/lib.js:806` refuses every fleet-wide read, and the Machines, Spend, Tokens & Access, status bar and this-machine pages get their data only from that read or from the store. So they draw **empty or "no usage" text where the data exists** (36 secrets, $39 of spend today, this PC's CPU and RAM) instead of saying "loading" or reading the local program.
2. **`fleetctl screen check --here --json` says all fine** (no problems on any Machines or Spend page, 10 choices). It reads through fleetctl, never through the store, so it cannot see this. It also took 132 s.
3. **Pages that do not depend on the store work**: the container machine pages, the Mac's page, the machine Settings (agent limits, saved and refused on a throwaway fleet), the Failures dialog, and the Settings cards.

## Counts

| Verdict | Count |
|---|---|
| PASS | 11 |
| BROKEN | 5 (4 views, 1 proof script) |
| EMPTY | 6 |
| WRONG | 17 |
| SLOW | 1 |
| MISSING | 1 |
| Not driven (listed in the last section) | 3 rows covering about 40 buttons |

## How this was tested

- **Window:** `bun dev/t92-every-machine-window.ts` (hidden desktop, no focus taken, no `--show-window`), reading the real fleet home read-only: 14 frames of the Machines, Services, Spend, Tokens & Access, Settings and machine pages, then a 240 s wait run (Spend, Failures, Tokens & Access, this PC) and one zoomed-out Settings frame. The window's private core was given the same two machines the live core has (macstudios-mac-studio, rog).
- **Write buttons:** only on throwaway fleets. `bun dev/p27-limits-window.ts` (its own temporary repo, fleet home and core) pressed Save on a machine's Settings, Set above the class cap (refused), and Add override. `dev/p27-services-window.ts` was meant to do the same for Services and **crashed at start on Windows** (see T-1).
- **CLI cross-checks** (read only): `fleetctl services list`, `spend panel`, `spend --period history`, `waste`, `secret list`, `sandbox`, `stats`, `sector ls`, `screen check --here --json`, `screen check --here --from-live`.
- Frames of the main findings are in `machines-shots/` (7 files). Frames with a home-folder path in them (Settings, the limits page) were left out, as `docs/what-not-to-commit.md` asks.
- Every window and `herdr-app` I started is closed. Processes checked at the end: only the owner's own `herdr-app` (started 08:05) is left. Two temp folders from the crashed Services proof were removed (their links, not their targets).

## Summary table

| # | Item | Verdict | Severity | Cause (file:line) | Repeat of |
|---|---|---|---|---|---|
| S-1 | Status bar: live store segment ("closed the connection; connecting again" / "reading every value…") | BROKEN | blocks | Window's websocket to the store at 100.66.11.52:8080 is cut and retried; never reaches "up". Port is open and `bun`'s own client reads the store fine (`screen check --from-live`, 4 s). Cause of the cut: **cause not found** (T223 named a "slow consumer" cut for the PC on 21 Dec; `mods/fleet-view/livestore.js:321-324`, `livestart.js`) | T222, T223, T224, T225, T226, P26.SS5.SH1.T1 |
| S-2 | Status bar: "0 agents · 0 working" | WRONG | misleads | Agent counts come from the live values, which are not loaded (`lib.js:1243-1255`). Dashboard of the same fleet: 12 agents, 8 working (screen check) | B7 |
| S-3 | Status bar: CPU / RAM / Disk meters read "–" | EMPTY | misleads | `status.js:199` `this.s` is missing because `loadLocalStats` reads the fleet-wide read (`lib.js:4370-4372`), blocked at `lib.js:806`. `fleetctl stats --json` answers in 259 ms | none found |
| S-4 | Status bar: "N/N online" changes 9/9, 8/9, 7/9 within one minute | WRONG | misleads | Same store flap; machine rows come from `liveMachinesNow` (`lib.js:1281`) | B19 |
| S-5 | Status bar: Claude "–" with a red dot, Codex "–" | EMPTY | cosmetic | `status.js:274-278`: no limit figure drawn; whether data exists was **not verified** | none found |
| S-6 | Banner "as of 08:21 · the live store is not answering; these are the last values" | PASS | none | `livestore-read.js:41`. It is the only honest line on the page; the pages under it contradict it | T222 |
| M-1 | Machines > All machines: "9 machines · 9 online" | WRONG | misleads | Screen check says 10 and 10 online; `--from-live` says "9 machines · 2 online"; the window flaps 9/9 to 7/9. rog is missing (M-9). Three sources, three answers | B19, T131 |
| M-2 | All machines: Spent today / week / month tiles ("—", "No usage in the logs today") | WRONG | misleads | `liveSpendRead` (`lib.js:1352-1357`) has no value, drawn as zero usage. CLI: ~$39.79 today, ~$1662 this week, ~$3544 this month (screen check) | B6, B7, B19 |
| M-3 | All machines: "Since the first record" tile ("history not read: that fleet's fleetctl has no history yet") | WRONG | misleads | Same. `fleetctl spend --period history --json` answers $6508.66 (this machine) | B7 |
| M-4 | All machines: Load strip + table rows for the 8 containers and the Mac | PASS | none | CPU, RAM and Disk bars drawn; Mac "Degraded" with 95% disk (real) | none |
| M-5 | All machines: this PC's row ("Offline", "–" everywhere, tag "this machine · you are here") | WRONG | misleads | This PC is online (`fleetctl stats --json` 259 ms). `machineOnline` (`lib.js:2062-2070`) has no local stats (S-3) | none found |
| M-6 | All machines: Projects column "–" on every row | WRONG | cosmetic | Screen check lists FleetCommand on fc-fedora; the window draws "–". Cause not found | none found |
| M-7 | All machines: Online / Degraded / Offline / High CPU / Locked counts, filter chips | WRONG | misleads | Counts (9 / 9 / 0 / 0) come from the same wrong rows (M-1, M-5) | B19 |
| M-8 | Sidebar machine list: CPU % beside each name shows "–" for some machines and changes between frames | WRONG | cosmetic | fc-debian and fc-fedora showed "–" in some frames and a number in others (frames 6, 7, 12). Cause not found | none found |
| M-9 | The ROG: not in the list; `go:vm:rog` says "Machine rog does not exist." | MISSING | misleads | `fleetctl sector ls --json` lists rog `connected`; screen check lists it. The window's list (from the live values) has 9 rows and no rog. Cause not found | B27, B9 |
| M-10 | This PC's Overview (prince-desktop) | BROKEN | blocks | "Offline"; a row labelled **Error** holding "Measuring…" (`vmview.js:214`, `status.js:199`); CPU, Memory, Disk, Network, Uptime all "–"; Projects 0 | B6 |
| M-11 | This PC > Metrics | EMPTY | misleads | Flat CPU line that runs past the right edge of its card; Memory, Disk, Network "–" (`vmview.js:139-146`) | none found |
| M-12 | This PC > Services tab | BROKEN | blocks | See V-1 | P27.SS1.SH1.T3 |
| M-13 | This PC > Settings tab ("Agents on this machine": spawn order, cloud/local limits, floor, Local allowed, Degraded with reason, Save, Revert) | PASS | none | Draws the charter values; header chip says "Offline" while the card says Degraded with a reason (the chip is M-5). Save, Set, refusal and override pressed on a throwaway fleet: the charter changed, the refusal named the key (`p27-limits-window.ts`, checks.txt) | none |
| M-14 | This PC > Access tab | WRONG | misleads | "Attached to" lists 5 spacedocks; the Overview of the same machine says "Projects 0 · Not attached to a project" (`vmview.js:153-182` vs the Overview card). "Agents with access 0" on every machine drawn | B11 |
| M-15 | Mac Studio Overview | PASS | none | CPU 80%, memory 66/96 GB, disk 95%, network 12 MB/s, 5 projects, uptime 3d 23h | none |
| M-16 | Linux container Overview (fc-ubuntu) | PASS | none | CPU 40%, memory, disk, OS, uptime drawn | none |
| M-17 | Linux container Overview: Network tile | EMPTY | cosmetic | Shows "–"; the manual says Network is measured. `status.js:196` sets rx/tx to null only for this computer, so the container probe's net line is not read here. Cause not confirmed | B47 |
| M-18 | Machines: tab strip vs the manual | WRONG | cosmetic | Manual §16 says three tabs (Overview, Editor, Access). The page has Overview, Metrics, Services, Settings, Access (Editor opens on its own). Manual not updated for P27 | none |
| V-1 | Machines > Services (all machines) | BROKEN | blocks | Whole page is one red line: "Could not read the services: no <fleet home>\services.json: copy examples/services.json there (docs/development.md, "The Mac after a reboot")". `src/services-cli.ts:169`; page reads only this machine's fleetctl (`servicesview.js:56`). The Mac **has** the list (`fleetctl --fleet macstudios-mac-studio services list --json` returns docker-desktop, omlx, gambit-lobby, omniroute, ... all `up`). The page is meant to be fleet-wide ("one fleet-wide services.json"), but the file is per fleet home | P27.SS1.SH1.T1, T3, T10.T116 |
| V-2 | Services: Refresh, host picker, Move, lock rows | not driven | n/a | No rows to act on (V-1); throwaway proof crashed (T-1) | |
| SP-1 | Spend: the four tiles | WRONG | misleads | "—" with "No usage in the logs today / this week / this month / history not read". CLI has all four | B6, B7 |
| SP-2 | Spend: red card "Spend could not be read" | WRONG | misleads | Says spend cannot be read, and lists every machine as "The live store has no panel read from <machine> yet." That is the store's state, not the spend's. This machine's spend is readable in 616 ms (`fleetctl spend panel`) (`lib.js:1356`) | T164 (wording class: a failed read drawn as no data) |
| SP-3 | Spend: "Spend today" card ("No usage in the logs today") | WRONG | misleads | Contradicts the card above it. Panel JSON for today: 6 tasks with tokens (P30.SS1.SH1.T1: 3,450,129 tokens) | B6 |
| SP-4 | Spend: "Tokens by Task" ("No token records today.") | EMPTY | misleads | `tokens_by_task` has 6 rows today | none found |
| SP-5 | Spend: "Since the first record" card | WRONG | misleads | "history not read" plus one line per machine; CLI answers | B7 |
| SP-6 | Spend: Fleet picker (This fleet, each machine, All fleets) | PASS (drawn) | none | Eleven buttons drawn. Clicks not driven (no command for it) | none |
| SP-7 | Spend / Dashboard: Failures dialog ("684 in the log · $223,911.23 est. wasted") | PASS | none | Opened with `fleet-view.failures`; list, search box and Close drawn; CLI `waste` says 683 / $223,911.23 (one entry newer) | P8.SS1.SH1.T68 |
| SP-8 | `fleetctl screen check --here --json` verdict for Machines and Spend | WRONG | misleads | Reports no problem on 22 Machines/Spend pages while the window shows M-1 to M-10 and SP-1 to SP-5. Default check reads through fleetctl; `--from-live` exists but is not the default and still differs from the window ("9 machines · 2 online"). `src/screen-check.ts:840-860` | T60 |
| SP-9 | `fleetctl screen check --here --json`: run time | SLOW | cosmetic | 131.8 s for the whole run (11 pages x 11 choices), 8.2 MB of JSON; the same pages over `--from-live` take 4 s | none |
| TA-1 | Tokens & Access: list | EMPTY | blocks | Header "0 secrets", body "No secrets yet. Add a secret". `fleetctl secret list --json` returns **36** secrets. The page takes its list from the fleet-wide read (`lib.js:1693-1699`, `workspace.js:176`), blocked at `lib.js:806` | B20, B18 |
| TA-2 | Tokens & Access: "+" / Add a secret / Show / Copy / Hide / Edit / Remove | not driven | n/a | The OS secret store is machine-wide, not per fleet home, so a throwaway fleet cannot hold a test secret. Nothing to click on the live page (TA-1) | |
| ST-1 | Settings: Appearance (System, Light, Dark) | PASS (drawn) | none | Drawn with the saved choice marked; clicks not driven | none |
| ST-2 | Settings: Bridge colours, LCARS frame | PASS (drawn) | none | Drawn; clicks not driven | none |
| ST-3 | Settings: Editor card (one row of chips per machine) | WRONG | misleads | Every machine is labelled "this computer" and offered the PC's own editors (Cursor, Antigravity, Windsurf, Notepad). `editorLogin` (`editorpick.js:15-21`) returns null for a machine with no `target` or SSH alias, which counts as "this computer". A "Look again" spinner sits on every row at 08:21 and at 08:35 | none found |
| ST-4 | Settings: Berth sandbox card | PASS | none | "Off", with "Windows has no Berth sandbox yet: the FleetCommander account is not set up on this PC ... an administrator runs `fleetctl sandbox setup` once": the same words as `fleetctl sandbox --json`. Matches the manual | P9.SS2.SH3.T10 |
| ST-5 | Settings: Agent command (fleetctl) card | PASS | none | Command, Data, Secret list and "operating system's secret store" rows drawn | none |
| ST-6 | Settings: Monitoring and Layout cards | not seen | n/a | Below the frame I took; code at `secrets.js:206-221` | |
| T-1 | `dev/p27-services-window.ts` on Windows | BROKEN | cosmetic (tooling) | `const which = ... spawnSync("sh", ["-c", "command -v hc"])` (line 38) returns a Git-Bash style `/c/.../hc` path, which Windows cannot spawn: "ENOENT ... uv_spawn" at `dev-gate.ts:174`. `t92` uses `where` and works. Left two temp folders behind (removed) | none |

Counting rule: each row with a verdict counts once; "PASS (drawn)" rows count as PASS; rows marked "not driven" or "not seen" (V-2, TA-2, ST-6) are in the last section and are not counted.
Tally of the 41 verdict rows: PASS 11 (S-6, M-4, M-13, M-15, M-16, SP-6, SP-7, ST-1, ST-2, ST-4, ST-5); BROKEN 5 (S-1, M-10, M-12, V-1, T-1; T-1 is the proof script, not a view); EMPTY 6 (S-3, S-5, M-11, M-17, SP-4, TA-1); WRONG 17 (S-2, S-4, M-1, M-2, M-3, M-5, M-6, M-7, M-8, M-14, M-18, SP-1, SP-2, SP-3, SP-5, SP-8, ST-3); SLOW 1 (SP-9); MISSING 1 (M-9).

## Details

### D1. The live store (S-1) is the root of S-2, S-3, S-4, M-1 to M-3, M-5, M-10, M-11, M-14 (in part), SP-1 to SP-5, TA-1

**Should see** (`docs/manuals/user/README.md` §15, §16, §21): "Tokens & Access lists the secrets your agents may use ... Each secret shows its name and its expiry"; "The Machines page shows each computer in the fleet. ... Overview shows CPU, memory, disk and network"; "The tiles show spend today, this week, this month and since the first record"; "When spend cannot be read, a banner says why ... It says what to run to fix it." And the project's own rule for the store being down (`lib.js:1253-1255`, `livestore-read.js:41`): "the last values stay until it is back".

**Actually happens:** the window starts, reads `join.json`, opens the websocket and the status bar cycles through three states and never reaches "connected":

- 08:17 to 08:20, first frame: "The live store at 100.66.11.52:8080 closed the connection; connecting again."
- 08:21 to 08:22: "Live store: reading every value…" (this state counts as down in `liveDown()`, `lib.js:1236-1239`)
- 08:33 (16 minutes after the window opened), same: banner "as of 08:33 · the live store is not answering".

`live/last.json` was written once, at 08:19:32, so the window did connect once and was dropped before it finished. Every page then draws from nothing:

| Page | What it drew | What exists (same minute) |
|---|---|---|
| Tokens & Access | "0 secrets · No secrets yet." | `fleetctl secret list --json`: 36 |
| Spend tiles | "—" | spend panel: tokens for 6 tasks today; session-log estimate ~$39.79 |
| This PC Overview | Offline, "Error: Measuring…" | `fleetctl stats --json`: CPU 56.7%, RAM 67.6%, disk 66.6%, 259 ms |
| Status bar | 0 agents, 0 working, CPU/RAM/Disk "–" | 12 agents, 8 working |

**Why the empty text and not "loading":** `runFleetctlNow` returns an error to any `screen fleet` or `fleet ls` read while `liveDown()` is true (`mods/fleet-view/lib.js:806-811`, decision "P26.SS5.SH1.T1 (D4)"). The pages treat that error as "no rows" (`loadSecrets`, `lib.js:1693-1699`; `loadLocalStats`, `lib.js:4370-4372`; `liveSpendRead`, `lib.js:1352-1357`). **This computer's own data is gated on the store too**: `loadLocalStats` reads only the fleet-wide read, so even this PC's CPU cannot show while the store is down, though `fleetctl stats --json` works locally in a quarter of a second.

**Proof that it is the store:** the same window code on the throwaway fleet (no store joined) draws this PC's CPU 23%, RAM 63%, Disk 85% and "1/1 online" in its status bar (limits proof, frame 4). `fleetctl screen check --here --from-live` (a bun client, same store, same password) returns data in 4 s, so the store is up and the password is accepted. The failure is in the window's own websocket session. **Cause not found**; the commit log names a slow-consumer cut on 21 Dec (`lib.js:1300`, "the PC's connection was cut as a slow consumer"), and T224 to T226 changed value sizes and rebuilds the same day. Whether the owner's own window shows the same I did not look at (his window is not mine to open); the status call on his window reports no errors. **Open item for the fix plan:** capture the store server's log for the PC's connection at 08:17 to 08:35.

**Severity:** blocks the owner. **Repeats:** T222 (pages wait for join.json and draw last.json while the store is down), T223, T224, T225, T226 are all fixes in this one area on 20 and 21 Dec; B6 "Dashboard broken, shows 0 values", B7 "Dashboard totals are wrong", B19 "Dashboard totals differ between the PC and the Mac".

**Steps to reproduce:** `bun dev/t92-every-machine-window.ts out --wait 90 --shots "go:machines|go:spend|go:secrets"` on the PC, then open the three frames and compare with `fleetctl secret list --json`.

### D2. Machines (M-1 to M-18)

- **M-5 / M-10:** see the table. The sidebar shows `prince-desktop` with a dash instead of a percentage in every frame. The same PC is "Online" in the manual ("The PC's own machine page", `pc-machine-windows.png`, where the PC is named `windows`; the window now calls it `prince-desktop`: a rename not reflected in the manual).
- **M-9 the ROG:** `fleetctl sector ls --json` returns `macstudios-mac-studio:connected rog:connected`. Screen check (default) lists `rog` as a choice with "reachable". The window has no `rog` row, no sidebar entry, and `fleet-view.go:vm:rog` draws "Machine rog does not exist." (frame `machine-rog-missing.png`). The decisions on the ROG as a worker machine (`[[director.machines]]` "mac, rog, pc" in the PC's own Settings tab) say it should be there. **Cause not found**; I did not trace how the window builds its machine list beyond `liveMachinesNow`.
- **M-14:** `Overview` and `Access` of one machine give opposite answers about the same fact. `machineScope` (`vmview.js:121-128`) is used by both, so the difference comes from the arguments each tab passes. **Cause not confirmed.**
- **M-17:** in my frames Network is "–" on `fc-ubuntu` and drawn on the Mac. The manual says "Overview shows CPU, memory, disk and network".

### D3. Services (V-1)

**Should see** (`docs/development.md` "FleetView: Machines > Services ..."): "`servicesview.js` draws one table of every service (state, service, host, can run on, action) from `fleetctl services list --json`, row for row".

**Actually:** header row (State, Service, Host, Can run on, Action) and one red line. The same line, word for word, is the only content of every machine's Services tab (fc-arch, prince-desktop). `fleetctl services list --json` on this PC exits with the same message in 167 ms; on the Mac it lists the services, all up. The Services view therefore works only on the machine that holds `services.json` (the Mac) and is dead on the PC, where the owner sits. Severity blocks. Repeat of P27.SS1.SH1.T1/T3 (the page and its list were added on 20 Dec; the "copy examples/services.json there" step was a manual step per machine).

### D4. Spend (SP-1 to SP-9) and Failures

The page has the right parts (Fleet picker, four tiles, banner, Spend today, Tokens by Task, Since the first record), but with no live read each part states a different fact: the banner says spend cannot be read, the tiles say "—", the card says "No usage in the logs today", and the Tokens card says "No token records today." The owner reads: nothing was spent. `fleetctl spend --period today --json` itself reports 0 requests through StarFleet Command (the gateway), and `spend panel` adds the session-log estimate; the page shows neither.

Failures: opens from the palette command (`failures`), 684 rows (CLI 683; one failure was logged in between), search box, per-row amount in red. PASS. The top row of the log, 21 Dec, reads "owner finds half of FleetView broken, team chat blank again": the log already holds this audit's trigger.

### D5. Settings (ST-1 to ST-6)

ST-3 is the only defect on this page. The row label comes from `l.where` and every row says "this computer", including `macstudios-mac-studio` and the five Linux containers, and the chips are the PC's apps. Picking Neovim for the Mac would be saved under the Mac's name but the available list was read on this PC. Cause (probable): `editorLogin` at `editorpick.js:15-21` gives no login for a machine the store lists without `target`. Not verified by running an edit.

### D6. Tokens & Access (TA-1)

One frame, one fact: "0 secrets". The manual's own screenshot (`mac-tokens-access.png`) is captioned "with no secrets yet", so the empty state is the one documented picture; the page has no loading state and no store-down message of its own, only the top banner.

## Git history of the broken items (repeats)

- Live store and pages on it: P26.SS3.SH1.T1 (client), P26.SS4.SH1.T1 to T3 (pages on live values), P26.SS5.SH1.T1 (D4: no cross-machine read while down, "as of" notes), P10.SS1.SH1.T222 (wait for join.json, draw last.json, retry every 0.5 s), T223 (answers when listing missing; "the PC's connection was cut as a slow consumer"), T224 (spend values too big for one value, split), T225 (feed latency), T226 (rebuild keeps spend reads). That is six fixes in two days for "the pages are blank when the store is not answering". None of them gave the pages a "loading" state, or let this machine's own data come from this machine.
- Dashboard shows zero or wrong values: bugs B6, B7, B19 (earlier fixes to the same symptom on a different source).
- Services: P27.SS1.SH1.T1 (file) and T3 (page); the missing-file step is documented in "The Mac after a reboot" (P10.SS1.SH1.T116) and not done on the PC.
- Secrets: B18, B20 (earlier Mac keychain and fleet-choice faults).
- Machines degraded vs offline: T131; Projects page empty list: WIP commit 6d504192 ("a starting window's empty list is not 'no projects'") fixed this class for Projects only.

## Ideas for the fix plan (not done)

1. **No page may draw an empty or zero state before its source has answered.** One shared "loading / unavailable / empty" triad in `lib.js`, used by every list and tile; "unavailable" names the source and when it last answered.
2. **This machine's own data never waits for the store**: `loadLocalStats`, this machine's secret list and spend read their local fleetctl directly (`fleetctl stats`, `secret list`, `spend panel`), and the store only adds other machines.
3. **Find why the window's websocket is cut** (server log on the Mac for 08:17 to 08:35, window-side close code), and add an alarm (status bar red plus a plain line in the page) when the store is down for more than 60 s.
4. **Make `screen check` the gate it claims to be:** run `--from-live` by default, add a window-based pass (the window's own element text per page), fail on a page whose text says "No ..." while its fleetctl read has rows.
5. **Services:** read the fleet-wide list through the home machine (`--fleet`), or seed `services.json` on every machine; the page should say "this machine has no list; the Mac's is shown".
6. **A page-by-page proof the owner can read:** `dev/t92-every-machine-window.ts` already does the drive; add a table of expected strings per page next to each frame.

## Not driven

The hidden window offers `do` commands, not a pointer, and a button that writes must not be pressed on the live fleet.

- Machines: search box, Online/Degraded/Offline/High CPU/Locked chips, Group None/Project/Prefix, sort headers, machine Edit, Install SSH key, Lock/Unlock, Delete, Change SSH Password, SSH sudo switch, Attach, Terminal (11)
- Services: Refresh, host picker, Move, locked-row click (4)
- Spend: Fleet picker buttons (11 tabs), plan-detail open (2)
- Tokens & Access: Add a secret, Show, Copy, Hide, Edit, Remove, Enter a value (7)
- Settings: Appearance, Bridge colours, LCARS frame, Editor chips, Custom…, Berth sandbox On/Off, Switch Layout, Reset Panels (8)

Pressed on a throwaway fleet: machine Settings Save and Revert, Agents > Limits Set (accepted and refused) and Add override. All three behaved as documented.
