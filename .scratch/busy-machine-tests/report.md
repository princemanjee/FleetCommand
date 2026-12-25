# Fixed-time limits in the tests that a busy machine can break (P30.SS1.SH1.T81)

Read on 25 Dec 2026 by searching `test/` for clock comparisons, waiting helpers, time-limit options and sleeps under 5 seconds. Only the matches were read, not every line of every test file, so a limit written in some other way could have been missed.

The rule used: a limit is the machine's when a slow start, a held-back timer or a shared processor can break it with nothing wrong in the product. A limit is the product's when passing it means the product did something wrong on any machine.

## Fixed

| Test file | What it timed | What it checks now |
|---|---|---|
| `feed-events` | the write sent within 1000 ms; three file events within 1000 ms | the watcher's thread stands still until the write is seen in the machine's copy, so it was sent while that thread was blocked; the file events are waited for |
| `livestore-feed` | a record in the store within 1000 ms, and within 4000 ms after a join | the record arrives. The old second proved little: the timed pass runs every second as well. That the write wakes the feed is shown in `feed-events` |
| `t109-rog-draws-fast` | three reads in under 1100 ms (two tests) | three reads are open at the same time, which it already counted |
| `page-first-draw` | the wait ends within 1000 ms | the wait is told to last ten minutes and still ends |
| `fleet-view-t36-chat-question-buttons` | one draw under 1000 ms | the clock is gone: the answer and the draw are one step, with nothing to wait for |
| `fleet-view-t176-chat-file` | five chat reads under 1000 ms | no fleetctl call is made; one that is made never answers |
| `fleet-view-t183-projects-plan` | counts on the page within 3000 ms | the counts are there although the fleet listing never answers |
| `live-lost-reply` | the poll fails within 3000 ms | the poll's own limit is ten minutes, so only the 300 ms answer limit can have ended it, and the error names it |
| `pane-report` | a hanging herdr dropped within 1500 ms | the stand-in hangs for ten minutes, so only the time limit can have ended it |
| `livestore-window` | giving up on a held file within 1000 ms | the number of tries, which 100 ms of growing waits bounds on any machine |
| `chat-attachments`, `fleet-view-t2-chat-own-lines`, `p4-ss1-sh1-t4-large-plan`, `projects-draws`, `fleet-view-t183-projects-plan` | one reading of a draw against its budget (25 or 50 ms a draw, 1500 ms for 50) | the same budget against the shortest of five runs (`test/least-time.ts`). In `fleet-view-t2-chat-own-lines` a second clock, around one press, is gone: the line is listed in the same step as the press |
| `herdr` | a real program started and answered within 2000 ms | the limit is 30 s and only ends a hang; the test of the time limit itself keeps its 300 ms |
| `test-lock` | a real check finished within 1000 ms; a program said it waits within 1500 ms | the check has 5 s and the wait before it is 6 s, so the wait is still longer than the limit; the program's line is waited for |
| `events` | heartbeats every 60 ms against a 120 ms window | every 300 ms against 1000 ms: still longer than the window in all |
| `stuck` | programs assumed started after 300 to 1200 ms | their command lines are waited for |
| `merge-check-leftover` | the check assumed to have noted its programs after 2000 ms | the check's record is waited for |

Three limits became longer: `herdr`, `test-lock` and `events`. In `herdr` nothing is proved by the limit. In the other two the test proves that one time is longer than another, and that still holds.

## Left as they are, and why

| Where | Limit | Why it stays |
|---|---|---|
| `fleet-view-t87-plan-waits`, `fleet-view-t2-chat-own-lines` ("still queued"), `fleet-view-slots-reset`, `fleet-view-t157`, `decision-lock-in`, `term-serve-detach` | 900 to 3000 ms against "still waiting" | the answer and the limit are in one thread and no other program is needed, so a slow machine holds back both |
| `term-bridge`, `term-cli`, `fixtures/term-viewer.ts` | 2000 to 5000 ms | both ends of the connection are in the test's own process; the limit only ends a hang. Not run under load here |
| `transport`, `hedged-calls` | 2000 and 3000 ms | the stand-in core is in the test's own process; the limit only ends a hang |
| `memory-filing`, `lessons`, `search`, `providers`, `memory-backup`, `route` | 500 to 2000 ms | the server is meant to be unreachable, so running out of time gives the same result |
| `route-access`, `migrate` | 300 and 400 ms a try | asked again up to 100 times until it answers |
| `local-models` | 1500 ms | the stand-in server is in the test's own process |
| `permission-holds` | 2000 and 3000 ms | the answer is already there, or already past its time, when the wait starts |
| `dispatch`, `native-session`, `localcopy`, `page-refresh`, `t164-chat-answer` | 500 to 3000 ms | the clock is the test's own, not the machine's |
| `watch-terminal`, `watch-autostart`, `watch-restart` (300 ms) | 50 to 300 ms | running out is the expected result, or the lock is there at the first look |
| `t58-restart-no-alert` | 1000 ms | the stand-in holds the lock before the first look |
| `test-all`, `b42-sector-reach` | 1500 ms | the test is about a program that never ends being stopped |
| `pane-report`, the other tests | 2000 ms | the product's own limit (`PANE_TIMEOUT_MS`), used as shipped. It could still break on a very busy Mac or Linux machine; the file is skipped on Windows |
| `t44-watcher-limits` | 10 percent of a core after 8 s | it reads processor time, not the clock. The 8 s start is fixed, so a very slow start could count as running cost |
| `stuck`, output file's time | 2000 ms | compares a file's date with the date the test gave it |
| `approvals`, `publish-lock`, `watch`, `t44-container-watcher`, `ledger` | sleeps of 300 to 3500 ms | they show that something does not happen, or only give programs time to line up; a slow machine cannot fail them |
| `livestore-feed` and `livestore-window` against a real server | 1000 to 3000 ms | they run only when asked for (`FLEET_LIVESTORE_TEST_DOCKER=1`) and time a real store on purpose |
| `delta-sync`, `watch-restart`, `term-cli` | 5000 ms | not under 5 seconds |
