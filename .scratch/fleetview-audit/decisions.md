# FleetView audit: Decisions, Artifacts, Clipboard, Bugs, Assimilations, reviews and PRs, search, shortcuts, toasts, tour, splash

Task P30.SS1.SH1.T5 (scout). Run 21 Dec 2026 on the PC (Windows), checkout `fleet/cmd/P30.SS1.SH1.T5` at `0915c86a`.
Nothing in the repo was changed except this file.

## How it was tested

- **Live fleet, looked at only.** A private herdr-core plus a hidden window (`dev/proof-window.ts`, hidden desktop; no `--show-window`) with this checkout's FleetView installed into a throwaway Herdr home, reading the real fleet home (`%LOCALAPPDATA%\FleetCommand`). Used for: Decisions, Artifacts, Clipboard, Bugs, Assimilations, the PRs tab, shortcuts, palette. Nothing was written.
- **Throwaway fleet, for anything that writes.** `assets/demo/sample-fleet.json` turned into a repo + its own fleet home under `%TEMP%` (the `dev/p24-product-shots-window.ts` recipe). Used for: answering a decision, the Report-a-bug and New-Assimilation dialogs, the sample-data switch, the tour. The throwaway tree was deleted afterwards.
- **Driving.** There is no pointer in a hidden window, so each view was opened with `herdr-app do fleet-view.<command>` (`go:<kind>`, `decide:<id>`, `form-submit`, `report-bug`, ...) and read from `herdr-app shot` frames. Text could not be typed into fields, so a button that needs typed text is listed under "Not driven".
- `fleetctl screen check --here --json --pages decisions,bugs,assimilations` was run once (69 s).
- Four hidden windows were opened (two on the live fleet, two on the throwaway one). All four were stopped with their stop file; each wrote `closed`, and the pids (33148, 37660, 456, 27812) were gone afterwards. The throwaway tree under `%TEMP%` was removed.
- One slip: an early bare `herdr-app do mod.open` (no window env) was sent to whatever window the machine's default Herdr home answers. It was refused for a missing argument, so it changed nothing.

## Summary table

Verdicts: PASS / BROKEN / EMPTY / WRONG / SLOW / MISSING.

| # | Item | Verdict | Severity | Cause | Repeat of |
|---|------|---------|----------|-------|-----------|
| 1 | Whole window after Keyboard shortcuts sheet is opened (Ctrl+/, `fleet-view.shortcuts`) | **BROKEN** | blocks the owner | every pane renders "Updating…" for good: stale-build check `lib.js:42-51` + `main.js:64`; the rebuild it asks for does not happen (`docs/development.md:2533`). What first re-evaluates `lib.js` is not found | T161 (staleRenew); see row 20 |
| 2 | Whole window after a `layout.switch` sent right after start | **BROKEN** | blocks the owner | same mechanism as 1 | T161 |
| 3 | Decisions, first draw on a fleet whose list is not ready | **WRONG** | misleads | `decisions.js:1069` and `:1071` print the read error and "Nothing waits on you." together while data is still loading; the error text `local: not listed` came from the private core's fleet list, origin not found | none found |
| 4 | Decisions, time to show data on the throwaway fleet | **SLOW** | misleads | first frame at 6 s showed error + "Nothing waits on you."; correct rows were there at the next frame, 20+ s later. Cause not found | none found |
| 5 | Toast "Updated to 0.1.21 · What changed" | **WRONG** | cosmetic | in every frame for 10+ minutes, never went away on its own, in all 4 windows. Probably first run of a fresh Herdr home, so may not happen in the owner's window. Cause not found | none found |
| 6 | Decisions page, live fleet (PC fleet) | PASS | | 0 waiting / 20 decided, same as `fleetctl status` and `screen check` | |
| 7 | Decide button → dialog | PASS | | options, recommended tag, "Why", own-answer box, Enter/Esc hints all drawn | |
| 8 | Record decision | PASS | | plan updated and page redrawn "Decided 2026-12-21: In the form and on the server" within ~2 s on the throwaway fleet | |
| 9 | Artifacts | PASS | | 4 plans listed; Plan/Breakdown/Map tabs; "1246 of 1296 Tasks done" shown (the count itself not checked against the plan file) | |
| 10 | Clipboard (empty) | PASS | | "Nothing saved yet. New snippet": `clipboard.json` really holds `{"items": []}` | |
| 11 | Bugs page (live) | PASS | | 29 bugs, all Closed, B29 newest (reported 2 Dec); matches the screen check's 29 | |
| 12 | Report a bug dialog + empty submit | PASS | | dialog draws; empty submit shows "Required: Title" and stays open | |
| 13 | Assimilations page (empty) | PASS | | "0 Assimilations on every machine"; `fleetctl assimilation list --json` is `[]` | |
| 14 | Assimilations sample data switch | PASS | | 4 sample rows, "Show the real ones" button | |
| 15 | New Assimilation dialog + empty submit | PASS | | draws; shows "Required: What to understand" | |
| 16 | Project > PRs tab | PASS | | "No open pull requests." and `gh pr list` is empty | |
| 17 | Command palette (Ctrl+K / `fleet-view.palette`) | PASS | | drawn with Actions list; window unharmed afterwards | |
| 18 | Tour (start, step 1 of 23, Esc / `tour-end`) | PASS | | "Hi, I'm Codie… 1 of 23" with demo data; `tour-end` closes it | |
| 19 | Start-up splash | PASS (by decision) | | `showSplash()` has no caller (`splash.js:22`); commit `b418f5f4` turned the splash off on purpose | |
| 20 | `fleetctl screen check` vs what was seen | note | misleads | see below: reports no problems while item 1 blanks the real window | |

Counts: **PASS 14 · BROKEN 2 · EMPTY 0 · WRONG 2 · SLOW 1 · MISSING 0** (plus 1 note, row 20).

## Not driven (could not be tested here, no verdict)

No pointer and no way to type into a field in a hidden window, so these were not run and are not claimed to work:

- Decisions: the Prompts tab, the fleet chooser, "Approve", "Accept all", Grilling answers.
- Artifacts: the "convert" actions and map view.
- Clipboard: New snippet, Copy, Pin, Edit, Delete, the Enter/E/P keys (code read only, `clipboard.js:57-84`).
- Bugs: Report bug submit, the project and state filters, and the opened bug's fix Task link.
- Assimilations: Start, an assimilation's detail page.
- Review and Changes (`review.js`), the pull-request create button, global search (`search.js`, the index is built over projects, tasks, agents, clipboard and secrets with a 15 s cache), Ctrl+J, the notifier's toast rules.

## Details

### 1 and 2. Everything blank after the shortcuts sheet or a `layout.switch` (BROKEN, blocks the owner)

This is the most likely cause of "chat is blank AGAIN" and "half the views don't work".

**What the owner should get.** `docs/development.md:2533`: a view of an old build "shows 'Updating…' and asks once every 10 s for its layout to be rebuilt (`layout.switch` to the shown layout), so the new build runs the next time the layout is shown". Opening the shortcuts sheet (Ctrl+/, listed in `keys.json`) should just show the sheet.

**What happens.**
1. Window up and drawing normally (Dashboard, Decisions, Bugs and so on all fine).
2. `herdr-app do fleet-view.shortcuts`. The sheet draws, but the frame behind it is already text "Updating…" in the sidebar, header, view and status bar places (frame `s_short.png`: "UpdatiUpdating… / ng…" scattered top left, the sheet in the middle).
3. After closing it, or without closing, every pane stays "Updating…" for good (checked for 30+ s on one window, and again on a second, fresh window). `herdr-app status` says `errors: []` and `overlays: []`, so nothing tells the owner.
4. Reproduced 2 of 2 on fresh windows. Opening the palette alone (width 560) did not do it; the shortcuts sheet opens the same palette overlay at width 860 (`palette.js:314`).
5. Also reproduced the first time by sending `layout.switch --name fleet-view` right after the window answered `status`; a window left alone for 20 s drew normally (frame `b1.png`).

**Likely cause (read, not guessed).**
- `main.js:64`: `if (!this.overlayId && staleRenew(cx)) return div().child("Updating…")`. Every pane in the main window does this check on every render.
- `lib.js:36-51`: `BUILD` is created each time `lib.js` is evaluated, and `globalThis.__fvBuildNow` points at the newest one. Any second evaluation of `lib.js` (a new overlay's module graph, a layout rebuild) makes every other live view "not current".
- The only repair is `lib.js:47`, `run("layout.switch", { name })` to the layout already shown. `docs/development.md:2533` says "that Herdr rebuilds on `layout.switch` was not seen in the app (no session with window control)". This audit saw it: it does not rebuild, so the views stay stale for good.
- What exactly re-evaluates `lib.js` when the shortcuts sheet opens, but not the palette, is **cause not found**.

**Repeat.** Same mechanism as the "A live upgrade and the hidden layout (plan task 161)" section, `docs/development.md:2531`; its own tests only check the request is sent, not that the window recovers (`test/fleet-view-t161.test.ts`).

**Why nobody saw it.** `fleetctl screen check` draws the installed mod headlessly and cannot see a stale-build blank (row 20).

**Idea for the fix plan.** Make a stale pane re-render by itself (re-import or reload the module) instead of waiting for a layout rebuild that does not come, and add a proof that opens the shortcuts sheet, then takes a frame and fails on the word "Updating…".

### 3 and 4. Decisions: wrong first draw, slow (WRONG + SLOW, misleads)

- Expected: `docs/development.md` says the Decisions page lists what waits on the owner, with the header "n waiting".
- Seen on the throwaway fleet (1 real open decision, `fleetctl status` lists it as `WAITING ON YOU`): about 6 s after `go:decisions` the page showed in orange "Could not read the decisions: local: not listed" and below it "Nothing waits on you.", with the title bar saying "Nothing waiting". A later frame had the correct card ("1 waiting on you", Decide button).
- The sentence "Nothing waits on you." is drawn although the read failed (`decisions.js:1069` draws the error, `:1071` draws the empty line when there is no grill list). A person would take it as an all-clear.
- The live-fleet window drew the right rows by the first frame (5 s), so the slowness showed on the throwaway fleet with a private core that knows no other machines. It is not shown that the owner's own window has this.
- Related: the Dashboard on the same throwaway fleet, a minute after the decision was recorded, still said "Needs you 1" and "Blocked · waiting on you 1" while the Decisions page said 0 waiting. The plan task stays `blocked` after its decision is answered, until something moves it. That is the Dashboard's page (another audit) but it contradicts this one.

### 5. Update toast that never goes (WRONG, cosmetic)

"Updated to 0.1.21 · What changed" with an × sat at bottom right in every frame of every window for 10+ minutes. Fresh Herdr home, so probably a first-run notice. Whether it dismisses itself in the owner's window was not checked.

### 6 to 8. Decisions that work

Live: `Decisions 0 · Prompts 0`, per-project chips, "FleetCommand: 0 waiting · 20 decided · All decided" (same as `fleetctl status` and the `screen check` text). The sample hold for T2·D1 opened a dialog with the recommended option, why, other options and a write-your-own box; `form-submit` recorded it, `fleetctl status` stopped listing it within 2 s and the page showed "Decided 2026-12-21".
Not seen: any "recorded" toast (frames were taken 2-3 s later).

### 9 to 16. Pages that draw correctly

Artifacts (4 plans), Clipboard (empty on purpose), Bugs (29 closed; the newest is from 2 Dec, so no bug has been reported through this page since), Assimilations (none), the PRs tab, the dialogs. All match the data files or CLI.

### 19. Splash

`splash.js` is complete but `showSplash()` is never called (`grep` finds no caller); `git log` shows `b418f5f4 "Turn off the FleetView start-up splash"`. Not a defect, listed so nobody searches for it.

### 20. `fleetctl screen check` disagreeing with the window

- It returned `problems: []` for every page on every fleet (11 choices) in 69.8 s, while the real window blanked after the shortcuts sheet. It draws `modDir: ~/.config/herdr-app/mods/fleet-view` (the installed copy, not this checkout) and text only, so it can neither see the stale-build blank nor the layout.
- For decisions, bugs and assimilations its numbers agree with what was seen (0 waiting, 29 bugs, 0 assimilations).
- 69.8 s for 3 pages: too slow to run after every change.

## Git history of the broken items

- Item 1/2: `P10.SS1.SH1.T161` (staleRenew and "Updating…"), merged as `67416612`; it shipped without proof that the window recovers.
- The Decisions page has a long record of fixes (B28 "Decisions on the PC cannot record an answer for a Mac item", T157, T81, T92, T68), none for the first-draw error above.
- Not repeats: items 6-19 pass.
