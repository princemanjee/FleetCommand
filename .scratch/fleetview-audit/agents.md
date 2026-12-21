# FleetView audit: Agents, an agent's terminal, Templates, Limits, Agent builder, Agent map, Topology

Task P30.SS1.SH1.T3 (scout). Run 21 Dec 2026 08:15 to 08:35 CST on the PC (`prince-desktop`), checkout `fleet/cmd/P30.SS1.SH1.T3` (main at f4a3930f, version 0.10.3). No code, config, plan or fleet state was changed.

## Counts

| PASS | BROKEN | EMPTY | WRONG | SLOW | MISSING | NOT TESTED |
| --- | --- | --- | --- | --- | --- | --- |
| 6 | 3 | 2 | 3 | 1 | 1 | 4 |

## The one finding that explains most of it

On this PC the window's live-store link does not hold. FleetView draws Agents, Map, Topology, Limits' running counts and the status bar from that link (since P26.SS4, 20 Dec). The hidden window read two of the eight store buckets, then lost the link and went round again. The status bar says so in words: **"The live store at 100.66.11.52:8080 closed the connection; connecting again."** Before that it cycles "Live store: connecting…" and "Live store: reading every value…".

With no values held, every page that needs them draws nothing, or zeros. The banner above them reads "as of 08:19 · the live store is not answering; these are the last values". There are no last values to show. `live/last.json` in the fleet home holds only 2 of the 8 buckets (`fleet` 18 keys, `agents` 1124 keys; no `spacedocks`, `tasks`, `decisions`...), so even "last values" cannot build a spacedock list.

This is the owner's "half the views don't work". The First Mate said the same in the team chat visible in my window (06:42): "The fault is in the window's own link: on a slow PC it misses a keep-alive answer, drops, and the pages show empty instead of the last values. A fix is starting now on the Mac." The fault is open and my frames show it still happening at 08:33.

The headless `fleetctl screen check --here --json` (138 s, 121 pages) draws the same fleet fully and reports **0 problems on every page**. It cannot see this fault, because it opens its own connection and holds the values. So the check says "fine" while the window shows blank (see row 18).

Limits of my test: the window was hidden, with a private herdr-core, so I cannot say the owner's own window is in the same state at this minute. I did not open or photograph it (the brief forbids it). The chat text is the only evidence about the owner's window. Whether a hidden desktop makes the drop likelier is unknown; the chat blames a slow PC, not the desktop.

## Summary table

| # | Item | Verdict | Severity | Cause | Repeat-of |
| --- | --- | --- | --- | --- | --- |
| 1 | Agents explorer and Spacedocks list (live fleet) | EMPTY | blocks | live store link drops; only 2 of 8 buckets read (`lib.js:2812` `listSpacedockGroups` builds the list from `fleetData()`; `sidebar.js:345` prints "spacedock list failed on …") | P26.SS5.SH1.T1 (9591f750), P10.SS1.SH1.T222 (80b89422), T224 (2eeef7a0); 1f47dc00 (28 Nov, Mac spacedocks empty); 6d504192 (12 Dec, starting window empty) |
| 2 | An agent's page and its buttons (Start, Stop, Restart, Assign Task, Chat, Risk, Auto-restart, Machine access) | NOT TESTED | blocks | no agent row to open while row 1 is empty; the hidden window has no pointer and no driver op for these | n/a |
| 3 | Headless agents counted in the status bar / Dashboard (throwaway fleet) | WRONG | misleads | cause not found. `docs/development.md:890` says FleetView "still lists it (it reads `screen fleet`)"; the window listed none of 3 live agents. Caveat: the throwaway home has no watcher feeding a store | owner's complaint: agents run, UI shows nothing |
| 4 | "Show its terminal" (the `fleetctl agent show` half) | PASS | n/a | `lib.js:3489` `showAgentTerminal`, `3510` `showHeadlessAgent`. The button itself was not pressed (no pointer) | n/a |
| 5 | Look-only terminal view (peek) | PASS | n/a | n/a | n/a |
| 6 | Templates list and one template open (live) | PASS | n/a | n/a | n/a |
| 7 | Templates > Save for "This project" | BROKEN | misleads | root falls back to "" when the spacedock is not cached (`templatesview.js:72`); `agent template set` then writes under the working folder | new (from P27.SS3.SH1.T3) |
| 8 | Templates > Save for "Every project", and the refused-model save | NOT TESTED | misleads | proof result is inconclusive for the same root reason; frame 5 not inspected | n/a |
| 9 | Limits page: Fleet caps, Overrides, Your main computer (live) | PASS | n/a | n/a | n/a |
| 10 | Limits: set a cap, refusal above the class cap, add an override (throwaway) | PASS | n/a | n/a | n/a |
| 11 | Limits: per-machine limits (Machines > machine > Settings) | BROKEN | misleads | page says "Machine windows does not exist."; the window names this PC `this-machine`; code cause not found | n/a |
| 12 | Agent builder ("New agent") | BROKEN (unconfirmed) | blocks | it never opened from the driven command, in the throwaway or live. Cause not found (`templatesview.js:121-122`, `devBuilder` queue) | n/a |
| 13 | Agent map (live) | EMPTY | blocks | same live link; "No agents yet: the village is empty." | T222 (80b89422) said the Map draws `last.json` while down |
| 14 | Agent map: chips, ship cards, drag, zoom, Legend, REA box | NOT TESTED | misleads | nothing to click while row 13 is empty; no pointer | n/a |
| 15 | Fleet topology (live) | WRONG | misleads | same live link; every fleet reads 0 spacedocks, 0 commanders, "First Mate none running" | P26.SS4.SH1.T3 (b188b06b, 9f9ca9a0); T107, T131 |
| 16 | Topology: click an agent to open its terminal | NOT TESTED | misleads | no agent shown while row 15 is wrong | n/a |
| 17 | Start an agent (`fleetctl dispatch`, stand-in harness, throwaway) | PASS | n/a | 3 started headless, no window | n/a |
| 18 | `fleetctl screen check --here` verdict versus the window | WRONG | misleads | the check draws from its own connection; the window's link is not part of it | `docs/development.md:1051` check |
| 19 | Map and Topology first draw (headless check) | SLOW | misleads | Map 9.3 s, Topology 8.2 s (Mac fleet choice), whole check 138 s | T109 (16 Dec) cut this once |
| 20 | Throwaway fleet "built from `assets/demo/sample-fleet.json`" | MISSING | cosmetic | that file is website sample data (plan and ledger records), not a fleet home; nothing builds one from it | n/a |

## Details

### How I looked

1. Live fleet, read only. `dev/proof-window.ts` (hidden desktop, pid logged and gone after), a private herdr-core, `FLEET_HOME` = the real home. Commands: `fleet-view.go:project:FleetCommand@agents`, `fleet-view.map`, `fleet-view.topology`, `fleet-view.templates`, `fleet-view.limits`, then `herdr-app shot`. Driver script: scratchpad `drive.ts` (not committed).
2. Writes. Only through the repo's own proofs, each of which builds a throwaway repo and fleet home: `dev/p27-templates-window.ts`, `p27-builder-window.ts`, `p27-limits-window.ts`, `t3-live-terminal-window.ts`, `t171-headless-proof.ts`. I did not use `sample-fleet.json` (row 20).
3. `fleetctl screen check --here --json` ran once (138 s) and I compared its drawn text with the window.

### Side effect I caused, and undid

The Templates proof created `<home>\.fleet\agents\builder.toml` (549 bytes) in the owner's home folder (row 7). The folder `<home>\.fleet` did not exist before and held only that file. I removed it. The real charter `W:\Code\Github\FleetCommand\.fleet\ops.toml` is unchanged (mtime 19 Dec). My live window also saves `live/last.json` in the real fleet home (by design, `livestore.js` header). It was written at 08:19, 08:28 and 08:32 by me, the owner's window or the screen check. It stayed at 2 buckets throughout, so I cannot say who wrote it. I did not delete or edit it.

### 1. Agents explorer: EMPTY (blocks the owner)

- Should see (`docs/manuals/user/README.md` §17): "The Agents page lists every agent, grouped by spacedock, then loose agents. Each row shows the agent's name, its machine badge and a state dot."
- Actually, 30 s after opening `go:project:FleetCommand@agents`: header "Spacedocks", amber banner, an empty card, six grey skeleton rows that never fill in. Sidebar "SPACEDOCKS 0" with one row "spacedock list faile…". Status bar "0 agents · 0 working". Frame: `agents-img/agents-explorer-live.png`.
- Same fleet, same minute, headless: Map text lists first-mate (PC, ROG), cmd-p30…t1, cmd-p10…t153 and more. Topology lists 27 spacedocks on the PC fleet.
- Reproduce: open the window on this PC, press the Agents (bot) icon, wait 30 s.
- Cause: see "The one finding". The error text sits only in a hover tip (`sidebar.js:345`), and the page shows skeletons, not a sentence.
- Idea (not done): after N seconds with no values, replace the skeletons with the status-bar sentence.

### 3. Headless agents counted: WRONG (misleads)

`t171-headless-proof` dispatched 3 throwaway agents (`dispatched P1.SS1.SH2.T1 in throwaway-1..3 … keep=true`). The window drew Dashboard "Agents working 0 of 0" and status bar "0 agents · 0 working". After `fleetctl agent show t1` the bar changed to "1 agent · 0 working · 1 waiting for orders", still 1 of 3 and the Dashboard still 0 of 0. Docs claim "FleetView still lists it (it reads `screen fleet`, not the window)". Cause not found; the throwaway has no watcher feeding a store, so this may be the test's limit. The same symptom on the real fleet is row 1.

### 4 and 5. Terminal: PASS

- `fleetctl agent show t1` → "shown (space throwaway-1, tab throwaway-1:P1.SS1.SH2.T1)", and the window then held t1.
- Look-only view (`t3-live-terminal-window`, frame 1): panel "t1 PC live", badge "live via herdr API", ticks 1 to 27 counting a line a second, "On this machine at its own size, 200×120. Type here…". The log shows the stale-label and API-off cases falling back to `hc`. I viewed frame 1 only; frames 2 to 6 I judged from the log lines.

### 6. Templates list: PASS

`go templates` on the live fleet drew in under 5 s: "Templates, 15 templates for FleetCommand", back-end open with Role, Program, Model, Effort, Skills, Tools, MCP servers, Machines, Done means, the check line "Check passes…" and Save for This project / Every project. It needs no store.

### 7. Templates Save "This project": BROKEN (misleads)

- Should see (page text): "Writes FleetCommand's own copy in its repo now."
- Steps: pick builder, set Effort high, Save.
- Actually: the page says "✓ Saved to this project: <home>\.fleet\agents\builder.toml" and the row shows "This project's copy · high". But the throwaway repo's builder is unchanged (the proof's own check: "builder after "this project" save: source=built-in effort=medium"). The file went into the home folder. Frame: `agents-img/templates-save-wrong-folder.png`.
- Cause: `templatesview.js:72` `S.root = slug ? cachedSpacedock(slug)?.path ?? "" : ""`; `:91` and `:141` then send no `--root`, and `fleetctl agent template set --scope project` writes under the working folder. The page keeps this root only when the spacedock is cached. In row 1's state it is not cached, so a real Save lands in the wrong folder and says it worked.
- Not found in git log as a bug before.

### 9, 10. Limits: PASS

- Live page draws "Fleet caps … Claude Code 0 running of 20, Antigravity 0 running of 5", "Overrides: No override is active.", "Your main computer: mac rog pc, None set", "Charter: W:\Code\Github\FleetCommand\.fleet\ops.toml".
- "0 running" is not a product finding. `fleetctl director plan --json` run directly says claude-code 12 of 20 running (mac 5 cloud); the window's private core has no agents, and the count comes from the core. Running counts therefore cannot be tested in a hidden window.
- Throwaway: Opus cap 20 refused, cap stayed 5; cap set to 4 gave 4; the override was written ("claude-code = none until 2026-12-21T14:33:10Z"). I did not inspect the frames.

### 11. Limits per-machine: BROKEN (misleads)

`machine-limits:<here>|minCloud=4,minFreeGb=12` opened "Machines > windows > Settings" with "Machine windows does not exist." The charter stayed at min_cloud=5. The window calls this PC `this-machine`; the manual says the PC is called `windows`. Cause not found in code (`palette.js:206-211`, `limitsview.js` `devLimits`). It may be the proof's machine name for the Mac run.

### 12. Agent builder: BROKEN (unconfirmed)

`templates:<slug>|new` (and the proof's `from`, `kit`, `name`, `bsave`) never opened the builder: frames 2 to 4 of `p27-builder-window` are the Templates list unchanged; then `show("front-demo")` read an empty answer and the proof crashed (`dev/p27-builder-window.ts:206`, JSON parse of nothing). In the live window `new` also left the list showing (10 s wait). I could not press the real "New agent" button. Treat as unproven until the owner clicks it; cause not found.

### 13. Agent map: EMPTY (blocks)

- Should see (§18): ships in sectors; counts at top right.
- Actually: header "Map · No agents", "No agents yet: the village is empty. [+ Add an agent]", six sector pictures with no ships, "Past ships 0". Status bar "Live store: reading every value…".
- Headless check for the same fleet: 181 lines, Mothball Yard 27, Spacedock 8, Neutral Zone 8, Ion Nebula 2, with named ships.
- The message says nothing is wrong ("village is empty") when the truth is "not loaded".

### 15. Topology: WRONG (misleads)

Window, All fleets: each of 9 fleets reads "0 spacedocks · 0 ships · 0 captains · 0 commanders · 0 fighters, First Mate none running". Headless check: Mac fleet "11 spacedocks · 0 ships · 0 captains · 3 commanders", PC fleet "27 spacedocks · 1 ships · 0 captains · 5 commanders". The fleet picker also lists "This fleet" and `macstudios-mac-studio` as separate chips, while the check lists `prince-desktop`. Frame: `agents-img/topology-live.png`. The PC fleet's "Ship P1.SS1.SH1: doing · captain in command" sits beside "0 captains" (possible count mismatch; seen in the check only, not looked into).

### 18. Screen check: WRONG (misleads)

121 pages, `problems: []` on all, 138 s. It agrees with itself on every machine and cannot flag a window that cannot read values. It also needed 138 s; 8 draws took over 3 s, the slowest Decisions 39.8 s and Dashboard 17.8 s (Mac fleet choice, cold).

## Repeats found in git log

- Live store link and empty pages: P26.SS3.SH1.T1 → P26.SS4.SH1.T1/T2/T3 (pages move to live values, 20 Dec) → P26.SS5.SH1.T1 (9591f750, "pages keep the last values marked 'as of' while the store is down") → P10.SS1.SH1.T222 (80b89422, Map and Spacedocks "draw last.json while the store is down; retry every 0.5 s") → T224 (merged f4a3930f). Each claimed the same outcome; the page is still empty today.
- Empty list after a failed read: 1f47dc00 (28 Nov), 6d504192 (12 Dec), 6fec7aa7 (19 Dec, chat went empty on a failed read).
- Screen check made faster once (T109, 16 Dec) and drawn in minutes since.

## What I did not do

- Did not look at the owner's own window.
- Did not press real buttons (no pointer in a hidden window); everything went through the dev palette commands and `fleetctl`.
- Did not test Map card actions, drag to start or stop, Topology click-through, or the agent page buttons (rows 2, 14, 16).
- Did not run the Mac or ROG; every result is the PC.

Screenshots not kept in the repo (size) were in the session's scratch folder: the Map frame, the Limits frame and the look-only terminal frame.

## Added on the supervisor's request (message 2): clicking Agents opens "New loose agent"

Owner report 08:35: clicking Agents opens the New Loose Agent dialog, not the agent list. Fix task: P10.SS1.SH1.T232.

- **What I saw of the click:** nothing. My window has no pointer, so I never pressed the Agents (bot) icon. I opened the page with `go:project:FleetCommand@agents`, which goes straight to a project's tab and skips the icon's handler. What I did see in that state is the cause below: the list empty ("AGENTS 0", skeletons, "0 agents") because the live-store link had dropped.
- **Why the click does this (code, not observed):** the bot icon runs `sidebar.js:189-196`. It opens the last agent page if one is known (`ok(last)`); else, if `allAgents(projects)` is empty and no herdr-only agents exist, it runs `openForm("loose-agent", {})` (line 194, the New loose agent dialog); else it opens the first agent. `allAgents` is built from the same spacedock and agent list that was empty in rows 1 and 13 (`sidebar.js:121-138`). So with the store link down, "no agents known" is read as "this fleet has none", and the owner is offered to create one. The line was written on 19 Nov (7a349ecb, "Add fleet-view layout and mod") for a truly empty fleet; nothing tells "not loaded" from "empty" there.
- **Same mistake elsewhere:** the Map says "No agents yet: the village is empty. [+ Add an agent]" in the same state (row 13), and the machines branch two lines above does the same with `vm-add` (`sidebar.js:186`).
- **Verdict for the table:** BROKEN, blocks the owner; same root cause as row 1. I did not reproduce the click itself.
- **Idea (not done):** when the store is not live or no spacedock list has loaded, show the "not loaded" sentence instead of opening a form.

## Added on the supervisor's request (message 1): TURN reads 0 for working agents

Seen 21 Dec about 09:15 with `fleetctl agent ls`: T5 (`t1cs`, claude-code, working, 2 minutes in, cost $0.02 on its status line) shows TURN 0; Mac `cmd-p10.ss1.sh1.t229/230/231` (working) show 0; T1 to T4 (done) show 1; the first mate shows 1149.

- **Where TURN comes from:** `src/agent-cli.ts:235` prints `r.turn`, which is `t.turn ?? 0` (`src/adapters.ts:2016`) from herdr-core's `terminal.get`. It is the core's own counter (`hc get t1cs` gives `"turn":0`). It is not read from the transcript. The Agents page does not show it (no `turn` in `mods/fleet-view/agentsview.js` or `lib.js`).
- **What moves it:** `src/herdr/types.ts:83,281` say it is "the turn when the text went in", reported by `terminal.send` and `terminal.keys`, and `src/herdr/events.ts:167` copies `turn` events. So it counts text that went in through the core. Claude Code has no `messageFlag` (only agy and one other class set `-i`, `adapters.ts:939,1011`), so its brief goes in by `terminal.send` (`adapters.ts:1863`), which is why T1 to T4 read 1 after theirs.
- **Why it stays 0:** not found. A working agent at 0 means the core saw no text go in, yet the agent is working. Candidates, none proven: the brief was pasted by a path the core does not count; the core is still holding the send (it waits for 3 s of quiet, up to 60 s after a person's last key, `docs/development.md:905`); or the counter lags the status. T5 was redispatched at 15:11Z (second `ship.dispatch`, kind build), which fits a freshly started terminal, but it was already working with its title set. The core is a separate program and its counter code is not in this repo.
- **Effect:** TURN is not a safe "is it doing something" signal. `adapters.ts:1938` (late-landed brief check) and `src/token-ledger.ts:224` (`reading.turn <= done` skips usage) both rely on it, so a stuck 0 may also hide token usage for that agent. That second point is from reading the code, not tested.
