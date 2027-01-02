# FleetView data model (rebuild, stage 1)

This is the data model for FleetView: every page and part of the window, the values each one shows, the entities that hold them, how they relate, and what changes them. It is stage 1 of the rebuild (task P30.SS1.SH1.T11). No page changes with it. Stage 2 makes every view read only from a local copy of this model; stage 3 moves only the changed fields between machines.

The pages were read from `mods/fleet-view` on 23 December 2026. `test/data-model.test.ts` fails when a page has no section here, a value row names a field that no entity defines, or an entity has no change events.

## How to use it

1. Pick a page under [Pages](#pages).
2. Each row is one value the page shows. The second column names the entity and field that hold it.
3. Look the entity up under [Entities](#entities) for its type, key, relations and change events.

## Rules of the model

- One fact, one field. A page never holds its own copy of a fact; counts, sorts and "3 minutes ago" are worked out from fields when the page draws.
- A key is `<machine>.<spacedock>.<id>`. A machine-wide thing has `_` for its spacedock. A thing that belongs to one window only has the key `local.<name>` and never leaves that machine.
- A field that is not known yet is absent. It is never stored as 0 or an empty list, so a page can tell "none" from "not read".
- Every stored entity carries `asOf`, the time its source was last read (see `SyncState`).
- A change event names one entity, one key, and only the fields that changed: `{ "type": "task.put", "key": "mac.FleetCommand.P30.SS1.SH1.T11", "set": { "status": "review" } }`. `.removed` carries the key alone.
- The `Source:` line says where the value comes from today. "Not stored today" means no record or store value holds it; stage 3 has to add one.

## Entity map

```mermaid
erDiagram
  Machine ||--o{ Project : holds
  Machine ||--|| MachineStats : reports
  Machine ||--o{ Terminal : runs
  Machine ||--o{ Service : hosts
  Machine ||--|| MachineLimit : "is limited by"
  Project ||--o{ Task : plans
  Project ||--o{ Agent : has
  Project ||--o{ Bug : has
  Project ||--o{ Berth : has
  Project ||--o{ Ship : launches
  Project ||--o{ LogEntry : logs
  Task ||--o| Hold : "waits on"
  Task ||--o{ Task : "comes after"
  Task ||--o{ TaskNote : has
  Task ||--o{ Link : has
  Task ||--o| PullRequest : "lands by"
  Task ||--o| Berth : "is built in"
  Agent ||--o| Terminal : "runs in"
  Agent ||--o{ ActivityStep : does
  Agent }o--|| Task : works
  Assimilation ||--o{ Species : scans
  Assimilation ||--o{ GrillingRound : asks
  Assimilation ||--o{ Ticket : drafts
  Secret ||--o{ SecretUse : "is used in"
  Ship ||--o| Shield : "is capped by"
```

## Entities

### Entity: Machine

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Fleet name of the machine |
| `label` | string | Name shown to the owner |
| `host` | string | Host or Tailscale address |
| `user` | string | Login user |
| `port` | number | SSH port |
| `os` | string | Operating system |
| `desc` | string | Description line |
| `here` | boolean | This window runs on it |
| `hosted` | boolean | A container or a machine reached through another one |
| `via` | string | Machine it is reached through |
| `state` | string | connected, unreachable, here or unknown |
| `reason` | string | Why it is unreachable |
| `degraded` | string | Why it is marked Degraded, when it is |
| `sudo` | boolean | Its user may use sudo |
| `version` | string | fleetctl version it runs |
| `watcher` | object | Watcher state and how far behind its feed is |

Key: `<machine>._.machine`
Relations: has one `MachineStats` and `MachineLimit`; many `Project`, `Terminal`, `Service`; `Agent.machine` points here.
Change events: `machine.put`, `machine.removed` (machine added or removed, watcher pass, route change).
Source: watcher pass, `sector here`, `sector ls`, `machine ls`; live-store bucket `fleet`.

### Entity: MachineStats

| Field | Type | Meaning |
| --- | --- | --- |
| `ok` | boolean | The last read worked |
| `err` | string | Why it did not |
| `cpu` | number | CPU used, percent |
| `cores` | number | CPU cores |
| `cpuHistory` | number[] | Recent CPU values |
| `ram` | number | Memory used, percent |
| `memUsed` | number | Memory used, bytes |
| `memTotal` | number | Memory in all, bytes |
| `disk` | number | Disk used, percent |
| `diskUsed` | number | Disk used, bytes |
| `diskTotal` | number | Disk in all, bytes |
| `rx` | number | Network in, bytes a second |
| `tx` | number | Network out, bytes a second |
| `uptime` | number | Seconds up |
| `os` | string | OS as the machine reports it |
| `loginOk` | boolean | Key-based login works |

Key: `<machine>._.stats`
Relations: belongs to one `Machine`.
Change events: `machinestats.put` (every watcher pass or 15 s stats read; only changed numbers).
Source: watcher stats and SSH stats reads; the `fleet` bucket carries the watcher's part. The history is held in the window.

### Entity: MachineLock

| Field | Type | Meaning |
| --- | --- | --- |
| `vm` | string | Machine locked |
| `owner` | string | Who holds the lock |
| `project` | string | Project it is held for |
| `reason` | string | Why |
| `expires` | time | When it ends |

Key: `<machine>._.lock`
Relations: belongs to one `Machine`.
Change events: `machinelock.put`, `machinelock.removed`.
Source: `locks.json` in the fleet home. Not stored in the live store today.

### Entity: MachineLimit

| Field | Type | Meaning |
| --- | --- | --- |
| `spawnOrder` | string[] | Machines in the order they are filled |
| `minCloud` | number | Fewest cloud agents kept running |
| `minLocal` | number | Fewest local agents kept running |
| `minFreeGb` | number | Free-memory floor |
| `localAllowed` | boolean | Local agents may run |
| `degraded` | string | Degraded note set by the owner |
| `running` | number | Agents running there now |

Key: `<machine>._.limit`
Relations: belongs to one `Machine`.
Change events: `machinelimit.put` (the owner saves; an override starts or ends).
Source: the charter's `[[director.machines]]`, read by fleetctl. Not stored in the live store today.

### Entity: FleetLimit

| Field | Type | Meaning |
| --- | --- | --- |
| `cls` | string | Program the cap is for |
| `model` | string | Model the cap is for |
| `cap` | number | Most agents at once |
| `running` | number | Agents running now |
| `mainComputer` | string | The owner's own machine, which gets nothing new |
| `overrides` | object[] | Caps or limits changed for a time, with their end time |

Key: `_._.limit.<cls>.<model>`
Relations: counts `Agent` across every `Machine`.
Change events: `fleetlimit.put`, `fleetlimit.removed`.
Source: the charter and plan counts, read by fleetctl. Not stored in the live store today.

### Entity: UsageLimit

| Field | Type | Meaning |
| --- | --- | --- |
| `provider` | string | claude or codex |
| `ok` | boolean | The read worked |
| `err` | string | Why it did not, or that a login is needed |
| `window` | string | 5h, week or month |
| `used` | number | Percent used in that window |
| `resetsAt` | time | When the window starts again |

Key: `<machine>._.limit-<provider>`
Relations: belongs to the signed-in account on one `Machine`.
Change events: `usagelimit.put` (read every 3 minutes, or on Refresh).
Source: each provider's own usage read by the sidebar. Not stored today; held in the window.

### Entity: Project

| Field | Type | Meaning |
| --- | --- | --- |
| `slug` | string | Window id, `<fleet>:<name>` |
| `name` | string | Spacedock name |
| `label` | string | Name shown when two share a name |
| `fleet` | string | Machine that holds it |
| `path` | string | Folder |
| `remote` | string | Git remote |
| `desc` | string | Description |
| `status` | string | active or paused |
| `color` | string | Tile colour |
| `kind` | string | engine, firstmate, Herdr space or loose |
| `missing` | boolean | The folder is gone |
| `error` | string | Why it or its plan could not be read |
| `planAt` | time | When the plan was last written |
| `planTitle` | string | The plan's name |
| `levelNames` | object | The plan's words for epic, feature, sprint, task, item |
| `machines` | string[] | Machines attached to it |
| `strays` | string[] | Duplicate clones of it |
| `unsynced` | number | Answers not yet on origin |
| `routes` | object | Each machine reachable or not, with the cause |
| `activityDays` | object | Records per day per kind, 31 days |

Key: `<machine>.<spacedock>.listing` (with `.dock` and `.activity`)
Relations: belongs to one `Machine`; has many `Task`, `Agent`, `Bug`, `Berth`, `Ship`, `LogEntry`.
Change events: `project.put`, `project.removed` (commission, edit, delete, watcher pass).
Source: `spacedock list`, `screen snapshot`, plan file; live-store bucket `spacedocks`.

### Entity: Berth

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task it was made for |
| `branch` | string | Git branch |
| `path` | string | Folder |
| `machine` | string | Machine it is on |
| `state` | string | in-use, free or removed |
| `head` | string | Last commit |
| `merged` | time | When its branch was merged |
| `mergeSha` | string | The merge commit |
| `changedFiles` | object[] | Files changed, with their diffs |

Key: `<machine>.<spacedock>.berth.<task>`
Relations: belongs to one `Task` and one `Project`.
Change events: `berth.put`, `berth.removed` (dispatch, autocommit, push, merge, teardown).
Source: `berth list`, `berth.*` and `ship.merge` records. Diffs are read on demand and not stored.

### Entity: Task

A plan item at any level. An epic, feature, sprint, task and work item differ by `level`.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Plan id |
| `ref` | number | Short number |
| `level` | string | epic, feature, sprint, task or item |
| `parent` | string | Item above it |
| `epic` | string | Epic it falls under |
| `title` | string | Title |
| `desc` | string | Description |
| `status` | string | backlog, todo, doing, review, blocked or done |
| `priority` | string | urgent, high, normal or low |
| `agent` | string | Agent or lead on it |
| `machine` | string | Machine it is on |
| `progress` | number | Percent done |
| `after` | string[] | Items it waits for |
| `blockedReason` | string | Why it is blocked |
| `created` | time | Created |
| `started` | time | Started |
| `completed` | time | Completed |
| `accepted` | object | The owner's or First Mate's words and time |
| `skills` | string[] | Skills it asks for |
| `skillSources` | object | Where each skill comes from |
| `plan` | string | Epic plan state: pending, revise or approved |
| `evidence` | string | Checks run on it |
| `evidenceBy` | string | Who ran them |
| `evidenceAt` | time | When |
| `detail` | object | Extra fields shown in the Plan detail tab |
| `findings` | string | Findings text |
| `history` | object[] | Past status changes |
| `ready` | boolean | Everything it needs is done |
| `gate` | object | Sprint gate checks |
| `drift` | object | Sprint branch behind or in conflict |
| `leaseBy` | string | Who reserved it |

Key: `<machine>.<spacedock>.<id>`
Relations: belongs to one `Project`; `parent` and `after` point to other `Task`; has one `Hold`, many `TaskNote` and `Link`, one `Berth`; worked by `Agent`.
Change events: `task.put`, `task.removed` (plan written, `task.*` commands).
Source: `.fleet/ledger/plan.json`; live-store bucket `tasks`.

### Entity: TaskNote

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task it is on |
| `ts` | time | When |
| `by` | string | Who wrote it |
| `text` | string | The note |

Key: `<machine>.<spacedock>.<task>.note.<ts>`
Relations: belongs to one `Task`.
Change events: `tasknote.put` (note added).
Source: `notes` in the plan item.

### Entity: Link

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task it is on |
| `url` | string | Address |
| `kind` | string | commit, mr or pr |
| `title` | string | Title |
| `by` | string | Who added it |
| `ts` | time | When |

Key: `<machine>.<spacedock>.<task>.link.<n>`
Relations: belongs to one `Task`.
Change events: `link.put`, `link.removed`.
Source: `pr` and `links` of the plan item.

### Entity: Hold

A decision or permission the owner is asked for.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Hold id |
| `kind` | string | decision or permission |
| `task` | string | Task it gates |
| `taskTitle` | string | That Task's title |
| `prompt` | string | The question |
| `options` | object[] | Choices, each with its reason |
| `multi` | boolean | More than one may be chosen |
| `recommendation` | string | Recommended choice |
| `reasons` | string | Why it is asked |
| `origin` | string | Who asked |
| `state` | string | open, deferred or answered |
| `until` | time | Deferred until |
| `expires` | time | Permission ends |
| `answer` | object | Chosen options, words, who and when |
| `publish` | object | Publishing the answer: state, line, time |
| `synced` | boolean | The answer is on origin |

Key: `<machine>.<spacedock>.<hold id>`
Relations: gates one `Task`; may have one `SuggestedOptions`.
Change events: `hold.put` (asked, deferred, answered, published), `hold.removed`.
Source: plan `hold`, `hold list`, bearings; live-store bucket `decisions`.

### Entity: SuggestedOptions

| Field | Type | Meaning |
| --- | --- | --- |
| `hold` | string | Hold or Task they are for |
| `options` | object[] | Options with reasons and the recommended one |
| `fallback` | boolean | Plain stand-in options, not written by a model |

Key: `<machine>.<spacedock>.suggest.<id>`
Relations: belongs to one `Hold` or blocked `Task`.
Change events: `suggestedoptions.put`, `suggestedoptions.removed` (suggestion made, hold answered).
Source: `decision-suggestions.json`; bucket `decisions`.

### Entity: Approval

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Record id |
| `from` | string | Who asks |
| `to` | string | Who is asked |
| `prompt` | string | What is asked |
| `task` | string | Task |
| `cmd` | string | Command to be run |
| `status` | string | pending, approved or rejected |
| `answer` | object | Decision, who, words, time |
| `ts` | time | Asked at |

Key: `<machine>.<spacedock>.approval-<id>`
Relations: may gate one `Task`.
Change events: `approval.put` (`approval.ask`, `approval.decide`).
Source: ledger; bucket `decisions`.

### Entity: Agent

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Agent name |
| `address` | string | Terminal address |
| `rank` | string | First Mate, Captain, Commander or Fighter |
| `role` | string | Role line |
| `class` | string | Program: claude-code, codex, antigravity, opencode or another |
| `model` | string | Model |
| `route` | string | Model route |
| `task` | string | Task it was dispatched on |
| `ship` | string | Ship it belongs to |
| `officer` | string | Lieutenant it answers to |
| `machine` | string | Machine it runs on |
| `machines` | string[] | Machines it may use; none means all of the project's |
| `sudo` | string[] | Machines where it may use sudo |
| `risk` | string | Risk level |
| `lead` | boolean | Team lead |
| `autorestart` | boolean | Start again when it stops with work open |
| `outside` | boolean | Launched outside FleetCommand |
| `status` | string | working, blocked, done, idle, starting, asleep, stopped or gone |
| `state` | string | Last report state |
| `line` | string | Last report line |
| `reportAt` | time | Last report time |
| `doing` | string | What its terminal shows it doing |
| `lastActive` | time | Last seen doing anything |
| `dispatchedAt` | time | Dispatched |
| `asleepSince` | time | Asleep since |
| `goneAt` | time | Torn down at |
| `quotaHeld` | object | Held for a usage limit, with reset time |
| `tokensToday` | number | Tokens today |
| `tokens7d` | number | Tokens in 7 days |
| `tokensTotal` | number | Tokens in all |
| `startRequest` | object | Start asked of firstmate: state, time, reason |
| `supervisorAction` | object | Watcher's last action: detail and time |

Key: `<machine>.<spacedock>.<task id or agent name>`
Relations: belongs to one `Project` (or none when loose) and one `Machine`; works one `Task`; runs in one `Terminal`; does many `ActivityStep`.
Change events: `agent.put` (`ship.*`, `quota.*`, watcher terminal pass, `agent set`), `agent.removed` (past-ships time over).
Source: `agent list`, `status`, `terminals()`, ledger; bucket `agents`.

### Entity: Terminal

| Field | Type | Meaning |
| --- | --- | --- |
| `address` | string | Address |
| `name` | string | Name |
| `app` | string | Program in it |
| `status` | string | Live status |
| `folder` | string | Working folder |
| `space` | string | Herdr space |
| `tab` | string | Tab name |
| `machine` | string | Machine |
| `message` | string | Its latest status message |
| `screen` | string | Screen text while it is being looked at |
| `exited` | boolean | It has ended |

Key: `<machine>._.terminal.<address>`
Relations: runs on one `Machine`; holds at most one `Agent`.
Change events: `terminal.put`, `terminal.removed`.
Source: the terminal core. `screen` is a live stream and is never synced.

### Entity: ActivityStep

One step of an agent's work; steps close together make a run.

| Field | Type | Meaning |
| --- | --- | --- |
| `agent` | string | Agent |
| `kind` | string | tool, edit, message, error and so on |
| `label` | string | What was done |
| `task` | string | Task |
| `session` | string | Session it came from |
| `result` | string | run, ok or fail |
| `ts` | time | When |
| `durationMs` | number | How long |

Key: `<machine>.<spacedock>.step.<session>.<ts>`
Relations: belongs to one `Agent`; may name one `Task`.
Change events: `activitystep.put` (new lines in a session log).
Source: session logs read by the window. Not stored today.

### Entity: LogEntry

One line of the chat and the Ship's Log.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Record id |
| `ts` | time | When |
| `kind` | string | message, report, order, approval, nudge and so on |
| `from` | string | Sender |
| `to` | string | Receiver |
| `state` | string | Report state |
| `task` | string | Task |
| `thread` | string | Reply thread |
| `text` | string | The words |
| `rule` | string | Watcher rule that wrote it |
| `sent` | string | Text the watcher sent |
| `source` | string | owner, agent or watcher |
| `handled` | boolean | An order was acknowledged |
| `files` | object[] | Attachments: name, path, size, picture or not |

Key: `log.<machine>.<spacedock>.<record id>`
Relations: belongs to one `Project`; names `Agent` and `Task`.
Change events: `logentry.put` (`message.*`, `ship.report`, `supervisor.*`, `inbox.*`, `approval.*`, `vice.finding`). Entries never change except `handled`.
Source: ledger and saved chat files; stream `log`.

### Entity: InboxItem

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Item id |
| `kind` | string | ask, approval, msg, report or task |
| `ref` | string | The record or Task behind it |
| `done` | boolean | The owner is finished with it |
| `snoozeUntil` | time | Hidden until |
| `notify` | boolean | Notifications on |

Key: `_._.inbox.<id>`
Relations: points to one `LogEntry`, `Approval` or `Task`, whose fields give its text, sender and time.
Change events: `inboxitem.put` (done, snoozed), `inboxitem.removed`.
Source: the Mailbox state file in the fleet home; the items are worked out from the records.

### Entity: OwnerInput

Words or answers the owner gave that may not have arrived.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Input id |
| `kind` | string | chat, decision, inbox reply and so on |
| `where` | string | Project or folder |
| `to` | string | Receiver |
| `task` | string | Task |
| `text` | string | The words |
| `files` | string[] | Attached files |
| `at` | time | When typed |
| `status` | string | waiting, sent or failed |
| `error` | string | Why it was not sent |
| `draft` | string | Unsent text in a box |

Key: `_._.input.<id>`
Relations: becomes one `LogEntry`, `Hold` answer or `Approval` answer.
Change events: `ownerinput.put` (typed, sent, failed). Never removed (the owner's rule: every input is kept).
Source: the owner-input copies kept by the window, the ledger and the second machine.

### Entity: LandingItem

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task waiting to land |
| `queuedAt` | time | Queued |
| `waitedMs` | number | How long it has waited |
| `step` | string | Last step |
| `stuck` | boolean | Stuck |
| `line` | string | One-line state |

Key: `<machine>.<spacedock>.dock` (one entry per Task)
Relations: belongs to one `Task` and `Project`.
Change events: `landingitem.put`, `landingitem.removed` (`land.*`, `ship.merge`).
Source: ledger; bucket `spacedocks`.

### Entity: Ship

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Sprint id |
| `launched` | boolean | Launched |
| `branch` | string | Branch |
| `shipClass` | string | Ship Class |
| `officer` | string | Commanding officer |
| `commanders` | string[] | Commanders at work |
| `mergedTasks` | string[] | Tasks merged |
| `landing` | string | in-flight, waiting-for-landing or landed |
| `verification` | object | Each machine's check mark for its head |

Key: `<machine>.<spacedock>.ship.<sprint id>`
Relations: is one `Task` of level sprint; has many `Agent`; may have one `Shield`.
Change events: `ship.put`, `ship.removed`.
Source: `ship list`; bucket `spacedocks`.

### Entity: BoardSummary

| Field | Type | Meaning |
| --- | --- | --- |
| `counts` | object | Planets, stations, ships and targets: ready, done, locked |
| `targetState` | object | Each work item: open, locked or done |
| `holders` | object | Who holds each locked work item |
| `velocity` | object | Each Ship: tasks a day, done and total |

Key: `<machine>.<spacedock>.board`
Relations: summarizes the `Task` tree of one `Project`.
Change events: `boardsummary.put`.
Source: `fleetctl board`. Not stored today; it can be worked out from `Task`.

### Entity: WorkflowRun

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Run id |
| `name` | string | Workflow name |
| `status` | string | running, done, failed or pending |
| `budgetUsd` | number | Budget |
| `spentUsd` | number | Spent |
| `phases` | object[] | Phases and calls with their states |

Key: `<machine>.<spacedock>.workflow.<id>`
Relations: belongs to one `Project`.
Change events: `workflowrun.put` (`workflow.run`, `workflow.call`).
Source: ledger; bucket `spend`.

### Entity: SpendDay

| Field | Type | Meaning |
| --- | --- | --- |
| `day` | date | Day |
| `costUsd` | number | Dollars |
| `requests` | number | Requests |
| `input` | number | Input tokens |
| `cached` | number | Cache-read tokens |
| `cacheWrite` | number | Cache-write tokens |
| `output` | number | Output tokens |
| `byDimension` | object | Totals by spacedock, Ship, rank, Task, model and workflow |
| `byProgram` | object | Tokens by program: claude, codex, gemini, other; Antigravity prompts |
| `week` | object | Totals for the week |
| `month` | object | Totals for the month |
| `source` | string | Gateway or session logs |
| `error` | string | Why spend cannot be read |

Key: `<machine>.<spacedock>.day.<date>`
Relations: rolls up `TaskSpend`.
Change events: `spendday.put` (`usage.tokens`, spend read).
Source: `spend`, `usage`; bucket `spend`.

### Entity: TaskSpend

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task |
| `programs` | string[] | Programs that worked it |
| `input` | number | Input tokens |
| `output` | number | Output tokens |
| `cached` | number | Cache read |
| `cacheWrite` | number | Cache write |
| `turns` | number | Turns |
| `gatewayUsd` | number | Gateway dollars, absent when not routed |
| `flag` | string | Drift warning between the two counts |

Key: `<machine>.<spacedock>.spend.<day>.<task>`
Relations: belongs to one `Task` and `SpendDay`.
Change events: `taskspend.put`.
Source: the spend panel read; bucket `spend`.

### Entity: SpendSource

One source of the "since first record" estimate.

| Field | Type | Meaning |
| --- | --- | --- |
| `label` | string | Source name |
| `since` | date | First day |
| `until` | date | Last day |
| `method` | string | How it was counted |
| `how` | string | Its explanation |
| `priced` | string | How it was priced |
| `costUsd` | number | Estimate |
| `counted` | boolean | Counted in the total |
| `notes` | string[] | Notes |

Key: `<machine>._.history.<label>`
Relations: one per program or service per `Machine`.
Change events: `spendsource.put`.
Source: the spend history read; bucket `spend`.

### Entity: Shield

| Field | Type | Meaning |
| --- | --- | --- |
| `ship` | string | Ship |
| `shieldUsd` | number | Limit, absent when none is set |
| `spentUsd` | number | Spent against it |
| `remainingUsd` | number | Left |

Key: `<machine>.<spacedock>.shield.<ship>`
Relations: belongs to one `Ship`.
Change events: `shield.put`.
Source: the spend panel read.

### Entity: WasteEntry

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Entry id |
| `date` | date | Date |
| `project` | string | Project |
| `title` | string | Title |
| `amount` | number | Estimated dollars wasted |
| `basis` | string | How it was estimated |
| `cause` | string | Cause |
| `whatHappened` | string | What happened |
| `body` | string | Entry text |

Key: `_._.waste.<id>`
Relations: names one `Project`.
Change events: `wasteentry.put` (the failure log changes).
Source: the failure log read by fleetctl; bucket `spend`.

### Entity: Bug

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Bug id |
| `project` | string | Project |
| `title` | string | Title |
| `happens` | string | What happens |
| `should` | string | What should happen |
| `severity` | string | Severity |
| `task` | string | Its fix Task |
| `taskStatus` | string | That Task's status |
| `state` | string | open, fixing or closed |
| `created` | time | Reported |
| `closed` | time | Closed |

Key: `<machine>.<spacedock>.<bug id>`
Relations: has one fix `Task`; belongs to one `Project`.
Change events: `bug.put`, `bug.removed`.
Source: `bugs.json` and the plan; bucket `bugs`.

### Entity: Assimilation

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Id |
| `project` | string | Project |
| `fleet` | string | Machine |
| `title` | string | Title |
| `program` | string | Program studied |
| `feature` | string | Feature wanted |
| `understand` | string | What to understand |
| `outcome` | string | Desired outcome |
| `status` | string | Task status |
| `stage` | string | Scan, grilling, spec, tickets, build, done or stopped |
| `state` | string | running, waiting, blocked or report in |
| `lit` | boolean | Something runs now |
| `report` | string | Report text |
| `reportPath` | string | Report file |
| `spec` | string | Spec file |
| `specText` | string | Spec text |
| `updated` | time | Last change |
| `paused` | object | Why it paused and the choices |

Key: `<machine>.<project>.<id>`
Relations: has many `Species`, `GrillingRound`, `Ticket`; builds `Task`.
Change events: `assimilation.put`, `assimilation.removed`.
Source: `assimilation list` and `show`; bucket `assimilations`.

### Entity: Species

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Program name |
| `path` | string | Where it is |
| `sector` | string | Machine |
| `scanState` | string | Scan state |
| `scanTask` | string | Scan Task |
| `findings` | string | Findings file |
| `findingsText` | string | Findings text |

Key: `<machine>.<project>.<assimilation>.species.<name>`
Relations: belongs to one `Assimilation`.
Change events: `species.put`.
Source: `assimilation show`.

### Entity: GrillingRound

| Field | Type | Meaning |
| --- | --- | --- |
| `n` | number | Round number |
| `hold` | string | Held decision for it |
| `open` | boolean | Waits on the owner |
| `questions` | object[] | Question, options, recommendation, answer |

Key: `<machine>.<project>.<assimilation>.round.<n>`
Relations: belongs to one `Assimilation`; is one `Hold`.
Change events: `grillinground.put`.
Source: `assimilation show`.

### Entity: Ticket

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task id |
| `title` | string | Title |
| `after` | string[] | Order |
| `state` | string | Status |

Key: `<machine>.<project>.<assimilation>.ticket.<task>`
Relations: belongs to one `Assimilation`; is one `Task`.
Change events: `ticket.put`, `ticket.removed`.
Source: `assimilation show`.

### Entity: ChangedFile

One file of a Task's changes or of its berth.

| Field | Type | Meaning |
| --- | --- | --- |
| `path` | string | File path |
| `status` | string | added, modified, deleted, renamed or untracked |
| `additions` | number | Lines added |
| `deletions` | number | Lines removed |
| `diff` | string | Diff text, read on demand |
| `content` | string | File text, read on demand |
| `binary` | boolean | No text to show |
| `truncated` | boolean | Cut short |
| `viewed` | boolean | The owner marked it viewed |

Key: `<machine>.<spacedock>.berth.<task>.file.<path>`
Relations: belongs to one `Berth`; has many `ReviewComment`.
Change events: `changedfile.put`, `changedfile.removed` (autocommit, push, viewed mark).
Source: `git diff` through fleetctl. Not stored today; `diff` and `content` are fetched on demand and are not part of a delta.

### Entity: ReviewComment

| Field | Type | Meaning |
| --- | --- | --- |
| `file` | string | File path |
| `line` | number | Line |
| `by` | string | Who wrote it |
| `text` | string | The comment |

Key: `<machine>.<spacedock>.<task>.comment.<n>`
Relations: belongs to one `ChangedFile` and one `Task`.
Change events: `reviewcomment.put` (comment or reply).
Source: the Task's notes.

### Entity: PullRequest

| Field | Type | Meaning |
| --- | --- | --- |
| `item` | string | Plan item |
| `title` | string | Title |
| `url` | string | Address |
| `branch` | string | Branch |
| `head` | string | Head commit |
| `signoff` | object | Ship officer's sign-off |
| `approved` | boolean | Fleet Admiral approved |
| `merged` | boolean | Merged |
| `verification` | object | Each machine's check result |

Key: `<machine>.<spacedock>.pr.<item>`
Relations: lands one `Task`.
Change events: `pullrequest.put`, `pullrequest.removed`.
Source: `fleetctl pr list`. Not stored today.

### Entity: Secret

The value is never part of the model; it stays in the operating system's secret store.

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Name |
| `kind` | string | Kind |
| `ownedBy` | string | Owner |
| `sharedWith` | string[] | Agents it is shared with |
| `projects` | string[] | Projects it is shared with |
| `expires` | date | Expiry |
| `createdAt` | time | Created |
| `problem` | string | No value stored, or another fault |
| `syncState` | object | Synced or pending, per machine |
| `scopes` | string | Scope notes |
| `notes` | string | Notes |
| `savedOn` | string[] | Machines it is saved on |

Key: `<machine>._.secret.<name>`
Relations: shared with `Project` and `Agent`; has many `SecretUse`.
Change events: `secret.put`, `secret.removed`.
Source: `secrets.json` (names only). Not stored in the live store today.

### Entity: SecretUse

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Secret |
| `by` | string | Who used it |
| `ts` | time | When |

Key: `<machine>._.secretuse.<ts>`
Relations: belongs to one `Secret`.
Change events: `secretuse.put`.
Source: `secret-uses.jsonl`.

### Entity: SecretRequest

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Request id |
| `name` | string | Secret asked for |
| `env` | string | Variable it is wanted as |
| `task` | string | Task asking |

Key: `<machine>.<spacedock>.secretrequest.<id>`
Relations: asked by one `Task`; answered by one `Secret`.
Change events: `secretrequest.put`, `secretrequest.removed`.
Source: the secret request list of fleetctl.

### Entity: Clip

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Id |
| `title` | string | Title |
| `kind` | string | note or another kind |
| `text` | string | Text |
| `pinned` | boolean | Pinned |
| `updated` | time | Changed |

Key: `_._.clip.<id>`
Relations: none.
Change events: `clip.put`, `clip.removed`.
Source: the clipboard file in the fleet home.

### Entity: Template

| Field | Type | Meaning |
| --- | --- | --- |
| `slug` | string | Name |
| `title` | string | Title |
| `rank` | string | Rank |
| `role` | string | Role |
| `class` | string | Program |
| `model` | string | Model |
| `effort` | string | Effort |
| `skills` | string[] | Skills |
| `machines` | string[] | Machines it may run on; none means any |
| `tools` | string[] | Tools allowed |
| `mcp` | string[] | MCP servers |
| `readOnly` | boolean | Changes no files |
| `done` | object | Done steps and who checks |
| `source` | string | built-in or repo |
| `path` | string | File |
| `checkOk` | boolean | The charter check passes |
| `checkLines` | string[] | What the check says |
| `load` | object | What is sent each turn |

Key: `<machine>.<spacedock>.template.<slug>`
Relations: used to start `Agent`.
Change events: `template.put`, `template.removed`.
Source: `agent template list` and `show`. Not stored today.

### Entity: Service

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Name |
| `what` | string | What it is |
| `host` | string | Machine it runs on |
| `mayRunOn` | string[] | Machines it may run on |
| `locked` | string | Why it cannot move |
| `movable` | boolean | Can be moved |
| `state` | string | up, down, planned or unknown |
| `saw` | string | What the last check saw |
| `checkedAt` | time | Checked |
| `keeper` | string | What keeps it running |
| `moving` | string | Machine it is moving to |

Key: `_._.service.<name>`
Relations: hosted on one `Machine`.
Change events: `service.put`, `service.removed`.
Source: `fleetctl services list`. Not stored today.

### Entity: EditorSession

| Field | Type | Meaning |
| --- | --- | --- |
| `vm` | string | Machine being edited |
| `editor` | string | Editor in use |
| `path` | string | Folder or file shown |
| `branch` | string | Git branch |
| `modified` | boolean | Unsaved changes |
| `state` | string | setting up, ready, opened outside or failed |
| `error` | string | Why it failed |

Key: `local.editor.<vm>`
Relations: edits one `Machine`.
Change events: `editorsession.put`. Local to the window.
Source: the editor process.

### Entity: Settings

| Field | Type | Meaning |
| --- | --- | --- |
| `theme` | string | System, light or dark |
| `bridgeColours` | string | Colour palette |
| `lcarsFrame` | boolean | LCARS frame on |
| `editor` | string | Chosen editor |
| `sandbox` | string | Berth sandbox choice |
| `zoom` | number | Zoom |
| `fleetctlCommand` | string | Command used |
| `fleetHome` | string | Data folder |
| `pastShipsDays` | number | How long past ships stay on the map |

Key: `local.settings`
Relations: none.
Change events: `settings.put`. Local to the window.
Source: the window's settings.

### Entity: ViewState

What the owner is looking at. It is not fleet data and is never synced.

| Field | Type | Meaning |
| --- | --- | --- |
| `view` | object | Page, project, tab and item open |
| `fleetChoice` | string | Machine the pages are filtered to |
| `filters` | object | Each page's chips and group choices |
| `search` | string | Search text |
| `selection` | object | Selected rows or nodes |
| `expanded` | object | Open folds and "show more" counts |
| `sort` | object | Sort column and direction |
| `layout` | object | Side columns open, rail or hidden |
| `form` | object | Fields of the open dialog |
| `tourStep` | number | Step of the tour |

Key: `local.view`
Relations: points to any entity by key.
Change events: `viewstate.put`. Local to the window.
Source: the window's shared state.

### Entity: Notification

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Id |
| `title` | string | Title |
| `body` | string | Text |
| `icon` | string | Icon |
| `command` | string | Login command to copy |
| `level` | string | info, success, warning or error |

Key: `local.toast.<id>`
Relations: may point to any entity.
Change events: `notification.put`, `notification.removed`. Local to the window.
Source: the notifier and attention jobs.

### Entity: SyncState

| Field | Type | Meaning |
| --- | --- | --- |
| `machine` | string | Machine read |
| `ok` | boolean | The last read worked |
| `asOf` | time | When its values were last read |
| `behindMs` | number | How far its feed is behind |
| `storeUp` | boolean | The shared store answers |
| `error` | string | Why a read failed |

Key: `local.sync.<machine>`
Relations: one per `Machine`.
Change events: `syncstate.put`. Local to the window.
Source: the window's poll and `screen fleet` reads.

## Pages

Every page also shows the header, side column, status bar and chat column around it; those are under [Window parts](#window-parts). Wherever a row, card or chip names an agent or a machine, its avatar colour and dot come from `Agent.name` and `Agent.status`, and its chips from `Agent.machine`, `Agent.class` and `Agent.model`. Every page fed by the store shows `SyncState.asOf` when it draws old values.

### Page: Dashboard (`dashboard`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Subtitle: need you, working, ready counts | `Task.status`, `Agent.status`, `Approval.status` | counts |
| Spent today, week, month, since first record | `SpendDay.costUsd`, `SpendDay.week`, `SpendDay.month`, `SpendSource.costUsd` | |
| Duplicate clones: project, machine, registered and stray paths | `Project.name`, `Project.fleet`, `Project.path`, `Project.strays` | |
| Tile Agents working, of all, waiting, finished, stood down, trend | `Agent.status` | counts; the trend is kept in the window |
| Tile Needs you, its breakdown, open decisions | `InboxItem.done`, `InboxItem.kind`, `Hold.state`, `Agent.status` | counts |
| Tile Blocked waiting on you, per project | `Task.status`, `Project.name` | |
| Tile Tasks done in 7 days, change, undated | `Task.completed`, `Task.status` | |
| Tile Open tasks, blocked, review, backlog, read time | `Task.status`, `SyncState.asOf` | |
| Tile Machines online, each machine's read time | `Machine.state`, `SyncState.asOf`, `SyncState.ok` | |
| Tile Dollars wasted | `WasteEntry.amount` | sum |
| Tile Not landed, overdue, first line | `LandingItem.waitedMs`, `LandingItem.line`, `LandingItem.stuck` | |
| Tile Tokens today, against yesterday, Antigravity prompts | `SpendDay.byProgram` | |
| Needs you rows: agent, project, text, age | `LogEntry.from`, `LogEntry.text`, `LogEntry.ts`, `Project.name`, `Approval.prompt`, `Task.title`, `Task.blockedReason` | |
| Waiting in a terminal row | `Agent.status`, `Task.id`, `Task.title` | |
| Working rows: agent, doing, Task, since | `Agent.name`, `Agent.doing`, `Task.title`, `Task.started`, `Agent.role` | |
| Ready rows: Task, assignee, priority, age | `Task.id`, `Task.title`, `Task.agent`, `Task.priority`, `Task.created` | |
| Done rows of 7 days | `Task.title`, `Task.agent`, `Task.completed` | |
| Activity chart per project, 30 days | `Project.activityDays`, `Project.name`, `Project.color` | |
| Tokens per day chart | `SpendDay.byProgram` | |
| Tasks done and created per day | `Task.completed`, `Task.created` | |
| Board columns: title, project, number, priority, percent, agent | `Task.title`, `Task.ref`, `Task.priority`, `Task.progress`, `Task.agent`, `Project.name` | |
| Machines: online, degraded, load squares, busiest | `Machine.label`, `Machine.state`, `Machine.degraded`, `MachineStats.cpu`, `MachineStats.ram`, `MachineStats.disk` | |
| Limits left | `UsageLimit.used`, `UsageLimit.window`, `UsageLimit.resetsAt`, `UsageLimit.err` | |

### Page: Tasks and agents (`tasks-page`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Running agents: Task, title, name, machine, program, state | `Agent.task`, `Task.title`, `Agent.name`, `Agent.machine`, `Agent.class`, `Agent.status` | |
| Each project heading and machine | `Project.name`, `Project.fleet` | |
| A project that could not be read; no plan yet | `Project.error`, `Project.planAt` | |
| Task rows: id, title, state | `Task.id`, `Task.title`, `Task.status` | |
| Finished count to show or hide | `Task.status`, `ViewState.expanded` | |

### Page: Projects (`projects-page`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Counts: waiting on you, working, waiting, idle | `Hold.state`, `Task.status`, `Agent.status` | counts |
| List not yet complete | `SyncState.error` | |
| Project name, machines with their state, age of values | `Project.name`, `Machine.label`, `Machine.state`, `SyncState.asOf`, `Project.planAt` | |
| All Tasks done, total, percent | `Task.status` | counts |
| Current Ship and its progress | `Task.title`, `Task.level`, `Task.status` | |
| Waiting on you: decisions and sign-offs | `Hold.prompt`, `Hold.taskTitle`, `Task.title`, `Task.accepted` | |
| Why nothing moves: blocked, paused, stopped, no Commander | `Task.blockedReason`, `Agent.state`, `Agent.line`, `Agent.status` | |
| Next Task and priority | `Task.title`, `Task.priority` | |

### Page: Decisions (`decisions`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Tabs and chips: decisions, prompts, per project counts | `Hold.state`, `Hold.kind`, `Project.name` | counts |
| Answers being retried, answers not on origin | `OwnerInput.status`, `Hold.synced`, `Project.unsynced` | |
| Selected machine offline; decisions hidden elsewhere | `Machine.state`, `Machine.reason`, `ViewState.fleetChoice` | |
| Group: project, machine, waiting, decided | `Project.name`, `Project.fleet`, `Hold.state` | |
| Row: number, question, blocks work, deferred until | `Hold.id`, `Hold.prompt`, `Hold.task`, `Hold.until`, `Hold.state` | |
| Recommended, other options, why, waiting-on note | `Hold.recommendation`, `Hold.options`, `Hold.reasons`, `Hold.taskTitle`, `SuggestedOptions.options`, `SuggestedOptions.fallback` | |
| Linked Tasks in the plan | `Task.id`, `Task.title` | |
| Given answer and publishing state | `Hold.answer`, `Hold.publish` | |
| Blocked or review Task with no decision | `Task.title`, `Task.blockedReason`, `Task.desc`, `SuggestedOptions.options` | |
| Permission: question, why, time left | `Hold.prompt`, `Hold.reasons`, `Hold.expires` | |
| Grilling rounds waiting | `Assimilation.title`, `GrillingRound.n`, `GrillingRound.questions`, `GrillingRound.open` | |

### Page: Mailbox (`mailbox`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Open, done, snoozed counts | `InboxItem.done`, `InboxItem.snoozeUntil` | |
| Item: kind, sender, project, words, age, thread | `InboxItem.kind`, `LogEntry.from`, `LogEntry.text`, `LogEntry.ts`, `LogEntry.thread`, `Project.name` | |
| Approval item | `Approval.prompt`, `Approval.status`, `Approval.cmd` | |
| Blocked or review Task item | `Task.id`, `Task.title`, `Task.blockedReason`, `Task.status` | |
| Notifications on or off | `InboxItem.notify` | |

### Page: Ship's Log (`shipslog`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Project picker with line counts | `Project.name`, `LogEntry.id` | counts |
| Chain of command tree with counts | `Agent.name`, `Agent.rank`, `Agent.officer`, `Agent.status`, `LogEntry.from` | |
| Line: sender, action, receiver, state, words, project, age | `LogEntry.from`, `LogEntry.kind`, `LogEntry.to`, `LogEntry.state`, `LogEntry.text`, `LogEntry.ts`, `Project.name` | |
| Marks: auto, rule, acknowledged, waiting for you, sent text | `LogEntry.source`, `LogEntry.rule`, `LogEntry.handled`, `LogEntry.sent`, `Approval.status` | |
| Reply box and unsent reply | `OwnerInput.draft`, `OwnerInput.to`, `OwnerInput.status` | |
| Machines that could not be read | `SyncState.error` | |

### Page: Spend (`spend`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Spent today, week, month, since first record | `SpendDay.costUsd`, `SpendDay.week`, `SpendDay.month`, `SpendSource.costUsd`, `SpendSource.since` | |
| Why spend cannot be read; today from session logs | `SpendDay.error`, `SpendDay.source` | |
| Today through the gateway: dollars, requests, tokens | `SpendDay.costUsd`, `SpendDay.requests`, `SpendDay.input`, `SpendDay.output`, `SpendDay.cached` | |
| Spend by spacedock, Ship, rank, Task, model or workflow | `SpendDay.byDimension`, `WorkflowRun.name`, `WorkflowRun.spentUsd` | |
| Shields: Ship, spent, limit, left | `Shield.ship`, `Shield.spentUsd`, `Shield.shieldUsd`, `Shield.remainingUsd` | |
| Tokens by Task: programs, tokens, turns, dollars, warning | `TaskSpend.task`, `TaskSpend.programs`, `TaskSpend.input`, `TaskSpend.output`, `TaskSpend.turns`, `TaskSpend.gatewayUsd`, `TaskSpend.flag` | |
| History by source: days, method, dollars, notes | `SpendSource.label`, `SpendSource.since`, `SpendSource.until`, `SpendSource.method`, `SpendSource.how`, `SpendSource.priced`, `SpendSource.costUsd`, `SpendSource.counted`, `SpendSource.notes` | |

### Page: Agent map (`map`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Ship: name, machine, zone, tool, model, why it is there | `Agent.name`, `Agent.machine`, `Agent.status`, `Agent.class`, `Agent.model`, `Agent.line`, `Agent.doing` | |
| Start request bubble | `Agent.startRequest` | |
| Ship card: project, current or next Task, percent, block | `Project.name`, `Task.title`, `Task.progress`, `Task.blockedReason`, `Agent.status` | |
| Ship card: counts per column and top open Tasks | `Task.status`, `Task.ref`, `Task.title` | |
| Zone counts and "more ships" lists | `Agent.status` | counts |
| Blocked objects and list: Task, holder, project | `Task.title`, `Task.blockedReason`, `Hold.state`, `Hold.origin`, `Project.name` | |
| Past ships | `Agent.goneAt`, `Agent.name`, `Project.name`, `Settings.pastShipsDays` | |
| Assimilation sector: cubes, species, state, report | `Assimilation.title`, `Assimilation.lit`, `Assimilation.state`, `Assimilation.report`, `Species.name`, `Species.scanState` | |
| Sync strip: each machine's last read, degraded, plan read time | `SyncState.asOf`, `SyncState.ok`, `Machine.degraded`, `Project.planAt` | |
| Selection, zoom, legend | `ViewState.selection`, `ViewState.expanded` | |

### Page: Fleet topology (`topology`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Each machine, reachable, degraded, counts | `Machine.label`, `Machine.state`, `Machine.degraded`, `Machine.reason` | |
| First Mate and Orchestrator, or none running | `Agent.name`, `Agent.rank`, `Agent.status` | |
| Spacedocks and stray clones | `Project.name`, `Project.strays`, `Project.error` | |
| Agents under each: rank, name, Lieutenant, status | `Agent.rank`, `Agent.name`, `Agent.officer`, `Agent.status` | |
| Ships with verification mark | `Ship.id`, `Ship.verification`, `Ship.landing` | |

### Page: Bugs (`bugs`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Project and state chips with counts | `Bug.project`, `Bug.state` | counts |
| Bug: id, title, severity, what happens | `Bug.id`, `Bug.title`, `Bug.severity`, `Bug.happens` | |
| Project, machine, reported, closed | `Bug.project`, `Project.fleet`, `Bug.created`, `Bug.closed` | |
| State, fix Task and its status | `Bug.state`, `Bug.task`, `Bug.taskStatus` | |
| Machines without the command or not read | `SyncState.error`, `Machine.version` | |

### Page: Assimilations (`assimilations`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| List: title, project, machine, species, stage, age | `Assimilation.title`, `Assimilation.project`, `Assimilation.fleet`, `Species.name`, `Species.sector`, `Assimilation.stage`, `Assimilation.updated` | |
| Detail head: id, stage steps, what to understand, outcome | `Assimilation.id`, `Assimilation.stage`, `Assimilation.understand`, `Assimilation.outcome` | |
| Paused scans and choices | `Assimilation.paused`, `Species.scanState` | |
| Scan tab: program, machine, scan, findings | `Species.path`, `Species.sector`, `Species.scanTask`, `Species.findings`, `Species.findingsText` | |
| Grilling tab: rounds, questions, picks | `GrillingRound.n`, `GrillingRound.questions`, `GrillingRound.open`, `OwnerInput.draft` | |
| Spec tab | `Assimilation.spec`, `Assimilation.specText` | |
| Tickets tab | `Ticket.task`, `Ticket.title`, `Ticket.after`, `Ticket.state` | |
| Report | `Assimilation.report`, `Assimilation.reportPath` | |
| Machines not read | `SyncState.error` | |

### Page: Plans (`artifacts`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Project list and totals per level | `Project.name`, `Project.planTitle`, `Task.level` | counts |
| Tree rows: level word, id, title, machine, progress, status, lead | `Project.levelNames`, `Task.id`, `Task.title`, `Task.machine`, `Task.status`, `Task.parent`, `Task.agent` | |
| Map: planets, stations, targets and their states | `Task.level`, `Task.status`, `Task.title`, `Task.progress` | |
| Held by firstmate, not in this plan | `Hold.prompt`, `Hold.state`, `Project.name` | |
| Item detail card: path and fields with their source | `Task.detail`, `Task.desc`, `Task.skills`, `Task.findings` | |
| Read time and source | `SyncState.asOf`, `Project.planAt` | |

### Page: Clipboard (`clipboard`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Card: title, kind, age, text, pinned | `Clip.title`, `Clip.kind`, `Clip.updated`, `Clip.text`, `Clip.pinned` | |
| Search and matches | `ViewState.search` | |

### Page: Tokens and Access (`secrets`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Name, kind, fault, where it is used | `Secret.name`, `Secret.kind`, `Secret.problem`, `Secret.projects` | |
| Value (hidden until asked, never stored in the model) | `Secret.name` | read from the operating system's store |
| Shared with | `Secret.sharedWith`, `Secret.projects` | |
| Expiry | `Secret.expires` | |
| Last used by, when, times | `SecretUse.by`, `SecretUse.ts`, `SecretUse.name` | |
| Sync state | `Secret.syncState` | |
| Requests waiting | `SecretRequest.name`, `SecretRequest.env`, `SecretRequest.task` | |

### Page: Settings (`settings`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Appearance, colours, LCARS frame | `Settings.theme`, `Settings.bridgeColours`, `Settings.lcarsFrame` | |
| Editors and sandbox | `Settings.editor`, `Settings.sandbox` | |
| fleetctl command, data folder, secret list | `Settings.fleetctlCommand`, `Settings.fleetHome` | |
| Refresh intervals (fixed words) | `SyncState.asOf` | the intervals are constants in the code |
| Layout | `ViewState.layout` | |

### Page: Templates (`templates`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| List: name, check fails, source, rank, program, model, effort | `Template.slug`, `Template.checkOk`, `Template.source`, `Template.rank`, `Template.class`, `Template.model`, `Template.effort` | |
| Form: title, path, role, skills, tools, MCP, read-only, machines, done | `Template.title`, `Template.path`, `Template.role`, `Template.skills`, `Template.tools`, `Template.mcp`, `Template.readOnly`, `Template.machines`, `Template.done` | |
| Check result and load per turn | `Template.checkLines`, `Template.load` | |
| Unsaved changes, refusal | `ViewState.form` | |
| Builder: need, what was dropped, the agent it makes, Task to use it on | `ViewState.form`, `Template.checkOk`, `Template.title`, `Task.id` | |

### Page: Limits (`limits`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Fleet caps and agents running | `FleetLimit.cls`, `FleetLimit.model`, `FleetLimit.cap`, `FleetLimit.running` | |
| Overrides and end times | `FleetLimit.overrides` | |
| Main computer | `FleetLimit.mainComputer`, `Machine.name` | |
| Each machine's limits | `MachineLimit.spawnOrder`, `MachineLimit.minCloud`, `MachineLimit.minLocal`, `MachineLimit.minFreeGb`, `MachineLimit.localAllowed`, `MachineLimit.degraded`, `MachineLimit.running` | |

### Page: Machines (`machines`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Counts: all, online, high CPU, degraded | `Machine.state`, `Machine.degraded`, `MachineStats.cpu` | counts |
| Load squares, averages, full disks, offline | `MachineStats.cpu`, `MachineStats.ram`, `MachineStats.disk`, `Machine.state` | |
| Row: name, host or core state, this machine | `Machine.label`, `Machine.host`, `Machine.state`, `Machine.here`, `Machine.degraded` | |
| Row: CPU, memory, disk | `MachineStats.cpu`, `MachineStats.ram`, `MachineStats.disk` | |
| Row: projects and lock | `Project.machines`, `Project.name`, `MachineLock.owner`, `MachineLock.reason`, `MachineLock.expires` | |
| Search, status, group and sort choices | `ViewState.search`, `ViewState.filters`, `ViewState.sort` | |
| Money strip | `SpendDay.costUsd` | |

### Page: Services (`services`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Summary of states | `Service.state` | counts |
| Row: state, name, what, last seen, lock | `Service.state`, `Service.name`, `Service.what`, `Service.saw`, `Service.locked` | |
| Host, can run on, move action | `Service.host`, `Service.mayRunOn`, `Service.movable`, `Service.moving`, `Service.keeper`, `Service.checkedAt` | |

### Page: Project overview (`project:overview`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Money strip and duplicate clones | `SpendDay.costUsd`, `Project.strays`, `Project.path` | |
| Tiles: agents, live, open, in review, doing, blocked, done, needs you | `Agent.status`, `Task.status`, `InboxItem.done` | counts |
| Today list: needs you, offline machines, blocked, started, done | `Agent.status`, `LogEntry.text`, `LogEntry.ts`, `MachineStats.ok`, `Task.title`, `Task.blockedReason`, `Task.started`, `Task.completed` | |
| Agents card: states, tokens 7 days, chips, waiting | `Agent.name`, `Agent.status`, `Agent.tokens7d`, `Agent.lead`, `Task.blockedReason` | |
| Activity card: runs today and last five | `ActivityStep.label`, `ActivityStep.agent`, `ActivityStep.ts`, `ActivityStep.durationMs`, `ActivityStep.result` | |

### Page: Project agents (`project:agents`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Total and live | `Agent.status` | counts |
| Name, outside, lead, machine, tags | `Agent.name`, `Agent.outside`, `Agent.lead`, `Agent.machine`, `Agent.class`, `Agent.model` | |
| Status, engine and model, risk | `Agent.status`, `Agent.class`, `Agent.model`, `Agent.risk` | |
| Current or next Task and what it is doing | `Task.id`, `Task.title`, `Task.status`, `Agent.doing` | |
| Last active, tokens 7 days, machines | `Agent.lastActive`, `Agent.tokens7d`, `Agent.machines` | |

### Page: One agent (`project:agent`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Head: name, status, lead, machine, engine, role, project | `Agent.name`, `Agent.status`, `Agent.lead`, `Agent.machine`, `Agent.class`, `Agent.role`, `Project.name` | |
| Strip: risk, auto-restart, model, machines, tokens, last active | `Agent.risk`, `Agent.autorestart`, `Agent.model`, `Agent.machines`, `Agent.tokensToday`, `Agent.tokens7d`, `Agent.tokensTotal`, `Agent.lastActive` | |
| Start request wait or refusal | `Agent.startRequest` | |
| Now: Task, percent, block, last step, watcher action, queue | `Task.id`, `Task.title`, `Task.progress`, `Task.blockedReason`, `ActivityStep.label`, `ActivityStep.ts`, `Agent.supervisorAction` | |
| Machine access and sudo per machine, with health | `Agent.machines`, `Agent.sudo`, `Machine.sudo`, `Machine.state`, `MachineStats.ok` | |
| Recent runs | `ActivityStep.label`, `ActivityStep.ts`, `ActivityStep.durationMs` | |
| Chat tab | `LogEntry.from`, `LogEntry.text`, `LogEntry.ts` | |

### Page: Project tasks (`project:tasks`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Quick filter counts: blocked, waiting, high | `Task.status`, `Task.after`, `Task.priority` | |
| Agent filter with open counts | `Agent.name`, `Task.agent`, `Task.status` | |
| Epics in progress hint | `Task.level`, `Task.status` | |
| Card: title, number, epic, agent, priority, waits, machine, percent, age | `Task.title`, `Task.ref`, `Task.epic`, `Task.agent`, `Task.priority`, `Task.after`, `Task.machine`, `Task.progress`, `Task.completed`, `Task.created` | |
| Card tooltip block reason | `Task.blockedReason` | |
| By agent lanes: status, blocked, in progress, open, done | `Agent.status`, `Task.status` | |
| Remembered filters | `ViewState.filters`, `ViewState.search`, `ViewState.expanded` | |

### Page: Project epics (`project:epics`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Open and done counts | `Task.level`, `Task.status` | |
| Row: number, title, lead | `Task.ref`, `Task.title`, `Task.agent` | |
| Plan state, progress, updated | `Task.plan`, `Task.status`, `Task.completed`, `Task.started`, `Task.created` | |
| Child tasks | `Task.parent`, `Task.title`, `Task.status`, `Task.agent` | |

### Page: Project machines (`project:machines`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Count and each machine's name, chip, state line | `Project.machines`, `Machine.name`, `Machine.here`, `Machine.os`, `Machine.host`, `Machine.state` | |
| CPU, memory, disk, history | `MachineStats.cpu`, `MachineStats.ram`, `MachineStats.disk`, `MachineStats.cpuHistory` | |
| Agents with access | `Agent.name`, `Agent.machines` | |

### Page: Project activity (`project:activity`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Filter chips, errors count, agent picker counts | `ActivityStep.kind`, `ActivityStep.result`, `ActivityStep.agent` | counts |
| Day heads with counts | `ActivityStep.ts` | |
| Rows: kind, agent, label, running, Task, duration, time | `ActivityStep.kind`, `ActivityStep.agent`, `ActivityStep.label`, `ActivityStep.result`, `ActivityStep.task`, `ActivityStep.durationMs`, `ActivityStep.ts` | |
| Steps from the ledger | `LogEntry.from`, `LogEntry.text`, `LogEntry.ts` | |
| Why there is no activity | `SyncState.error` | |

### Page: Project plan (`project:plan`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Summary line and tree with progress | `Project.levelNames`, `Task.id`, `Task.title`, `Task.status`, `Task.parent` | |
| Workflow runs, phases, calls | `WorkflowRun.name`, `WorkflowRun.status`, `WorkflowRun.phases`, `WorkflowRun.budgetUsd`, `WorkflowRun.spentUsd` | |
| Board cards: title, number, priority, waits | `Task.title`, `Task.ref`, `Task.priority`, `Task.after` | |
| Agent chip and report on a card | `Agent.name`, `Agent.status`, `Agent.line` | |
| Panel detail | `Task.desc`, `Task.detail`, `Task.skills`, `Task.skillSources` | |
| Panel chat: message states | `LogEntry.text`, `LogEntry.state`, `OwnerInput.status` | |
| Panel diff, terminal, merge | `Berth.changedFiles`, `Terminal.name`, `Terminal.status`, `Terminal.folder`, `Terminal.address`, `Berth.mergeSha` | |

### Page: Project board (`project:board`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Summary counts and Planets ready | `BoardSummary.counts` | |
| Planet, station and Ship rows with ready | `Task.id`, `Task.title`, `Task.ready` | |
| Ship gate, conflicts, behind, velocity | `Task.gate`, `Task.drift`, `BoardSummary.velocity` | |
| Work items: open, locked, done, held by | `BoardSummary.targetState`, `BoardSummary.holders`, `Task.title` | |

### Page: Pull requests (`project:prs`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Row: number, title, check chips, overall state | `PullRequest.item`, `PullRequest.title`, `PullRequest.verification`, `PullRequest.merged` | |
| Detail: branch, head, sign-off, approval | `PullRequest.branch`, `PullRequest.head`, `PullRequest.signoff`, `PullRequest.approved`, `PullRequest.url` | |
| Loading or failure | `SyncState.error` | |

### Page: Grilling & Spec (`project:intake`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Progress chips: grilling, spec, proposal | `Project.name`, `Hold.state`, `Task.id` | from `fleetctl project intake --json` |
| Grilling rounds: questions, options, reasons, answers | `Hold.id`, `Hold.prompt`, `Hold.options`, `Hold.reasons`, `Hold.state`, `Hold.answer` | same held decisions as the Decisions page |
| Spec file, state, gate reason, text and Approve | `Project.path`, `Project.fleet`, `Hold.id`, `Hold.options`, `Hold.state` | spec text read from the project folder |
| Approved banner and link to proposal on Plan page | `Project.slug`, `Hold.state` | proposal area count from `fleetctl project intake --json` |
| Loading or failure | `SyncState.error` | |

### Page: Project settings (`project:settings`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Name, id, folder, description | `Project.name`, `Project.slug`, `Project.path`, `Project.desc` | |
| Duplicate clones | `Project.strays` | |
| What this kind of project allows | `Project.kind` | |

### Page: Task panel (`task-panel`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Head: project, number, title, status, priority, percent | `Project.name`, `Task.ref`, `Task.title`, `Task.status`, `Task.priority`, `Task.progress` | |
| Block reason and description | `Task.blockedReason`, `Task.desc` | |
| Epic: tasks, done, plan | `Task.plan`, `Task.status`, `Task.agent` | |
| Evidence, by, when | `Task.evidence`, `Task.evidenceBy`, `Task.evidenceAt` | |
| Details: agent, epic, machine, skills, dates | `Task.agent`, `Task.epic`, `Task.machine`, `Task.skills`, `Task.skillSources`, `Task.created`, `Task.started`, `Task.completed` | |
| Branch, folder, merged | `Berth.branch`, `Berth.path`, `Berth.machine`, `Berth.merged`, `Berth.mergeSha`, `Berth.state` | |
| Waits for and blocks | `Task.after` | |
| Accept needed before merge | `Task.accepted` | |
| Chat: messages, notes, events | `LogEntry.from`, `LogEntry.to`, `LogEntry.text`, `LogEntry.ts`, `TaskNote.text`, `TaskNote.by`, `Task.history`, `OwnerInput.status` | |
| Changes: commits and requests | `Link.url`, `Link.kind`, `Link.title`, `Link.by`, `Link.ts` | |
| Changes: merge target and merge state | `Berth.branch`, `Berth.merged`, `Berth.mergeSha`, `Berth.state` | |
| Diff review: files, status, lines added and removed, viewed count | `ChangedFile.path`, `ChangedFile.status`, `ChangedFile.additions`, `ChangedFile.deletions`, `ChangedFile.viewed` | |
| Diff and file view; binary or cut short | `ChangedFile.diff`, `ChangedFile.content`, `ChangedFile.binary`, `ChangedFile.truncated` | |
| Inline comments | `ReviewComment.by`, `ReviewComment.text`, `ReviewComment.line`, `ReviewComment.file` | |
| Terminal: agent, state, recent commands | `Agent.name`, `Agent.status`, `ActivityStep.label`, `ActivityStep.ts`, `Agent.startRequest` | |

### Page: Machine overview (`vm:overview`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| CPU, cores, memory, disk free, network | `MachineStats.cpu`, `MachineStats.cores`, `MachineStats.cpuHistory`, `MachineStats.memUsed`, `MachineStats.memTotal`, `MachineStats.disk`, `MachineStats.diskTotal`, `MachineStats.diskUsed`, `MachineStats.rx`, `MachineStats.tx` | |
| Error, lock, OS, address, connection, sudo, uptime, description | `MachineStats.err`, `MachineLock.owner`, `MachineStats.os`, `Machine.os`, `Machine.host`, `Machine.user`, `Machine.port`, `Machine.state`, `Machine.sudo`, `MachineStats.uptime`, `Machine.desc` | |
| Projects and agents with access | `Project.name`, `Project.machines`, `Agent.name`, `Agent.machines` | |
| Services hosted on it | `Service.name`, `Service.state`, `Service.what`, `Service.keeper`, `Service.locked` | |

### Page: Machine services (`vm:services`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Services this machine hosts | `Service.name`, `Service.state`, `Service.what`, `Service.keeper`, `Service.locked`, `Service.host` | |

### Page: Machine editor (`vm:editor`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Machine, path, unsaved mark, branch | `EditorSession.vm`, `EditorSession.path`, `EditorSession.modified`, `EditorSession.branch` | |
| Setting up, opened outside, or failed | `EditorSession.state`, `EditorSession.editor`, `EditorSession.error` | |

### Page: Machine access (`vm:access`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| SSH and sudo, key login result | `Machine.sudo`, `Machine.user`, `MachineStats.loginOk`, `MachineStats.err` | |
| Attached projects | `Project.name`, `Project.machines`, `Project.color` | |
| Agents with access, sudo marks | `Agent.name`, `Agent.sudo`, `Agent.status` | |

### Page: Machine settings (`vm:settings`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Agent limits for this machine | `MachineLimit.spawnOrder`, `MachineLimit.minCloud`, `MachineLimit.minLocal`, `MachineLimit.minFreeGb`, `MachineLimit.localAllowed`, `MachineLimit.degraded`, `MachineLimit.running` | |

## Window parts

The parts around the pages (`mods/fleet-view/main.js` roles) and the overlays.

### Page: Center view (`role:view`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| The page chosen above | `ViewState.view` | |

### Page: Side column (`role:sidebar`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Rail badges: decisions waiting or unsent, mailbox count | `Hold.state`, `Project.unsynced`, `InboxItem.done` | |
| Spacedocks tree by machine with counts | `Project.name`, `Project.fleet`, `Machine.label`, `SyncState.error` | |
| Under a project: agents, tasks, epics, machines counts | `Agent.name`, `Agent.status`, `Agent.lead`, `Task.status`, `Task.level`, `Project.machines` | |
| Machines tree: CPU, lock | `Machine.label`, `MachineStats.cpu`, `MachineLock.expires`, `Machine.state` | |
| Agents tree by project, loose ones | `Agent.name`, `Agent.status`, `Agent.class`, `Agent.model`, `Project.name` | |
| Footer: low limit or login needed | `UsageLimit.used`, `UsageLimit.err` | |
| Filter and collapsed state | `ViewState.search`, `ViewState.layout` | |

### Page: Header (`role:header`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Crumbs, title, status | `ViewState.view`, `Project.name`, `Project.status`, `Machine.name`, `Agent.name`, `Agent.status` | |
| First Mate pill: machine, running or not | `Agent.rank`, `Agent.machine`, `Agent.status` | |
| Actions for the page | `Project.kind` | |

### Page: Project menu (`role:pmenu`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Actions on the project | `Project.name`, `Project.kind` | |

### Page: Window lights (`role:lights`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Close, minimize, maximize state | `ViewState.layout` | |

### Page: Terminal tabs (`role:tabs`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Space name and tabs with status | `Terminal.space`, `Terminal.tab`, `Terminal.status` | |

### Page: Terminal pane header (`role:pane-head`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| The agent in the pane, else the program | `Agent.name`, `Terminal.name`, `Terminal.app` | Never the program's path |
| Its folder and live status | `Terminal.folder`, `Terminal.status` | |

### Page: Empty terminal (`role:vmterm-empty`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Connecting, failed, needs Neovim | `EditorSession.state`, `EditorSession.error`, `EditorSession.vm` | |

### Page: Editor bar (`role:editor-bar`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Machine, path, branch, unsaved | `EditorSession.vm`, `EditorSession.path`, `EditorSession.branch`, `EditorSession.modified` | |

### Page: Chat column (`role:chat`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Title, project or agent, age of saved lines | `ViewState.view`, `Project.name`, `SyncState.asOf` | |
| Agent strip and unread count | `Agent.name`, `Agent.status`, `LogEntry.ts` | |
| Lines: sender, receiver, Task, words, time, grouping | `LogEntry.from`, `LogEntry.to`, `LogEntry.task`, `LogEntry.text`, `LogEntry.ts`, `LogEntry.kind` | |
| Inbox and report lines | `LogEntry.state`, `LogEntry.thread` | |
| Attachments | `LogEntry.files`, `OwnerInput.files` | |
| Sent, waiting or not delivered marks | `OwnerInput.status`, `OwnerInput.error` | |
| Approve and answer under an ask | `Approval.status`, `Approval.prompt` | |
| Composer, reply-to, mention list, First Mate target | `OwnerInput.draft`, `LogEntry.id`, `Agent.name`, `Agent.role`, `Agent.lead`, `Agent.rank` | |
| Project picker when none is open | `Project.name`, `Project.color`, `Agent.name` | |

### Page: Status bar (`role:status`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Project, branch, working here | `Project.name`, `Berth.branch`, `Agent.status` | |
| Agents live and working, waiting for orders | `Agent.status` | counts |
| CPU and memory of this machine | `MachineStats.cpu`, `MachineStats.ram`, `MachineStats.cpuHistory` | |
| Machines online | `Machine.state` | |
| Limits or login needed | `UsageLimit.used`, `UsageLimit.err`, `UsageLimit.provider` | |

### Page: LCARS top (`role:lcars-top`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Stardate and space name | `Terminal.space` | the date is the clock |

### Page: LCARS side (`role:lcars-side`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Spaces and crew with status | `Terminal.space`, `Terminal.tab`, `Terminal.app`, `Terminal.status`, `Terminal.machine` | |

### Page: LCARS tabs (`role:lcars-tabs`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Tabs of the space | `Terminal.tab`, `Terminal.status` | |

### Page: LCARS bottom (`role:lcars-bottom`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Working, need you, done, machines, money | `Agent.status`, `Machine.state`, `SpendDay.costUsd` | counts |
| Shepherdr need you, ready | `Terminal.status` | from Shepherdr's own page, outside this model |

### Page: LCARS machines (`role:lcars-machines`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| New space on each machine | `Machine.name`, `Machine.state` | |

### Page: Dialogs (`role:form`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Fields of the open form, prefilled from the thing edited | `ViewState.form`, `Project.name`, `Task.title`, `Machine.name`, `Secret.name`, `Clip.title` | |
| Secret wizard: kind, value box, scopes, expiry, notes, shared with, saved on | `Secret.kind`, `Secret.scopes`, `Secret.expires`, `Secret.notes`, `Secret.sharedWith`, `Secret.projects`, `Secret.savedOn` | the value is typed, never stored in the model |
| Machine import: found machines, tag, description | `Machine.name`, `Machine.desc`, `Machine.state` | |
| Decision dialog: question, options, reasons, words | `Hold.prompt`, `Hold.options`, `Hold.reasons`, `Hold.multi`, `OwnerInput.draft` | |

### Page: Command palette (`role:palette`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Entries: projects, agents, tasks, machines, secrets, commands | `Project.name`, `Agent.name`, `Task.title`, `Machine.label`, `Secret.name` | |
| Waiting count and jump | `Agent.status` | |
| Query and level | `ViewState.search` | |

### Page: Terminal peek (`role:termpeek`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Name, machine, state, folder, screen | `Terminal.name`, `Terminal.machine`, `Terminal.status`, `Terminal.folder`, `Terminal.screen`, `Terminal.exited` | |

### Page: Live shell (`role:termshell`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Task, folder, state, screen | `Task.id`, `Terminal.folder`, `Terminal.status`, `Terminal.screen` | |

### Page: Wasted-money list (`role:waste`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Total, count, newest | `WasteEntry.amount`, `WasteEntry.date` | |
| Rows and one entry's detail | `WasteEntry.date`, `WasteEntry.project`, `WasteEntry.title`, `WasteEntry.amount`, `WasteEntry.basis`, `WasteEntry.cause`, `WasteEntry.whatHappened`, `WasteEntry.body` | |

### Page: Split a ticket (`role:ticketsplit`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| The ticket: title, state, details, files, try-it steps | `Task.id`, `Task.title`, `Task.status`, `Task.desc` | files and steps are read out of the details |
| The new tickets | `ViewState.form` | kept on this computer as a draft until Split is pressed |

### Page: Split a Planet, a Space Station or a Ship (`role:planetsplit`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Columns and rows: id, title, state, priority, what stands in what | `Task.id`, `Task.title`, `Task.level`, `Task.parent`, `Task.status`, `Task.priority` | the plan with the unsaved steps done to it |
| Closed for new Tasks, and where they go | `Task.detail` | |
| An agent works on it | `Agent.task`, `Agent.status` | from the live terminals |
| Launched mark, and the Captain an agent answers to | `Ship.launched`, `Ship.officer` | read once, as the dialog opens |
| The steps not saved, new titles, brought-in columns | `ViewState.form` | kept on this computer as a draft until Save is pressed |

### Page: Notification (`role:toast`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Icon, title, text, login command | `Notification.icon`, `Notification.title`, `Notification.body`, `Notification.command`, `Notification.level` | |

### Page: Splash (`role:splash`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| The owner's name in the greeting | `Settings.fleetHome` | the name is read from the home folder; pictures are fixed |

### Page: Tour (`role:tour`)

| Value shown | Entity.field | Note |
| --- | --- | --- |
| Step number and fixed words | `ViewState.tourStep` | |

## Controls

What the owner can press, and which entity the press changes. In stages 2 and 3 a press changes the local copy first, then travels as a change event.

| Control | Where | Changes |
| --- | --- | --- |
| Decide, Allow, Deny | Decisions, dialogs | `Hold.answer`, `OwnerInput.status` |
| Approve, Answer, Reply, Send | Dashboard, Mailbox, chat, Ship's Log, Task panel | `Approval.status`, `LogEntry.text`, `OwnerInput.status` |
| Done, Snooze, notifications | Mailbox | `InboxItem.done`, `InboxItem.snoozeUntil`, `InboxItem.notify` |
| Status, priority, description, New, Reassign, Delete, Archive | Task panel, boards, map | `Task.status`, `Task.priority`, `Task.desc`, `Task.agent` |
| Delegate | Project plan | `Task.agent`, `Agent.status` |
| Start, Stop, Restart, Add, Remove, Pause | Agents, map, header | `Agent.status`, `Project.status` |
| Risk, auto-restart, machine access, sudo | Agent pages | `Agent.risk`, `Agent.autorestart`, `Agent.machines`, `Agent.sudo` |
| Merge, Approve, Prune | Task panel, Pull requests, plan | `Berth.merged`, `PullRequest.approved`, `PullRequest.merged` |
| Fork, Rewind | Task panel messages | `Task.id`, `Berth.head` |
| Commission, Edit, Delete project, Regenerate AGENTS.md | Side column, project settings | `Project.name`, `Project.desc` |
| Add machine, attach, detach, password, key, sudo, lock | Machine pages | `Machine.sudo`, `Project.machines`, `MachineLock.expires` |
| Move service | Services | `Service.host`, `Service.moving` |
| Save limits, overrides | Limits | `MachineLimit.minCloud`, `FleetLimit.cap`, `FleetLimit.overrides` |
| Save template | Templates, builder | `Template.role` |
| Add, edit, share, delete secret | Tokens and Access | `Secret.sharedWith` |
| New, pin, edit, delete snippet | Clipboard | `Clip.pinned`, `Clip.text` |
| Report a bug | Bugs | `Bug.id`, `Task.id` |
| New, answer, edit tickets, build, stop | Assimilations | `Assimilation.stage`, `GrillingRound.open`, `Ticket.title` |
| Filters, search, sort, folds, tabs, zoom, tour | every page | `ViewState.filters` |

## Working parts

Jobs that run in the window today. Stage 2 keeps their reading jobs behind the local copy, so no page starts a read.

| Part | Does | Writes |
| --- | --- | --- |
| Live store poll (`livestart.js`, `livestore.js`) | Reads what the opened page needs from the store (`pagereads.js`), then only what changed; saves each page's cache in `live/pages/<page>/` (`pagecache.js`) | `SyncState.asOf`, every stored entity |
| Fleet read (`lib.js` `fleetData`, `spacedockData`) | Runs `screen fleet` and `screen snapshot` | `Project.planAt`, `Task.status`, `Agent.status` |
| Activity reader (`activity.js`) | Reads session logs | `ActivityStep.label`, `Agent.tokens7d` |
| Limits read (`sidebar.js`) | Reads provider usage | `UsageLimit.used` |
| Spend reads (`spendview.js`, `dashboard.js`) | Runs `spend` and `usage` | `SpendDay.costUsd`, `SpendSource.costUsd` |
| Notifier and attention (`notifier.js`, `attention.js`) | Raises notifications | `Notification.title` |
| Maintenance (`maintenance.js`), daily report (`dailyreport.js`) | Upkeep and one report a day | `LogEntry.text` |
| Supervisor (`supervisor.js`) | Restarts and nudges agents | `Agent.supervisorAction` |
| Owner-input keeper (`ownerkeep.js`, `ownerinputs.js`) | Sends again what did not arrive | `OwnerInput.status` |

## What this shows for stages 2 and 3

- **Held in the store today:** `Machine`, `Project`, `Task`, `Hold`, `SuggestedOptions`, `Approval`, `Agent`, `LogEntry`, `LandingItem`, `SpendDay`, `WorkflowRun`, `Bug`, `Assimilation`.
- **Not in the store, so their pages still read on their own:** `UsageLimit`, `ActivityStep`, `MachineLock`, `MachineLimit`, `FleetLimit`, `Secret` names, `Clip`, `InboxItem` state, `Template`, `Service`, `PullRequest`, `BoardSummary`, `Berth` diffs, `Species`, `GrillingRound`, `Ticket`, `WasteEntry` detail. Stage 3 needs a key and events for each.
- **Never synced:** `ViewState`, `Settings`, `Notification`, `SyncState`, `EditorSession`, `Terminal.screen`, secret values.
- **Read two ways today:** agent status (terminals, records, watcher pass), tokens (session logs, gateway, `usage`), and decisions (plan, bearings). In the model each is one field; stage 2 has to pick one writer for it.
