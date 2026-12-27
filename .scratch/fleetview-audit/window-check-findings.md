# What the window check found (task P30.SS2.SH1.T1, 25 Dec 2026)

This file says what `bun src/cli.ts window check` found in the real FleetView window on its throwaway fleet, what a person saw in the pictures that the check does not judge, and what is still open in the check itself.

## The run this file describes

- Run `2026-12-25T23-01-28`, on the Mac, at commit `9929c47d`, all 37 pages in three looks: the LCARS look, the plain look and the plain look's dark mode. Report: `.fleet/window-check/2026-12-25T23-01-28/report.html` (git ignores that folder).
- 121 of 121 pictures were read by the text reader.
- **115 rows: 67 red, 33 not proven, 15 green. Buttons were not pressed on any row.**

| Look | Rows | Red | Not proven | Green |
|---|---|---|---|---|
| LCARS | 39 | 23 | 12 | 4 |
| Plain | 38 | 21 | 12 | 5 |
| Plain, dark mode | 38 | 23 | 9 | 6 |

- The run fails, by design: 250 new faults, 121 things not proven, 0 gone, 0 bad lines. The known-faults file is empty, so nothing is excused.
- The check tested on itself in the record: 295 of 295 breaks seen on 37 pages.
- The check tested on itself in the window: 9 of 9 faults seen, and 1 more not checked, as expected (Part 1).
- Nothing was left behind: no folder, no process. The report's text holds no real host or user name.

## The first run on Windows, 26 Dec 2026

Run `2026-12-26T21-30-30` on the PC (Bun 1.4.2), two pages in the LCARS look (`--page templates,machines --look none`), 87 seconds. It ended by itself, its folder was gone afterwards, and the computer's real name was in none of the report's texts. 3 rows, all red. The causes, found and repaired the same day:

- **"The live store is not answering" on every page.** With no `failure_log` setting, `fleetctl waste` on Windows reads the owner's real failure log at its fixed path. The feed put it into the made-up fleet's store as one value of 1.6 MB, and the window asked the store nothing more after that message. The made-up fleet now has a failure log of its own.
- **No rule for that banner.** The rule "live store" now makes a page or a status bar that says it red.
- **No page could be proven.** Windows had no text reader. It now has one (RapidOCR, `dev/window-check-read.py`), and the check's test of its own record sees 18 of 18 breaks (12 of 16 before).
- **Rules behind the product.** `main` had given the agents' figures new words; the rules follow them now.
- **Three pages without a picture (Artifacts, Limits, Settings).** The run's folder lay in the temporary folder, which on Windows is inside the person's home folder, so a path on the page held the person's name and the picture was withheld. The folder is now made in the shared "Public" folder, as on the Mac.
- **The reader took the whole computer.** Its package leaves the limit of two threads out without a word: each of four readers took every core. They now take two each, below every other program, and one picture costs 22 seconds of CPU time where it cost over 200.

Faults of the product that the runs on Windows show (LCARS look; the pages were not changed):

- **Team chat:** the owner's line to the team ("When will the delivery date show on the order page?") is missing, though the Ship's Log and Activity show it. Cause: `adminTeamLine` in `mods/fleet-view/chat.js` takes only lines to "all" or to nobody as the owner's team lines, and `fleetctl say team` writes "team".
- **Bugs and Tokens & Access:** "No bugs reported yet." with 2 and "No secrets yet." with 4. The causes are in Part 4.
- **Dashboard:** "Checking…" under Limits left after 10 seconds; dashes for Review and Blocked; names and tile lines cut with dots.
- **Map:** "All 7" beside 4 running agents: finished and sleeping ones are counted in it. Names and state lines cut.
- **Mailbox and Ship's Log:** "All open 2" beside "Needs you 3", and "2 waiting on you" in the Ship's Log: the first counts mail without the decisions (ticket E3).
- **Side lists, Templates, Limits, a machine's page, Spacedock: Agents, Machines and Overview, Spend:** names and lines cut short.
- **Spacedock: Agents, an agent's page, a machine's page:** a dash for the tokens and for Network. **Spacedock: Tasks:** dashes for Backlog and Review.
- **A machine's Settings, not judged:** "0 running now" and "0 cloud agents" on the machine where 4 agents run, beside "The Director sees it as unavailable: not in herdr-core's machine list". Not traced.

## Part 1. The ten faults put into the window's own code

Each is put into the throwaway copy of FleetView's code, one at a time; the window is opened again and the page visited. The check must show a new red finding for each.

| Fault put in | Found by a review's check before | This run |
|---|---|---|
| The list of pull requests is drawn without its rows | missed (second review) | seen |
| A text is drawn over another | missed (second review) | seen |
| A text is cut by its box, with no dots (Clipboard) | missed (second review) | seen |
| A total says 3 more than the rows under it | missed (second review) | seen |
| Settings opens the Spend page | found | seen |
| The Bugs list stays grey bars for ever | found | seen |
| A page shows a program's raw error | found | seen |
| The Machines page counts one machine more online than there is | found | seen |
| A pull request's title is cut by its box to "Show the deli" | missed (third review) | seen |
| The Refresh button of the pull requests page does nothing | missed (third review) | NOT CHECKED, as expected: nothing is pressed |

## Part 2. The 67 red rows: real faults and noise, counted apart

| What the row is red for | Rows |
|---|---|
| A fault of the product on that page or in that look's frame | 63 |
| The text reader read the picture wrongly (noise) | 2 |
| Another look's visit of the same page had a fault; this visit had none | 1 |
| The check has no row of its own for the page (a machine's Editor page) | 1 |

- **The two noise rows**, each checked against its picture by eye:
  - Decisions (plain look): "the picture's header does not say Decisions". The picture says it.
  - Spacedock: Overview (dark mode): "6 requests · through StarFleet Command" called covered. It stands whole in the picture.
- **Red for another visit:** a machine's Settings (LCARS) is red only because the same page's draw was cut in the dark mode.
- **Noise inside rows that are red anyway**, not checked against the picture: "header does not say Mailbox" (dark mode) and "• cmd-p1..t3 over Mac Codex" on Templates (plain look).
- Of the 63 rows, 3 are the frame's rows, one for each look. A frame fault no longer turns a page's row red: the cut title "Starfleet…" is in the frame's rows of the plain look and the dark mode, said once in each with the pages it was seen on.

## Part 3. The fifteen green rows, and what was proven on each

For every green row: the page that opened is the page asked for; the header says its name, in the words and in the picture; every number equals the made-up fleet's; no text is cut off in the picture; every text of the page is whole in the picture; no text lies over another. No button was pressed on any of them.

- **In all three looks:** Spacedock: PRs (pull request #12 and its title shown), Spacedock: Settings, Clipboard (both clips), a machine's Services (both services).
- **In the plain look and the dark mode:** Spacedock: Plan.
- **In the dark mode only:** Team chat, full width.

A green row says nothing of the frame around the page: the frame has its own row for each look, and all three frame rows are red.

## Part 4. Faults of the product that the run shows

The frame, on every page:

- **Status bar, "2 waiting for orders":** the made-up fleet has 1.
- **Status bar, CPU, RAM, Disk:** dashes on the first pages after a start, and on every page of the plain look and the dark mode.
- **Status bar after a switch of look:** "machines: reading…" stays on the first pages, and "Live · 74 values · as of <time>" keeps an old time beside "Live" on every page. Herdr's log says at each switch that a reload stranded script tasks that will never settle; not traced further.
- **Plain look, top of the side list:** "Starfleet Command" is cut to "Starfleet…".

Pages:

- **Dashboard:** grey bars at 3 seconds; "Checking…" still there after 10 on some visits; "Agents working" says 2 or 3 for 1; names cut to "cmd-p1…t1"; "Review" and "Blocked" show a dash; texts cut with dots.
- **Tasks:** P1.SS2.SH1.T1 is "waiting on you" in the agents' rows and "working" in the Tasks' rows; two agents are listed under the same id "P1.SS1.SH1.T1".
- **Projects:** "with a Commander working" says 3 for 2, in the header and in the page.
- **Spacedock: Overview (LCARS):** the lines under the spend tiles are cut.
- **Spacedock: Board:** Task ids wrap over the titles.
- **Spacedock: Tasks:** "2 epics in progress" for 1; dashes for Backlog and Review.
- **Spacedock: Agents:** rows cut off; dashes.
- **Spacedock: Machines (dark mode):** "this machine · you are here · sa…" cut with dots.
- **An agent's page:** "No task in progress." with 3 in progress; a dash for tokens.
- **Templates, Limits (side list):** "AGENTS 6" for 5; sample-shop 4 for 3; names cut.
- **Map:** "All 8" for 5; working 2 for 1.
- **Topology:** "Commander P1.SS1.SH1.T1" twice: one name for two agents.
- **Mailbox:** "All open 2" for 4. **Ship's Log header:** waiting on you 2 for 4.
- **Bugs:** "No bugs reported yet." with 2 in the fleet. Cause traced: nothing calls the only code that writes bugs to the live store.
- **Assimilations:** none shown with 1 in the fleet. Cause traced: nothing writes Assimilations to the live store.
- **Tokens & Access:** "No secrets yet." with 4. **This is a fault of the product, not of the made-up fleet.** `fleetctl secret list` on the same fleet says 4. With a live store joined and usable, the page's data is a stand-in answer that holds no secrets (`liveFleetStub` in `mods/fleet-view/lib.js`; `loadSecrets` reads `secrets` from it), and the live store holds no secrets at all. Any fleet with a live store joined shows the same.
- **Machines:** "Degraded 0" beside two rows that say "Degraded".
- **A machine's page:** a dash for Network; agent names cut.
- **Spend:** "Claude Code session logs (Thi…" and "session-log tok…" cut with dots.
- **Limits and a machine's Settings (dark mode):** a draw was cut and the page before stayed on screen. Herdr's red bar, read from the picture, says: "This view could not be re-rendered; showing the last version that worked" and "this input state has been released and can no longer be rendered". That is another cause than the limit of about 50 ms for a draw, which is what stops the pull requests rows now and then.

## Part 5. What the second reviewer saw, and what the check sees now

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

## Part 6. Nothing is pressed: what the later stage needs

The check opens each page and reads it. It presses no button, tab, link or field, so a control that does nothing is not seen (the dead Refresh button of Part 1). Every row of the report and its summary say so. To press them, a later stage needs:

- **A list of the controls on a page,** from the window itself: each control's id, its label and its box. FleetView gives ids to its buttons (`mp-pr-refresh`), but the window has no command that lists them or gives a box; `fleet-view.words` gives texts only.
- **A way to press one without the pointer or the keyboard,** in the hidden window: a command of the app that runs a control's action by its id. The owner's pointer and keys must stay his.
- **For each control, what must change:** the words of the page, the store's values or a `fleetctl` answer, read before and after. A control with no expected change is listed as not checked, as numbers are.
- **A fleet that may be changed and is built again:** some controls delete or send (Delete Project, Decide, Revoke). The throwaway fleet is the place, built fresh for each such press, or the press is held back at its confirm step.
- **Time:** a page has from a few to some dozens of controls; at about 5 seconds each, pressing all of them is hours, so it needs its own command or an option, not this run.

## Part 7. Numbers without an expected value

A number with no expected value makes its row NOT PROVEN, never green and never red. 33 rows are not proven in this run. In the LCARS look the 12 rows that are not proven are Spacedock: Plan, Epics, Activity and Machines, Artifacts, Plan breakdown, Artifacts: Map, Decisions, a machine's Access, Services, Settings and Team chat. Red rows hold such numbers too; counting those in, the pages are (this list is from the run before, `22-11-51`, and was not counted again):

- **Of the ten pages named first:** Dashboard (chart axes, "24 events", "Tokens today"), Projects, Spacedock: Overview ("2 needs you", "8 runs today"), Spacedock: Plan, Spacedock: Tasks, an agent's page, Map (the four zones), Decisions, Machines, a machine's page ("Agents with access 7" on a machine with 4). Spend, Topology and Tasks hold none.
- **The other pages:** Board, Epics, Activity, Spacedock: Machines, Artifacts, Plan breakdown, Artifacts: Map, Templates, Limits, Ship's Log, a machine's Access and Settings, Services, Settings, Team chat.

So point 3 of the second review is not finished.

## Part 8. Pages that did not give the same answer twice

The rule now compares only what is wrong, not what could not be proven. Four pages differ in this run:

- **Dashboard:** "Checking…" after 10 seconds on one visit, drawn on the next. Not traced.
- **Templates, Limits, a machine's Settings:** a draw cut on the dark mode's visit (Part 4).
- **Projects** (in earlier runs, not this one): the second machine's project with 2 Tasks on one visit and none on another. Not traced.

## Part 9. Seen in the pictures by a person

I read by eye, edge to edge: of this run, the pictures of Decisions (plain look), Spacedock: Overview and Machines (dark mode), Spacedock: Plan (plain look) and Team chat (dark mode); of the two runs before, Tasks, PRs, Settings, Topology, Clipboard, Services, Spend and the Dashboard. The other pictures of this run were read only by the text reader.

- **Real figures of this computer in a picture:** the Dashboard's "Tokens today" and "Tokens per day", and the "~$15.68 since 19 Dec" estimate, come from this computer's own session logs; a machine's page shows its core count, memory, free disk and uptime. No name is shown. The pictures are not committed.
- **Dashboard, "Agents working 3 of 5 running · 2 waiting for orders":** the same wrong 2 as the status bar.
- **The chat's hint** in the narrow chat ends "(@ to ask o": cut by its box with no dots. The check does not see this one; at full width the hint is whole.
- **Spacedock: Machines:** both machines show the same figures and "6 agents" each; see Part 10.

## Part 10. Caused by the throwaway fleet or by the check

- **Both machines show the same load:** they are served by this one computer.
- **Services "not checked":** the stand-in services have no checker.
- **The first page after a start** may show the side list's count one short ("SPACEDOCKS 2" for 3 in a one-page trial); in a full run the first page is the Dashboard, which has no side list.
- **After a switch of look** the check waits a flat ten seconds. A loop that asked the window for its words while waiting kept the window on "reading…" for over 90 seconds, so it was taken out; why is not traced.

## Part 11. What is open in the check itself

- Buttons are not pressed (Part 6).
- Numbers without an expected value (Part 7).
- The text reader's own misreadings still turn a row red now and then (2 of 67 in this run).
- Text cut by its box with no dots is seen where the picture shows the text's beginning and stops inside a word or before half of it. A text of which the picture shows nothing readable is NOT PROVEN, and the row says cut text is not checked for it. The chat's hint (Part 9) is missed.
- A control under a notice is seen only where the two texts overlap.
- The machine's Editor page has no row of its own, so it is red.
- A loading sign that is only a turning icon is not seen.
- The window is 1900 by 1100; text further down a page is not in the picture, and is NOT PROVEN.
- On Linux the picture reader (RapidOCR) was not tried yet; on Windows it was.
