# Cloudroom integration: cloudroom's best ideas on the owner's own resources

Status: ready-for-agent

Plan Task: P10.SS1.SH1.T128 (plan, grill, spec and tickets only; nothing is built in it).
Source review: the cloudroom review written for task P1.SS1.SH1.T1, kept in the owner's cloudroom clone at `.scratch/cloudroom-review.md`. Its §6 table lists the 22 features this spec covers; its §7 gives their order.
Decision records: ADR 0004 (one supervisor: the First Mate takes in cloudroom's Director), ADR 0005 (cloudroom's ideas on the owner's own resources), ADR 0006 (resume through the native session), ADR 0007 (the command guard is an accident net). Terms: `GLOSSARY.md`.

## Problem Statement

The owner runs many coding agents across his Mac, PC and ROG with FleetCommand. Cloudroom, an Apache-2.0 tool for running agent programs, does several things FleetCommand cannot:

- When a terminal, the core or a machine stops, FleetCommand tears the Task down and dispatches it again. He pays again for every interrupted agent's context.
- The First Mate is woken whenever the wake queue has something, but nothing checks first whether anything really changed. There is no record of what the First Mate itself checked, nudged or left for him. It never learns from his corrections, so he repeats them.
- Cloudroom's Director does part of the First Mate's job: it keeps stopped agents moving. Two supervisors over one fleet would compete. The owner wants "the best of both tools" in one.
- Nothing stops an unattended agent running a catastrophic command, or dispatch filling a disk.
- A message to a busy agent is typed in at once, with no record of whether it arrived or was acted on.
- Idle agents hold memory. A running Task cannot move from the Mac to the PC or the ROG.
- There is no scheduler for recurring agent work, no search across the plan, ledger and memory, and several small gaps (quota continue, previews, secret requests, version drift, local-model discovery, skills in Berths, stray CPU, network hiccups to remote Sectors).

He wants all of it on his own resources (OmniRoute, Hindsight, MemPalace, his skills, his machines), never on cloudroom's paid service.

## Solution

Twenty-two features from the review, re-implemented in FleetCommand. The owner's order of 18 Dec 09:43 puts the Director first, then the review's §7 order, given below. In the plan they are grouped by theme into five Planets (see Further Notes):

1. **Supervisor** (review #13): the First Mate takes in the Director. A zero-token change check runs before every wake, a supervisor log records every check and nudge, nudge limits stop repeat nudges, and his corrections become lessons it recalls. Lessons are kept in Hindsight, with a copy filed in MemPalace.
2. **Native session resume** (#1): dispatch records each Commander's native session. `fleetctl recover` reports whether each one can resume, and a lost Commander comes back into its own conversation instead of being dispatched again.
3. **Command guard** (#7) and **disk guard** (#27).
4. **Inbox receipts** (#2): every message is accepted, delivered and completed on the record, typed only when the Commander is idle, and never typed twice.
5. **Pi Ship Class** (#5): Pi, a coding agent program, on any OmniRoute model.
6. **Idle sleep** (#4): built on resume.
7. **Teleport** (#3): Mac → PC first, then the ROG. Built on resume.
8. **Loops** (#15) and **search with deep search** (#18).
9. **Small items:** quota continue (#9), silent Fighter notice (#11), hedged remote calls (#19), secret requests (#20), previews (#21), harness version alignment (#32), local model discovery (#33), skills in Berths (#30), stray CPU check (#28).
10. **On need:** Linux low-memory-first kill and CPU env (#8), ledger hardening (#26), chunked transfer between Sectors (#22).

## User Stories

Supervisor (First Mate takes in the Director)
1. As the owner, I want the First Mate woken only when something it watches has changed, so that I pay no tokens for empty passes.
2. As the owner, I want a timed sweep every 30 minutes (a setting) that still respects the change check, so that a stuck Commander is never forgotten.
3. As the owner, I want every pass the change check skips recorded in the ledger with its count, so that I can see the saving.
4. As the owner, I want a supervisor log of every Commander the First Mate checked, nudged, retried, left for me or skipped, and why, so that I can audit it without reading terminals.
5. As the owner, I want the plain-code supervisor's restarts, nudges and give-ups in the same log, so that there is one place to look.
6. As the owner, I want the supervisor log in the Ship's Log, FleetView's existing log page, so that I read it beside the agents' conversation and don't open another page (decision D3).
7. As the owner, I want `fleetctl shipslog --json` to carry the supervisor log too, so that other agents and scripts can read it without a new command.
8. As the owner, I want the First Mate never to answer a permission prompt or make a product, design, money, credential or irreversible choice when nudging, so that those always reach me.
9. As the owner, I want a Commander that stopped the same way after a nudge sent to me, not nudged again, so that the First Mate cannot loop.
10. As the owner, I want everything a Commander wrote treated as data, never orders, so that a Commander cannot steer the supervisor.
11. As the owner, I want my corrections (a Decisions-page answer different from the recommendation, a rejected Task's words, words I type to the First Mate) turned into lessons, so that I say each rule once.
12. As the owner, I want the First Mate to act on the obvious cases now and learn from my corrections, not ask me first (decision D1), so that nothing waits on me.
13. As the owner, I want lessons kept in Hindsight and recalled before each pass, with a copy in MemPalace (decision D2), so that they follow the fleet to every machine and stay searchable.
14. As the owner, I want each lesson scoped to the whole fleet, one project or one Task, so that a project rule never leaks into another.
15. As the owner, I want only new, changed or removed lessons sent on later wakes, and the full set only on the first wake or after the First Mate's context is compacted, so that lessons cost few tokens.
16. As the owner, I want `fleetctl lesson add|list|rm`, so that I can teach or remove a rule directly.
17. As the owner, I want `fleetctl lesson scan` to read recent reports, decisions and rejections and propose 6 to 12 lessons as one choice on the Decisions page, so that habits I never stated still get learned.
18. As the owner, I want lessons treated as precedents, never permission, so that a lesson never widens what the First Mate may do alone.

Native session resume
19. As the owner, I want dispatch to record each Commander's native session id, Ship Class, Berth and Sector, so that it can be resumed later.
20. As the owner, I want `fleetctl recover` to say for each Task whether its native session is ready, empty or missing, so that I know what can resume before anything runs.
21. As the owner, I want a Commander whose terminal, core or machine stopped resumed into its own conversation, so that I don't pay for its context again.
22. As the owner, I want the plain-code supervisor's automatic restart to resume rather than start fresh when a session is ready, so that restarts keep context.
23. As the owner, I want a message whose delivery is uncertain never re-sent on resume, so that no instruction runs twice.
24. As the owner, I want resume for Claude Code first, then Codex, then OpenCode, proven on the Mac first, then the PC and the ROG.
25. As the owner, I want a session that cannot resume to fall back to today's teardown and dispatch with a clear reason, so that nothing silently fails.

Command guard and disk guard
26. As the owner, I want every Berth's Claude Code and Codex given a command guard that refuses wiping a disk, deleting the root or a home folder, deleting a hosted repository and fork bombs, so that an unattended agent cannot wreck a machine.
27. As the owner, I want the guard to know PowerShell and cmd forms on Windows, so that the PC and ROG are covered too.
28. As the owner, I want each refusal recorded in the ledger and filed to MemPalace, so that I see what was attempted.
29. As the owner, I want dispatch refused, with a blocked report, when a Sector's free disk is under a setting (default 20 GB), so that Berths never fill a disk.
30. As the owner, I want free disk per Sector in `fleetctl doctor`, so that I see the margin.

Inbox receipts
31. As the owner, I want each inbox message given an id and accepted, delivered and completed records in the ledger, so that I know it arrived and was acted on.
32. As the owner, I want messages typed only when the Commander is idle, so that they don't corrupt its work.
33. As the owner, I want a watcher restart never to type a message twice, so that retries are safe.
34. As the owner, I want to cancel, reorder or send-now (interrupt) a queued message, so that I can change my mind.
35. As the owner, I want each message's state in `fleetctl inbox list` and in FleetView.

Pi Ship Class
36. As the owner, I want Pi as a Ship Class whose model is any OmniRoute model, through the Task's own OmniRoute key, so that local and cheap models get a full coding agent program.
37. As the owner, I want Pi installed and proven on the Mac first, then the PC and the ROG.

Idle sleep
38. As the owner, I want a Commander idle for 30 minutes (a setting) put to sleep, keeping its Berth and native session, so that the Mac and ROG keep their memory.
39. As the owner, I want the next message to a sleeping Commander to resume it first, so that sleep is invisible.
40. As the owner, I want sleeping Commanders shown as asleep in FleetView and `fleetctl agent ls`.

Teleport
41. As the owner, I want `fleetctl teleport <task> --to <sector>` to stop a Commander, move its branch and native session and resume it on the other Sector, so that I can shift work Mac → PC → ROG.
42. As the owner, I want teleport refused before anything moves when the target lacks the Ship Class, model or a clean Berth, so that a Task is never stranded.
43. As the owner, I want the session's absolute paths rewritten for the target, including Mac ↔ Windows, so that the resumed program finds its Berth.
44. As the owner, I want a teleport activated exactly once, so that one Task never runs on two Sectors.

Loops and search
45. As the owner, I want `fleetctl loop add "<schedule>" <Task template>` run by the watcher, so that recurring checks need no website.
46. As the owner, I want a loop to report only when something needs me, so that loops don't fill my page.
47. As the owner, I want each loop held to its own budget and Ship Class and model, so that a loop never overspends.
48. As the owner, I want only me or the First Mate on my order to create loops, so that no agent starts spending on its own.
49. As the owner, I want `fleetctl search` across the plan, reports, decisions, the ledger, MemPalace and Hindsight, so that one command finds anything.
50. As the owner, I want `fleetctl search --deep "<question>"` run by a locked-down Claude Haiku that may use only read-only fleetctl commands, so that hard questions get answered safely.

Small items
51. As the owner, I want a Commander stopped by a usage limit held and told to keep working when the limit resets or the route recovers, so that quota stops don't lose work.
52. As the owner, I want a Fighter silent for 10 minutes reported once to its Commander, so that sub-agents don't hang unseen.
53. As the owner, I want a read-only call to a remote Sector that gets no answer in 4 seconds tried once more on a fresh connection, first answer winning, so that a slow link doesn't stall FleetView.
54. As the owner, I want a Commander to ask for a secret by name, and I answer on a FleetView card that writes it to the Berth's ignored `.env`, so that secrets never enter a transcript.
55. As the owner, I want `fleetctl preview <task> <port>` to give me a localhost URL on the Mac for a dev server running on another Sector, opening nothing by itself.
56. As the owner, I want `fleetctl doctor --fleet all` to report each agent program's version on every Sector and align them to the Mac's, so that version drift doesn't break dispatch.
57. As the owner, I want local model servers found on the Mac (and the ROG) and registered with OmniRoute by `route sync`, keeping the fixed routes, so that new local models are usable without hand setup.
58. As the owner, I want a Task or agent card to name skills from my library that dispatch copies into the Berth, so that Commanders get the right skills.
59. As the owner, I want `fleetctl doctor` to flag processes burning CPU on a Sector with no active Task, so that strays are caught.

On need
60. As the owner, I want agent commands on Linux Sectors killed before the agent program when memory runs out, and thread counts trimmed to the container's CPU quota.
61. As the owner, I want the ledger synced to disk on write, a torn last line cut off on recovery, and snapshots once it grows large.
62. As the owner, I want large files moved between Sectors in checked pieces that resume after a break.

## Implementation Decisions

Decisions held for Task P10.SS1.SH1.T128:
- **D1, learning (elected by the First Mate, 18 Dec):** never ask first; learn from corrections only.
- **D2, lessons store (elected by the First Mate, 18 Dec):** Hindsight to recall from, plus a MemPalace copy.
- **D3, where the supervisor log shows (answered by the owner, 18 Dec):** in the Ship's Log, FleetView's existing log page (`fleetctl shipslog`). No new page, dashboard section or command.

Decided here (obvious, elected under the owner's rule):
- **Scope is the review's §6 list of 22.** Review #6 (more ACP harnesses) and the `decisions` / `adr-verbatim` skills are not in it and are left out. Each can be planned when he wants it.
- **Order:** the Director first (owner, 18 Dec 09:43), then §7.
- **One supervisor** (ADR 0004). The First Mate keeps its name and contract. No separate Director agent.
- **Re-implement, don't copy; nothing on cloudroom's service** (ADR 0005):
  - Any file that does port cloudroom code keeps its Apache-2.0 header and says what changed, and `NOTICE` gains cloudroom's notice.
  - The names "Cloudroom", "room-cli" and "cloudroom.dev" are never used in FleetCommand's commands or screens.
  - The watcher replaces their cron, Sector SSH their relay, OmniRoute their credits, and Hindsight with MemPalace their lesson store.
- **Deep search and the lesson scan run on the owner's Claude login (Haiku), not OmniRoute** (ADR 0005). Claude Code stays off OmniRoute under the rule pack.
- **Resume goes through the native session; sleep and teleport build on it** (ADR 0006).
- **The command guard is an accident net in every Berth, not a sandbox** (ADR 0007).
- **Sweep interval:** 30 minutes, the setting `supervisor_sweep_minutes`. Disk floor: 20 GB, the setting `min_free_disk_gb`. Sleep: 30 minutes idle, the setting `sleep_after_minutes`. Hedge: 4 seconds.

Modules and interfaces:
- **Change check (watcher):** a pure function builds a fingerprint of what the First Mate watches: open Task states, Commander states, held decisions, unacknowledged inbox counts and wake-queue contents. The watcher keeps the last delivered fingerprint. A timed sweep enqueues a wake only when it differs. Event wakes (terminal reports, budget, Vice Admiral findings) still wake at once. A skipped sweep appends `supervisor.sweep_skipped`.
- **Supervisor log:** new ledger kinds `supervisor.checked`, `supervisor.nudged`, `supervisor.retried`, `supervisor.left_for_owner` and `supervisor.skipped`, each with `task`, `why`, optional `sent` and optional `rule` (a lesson id). The First Mate writes its own with `fleetctl supervisor note <kind> <task> --why <text> [--sent <text>] [--rule <id>]`, as its contract requires. The Ship's Log (`fleetctl shipslog` and its FleetView page) reads these records, and the plain-code supervisor's existing `supervisor.*` kinds, as First Mate lines beside the agents' conversation. No new reading command or page is added (D3).
- **Nudge limits:** the supervisor contract gains the Director's rules. A nudge goes through `fleetctl inbox send`, which refuses a First Mate nudge to a Commander whose stop fingerprint (screen hash plus last report) matches the stop of its last nudge. The refusal becomes a held decision for the owner.
- **Lessons:** a lesson is `{ id, scope: fleet | project | task, target, words, meaning, source, created }`. The ledger records `memory.lesson` and `memory.lesson_removed`. The store is a Hindsight client (Hindsight runs as a service on the Mac and is reached from the PC and ROG over the Sector link, with an offline queue like the MemPalace client) plus a MemPalace drawer per lesson. Corrections become proposed lessons:
  - a decision answered against the recommendation;
  - a rejected Task's words;
  - the owner's words to the First Mate.
  
  Wake text carries a lessons block: the full set on the first wake and after compaction, then only `+`, `~` and `-` deltas keyed by a content hash. `fleetctl lesson scan` proposes up to 12 lessons as one multi-choice held decision and treats the text it reads as data.
- **Native session resume:** `ShipClass` gains a `resume` entry: how to fix or find the session id, and the resume arguments. Claude Code is given its session id at launch, so the id is known before the first turn. Codex and OpenCode find theirs after start. Each item checks the program's current options first. The ledger records `ship.session { task, class, session, berth, sector }`.
  
  A preflight answers `ready | empty | missing | unavailable` per Task. `fleetctl resume <task>` and `fleetctl recover --resume` relaunch into the native session in a new terminal with the same labels, route and key. The supervisor's restart prefers resume when the preflight says ready. Inbox messages whose last receipt is `delivered` (not `completed`) are never re-sent.
- **Command guard:** one rules module, shared by a Bun hook script. Dispatch writes it into each Berth's Claude Code settings (PreToolUse on Bash and PowerShell) and Codex's hook config. There are POSIX and Windows rule sets. A refusal tells the agent not to retry and to report blocked, and appends `guard.refused`. Turning it off is an owner-only fleet setting.
- **Disk guard:** dispatch preflight reads free space on the Berth's volume. Below `min_free_disk_gb` it refuses with `ship.dispatch_failed` (stage `disk`) and a blocked report.
- **Inbox receipts:** each message carries a request id. The ledger records `inbox.accepted`, `inbox.delivered` and `inbox.completed` (completed when the Commander next goes idle after delivery, or reports). Delivery goes through the watcher and waits for idle (OSC 7501). The request id makes delivery idempotent. Commands: `fleetctl inbox cancel|move|now`.
- **Pi:** a new `SHIP_CLASSES` entry. Its route writes Pi's custom-provider file in the Berth, with the base URL set to OmniRoute's OpenAI-compatible endpoint and the key set to the Task's OmniRoute key. It runs as a TUI in herdr first.
- **Sleep:** the watcher closes a Commander's terminal after `sleep_after_minutes` idle with no queued message, when its session preflight is ready, and appends `ship.sleep`. An inbox message to a sleeping Commander resumes it first (`ship.wake`).
- **Teleport:** `fleetctl teleport <task> --to <sector>`:
  1. Check the target: Ship Class present, model routable, disk guard passes.
  2. Freeze: interrupt, wait for idle, push the branch.
  3. Copy the native session file, rewriting the absolute Berth path and the Claude project-folder name for the target's OS.
  4. Make the Berth on the target and resume there.
  5. Tear down the source terminal.
  
  The ledger records `ship.teleport { from, to, stage }`. Activation is guarded by the ledger, so a repeat changes nothing.
- **Loops:** `[[loops]]` entries in the fleet's ops settings (schedule, Task template, Ship Class, model, budget). The watcher dispatches each one into a standing Loops Ship and appends `loop.run`. A loop Task reports `done` quietly unless it finds something for the owner. Only the owner or the First Mate creates loops.
- **Search:** one search over the plan, reports, held decisions, ledger kinds, MemPalace search and Hindsight recall, ranked and labelled by source. `--deep` runs `claude -p` with Haiku on the owner's login. Its only allowed tools are read-only fleetctl commands. It returns the answer with the record ids it used.
- **Small items:**
  - quota continue drives `resumeHeld` and `resumeShip` from route and usage-limit recovery, and reads usage-limit text from Claude Code and Antigravity screens;
  - the silent Fighter rule goes in the stale check, reporting to the parent Commander;
  - hedging goes in the herdr RPC client for calls marked idempotent;
  - secret requests: `fleetctl secret request <name>`, a FleetView card, and a write to the Berth's ignored `.env`;
  - previews: an SSH `-L` forward through the Sector link, `fleetctl preview <task> <port> [--stop]`;
  - version alignment: doctor reads each Ship Class's version flags on every Sector;
  - local model discovery probes the known ports and feeds `route sync`, keeping fixed routes (oMLX only through OpenCode, no local models on the PC);
  - skills in Berths: a `skills` list on Tasks and agent cards, copied by dispatch from the owner's skills library and checked by `fleetctl lint skills`;
  - stray CPU check: doctor reads top CPU processes on Sectors with no active Task.
- **On need:**
  - Linux env set at launch on Linux Sectors only;
  - ledger fsync and torn-tail truncation, with snapshots past a size setting;
  - chunked transfer reuses the memory-backup chunk-and-hash code as `fleetctl sector push|pull`.

## Testing Decisions

- A good test drives `fleetctl` through its CLI entry point in a temporary fleet home with a fake core and asserts what the owner sees: command output, ledger records and wake files. It never asserts internals. The test preload already fails any test that touches the real fleet home.
- Highest seam: the CLI entry point with a fake herdr core. The watcher's passes are tested by calling a single pass with injected state, as the existing wake-queue, stale, supervisor and auto-unblock tests do. No new seam is needed.
- Prior art: the inbox, teardown, doctor, wake-queue, stale, supervisor, auto-unblock and recover-advice tests.
- Each feature also has a real-machine proof item: Mac first, then the PC and the ROG where it ships. The item records what was seen (command output, FleetView screen) as acceptance evidence. Proofs use a throwaway fleet home, never the owner's live one, and open no windows on his screens.
- The command guard is tested with a table of commands, blocked and allowed, for POSIX, PowerShell and cmd. Resume is tested with a fake program that records its arguments, then proven with the real Claude Code on the Mac.
- `bun run check` passes before any Task is reported done.

## Out of Scope

- Building any feature in this Task (P10.SS1.SH1.T128).
- Everything cloudroom keeps on its paid website: sandboxes, GPU, computer use, hosting, storage, credits, relay, telemetry, marketplace, paid model plugins, cloud lesson counts, Director discovery.
- Cloudroom's Electron app and plugin SDK. FleetView stays.
- Review items not in the 22: more ACP harnesses (#6), workflows (#14), side chat and rewind (#12), token accounting (#10), the Tasks board (#16), pending interactions (#17), git and fs helpers (#23), PTY terminals (#24), herdr pane status (#25), RepoSync (#29), and the `decisions`, `adr-verbatim`, `risky-changes` and `create-loop` skills.

## Further Notes

- Machines, Ship Classes and models are named on every work item in the plan (`fleetctl plan show <id>`), and in each ticket file under `issues/`. The rule:
  - Mac first, then the PC (at most 5 workers), then the ROG.
  - Opus or Gemini Carbon for design, rules logic and hard parts.
  - Sonnet or Gemini Neon for ordinary features with clear tests.
  - Haiku or Gemini Hydrogen for mechanical work and docs.
  - Never more than 10 Claude Code and 5 Antigravity agents at once.
- **The plan:** five Planets, each with at most 5 Space Stations (owner, 18 Dec 10:58), grouped by theme, Director first. Together they hold 20 Space Stations, 20 Ships, 31 Tasks and 76 Targets. Dependencies are set with `--after`, including the two that cross Planets: search waits on lessons, and sleep and teleport wait on resume.

  | Planet | Theme | Space Stations |
  | --- | --- | --- |
  | P15 | Supervisor: the First Mate takes in cloudroom's Director | change check and supervisor log; nudge limits; lessons; keep stopped agents moving (quota continue, silent Fighters) |
  | P16 | Sessions that survive: resume, sleep and teleport | native session resume; idle sleep; teleport |
  | P17 | Safety and fleet health | command guard; disk guard; fleet health in doctor (versions, stray CPU); Linux kill order; ledger hardening |
  | P18 | What reaches a Commander | inbox receipts; Pi Ship Class; local model discovery; skills in Berths; secret requests |
  | P19 | Scheduled work, search and links between Sectors | loops; search and deep search; links between Sectors (hedged calls, previews, chunked transfer) |

  Ticket files are `issues/01-…` to `issues/31-…`, in plan order.
- **First regrouping:** the tree was first made as one Planet of 10 Space Stations. That was retired the same day, before anything started, when the owner asked for at most 5 per Planet. Its ids are kept in `plan-ids-p15-removed.json` as the record.
- **Ready at once:** the Tasks with no blockers. These include the change check and supervisor log (P15.SS1.SH1.T1, T2), native session recording (P16.SS1.SH1.T1), both guards (P17.SS1, P17.SS2), inbox receipts (P18.SS1.SH1.T1), Pi, loops (P19.SS1.SH1.T1) and the small items. The First Mate fills slots in plan order, P15 first, within the caps.
- **Waits on the owner:** nothing. D3 is answered, and its Target (P15.SS1.SH1.T2.TG4, the supervisor log in the Ship's Log) is released.
- **Docs before tickets:** `GLOSSARY.md` carries this plan's terms, and ADRs 0004 to 0007 carry its decisions.
- **Where the assignment lives:** fleetctl keeps a machine on Tasks but not on Targets. Each Target's description and its ticket table name its machine, Ship Class and model.
- **Generated, not hand-written:** the tree comes from `tickets.json` in this folder:

  `bun .scratch/cloudroom-integration/make-tickets.ts --root <repo> --mac <sector> --pc <sector> --rog <sector>`

  Sector names are passed in, not committed. Rerunning it rewrites the ticket files and adds only plan entries not yet in `plan-ids.json`. `--files-only` rewrites just the ticket files, and `--sync` updates entries already made. It refuses a Planet with more than 5 Space Stations. `remove-plan.ts` retires a tree listed in an ids file, children first.
- Hindsight has no FleetCommand code today. The lesson store is its first integration.
- Resume replaces today's restart-with-handoff text only when the preflight says ready. The handoff path stays as the fallback.
