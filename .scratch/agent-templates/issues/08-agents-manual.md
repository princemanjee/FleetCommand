# 08: Agent templates: a generated Agents manual on the docs site

**Plan Task:** P23.SS1.SH1.T8

**Harness and model:** antigravity, Gemini Neon

**Blocked by:** 02 (Agent templates: write the starter library of 15 templates), plan P23.SS1.SH1.T2

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Add bun run generate:agents, which writes docs/manuals/agents/README.md from agents/templates/*.toml: what a template is, how the First Mate and a Commander use one, and one table row per template with its rank, role, harness and model, effort, skills, tools and MCP servers, machines and done steps. Add agents to MANUAL_ORDER in scripts/docs-site.ts. A test fails when the page is stale, like the supervisor contract's.

## Acceptance

- [ ] the page lists all 15 templates with every field
- [ ] the test fails after a template changes until generate:agents is rerun
- [ ] bun run docs:site builds the site with an Agents manual, and the links check passes
- [ ] `bun run check` passes

## Try it

1. Run bun run docs:site and open docs/manuals/site/ in a browser: an Agents manual lists every template and its fields.
2. Change one template's effort and run bun run check: it fails on the stale page; run bun run generate:agents and it passes.
