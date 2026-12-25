# What the window check found (task P30.SS2.SH1.T1, 25 Dec 2026)

The fleet in every picture is made up: machines `sample-mac` and `sample-pc`, projects `sample-shop`, `sample-docs`, `sample-site`.

## The run this file describes

Run `2026-12-25T20-23-04` on the Mac, `bun src/cli.ts window check`, exit code 1. Its own lines:

- 37 pages visited, 111 pictures; the text reader read 37 of 37 ten-second pictures.
- **39 rows: 39 red, 0 not proven, 0 green.** The rows are the frame, 37 pages, and one page of the app that has no row.
- **The run fails: 21 new, 3 gone, 0 bad lines.** 53 lines of the known-faults file were used.
- The check tested on itself: 295 of 295 breaks seen on 37 pages.
- No draw was stopped. No folder and no process was left behind.

Which pictures a person read. All 37 ten-second pictures of the run before it (14:04 the same day) were read edge to edge by the builder; Part 3 comes from that reading. The code changed after that run in three small rules only (Part 5). Of the last run the builder read the Dashboard's picture, because its row differed; the other rows of the two runs say the same.

## Part 1. No page is green, and why

The frame around every page has two faults, so no page can be green:

| Fault in the frame | On | Task |
|---|---|---|
| "2 waiting for orders" in the status bar; the made-up fleet has 1 idle agent (the agent stopped at a question is counted too) | 37 of 37 pages | P30.SS2.SH3.T1 |
| "CPU –", "RAM –", "Disk –" in the status bar after 10 seconds | Dashboard, Tasks (the first two pages opened) | P30.SS2.SH6.T1 |

Six pages have no fault and no unproven number of their own. They are red only because of the frame. What was proven on each:

| Page | Proven |
|---|---|
| Tasks | it is the page asked for; header "Tasks"; 13 numbers equal the made-up fleet's; 5 of its texts shown; the picture shows 27 of 28 texts; no overlap; nothing cut off |
| Spacedock: PRs | page and header "Pull requests"; 15 numbers; the pull request's title; picture 8 of 10 texts; no overlap; nothing cut off |
| Spacedock: Settings | page and header "Settings"; 15 numbers; picture 7 of 7 texts; no overlap; nothing cut off |
| Clipboard | page and header; 12 numbers; 4 texts of the fleet; picture 3 of 3; no overlap; nothing cut off |
| A machine's page: Services | page and header; 16 numbers; 3 texts of the fleet; picture 10 of 10; no overlap; nothing cut off |
| Team chat, full width | it is the chat; 15 numbers; the chat's line; picture header "Chat"; picture 4 of 6 texts; no overlap; nothing cut off |

("Numbers" counts those of the side list and the frame's own parts on that page too.)

Thirteen more pages have no red fault of their own, but hold numbers with no expected value, so they would be NOT PROVEN without the frame: Spacedock Plan, Epics, Activity and Machines; Artifacts and its Plan breakdown and Map; Topology; Decisions; a machine's Access and Settings; Services; Settings. The other 18 pages have a red fault of their own (Parts 2 and 3).

## Part 2. The 21 new findings (no Task yet, each fails the run)

| # | Page | Finding | Cause, where traced |
|---|---|---|---|
| 1–6 | Dashboard | In this run the page stayed grey bars for all 10 seconds: "not drawn", four values "not shown", "still shows grey bars" | Not traced. In the run of 14:04 the same page drew, and said "Checking…" and "Dollars wasted …" after 10 seconds instead. The page differs from run to run. |
| 7 | Spacedock: Board | Ids lie over titles: the id "P1.SS1.SH1.T1.TG1" wraps to two lines in a narrow column, 13 rows | The id column is narrower than the id. |
| 8 | Spacedock: Agents | "Tokens 7d" is a dash for all 4 agents. The check's message names the wrong column (it quotes the task text beside it) | Not traced. |
| 9 | Spacedock: Agents | "Current task" cut with "…" | Column width. |
| 10, 12, 14 | Templates, Limits (side list), Map | Agent names cut to "cmd-p1…t3"; three agents of one project then differ only in the last two letters | The name is shortened in the middle by the product. |
| 11, 13 | Templates, Limits | The picture reader read "St...", "samp... 1" in this run only | Most likely the reader: it did not read these in the run before. Not a proven product fault. |
| 15 | Map | The same cut names in the picture | As 10. |
| 16, 17 | Assimilations | "0 Assimilations on every machine" and "No Assimilation yet"; the fleet has 1 (`fleetctl assimilation list` shows it) | Traced: nothing calls `assimilationChanges` (`src/livestore-keys.ts`), so no Assimilation is ever written to the live store the page reads. The same shape as Bugs. |
| 18 | Machines | Filter "Degraded 0" above two rows that say "Degraded" | Not traced. |
| 19 | A machine's page | Agent names cut in "Agents with access" | Column width. |
| 20 | Spend | "Claude Code session logs (Thi…" and "session-log tok…" cut | Column width. |
| 21 | A machine's page: Editor | The app has the page `vm:editor` and the check has no row for it | The check: a row needs an editor that opens in a hidden window. Not built. |

The 3 "gone" lines are the Dashboard's three known faults ("Checking…", dashes in "Review" and "Blocked", numbers with no expected value). They are gone only because the page did not draw at all in this run. **They must stay in the file.** This shows a gap in the known-faults rule: a page whose fault differs from run to run trips "new" and "gone" in turn.

## Part 3. Known faults, excused by a line (red, do not fail the run)

53 lines were used. By Task:

| Task | What |
|---|---|
| P30.SS2.SH1.T3 (G3) | Numbers with no expected value, one line per page: 27 lines used in this run |
| P30.SS2.SH3.T1 (D1) | Counts that disagree: Projects header "3 with a Commander working" for 2; Overview "Agents 4" for 3 and "Blocked 0" beside the Tasks tab's "Blocked 2"; side list "AGENTS 6" for 5 and "sample-shop 4" for 3; Map "All 8" for 5 and "2 waiting" for 1; Mailbox "All open 2" for 4; Ship's Log "2 waiting on you" for 4; the frame's "2 waiting for orders" |
| P30.SS2.SH2.T2 (C2) | Bugs says none with 2 in the fleet (traced: nothing calls `bugChanges`); Tokens & Access says none with 4 (traced: the fleet answer the page reads has no secrets when a live store is joined) |
| P30.SS2.SH2.T1 (C1) | Dashboard grey after 3 seconds, and what it still says after 10 |
| P30.SS2.SH2.T4 (E2) | An agent's page says "No task in progress." with 3 in work |
| P30.SS2.SH3.T2 (D2) | Dashes for values: "Backlog", "Review" on the project's Tasks; "Tokens today · 7d" on an agent's page; "Network" on a machine's page |
| P30.SS2.SH6.T1 (H1) | "CPU –", "RAM –", "Disk –" in the status bar on the first pages |

## Part 4. Seen in the pictures by a person; the check does not judge it

1. **Spend tiles drop the session-log dollars.** With router spend, "Spent today / this week / this month" show 2.00 dollars, the router's only. `fleetctl spend` on the same fleet has 2.24 dollars today from session logs, and "Since 19 Dec" shows about 15.68. The check holds the tiles to the router's figure, because that is what the product's own `spend panel` answers.
2. **Settings: both machines are labelled "this computer"**, and each has a turning icon at its right after 10 seconds. A loading sign with no words is not seen by the check.
3. **A machine's Settings** says "Degraded" in the header beside the switch "Not degraded", "0 running now of 5" while 4 agents run there, and "The Director sees it as unavailable: not in herdr-core's machine list".
4. **"Agents with access 7"** on a machine with 4 agents: finished agents are counted. **"6 agents"** beside each machine on a project's Machines page, for 4 and 1.
5. **The second machine is called "sample"** in badges, beside "Mac" for the first. **The sample-docs agent is shown as "P1.SS1.SH1.T1"**, the same name as the sample-site agent.
6. **Templates and Limits name machines that are not in this fleet**: the choices "pc", "mac", "rog", and the sentence "its agents go to the ROG (to the PC when the ROG is the main computer)".
7. **The chat's hint is cut by its box with no ellipsis**: "Message the team… (@ to ask o". Not seen by the check (see the doc's Limits).
8. **Spacedock: Overview** shows "2 needs you" in Today beside "Needs you 3" in the tile. **Projects** shows "2 of 3" for the Ship beside "2/4 Tasks" on the Board.
9. **Ship's Log**: "All spacedocks (3)" above a chain that lists only sample-shop; the reply target is cut ("This f…").
10. **Spend**: "MemPalace: no MemPalace on this machine; no MemPalace on this machine" says one thing twice; amounts are written "$1.04" and "$0.9600" in one list.
11. **A machine's page shows the real computer's size**: 28 cores, 96 GB, free disk and uptime. No name is shown, but these figures are this Mac's own and are in the pictures.

## Part 5. Caused by the throwaway fleet or by the check, not by the product

- "check fails" on every template: the skills the templates name are not installed in the throwaway home.
- Services "not checked": no watcher runs in the throwaway fleet.
- "Claude –" and "Codex –" in the status bar: the throwaway fleet has no login. Not judged.
- "First Mate none running" on Topology: none is started.
- Rules changed between the two runs of the day: a project's own needs-you count is held against the project (it was held against the fleet, a false alarm); a small graph read as letters is no longer an unread line; "Degraded 0" above rows that say "Degraded" is red.
- Tried and dropped: "text wider than its box with no ellipsis". The picture reader often reads only part of a line, so the rule called whole texts cut.

## Part 6. What is open in the check itself

- Numbers without an expected value on 27 pages (Task P30.SS2.SH1.T3). Until they have one, no page can be green even with a clean frame.
- A control under a notice is seen only when its text overlaps the notice's text.
- No row for the machine's Editor page.
- No picture reader on Windows or Linux: there the picture proofs are NOT PROVEN.
- The known-faults rule and a page that differs from run to run (Part 2, the Dashboard).
