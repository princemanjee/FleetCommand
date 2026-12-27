---
title: Glossary
description: Every FleetCommand word, defined.
---

<!-- Copied from GLOSSARY.md by bun run docs:pages. Change GLOSSARY.md, not this file. -->

# Glossary

This glossary maps the plain words used in the agent contract and agent-facing documentation to their screen names (the Starfleet tactical terms displayed on the FleetCommand screens).

The chain of command, top to bottom, is Fleet Admiral (the owner), Orchestrator, Director, First Mate, Admiral, Commodore, Captain, Commander, Fighter; each reports one link up (`fleetctl chain`). Every layer below the owner is an orchestrator of its own level (decision D31).

Command names (such as `fleetctl spacedock`, `fleetctl berth`, `fleetctl ship`, `fleetctl sector`) and internal `.fleet/` directory names remain unchanged.

| Plain word | Screen name | Meaning |
| --- | --- | --- |
| owner | Fleet Admiral | The human user who owns the fleet and repository, and accepts finished tasks. |
| top orchestrator | Orchestrator | The one agent at the top of the chain of command that the owner talks to; it commands each fleet through that fleet's First Mate (decision D18). |
| director | Director | The layer under the Orchestrator, one for all fleets. It is code, not a model: it places work on the machine that has room, within the caps and spawn order of the charter (decision D34). |
| machine agent | First Mate | The agent of one fleet (one machine), which the agent contract calls the supervisor: it takes the work the Director places there, directs that fleet's agents, reviews checked work and answers agent decisions. Each fleet has its own. |
| epic agent | Admiral | The agent that holds one Planet: it is given only the epic's brief. |
| feature agent | Commodore | The rank that holds one Space Station: it is given only that Space Station and its Ships by title and status. `fleetctl` does not start this agent yet. |
| sprint agent | Captain | The agent that holds one Ship: it is given only the Ship's Tasks and commands their Commanders. Every Ship has one. |
| task agent | Commander | The worker agent running in an isolated copy to complete a single task. |
| work item agent | Fighter | A worker its Commander starts for one Target (a single work item). |
| machine | Sector | A machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core, named by its herdr-core machine name (ADR 0003). |
| service | Service | A long-running program the fleet relies on (OmniRoute, the live store, a Docker service, the plan home, the watcher). Each has a probe, a keeper and a host; the list is `<fleet home>/services.json` (`fleetctl services list`). |
| host | Host | The Sector a service runs on, or `every` for a per-machine service such as the watcher. A machine checks only the services it hosts; the plan home service's host is the `plan_home_sector` setting. |
| movable | Movable | A service whose host may be changed: it is not locked and its `may_run_on` names more than one Sector. |
| locked | Locked | A service a rule ties to its `may_run_on` Sectors (Docker and oMLX on the Mac, rule pack section 7; the live store, ADR 0012); the lock names the rule, and a file whose locked service names a host outside `may_run_on` is refused. |
| paired Sectors | paired Sectors | The Sectors the merge guard needs a pass from before a merge: the fleet setting `paired_sectors`, default `windows` and `macos`, set with `fleetctl sector pair` (ADR 0003). |
| plan home | plan home | The one machine that holds every project's one plan, named by the fleet setting `plan_home_sector` (`fleetctl plan home`); other machines' plan changes merge into it (task P10.SS1.SH1.T83). |
| repo | Spacedock | A git repository commissioned for FleetCommand. |
| isolated copy | Berth | An isolated git worktree where an agent performs its work. |
| epic | Planet | Level 1 of the build plan. |
| feature | Space Station | Level 2 of the build plan. |
| sprint | Ship | Level 3 of the build plan. |
| task | Task | Level 4 of the build plan: a discrete unit of work assigned to an agent. |
| work item | Target | Level 5 of the build plan: an item or checklist step within a task. |
| agent program | Ship Class | An agent program FleetCommand can launch for a Commander, such as claude-code or codex. |
| ad hoc sprint | Ad hoc Ship | The standing Ship in a Spacedock's plan (Planet "Ad hoc" > Space Station "Ad hoc" > Ship "Ad hoc", created on first use) that holds a Task for each agent started from FleetView without one (decision D20). |
| guarded file | guarded file | A lint, test or check config file a branch may change only when its Task names it; a Spacedock's charter can add to the defaults but never remove them (decision D19). |
| dev gate | dev gate | An acceptance run for FleetCommand's own development, available only from a source checkout (`fleetctl dev gate <n>`). |
| Berth sandbox | Berth sandbox | The fleet setting that limits a Commander's writes to its own Berth and a few folders it needs. Off by default; turned on or off with `fleetctl sandbox` (decision D25). |
| assimilation | Assimilation | The whole flow of analysis, grilling, spec and tickets for one Desired outcome, held as a Planet in the target project's plan: Ship 1 holds one Scan per Species, Ship 2 the grilling, spec and tickets, Ship 3 the build, which waits for the owner's Build (`fleetctl assimilation`). With no Desired outcome it stops after the findings. On the Agent map's REA area it is drawn as a Borg cube. |
| bug | Bug | A fault the owner reports with `fleetctl bug add` (or the Bugs view): recorded beside the project's plan and linked to the fix Task made for it at once in the project's standing Bugs Ship. It closes when that Task is done. |
| program studied | Species | One program at one path on one Sector that an Assimilation studies (`--species <path>@<sector>`). On the Agent map it is drawn as a Borg sphere. |
| REA task | Scan | The REA Task that studies one Species with the REA (Reverse Engineer Anything) tools and writes a findings report, changing nothing (`fleetctl task add --kind rea`). An Assimilation's Scan writes it at `docs/assimilations/<assimilation>/findings-<species>.md`. |
| grilling round | Grilling | One round of questions an Assimilation asks the owner before its spec is written: a held decision, answered on the Assimilation's Grilling tab or the Decisions page. |
| change check | change check | The zero-token test the watcher runs before waking the First Mate: when nothing it watches has changed since its last pass, the First Mate is not woken (ADR 0004). |
| supervisor log | supervisor log | The First Mate's record of every Commander it checked, nudged, retried or left for the owner, and why; read in the Ship's Log (ADR 0004). |
| log of the agents' conversation | Ship's Log | FleetView's log page (`fleetctl shipslog`): what agents said to each other, their reports up the chain, the orders down, and the supervisor log. |
| sweep | sweep | The First Mate's timed pass over every stopped Commander, every `supervisor_sweep_minutes`; skipped by the change check when nothing changed. |
| lesson scan | lesson scan | A pass that reads recent reports, decisions and rejections and proposes lessons to the owner as one choice on the Decisions page. |
| recovery preflight | recovery preflight | The read-only check of whether a Commander's native session can be resumed: ready, empty, missing or unavailable (ADR 0006). |
| inbox receipt | inbox receipt | The record of one inbox message's progress: accepted, delivered (handed over at the Commander's next step, or typed in while it was idle) and completed (acted on). For a Commander on another Sector they come back to the sender's inbox. |
| disk guard | disk guard | The dispatch check that refuses to make a Berth when the Sector's free disk is under `min_free_disk_gb`. |
| secret request | secret request | A Commander asking for a secret by name; the owner answers on a FleetView card and the secret is written to the Berth's ignored `.env`, never into a transcript. |
| preview | preview | A localhost address on the Mac forwarded to a dev server a Commander runs on another Sector (`fleetctl preview`). |
| nudge | nudge | One short message the First Mate sends a stopped Commander when the next step is obvious; never an answer to a permission prompt or a real decision (ADR 0004). |
| lesson | lesson | A rule saved from a correction the owner gave the First Mate, recalled into its later passes; a precedent, never permission (ADR 0004). |
| native session | native session | The conversation an agent program keeps itself (Claude Code's session id, Codex's rollout), which it can reopen with its own resume option. |
| resume | resume | Starting a Commander's agent program again into its native session after its terminal, the core or the machine stopped, instead of tearing the Task down and dispatching it again (ADR 0006). |
| sleep | sleep | Closing an idle Commander's terminal to free memory, keeping its Berth and native session so the next message resumes it. |
| teleport | teleport | Moving a Commander, with its Berth branch and native session, from one Sector to another and resuming it there. |
| loop | loop | A recurring Task template the watcher dispatches on a schedule, reporting only when something needs the owner. |
| command guard | command guard | The hook dispatch installs in each Berth that refuses a few catastrophic shell commands (wiping a disk, deleting a home folder or a hosted repository). An accident net, not a sandbox (ADR 0007). |
| design system | design system | One of the owner's published visual languages, each a zip of tokens, styles and components; the site uses Hyperreal 3D and Terminal, copied in by a script, never edited here (ADR 0011). |
| brand hue | brand hue | The one hue, in degrees, that a design system makes every colour from; one number recolours both systems on the site. |
| theme control | Prism control panel | The round button on a design-system page that opens the panel setting its hue, light setting, colour mixing and contrast; both of the site's systems share it. |
| home page | home page | The front page of the FleetCommand site (`index.md`), which markets and demonstrates FleetCommand; the docs pages sit behind it at `/docs/`. |
| replayed run | replayed run | A real `fleetctl` session recorded once and played back line by line in a Terminal window on the home page; every line comes from the recording. |
| ACP host | ACP host | The fleetctl process in a herdr terminal that drives an agent program speaking ACP (the Agent Client Protocol): it shows the program's turns as text, takes typed lines as prompts and reports idle and working (ADR 0008). |
| native token count | native token count | A Task's tokens (input, cached, cache write, output) counted turn by turn from the agent program's own usage and kept as `usage.tokens` records; OmniRoute stays the source of dollars (ADR 0009). |
| counter-reset guard | counter-reset guard | The token counter's rule that a running total that falls is a restart, counted as zero, and that a conversation copied in by resume, teleport or fork only sets the base (ADR 0009). |
| reported status | reported status | What an agent last said with `fleetctl report` (working, blocked, waiting on a decision, done), shown beside its program's own idle or working signal in `fleetctl agent ls` and herdr's panes. |
| built-in skill | built-in skill | A skill shipped with fleetctl in the repo's `skills/` folder, copied into a Berth when a Task or agent card names it; the owner's own library wins over a built-in of the same name. |
| ask tool | ask tool | The tool every agent program is given to ask the owner a question with 2 to 4 options and a recommendation; the question becomes a held decision (ADR 0010). |
| pending prompt | pending prompt | A permission prompt from an agent program kept as a held decision of kind `permission` on its own Decisions-page tab, answered allow once, allow for the session or deny, and typed back. |
| delegate | delegate | Handing a Task on the Plans page board to an agent in one step: assign, dispatch and note "Dispatched to …" (`fleetctl task delegate`). |
| card comment | card comment | A Task note shown on its card: the owner's goes to the Task's agent through the inbox and shows its receipts; the agent's notes and reports, and each dispatch, acceptance and rejection, show beside it (`fleetctl task comments`). |
| fork | fork | Starting a new agent from a copy of another agent's conversation up to a chosen message (`fleetctl fork`). |
| rewind | rewind | Rolling an agent's conversation back to a chosen message, and its Berth too only when asked, keeping the old commits on a backup branch (`fleetctl rewind`). |
| workflow | workflow | A script that runs agents in a fixed shape (`agent`, `parallel`, `pipeline`, `phase`, `budget`); each agent call is a plan entry, and a rerun replays the finished calls (`fleetctl workflow`). |
| diff tier | diff tier | How much of a changed file the Changes tab loads: at once (500 changed lines or fewer), on request, named only (over 20,000) or binary. |
| terminal bridge | terminal bridge | The WebSocket view onto herdr-core terminals that lets FleetView show a live terminal that survives a reconnect (`fleetctl term serve`). |
| autocommit | autocommit | The watcher committing an idle agent's leftover work as a WIP commit on its Task branch and pushing it; never on main. |
| repo sync | repo sync | Keeping a listed repo in step with main by committing on a sync branch and landing it through the land queue and merge guard (`fleetctl reposync`). |
| live store | live store | The one place on the Mac that holds what FleetView's pages show, one value per thing, and tells every machine when one changes; a copy of the ledgers and plans, never the record (ADR 0012). |
| live connection | live connection | A FleetView window's own open connection to the live store, over which it reads the values its pages show and is told of each change (ADR 0012). |
| delta sync | delta sync | How FleetView's data moves between machines: each keeps a full copy on its own disk, and only the changed fields travel, through the master copy (ADR 0014, `fleetctl delta`). |
| master copy | master copy | The one copy of FleetView's data that orders and merges every machine's changes; it runs in Docker on the Mac (ADR 0014). |
| cost of failures | Dollars wasted | The Dashboard tile that sums every `Est. cost` line in the owner's failure log (`fleetctl waste`); the fleet setting `failure_log` names the file. |
| kit | kit | A named preset of skills, tools and MCP servers for one craft (for example Test-first: the tdd skill and `Bash(bun test:*)`); a template may list kits and they are merged into its fields when it is loaded (`fleetctl agent kit list`). |
