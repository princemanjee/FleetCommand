# 12: Agent builder: fleetctl agent template new from a template and kits

**Plan Task:** P27.SS4.SH1.T2

**Feature:** Agent builder

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** 11 (Agent builder: kits of skills, tools and MCP servers, and fleetctl agent kit list|show|check), plan P27.SS4.SH1.T1; 09 (Agent settings: fleetctl agent template set, kept where decision D4 says), plan P27.SS3.SH1.T2

**Owner decisions:** D4 answered: "You pick per save: 'this project' writes the project's own copy in its repo now; 'every project' opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade"

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add fleetctl agent template new <slug> [--from <slug>] [--kit <kit> ...] [the field flags of template set] [--scope ...] [--dry-run]: builds a template from a starting template (or blank) and kits, prints it, runs the check, and saves it with --scope project|fleet as ADR 0013 says (the same writer as F3.T2). --dry-run prints the template and the check and writes nothing. --json for the builder page.

## Acceptance

- [ ] new godot-netcode --from back-end --kit godot --model opus --dry-run prints a full template and its check
- [ ] a new template that fails the check is not saved
- [ ] a saved template can be dispatched with fleetctl dispatch <task> --agent <slug>
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/agent-template-new.test.ts
2. In a temp spacedock: fleetctl agent template new probe --from builder --kit read-only-review --dry-run; read the template and the check
3. Save it, then fleetctl agent template show probe
