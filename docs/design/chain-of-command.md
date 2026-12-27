# Chain of command: design write-up for the Fleet Admiral's approval

Status: the proposal as it was written, kept for the record. The chain of command has been
built since, under decisions D18, D31 and D34 (`docs/decisions.md`), and differs from this
proposal: the ranks today are Orchestrator, Director, First Mate, Admiral, Commodore, Captain,
Commander and Fighter. `fleetctl chain` prints them, and section 12 of the
[Technical Manual](../manuals/technical/README.md) describes how orders and reports flow. Where
the text below says that something is not built, or gives a choice to be made, it describes the
time of writing. It covers P9.SS1.SH2.T4 (the chain of command) and P9.SS1.SH2.T5 (agents talk
through logs the owner can see; status is read from what is surfaced, fast).

## 0. What the owner asked for, and what already exists

The owner's words are decision D18 (`docs/decisions.md`, answered 2026-11-23, already recorded
there with the plan's reading). In short: one orchestrator he talks to; an agent per fleet
(machine) under it; an Admiral per Planet holding the epic's brief; a Captain per Ship holding
its Tasks; a worker per item holding that one item. Small context windows, small token use, less
drift. Agents talk through logs he can see. A status answer is read from what is already
surfaced, in seconds, not rebuilt. If both machines have a First Mate, he sees both.

What the code does today, read before writing this:

| Piece | Today | File |
| --- | --- | --- |
| First Mate | One per fleet; the owner's only contact; dispatches, checks, accepts and merges every Commander | `src/hq.ts`, `docs/supervisor-contract.md` |
| Commander | One per Task, in its own berth; reports straight to the First Mate | `src/dispatch.ts`, `src/report.ts` |
| Captain | Only for a Ship of 3 or more Tasks (`ship.big_task_threshold`); owns the Ship's branch and bridge log; may dispatch only its own Tasks, at most 3 at once; asks the First Mate for anything else | `src/captain.ts`, `src/bridge-log.ts` |
| Vice Admiral | Not an agent: watcher rules, no model, that roll readiness up and find drift, written to the ledger | `src/vice-admiral.ts` |
| Lieutenant / Fighter | A child terminal in a Commander's berth, only when a Commander asks | `src/fighter.ts` |
| Reports | `ship.report` (Commander), `ship.status` (a Ship's commanding officer); one ledger record each | `src/report.ts`, `src/ship-report.ts` |
| Orders | `fleetctl inbox send`: a numbered file per message, survives a restart; Captain and First Mate have their own inboxes | `src/inbox.ts` |
| Waking | The watcher classifies each event as wake, absorb or escalate; a healthy quiet agent costs no tokens | `src/wake.ts`, `dev/zero-token.ts` |
| Other fleets | `fleetctl fleet ls`, `fleetctl --fleet <machine> <command>` over herdr-core exec; a fleet on a different build is listed but never commanded | `src/fleets.ts`, `src/screen-fleet.ts` |
| Logs the owner can see | The ledger (all events, mirrored in the fleet home), Ship bridge logs, `say`/`thread` messages, screens that read them | `src/ledger.ts`, `src/mailbox.ts`, `mods/fleet-view/` |
| Brief a worker gets | Rendered from the plan and charter, plus a 600 to 900 token Memory Alpha sitrep for the Planet | `src/brief.ts`, `src/sitrep.ts` |
| Spend | Per Ship shield (D16), spend read-back by key, session-log token totals | `src/shield.ts`, `src/spend.ts`, `src/session-logs.ts` |

So roughly half the chain exists: First Mate, Commander, Captain (big Ships only), Fighter, the
inbox, the ledger and the wake rules. What is missing: the top orchestrator, the Planet Admiral as
an agent, a Captain for every Ship, reports that climb rank by rank instead of all landing on the
First Mate, and a digest each rank keeps so status is a read.

## 1. The ranks as agents

One name problem first. The owner is the **Fleet Admiral**, and the mailbox already has a name,
`admiral`, for him (`src/mailbox.ts`). An agent called "Admiral" per Planet will collide with
that in the code, the logs and the screens. Recommendation: call the per-Planet agent the
**Planet Admiral** everywhere in text and the mailbox name `admiral-<planet>`; keep `admiral` for
the owner. (Alternative: rename the owner's mailbox. Not recommended; it touches saved data.)

The top agent needs a name too. The owner only says "orchestrator". Recommendation: **Orchestrator**
as the working name; he can rename it freely since nothing is built.

| Rank | Count | Scope it holds | Model weight | Does what |
| --- | --- | --- | --- | --- |
| Fleet Admiral (owner) | 1 | everything | human | Talks only to the Orchestrator (or opens any agent's terminal himself) |
| Orchestrator | 1 | one line per fleet, open decisions for the owner | small, cheap | Takes the owner's words, picks the fleet(s), orders the First Mate(s), reports up. Writes no code, runs no repo commands |
| First Mate | 1 per fleet (machine) | that fleet's Planets, one line each, plus fleet resources (berths, routes, cost) | small, cheap | Runs the fleet: starts and stops Planet Admirals, lands merged Ships, answers decisions that cross Planets, owns the fleet's limits |
| Planet Admiral | 1 per Planet (epic) | the epic's brief and one line per Ship | small, cheap | Splits the epic into Ships, starts Captains, accepts a Ship for landing, answers decisions inside the epic |
| Captain | 1 per Ship (sprint) | the Ship's Tasks and its integration branch | small, cheap | Starts Commanders for its Tasks (limit 3 today), accepts each Task into the Ship branch, reports the Ship's status up |
| Commander | 1 per Task | the one Task's brief, its berth | the worker model the Task needs | Does the Task and reports up to its Captain |
| Lieutenant (Fighter) | 1 per work item, on a Commander's ask | the one item | cheapest that can do it | Does the item in a child terminal in the Commander's berth |

"Worker per item" in the owner's words maps to the Fighter (a Target) and to the Commander (a
Task): the Commander is the worker for a Task, the Lieutenant for a single item inside it. The
owner's list has no rank between the First Mate and the Planet Admiral and none above the First
Mate except the Orchestrator, so the plan's Space Station (a feature) gets **no agent**: its Vice
Admiral watcher keeps rolling it up and the Planet Admiral reads that.

**The Vice Admiral watcher stays.** It is the Planet Admiral's no-model sensor: readiness,
drift and gates are rules, not conversations. Changing it into an agent would spend tokens on
what a rule already does. Recommendation: keep `src/vice-admiral.ts` as it is, change its role
text from "acts as the Vice Admiral" to "feeds the Planet Admiral", and have its findings wake
the Planet Admiral instead of the First Mate.

### Choice 1: does every rank always exist? (real choice)

- **A. Full chain always.** A Planet with one Ship and a Ship with one Task still get an Admiral
  and a Captain. Simple to explain, most tokens, most hand-offs for small work.
- **B. Full chain, collapsing small levels (recommended).** The ranks always exist as roles in
  the logs, but an agent is started for a rank only when it has two or more live children or the
  owner or parent asks. Below that, the parent holds the role: a one-Task Ship is commanded by
  its Commander (exactly today's D5 size rule), a Planet with one live Ship is held by the First
  Mate. This keeps the owner's shape for real work and spends nothing on a one-line fix.
- **C. Today's shape plus an Orchestrator.** Smallest change; does not give the Planet Admiral
  the owner wants.

Why B: his reason for the chain is small context and few tokens. An agent whose whole job is to
relay one child costs a model turn per report and holds nothing the parent does not.

## 2. Who starts and stops whom

The rule: **a rank is started and stopped by the rank directly above it, with `fleetctl`, and
never by itself or by a rank two levels up.** This keeps one owner for each agent's life and makes
"who is responsible for this agent" a single lookup.

| Agent | Started by | Stopped by | Restarted by |
| --- | --- | --- | --- |
| Orchestrator | The owner (the one button; or `fleetctl hq` extended) | The owner | The watcher, with its saved digest and inbox (same as First Mate today) |
| First Mate | The Orchestrator (on its fleet), or `fleetctl hq` on that machine | The Orchestrator or the owner | The watcher |
| Planet Admiral | The First Mate, when the first Ship of its epic is wanted | The First Mate, when the epic has no live Ship and nothing open | The First Mate, from the Admiral's digest and inbox |
| Captain | The Planet Admiral (`captain start` today is run by the First Mate) | The Planet Admiral, when the Ship has landed or is held | The Planet Admiral |
| Commander | The Captain (`dispatch` under the Captain's limit) | The Captain, after the Task is accepted and torn down | The Captain, per `fleetctl recover` |
| Lieutenant | The Commander (unchanged) | The Commander | The Commander |

### Choice 2: always-on or on demand? (real choice)

- **A. Always on.** Every Admiral and Captain sits in a terminal for the life of its Planet or
  Ship. Fast to answer, but a model session open per Planet and per Ship, and a long session
  accumulates exactly the context the owner wants to avoid.
- **B. On demand, state in files (recommended).** An Admiral or Captain exists only while its
  scope has live work or an unanswered question. Everything it needs to resume is on disk: its
  digest (section 5), its inbox, the plan and the ledger. This is how `fleetctl recover` already
  treats a Commander ("a restart must be a non-event"). Parking an agent is a normal state, not a
  failure. Only the Orchestrator and the First Mate are long-lived, and while idle they cost
  nothing because the watcher, not a model, notices work (`zero-token.ts` already measures this
  for the First Mate; extend it to every rank).

A consequence the owner should know: an on-demand Admiral is a few seconds slower to answer the
first time than an always-on one. Status is not affected, since status is a read (section 5).

### What does not change

A Commander never writes to the owner. A Commander never accepts its own work. `fleetctl teardown`
still refuses unlanded work. A destructive, irreversible, security-sensitive or credential or
spending decision still goes to the owner, only now by way of the Orchestrator.

## 3. What context each rank gets

The owner's principle: each rank holds only what its decisions need. Concretely, each rank gets
a rendered brief (the same mechanism as `brief render`, so it is a pure function of stored
values) plus a short list of files it may read. It does not get the transcript of anything below
it.

| Rank | Standing context (loaded at start) | May read on demand | Never loaded |
| --- | --- | --- | --- |
| Orchestrator | Its contract; the fleet board (one line per fleet and per Planet); the owner's open questions; the owner's current screen | A rank's digest | Any Task, diff or transcript |
| First Mate | Its contract (cut down: no per-Task steps); one line per Planet; fleet limits | A Planet Admiral's digest; `fleetctl recover`; `agent ls` | Epic details, Task briefs, diffs |
| Planet Admiral | The epic's brief (its description and the owner's words); the Planet sitrep (the 600 to 900 token Memory Alpha block already used); one line per Ship | A Captain's digest; the Planet's decisions | Task descriptions, code |
| Captain | The Ship's Tasks and dependencies; the integration branch; the Ship's budget and dispatch limit; the Planet Admiral's order | A Commander's last report and diff summary | Other Ships, the epic beyond its brief |
| Commander | The Task brief (as today) and the Planet sitrep | The code in its berth | Other Tasks |
| Lieutenant | One item, one file list | The files named | Everything else |

How a rank is given its context: `fleetctl brief render` grows a `--rank` option that renders the
section above, so nobody types a brief by hand (the supervisor contract's rule for Commanders,
applied to every rank). The Planet sitrep is already inserted by `src/sitrep.ts`; it moves from
the Commander's brief to the Admiral's brief and is passed down only as the Commander's one
paragraph. Each rank's context is capped (section 6) and the render refuses to exceed it, so
drift by accretion shows up as an error.

An honest limit: shrinking each rank's window does not by itself reduce total tokens. It reduces
tokens per turn; the number of turns goes up with the number of ranks. Section 6 deals with that.

## 4. How reports flow up and orders flow down

### Up

A report goes to the rank directly above and stops there unless that rank cannot settle it.

```
Commander --ship.report--> Captain --ship.status--> Planet Admiral --planet.status--> First Mate --fleet.status--> Orchestrator --> owner
```

Mechanics, reusing what exists:

- Every report is still one ledger record (`src/ledger.ts` is the single source of truth, and its
  mirror is what the screens read). No second channel.
- A record gains an addressee field (`to`: the rank and scope that should see it, e.g.
  `captain:sprint-12`). The watcher's wake rules (`src/wake.ts`) already decide wake / absorb /
  escalate; the new part is *who* is woken. A Commander's `done` wakes its Captain, not the First
  Mate. The First Mate hears about the Ship only when the Captain's `ship.status` says the Ship is
  ready, held or failed.
- A rank's roll-up is a summary, not a copy: the Captain writes one `ship.status` line for the
  Ship, not its Commanders' lines. Anyone who wants detail follows the ledger.
- The existing report states stay (`working`, `needs-decision`, `blocked`, `paused`, `done`,
  `failed`), plus the keyed open-until-resolved rule, which already works at any level.
- Skipping a level is allowed for one thing only: an alarm (a budget stop, a failed gate, a
  stopped agent that will not restart) raises a wake at the First Mate and Orchestrator as well,
  so a stuck Captain cannot hide a stuck Ship.

### Down

Orders go from a rank to the rank directly below, through `fleetctl inbox send`. The inbox exists
for the Commander (`<task>`) and the Captain (`<ship>`, `mate-<ship>`); it gains one for each
Planet Admiral and a rank-neutral address form (`<rank>:<scope>`), so the same command serves all
levels. An order is a file; it survives a restart. An order carries which decision it answers, so
the receiver can close the matching open key.

Decisions are answered at the lowest rank that has the authority, and only go up when they are
outside it:

| Question concerns | Answered by |
| --- | --- |
| One Task's approach | Captain |
| Order between Tasks, a Ship's scope within its brief | Captain |
| What the epic includes or excludes, Ship order, accepting a Ship | Planet Admiral |
| Anything crossing Planets, fleet limits, landing to main | First Mate |
| Anything destructive, irreversible, security-sensitive, a credential, money, or outside the Task | Fleet Admiral, via the Orchestrator, with the evidence and a recommendation (unchanged rule) |
| A decision that sets the course of the whole project | Fleet Admiral, recorded in `docs/decisions.md` with his words (unchanged) |

### Accepting and merging (a place the contract must change)

Today the First Mate checks and merges every Commander's work (contract section 4). With a chain
that is the wrong place for a Task-sized check. Proposal:

- The **Captain** checks and accepts each Task into the Ship's integration branch (it already
  owns that branch). The Commander still never accepts its own work.
- The **Planet Admiral** accepts a finished Ship for landing.
- The **First Mate** lands it to `main` under `merge.policy` (the single writer to the main branch
  per fleet). A pull-request merge and a Ship landing still need the owner's explicit word, as
  the contract says today, now relayed by the Orchestrator.

## 5. How the owner sees both First Mates, and logs and fast status (T5)

### Both machines

Each machine is its own fleet with its own First Mate (D17, unchanged). The Orchestrator runs on
one machine, whichever the owner is at. It reaches the other fleet the way the screens already do:
`fleetctl --fleet <machine> <command>` and `screen fleet` (`src/fleets.ts`,
`src/screen-fleet.ts`).

- The fleet board lists every fleet and its First Mate: running or stopped, what it is on, what
  it needs, how old that information is. It is read from each First Mate's digest (below), over
  the link when the other machine is up and from the last mirrored copy when it is not, marked
  with its age.
- The owner opens either First Mate's terminal from the screens (the fleet selector D17 added).
  A remote terminal is shown through the same link; if the link is down the screen says "last
  seen N minutes ago" and shows the digest rather than an empty pane.
- If the two fleetctl builds differ, `fleet ls` already refuses to command the other and shows
  "spacedock list failed". Keep that rule, but show the reason in words on the board ("the Mac is
  on an older build"), since a silent blank is what he reported.
- An agent never commands a rank in another fleet directly. Cross-fleet orders go through the
  Orchestrator to that fleet's First Mate.

Choice 3, where the Orchestrator lives. **A.** On the machine the owner is at, started by the
button there (recommended: no extra machine to keep alive, matches D17 "control other fleets from
my local interface"). **B.** One fixed home machine. Simpler state, but the owner must reach it
when at the other machine and it is a single point of failure. Recommend A; if both machines have
an Orchestrator at once the later start refuses (one running per owner, checked over the link).

### Logs the owner can see (T5)

Everything already lands in the ledger; the gap is that a status question has no cheap answer.
Proposal, in the owner's own terms: **every rank keeps a digest, and the logs are the record of
how it got there.**

- **Digest.** Each rank, whenever its state changes, rewrites one short file: what its scope is,
  its state, what it decided since the last change (with the reason, one line each), what is open
  and for whom, what it is waiting on, and a timestamp. One digest per rank and scope, in the
  spacedock's ledger area and mirrored in the fleet home, same as the bridge logs (D14). The
  rewrite is by the agent when it has something to say, and by the watcher for the parts a rule
  can know (readiness, drift, gate results, who is running) with no model, as `vice-admiral.ts`
  does now.
- **Logs.** Four views of what is already recorded, none new storage: the ledger (events), the
  Ship bridge log (Ship state), the thread log (`say`/`thread` messages between agents) and the
  decision log (`fleetctl decide`, `memory.decide`). Agents talk to each other through `say` and
  `inbox`, never in a side channel, so a conversation between two agents is a thread the owner
  can open on the screens (`mailbox.js`).
- **Status read.** `fleetctl status [<fleet|planet|ship>]` reads digests and prints. No model, no
  tokens, under a second. The Orchestrator answers a status question by running it, not by asking
  agents. If a digest is older than a set age and its agent is live, the Orchestrator asks that
  one rank to refresh, and the answer arrives from the digest, not from re-reading its children.
  The reply says how old the information is.
- **The button's context** (P1.SS2.SH1.T6) is the same mechanism: the screen the owner is on
  names a fleet, Planet, Ship or Task; the button starts the Orchestrator with that scope's digest
  and nothing else.

This is also what makes "it should not take 20 minutes" testable: a status question is correct if
it is answered from digests with no agent turn below the Orchestrator, and its time is the read.

## 6. Token and cost limits

The chain adds turns; the limits keep it from costing more than it saves.

1. **Cheap models above the workers.** The Orchestrator, First Mate, Planet Admirals and
   Captains write no code. Route them to the cheapest tier that follows a contract (the owner's
   standing setup: Sonnet or cheaper, never Opus, through the existing `route` setting; a Ship
   Class per rank). Commanders get the model the Task needs.
2. **Context cap per rank.** A standing-context size for each rank (proposed starting points:
   Orchestrator 3k tokens, First Mate 5k, Planet Admiral 6k, Captain 8k, tuned after measuring),
   enforced by `brief render --rank`. A rank over its cap is a bug report, not a longer window.
3. **No turn without a wake.** An agent takes a turn only for an event addressed to it that the
   wake rules call actionable. Absorbed events cost nothing. Idle ranks are parked or sleeping
   (choice 2). `dev zero-token` is extended to check every rank.
4. **Concurrency caps.** The Captain's dispatch limit (3 today) stays and becomes charter
   settings per rank. The owner's worker caps (at most 5 on Antigravity, at most 8 on Claude,
   as many as fit on the Mac's oMLX) become fleet limits the First Mate enforces, so a Planet
   Admiral asking for more is refused with the reason, not silently queued.
5. **Budget shields.** The per-Ship shield (D16: refuse further requests and wake the First Mate)
   stays and gains a per-Planet and per-fleet total, drawn down by the Ships under it. A shield
   reached wakes the rank that owns it first, the First Mate second.
6. **Measure.** The session-log reader (`src/session-logs.ts`) already totals tokens by agent and
   day. Add the rank to its rows so the screens show tokens by rank. Acceptance for the whole
   design: on one real epic, tokens per finished Task with the chain are no higher than without
   it. If they are, collapse levels harder (choice 1, B) before adding any rank.

## 7. What changes in D4, D5 and the supervisor contract

D18 is already in `docs/decisions.md` (2026-11-23) with the owner's words and the plan's reading.
This task does not edit that file. After approval, the entries below are what to record: as an
amendment line under D4 and D5, and as the course D18 points to.

### D4 (rank names)

- Today: First Mate, Vice Admiral, Captain, Commander, Fighter, with the owner as Fleet Admiral.
- New: Orchestrator added above the First Mates. **Planet Admiral** (an agent) replaces **Vice
  Admiral** (a watcher rule) as the Planet's rank. Vice Admiral survives only as the name of the
  no-model monitor that feeds the Planet Admiral. Lieutenant stays the rank of an agent that
  flies a Fighter.

### D5 (which ranks stand as agents)

- Today: First Mate and Commanders are agents; Vice Admirals are watcher rules; the Captain is a
  switch that became a size rule at 3 Tasks; Fighters only when a Commander asks. (His words:
  "Small ships have commanders / fighters have luetenents / big ships have captains / ships report
  status to orchastrators".)
- New: Orchestrator, First Mate, Planet Admiral, Captain and Commander are agents; Fighters stay
  on a Commander's ask. The size rule becomes the collapse rule of choice 1, B: a rank without two
  live children is held by its parent. His small-ship / big-ship words are met: a small Ship's
  Commander commands it and reports up as the Ship's commanding officer, which is what
  `ship report` already supports.

### Supervisor contract (`docs/supervisor-contract.md`)

The contract today is the First Mate's whole job description. It splits.

- **Section 1 (ranks):** replace the table with section 1 above, and say which rank is the
  reader. Every rank gets its own short contract, generated the same way (`bun run
  generate:contract`) and written by the command that starts it, the way `hq` writes the First
  Mate's.
- **First Mate's contract:** drop per-Task dispatch (section 4) and per-Task acceptance;
  keep fleet-level duties: start and stop Planet Admirals, land accepted Ships, enforce fleet
  limits, run `recover`. It reports to the Orchestrator, not the owner, except when the owner
  types into its terminal (then that wins, and it says so at its next report, as workers do now).
- **"Address the user as Fleet Admiral":** moves to the Orchestrator. The First Mate, Admirals,
  Captains and workers never address the owner.
- **Section 2 prime directives:** unchanged in force. "Merge only work you have checked and
  accepted" becomes the three-step accept in section 4 above. Safety boundaries stay.
- **Section 3 (intake):** the Orchestrator takes the owner's request and names the fleet; the
  First Mate and Planet Admiral resolve the repository and Planet. The scout/build classification
  and "put every Task in the plan before dispatch" move to whoever creates the Task (Captain).
- **Section 4 (dispatch):** `fleetctl dispatch` is run by the Captain for its Commanders; a new
  `fleetctl admiral start` and the existing `captain start` are run by the rank above, as in
  section 2. The brief is rendered by command only, for every rank.
- **Section 5 (reporting and decisions):** the up and down rules of section 4; decisions answered
  at the lowest rank with the authority; the "talking to the owner" rules move to the
  Orchestrator, with the same style (outcomes not mechanics, evidence first, never relay a line
  verbatim).
- **Commander brief and `AGENTS.md` in each berth:** "You report to the supervisor, never the
  owner" becomes "to your Captain"; `fleetctl report` is unchanged in form.

## 8. Risks and what is not decided

- **More agents can mean more tokens.** The honest test is section 6, point 6. The collapse rule
  is the safety valve.
- **A failed middle rank hides what is under it.** Mitigated by the alarm skip-level and by the
  digests being rewritten by the watcher for rule-known facts, so a dead Captain still shows
  correct state with a stale-agent flag.
- **Many digests can go stale.** Every digest carries a timestamp and the reader prints its age;
  a status over the age limit is flagged, not trusted.
- **Two Orchestrators.** One per owner, enforced at start.
- **The Orchestrator's name, the Planet Admiral spelling, the context caps and the age limits**
  are proposals for the owner to set.
- **Not covered here:** the button itself (P1.SS2.SH1.T6), the screens' visuals, and routing which
  worker model a Task gets.

## 9. If approved: build order

Listed so the owner can see the size; none of it is created by this task.

1. Record the amendment to D4 and D5 in `docs/decisions.md`.
2. Digests and `fleetctl status` (no model, useful alone, and answers T5).
3. Addressee on ledger records; wake delivery by addressee.
4. `brief render --rank` with context caps; rank column in the token totals.
5. Planet Admiral: `admiral start`, its inbox, its contract; the Vice Admiral monitor wakes it.
6. Captain for every Ship under the collapse rule; Captain accepts Tasks; Admiral accepts Ships.
7. Orchestrator and its contract; the fleet board; split the First Mate's contract.
8. Per-Planet and per-fleet shields; extend `zero-token` to every rank; measure on a real epic.

Steps 2 and 3 can ship before any new agent exists and are the ones that bring the owner his
"see where things are without asking".

## 10. What the owner decides

1. Choice 1: collapse small levels (B, recommended), always full (A), or Orchestrator only (C).
2. Choice 2: ranks parked when idle with state in files (B, recommended), or always on (A).
3. Choice 3: Orchestrator on the machine he is at (A, recommended), or a fixed home machine (B).
4. The names: Planet Admiral and Orchestrator.
5. Who accepts what: Captain accepts Tasks, Planet Admiral accepts Ships, First Mate lands them.
6. Whether to build steps 2 and 3 first (recommended).
