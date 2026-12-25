# Fix plan from the FleetView audit

Task P30.SS1.SH1.T8. Written 25 Dec 2026. This is a plan only: no code was changed, and no build starts before the owner signs it off.

## In short

- The findings files hold 115 items that were broken, or that nobody could test. They come from **seven root causes** (A to G), plus a group of small things (H).
- Checked again on 25 Dec (main at 30f655e5): many are fixed. The chat, Mailbox, Ship's Log, Map, Topology, Projects and Services pages draw real data again, and the window no longer sticks on "Updating…".
- Still broken, the ones that matter most:
  1. Pages are slow, and parts of the window show a red bar, "This view could not be re-rendered … interrupted". The Dashboard was still grey 16 seconds after it was opened, and drawn at 24.
  2. Some pages say there is nothing when there is something: Tokens & Access says "0 secrets" (there are 32), Bugs says "No bugs reported yet" (there are 29).
  3. Finished work can still sit unseen. The six audits this plan is built on were done on 21 and 22 Dec and nobody picked them up until 25 Dec.
- **First in the order: the whole-app check.** It opens the real FleetView on a throwaway fleet, visits every page, presses every button and compares with a written list of what should happen. No screen change is accepted or merged without it.
- 25 tickets in 6 stages. Work that is already open elsewhere is named and not planned again.

### One thing to decide at sign-off

On its first day the whole-app check will fail, because known faults are still there. If "must pass" means everything, no fix could ever be merged.

**Recommended:** the check keeps a short list of known faults, each with its ticket. A change must pass every page it touches and may add no new fault anywhere. A ticket must remove its own faults from the list. The list may only get shorter, and it must be empty at the end of stage 6. The other choice is to stop all screen merges until every fault is fixed in one large change; that is slower and harder to check.

## How each item was checked on 25 Dec

- **Window**: a hidden, real FleetView window on the Mac, on the real fleet's data, look only, LCARS look. Nine windows, pictures at about 3, 10 and up to 34 seconds. The Mac was busy (load 20 to 24 on 28 cores), and up to three windows ran at once, so the times are those of a busy machine.
- **Command**: `fleetctl` run beside the window, to know the true value.
- **Code**: the code on main was read. This shows that a cause is still there, not that it was seen happening.
- **Not checked** means exactly that. Nothing was seen either way. The whole-app check (stage 1) will settle these.

The PC and the ROG were not tested. No button that writes was pressed on the real fleet.

Item names: `chat 9` is row 9 of `chat.md`; `plans`, `agents` and `decisions` likewise. `S-`, `M-`, `V-`, `SP-`, `TA-`, `ST-` and `T-` are rows of `machines.md`. `loops 3` is finding 3 of `agent-loops.md`. `repeat 1` is row 1, and `repeat cause 1` is common cause 1, of `repeat-fixes.md`.

## Open work this plan leaves alone

| Task | What it covers |
|---|---|
| P30.SS1.SH1.T60 | Half-read plan counts; the slow Plan page |
| P30.SS1.SH1.T61, T62 | Priority, order, opening and editing of every plan level |
| P30.SS1.SH1.T63 | One true list of working agents on every screen |
| P30.SS1.SH1.T64 | A slow PC keeps its live link; takes over P10.SS1.SH1.T227 |
| P30.SS1.SH1.T65 | The command guard refuses ordinary files |
| P30.SS1.SH1.T66 | The First Mate is woken again for handled alerts |
| P10.SS1.SH1.T192 | Text size keys on the ROG |
| P10.SS1.SH1.T225 | A change reaches every window within a second |
| P10.SS1.SH1.T237 | Answers reused instead of starting programs again |
| P10.SS1.SH1.T239 | A stuck agent is saved, restarted once, then put to the owner |

T64, T65 and T66 were opened on 25 Dec, after the brief for this plan.

---

# Part 1. Every broken item, by root cause

## Cause A. Nothing opens the real window and uses it before a change is merged

This is why the same things were fixed again and again. Tests and `fleetctl screen check` draw the pages with their own connection, so they pass while the window is blank.

The gate built by P10.SS1.SH1.T233 and T235 is a good start: accept and merge already refuse a screen change with no pictures. What it does not do (code read, `src/window-proof.ts`):

- it checks that pictures exist and that page names were typed in, not that any check ran or passed;
- it does not ask whether a single button was pressed;
- a shared file, which can break every page, needs only one page shown.

| Item | State | How known |
|---|---|---|
| chat, note: screen check has no chat or Mailbox and does not join the store | Still broken | Command: the check ran 9 pages and said the Mac is "not joined to the live store" |
| plans 25: screen check has no Projects, Plans or task panel | Still broken | Command: same run |
| agents 18, SP-8, decisions 20: screen check says fine while the window is not | Still broken | Command and window: it reported no problem; the window showed the faults of causes C and D |
| SP-9, agents 19: the check itself is slow; Map and Topology slow in it | Still broken | Command: Dashboard 60.9 s, Map 9.9 s, Topology 8.0 s for one machine's choice |
| agents 20: no throwaway fleet is built from the sample data | Partly | Code: single proof scripts build their own small fleet; none holds every page's data |
| T-1: the Services proof script fails on Windows | Still broken | Code: `dev/p27-services-window.ts` still finds `hc` through `sh` |
| chat, note: `dev/t164-chat-window.ts` fails on Windows | Still broken | Code: same way of finding `hc` |
| Buttons never pressed: agents 2, 8, 14, 16; V-2, TA-2, ST-6; the "not driven" lists of chat, machines and decisions | Not checked | A hidden window has no pointer; nothing can press them yet (ticket G2) |
| repeat cause 1 (stand-in proofs), 2 (screens accepted without using them), 7 (written promises) | Partly | Code: the gate above exists, with the three gaps listed |
| repeat 3: decisions not saving | Fixed on a throwaway fleet, 21 Dec | `decisions.md` row 8. The step with the store away failed today, see cause F |

## Cause B. Pages waited for a live link that never settled

The window could sit for minutes in "reading every value…" and every page behind it stayed empty. P30.SS1.SH1.T13, T26, T32, T36, T37 and P10.SS1.SH1.T231 fixed this: pages now draw from a copy kept on the machine. What is left, on a slow PC, belongs to T64. **No new tickets.** The whole-app check plays the store being slow, silent and back again (ticket G4), so this cannot come back unseen.

| Item | State | How known |
|---|---|---|
| chat 5, S-1: link stuck loading or cut again and again | Fixed on the Mac; PC not checked (T64) | Window: "Live" in every picture, with 4,600 to 7,900 values |
| chat 1: team chat empty after a restart | Fixed on the Mac; PC not checked (T64) | Window: lines in the first picture of every new window |
| chat 2: the saved chat list is old | Not checked | No saved list was seen; the live one came first |
| chat 3: no box to write in | Fixed | Window |
| chat 9: Mailbox "All clear" | Fixed | Window: 2 need you, 72 open |
| chat 9, second half: an empty list saved over the good one | Not checked | Code: the save has no such guard, but the load behind it changed |
| chat 11: Ship's Log empty | Fixed | Window: 339 lines from 52 spacedocks |
| chat 15: agents' chat and side strip empty | Partly | Window: the strip draws; an agent's box says "No messages yet" first (T63) |
| chat 18: project chat slow in a new window | Not checked on a throwaway fleet | Window: drew at once on the real fleet |
| plans 1, decisions 1: whole window on "Updating…" | Fixed | Window: nine windows, up to 65 s, also after the shortcuts sheet |
| decisions 2: the same after a change of layout at start | Not checked | Not tried |
| plans 11, S-2: status bar "0 agents" | Fixed; the counts still disagree (T63) | Window: 23 agents, 22 working |
| plans 16, agents 1: Spacedocks and Agents lists empty | Fixed; what the Agents list holds is T63 | Window |
| agents 13: Map empty | Fixed | Window: 36 ships at 10 s |
| agents 15: Topology all zeros | Fixed | Window: 15 Commanders on the Mac |
| S-3: CPU, RAM and Disk "–" in the status bar | Partly | Window: "–" for about the first 30 s |
| S-4, M-1, M-9: machine count changes; the ROG missing | Fixed | Window: 10 machines, the ROG among them |
| M-2, M-3, SP-1, SP-4, SP-5: spend tiles empty | Fixed | Window: today, week, month and total filled |
| M-5, M-10: this machine shown offline | Fixed on the Mac; PC not checked | Window |
| M-12, V-1: Services one red error line | Fixed | Window: 21 services, 21 up |
| repeat 1 (blank chat), 2 (empty pages when the store is slow) | Fixed on the Mac; PC is T64 | As above |
| repeat 5 (machines show different things) | Partly | T63, and cause D |
| repeat cause 5 (the 1 MiB limit) | Not checked | No limit was hit today |

## Cause C. "Not read yet" and "could not be read" are drawn as "nothing there"

Fixed page by page so far, never once for all pages.

| Item | State | How known |
|---|---|---|
| TA-1: "0 secrets · No secrets yet." | **Still broken** | Window: still there about 10 s after opening. Command: 32 secrets. Why it stays empty is not known |
| New: Bugs says "No bugs reported yet", all counts 0 | **Still broken** | Window: about 12 s after opening. Command: 29 bugs, all closed, on the PC. `decisions.md` row 11 saw it right on 21 Dec, so this is a step back |
| plans 18, 19: "Loading plans…" and "No plans yet" | Partly | Window: the list draws; no false "No plans yet" seen. Code: read errors are still thrown away in `artifacts.js` |
| New: "This one has no breakdown yet" beside "Loading…" | **Still broken** | Window, at 3 s and 10 s, for a plan that has one |
| plans 21: the plan picker shows nothing | **Still broken** | Window: the plan was selected; no item in 10 s |
| plans 2: Dashboard says 0 and "all clear" while loading | Fixed | Window: grey bars now, no false zeros |
| plans 4: Activity charts empty | Fixed | Window: 55K events in 30 days |
| plans 5: "Limits left … Checking…" | Not checked | Below the edge of the picture |
| decisions 3: "Nothing waits on you" beside a read error | Fixed when the data is there; the error case not checked | Window: Decisions drew right |
| New: Map says "No agents" while it is still loading | **Still broken** | Window at 3 s; right at 10 s |
| New: a working agent's page says "Stopped", then "No task in progress", "No activity yet", tokens "–" | **Still broken** | Window; the state itself is T63 |
| repeat 6 (Dashboard zero), repeat cause 4 (empty for not loaded) | Partly | As above |

Assimilations ("0") and Clipboard ("Nothing saved yet") matched the truth on 21 Dec. They were not compared again today.

## Cause D. The same fact is worked out in more than one place

| Item | State | How known |
|---|---|---|
| M-7: machine counts do not match the rows | **Still broken** | Window: "Degraded 0" over three rows marked Degraded |
| SP-2, SP-3: Spend contradicts itself | **Still broken** | Window: "Spend cannot be read" and "Spend today ~$12.85" on a page whose tile says ~$289 |
| New: "12 waiting on you" in the Ship's Log, 2 in the Mailbox | **Still broken** | Window, same minutes |
| New: every agent shows the model "default" | **Still broken** | Window on five pages. Command: opus, sonnet or haiku |
| plans 3: "Needs you" counts machine notes | Fixed | Window: 2, one decision and one question |
| decisions, note: an answered decision still counted | **Still broken** | Window: one of the two is a question answered a day ago |
| plans 10, 15: old tickets shown as working with no agent | Fixed | Window: Tasks lists real agents only |
| plans 13: "0 with a Commander working" | Fixed | Window: 2 |
| plans 14: FleetCommand twice on Projects | Fixed | Window: one card |
| plans 23: the fleet choice changes nothing | Not checked | Not tried |
| agents 3: agents with no window not counted | Not checked (T63) | |
| agents, note: TURN always 0 | **Still broken** | Command: 0 for nearly every working agent |
| M-14: Access and Overview disagree on projects | Fixed | Window: both agree |
| New: "Agents with access 25" holds agents that ended long ago | **Still broken** | Window |
| repeat 4 (decision counts), repeat cause 3 (two or more read paths) | Partly | As above |

## Cause E. A page does too much work in one go, so it is late or cut off

Herdr stops a page's drawing after about 50 ms. The page then keeps its old picture under a red "interrupted" bar, or stays grey.

| Item | State | How known |
|---|---|---|
| New: red "interrupted" bar | **Still broken** | Window: on the chat, sidebar, Dashboard, task board, Artifacts and status bar, in most windows |
| plans 7: the Dashboard is slow | **Still broken** | Window: grey at 8 s and 16 s after opening, drawn at 24 s |
| plans 6: "Dollars wasted" cut off | **Still broken**, in a new form | Window: "reading the failure log" for as long as the Dashboard was watched |
| New: most pages are grey 3 s after opening | **Still broken** | Window: Projects, Limits, Ship's Log, Topology, Plan (the Plan page is T60) |
| plans 20: plan breakdown and plan map never draw | Partly | Window: the map draws one plan with its icons missing; breakdown is under cause C |
| plans 22: the task panel is empty | Partly | Window: it opened with real content in one window; in another it never showed within 15 s |
| decisions 4: Decisions slow on a throwaway fleet | Not checked there | Window: drawn within 3 s on the real fleet |
| repeat 10 (slow pages) | **Still broken** | As above |

## Cause F. A button or command goes to the wrong place, or gives no answer

| Item | State | How known |
|---|---|---|
| agents 7: Templates, Save for "This project" writes to the wrong folder | **Still broken** | Code: an unknown project still becomes an empty folder name (`templatesview.js`) |
| chat 6: your line to the First Mate is lost when sending hangs | **Still broken** | Code: the line reaches the shared history only after the send comes back, and the send has no time limit. It is now kept on this computer first (T26) |
| chat 7, 8: a new answer not shown; history without your lines | Not checked | They follow from chat 6 |
| plans 24: `go:tasks-page` and the like do nothing | **Still broken** | Window: it stayed on the page it was on |
| agents 12: the agent builder does not open | **Not settled** | Window: not open after 3 s; the page showed "driver: new heard …", a line meant for testing |
| agents 11: "Machine windows does not exist" | Fixed for the Mac; the PC's name not checked | Window |
| agents, note: Agents click opened "New loose agent" | Fixed | Window (P10.SS1.SH1.T232) |
| New: a decision answered while the store is away is not shown answered within 1 s | **Fails its own proof** | `dev/t32-store-away-window.ts` failed at this step in two runs of two, both on a busy Mac. Whether it saves late or not at all is not known |

## Cause G. Finished work and messages get lost between an agent, the First Mate and you

| Item | State | How known |
|---|---|---|
| loops 1: finished work waits for a day, unseen | **Still broken** | This audit: six done Tasks, unseen for about four days. Work that is accepted but not landed does raise an alarm now; work reported done and never looked at does not |
| loops 2: the First Mate costs the most | Not measured again | There is now one First Mate, not two (T43); fewer wakes is T66 |
| loops 3: the Mac's messages wait for the PC's First Mate | **Still broken** | Code: while the First Mate works, messages are held for a step that reads only its own machine's queue |
| loops 4: one machine's supervisor nudges another machine's agents | **Still broken** | Code: `supervisor.ts` lists every machine's terminals and judges them by its own records |
| loops 5: "I gave up on this one" is forgotten at each restart | **Still broken** | Code: kept in memory only |
| loops 6: closed agents nudged forever | Fixed | Code: a closed agent is skipped (T20) |
| loops 7: a build Task started with tools that cannot write | **Still broken** | Code: dispatch does not refuse it. T227 was stuck by this for days and was replaced on 25 Dec |
| loops 8: idle agents burning money | Small, not measured again | $35.28 of $1,662.75 on 21 Dec |
| loops, note: the same alert many times in chat; raw tool output in chat | Not checked | Not seen in today's chat pictures; repeats are T66 |
| Brief, 21 Dec 09:40: a message to an idle Commander is never delivered | Changed since; not checked live | Code: T39 found a cause (a grey suggested line read as typed text) and fixed it. The whole-app check will play this case (G4) |
| Brief, 21 Dec 12:45: closing an agent leaves its test run going | **Still broken** | Code: closing ends the terminal only, never the programs it started. Not tried live |
| repeat 7 (Antigravity "signed out"), repeat cause 6 (a workaround in place of the cause) | Not checked | Out of reach today: needs an Antigravity agent on each machine |
| repeat 8 (finished work unseen) | **Still broken** | loops 1 |
| repeat 9 (old or repeated alerts) | T66 | |
| repeat 12: "publish the docs update?" asked again and again | **Still broken** | Window: asked again on 25 Dec, as D79, after T20 |

## Cause H. Small things on the page that are wrong or unfinished

These share no deeper cause. They are grouped so they are done together, last.

| Item | State | How known |
|---|---|---|
| ST-3: Settings, Editor: every machine is "this computer" | **Still broken** | Window: all listed machines, with the Mac's own editors |
| M-17: Network "–" | **Still broken** | Window: every machine, now the Mac too |
| M-8: CPU missing beside some machines | **Still broken** | Window |
| M-11: Metrics shows one flat line | Partly | Window |
| M-6: Projects column "–" | Gone | Window: the column is no longer there |
| S-5: Claude and Codex limits "–" | **Still broken** | Window, every picture |
| M-18: the manual names the wrong tabs | Not checked | The manual was not read again |
| chat 13: "all" listed as an agent in the Ship's Log | Not checked | The chain was not opened out |
| chat 14: an attached file shown as a raw path | **Still broken** | Code: the Ship's Log does not use the chat's file chip |
| chat 19: a notice for an old message at start | Fixed, by all signs | Window: not seen in nine starts |
| decisions 5: the "Updated to 0.1.21" notice never goes | Only in a new Herdr home | Window: in every test window. The owner's own home already has it. No ticket |
| repeat 11 (machines degraded or offline) | Partly | "Degraded" now shows; its count is under cause D |

---

# Part 2. The tickets

Every "Try it" is done in the real FleetView window. "Needs" lists only true dependencies: two tickets with no line between them can run at the same time. The First Mate gives the final Task numbers.

Every ticket from stage 2 on has the same last step: the whole-app check passes on its branch, and its faults are gone from the known-faults list.

## Stage 1. The whole-app check and the gate (first, before any other fix)

### G1. The check opens the real FleetView on a throwaway fleet and visits every page
- **Fix:** one command, `fleetctl window check`, run from a source checkout as `bun src/cli.ts window check` (a compiled `fleetctl` holds no dev code and says so). It builds a throwaway fleet that has something on every page: two machines, projects with plans, working, waiting, finished and sleeping agents, decisions, chat, mail, bugs, secrets by name only, spend, services. It has its own store and never touches the real fleet or the owner's windows. It opens a hidden real window, visits every page and records, at 1, 3 and 10 seconds, a picture and the words on the page. It writes one report page with a green or red row for each FleetView page, and closes everything it started.
- **Built on:** `dev/proof-window.ts`, `dev/t13-real-window.ts`, `dev/t32-store-away-window.ts`.
- **Fails on:** "interrupted", "Updating…", a page still loading at its limit, a page that says "none" when the throwaway fleet has some, a count that differs from `fleetctl`.
- **Try it:** 1. Run `bun src/cli.ts window check`. Nothing appears on your screen and your keyboard stays yours. 2. Open the report it names. *You should see* one row for each FleetView page with its picture, and red rows for today's known faults, such as the Dashboard and Tokens & Access.
- **Needs:** nothing. **Model:** Opus.

### G2. The check presses every button
- **Fix:** a hidden window has no pointer, so each button, menu item, field and key gets a name. In a proof window only, one command presses it through the same code as a click, and can type in a field. The check lists every button that is drawn; a button with no written expectation is a failure, so a new button cannot be added without one. The press command does not exist in the owner's window.
- **Try it:** 1. Run `bun src/cli.ts window check --page decisions`. 2. Open the report. *You should see* each button on the Decisions page with a before and after picture, and for "Record decision" the decision shown as answered. 3. In your own window, run the press command: it is refused.
- **Needs:** G1. **Model:** Opus.

### G3. The written list of what should happen
- **Fix:** one file with a row for every page and every button: what you do, what you should see, within how many seconds, and which `fleetctl` command gives the true value. Start from the table in Part 3 and from the "should see" text in the findings files. Every "not checked" and "not driven" item of Part 1 gets a row. It also holds the known-faults list, each fault with its ticket.
- **Try it:** 1. Open the report from G2. *You should see* beside each picture the sentence that says what should be there. 2. Pick any three buttons in your window and press them: what happens matches the sentence.
- **Needs:** G2 for its format; the page rows can start at once. **Model:** Sonnet.

### G4. The check plays the bad days too
- **Fix:** the same walk while the store is slow, silent, then back; after a restart of the window; while the machine is under load; and while the First Mate is busy. It also sends a message to an agent that sits idle at its prompt, with and without a grey suggested line, and expects it to arrive within a minute.
- **Try it:** 1. Run `bun src/cli.ts window check --bad-days`. 2. Open the report. *You should see* the chat and every page keep their last content with its time while the store is away, never an empty page, and "Live" again after. 3. The row "message to an idle agent" is green.
- **Needs:** G1. Lands after T64, which fixes part of what it tests. **Model:** Sonnet.

### G5. No passed check, no accept, no merge
- **Fix:** the gate in `src/window-proof.ts` stops trusting typed page names. `fleetctl task accept`, `fleetctl ship merge` and every other way to land refuse a Task that touches FleetView, or anything a page reads, unless it carries the whole-app check's own result: run on that exact commit, passed, with pictures of every page the change touches and every action on those pages used. The pages come from the files changed; a shared file means all pages. The result is recorded on the Task by the check itself. It holds for the First Mate as for anyone; only the owner's own word at the keyboard can pass it, as now.
- **Try it:** 1. On a test Task with a screen change and hand-made pictures only, press Merge in the task panel. *You should see* a refusal that names the pages and buttons not checked. 2. Run the check on that branch and press Merge again: it lands. 3. Open the Task: the check's result and pictures are on it.
- **Needs:** G2, G3. **Model:** Opus.

### G6. The check runs on the PC and the ROG
- **Fix:** the check and the proof scripts find their programs on Windows the way `dev/t92-every-machine-window.ts` does. This closes T-1 and the chat proof's failure. The report names the machine it ran on.
- **Try it:** 1. On the PC, run `bun src/cli.ts window check`. *You should see* the same report as on the Mac, and no window on your screen. 2. Look for leftovers in Task Manager: no extra `herdr-app`.
- **Needs:** G1. **Model:** Sonnet.

## Stage 2. Pages that draw at once and never claim "nothing"

### C1. One shared way to say "reading", "could not read" and "nothing there"
- **Fix (cause C):** one part used by every list, tile and count. It has four states: reading; last known, with its time; could not read, with the reason; truly empty. "Nothing" and 0 can only be drawn after a successful read. Errors are no longer thrown away.
- **Applies to:** Artifacts and its Breakdown, Map, an agent's page, the plan picker, Decisions, then every other list.
- **Try it:** 1. Open Artifacts and click a plan, then Breakdown. *You should see* "Reading…" and then the breakdown, never "no breakdown yet". 2. Open the Map in a new window: never "No agents" while it loads. 3. Click a working agent: never "Stopped" or "No task in progress".
- **Needs:** G5. **Model:** Opus for the shared part, Sonnet for the pages.

### C2. Tokens & Access and Bugs list what is there
- **Fix (cause C):** find out why both stay empty after the store is live, then fix that cause. Not known yet; do not guess.
- **Try it:** 1. Open Tokens & Access. *You should see* the same number as `fleetctl secret list` (32 on the Mac on 25 Dec). 2. Open Bugs: 29 reported, all closed. 3. Close and open the window: the same.
- **Needs:** G5. **Model:** Opus.

### E1. No page is cut off while drawing
- **Fix (cause E):** measure every page's drawing time with a real-size fleet, then move the heavy work out of the drawing step for each part that goes over: chat, sidebar, status bar, task board, Artifacts. The whole-app check keeps the time limit.
- **Try it:** 1. Open Tasks, click a Task, then open the chat, then Artifacts, one after another. *You should see* no red bar and no "interrupted" anywhere. 2. Do it again while the machine is busy: the same. 3. The task panel opens each time with its text.
- **Needs:** G5. T60 and T62 change the plan pages at the same time: whoever lands second merges main. **Model:** Opus.

### E2. The Dashboard shows within 3 seconds
- **Fix (cause E):** the last figures are drawn at once with their time, and each tile fills on its own, so one slow read holds back nothing else. "Dollars wasted" reads the total without reading the whole failure log. The same rule brings Projects, Limits, Ship's Log and Topology under 3 seconds.
- **Try it:** 1. Start FleetView. *You should see* the Dashboard's figures within 3 seconds. 2. "Dollars wasted" shows an amount within 10 seconds. 3. Click Projects, Limits, Ship's Log and Topology: each shows within 3 seconds.
- **Needs:** E1. **Model:** Opus.

## Stage 3. One answer for each fact

### D1. Counts and money agree everywhere
- **Fix (cause D):** one function for each fact, used by every page: machines degraded, waiting on you, spend today. Agent counts stay with T63. An answered question leaves every count at once. "Spend cannot be read" shows only when no spend is shown.
- **Try it:** 1. Open Machines: "Degraded" equals the rows marked Degraded. 2. Open Spend: one figure for today, the same as the Dashboard and the bottom line. 3. Compare "waiting on you" in the Ship's Log, Mailbox and Dashboard: the same number. 4. Answer a question: all three go down by one.
- **Needs:** G5. After T63 where they touch the same files. **Model:** Sonnet.

### D2. An agent's page tells the truth about that agent
- **Fix (cause D):** the real model in place of "default"; its Task, activity and tokens today; the turn count; and only living agents under "Agents with access".
- **Try it:** 1. Open Agents and click a working one. *You should see* its Task, its last activity, today's tokens and a model such as opus. 2. Compare with `fleetctl agent ls`: same model, and TURN is not 0. 3. Open a machine's Access tab: no agent that has ended.
- **Needs:** T63, C1. **Model:** Sonnet.

## Stage 4. Buttons that do what they say

### F1. Templates: "This project" saves in that project
- **Fix (cause F):** when the project's folder is not known yet, Save waits for it or says why it cannot save. It never writes to another folder.
- **Try it:** 1. Open Templates straight after starting FleetView, change one line, choose "This project" and Save. *You should see* "Saved" with the project's full path. 2. Open the template again: your change is there.
- **Needs:** G5. **Model:** Sonnet.

### F2. Your line to the First Mate is never lost
- **Fix (cause F):** the line is written to the shared history before it is sent, marked "sending". The send gets a time limit, then the line says "not delivered" and is tried again. The answer appears under it in the open window.
- **Try it:** 1. Write to the First Mate while it is busy. *You should see* your line at once, with its state. 2. Close and open FleetView: the line is still there. 3. When it answers, the answer appears under your line without a reload.
- **Needs:** G4. **Model:** Opus.

### F3. Every page name and the agent builder open
- **Fix (cause F):** page names with a hyphen work, and an unknown name says so. Find out why the agent builder did not open, fix it, and remove the "driver:" test line from the page.
- **Try it:** 1. Press Ctrl+K, type "tasks" and press Enter: the Tasks page opens. 2. Open Templates and press New agent: the builder opens within 3 seconds, with no "driver:" text.
- **Needs:** G2. **Model:** Sonnet.

### F4. A decision answered while the store is away shows as answered at once
- **Fix (cause F):** first run `dev/t32-store-away-window.ts` on a quiet machine. If it passes there, the fault is only the time under load and moves to E1. If it fails, fix the answer's path.
- **Try it:** 1. Run `bun src/cli.ts window check --bad-days`. *You should see*, with the store away, the decision change to "Decided" within a second of the press. 2. `fleetctl hold list` no longer has it.
- **Needs:** G4. **Model:** Opus.

## Stage 5. Finished work reaches you, and nothing loops

### W1. Finished work is picked up or raised, never forgotten
- **Fix (cause G):** a Task that reports done, blocked or failed stays on a list until something happened to it: accepted, sent back, landed or put to the owner. After 30 minutes with no action the First Mate is told again, once. After 2 hours it goes on the Decisions page and in the team chat, without the First Mate.
- **Try it:** 1. In the throwaway fleet's window, let a test Task report done and do nothing. *You should see* it on the Dashboard under "Finished, not looked at", with its age. 2. When its time is up, it is on the Decisions page and one line is in the team chat. 3. Accept it: it leaves all three.
- **Needs:** G5. After T66 and T239, which change the same code. **Model:** Opus.

### W2. A message reaches a busy First Mate from every machine
- **Fix (cause G):** the step that hands messages to a working First Mate reads every machine's queue, not only its own.
- **Try it:** 1. While the First Mate works on the PC, let a Task on the Mac report blocked. *You should see* the First Mate mention it in the team chat after its current step, not after its whole job. 2. It mentions it once.
- **Needs:** T66. **Model:** Opus.

### W3. Each supervisor looks after its own machine, and remembers
- **Fix (cause G):** a supervisor acts only on its own machine's agents. What it gave up on, and what it already said, is kept on disk and survives a restart.
- **Try it:** 1. Pause a Mac agent on a question. Open its terminal from the Agents page after half an hour. *You should see* no "continue working" message from the PC. 2. Restart the watcher: no agent it had given up on is started again, and no alert comes twice.
- **Needs:** T239. **Model:** Opus.

### W4. A build Task cannot start with tools that cannot write
- **Fix (cause G):** dispatch refuses a Task that must change files when its template can only read, and names a template that fits. A plan or audit Task that writes a findings file counts as writing.
- **Try it:** 1. In the task panel, give a build Task a read-only template and press Start. *You should see* a refusal that names the right template. 2. Pick that one: it starts.
- **Needs:** nothing in this plan beyond G5 for its message on the page. **Model:** Sonnet.

### W5. Closing an agent ends everything it started
- **Fix (cause G):** close, teardown and sleep end the agent's whole tree of programs, on Windows and macOS, and nothing outside it. Work that is not committed is kept as today.
- **Try it:** 1. On the PC, open an agent that is running `bun run check` and press Stop. *You should see* it leave the Agents page, and no `bun` of that copy left in Task Manager within 10 seconds. 2. Another agent's test run goes on.
- **Needs:** nothing. Agree with T239, which ends a stuck command's tree: one shared function. **Model:** Opus.

### W6. "Publish the docs update?" is asked once
- **Fix (cause G):** find why it came back after T20. One open docs question at most; new changes are added to it. An answer holds until the owner changes it.
- **Try it:** 1. Answer it on the Decisions page. 2. Let two more Tasks that change the manuals land. *You should see* no new copy of the question. 3. The count of waiting decisions stays the same.
- **Needs:** nothing. **Model:** Sonnet.

### W7. You are told what is going on
- **Fix (cause G):** the lines of Part 5 are posted by code from the records, not from the First Mate's memory: one short line for each event, in plain words, never raw tool output, never twice.
- **Try it:** 1. Open the team chat while a stage runs. *You should see* one line when a fix starts, lands or gets stuck, and one summary in the evening. 2. No line holds program output.
- **Needs:** W1. **Model:** Sonnet.

## Stage 6. The small things

### H1. Machine figures are filled in
- **Fix (cause H):** Network measured on every machine, or the tile left out where it cannot be; CPU beside every machine; Metrics as real lines over time; CPU, RAM and Disk in the status bar at once; Claude and Codex limits shown, or left out when unknown.
- **Try it:** 1. Open Machines, then the Mac, then a container. *You should see* a figure in every tile. 2. The status bar has no "–".
- **Needs:** D1. **Model:** Gemini through Antigravity, reviewed by Sonnet.

### H2. The Editor card, the Ship's Log and the manual
- **Fix (cause H):** each machine is named rightly and offers its own editors; "all" is not an agent in the Ship's Log; an attached file is a chip with its name; the manual names the tabs the Machines page has.
- **Try it:** 1. Open Settings, Editor: only one machine says "this computer". 2. Open the Ship's Log chain: no "all". 3. Find a line with a file: it shows the file's name, not a path. 4. Read the Machines part of the manual beside the page: the same tabs.
- **Needs:** G5. **Model:** Sonnet for the Editor card, Haiku for the rest.

---

# Part 3. What the whole-app check expects, page by page

The start of G3's list. Every page must also have no red bar, show content within 3 seconds, and be complete within 10.

| Page | It must show | Actions it must use |
|---|---|---|
| Dashboard | Tiles that equal `fleetctl`; charts with data; "Needs you" holding only what waits on the owner | Open a row, Approve, Record decision, Failures |
| Tasks | Every running agent, and no other | Filter, open a Task, New Task |
| Task panel | Title, state, text, changes, chat | Each tab, Merge, Archive, change of state |
| Projects, Spacedocks | Each project once, with its working Commanders | Open, filter, commission |
| Artifacts and Plan | Every plan; breakdown and map with content | Plan, Breakdown, Map, pick an item, convert |
| Agents and an agent's page | The same agents as `fleetctl agent ls`, with model, Task and state | Start, Stop, Restart, Assign, Chat, Risk, Auto-restart, access |
| Templates and builder | All templates; the builder opens | Save for this project and for every project, New agent |
| Limits | The caps in force | Set, a refused value, Add override |
| Map, Topology | Every agent and machine | Chips, drag, zoom, legend, click an agent |
| Team chat, agent chat | The last lines at once after a restart; a box to write in | Send, attach, quick answers, search, full width, Fork, Rewind |
| Mailbox | What waits on the owner | Done, reply, snooze, edit |
| Ship's Log | Lines of every spacedock | Pick one, open the chain, Reply |
| Decisions | What waits, and what was decided | Decide, own answer, Approve, Accept all, Prompts, Grilling |
| Clipboard | Saved snippets | New, Copy, Pin, Edit, Delete |
| Bugs | The same number as every machine's `fleetctl bug list` | Report, filters, open the fix Task |
| Assimilations | Each one, or "none" when there are none | New, open one |
| PRs, review, changes | Open pull requests; the change itself | Create, next change, mark viewed |
| Machines and a machine | Every machine, with counts that match its rows | Search, chips, sort, Edit, Lock, Delete, each tab, Terminal |
| Services | Every service and its host | Refresh, pick a host, Move |
| Spend | One figure for each period, the same as the Dashboard | Fleet picker, plan detail, Failures |
| Tokens & Access | The same number as `fleetctl secret list`; never a value in a picture | Add, Show, Copy, Hide, Edit, Remove, on a made-up secret in a stand-in secret store |
| Settings | Each card, with each machine named rightly | Look, colours, frame, Editor, sandbox, layout, reset |
| Everywhere | Ctrl+K, search, shortcuts sheet, tour, notices, Ctrl+J | Open and close each; the page under it still works |

# Part 4. The order

1. **Stage 1:** G1 first. Then G2 and G6 side by side. Then G3. Then G5. G4 follows G1 and lands after T64.
2. **Stage 2:** C1, C2 and E1 side by side, then E2.
3. **Stage 3:** D1, then D2 once T63 has landed.
4. **Stage 4:** F1, F2, F3 and F4 side by side.
5. **Stage 5:** W4, W5 and W6 do not touch a page's drawing and can run beside stage 1. W2 waits for T66, W3 for T239, W1 for both, W7 for W1.
6. **Stage 6:** H1 and H2 last.

Until G5 lands, today's gate (pictures of each page) stays in force for the open work, and the First Mate looks at the pictures.

# Part 5. What you should expect, and what you will be told

| After | What you should notice | What you may still see |
|---|---|---|
| Stage 1 | Little changes on the screen. You get one report with a picture of every page, green or red. No screen change lands without it. | All the faults listed here |
| Stage 2 | The Dashboard shows within 3 seconds. No red bars. No page says "none" when there is something. | Counts that differ between pages |
| Stage 3 | The same number everywhere for spend, machines and what waits on you. An agent's page is right. | A few buttons that misbehave |
| Stage 4 | Every button does what it says. Your lines to the First Mate are never lost. | Late news about finished work |
| Stage 5 | Finished or stuck work reaches you by itself. The same question is not asked twice. | Small gaps on the Machines page |
| Stage 6 | The known-faults list is empty, and the check passes on the Mac, the PC and the ROG. | Nothing from this audit |

**What lands in the team chat, and when:**

| When | The line |
|---|---|
| A fix starts | What it fixes, on which page, and which machine works on it |
| A fix lands | What you should now see, how to try it in one sentence, and the check's picture |
| A fix fails the check | Which page, and what happens next |
| Something is stuck for 2 hours | What is stuck and what is needed. If it needs you, it is also on the Decisions page |
| A stage ends | How many known faults are left, and what to expect next |
| Every evening | Landed today, being worked on, stuck, faults left |

Until W7 is built the First Mate writes these lines by hand. That is a promise and not code, and such promises have failed before, so W7 should not slip.
