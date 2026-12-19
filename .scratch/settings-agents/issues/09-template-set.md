# 09: Agent settings: fleetctl agent template set, kept where decision D4 says

**Plan Task:** P27.SS3.SH1.T2

**Feature:** Agent settings

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** 08 (Agent settings: fleetctl agent template show --json with its source, check result and per-turn load), plan P27.SS3.SH1.T1

**Owner decisions:** D4 (P10.SS1.SH1.T170.D4), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add fleetctl agent template set <slug> (--model, --class, --effort, --skills, --tools, --mcp, --read-only, --machines, --done, --role) --scope <project|...>, with the scopes decision D4 allows: the project scope writes <repo>/.fleet/agents/<slug>.toml (a full copy of the built-in one, then the change); the fleet-wide scope does what D4 says. The template check runs first and a failing template is not written. A change is a ledger record.

## Acceptance

- [ ] set builder --model opus --scope project writes the project's copy, and dispatch in that project uses opus
- [ ] a set that fails the check (a model the class lacks, a missing skill) writes nothing
- [ ] the fleet-wide scope behaves as D4 says
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/agent-template-set.test.ts
2. In a temp spacedock: fleetctl agent template set builder --effort high --scope project; fleetctl agent template show builder says high and its source is the project
3. fleetctl agent template set builder --model gpt-9; refused, nothing written
