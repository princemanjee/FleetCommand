# 02: Agent templates: write the starter library of 15 templates

**Plan Task:** P23.SS1.SH1.T2

**Harness and model:** antigravity, Gemini Neon

**Blocked by:** 01 (Agent templates: the format, the loader and fleetctl agent template list|show|check), plan P23.SS1.SH1.T1

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Write the 15 starter templates of spec section 4 (builder, database, front-end, back-end, iam, security-review, docker-compose, release-devops, researcher, marketing, docs-writer, captain, test-runner, code-search, data-entry) as agents/templates/<slug>.toml, with the rank, harness, model, effort, skills, tools, MCP servers, machines and done steps in the spec's table, and two to four craft lines each for the brief. Every skill named must exist on the PC and the Mac; where one is missing on a machine, say so in the ticket and pick one that exists on both.

## Acceptance

- [ ] 15 files in agents/templates/
- [ ] fleetctl agent template check passes for all 15 on the PC and on the Mac
- [ ] docker-compose and data-entry are Mac only
- [ ] `bun run check` passes

## Try it

1. Run fleetctl agent template list: 15 templates.
2. Run fleetctl agent template show database: the six fields match the spec's table.
3. Run fleetctl agent template check on the PC and on the Mac: no problems.
