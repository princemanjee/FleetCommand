# Glossary

This glossary maps the plain words used in the agent contract and agent-facing documentation to their screen names (the Starfleet tactical terms displayed on the FleetCommand screens).

Command names (such as `fleetctl spacedock`, `fleetctl berth`, `fleetctl ship`, `fleetctl sector`) and internal `.fleet/` directory names remain unchanged.

| Plain word | Screen name | Meaning |
| --- | --- | --- |
| owner | Fleet Admiral | The human user who owns the fleet and repository, and accepts finished tasks. |
| supervisor | First Mate | The top orchestrator agent that directs other agents, reviews checked work, and answers agent decisions. |
| agent | Commander | The worker agent running in an isolated copy to complete a single task. |
| machine | Sector | A host computer running a fleet instance and herdr-core. |
| repo | Spacedock | A git repository commissioned for FleetCommand. |
| isolated copy | Berth | An isolated git worktree where an agent performs its work. |
| epic | Planet | Level 1 of the build plan. |
| feature | Space Station | Level 2 of the build plan. |
| sprint | Ship | Level 3 of the build plan. |
| task | Task | Level 4 of the build plan: a discrete unit of work assigned to an agent. |
| work item | Target | Level 5 of the build plan: an item or checklist step within a task. |
| REA task | Assimilation | A task whose worker gets the REA (Reverse Engineer Anything) tools to study a program and write a findings report on how a feature works. |
