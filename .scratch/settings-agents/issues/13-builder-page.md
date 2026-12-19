# 13: FleetView: the New agent builder

**Plan Task:** P27.SS4.SH1.T3

**Feature:** Agent builder

**Agent template:** front-end (claude-code, opus)

**Blocked by:** 12 (Agent builder: fleetctl agent template new from a template and kits), plan P27.SS4.SH1.T2; 10 (FleetView: Agents > Templates, every template's settings), plan P27.SS3.SH1.T3

**Owner decisions:** D1 (P10.SS1.SH1.T170.D1), waiting for the owner; D5 (P10.SS1.SH1.T170.D5), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build the builder decision D5 chooses (mock-up 5), opened from where D1 places it: start from a template or blank; name, rank, role, class, model, effort; kits, then single skills, tools and MCP servers; machines and done. The agent it makes is shown and checked live through fleetctl agent template new --dry-run --json. Save runs it without --dry-run. 'Use on a Task...' sets a Task's agent field with fleetctl plan set --agent. If D5 chooses the describe box, that is a separate Task, not this one.

## Acceptance

- [ ] the preview matches what fleetctl agent template new --dry-run prints for the same choices
- [ ] a choice that fails the check (an unknown MCP server) is shown before saving and blocks the save
- [ ] a saved agent appears in Agents > Templates and can be set on a Task
- [ ] a herdr-app shot on the Mac and the PC shows the builder with a template being made
- [ ] `bun run check` passes

## Try it

1. Agents > Templates > New agent; start from back-end, add the Test-first kit, pick Opus; see the preview and checks
2. Save; see it in the list; Use on a Task... on a test Task; fleetctl plan show <task> shows the agent
