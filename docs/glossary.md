---
title: Glossary
description: Every FleetCommand word, defined.
---

<!-- Copied from GLOSSARY.md by bun run docs:pages. Change GLOSSARY.md, not this file. -->

# Glossary

This glossary maps the plain words used in the agent contract and agent-facing documentation to their screen names (the Starfleet tactical terms displayed on the FleetCommand screens).

The chain of command, top to bottom, is Fleet Admiral (the owner), Orchestrator, First Mate, Admiral, Captain, Commander, Fighter; each reports one link up (`fleetctl chain`).

Command names (such as `fleetctl spacedock`, `fleetctl berth`, `fleetctl ship`, `fleetctl sector`) and internal `.fleet/` directory names remain unchanged.

| Plain word | Screen name | Meaning |
| --- | --- | --- |
| owner | Fleet Admiral | The human user who owns the fleet and repository, and accepts finished tasks. |
| top orchestrator | Orchestrator | The one agent at the top of the chain of command that the owner talks to; it commands each fleet through that fleet's First Mate (decision D18). |
| supervisor | First Mate | The orchestrator agent of one fleet (one machine): it directs that fleet's agents, reviews checked work, answers agent decisions and reports to the Orchestrator. Each fleet has its own. |
| epic orchestrator | Admiral | The agent that holds one Planet: it is given only the epic's brief and commands that Planet's Captains. |
| sprint orchestrator | Captain | The agent that holds one Ship: it is given only the Ship's Tasks and commands their Commanders. Every Ship has one. |
| agent | Commander | The worker agent running in an isolated copy to complete a single task. |
| sub agent | Fighter | A worker its Commander starts for one Target (a single work item). |
| machine | Sector | A machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core, named by its herdr-core machine name (ADR 0003). |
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
| cost of failures | Dollars wasted | The Dashboard tile that sums every `Est. cost` line in the owner's failure log (`fleetctl waste`); the fleet setting `failure_log` names the file. |
