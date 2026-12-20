# 08: Agent settings: fleetctl agent template show --json with its source, check result and per-turn load

**Plan Task:** P27.SS3.SH1.T1

**Feature:** Agent settings

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** None (can start immediately)

**Owner decisions:** None

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Extend fleetctl agent template list|show with --json: every field, where the template came from (built-in, the project's override, the project's own), the check result per problem, which of its skills are found on each connected machine, and what it sends on each turn (count of skills, tools and MCP servers). This is what the Templates page and the builder read.

## Acceptance

- [ ] list --json gives all 15 built-in templates plus a project's own, each with its source
- [ ] show --json for a template with a missing skill names the skill and the machine
- [ ] the per-turn counts match the template's fields
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/agent-templates.test.ts
2. fleetctl agent template show builder --json; read source, check and load
