# 09: Agent settings: fleetctl agent template set, kept where decision D4 says

**Plan Task:** P27.SS3.SH1.T2

**Feature:** Agent settings

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** 08 (Agent settings: fleetctl agent template show --json with its source, check result and per-turn load), plan P27.SS3.SH1.T1

**Owner decisions:** D4 answered: "You pick per save: 'this project' writes the project's own copy in its repo now; 'every project' opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade"

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add fleetctl agent template set <slug> (--model, --class, --effort, --skills, --tools, --mcp, --read-only, --machines, --done, --role) --scope <project|fleet> (the owner's D4; ADR 0013): project writes <repo>/.fleet/agents/<slug>.toml at once (a full copy of the built-in one, then the change); fleet writes no file and adds a Task to FleetCommand's plan (fleetctl plan add in the FleetCommand spacedock, agent template back-end) whose description holds the whole new template and the reason, so the built-in library is changed, reviewed and shipped with the next upgrade. The template check runs first and a failing template is not written. A change is a ledger record.

## Acceptance

- [ ] set builder --model opus --scope project writes the project's copy, and dispatch in that project uses opus
- [ ] a set that fails the check (a model the class lacks, a missing skill) writes nothing
- [ ] --scope fleet writes no template file and adds one FleetCommand Task holding the full template and the reason
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/agent-template-set.test.ts
2. In a temp spacedock: fleetctl agent template set builder --effort high --scope project; fleetctl agent template show builder says high and its source is the project
3. fleetctl agent template set builder --model gpt-9; refused, nothing written
4. fleetctl agent template set builder --effort high --scope fleet --why test --dry-run; it prints the FleetCommand Task it would add and writes nothing
