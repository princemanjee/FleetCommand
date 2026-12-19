# 10: FleetView: Agents > Templates, every template's settings

**Plan Task:** P27.SS3.SH1.T3

**Feature:** Agent settings

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 09 (Agent settings: fleetctl agent template set, kept where decision D4 says), plan P27.SS3.SH1.T2

**Owner decisions:** D1 (P10.SS1.SH1.T170.D1), waiting for the owner; D4 (P10.SS1.SH1.T170.D4), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build mock-up 4 where decision D1 places it: a list of every template the selected project sees (rank, class, model, source) and a detail view with all six fields as controls, the live check result and the per-turn load, from fleetctl agent template show --json. Save runs fleetctl agent template set with the scope choices D4 allows.

## Acceptance

- [ ] the list matches fleetctl agent template list for the selected project
- [ ] a save that fails the check shows the reason and changes nothing
- [ ] a herdr-app shot on the Mac and the PC shows the list and one template open
- [ ] `bun run check` passes

## Try it

1. Open Agents > Templates in FleetView; see the 15 built-in templates
2. Open builder, set effort to high for this project, save; fleetctl agent template show builder says high
3. Pick a model the class does not have; see the refusal
