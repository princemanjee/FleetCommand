# 10: FleetView: Agents > Templates, every template's settings

**Plan Task:** P27.SS3.SH1.T3

**Feature:** Agent settings

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 09 (Agent settings: fleetctl agent template set, kept where decision D4 says), plan P27.SS3.SH1.T2

**Owner decisions:** D1 answered: "Four places: Machines > Services; each machine's Settings tab for its own agent limits; Agents > Limits for fleet caps; Agents > Templates with a New agent button for the builder"; D4 answered: "You pick per save: 'this project' writes the project's own copy in its repo now; 'every project' opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade"

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build mock-up 4 at Agents > Templates (the owner's D1): a list of every template the selected project sees (rank, class, model, source) and a detail view with all six fields as controls, the live check result and the per-turn load, from fleetctl agent template show --json. Save asks 'this project' or 'every project' (the owner's D4, ADR 0013) and runs fleetctl agent template set --scope project|fleet; 'every project' says which FleetCommand Task it opened.

## Acceptance

- [ ] the list matches fleetctl agent template list for the selected project
- [ ] a save that fails the check shows the reason and changes nothing
- [ ] a herdr-app shot on the Mac and the PC shows the list and one template open
- [ ] `bun run check` passes

## Try it

1. Open Agents > Templates in FleetView; see the 15 built-in templates
2. Open builder, set effort to high for this project, save; fleetctl agent template show builder says high
3. Pick a model the class does not have; see the refusal
