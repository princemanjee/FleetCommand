# Cloudroom integration, part 2: the 11 features not yet built

Status: ready-for-agent (D1 to D7 answered on 19 Dec with the recommended options)

Plan Task: P10.SS1.SH1.T156. This Task only plans: grill, spec and tickets. Nothing is built in it.
Owner's order, 19 Dec 01:19 CST: "In the 35 features of cloudroom we did 22 i want to do the remaining … the following were marked as no for implementation: 6 10 12 14 16 17 23 24 25 29 31. If there is an overlapping tool, plan a migration of features and data from the existing displays and fields in the existing display, view, tool, function etc, to the new version of the tool."
Source list: the owner's sheet "Cloudroom features" (the `#` column), which follows section 4 of the cloudroom review (`.scratch/cloudroom-review.md` in the owner's cloudroom clone, read only).
Builds on: `spec.md` in this folder (part 1, the 22 features, Planets P15 to P19), ADRs 0004 to 0007, and the decisions held for P10.SS1.SH1.T128.
New decision records: ADR 0008 (agent programs that speak ACP run under an ACP host in a herdr terminal), ADR 0009 (token counts come from the agent program's own usage), ADR 0010 (a new tool takes over an existing tool's data, it does not keep a second copy). Terms: `GLOSSARY.md`.

## Problem Statement

Part 1 brought 22 of cloudroom's 35 features into FleetCommand. The owner wants the rest, apart from the paid-cloud pieces (#34) and the Electron app and plugin SDK (#35). Today:

- FleetCommand can launch seven agent programs. Cloudroom drives seven more (Hermes, Droid, Kimi, Devin, OpenClaw, Agent Zero, Cursor) through one shared ACP (Agent Client Protocol) adapter. FleetCommand has no ACP code at all.
- Token counts come from two places that can disagree: OmniRoute's spend records and FleetCommand's own reading of Claude and Codex transcripts. Neither guards against an agent program's running total going back to zero, and a teleported or resumed session can be counted twice.
- An agent's conversation cannot be forked at a message into a second agent, or rolled back to a message.
- Multi-agent runs can only be built by hand as plan Tasks. There is no script that says "run these five agents in parallel, then this one on their results", and no replay when such a run stops halfway.
- The Plans page board shows Tasks, but handing a card to an agent and talking to that agent from the card are separate steps on separate pages.
- Agents run unattended, so permission prompts are rare. When one does appear, it sits on a terminal screen until the stale check notices. An agent program that wants to ask the owner something has only `fleetctl report needs-decision`, which it must know to run.
- FleetView's Changes tab shows a diff, but cuts large files at 2,000 lines, has no file tree or file view, and the owner cannot fix a line himself.
- FleetView peeks at other machines' terminals by polling a screen copy every second. There is no live terminal that survives a reconnect, and no plain shell in a Berth.
- herdr's own pane list cannot show what an agent last reported (blocked, done), only the program's own idle or working signal.
- An agent that leaves work uncommitted gets a nudge after 30 minutes; nothing commits it for him. Repos that should simply follow main (a notes wiki) are synced by hand.
- Cloudroom ships twelve skills to every agent. FleetCommand ships three First Mate skills and copies the owner's own skills into Berths (P18.SS4).

## Solution

Eleven features, re-implemented in FleetCommand on the owner's own resources (ADR 0005), grouped by theme into three Planets after P19, each with at most five Space Stations:

| Planet | Theme | Space Stations (review #) |
| --- | --- | --- |
| P20 | More agent programs, their token counts, status and skills | ACP host and seven programs (#6); token counts from the agent's own usage (#10); reported status in herdr's panes (#25); built-in skills (#31) |
| P21 | Conversations, questions, the board and workflows | questions and prompts as held decisions (#17); the board hands Tasks to agents (#16); fork and rewind (#12); workflows (#14) |
| P22 | Code, terminals and repos | code views and JSON helpers (#23); live terminals over WebSocket (#24); automatic commit and repo sync (#29) |

Every one of the eleven overlaps something FleetCommand already has. For each, the section "Migration" below says what moves into the new tool, what is kept, what is retired, and how old records are carried over. The rule (ADR 0010): the new tool takes over the old tool's data in place or by a rerunnable one-shot pass; nothing is deleted; old records keep reading.

## User Stories

ACP host and seven agent programs (#6)
1. As the owner, I want Hermes, Droid, Kimi, Devin, OpenClaw, Agent Zero and Cursor available as Ship Classes, so that I can give a Task to whichever program suits it.
2. As the owner, I want them driven by one shared ACP host with a small data entry per program, so that adding the next one is a few lines.
3. As the owner, I want an ACP program's turns shown as plain text in its herdr terminal, and messages typed into it like any other, so that FleetView, the inbox and the Ship's Log work unchanged.
4. As the owner, I want resume, sleep and teleport for ACP programs through their own `session/load`, so that they survive the same stops as Claude Code.
5. As the owner, I want a program I have not installed or signed in to refused at dispatch with a plain reason, and nothing bought for me (D1).

Token counts from the agent's own usage (#10)
6. As the owner, I want each Task's tokens (input, cached, cache write, output) counted from the agent program's own usage, turn by turn, so that the count is exact for every program, not only Claude and Codex.
7. As the owner, I want a running total that goes back to zero, or a session copied in by resume, teleport or fork, never counted twice or as negative.
8. As the owner, I want the Spend page to show these counts beside OmniRoute's dollars and flag a Task where they disagree, so that I can trust both.
9. As the owner, I want every past session's tokens carried over into the new records, so that history does not start today.

Reported status in herdr's panes (#25)
10. As the owner, I want what an agent last reported (working, blocked, waiting on a decision, done) shown in herdr's own pane list and in `fleetctl agent ls`, beside the program's own idle or working signal.

Built-in skills (#31)
11. As the owner, I want the cloudroom skills I choose (D7) rewritten for FleetCommand, shipped with fleetctl, and copied into a Berth when a Task or agent card names them.
12. As the owner, I want my own skills library to win over a built-in skill of the same name.

Questions and prompts as held decisions (#17)
13. As the owner, I want every agent program given an "ask the owner" tool with 2 to 4 options and a recommendation, answered as a held decision, so that an agent need not know fleetctl's commands to ask me.
14. As the owner, I want routine questions answered by the First Mate and mine (taste, money, irreversible steps, anything outside the ask) sent to me, as decision D9 of 18 Dec sets.
15. As the owner, I want any permission prompt that still appears (an ACP permission request, a Claude Code permission prompt, an `fleetctl ask` approval) stored as a pending item on its own Decisions-page tab, answered there (allow once, allow for the session, deny) and typed back, so that no prompt sits unseen (D4).

The board hands Tasks to agents (#16)
16. As the owner, I want to hand a card on the Plans page board to an agent (choosing agent card, Ship Class and model) in one step, and see that agent's live state on the card.
17. As the owner, I want comments on a card delivered to the Task's agent, and the agent's replies and reports shown as comments, so that I talk to the agent from the card.

Fork and rewind (#12)
18. As the owner, I want to fork an agent's conversation at a message into a new agent, so that I can try another direction without losing the first (D2).
19. As the owner, I want to roll an agent's conversation back to a message, and its Berth too only when I ask, with the old commits kept (D2).

Workflows (#14)
20. As the owner, I want a workflow script (`agent`, `parallel`, `pipeline`, `phase`, `budget`) that runs many agents in a fixed shape, so that repeated multi-agent jobs need no hand-made plan.
21. As the owner, I want every agent call in a workflow on the plan, dispatched, capped and landed the normal way (D3), and a rerun to replay the finished calls instead of paying for them again.
22. As the owner, I want only me, or the First Mate on my order, to start a workflow, as with loops.

Code views and JSON helpers (#23)
23. As the owner, I want status, diff, file list, file tree and file contents of any Task's Berth as JSON from fleetctl, on any Sector.
24. As the owner, I want large diffs loaded in tiers (small files at once, large ones on request, huge and binary ones named only), so that the Changes tab stays fast.
25. As the owner, I want a file tree and file view in the Changes tab, and to edit and commit a fix myself on the Task branch, never on main (D5).

Live terminals over WebSocket (#24)
26. As the owner, I want a live terminal in FleetView for any Task, on any Sector, that keeps running and comes back when FleetView reconnects.
27. As the owner, I want a plain shell in a Berth I can open, type into and leave running.

Automatic commit and repo sync (#29)
28. As the owner, I want an agent's leftover work committed as a WIP commit on its Task branch and pushed between turns, so that no work is lost (D6).
29. As the owner, I want repos I list (such as a notes wiki) synced to main through the lander and the merge guard, never straight to main.

## Implementation Decisions

### Held on the Decisions page (Task P10.SS1.SH1.T156), answered 19 Dec

All seven were answered by the First Mate with the recommended option. For D7 that means options 1, 2 and 3, not 4. The tickets follow these answers.

| Id | Choice | Answer (the recommended option) |
| --- | --- | --- |
| D1 | Which of the seven ACP programs to add | Build the shared host and all seven entries; each switches on once installed and signed in with an account he already has; nothing bought. None of the seven is installed on the PC today. |
| D2 | What fork and rewind do | Fork makes a new Ad hoc Task with its own Berth from the source's last push and the conversation up to the chosen message; rewind rolls the conversation back, and the Berth only when ticked, old commits kept on a backup branch. |
| D3 | How workflows relate to the plan | Plan-backed: each `agent()` call is a plan Task or Target run by normal dispatch; finished calls cached in the ledger and replayed; budget through shields. |
| D4 | Permission prompts and agent questions | Keep today's approval modes; every program gets the ask tool, answered as a held decision; any prompt that appears becomes a pending item on its own Decisions-page tab, answered there and typed back. |
| D5 | Code in FleetView: view only, or edit too | View for everyone; edit and commit from FleetView by the owner only, on the Task branch, never main. |
| D6 | What automatic commit and repo sync cover | WIP commit and push of leftover work on the Task branch between turns (replacing the 30-minute nudge); listed repos sync to main only through the lander and merge guard. |
| D7 | Which built-in skills to ship (several may be chosen) | `decisions` and `adr-verbatim`; `risky-changes`; `create-loop`, `setup-help`, `file-tree` and `self-archive` rewritten for FleetCommand. Not `malware-scan` or `browser-harness`. The paid ones (`deepapi`, `hosting`, `storage`) are out under ADR 0005. |

### Elected here (obvious, under the owner's rule; recorded in ADRs 0008 to 0010)

- **Scope:** the eleven numbers the owner gave. #34 and #35 stay out.
- **ACP programs run under an ACP host in a herdr terminal** (ADR 0008). The host is a fleetctl process that speaks ACP to the program on stdio, prints its turns as text, reads typed lines, and reports OSC 7501 idle and working. Dispatch, the inbox, sleep, teleport, the stale check and FleetView see an ordinary terminal. The alternative, a headless ACP session outside herdr, would need a second way to see and steer an agent.
- **Token counts come from the agent program's own usage** (ADR 0009). OmniRoute stays the source of dollars. The native count is the source of tokens.
- **A new tool takes over the old tool's data** (ADR 0010). The plan stays in `plan.json` (no SQLite board, no workflow database). Questions and prompts become held decisions. Terminals stay in herdr-core; the WebSocket bridge is a view onto them.
- **Who answers a question:** decision D9 of 18 Dec. The First Mate answers routine ones and elects obvious recommendations; taste, money, job submissions, irreversible steps and anything outside the ask go to the owner.
- **Workflow sandbox:** a WebAssembly build of QuickJS, run deterministically (no clock, no random, no `eval`). The first work item picks the package and checks its current interface before any code uses it.
- **Who starts a workflow:** the owner, or the First Mate on his order (the same rule as loops).
- **Built-in skills live in this repo** under `skills/`, beside `ahoy`, `bearings` and `stow`. They are searched after the owner's library. The names "Cloudroom" and "room-cli" never appear in them (ADR 0005).
- **herdr pane status:** `fleetctl report` and the ACP host also tell herdr's pane what was reported, when the installed herdr has that command. The first work item checks herdr's current command and flags; without it, nothing is sent and nothing fails.
- **Terminal bridge security:** it listens on localhost only, with a per-session token. Other Sectors are reached through the same SSH forward as previews (P19.SS3).
- **Settings:** `token_drift_percent` (default 10) for the Spend page's flag; `autocommit_after_minutes` (default 30, the same as today's nudge); diff tiers at 500 and 20,000 changed lines and 10 inline files, as cloudroom uses.

### Modules and interfaces

- **ACP host (`src/acp-host.ts`, `src/acp-client.ts`):** `ShipClass` gains an optional `acp` entry: `{ launch: argv, env, home, flavour: { emptyTurn?, cumulativeText?, needsGateway?, driver? } }`. The host calls `initialize` (protocol 1, file system and terminal off), requires `loadSession`, then `session/load` with the recorded session id or `session/new` with the Berth as `cwd`. It sends `session/prompt` for each typed line or inbox delivery, `session/cancel` on interrupt, answers `session/request_permission` through the pending-interaction path (#17), and reads usage updates for #10. It records `ship.session` with the ACP session id, so resume, sleep and teleport (P16) need only a `resume` entry that calls `session/load`. A fake ACP program in `test/fixtures/` stands in for every flavour.
- **The seven entries:** data only, from cloudroom's per-program files: `hermes acp` (with its yolo and no-MCP settings), `droid exec --output-format acp` (key from the secret store, never in a brief), `kimi acp` (empty-turn flavour), `devin acp`, `openclaw acp` (needs its gateway running), `a0 acp --host <server>` (cumulative text), and Cursor through a small driver that runs `cursor-agent -p` per prompt behind the ACP subset. Each gets `versionFlags` for doctor (P17.SS3) and a sign-in hint. Every command and flag is checked against the program's current version before its entry is added.
- **Token counts (`src/token-count.ts`):** a pure function turns a program's cumulative readings into deltas `{ input, cached, cacheWrite, output }`. Input excludes cache reads (Codex reports input including them; it is subtracted). If the output total falls below the last reading, the delta is zero and the base moves to the new reading (the counter-reset guard). After a resume, teleport or fork copies a conversation in, the first reading only sets the base. The watcher appends `usage.tokens { task, session, class, model, turn, input, cached, cacheWrite, output, source }` per turn where the delta is not zero. Sources: Claude and Codex transcripts (the existing readers in `src/session-logs.ts`), Pi, ACP usage updates, and Gemini and Antigravity files (`src/ext-usage.ts`) where per-turn readings exist.
- **Reported status:** `fleetctl report` maps `working` to working, `needs-decision`, `blocked` and `paused` to blocked, and `done` and `failed` to idle, and calls herdr's pane command with the line as the message. Teardown releases the pane. `fleetctl agent ls` gains a `REPORT` column (the last `ship.report` state and its age) beside `STATE` (OSC 7501).
- **Built-in skills:** `skills/<name>/SKILL.md`, linted by `fleetctl lint skills`. `skillsLibraryDirs` in `src/skills.ts` gains the built-in folder last, so the owner's own library wins. `fleetctl install` copies them with the binary.
- **Ask tool and pending interactions (`src/ask-tool.ts`, `src/interactions.ts`):** fleetctl serves an MCP tool `ask_owner` (questions up to 4, each with 2 to 4 options, a recommendation and a multi flag; an "own words" answer is always allowed). Dispatch adds it to each Ship Class's MCP configuration through the existing `mcpServer` field. A call makes the same `ship.report` needs-decision and hold as `fleetctl report needs-decision`, waits for the answer or a timeout, and returns the chosen options and words as the tool's result; on timeout it tells the agent to go on with its own recommendation and say so. A hold gains `kind: "decision" | "permission"` (absent means decision). Permission prompts come from the ACP host, from Claude Code's permission hook (checked against its current hook list first), and from `fleetctl ask` approvals. Their answers are `allow_once`, `allow_session` or `deny`, typed back to the terminal or sent over ACP. They expire after a setting (default 30 minutes) with a deny.
- **Board hands Tasks to agents:** `fleetctl task delegate <id> [--agent <card>] [--class <c>] [--model <m>]` assigns, dispatches and adds a system note "Dispatched to <agent>". The Plans page board's card gains a Delegate button and an agent chip (live state from the terminal and the last report). Comments on the card are Task notes. A note by the owner is delivered to the Task's agent through the inbox, with receipts (P18.SS1). Agent reports and `fleetctl task note --by <agent>` show as agent comments; dispatch, accept and reject events show as system comments.
- **Fork and rewind (`src/fork.ts`):** `fleetctl fork <task> [--at <message>] [--fresh]` and `fleetctl rewind <task> --to <message> [--berth]`. Claude Code forks with its resume and fork-session options and a new session id, stopping at the chosen message; Codex through its own fork. Each option is checked against the program's current version first. ACP programs are refused with a reason (cloudroom refuses them too). The ledger records `ship.fork { from, to, at, session }` and `ship.rewind { task, to, berth, backup }`. A Berth rewind first saves `fleet/backup/<task>-<time>` and never touches main. FleetView's Chat tab gets "Fork from here" and "Rewind to here" on a message.
- **Workflows (`src/workflow-*.ts`):** a script starts with `export const meta = { name, description, phases }` and may call `agent(prompt, { label, class, model, schema, phase })`, `parallel(fns)`, `pipeline(items, ...stages)`, `phase(title)`, `log(text)` and `budget()`. Each `agent()` call becomes a Task (or a Target of the workflow's Task) in a standing "Workflows" Ship, dispatched with its Ship Class and model; its result is the agent's done report plus a JSON result file checked against `schema`. The ledger records `workflow.run { id, name, source_hash, args, status }` and `workflow.call { run, index, key, task, status, result }`. The call key chains the previous key, the prompt, class, model and schema, so a rerun reuses calls whose key matches, up to the first that does not. `budget()` gives calls made, calls running, the call cap and dollars spent against the run's shield. Commands: `fleetctl workflow run <file> [--args <json>] [--budget <usd>]`, `workflow resume|ls|show|stop`. A loop may name a workflow as its template.
- **Code helpers (`src/git-json.ts`, `src/fs-json.ts`):** `fleetctl git status|files|diff|show|log --task <id> [--file <path>] --json` and `fleetctl fs tree|read|stat --task <id> [--path <p>] --json`, read-only, on any Sector through `--fleet`. `berthDiff` gives each file a `loadMode`: `auto` (500 changed lines or fewer), `on_demand`, `too_large` (over 20,000) or `binary`; patches come inline only when there are 10 files or fewer. Owner edits (D5): `fleetctl fs write` and `fleetctl git commit --task <id>`, refused unless the caller is the owner's FleetView session, refused on main and on public repos, through the Berth's commit hook (no co-author, no trailers where the charter says so). The ledger records `git.owner_commit`.
- **Terminal bridge (`src/term-bridge.ts`):** `fleetctl term serve` runs a WebSocket server on localhost with a token. Frames are a kind byte, a 4-byte length and data: to the viewer OUTPUT, EXIT, HELLO (offset, folder, shell) and PING; from it INPUT, RESIZE and PING. Up to 1 MiB of output is replayed on reconnect. Behind it, herdr-core keeps the terminal (`read`, `send`, `keys` in `src/herdr/terminal.ts`); a shell made by `fleetctl term open <task> [--shell]` is created with `keep: true` so it survives a core restart. A look-only mode never resizes.
- **Automatic commit and repo sync (`src/autocommit.ts`, `src/repo-sync.ts`):** the watcher, after a Commander has been idle with uncommitted work for `autocommit_after_minutes`, commits it as `WIP: <task> autocommit` through the Berth's commit hook and pushes the Task branch. The ledger records `berth.autocommit { task, files, sha }`. It never commits on main, never in a public repo, and never while the agent is working. If the commit fails, today's nudge is sent instead. `[[repo_sync]]` entries in the ops settings (`repo`, `branch`) are committed on a sync branch and landed through the land queue and merge guard (`fleetctl reposync add|ls|rm|run`), recorded as `reposync.run`.

## Migration

Each overlap below says what moves, what is kept, what is retired, and how old records are carried over. Every carry-over pass can be run again and changes nothing the second time. Nothing is deleted.

### #6 ACP programs ← the Ship Class adapters (`src/adapters.ts`, `launch-route.ts`, `fleet-versions.ts`, `native-session.ts`, `session-preflight.ts`)

- **Moves:** nothing moves out of the existing Ship Classes. The seven new programs are new `SHIP_CLASSES` entries with an `acp` entry.
- **Kept:** every existing entry and field (`program`, `args`, `modelFlag`, `routing`, `resume`, `versionFlags`, `skillsDir`, `mcpServer`). OpenCode and Antigravity keep running as programs with their own screens; moving them to ACP is not part of this plan.
- **Retired:** nothing.
- **Old records:** `ship.session` keeps its shape `{ task, class, session, berth, sector, model }`; for an ACP class `session` is the ACP session id. Doctor's version table (`fleetctl doctor --fleet all`) gains a row per installed ACP program; programs not installed are listed as "not installed", not as drift.

### #10 Token counts ← Spend page, usage reads and plan detail (`src/session-logs.ts`, `usage.ts`, `ext-usage.ts`, `spend.ts`, `spend-panel.ts`, `spend-history.ts`, `item-detail.ts`; FleetView `spendview.js`, `dashboard.js` tokens panel, `planmodel.js` "Tokens spent")

- **Moves:** the token numbers per Task. Today the plan detail's `tokens`, `tokens_input`, `tokens_output`, `tokens_cache_read` and `tokens_cache_write` are read from transcripts each time; they will be read from `usage.tokens` records first, with `detail_sources` set to `ledger:usage.tokens`, and from transcripts only for a Task with no records. The Spend page's "Claude and Codex log usage" section becomes "Tokens by Task", fed by `usage.tokens` for every program.
- **Kept:** `fleetctl usage` and its flags and JSON fields (`input`, `output`, `cacheRead`, `cacheWrite`, `tokens`, `costUsd`); the transcript readers in `session-logs.ts` (they become one source of readings); `usage-cache.json` (the readers' byte offsets); OmniRoute spend (`fleetctl spend`, its dimensions spacedock, ship, rank and task, and shields) as the source of dollars; the dashboard's per-day tokens panel, now fed by the new records.
- **Retired:** the Codex reader's "skip a repeat when the total is unchanged" rule, replaced by the counter-reset guard. The separate "log usage" block on the Spend page (its numbers live on in "Tokens by Task").
- **Old records:** `fleetctl usage backfill` walks every `ship.session` record, reads that session's transcript once from its start, and writes `usage.tokens` records marked `source: "backfill"`. It skips any session that already has records, so it can run again. Sessions with no `ship.session` record (agents started outside FleetCommand) stay counted by the transcript reader as today. `HISTORY_CACHE_VERSION` in `spend-history.ts` rises so the 7-day cache rebuilds from the new records. A check compares, for each backfilled Task, the new total with what `plan detail` showed before, and lists any difference.

### #25 Reported status ← OSC 7501, `fleetctl report` and `fleetctl agent ls` (`src/report.ts`, `agent-cli.ts`, `screen-terminals.ts`; FleetView dashboard and agents view)

- **Moves:** nothing moves. The reported state is a second signal beside the program's own.
- **Kept:** OSC 7501 as the source of `STATE` in `agent ls`, of `AgentTerminal.state`, and of the stale check; `ship.report` records as they are.
- **Retired:** nothing.
- **Old records:** the new `REPORT` column and the pane message are read from the latest `ship.report` for the Task already in the ledger, so they show at once for agents running when this lands.

### #31 Built-in skills ← skills copied at dispatch (`src/skills.ts`, `skills-lint.ts`, `dispatch.ts`, roster cards; P18.SS4)

- **Moves:** nothing moves. The built-in folder is added as the last place `skillsLibraryDirs` looks.
- **Kept:** the Task field `skills` (`plan add|set --skills`), agent cards' `skills`, the `missing_skill` dispatch refusal, the per-Ship-Class skill folders, and the shipped `ahoy`, `bearings` and `stow`.
- **Retired:** nothing.
- **Old records:** none to convert. A Task that already names a skill the owner's library holds keeps getting his copy.

### #17 Questions and prompts ← held decisions, approvals and the Decisions page (`src/hold.ts`, `decision-files.ts`, `decision-options.ts`, `reported-decisions.ts`, `approvals.ts`, `answer-wakes.ts`; FleetView `decisions.js`)

- **Moves:** pending `fleetctl ask` approvals (`approval.ask` records with status pending) move onto the Decisions page as holds of kind `permission`. Permission prompts on terminal screens become pending items there too.
- **Kept:** `fleetctl report needs-decision`, `fleetctl hold`, `fleetctl answer`, decision files in `.fleet-decisions/`, the Decisions page's rows and fields, answer wakes. `fleetctl approve`, `reject` and `wait-approval` keep working; they answer the matching hold.
- **Retired:** the separate approval store as a place to look. `approval.ask` and `approval.decide` records stay in the ledger and keep being written, so old readers still work.
- **Old records:** a pass in `fleetctl hold sync` makes a hold for each pending `approval.ask` without one (source `approval:<id>`), and answers it at once when an `approval.decide` already exists. Decision files without a `kind` field read as `decision`; no file is rewritten. Answered approvals stay in the ledger only.

### #16 The board hands Tasks to agents ← the Plans page, the tactical board and the Task verbs (`planview.js`, `planmodel.js`, `boardview.js`, `taskpanel.js`, `tactical-board.ts`, `plan-store.ts` notes, `fleetctl task assign|note|handoff|accept|reject`)

- **Moves:** the Plans page board becomes the place to hand out work and talk to the agent. Task notes become the card's comments.
- **Kept:** `plan.json` as the one store (no SQLite); the board's six status columns and card fields (title, priority chip, "after X"); the tactical board of Targets (`boardview.js`, `fleetctl board`) unchanged; `assignee`, `notes`, `accepted`; every `task` verb; line comments from the Changes tab (already notes).
- **Retired:** nothing. "Handoff" stays for giving a Task to another agent without its conversation.
- **Old records:** existing notes show as comments in place, with their kind taken from `by`: the owner's words as owner comments, agent names as agent comments, fleetctl itself as system comments. No note is rewritten. Past dispatches, accepts and rejects already in the ledger show as system comments on the card.

### #12 Fork and rewind ← resume, teleport and handoff (`src/resume.ts`, `native-session.ts`, `session-preflight.ts`, `teleport.ts`, `teleport-paths.ts`, `plan-command.ts` handoff; FleetView Chat tab)

- **Moves:** nothing moves. Fork and rewind reuse the recorded native session (`ship.session`), the preflight, and teleport's path rewriting.
- **Kept:** `fleetctl resume`, `recover --resume`, `teleport`, `task handoff`, and their ledger kinds.
- **Retired:** nothing.
- **Old records:** any Task with a `ship.session` record and a preflight of `ready` can be forked, including Tasks that ran before this lands.

### #14 Workflows ← the plan, Ships, Fighters, loops and shields (`plan-store.ts`, `dispatch.ts`, `ship.ts`, `fighter.ts`, `loops.ts`, `shield.ts`, `auto-unblock.ts`)

- **Moves:** nothing moves out. A workflow writes into the plan (D3) and uses the existing dispatch, caps, shields and landing.
- **Kept:** every plan level, `--after`, Ships and their bridge logs, Fighters, loops (`[[loops]]` entries keep working; a loop may now name a workflow), shields and their `budget.exceeded` records.
- **Retired:** nothing.
- **Old records:** none. Hand-made multi-agent plans stay as they are.

### #23 Code views ← the Changes tab and Berth diff (`src/berth-diff.ts`, `git-run.ts`, `git-refs.ts`, `git-disk.ts`; FleetView `review.js`; `fleetctl berth diff`, `hp worktree diff`)

- **Moves:** `berthDiff` becomes a caller of the new git module. The Changes tab's diff moves to tiered loading, and gains a file tree and file view.
- **Kept:** `fleetctl berth diff` and its JSON fields (`branch`, `target`, `ahead`, `behind`, `dirty`, `files[].path|status|additions|deletions|truncated|diff`); `truncated` is still set, so older FleetView copies keep working; the scope switch ("All changes" / "Last turn"); line comments; MR review.
- **Retired:** the fixed 2,000-line cut-off as the only limit, replaced by the tiers.
- **Old records:** none stored; diffs are read live.

### #24 Live terminals ← herdr-core terminals and FleetView's terminal peek (`src/herdr/terminal.ts`, `screen-terminals.ts`, `signin.ts`; FleetView `termpeek.js`, the Task panel's Terminal tab)

- **Moves:** FleetView's peek at another machine's terminal moves from polling a screen copy every second (`hc read`) to the bridge, in look-only mode.
- **Kept:** herdr-core as the holder of every terminal; terminal labels; `agentTerminals()`; sign-in typing through `hc attach`; a window's own live pane view; the rule that a peek never resizes (P1.SS2.SH1.T17).
- **Retired:** the one-second polling loop in `termpeek.js`.
- **Old records:** none stored. Shell terminals made by `term open` carry a `fleet.role=shell` label and are left out of agent lists, as plain shells are today.

### #29 Automatic commit and repo sync ← the watcher's branch push and commit nudge, and the lander (`src/berth-push.ts`, `berth-commit-hook.ts`, `land.ts`, `land-push.ts`, `merge-guard.ts`)

- **Moves:** the 30-minute "commit your work" nudge (`commitNudge`, `UNCOMMITTED_WARN_MS`) becomes the automatic commit; the nudge stays only as the fallback when the commit fails.
- **Kept:** the push of every moved `fleet/cmd/*` branch every 5 minutes and on each report; the public-repo refusal; the commit hook (no co-author, no trailers where set); the land queue and merge guard as the only way to main.
- **Retired:** the nudge as the first response to uncommitted work.
- **Old records:** today's pushes write no ledger record; from now on pushes write `berth.push` and commits `berth.autocommit`. There is nothing older to carry over.

## Testing Decisions

- As in part 1: a good test drives `fleetctl` through its CLI entry point in a temporary fleet home with a fake herdr core, and asserts what the owner sees (output, ledger records, decision files, wake files). The test preload already fails any test that touches the real fleet home.
- New fakes: an ACP program in each flavour (normal, empty turn, cumulative text, gateway) that records what it was sent; a token-reading feed with a reset in the middle; a Claude Code stand-in that records its fork arguments; a WebSocket viewer for the bridge.
- Every carry-over pass is tested twice in a row: the second run changes nothing. Each is also run once against a copy of a real fleet home (never the live one) and its before-and-after numbers recorded.
- Each feature has a real-machine proof item: Mac first, then the PC and the ROG where it ships. Proofs use a throwaway fleet home and open no windows on the owner's screens. ACP program proofs run only for programs he has installed and signed in to (D1).
- `bun run check` passes before any Task is reported done.

## Out of Scope

- Building any feature in this Task (P10.SS1.SH1.T156).
- #34 paid-cloud pieces and #35 the Electron app and plugin SDK (owner, 19 Dec).
- Moving OpenCode or Antigravity onto ACP.
- Buying any account or plan for an agent program (a purchase needs his own go).
- Anything on cloudroom's service (ADR 0005).

## Further Notes

- **The plan:** three Planets after P19 (P20, P21, P22), with 11 Space Stations, 11 Ships, 27 Tasks and 77 Targets. Ticket files are `issues-remaining/01-…` to `issues-remaining/27-…`, in plan order. Each carries its try-it steps and its migration steps. Every one of the eleven features maps to Tasks:

  | # | Feature | Space Station | Tasks (ticket) |
  | --- | --- | --- | --- |
  | 6 | ACP host and seven programs | P20.SS1 | P20.SS1.SH1.T1 ACP host (01), T2 resume, sleep and teleport (02), T3 seven entries (03), T4 real proofs (04) |
  | 10 | Token counts | P20.SS2 | P20.SS2.SH1.T1 counter, records, backfill (05), T2 Spend page and plan detail (06), T3 ACP counts (07) |
  | 25 | Reported status | P20.SS3 | P20.SS3.SH1.T1 report to herdr's pane, agent ls column (08), T2 FleetView (09) |
  | 31 | Built-in skills | P20.SS4 | P20.SS4.SH1.T1 write and ship (10), T2 FleetView and proofs (11) |
  | 17 | Questions and prompts | P21.SS1 | P21.SS1.SH1.T1 ask tool (12), T2 pending prompts and approvals (13) |
  | 16 | Board hands Tasks to agents | P21.SS2 | P21.SS2.SH1.T1 delegate (14), T2 card comments (15) |
  | 12 | Fork and rewind | P21.SS3 | P21.SS3.SH1.T1 fork (16), T2 rewind (17) |
  | 14 | Workflows | P21.SS4 | P21.SS4.SH1.T1 sandbox (18), T2 plan-backed runs (19), T3 FleetView (20) |
  | 23 | Code views and JSON helpers | P22.SS1 | P22.SS1.SH1.T1 git and fs JSON, tiers (21), T2 Changes tab (22), T3 owner edit and commit (23) |
  | 24 | Live terminals | P22.SS2 | P22.SS2.SH1.T1 terminal bridge (24), T2 FleetView terminals and peek (25) |
  | 29 | Autocommit and repo sync | P22.SS3 | P22.SS3.SH1.T1 autocommit (26), T2 repo sync (27) |

  Nine Targets were blocked until their decision was answered. They were released once D2 to D7 came in. Only P20.SS1.SH1.T4.TG1 and TG2 stay blocked: the real-program proofs wait on the owner installing and signing in to each ACP program he wants (D1). Nothing is bought.
- **Owner's priorities (19 Dec 02:14 CST, 1 = first)**, set on every Task:

  | Owner's rank | Features | Plan priority |
  | --- | --- | --- |
  | 1 | #6 more agent programs; #31 built-in skills | urgent |
  | 2 | #14 workflows; #29 autocommit and repo sync | high |
  | 3 | #12 fork and rewind; #17 questions and prompts | normal |
  | not given | #10 token counts; #16 board; #24 terminals; #25 reported status | low |
  | 10 | #23 code views | low, dispatched last |

  Blocking work takes the priority of the work that waits on it. So the token counter (P20.SS2.SH1.T1, from #10) is normal, because fork (#12, rank 3) needs it to mark a copied conversation. The rest of #10 stays low.

- **Dispatch order:**
  1. P20.SS1 (ACP host, then resume and the seven entries, then proofs) and P20.SS4 (built-in skills).
  2. P21.SS4 (workflows) and P22.SS3 (autocommit, then repo sync).
  3. P20.SS2.SH1.T1 (token counter), then P21.SS3 (fork, then rewind) and P21.SS1 (ask tool, then prompts, which also needs the ACP host).
  4. The unranked: the rest of P20.SS2, then P20.SS3, P21.SS2 and P22.SS2.
  5. Last: P22.SS1 (code views).

  Tasks with no blockers can start at once within the caps.

- **Dependencies changed for the priorities:** workflows (rank 2) first waited on the token counter (#10) and the ask tool (#17, rank 3). Neither is needed:
  - A workflow's budget counts calls and shield dollars, not tokens.
  - Its agents are ordinary plan Tasks, which can already ask through `fleetctl report needs-decision`, and get the ask tool once #17 lands.

  So P21.SS4.SH1.T2 now waits only on the sandbox (P21.SS4.SH1.T1). The remaining links across features are true:
  - the ACP prompts wait on the ACP host;
  - fork waits on the token counter;
  - ACP token counts wait on ACP resume and the counter.
- **Machines, Ship Classes and models** are named on every work item, by the same rule as part 1: Mac first, then the PC (at most 5 workers), then the ROG; Opus or Gemini Carbon for design and hard parts, Sonnet or Gemini Neon for ordinary features with clear tests, Haiku or Gemini Hydrogen for mechanical work and docs; never more than 10 Claude Code and 5 Antigravity agents at once.
- **Generated, not hand-written:** `tickets-remaining.json` in this folder is the source:

  `bun .scratch/cloudroom-integration/make-tickets.ts --tickets tickets-remaining.json --root <repo> --mac <sector> --pc <sector> --rog <sector>`

  It writes `issues-remaining/` and records plan ids in `plan-ids-remaining.json`. Never run the generator on `tickets.json` again: part 1's ticket files carry acceptance ticks added after they were made, and a rerun would clear them.
- **Waits on the owner:** only installing and signing in to the ACP programs he wants, for their real proofs. Everything else is ready to dispatch in plan order, blocking work first.
