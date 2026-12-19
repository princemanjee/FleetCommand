# 13: FleetView: the New agent builder, on one page

**Plan Task:** P27.SS4.SH1.T3

**Feature:** Agent builder

**Agent template:** front-end (claude-code, opus)

**Blocked by:** 12 (Agent builder: fleetctl agent template new from a template and kits), plan P27.SS4.SH1.T2; 10 (FleetView: Agents > Templates, every template's settings), plan P27.SS3.SH1.T3

**Owner decisions:** D1 answered: "Four places: Machines > Services; each machine's Settings tab for its own agent limits; Agents > Limits for fleet caps; Agents > Templates with a New agent button for the builder"; D5 answered: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way."

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

The owner's D5: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way." This Task builds the builder's frame and its first way, one page (mock-up 5), opened by the New agent button on Agents > Templates (the owner's D1). The frame offers every way to make an agent: one page (this Task), step by step (ticket 15), describe the job (ticket 15, on the draft command of ticket 14), and copy an existing template (Start from). All ways fill the same draft, so a user can switch between them without losing choices. One page: start from a template or blank; name, rank, role, class, model, effort; kits, then single skills, tools and MCP servers; machines and done. The agent it makes is shown and checked live through fleetctl agent template new --dry-run --json. Save asks this project or every project (ADR 0013). 'Use on a Task...' sets a Task's agent field with fleetctl plan set --agent.

## Acceptance

- [ ] the preview matches what fleetctl agent template new --dry-run prints for the same choices
- [ ] a choice that fails the check (an unknown MCP server) is shown before saving and blocks the save
- [ ] a saved agent appears in Agents > Templates and can be set on a Task
- [ ] a herdr-app shot on the Mac and the PC shows the builder with a template being made
- [ ] `bun run check` passes

## Try it

1. Agents > Templates > New agent; start from back-end, add the Test-first kit, pick Opus; see the preview and checks
2. Save; see it in the list; Use on a Task... on a test Task; fleetctl plan show <task> shows the agent
