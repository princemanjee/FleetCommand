# FleetView audit: team chat, Mailbox, Ship's Log, agent Chat tab (P30.SS1.SH1.T1)

Scout, PC (prince-desktop), 21 Dec 2026, 14:15 to 14:35 UTC. Findings only: no code, config, plan or fleet state was changed.
FleetView under test: the owner's installed mod (`~/.config/herdr-app/mods/fleet-view`), byte-identical to this branch's
`mods/fleet-view` (main at 0915c86a; every `.js` compared). Layout: `fleet-view-lcars`, the owner's.

## Summary

Counts: **5 pass · 3 broken · 3 empty · 7 wrong · 1 slow · 0 missing** · 7 not tested (listed at the end, with why).

| # | Item | Verdict | Severity | Cause (file:line, read) | Repeat of |
| --- | --- | --- | --- | --- | --- |
| 1 | Team chat after a window restart (owner's window) | EMPTY | blocks the owner | Saved list not drawn at two of today's four starts (cause not found); its fallback waited 652 s and 433 s | T132, T164, T176 ("empty AGAIN" 19 Dec) |
| 2 | Saved chat list ("as of") | WRONG | misleads | Saved only after the project loads (`chat.js:404`, `:417-421`); the project no longer loads, so the copy is from 04:02Z | T176 |
| 3 | Team chat composer (no First Mate pill) | BROKEN | blocks the owner | Composer drawn only with a project (`chat.js:1279`); the project stays null while the live store is "loading" (see 5) | P8.SS1.SH1.T34, T133 |
| 4 | Team chat lines, fresh window, live fleet | PASS | | Chat file read: 280 lines 123 ms after start | |
| 5 | Live store link ("Live store: reading every value…") | BROKEN | blocks the owner (root of 3, 9, 11, 15) | First load waits with no time limit (`livestore.js:517`); keep-alive PINGs start only once live (`:524`) | T227 (open), P26.SS5.SH1.T1, T222 |
| 6 | First Mate pill: the owner's line kept in the history | BROKEN | blocks the owner | Written to the ledger only after `hc send` returns (`chat.js:663`, `:673`); `hc send` has no time limit (`lib.js:3471`) | P1.SS2.SH1.T19, T164 |
| 7 | First Mate pill: a new answer shows in the open window | WRONG (stale) | misleads | Likely: `reload` awaits `loadProject` before it reads the conversation (`chat.js:404-407`). Not proven | P1.SS2.SH1.T6, T164 |
| 8 | The conversation's history (question and answer together) | WRONG | misleads | Follows from 6: no owner line in this project's ledger since 20 Dec 21:23Z, so each Stop-hook answer starts its own thread | T164 |
| 9 | Mailbox, live fleet | WRONG ("All clear", 0 items) | blocks the owner | Full load lists no projects while the store is "loading" (`mailbox.js:266`, `lib.js:2881-2883`, `lib.js:806`); the empty list is saved over the good one (`mailbox.js:244-251`, `:268`) | T176 (owner 19 Dec: "mailbox is not working") |
| 10 | Mailbox, throwaway fleet | PASS | | | |
| 11 | Ship's Log, live fleet | EMPTY ("No spacedock to read a log from.") | blocks the owner | Same empty project list (`shipslog.js:410-421`, `:726-727`) | P26.SS4.SH1.T3 made it depend on the store |
| 12 | Ship's Log, throwaway fleet | PASS | | | |
| 13 | Ship's Log: Chain of command lists "all" as an agent | WRONG | cosmetic | The team recipient "all" is counted as a speaker. File:line not traced | |
| 14 | Ship's Log: an attached file shows as a raw path | WRONG | cosmetic | The chat's `splitAttachments` chip is not used there. File:line not traced | P4.SS1.SH1.T21 |
| 15 | Agent Chat tab / an agent's own box (side strip) | EMPTY | blocks the owner | Side strip and agent list need the project (`chat.js:1240`, `strip = Boolean(p)`); 0 agents while the store is "loading" | T133, T136 |
| 16 | Send a team line (throwaway) | PASS | | | |
| 17 | Attach a file and send (throwaway) | PASS | | | |
| 18 | Chat of the open project, fresh window (throwaway) | SLOW (about 31 s) | misleads | Shows "Open a project to chat with its team." with no composer while the project is open. Cause not found | T176 |
| 19 | "Message from first-mate" toast for an old line at start | WRONG | cosmetic | Cause not found | |

**The disagreement with `fleetctl screen check --here --json`** (run 14:25Z, 2 min 14 s, `problems: []` on every page):
it passes Ship's Log on this PC with 3,308 lines (8,241 on the Mac, 11,955 for all fleets). In the real window the same page
draws "No spacedock to read a log from." The screen check never connects to the live store (`src/screen-check-host.ts` gives
empty live lists), so it does not test the state the owner is in. It has no team chat and no Mailbox page at all.
`docs/development.md:1062` says "The team chat and the plan pages are left to their own tasks". So none of rows 1-9 or 15 can be caught by it.
Its Dashboard reports `needsYou: 42` in the same run where the window's Mailbox says "All clear".

## Why the chat is blank again, and why the earlier fixes did not hold

The reading of chat lines is fixed. T176's chat-only file (`.fleet/ledger/chat.jsonl`, 307 KB, current to the minute) drew 280
lines in 123 ms in a cold hidden window on the live fleet (row 4). What the owner sees as "blank" today comes from four other causes.
None of them existed when T164 and T176 were proven:

1. **The live store never finishes its first load on this PC** (row 5). The owner's window has been in `phase: "loading"` since
   14:08:40Z and was still there at 14:24Z (`mp.live` in `~/.config/herdr-app/shared.json`: rev 235867, 3934 keys, unchanged).
   Both of my hidden windows on a copy of the fleet home also stayed in "loading" for their whole runs (10 min and 6 min).
   `session()` sets "loading" (`livestore.js:509`) and then waits on `allP`, "every key of every bucket arrived"
   (`livestore.js:517`). Nothing limits that wait. No PING is sent until the phase is "live" (`livestore.js:524`), so a lost or
   withheld delivery leaves the link neither live nor down, for good. Why a delivery never completes is not proven. One
   candidate: the consumers are push consumers with `ack_policy: none` and no flow control (`livestore.js:468`), so a slow
   client can miss messages. **T227, now running on the Mac, aims at drops caused by a late PONG and plans a "longer load
   window". On this PC the link does not drop: it hangs in loading. A longer load window would not help.** Send this to T227.
2. **While the store is "loading" the window asks no other machine anything, so nothing that needs the project list works.**
   `liveDown()` is true for "loading" (`lib.js:1231-1238`). `runFleetctlNow` then refuses `screen fleet` with "The live store is
   not answering…" (`lib.js:806-810`). `listProjects` uses the live values only when `liveUsable()`, otherwise that refused read
   (`lib.js:2881-2883`). The explorer shows "spacedock list failed" and the status bar "No project". `loadProject` finds no spacedock (`lib.js:2896-2900`).
   The chat's `project` then stays null: no composer (row 3), no side strip or agent boxes (row 15), no save of the list
   (row 2). The Mailbox and Ship's Log list nothing (rows 9, 11). This dependency came in on 20 Dec with P26.SS4.SH1.T1-T3 ("pages key on
   the store being joined, so a joined machine never falls back to fan-out reads", 9f9ca9a0) and P26.SS5.SH1.T1 (no cross-machine
   reads while down). That was after T176 merged (19 Dec 19:14).
3. **The owner's own lines are not kept** (rows 6, 8). A First Mate pill line goes to the ledger only after `hc send` returns
   (`chat.js:663` then `:673`). `sendToFirstMate` calls `hc send` with no time limit (`lib.js:3471`). While the First Mate is
   busy the line waits. Evidence: the owner's line from 08:15 local (14:15Z) still read "Waiting · queued for the First Mate's
   turn" in his window at 14:19Z (`owner-2-chat.png`). It was not in `events.jsonl` or `chat.jsonl`, nor in the First Mate's
   current transcript (`e4641666…jsonl`, no "chat kept in" prompt at 14:20Z), nor in a fresh window at 14:18Z. The last owner
   line in FleetCommand's ledger is dated 2026-12-20T21:23:46Z. A window restart loses every waiting line, because the window's
   copy is in memory only. The Stop hook then finds no owner line to answer, so each answer gets a thread of its own
   (`src/chat-answer.ts`, waits 8 s). The history becomes a column of First Mate answers with no questions.
4. **The saved list goes stale and was not drawn at two starts** (rows 1, 2). The owner's `chat-first.log` (copied to
   `.fleet/shots/P30.SS1.SH1.T1/owner-chat-first.log`) shows four starts today. At 07:07Z and 11:48Z the saved list was drawn in
   79 ms and 75 ms. At 11:35:57Z the first lines came only after 651,996 ms; at 14:05:49Z after 433,372 ms ("from chat file",
   so no saved list was drawn). With the owner's `shared.json` copied into a hidden window the saved list drew in 38 ms, so the
   data is good. Why `sharedSaved` gave nothing at those two starts: **cause not found**. The trace marks the first frame drawn
   with lines; it does not record whether the column was collapsed or which view was open, so it cannot tell. The saved list is
   from 04:02Z, more than 10 h old, because `saveChat` runs only when `reload` has a project (`chat.js:417-421`), and since cause 2 it has none.

**Why each earlier fix did not hold:**

| Fix | What it fixed | Why the blank came back |
| --- | --- | --- |
| P1.SS2.SH1.T10 (1f47dc00) | Mac: `~/Documents` unreadable from the window | Mac only |
| T132 (3871ef4f, 19 Dec) | Ledger over 1 MiB read through `fleetctl screen events` | That call queues behind every other read and stalls on a busy PC |
| T164 (17f131f3, 19 Dec) | A failed read keeps the last good one (`LAST_EVENTS`) | In memory only: lost at each restart |
| T176 (ac12c96f…89ecfd53, 19 Dec) | Chat-only file; saved list drawn at once | Works for reading. Saving now needs a project that no longer loads (cause 2). The Mailbox's saved list is overwritten by an empty load |
| P26.SS5.SH1.T1, T222 (20-21 Dec) | Pages keep last values while the store is down | Covers "down", not a load that never ends; the chat and the Mailbox still need the project list |

**The pattern behind the repeats:** every fix above was proven in a window with **no live store joined**. The T176 try-it builds
a fresh fleet home with no `live-store/join.json`, and the T164 proof uses a private core and a stand-in First Mate. The screen
check never joins the store either. The owner's PC is joined and stuck in "loading", a state no proof or check visits. The busy
First Mate in cause 3 is not exercised either: the stand-in First Mate answers at once. A check that would have caught today's faults
must open the real window with `join.json` present and the store withholding its first load, and send through the pill to a First
Mate that stays busy for minutes. (Idea for the fix plan, not done here.)

## How it was tested

- **The owner's own window, look only:** `herdr-app status` and `herdr-app shot` against the default home (no focus change, no
  input), at 14:18:39Z and 14:19:11Z (`owner-now.png`, `owner-2-chat.png`). Window state read from its `shared.json` and
  `.gen/chat-first.log`.
- **The live fleet, look only:** a hidden window (`dev/proof-window.ts`, hidden desktop, never shown) with a fresh app home, this
  branch's FleetView, the owner's `shared.json` and saved chat lists copied, a **copy** of the fleet home (without `insignia`,
  `screen-check`, `berths`, `watcher`, `mirror`), and a private core. The real repos' ledgers were only read. Runs: `run1` with
  the owner's state (First Mate pill on), `run2` cold (no pill, no saved lists). No write button was pressed.
- **Write buttons only on a throwaway fleet:** its own fleet home, a throwaway project committed in a temp folder and registered
  there, a private core, hidden window. Team line sent with the palette command `chat-say:`, a file with `chat-attach:` and
  `chat-send:` (the code Enter and the paperclip run).
- Scripts (not committed; scratchpad): `audit-window.ts`, `throwaway-window.ts`. Frames and logs:
  `.fleet/shots/P30.SS1.SH1.T1/` in this berth (git-ignored: they show real chat text and the repo is public).
- `dev/t164-chat-window.ts` could not be used: on Windows it resolves `hc` to a Git Bash POSIX path (`/c/...`) and fails with `ENOENT` in
  `startCore` (`dev/dev-gate.ts:174`). It is a Mac-only proof in practice.

## Details

### 1. Team chat after a window restart (owner's window): EMPTY, blocks the owner

- Expected: "A restarted chat draws the shared copy in its first frame, with an 'as of <time>' mark in the header"
  (`docs/development.md`, T176). Live store D10: "The last values the window saved on disk, marked 'as of', replaced as soon as
  the store answers" (`.scratch/live-store/decisions.md:101`).
- Actual: the owner's `chat-first.log` lines `11:46:49.744Z first lines n=278 +651996 ms … from chat file` and
  `14:13:02.601Z first lines n=275 +433372 ms … from chat file`. That is 10.9 and 7.2 minutes with no line drawn.
- Reproduce: not reproduced at will. The same `shared.json` in a hidden window drew `n=86 +38 ms from saved`. Watch
  `~/.config/herdr-app/mods/fleet-view/.gen/chat-first.log` after each restart of the owner's window.
- Cause: not found (see cause 4). Repeat of T164 and T176, whose owner reports also said "AGAIN".

### 2. Saved chat list: WRONG (stale), misleads

- Actual: `mp.chatLast` and `.gen/chat-last/local_FleetCommand.json` both `at: 2026-12-21T04:02:13.977Z`. Newer First Mate
  lines (08:02Z, 08:50Z, 12:42Z, 14:16Z) are in `chat.jsonl` but never saved. The Mailbox's saved list `mp.mailboxLast` is
  `{"at":"2026-12-21T11:55:31.608Z","items":[]}`: an empty load overwrote it.
- Cause: `chat.js:417-421` saves only `if (!keep && slug && project && !project.loose)`, and `project` is null (cause 2).
  `mailbox.js:266-268` saves every load that does not throw, empty ones included. `restoreMailbox` then skips an empty list
  (`mailbox.js:258`), so a restart shows "All clear" too.

### 3. Team chat composer: BROKEN, blocks the owner

- Expected: "The composer at the bottom sends your message" (User Manual §24).
- Actual (`live-copy-team-chat-60s-no-composer.png`, `run2`, 60 s after start, and still so after opening the project page for
  another 60 s): the lines are drawn under "Chat · FleetCommand" with **no composer and no side strip**. Status bar: "No project ·
  0 agents · Live store: connecting… / reading every value…". The project page itself stays on its loading skeleton under "as of
  08:27 · the live store is not answering; these are the last values" (`live-copy-project-60s.png`).
- Reproduce: with this PC's live store in "loading", restart FleetView with the First Mate pill closed (or press × on it) and look at the chat column.
- Cause: `chat.js:1279` `.when(Boolean(p) || Boolean(this.fmTo), …composer…)`; `p` is null because `loadProject` returns null
  (`lib.js:2896-2900`) when `listProjects` is empty (cause 2). The owner still has a composer only while the First Mate pill is on.

### 4. Team chat lines, fresh window, live fleet: PASS

`run2` cold (no saved list): `first lines n=280 +123 ms after the chat started … from chat file`. The newest First Mate line
(14:16:43Z) was on screen.

### 5. Live store link: BROKEN, blocks the owner

- Expected: P26.SS5.SH1.T1 and T222: retry within 0.5 s, live values back within 2 s of the store answering. The status bar's
  "Live store: reading every value…" is meant to last only as long as the first read.
- Actual: owner's window `{"phase":"loading","rev":235867,"keys":3934,"at":1797862120273}` (14:08:40Z), unchanged at 14:24Z;
  `run1` "loading" from 14:18Z to its close at 14:28Z; `run2` "loading" through 14:31Z. The banner says "the live store is not
  answering" while the status bar says "reading every value…".
- Cause: `livestore.js:509-517` (no limit on the first load), `livestore.js:524` onwards (keep-alive only once live). Why a bucket's
  delivery never completes on the PC: not proven (candidate `livestore.js:468`, no flow control, `ack_policy: none`).
- Repeat: T227 is open for "link keeps dropping". The evidence here says **hang, not drop**.

### 6. First Mate pill: the owner's line kept in the history: BROKEN, blocks the owner

- Expected: "the line … reads delivered when hc send returns" (P1.SS2.SH1.T19), and the conversation is kept in the project's
  history "so a restart or another machine still shows it" (`chat.js:706-707`).
- Actual: the owner's 14:15Z line shown "Waiting · queued for the First Mate's turn" at 14:18:39Z and 14:19:11Z, absent from the
  ledger, from `chat.jsonl` and from a fresh window. No owner line in `events.jsonl` after 2026-12-20T21:23:46Z.
- Reproduce (throwaway only; not done here because the throwaway has no First Mate terminal): send a pill line while the First
  Mate is mid-turn, restart the window before its turn ends, and the line is gone.
- Cause: `chat.js:663` awaits `sendToFirstMate`; `keepFirstMateLine` runs only after it (`chat.js:673`); `lib.js:3471`
  `hc(["send", …])` has no timeout.

### 7. First Mate pill: a new answer shows in the open window: WRONG (stale), misleads

- Actual: the First Mate's line at 14:16:43Z was in `chat.jsonl` at 14:16:43. A window opened at 14:18 drew it at once. The
  owner's window, which reloads the chat every 3 s (`chat.js:234`), still did not show it at 14:19:11Z (`owner-2-chat.png`).
- Cause: likely, not proven: `reload` (`chat.js:399-407`) awaits `loadProject(slug)` before `loadConversation`. The owner's
  window trace (`mp.trace157`) shows `fleetData … busy=true … snapsBusy=true held=2 queue=3 flight=2`, so a reload that waits on
  a fleet read that never ends never reaches the conversation.

### 8. The conversation's history: WRONG, misleads

The chat shows First Mate answers to the owner with no owner line above them (`live-copy-fm-pill.png`: 02:02, 02:50, 06:42, 08:16
local, all First Mate). Cause: row 6.

### 9. Mailbox, live fleet: WRONG, blocks the owner

- Expected: "The Mailbox holds everything that waits for you across all spacedocks"; grouped Approvals, Questions, Blocked,
  Review, Messages, Reports (User Manual §12).
- Actual (`live-copy-mailbox.png`): "Mailbox · All clear", "Open 0 · Snoozed 0 · Done 0", "All clear. Nothing waits for you.",
  under the banner "as of 08:20 · the live store is not answering". In the same minutes `fleetctl mailbox view --json` lists 197
  messages to the admiral, all unread, and the screen check's Dashboard counts `needsYou: 42`.
- Cause: `refresh` calls `loadMailbox()` on the fan-out path (`mailbox.js:266`), whose `listProjects()` is empty (cause 2), so no
  conversation or task is read. Then the empty result is saved (`mailbox.js:268`).

### 10. Mailbox, throwaway fleet: PASS

"Mailbox · 1 open", Messages 1: the First Mate's line (`e-mailbox.png`).

### 11. Ship's Log, live fleet: EMPTY, blocks the owner

- Expected: "one screen of the talk between agents, by rank… By default the log shows every spacedock across every reachable
  fleet" (User Manual §20).
- Actual (`live-copy-shipslog.png`, 26 s after opening): the fleet bar lists every machine, "Spacedock All spacedocks (0)", "No
  spacedock to read a log from." The screen check passes this page with 3,308 lines.
- Cause: `shipslog.js:410-421` builds from `listProjects()`, which is empty; `shipslog.js:726-727` draws the empty line.

### 12-14. Ship's Log, throwaway fleet: PASS, with two cosmetic faults

`f-shipslog.png`: three lines, newest first, Reply field present. Chain of command lists "all · Agent · 2" (the team recipient
as a speaker). The attached file's line shows the full `[attached] … <temp folder>\tw-attach.txt` path, where the chat shows a chip.

### 15. Agent Chat tab / agent boxes: EMPTY, blocks the owner

- Expected: "On an agent's page the chat is that agent's alone" (User Manual §24); one icon per agent on the side strip (T133).
- Actual (live copy): no side strip, "0 agents", nothing to open. Cause: `chat.js:1240` `strip = Boolean(p) && !p.loose` and
  `sideAgents(p, …)` need the project (cause 2). On the throwaway there are no agents, so an agent's own box could not be tested
  with data (see not tested).

### 16-17. Send and attach on the throwaway: PASS

`chat-say:` wrote `{"from":"ty","to":"all","text":"Scout P30 throwaway send test"}` and the line showed as "You 08:29".
`chat-attach:` plus `chat-send:` wrote the line with ` [attached] tw-attach.txt (17 B): <fleet home>\chat-files\…` and the chat drew a file chip (`d-attach.png`).

### 18. Chat of the open project, fresh window (throwaway): SLOW, misleads

`throwaway-chat-0-15-31s.png`: at 0 s and 15 s the chat column says "Open a project to chat with its team." with no list and no
composer, while the window is on that project's page. The existing line and the composer appeared at about 31 s
(`first lines n=2 +30840 ms … from conversation`). `opening()` (`chat.js:377-395`) should draw the chat file from the fleet home's
`spacedocks.json` (`lib.js:3062-3068`). It did not. Cause not found. One candidate: `fleetHome()` (`lib.js:261`) falls back to
`defaultFleetHome()` until `primeFleetHome` resolves, and that is not this window's `FLEET_HOME`.

### 19. Toast for an old line at start: WRONG, cosmetic

The throwaway window showed "Message from first-mate" for the line written before the window opened (`d-attach.png`, lower right).

## Not tested (and why)

| Item | Why not |
| --- | --- |
| Chat quick answers A / R / W, Mailbox A / X / R / E / S, snooze choices | Writes; no palette command drives them and the hidden desktop cannot be clicked from here; the throwaway had no question to answer |
| Ship's Log Reply (`fleetctl shipslog send`) | Same: no palette command |
| Agent Chat tab message menu (Fork from here, Rewind to here) | Needs a live agent with a transcript; the throwaway had none |
| Chat search over past chats (T3) | Not reached in the time |
| Collapse, full width (`chat-full`), @ autocomplete | Not reached in the time |
| The First Mate pill send on a throwaway | Needs a First Mate terminal; `dev/t164-chat-window.ts` (stand-in First Mate) fails on Windows (see above) |
| Owner's window on Mailbox / Ship's Log | Changing his window's page would take over his screen; the live copy stood in (same live-store state, same status bar) |

## Ideas for the fix plan (not done)

- The live store's first load needs a limit, with keep-alive during loading. On expiry it should go to "down" and retry, never sit
  in "loading". Hand the hang evidence to T227 before it ships a longer load window.
- The project list, the chat's project and the Mailbox must not depend on the store answering: use `last.json` and the fleet home's
  `spacedocks.json` for this machine's projects whenever the store is not "live".
- Write the owner's pill line to the ledger before `hc send`, mark it delivered after, and put a time limit on `hc send` with the
  line kept on failure.
- Never save an empty Mailbox list over a non-empty one.
- Draw the team composer whenever a project slug is known, not only once the project has loaded.
- Add the chat column and the Mailbox to the screen check. Run it, and every chat proof, with a live store joined and held in
  "loading", and with a First Mate that stays busy.
- Make the chat trace log the column's state (collapsed, view, pill) at start, so a slow start like row 1 can be explained next time.
