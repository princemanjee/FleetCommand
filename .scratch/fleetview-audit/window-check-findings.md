# What the window check found (task P30.SS2.SH1.T1, 25 Dec 2026)

This file says what `bun src/cli.ts window check` found in the real FleetView window on its throwaway fleet, what a person saw in the pictures that the check does not judge, and what is still open in the check itself.

## The run this file describes

- Run `2026-12-25T22-11-51`, on the Mac, all 37 pages in three looks: the LCARS look, the plain look and the plain look's dark mode. Report: `.fleet/window-check/2026-12-25T22-11-51/report.html` (git ignores that folder).
- 119 of 119 pictures were read by the text reader.
- **115 rows: 93 red, 16 not proven, 6 green.**

| Look | Rows | Red | Not proven | Green |
|---|---|---|---|---|
| LCARS | 39 | 26 | 9 | 4 |
| Plain | 38 | 33 | 4 | 1 |
| Plain, dark mode | 38 | 34 | 3 | 1 |

- The run fails, by design: 296 new faults, 115 things not proven, 0 gone, 0 bad lines. The known-faults file is empty, so nothing is excused.
- The check tested on itself in the record: 295 of 295 breaks seen on 37 pages.
- The check tested on itself in the window: 8 of 8 faults seen (table below).
- Nothing was left behind: no folder, no process. The report's text holds no real host or user name.

## Part 1. The eight faults put into the window's own code

Each is put into the throwaway copy of FleetView's code, one at a time; the window is opened again and the page visited. The check must show a new red finding for each.

| Fault put in | Second review | This run |
|---|---|---|
| The list of pull requests is drawn without its rows | missed | seen |
| A text is drawn over another | missed | seen |
| A text is cut by its box, with no dots | missed | seen |
| A total says 3 more than the rows under it | missed | seen |
| Settings opens the Spend page | found | seen |
| The Bugs list stays grey bars for ever | found | seen |
| A page shows a program's raw error | found | seen |
| The Machines page counts one machine more online than there is | found | seen |

## Part 2. The six green rows, and what was proven on each

For every green row: the page that opened is the page asked for; the header says its name, in the words and in the picture; every number equals the made-up fleet's; no text is cut off in the picture; every text of the page is in the picture; no text lies over another.

| Row | Numbers equal | Texts in the picture | Also |
|---|---|---|---|
| Spacedock: PRs (LCARS) | 15 | 10 of 10 | pull request #12 and its title are shown; same answer in both other looks |
| Spacedock: Settings (LCARS) | 15 | 11 of 11 | same answer in both other looks |
| Clipboard (LCARS) | 12 | 7 of 7 | both clips shown; same answer in both other looks |
| A machine's page: Services (LCARS) | 16 | 10 of 10 | both services shown; same answer in both other looks |
| Clipboard (plain look) | 5 | 8 of 8 | both clips shown |
| Clipboard (plain look, dark mode) | 5 | 8 of 8 | both clips shown |

A green row says nothing of the frame around the page: the frame has its own row for each look, and all three frame rows are red.

Two rows that were green in the run before (`2026-12-25T21-30-42`) are red now, because reading their pictures by eye showed faults the check had passed: Tasks (one Task as working and as waiting on you; one agent listed twice) and Spend (two texts cut with dots in the middle of a line). Topology is red for one name on two agents.

## Part 3. Faults of the product that the run shows

The frame, on every page:

- **Status bar, "2 waiting for orders":** the made-up fleet has 1.
- **Status bar, CPU, RAM, Disk:** dashes on the first pages after a start, and on every page of the plain look and the dark mode.
- **Status bar after a switch of look:** "machines: reading…" stays, and "Live · 74 values · as of <time>" keeps an old time beside "Live" (36 pages of the plain look, 37 of the dark mode). Herdr's log says at each switch that a reload stranded script tasks that will never settle; not traced further.
- **Plain look, top of the side list:** "Starfleet Command" is cut to "Starfleet…" (on more than 30 rows of the plain look and the dark mode).

Pages:

- **Dashboard:** grey bars at 3 seconds; "Checking…" still there after 10; "Agents working" says 2 or 3 for 1 (differs by visit); names cut to "cmd-p1…t1"; "Review" and "Blocked" show a dash; "2 finishe…" and "read 16:2…" cut with dots.
- **Tasks:** P1.SS2.SH1.T1 is "waiting on you" in the agents' rows and "working" in the Tasks' rows; two agents are listed under the same id "P1.SS1.SH1.T1".
- **Projects:** "with a Commander working" says 3 for 2, in the header and in the page; the second machine's project shows 0 Tasks for 2 on some visits.
- **Spacedock: Board:** Task ids wrap over the titles.
- **Spacedock: Tasks:** "2 epics in progress" for 1; dashes for Backlog and Review.
- **Spacedock: Agents:** rows cut off; dashes.
- **An agent's page:** "No task in progress." with 3 in progress; a dash for tokens.
- **Templates, Limits (side list):** "AGENTS 6" for 5; sample-shop 4 for 3; names cut.
- **Map:** "All 8" for 5; working 2 for 1.
- **Topology:** "Commander P1.SS1.SH1.T1" twice: one name for two agents.
- **Mailbox:** "All open 2" for 4. **Ship's Log header:** waiting on you 2 for 4.
- **Bugs:** "No bugs reported yet." with 2 in the fleet. Cause traced: nothing calls the only code that writes bugs to the live store.
- **Assimilations:** none shown with 1 in the fleet. Cause traced: nothing writes Assimilations to the live store.
- **Tokens & Access:** "No secrets yet." with 4. Cause traced: with a live store joined, the fleet answer the page reads has no secrets in it.
- **Machines:** "Degraded 0" beside two rows that say "Degraded".
- **A machine's page:** a dash for Network; agent names cut.
- **Spend:** "Claude Code session logs (Thi…" and "session-log tok…" cut with dots.
- **Templates, Limits, a machine's Settings (dark mode pass):** a draw was stopped by Herdr (about 50 ms of script time for each draw). The same limit is the cause of the pull requests page now and then showing no rows.

## Part 4. What the second reviewer saw, and what the check sees now

| The reviewer saw | The check |
|---|---|
| One name for two agents | red, on Tasks and Topology in this run |
| A Task both working and waiting on you | red, on Tasks in this run |
| A crushed side list | red where the picture shows only a text's beginning |
| "This f..." in the Ship's Log | a rule for lines cut with dots exists and is red on other pages; this text was not in this run's picture |
| 2.00 this week beside 15.68 since 19 Dec | not judged |
| No token records today beside 144K | not judged |
| Degraded beside Not degraded | not judged ("Degraded 0" beside Degraded rows is) |
| Model Codex | not judged |

## Part 5. Numbers without an expected value

A number with no expected value makes its row NOT PROVEN, never green and never red. In the LCARS look 25 pages and the frame still hold such numbers:

- **Of the ten pages named first:** Dashboard (chart axes, "24 events", "Tokens today"), Projects, Spacedock: Overview ("2 needs you", "8 runs today"), Spacedock: Plan, Spacedock: Tasks, an agent's page, Map (the four zones), Decisions, Machines, a machine's page ("Agents with access 7" on a machine with 4). Spend, Topology and Tasks hold none.
- **The other pages:** Board, Epics, Activity, Spacedock: Machines, Artifacts, Plan breakdown, Artifacts: Map, Templates, Limits, Ship's Log, a machine's Access and Settings, Services, Settings, Team chat.

So point 3 of the second review is not finished.

## Part 6. Pages that did not give the same answer twice

Twelve pages differ between visits in this run. The real ones:

- **Dashboard:** grey bars for 10 seconds on one visit, drawn on the next; "Agents working" differs. Not traced.
- **Templates, Limits, Map, a machine's Settings, Services:** a draw stopped by Herdr on one visit.
- **Projects** (in earlier runs, not this one): the second machine's project with 2 Tasks on one visit and none on another. Not traced.

The others (Spacedock: Overview, Agents, Activity, Artifacts, Machines, a machine's page) differ only in which numbers have no expected value. Several of those are this computer's own readings (memory, free disk), which change between visits. The rule does not set them aside yet, so these six are noise of the check.

## Part 7. Seen in the pictures by a person

I read by eye, edge to edge, the 10-second pictures of the rows that were green (Tasks, PRs, Settings, Topology, Clipboard, Services, Spend) and the Dashboard in the dark mode, about ten pictures. The other pictures of this run were read only by the text reader.

- **Real figures of this computer in a picture:** the Dashboard's "Tokens today 1.1M" and "Tokens per day 7.5M", and the "~$15.68 since 19 Dec" estimate, come from this computer's own session logs; a machine's page shows its core count, memory, free disk and uptime. No name is shown. The pictures are not committed.
- **Dashboard, "Agents working 3 of 5 running · 2 waiting for orders":** the same wrong 2 as the status bar.
- **The chat's hint** ends "(@ to ask o": cut by its box with no dots. The check does not see this one.

## Part 8. Caused by the throwaway fleet or by the check

- **"sample-pc" as "this machine" figures:** both machines are served by this one computer, so they show the same load.
- **Services "not checked":** the stand-in services have no checker.
- **After a switch of look** the check waits a flat ten seconds. A loop that asked the window for its words while waiting kept the window on "reading…" for over 90 seconds, so it was taken out; why is not traced.

## Part 9. What is open in the check itself

- Numbers without an expected value (Part 5).
- The same-answer rule calls a page unstable for this computer's changing readings (Part 6).
- Text cut by its box with no dots is seen only where the picture shows a text's beginning and stops inside a word; the chat's hint is missed.
- A control under a notice is seen only where the two texts overlap.
- The machine's Editor page has no row of its own, so it is red.
- A loading sign that is only a turning icon is not seen.
- The window is 1900 by 1100; text further down a page is not in the picture, and is NOT PROVEN.
- Windows and Linux have no picture reader: every page is NOT PROVEN there. Needed: a program that gives each line of text with its box (Windows.Media.Ocr, tesseract), started from `dev/window-check-read.ts`.
- "2 epics in progress" is held against 1 epic with the status doing; if the page means something else, the expected value is wrong, not the page.
