# FleetView audit: Dashboard, Tasks page, Projects, Spacedocks, Plans board and task panel

Task P30.SS1.SH1.T2 (scout). Findings only: no code, config, plan or fleet state was changed.
Audited 21 Dec 2026, 08:10 to 08:35 CST, on the PC (Windows), build 0.10.3 (f4a3930f 2026-12-21).

## Result in one paragraph

Four things stop the owner seeing the truth in this area. (1) A hidden FleetView window turned into a screen of
"Updating…" text about 50 s after it started and stayed that way, in 4 of 6 runs. (2) The Plans board never drew a plan:
"Loading plans…" for 40 s or more, or a false "No plans yet". A task for it, P10.SS1.SH1.T230, has been "doing" since
21 Dec 14:29Z. (3) The Dashboard says "Needs you 0 · all clear · Nothing needs you right now" for at least 15 s while the
Tasks page in the same build shows 7 agents running, and when it does have data it counts 43 "needs you" of which 40 are
machine notes. (4) The plan holds 18 copies of two tickets (T192 to T210) that read "doing"/"working" with no agent, so the
Tasks page lists them as working and the Projects page says "In progress, but no Commander is on it" on every row.
`fleetctl screen check` reported no problem on any of this.

## How it was tested, and the limits

- Real window: a hidden FleetView window (Herdr app, FleetView layout) opened only through `openProofWindow`
  (`dev/proof-window.ts`, a hidden Windows desktop), pointed at the live fleet home read-only. My driver is not committed (no code in this
  task); it follows `dev/t183-projects-window.ts`. It started 6 windows, took 40 frames with `herdr-app shot`, drove pages with
  `herdr-app do fleet-view.<command>` and read `herdr-app status`. No `--show-window`, no mouse, no keys.
- Limits of that window (so some rows may differ in the owner's own window):
  - It runs on a private core that knows the Mac and the ROG, not the owner's core, so the PC's own agents (cmd-p30.t1 to t5, the PC first-mate) and the PC machine count are absent: "Machines online 3/3", not 10/10.
  - It has no live-store link, so it uses the `fleetctl` fan-out.
  - `windowHidden()` (`lib.js:3211`) can slow its timers.
  - Frames are pictures (in the author's scratch folder, not committed); the tables quote what they drew.
- Live data: `fleetctl screen check --here --json --pages dashboard,tasks,spacedocks` (90 s, all 11 fleet choices) gave the drawn text and
  counts. `fleetctl plan list --json` (run in the repo root) gave the plan.
- Not exercised: every button that writes (dispatch, send, answer, accept, delete, save, start, stop, close). No throwaway fleet
  was built, so those are NOT TESTED and are not counted below. Rows marked "(screen check)" were read from its drawn text, not seen in a frame.
- `screen check --pages` has no `projects`, `artifacts` (Plans) or task-panel page, so it cannot see most of what is broken here (row 25).

## Summary table

Verdicts: PASS, BROKEN, EMPTY, WRONG, SLOW, MISSING. Severity: B = blocks the owner, M = misleads, C = cosmetic.

| # | Item | Verdict | Sev | Cause (file:line) | Repeat of |
|---|------|---------|-----|-------------------|-----------|
| 1 | Window stays usable after ~50 s | BROKEN | B | `main.js:64` + `lib.js:42`: every part drew "Updating…" for good; trigger not found | b40eeede, plan task 161 |
| 2 | Dashboard tiles Agents / Needs you / Blocked / Open / Done | WRONG | M | read waits on `screen fleet` (27 s); drawn as 0 and "all clear" meanwhile; cause partly found | T222, T227, T191 |
| 3 | Dashboard "Needs you" list (screen check) | WRONG | M | 40 of 43 are machine notes, 3 identical; tile says 0; cause not found | none found |
| 4 | Dashboard Activity and throughput charts | EMPTY | M | drew "0 events · 30 days"; screen check shows 36K events; cause not found | none found |
| 5 | Dashboard "Limits left" (screen check) | EMPTY | C | text ends "Checking…"; cause not found | none found |
| 6 | Dashboard "Dollars wasted" value | WRONG | C | "$223,911…" cut off; cause not found | none found |
| 7 | Dashboard load time | SLOW | M | `fleetctl screen fleet --json` took 27.3 s; Mac's own page draw took 51 s in screen check | T109, B49 |
| 8 | Dashboard Spent today / week / month / since first record | PASS | | values by 3 to 15 s | |
| 9 | Tasks page: running agents and task list | PASS | | data at 3 s | |
| 10 | Tasks page: 18 tickets shown "working" with no agent | WRONG | M | 18 plan items T192 to T210 are "doing" with no agent; cause of the copies not found | none found |
| 11 | Status bar "0 agents · 0 working" | WRONG | M | said 0/0 beside a Tasks page listing 7 agents; 5/4 later; cause not found | none found |
| 12 | Projects page: load | PASS | | full cards at 4 s | |
| 13 | Projects page: "0 with a Commander working" | WRONG | M | 0 shown; screen check says 1; Tasks page lists 3 Commanders working; cause not found | none found |
| 14 | Projects page: FleetCommand listed twice | WRONG | M | one card "on macstudios-mac-studio", one "on rog", same numbers; `spacedockPlanEntry` is meant to give one per project | T83, B45 |
| 15 | Projects page: "In progress, but no Commander is on it" on every row | WRONG | M | the zombie items of row 10 | none found |
| 16 | Spacedocks sidebar list | BROKEN | M | "SPACEDOCKS 0" and "spacedock list faile…" at 7 to 17 s; `sidebar.js:345`; error text not captured | T222 |
| 17 | Spacedocks page (screen check) | PASS | | 506 lines, 32 spacedocks | |
| 18 | Plans board (Artifacts) opening | BROKEN | B | "Loading plans…" 40 s or more; errors swallowed `artifacts.js:129`; `:568` | B14, T83, T84, T92, T230 (open) |
| 19 | Plans board false text "No plans yet: no spacedock has a plan" | WRONG | B | same loader, empty list read as "no plans": `artifacts.js:134`, `:568` | T230 (open) |
| 20 | Plan breakdown (`plan-tree`) and Artifacts map (`plan-map`) | BROKEN | B | never drew; window stuck on "Loading plans…" then "Updating…" (rows 1, 18) | T230 (open) |
| 21 | Plan item picker (`plan-pick:<id>`) | BROKEN | B | toast "Not in any plan" path, `palette.js:162`, nothing to pick | T84, T230 (open) |
| 22 | Task detail panel (`changes:…\|open`) | EMPTY | B | panel drew the title "Task" and grey bars at 7 s, never text; no data to open | P22.SS1.SH1.T2 (built it) |
| 23 | Fleet selector as it changes these pages | WRONG | M | Tasks and Spacedocks drew the same for all 11 choices; control not seen in any frame; cause not found | B9 |
| 24 | Palette `go:tasks-page`, `go:projects-page`, `go:plan-tree` | BROKEN | C | `palette.js:109` letters only, no hyphen; says ok and does nothing | none found |
| 25 | `screen check` coverage of projects, plans, task panel | MISSING | M | `--pages` has no such page; says "no differences" while rows 1, 16, 18 to 22 fail | T60 |

Palette entries `dashboard`, `tasks-page`, `projects-page` and `artifacts` each opened their page (PASS, not a separate row).
Counts: PASS 5, BROKEN 6, EMPTY 3, WRONG 9, SLOW 1, MISSING 1 (25 rows). Rows by severity: blocks 6 (1, 18, 19, 20, 21, 22),
misleads 15, cosmetic 4.

## Details

### 1. Window turns into "Updating…" about 50 s after it starts (BROKEN, blocks)

- Owner should see: the page they opened. Source: `lib.js:39-41` comment: "A view of an old build asks, as it is rendered, for its
  layout to be rebuilt, at most once every 10 s, and says it is updating meanwhile." The rebuild is meant to be brief.
- Actual: after the window had run about 50 s, every part (header, sidebar, status bar, centre) drew the text "Updating…", wrapped in
  the narrow sidebar as "Updati/ng…". It stayed 3 minutes in run 2 and at least 30 s more in runs 4 and 5. `herdr-app status`
  said `errors: []` and `layout: fleet-view` throughout. Frames: dashboard at 15 s fine, at 60 s "Updating…"; artifacts fine at 4 s, "Updating…" at 20 s.
  The first bad frame matched the one with the toast "11 new items need you · FleetCommand", and `status` listed
  `overlays: ["fleet-view"]` at the step before it.
- Reproduce: start a hidden window on the live fleet home, run `herdr-app do layout.switch --name fleet-view`, wait 50 to 60 s, `herdr-app shot`.
  4 of 6 runs; the 2 good runs were shorter than 50 s.
- Cause: `main.js:64` returns "Updating…" when `staleRenew(cx)` is true. `lib.js:42-51` is true whenever `globalThis.__fvBuildNow` is
  not this module's `BUILD`, so any second evaluation of `lib.js` marks every part stale. It asks for `layout.switch` to the layout already shown; that did not rebuild
  anything here. What triggered the second evaluation is not found (the toast overlay is a guess). Cause not found beyond this.
- Caveat: seen only in the hidden-desktop window. Not seen in the owner's window; the owner reports blank pages, which fits.
- Repeat: b40eeede "A hidden layout takes the new build after a live upgrade" fixed one path to the same state.

### 2 to 7. Dashboard

- Expected, `docs/development.md` and the Dashboard code: tiles "Agents working", "Needs you", "Blocked · waiting on you", "Open tasks" show the fleet's counts.
- Actual in the window (frames at 8 s in run 1, 5 s and 15 s in run 5): Agents working 0 "of 0", Needs you 0 "all clear", Blocked 0 "nothing blocked", Tasks done 0, Open tasks 0,
  Activity "0 events · 30 days", and the list pane says "Nothing needs you right now. Open mailbox". Spend and token tiles had values
  by then. In the same build, the Tasks page at 3 s listed 7 running agents. Screen check draws the same page with data:
  Agents working 8, Needs you 43 ("2 blocked · 1 review · 40 asking"), Open tasks 65, Done 7d 433, Activity "36K events".
  So the page says "all clear" while data is loading, and the owner cannot tell it from the truth.
- Row 3: of the 43 "Needs you" items, 40 are "asking": watcher and first-mate notes, for example "After the Mac's login, 1 service does not answer: guacd-drive (created)" three times (1h 12m, 4h 49m, 5h 7m old), and a first-mate status reply. The Decisions tile reads 0 beside "Needs you 43". "Blocked · waiting on you" says 2 and the Spacedocks page says "1 waiting on you".
- Row 5: the text ends with "Limits left | Checking…".
- Row 6: "Dollars wasted $223,911…" is cut off by the tile (also "683 failures · newest 2026-12-21…").
- Row 7: measured `fleetctl screen fleet --json` 27.3 s here (226 KB); docs say 15 to 21 s. Screen check took 51 s to draw the Mac's Dashboard and 3.2 to 3.7 s for the Mac's Tasks and Spacedocks. The 3-second rule is broken for any page that waits on this read.
- Cause (partly found): the tiles read the fleet-wide `screen fleet` answer (`lib.js` `fleetData`); until it returns the tiles are drawn with zeros instead of a "reading" state (spend tiles do show "reading spend"). Why the Needs-you
  counts of the 40 "asking" items or the Decisions tile differ: cause not found.
- Repeat: T222 "Store down: Tasks, Map and Spacedocks draw the last values at once", T227 "pages and chat go empty" (doing), T191/T193 "dashboards stop updating" and T109 (page draw speed).

### 10, 11, 15. Tasks page and the zombie tickets (WRONG, misleads)

- Tasks page at 3 s: fine, with "Running agents" (7 rows) and "Tasks in FleetCommand on This fleet". Then 18 rows
  P10.SS1.SH1.T192 to T208 and T210 read "working" ("ROG: Ctrl+= and Ctrl+- do not change FleetView font size" and "ROG: FleetView shows every machine offline…", alternating).
- `fleetctl plan list --json`: T192 to T208 and T210 are status `doing`, no assignee; T211 `blocked`. All 20 carry the same `detail.agent cmd-p10.ss1.sh1.t187`, worktree
  `…cmd-P10.SS1.SH1.T187`, created 2026-12-20T19:37:34Z: one dispatch record copied onto 20 tickets. No agent is on them. The same plan holds 74 "Decision: The manuals changed: publish the docs update?" tasks (all done), 10 copies of "Decision: Cause found: the ROG's keys.json was edited" and 28 `doing` tasks in all against 8 agents.
- Effect: the Projects page lists "Waiting on: … In progress, but no Commander is on it." on every row (5 shown "and 22 more" in the window, 6 shown "and 15 more" in screen check), and "Agents working 8" disagrees with a board "In Progress 30".
- Cause of the copies: not found. Cause of the display: the pages trust plan status. Row 11: the footer drew "0 agents · 0 working" in the same frame as the 7 agents (later "5 agents · 4 working", still not 7).
- Repeat: this is the pattern of the owner's "loops burning tokens" report (P30.SS1.SH1.T6); T191 (done) and T211 (blocked, rog-suspended) carry the same two titles.

### 12 to 14. Projects page

- Load: PASS. "16 projects: 3 waiting on you · 5 waiting · 8 idle" with progress bars (FleetCommand 686 of 737 done, 93%) at 4 s.
- Row 13: header chip "0 with a Commander working" while the Tasks page lists Commanders working. Screen check says "1 with a Commander working" (and 5 Commanders ran on the PC at the time).
- Row 14: FleetCommand appears as two cards, "on macstudios-mac-studio" and "on rog", with the same 686 of 737. The code says one entry per project (`artifacts.js:71` comment, task P10.SS1.SH1.T83); the Projects page has its own list. Cause not found.

### 16, 17. Spacedocks sidebar and page

- Sidebar in a window 7 to 17 s old: header "SPACEDOCKS 0", one warning row "spacedock list faile…" (the full text is built at `sidebar.js:345`:
  `spacedock list failed on <fleet>: <err>`; truncated in the frame, so the error was not captured), main page a grey skeleton. By 36 s the Projects page had the same spacedocks, so it is slow or flaky, not permanent.
- Screen check Spacedocks page: 506 lines, "1 waiting on you · 1 with a Commander working · 3 waiting on something else · 27 idle" = 32 spacedocks. PASS.
- Cause: not found. Repeat: T222.

### 18 to 21. Plans board

- Expected, `artifacts.js` header and `docs/development.md`: the Plans page lists each spacedock's plan; `plan-open:<id>` / `plan-pick:<id>` show the item and its branch; Plan breakdown and Artifacts map are palette entries
  (`palette.js:90-91`).
- Actual: `artifacts` showed "Loading plans…" at 8 s, at 40 s and at 20 s in three runs. In a fourth run, 7 s after start, it showed
  "No plans yet: no spacedock has a plan (`fleetctl task add`) and no worker has written a report." The plan exists (2,305 items, 4 MB).
  `plan-pick:P30.SS1.SH1.T2` drew the same "No plans yet" page. `plan-tree` and `plan-map` never drew a tree or a map.
- Cause (found): `loadArtifacts` (`artifacts.js:129`) wraps each read in `try { … } catch {}` and the outer one too (`:131`), so a failed or slow read is dropped; `:134` retries in 5 s;
  `:568` shows "Loading plans…" until the first read returns, then "No plans yet…" for an empty list, which blames the user. `spacedockPlans` (`artifacts.js:86`) awaits each spacedock's snapshot in turn, and the fleet read is 27 s, so on a slow read the list is empty for tens of seconds. Why it never filled in 40 s is not found.
- Repeat: B14 (dcbfccc5, "Loading plans…" in demo mode), T83, T84, T92 built the page; **P10.SS1.SH1.T230 "Plans screen not working on any machine: restore it, proven in the real window" is `doing` since 2026-12-21T14:29Z** and is this finding.

### 22. Task detail panel

- `changes:FleetCommand|P30.SS1.SH1.T2|open` opened the right-hand panel: title "Task", back and close buttons, and grey placeholder bars at 7 s. No text came. The page behind was the Spacedocks skeleton (row 16), so the panel had no spacedock to read. Not re-tried after 7 s because the window went to "Updating…" (row 1). Cause: follows rows 1 and 16; not isolated.

### 23. Fleet selector

- Expected: "a fleet picked in the selector narrows this list" (`sidebar.js:327`, bug B9).
- Actual: in screen check, 11 choices (local, rog, 7 containers, Mac, All): Tasks (2,034 tasks, 31 repos, 12 agents) and Spacedocks (506 lines) were identical for all; Dashboard identical except the Mac's choice. I never saw the selector in a frame, so
  I could not use it. Cause not found; the screen check may not apply the choice. Treat as unconfirmed until driven in a real window.

### 24. `go:` palette command

- `palette.js:109`: `/^go:(?:project:(.+?)|vm:(.+?)|([a-z]+))(?:@([a-z]+))?$/`. `go:tasks-page` and `go:projects-page` do not match, `herdr-app do` says `{"ok": true}` and the window stays on the old page (the first run's "Tasks" and "Projects" frames were the Dashboard). Use the bare commands `tasks-page`, `projects-page`.

### 25. Screen check against what the owner sees

- Verdict: `problems: []` for every page and fleet choice in the run. Disagreements: it did not see "Updating…" (row 1), the empty Plans board (18 to 21), the failing sidebar (16), the zero Dashboard (2) or the zombie tickets (10, 15), because it draws
  with the data already read and has no `projects` or `artifacts` page. It also reported rows 3 and 5 without calling them differences.

## Notes for the fix plan (ideas only)

1. One test that opens the real window and fails on "Updating…", "Loading…" or "No plans yet" past 5 s, for each page in this list, on the live fleet.
2. Pages must say "reading" while a read is out, never 0 or "all clear"; and a failed read must show its error, not `catch {}` (artifacts.js:129-134).
3. Fix the 18 zombie tickets and find what copied T187's record 20 times; make a ticket with no live agent not read "working".
4. Add `projects`, `artifacts` and the task panel to `screen check --pages`, and make it fail on "Updating…".
5. Do T230 and T227 together with row 1; they are the same failure seen on three pages.

## Clean-up

All windows and private cores this task started were closed (`core.stop()`, window `close()`); my temp folders `fh30t2-*` are gone. The
processes still running began before this task, or after it finished (herdr-app 8892 and its core, started 08:05).
