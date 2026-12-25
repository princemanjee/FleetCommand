# Audit: agents that loop or idle burning tokens, and why the owner gets no feedback (P30.SS1.SH1.T6)

Scout findings, 21 Dec 2026, window 14 Dec 14:16Z to 21 Dec 14:25Z. No code, config, plan or fleet state was changed.

## Summary

| # | Finding | Cost (7 days) | Evidence |
|---|---|---|---|
| 1 | **Done and blocked work sits unlanded and unreported for a day.** 7 Tasks reported done/blocked 22-27 h ago; their wakes were delivered to the First Mate, which never landed, tore down or told the owner (P24.SS2.SH1.T8: 0 mentions in the PC's team chat). | Not tokens: 7 finished Tasks invisible to the owner for ~1 day | Mac ledger `ship.report` for P20.SS3.SH1.T2 (blocked 20 Dec 10:55Z), P22.SS2.SH1.T2 (done 11:04Z), P24.SS2.SH1.T8 (done 11:09Z), P24.SS2.SH1.T2 (done 11:56Z), P27.SS4.SH1.T2 (done 13:50Z), P27.SS4.SH1.T4 (done 14:24Z), P10.SS1.SH1.T153 (done 16:32Z), none followed by a teardown, merge or inbox message; each has a file in the Mac's `watcher/wake/sent/`; `fleetctl agent ls` shows them "asleep, done 27h ago" |
| 2 | **The First Mate is the biggest single spender.** It is always busy (turn 1143), so wakes queue behind it. | **$390.87, 1.29 B tokens** (PC, `.fleet\home\first-mate`) | `fleetctl --fleet prince-desktop usage --since 2026-12-14 --under W:\Code\Github\FleetCommand\.fleet\home\first-mate` |
| 3 | **Wakes raised on the Mac wait on the PC First Mate being idle.** The First Mate's stop hook drains only its own machine's queue; a Mac wake goes out only when the PC First Mate has settled idle. T227's two "blocked" wakes have sat in the Mac's `pending/` since 13:22Z. | T227 blocked >1 h unseen | `src/wake-cli.ts:41-42` (hook reads `getFleetHome()` queue only); `src/wake-queue.ts:373-388` (delivery holds `not-idle`/`hook`); `~/Library/Application Support/FleetCommand/watcher/wake/pending/c318513e…json`, `f55c58d1…json` |
| 4 | **Two supervisors nudge every machine's agents, each reading only its own ledger.** The PC supervisor nudged P10.SS1.SH1.T214 (on the Mac) "You are idle… Continue working" 15 times in 11 h while T214 was paused on 10 owner decisions; the PC ledger holds 0 of T214's reports, so the "paused/needs-decision → no nudge" guard never fired. | P10.SS1.SH1.T214 $6.28 of nudge-driven and post-report turns | `src/supervisor.ts:844` (`terminal.list {all:true}`, every machine) vs `src/supervisor.ts:865` (`readLedger` of the local dock only) and `:1016-1029` (guard uses that local history); PC `supervisor.nudge`: 33 to Mac terminals, 14 to ROG; Mac `supervisor.nudge` to `prince-desktop/*` and `rog/*` |
| 5 | **"Nudge once" and "gave up" live only in watcher memory, and the watcher restarts many times a day.** Every restart forgets them, so nudges repeat and given-up agents restart again. | P20.SS3.SH1.T1: 14 restarts, 5 give-ups in 2 h; P22.SS1.SH1.T1 12/5; P22.SS2.SH1.T1 11/5; P27.SS4.SH1.T3 11/5 (all OpenCode on local models, $0 API) | `src/supervisor.ts:418` (`readyNudged: new Map()`), `:1224` (sig check), `:1420` (`gaveUp.add`), `:1061` (cleared whenever the terminal shows working), `src/watcher.ts:1108` (new runtime per watcher start); 8 "After the Mac's login" chat lines on 21 Dec, one per watcher start (`src/mac-services.ts:516-543`); running watcher pid 91170 started 13:00Z |
| 6 | **The watcher nudges dead berths forever.** P4.SS1.SH1.T2's berth has been dirty since 9 Dec with no agent: 703 "commit now" messages (one every ~77 min for 12 days); P10.SS1.SH1.T137: 176. Nobody reads them; they bury real inbox lines. | $0 tokens (no agent); noise | `.fleet/ledger/inbox/P4.SS1.SH1.T2/0703.msg` ("uncommitted changes for 17275 minutes"); `src/berth-push.ts:330` (any berth "in-use"), `:380-383` (`sendInbox`, no live-agent check) |
| 7 | **A build Task was launched read-only.** P10.SS1.SH1.T227 (build) was dispatched with template `researcher` (no Edit, Write or shell), so it could only report "blocked"; dispatch did not refuse it. | $1.19 plus the Task blocked | Mac ledger `ship.dispatch` 21 Dec 13:20Z `"kind":"build","template":"researcher","template_source":"task"`; `src/dispatch-template.ts:224-250` (`assertDispatchable` checks rank, class, machine and try-it, never kind against tools) |
| 8 | **Mac Commanders themselves barely idle-burn.** Idle Claude Code sessions cost nothing; after 30 min they are put to sleep (56 `ship.sleep`). Turns driven by nudges, plus turns after a Task's last commit or final report, come to $35.28 of $756.14. | **$35.28** (1,854 calls) | Mac transcripts `~/.claude/projects/*spacedock-cmd-*/*.jsonl`, priced with `src/usage.ts:31-48`; method below |

**Cost figure for the 21 Dec failure-log entry:** measured fleet spend for 14-21 Dec is **$1,662.75** (Mac $790.39 + PC $872.36; ROG not measured). Of that:

- **Measured idle and loop burn: $35.28** (Mac Commander turns caused by nudges, or spent after their last commit or final report).
- **The First Mate: $390.87** (23.5%). This is the agent the stuck results waited on; how much of it was looping is **not measured** (its transcript is on the PC and was not read).
- **Opportunity cost:** 7 finished or blocked Tasks unlanded for 22-27 h.

The owner's picture ("agents sit there in loops burning tokens") is wrong in one detail: on the Mac, Commander idle and loop burn is about 4.5% of spend. What fails is the path after an agent stops: its result reaches a First Mate that is too busy, or another machine's supervisor that cannot see it, and nobody lands it or tells him.

## Top three causes

1. **One busy First Mate is the only path from "agent finished" to "owner told / work landed", and nothing checks that it acted.** A wake moved to `sent/` counts as delivered (`src/wake-queue.ts:396-413`). No record shows whether the First Mate landed the Task or told the owner, and no rule escalates a done Task left unlanded. Findings 1, 2, 3.
2. **Supervision is per machine but sees the whole fleet.** Each watcher's supervisor acts on every machine's terminals (`src/supervisor.ts:844`) but judges them from its own ledger (`:865`), so it nudges paused or decision-waiting agents on other machines, and two supervisors nudge the same agent. Finding 4.
3. **Loop guards are held in memory and reset on every watcher restart.** `readyNudged`, `gaveUp` and `restarts` are rebuilt empty at each start (`src/supervisor.ts:405-420`, `src/watcher.ts:1108`), and the watcher restarts several times a day (Finding 5). The commit nudge has no live-agent check at all (Finding 6).

## 1. Agents idle, asleep or looping while their Task was open (Mac ledger and transcripts; PC through `fleetctl --fleet prince-desktop`)

| Task | Machine | What happened | How long | Turns / $ with no commit | Waiting on |
|---|---|---|---|---|---|
| P20.SS3.SH1.T2 | Mac | blocked, asleep | 27.5 h | 0 after report | First Mate; nothing sent back |
| P22.SS2.SH1.T2 | Mac | done, asleep, not landed | 27.3 h | 0 | First Mate to land; wake sent 20 Dec 11:04Z |
| P24.SS2.SH1.T8 | Mac | done, asleep, not landed | 27.3 h | 0 | First Mate to land; never mentioned to the owner |
| P24.SS2.SH1.T2 | Mac | done, asleep, not landed | 26.5 h | 0 | First Mate to land |
| P27.SS4.SH1.T2 | Mac | re-dispatch refused 9 times, every ~10 min (disk under 20 GB floor), then done, not landed | 24.6 h | 0 | First Mate; disk fixed 13:59Z |
| P27.SS4.SH1.T4 | Mac | done, not landed | 24.0 h | 0 | First Mate to land |
| P10.SS1.SH1.T153 | Mac | done, not landed | 21.9 h | 0 | First Mate to land |
| P10.SS1.SH1.T214 | Mac | paused on 10 owner decisions; PC supervisor sent 15 "continue working" nudges | 13.7 h | 26 prompts; $6.28 of nudge and post-report turns | owner decisions (all answered by 11:21Z) |
| P10.SS1.SH1.T227 | Mac | build Task launched read-only, reported blocked twice, asleep | >1 h (open now) | 23 calls, $1.19, 0 commits | a relaunch with write tools; wakes stuck in `pending/` |
| P20.SS3.SH1.T1 | Mac (OpenCode, local) | restart loop: 14 fresh restarts, 5 give-ups, 19 Dec 17:55-19:42Z | 1.8 h | $0 API | its native session was missing; give-up kept being forgotten |
| P22.SS1.SH1.T1 / P22.SS2.SH1.T1 | Mac (OpenCode) | restart loops: 12/5 and 11/5 | ~2 h each | $0 API | same |
| P27.SS4.SH1.T3 | Mac (OpenCode, `omniroute/local-coder`) | restart loop: 11 restarts, 5 give-ups, 20 Dec 16:00-23:03Z | 7 h | $0 API | "no native session was recorded" |
| P26.SS2.SH1.T3 | Mac | 7 restarts, 2 give-ups | 3 h | $4.52 in total | same restart path |
| P4.SS1.SH1.T2 | Mac (no agent) | dirty berth nudged 703 times | 12 days | $0 | nobody; berth never torn down |
| P10.SS1.SH1.T137 | Mac (no agent) | dirty berth nudged 176 times | 2.7 days | $0 | nobody |
| First Mate | PC | "keeps stopping (3 restarts in 15 min)" 19 Dec 17:53Z; otherwise always working | 7 days | $390.87 | n/a |

Across the window, 42 of 645 done/blocked/needs-decision reports on the Mac waited more than 4 h for any next action (teardown, inbox message, wake, merge or resume).

## 2. Why the owner got no feedback: where each event stopped

| Event | Should reach him as | Where it stopped | Evidence |
|---|---|---|---|
| 7 done/blocked Tasks, 20 Dec | landed work, or a line in chat | **First Mate**: wake sent, no landing, no chat line | `wake/sent/` files for each; PC `message.say` first-mate lines since 20 Dec 10:00Z name none of the 7 Task ids (grep: 0 each); its lines then were about the Mac disk, Docker, the blog and sign-ins |
| T227 blocked, 21 Dec 13:22Z | a Decisions item or a relaunch | **Watcher (Mac queue)**: never delivered | `wake/pending/` two files; `src/wake-cli.ts:41-42` |
| T214's paused state | silence (no nudge) | **PC supervisor**: no record of it, so it nudged | PC ledger: 0 T214 reports; 15 `supervisor.nudge` |
| 24 `supervisor.gave_up` on the Mac | one alert, then quiet | **Watcher memory**: forgotten, so restart and give up again | same Task gives up 5 times |
| Watcher service alerts | one line | **Team chat flooded**: the same "guacd-drive" line 8 times in 10 h | Mac `chat.jsonl` `message.say` watcher→ty |
| The First Mate's own messages | readable status | **Team chat**: raw tool output and triple posts (20 Dec 13:16Z, three copies including `Bash(ssh -o …)`) | PC `message.say` |

Not checked: the FleetView chat screen being blank (the owner's "chat is blank AGAIN"). That screen belongs to the other P30 scouts. The chat records themselves exist (PC: 171 First Mate→owner lines in 7 days).

## 3. Cost: how it was measured

- Spend per machine comes from `fleetctl usage --since 2026-12-14`, Mac (local) and PC (`--fleet prince-desktop`), using the repo's own prices (`src/usage.ts:31-48`; Opus 5.5 $4/$20/$0.20 cache read; the 1-hour cache write at 2× input).
- Mac Commander detail comes from 333 Claude Code transcripts under `~/.claude/projects/*spacedock-cmd-*`, deduplicated by message id and priced the same way. Total $756.14 over 17,004 calls.
- Commit times come from each `fleet/cmd/<task>` branch's first-parent history since its dispatch. Agents commit with `git commit -q`, which prints nothing, so transcripts can't show commits.
- **Idle/loop spend ($35.28)** is the union of (a) calls following a supervisor or watcher nudge prompt (`You are idle…`, `uncommitted changes for…`, `New task for you`, `no visible progress`) until the next prompt, and (b) calls after a session's last commit or last done/blocked/needs-decision/paused/failed report. Split: ready_work nudges $14.93 (98), commit nudges $2.99 (65), new-task $1.27, stuck $0.41; post-report tail $17.08 (they overlap).
- Post-"done" spend ($91.13) was **not** counted as waste. Read in the transcripts (P24.SS2.SH1.T9 $18.17, P10.SS1.SH1.T165, P26.SS4.SH1.T1), it is rework the First Mate sent from the owner's feedback.
- Not measured: PC and ROG Commander transcripts (PC Commanders' total is $410.87, `--under …\.fleet\spacedock`), the First Mate's transcript, and Antigravity/OpenCode compute.

## 4. Root causes (file:line read) and repeats of earlier fixes

| Cause | Code | Repeat of |
|---|---|---|
| Delivery counts a wake as done once it is typed into the First Mate's terminal; nothing tracks that the Task was then landed or the owner told | `src/wake-queue.ts:364-413` | Wake delivery has been "fixed" 6 times: `cf353b49` (19 Nov, queue), `1090f0c5`, `e5dff355` (26 Nov), `c4175c6f` (27 Nov, status_mismatch on the Mac), `2344bace` (27 Nov), `15a1765f` (18 Dec). Failure log: "no wake has ever been delivered" (`PRMLLMLibrary/wiki/FAILURE-LOG.md:2217`, 26 Nov); First Mate idle repeats at `:1510`, `:1564`, `:2250` ("roughly the 41st time"), `:2258` |
| Stop hook reads only the First Mate's own machine's queue | `src/wake-cli.ts:41-42` | none found |
| Supervisor acts on all terminals, judges from the local ledger | `src/supervisor.ts:844`, `:865`, `:1016-1029` | Repeat-nudge guard added twice (`7ae13a40` 18 Dec, `e94a7249` 20 Dec), only on `inbox send` (`src/inbox.ts:1270`), not on supervisor `ready_work` |
| Nudge and give-up state is in memory | `src/supervisor.ts:405-420`, `:1061`, `:1224`, `:1420`; `src/watcher.ts:1108` | none found |
| Commit nudge to berths with no agent | `src/berth-push.ts:330`, `:380-383` | `c92a5dd5` (28 Nov) only reworded it |
| Dispatch allows a read-only template on a build Task | `src/dispatch-template.ts:224-250` | none found |
| Why the watcher restarts several times a day | Probably upgrades after merges, but the cause was **not found**: no watcher start record is kept in the ledger | |
| Why the First Mate left the 7 Tasks of 20 Dec unlanded | **Cause not found** (its transcript is on the PC); its chat shows it was working on the owner's disk, Docker and blog requests at the time | |

## Try it

1. From the berth (paths below are relative to it), open this file on branch `fleet/cmd/P30.SS1.SH1.T6`.
2. Row 6: `ls ../../ledger/inbox/P4.SS1.SH1.T2 | wc -l` (703+), then read `src/berth-push.ts:375-390`.
3. Row 4: `grep '"P10.SS1.SH1.T214"' ../../ledger/events.jsonl | grep '"state":"paused"'`, then `fleetctl --fleet prince-desktop events --kind supervisor.nudge --repo 'W:\Code\Github\FleetCommand' --json | grep T214`, then read `src/supervisor.ts:844` and `:865`.
