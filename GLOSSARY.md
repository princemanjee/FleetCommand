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
| machine | Sector | A host computer running a fleet instance and herdr-core. |
| repo | Spacedock | A git repository commissioned for FleetCommand. |
| isolated copy | Berth | An isolated git worktree where an agent performs its work. |
| epic | Planet | Level 1 of the build plan. |
| feature | Space Station | Level 2 of the build plan. |
| sprint | Ship | Level 3 of the build plan. |
| task | Task | Level 4 of the build plan: a discrete unit of work assigned to an agent. |
| work item | Target | Level 5 of the build plan: an item or checklist step within a task. |
| REA task | Assimilation | A task whose worker gets the REA (Reverse Engineer Anything) tools to study a program and write a findings report on how a feature works. |
